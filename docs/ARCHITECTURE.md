# 系統架構與擴充指南

本文件說明 `line-soul-bot` 的模組分層、Webhook 非同步生命週期、資料模型、安全邊界，以及如何透過 `ToolProvider` 擴充自己的即時查詢工具。

---

## 1. 請求生命週期（Sequence Diagram）

為了符合 LINE Webhook 需在短時間內回應 `200 OK` 的規範，所有 AI 推論、媒體下載、背景頭像檢查與雲端自動長期記憶皆透過 Cloudflare Workers 的 `ctx.waitUntil()` 非同步執行：

```mermaid
sequenceDiagram
    participant LINE as LINE Platform
    participant Worker as Cloudflare Worker (Hono)
    participant D1 as Cloudflare D1
    participant Tools as ToolProviders (Free)
    participant Gemini as Google Gemini API

    LINE->>Worker: POST /webhook (x-line-signature)
    Worker->>Worker: HMAC-SHA256 + timingSafeEqual 驗簽
    Worker-->>LINE: 200 OK (立即回傳避免重送)

    par 背景處理 (waitUntil)
        Worker->>D1: 節流檢查 bot_profile_state (每 15 分鐘)
        Worker->>D1: 讀取近期對話 + 長期記憶 + 群組成員名單
        Worker->>Tools: 併發執行命中的免費工具 (TWSE / Yahoo / Open-Meteo / RSS)
        Worker->>Gemini: 依 API_TIER 呼叫原生搜尋或三層容錯模型鏈
        Gemini-->>Worker: 回覆文字 (含 ||| 與 [[@編號]])
        Worker->>Worker: 套用自然打字延遲 (1.8s ~ 4.5s)
        Worker->>LINE: POST /message/reply (textV2 真實 @tag，失敗降級純文字)
        Worker->>D1: 逐泡存入 sentMessages[].id + 診斷日誌
        opt autoMemoryEnabled 且達新訊息門檻
            Worker->>Gemini: 背景以低成本模型萃取新事實
            Worker->>D1: 更新 room_memories 與游標
        end
    end
```

---

## 2. 模組職責邊界

| 模組 | 職責 | 設計重點 |
| :--- | :--- | :--- |
| `config/templates.ts` | 5 套預設靈魂定義 | 純資料、零副作用，方便社群 PR 新增模板 |
| `config/persona.ts` | 單一使用者設定入口 | `definePersona()` 強型別提示，支援局部欄位覆寫 |
| `src/persona-engine.ts` | 靈魂解析與 Prompt 組裝 | 合併模板覆寫、解析 `API_TIER` 三態旗標、同時供給雲端與 Sidecar |
| `src/gemini.ts` | LLM 呼叫抽象層 | 原生 Grounding、思考預算、多層容錯鏈、自動記憶萃取與 `/benchmark` |
| `src/line.ts` | LINE Messaging API 封裝 | Web Crypto 驗簽、`textV2` 標註轉譯與大括號跳脫、安全降級純文字 |
| `src/tools.ts` | 可插拔工具執行器 | `ToolProvider` 介面，自動依條件併發查詢並彙整上下文 |
| `src/db.ts` | D1 資料庫存取層 | 聊天室完全隔離（`room_id`）、自動上限修剪、游標與心跳節流 |

---

## 3. D1 資料表設計（`migrations/0001_init.sql`）

* `messages`：每個聊天室（`group:<id>` / `room:<id>` / `user:<id>`）自動保留最新 **120 則**，記錄每則 `line_message_id` 供引用回覆（Quote Reply）辨識。
* `user_profiles`：24 小時 TTL 暱稱快取，並收錄群組內被別人 `@` 過或新加入的成員，擴充機器人可 `@tag` 的對象名單。
* `bot_profile_state`：單列快取目前與上一張頭像的 Gemini 視覺描述與狀態消息。
* `room_memories`：每聊天室獨立的長期記憶筆記（最多 2400 字），含 `last_summarized_msg_id` 游標防止自動記憶重複掃描。
* `debug_logs`：僅保留最新 **200 筆**，僅記錄事件類型、模型、耗時與摘要，**不記錄金鑰與對話全文**。
* `sidecar_status` & `agy_jobs`：選配本機 Sidecar 心跳與原子認領任務佇列（待機無寫入，每 20 秒節流寫心跳）。

---

## 4. 安全性與邊界設計

1. **Webhook 簽章驗證**：使用 Web Crypto `HMAC-SHA256` 計算簽章，並以常數時間 `timingSafeEqual` 比對 `x-line-signature`。
2. **Sidecar 雙向授權與代理下載**：本機 Sidecar 透過 `x-sidecar-secret` 驗證；圖片與語音由 Worker 代理串流（`/api/sidecar/media/:messageId`），本機無須持有 `LINE_CHANNEL_ACCESS_TOKEN`。
3. **Anti-Prompt Injection 邊界**：Sidecar 送往 Antigravity 的 Prompt 明確將聊天室資料包裹於 `<LINE_CHAT_CONTEXT>` 視為不受信任外部輸入，並明文禁止任何寫入檔案、執行命令或讀取本地工作區的工具呼叫。
4. **群組 Push 額度保護**：所有一般對話與群組回覆均走免費 Reply API；僅在一對一私聊且 Sidecar 逾時導致 `replyToken` 過期時降級為單次 Push 保底，群組絕不誤耗多人 Push 額度。

---

## 5. 如何擴充自訂即時工具（`ToolProvider`）

想幫機器人加上自己的即時資料源（例如 arXiv 論文查詢、GitHub Release、台鐵時刻表、校內公告等），只需在 [`src/tools.ts`](../src/tools.ts) 實作一個 `ToolProvider` 並加入 `TOOL_PROVIDERS`：

```ts
const arxivProvider: ToolProvider = {
  id: 'arxiv',
  shouldRun(ctx) {
    return /arxiv|論文/i.test(ctx.combined);
  },
  async execute(ctx) {
    // 呼叫公開 API（建議使用 fetchWithTimeout 控制在 4~5 秒內）
    return {
      source: 'arxiv',
      summary: '【arXiv 查詢結果】\n• ...',
    };
  },
};

export const TOOL_PROVIDERS: ToolProvider[] = [
  twStockProvider,
  usStockProvider,
  taiwanWeatherProvider,
  googleNewsProvider,
  arxivProvider, // 註冊後即自動參與併發查詢
];
```
