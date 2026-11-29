# line-soul-bot

> 可自訂「靈魂模板」的擬真 LINE 群組與私聊 AI 夥伴 — 建置於 **Cloudflare Workers + D1 + Google Gemini API**，支援 **0 元免費運行**、**Google API 課金強化**，以及 **選配本機 Antigravity Sidecar 借腦**。

[![CI](https://github.com/water200427/line-soul-bot/actions/workflows/ci.yml/badge.svg)](https://github.com/water200427/line-soul-bot/actions/workflows/ci.yml)
[![Platform](https://img.shields.io/badge/Platform-macOS%20%7C%20Linux%20%7C%20Windows-lightgrey)](README.zh-TW.md)
[![Runtime](https://img.shields.io/badge/Runtime-Cloudflare%20Workers%20%2B%20D1-F38020?logo=cloudflare&logoColor=white)](https://workers.cloudflare.com/)
[![Framework](https://img.shields.io/badge/Framework-Hono%20%2B%20TypeScript-3178C6?logo=typescript&logoColor=white)](https://hono.dev/)
[![Model](https://img.shields.io/badge/AI-Google%20Gemini%20API-4285F4?logo=google&logoColor=white)](https://ai.google.dev/)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

🌐 **語言 / Language**：[English](README.md) | **繁體中文**

---

## 為什麼做這個專案？

大多數 LINE AI Bot 聊起來都有強烈的「客服感」——滿屏 `**粗體**` 與 1.2.3. 條列、過度亢奮、秒回一大段、甚至憑空腦補沒發生過的回憶。

`line-soul-bot` 把「**擬真互動底層引擎**」與「**可抽換的人格靈魂卡**」徹底分離：

* **真人節奏與去 AI 味**：多則短泡泡連發（`|||` 拆分 1～3 則短訊）、依字數補足自然打字延遲、強制清除 Markdown 符號與客服腔。
* **反幻覺與分寸界線**：僅引用真實對話紀錄與長期記憶，禁止腦補回憶；清楚界定能力邊界與私訊限制。
* **群組原生體驗**：平常安靜潛水記錄上下文，被 `@mention`、喊喚醒詞或直接對任一泡泡按「回覆（Quote Reply）」時自然接話；支援 LINE `textV2` **真實群組 `@tag` 觸發通知**（含成員在群驗證與純文字降級保護），且全程走**永久免費 Reply API**。
* **自動看懂自己的頭像**：每 15 分鐘背景檢查 LINE 官方帳號 `pictureUrl`，換頭像自動下載交由 Gemini 視覺分析並記住「上一張舊頭像」，免改程式免重部署。
* **一鍵切換三種算力檔位**：0 元全免費雲端、Google AI Studio Pay-as-you-go 課金強化（解鎖原生 Google Search Grounding + 雲端旗艦思考 + 背景自動長期記憶），以及選配本機 Antigravity Sidecar 借腦。

---

## 系統總覽

```mermaid
flowchart LR
    U["LINE 群組 / 私聊"] -->|Webhook + HMAC-SHA256| W["Cloudflare Worker (Hono)"]
    W <--> D1[("Cloudflare D1\n對話記憶 / 長期筆記 / 頭像狀態 / 任務佇列")]
    W -->|可插拔免費工具| T["ToolProvider\nTWSE / Yahoo / Open-Meteo / RSS"]
    W -->|free / paid 雙模式| G["Google Gemini API\n三層容錯 / 原生搜尋 / 思考 / 看圖"]
    S["選配本機 Sidecar\nAntigravity Pro 額度"] -.->|D1 輪詢 / 無須開 Port| W
    W -->|免費 Reply API\n多泡 + textV2 @tag| U
```

---

## 內建 5 套靈魂模板（細節皆可單獨覆寫）

只需在 [`config/persona.ts`](config/persona.ts) 選定 `preset`，底下名字、喚醒詞、性格細節、語氣禁區、泡泡風格、溫度與自選股清單皆可像填空一樣微調：

| Preset ID | 模板名稱 | 預設名字 | 風格特色 |
| :--- | :--- | :--- | :--- |
| `lazy-friend` | 🛋️ 慵懶沙發友 | 小悠 | 文靜鬆弛、有生活感、偶爾冷靜小吐槽的細心朋友（經典原型） |
| `sharp-buddy` | 😼 嘴硬心軟損友 | 阿哲 | 反應快、愛精準淡淡吐槽但永遠最靠譜，最適合死黨／實驗室群 |
| `calm-partner` | 📋 低調靠譜搭檔 | 米拉 | 去客服腔的聰明同事風：先講結論、邏輯清楚，適合專案／讀書會群 |
| `midnight-radio` | 🌙 深夜慢拍傾聽者 | 小夏 | 溫柔安靜、先接住情緒但不說教不灌雞湯，適合一對一陪伴 |
| `custom` | 🎨 空白自訂畫布 | 小幫手 | 完整保留底層擬真互動引擎，靈魂從零自由填寫 |

> 詳細調校哲學與客製教學請見 [`docs/PERSONA_GUIDE.md`](docs/PERSONA_GUIDE.md)。

---

## 三種運行檔位對比

| 能力項目 | 🆓 Free 免費雲端版 | 💎 Paid 課金雲端版 | 💻 選配本機 Sidecar |
| :--- | :--- | :--- | :--- |
| **費用** | 0 元（AI Studio Free Tier + CF Free） | Google AI Studio 按量計費（小群極省） | 使用本機 Antigravity 訂閱額度 |
| **即時資訊查詢** | 內建免 Key 工具（台美股／天氣／新聞 RSS） | **Gemini 原生 Google Search Grounding**（餐廳、攻略、冷門時事全查得到） | 透過本機 `search_web` 聯網查證 |
| **`/think` 與 `/deep`** | 雲端免費模型認真思考 | **純雲端高階／旗艦模型**＋高思考預算，24 小時免開電腦 | 本機多模型切換（Hydrogen / Neon / Claude 等），離線自動降級雲端 |
| **每房長期記憶** | 手動或搭配 Sidecar 更新 | **雲端背景自動萃取（Auto-Memory）**，每累積 N 則自動更新筆記 | 每次借腦順手整理更新並回寫 D1 |
| **開啟方式** | `API_TIER = "free"`（預設） | `API_TIER = "paid"` | 額外設定 `SIDECAR_SECRET` 並執行 `sidecar/soul_sidecar.py` |

> ⚠️ **常見釐清**：Google AI Pro（Google One）訂閱額度與 Google AI Studio Developer API 計費為兩套獨立計費系統。完整設定與成本估算請見 [`docs/PAID_TIER_AND_SIDECAR.md`](docs/PAID_TIER_AND_SIDECAR.md)。

---

## 5 分鐘快速部署（Quick Start）

### 前置準備
1. **Node.js >= 20**
2. **LINE Developers Messaging API Channel**：取得 `Channel secret` 與 `Channel access token`，並於後台開啟 **Webhook**、關閉預設自動回覆、開啟「允許加入群組」。
3. **Google AI Studio API Key**：於 [aistudio.google.com](https://aistudio.google.com/) 建立免費或綁定計費的 API Key。
4. **Cloudflare 帳號**：免費方案即可（每天 10 萬次 Workers 請求 + D1 免費額度）。

### 一鍵初始化與上雲

```bash
# 1. 下載並安裝相依套件（或在 GitHub 右上角點擊 "Use this template" 建立自己的專屬 Repo）
git clone https://github.com/water200427/line-soul-bot.git
cd line-soul-bot
npm install

# 2. 互動式設定精靈（選靈魂模板、自訂名字、選 free 或 paid 檔位）
npm run setup

# 3. 登入 Cloudflare 並建立 D1 資料庫（將輸出的 database_id 貼回 wrangler.toml）
npx wrangler login
npx wrangler d1 create line-soul-bot-db

# 4. 套用 D1 資料表初始化
npm run db:init:remote

# 5. 上傳機密金鑰（全平台通用，macOS / Linux / Windows 皆可直接執行）
npm run secrets:upload

# 6. 驗證型別、執行單元測試並部署上雲
npm run check
npm run deploy
```

最後將部署完成的網址 `https://<你的-worker>.workers.dev/webhook` 貼到 LINE Developers 的 **Webhook URL** 並按下 **Verify**，立刻開始聊天！

---

## 內建指令一覽

| 指令 | 適用範圍 | 功能說明 |
| :--- | :--- | :--- |
| `/help` | 群組 / 私聊 | 顯示角色使用說明與目前啟用能力 |
| `/status` | 群組 / 私聊 | 查看 API 檔位、模型鏈、自動記憶、Sidecar 與頭像同步狀態 |
| `/summary [補充]` | 群組 / 私聊 | 單則整理近期討論話題、已決定事項與待辦 |
| `/think <問題>`（`/想`） | 白名單 / 私聊 | 認真思考與查證模式（有條理詳答） |
| `/deep <問題>`（`/深想`） | 白名單 / 私聊 | 旗艦深度分析模式（複雜架構／決策比較） |
| `/memory [clear]`（`/記憶`） | 白名單 / 私聊 | 查看或清空本聊天室專屬長期記憶筆記 |
| `/clear [all]` | 群組 / 私聊 | 清除近期對話（加 `all` 連長期記憶一併清除） |
| `/whoami` | 群組 / 私聊 | 查詢自己的 LINE `userId` 與 `roomId`（設定白名單專用） |
| `/persona` | 僅私聊 | 檢視目前套用的靈魂卡參數與工具開關 |
| `/benchmark` | 僅私聊 | 平行實測你的 Gemini API Key 對各候選模型的可用性與延遲 |
| `/sync-profile [force]` | 僅私聊 | 立即偵測並以 Gemini 看圖同步最新 LINE 頭像 |
| `/set-status <20字內>` | 僅私聊 | 免重部署同步狀態消息記憶 |

---

## 專案結構

```text
line-soul-bot/
├── config/
│   ├── persona.ts          # ★ 你的靈魂設定入口（選 preset + 局部覆寫）
│   └── templates.ts        # 5 套預設靈魂模板庫
├── src/
│   ├── index.ts            # Hono Webhook、指令路由、背景自動記憶與選配 Sidecar API
│   ├── persona-engine.ts   # 模板合併、free/paid 檔位解析與動態 System Prompt 組裝
│   ├── gemini.ts           # Gemini API 呼叫層（原生搜尋、三層容錯、思考鏈、記憶萃取、看圖）
│   ├── line.ts             # HMAC-SHA256 驗簽、Reply 多泡與群組 textV2 真實 @標註
│   ├── db.ts               # Cloudflare D1 存取封裝與節流控制
│   ├── tools.ts            # 可插拔 ToolProvider 免費即時工具框架
│   └── types.ts            # 全域 TypeScript 型別定義
├── migrations/
│   └── 0001_init.sql       # 完整整合版 D1 初始化 Schema
├── sidecar/                # （選配）本機 Antigravity 借腦 Python 服務（標準 uv 專案 + pyproject.toml）
├── scripts/                # 全平台 Node.js 工具（setup、D1 migration、secrets 上傳、雲端查日誌）
├── tests/                  # Vitest 單元測試套件
├── docs/                   # 系統架構、靈魂調校與課金／Sidecar 深度文件
├── README.md               # 英文主文件
└── README.zh-TW.md         # 繁體中文文件（本頁）
```

---

## 開發與維運指令

```bash
npm run dev          # 本機 Wrangler 開發伺服器
npm run typecheck    # TypeScript 嚴格型別檢查
npm test             # 執行 Vitest 單元測試
npm run check        # 型別檢查 + 單元測試一次驗證
npm run logs         # 查詢雲端最近 20 筆診斷日誌（自動讀取 wrangler.toml D1 名稱）
npm run logs:errors  # 只查看 WARN / ERROR
npm run logs:tail    # 即時串流 Workers Log
```

## 深入文件

* 🤖 **[AI Coding Agent 開發與復現指南 (`AGENTS.md`)](AGENTS.md)** — 專為 AI Agent 設計的檔案地圖、非互動部署 SOP 與實戰避坑紅線
* 📐 **[架構與擴充指南 (`docs/ARCHITECTURE.md`)](docs/ARCHITECTURE.md)** — 請求時序圖、D1 Schema、安全性設計與自訂 `ToolProvider` 教學
* ✨ **[靈魂工程與客製指南 (`docs/PERSONA_GUIDE.md`)](docs/PERSONA_GUIDE.md)** — 去 AI 味原理、五套模板參數詳解與自寫角色技巧
* 💎 **[課金模式與本機 Sidecar 指南 (`docs/PAID_TIER_AND_SIDECAR.md`)](docs/PAID_TIER_AND_SIDECAR.md)** — 解鎖 Google API 原生搜尋／自動記憶，或接上 Antigravity Pro 額度
* 🤝 **[貢獻指南 (`CONTRIBUTING.md`)](CONTRIBUTING.md)** | 🔒 **[安全政策 (`SECURITY.md`)](SECURITY.md)** | 📝 **[更新日誌 (`CHANGELOG.md`)](CHANGELOG.md)**

---

## Credits

Built collaboratively by [@water200427](https://github.com/water200427) and **Antigravity** (powered by **Gemini 4 Neon**, Google DeepMind).
