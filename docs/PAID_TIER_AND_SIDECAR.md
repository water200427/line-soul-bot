# 課金升級模式與選配本機 Sidecar 指南

本專案支援三種算力與查證模式，可視你的預算與使用習慣自由切換，且**隨時可無痛升降級**。

---

## 重要觀念：Google AI Pro 訂閱 vs Google AI Studio API 計費

許多第一次接 Google API 的開發者容易混淆這兩者：

* **Google AI Pro（Google One 家庭方案）**：涵蓋 Gemini 網頁版、App、以及 **Antigravity** 等訂閱額度，**不會自動轉為 Google AI Studio API 的付費額度**。
* **Google AI Studio API**：分為 **Free Tier（免費層）** 與 **Pay-as-you-go（GCP Billing 按量計費）**。

因此如果你（或家庭群組成員）擁有 Google AI Pro，有兩種讓機器人大幅進化的路線：
1. **路線 1（最省心、24 小時純雲端）**：在 Google AI Studio 綁定 Billing 開啟 Pay-as-you-go，並將 `wrangler.toml` 設為 `API_TIER = "paid"`。
2. **路線 2（零額外 API 費用）**：雲端保持 `API_TIER = "free"`，並在開電腦時啟用**選配本機 Antigravity Sidecar**，把 Pro 訂閱額度無縫借給 `/think` 與 `/deep`！
3. **當然也可以兩者並用**：開電腦時優先走 Sidecar，關電腦時無縫退回雲端 `paid` 思考模式。

---

## 一、開啟 Google API 課金強化模式（`API_TIER = "paid"`）

### 1. 解鎖了什麼？
只要在 [`wrangler.toml`](../wrangler.toml) 將 `API_TIER = "paid"` 並重新 `npm run deploy`，會自動啟用三大升級：

1. **Gemini 原生 Google Search Grounding**：
   * 不再受限於免費工具（台美股／天氣／RSS 新聞），任何冷門餐廳營業時間、菜單、機票、最新梗、商品評測、技術文件版本都能直接由 Gemini 聯網查證。
2. **純雲端 `/think` 與 `/deep` 深度思考模型**：
   * `/think`：使用 `GEMINI_THINK_MODEL`（思考預算 `2048`）＋原生搜尋。
   * `/deep`：使用 `GEMINI_DEEP_MODEL`（預設 `gemini-3.1-pro-preview`，思考預算 `4096`）＋原生搜尋，失敗自動降級容錯鏈。
   * 建議綁定計費後先在私聊跑一次 `/benchmark`，把測出來速度最快、有 `✅` 的旗艦模型填進 `wrangler.toml`。
3. **雲端背景自動長期記憶萃取（Auto-Memory）**：
   * 每當一個聊天室累積滿 `AUTO_MEMORY_MIN_MESSAGES`（預設 12 則）新訊息且距離上次更新滿 5 分鐘，Worker 會在回覆後於背景呼叫超低成本的 `GEMINI_MEMORY_MODEL`（預設 `gemini-3.5-flash-lite`），自動把群組裡確認過的真實事實（喜好、忌口、綽號、約定）收進 `room_memories`。
   * 零回覆延遲、不重複掃描、每個群組 100% 隔離。

### 2. 費用與荷包保護建議
* 個人或 5～15 人小群組日常使用（日常走 Flash、自動記憶走 Lite、偶爾 `/deep` 走 Pro），每月通常僅需數十至百餘元台幣。
* **白名單保護**：在私聊輸入 `/whoami` 取得自己的 LINE `userId`，將自己與信任的朋友填入 Cloudflare Secret `BOT_ADMIN_USER_IDS`（逗號分隔），即可避免群組內被亂刷 `/deep`。若確定全群信任，可填 `*`。
* **預算告警**：強烈建議於 Google Cloud Console 的 Billing Budgets 設定每月預算上限通知（例如 USD \$5）。

---

## 二、選配：本機 Antigravity Sidecar 借腦（善用 Pro 額度）

若想把本機 Antigravity 的旗艦模型（如 Hydrogen / Neon / Claude）接進 LINE 的 `/think` 與 `/deep`，且**不需要公開 IP、網域或 Cloudflare Tunnel**：

### 步驟 1：產生共用密鑰並上傳至 Cloudflare Secret
準備一組隨機長字串（例如 32 字元以上），透過 `npm run secrets:upload`（或 `npx wrangler secret put SIDECAR_SECRET`）設到雲端 Worker，並同時設定好 `BOT_ADMIN_USER_IDS`。

### 步驟 2：建立本機 `sidecar/config.json`
複製 [`sidecar/config.example.json`](../sidecar/config.example.json) 為 `sidecar/config.json`（已被 `.gitignore` 忽略），填入你的 Worker 網址與剛才同一把 `sidecar_secret`：

```json
{
  "worker_url": "https://my-line-soul-bot.YOUR_SUBDOMAIN.workers.dev",
  "sidecar_secret": "填入與雲端 SIDECAR_SECRET 相同的隨機密鑰",
  "poll_interval_sec": 3.0,
  "job_timeout_sec": 210,
  "max_workers": 2,
  "lock_port": 58429,
  "archive_after_done": true
}
```

### 步驟 3：以 `uv` 管理並註冊至 Antigravity Sidecar 託管

`sidecar/` 為標準 [`uv`](https://docs.astral.sh/uv/) Python 專案（內含 [`pyproject.toml`](../sidecar/pyproject.toml) 與 PEP 723 標頭），跨 macOS / Linux / Windows 都能自動管理 Python 3.11+ 與隔離環境；若想幫 Sidecar 擴充第三方套件（如 `httpx`、`pillow`），只要進入 `sidecar/` 執行 `uv add <package>` 即可。

1. 參考 [`sidecar/sidecar.example.json`](../sidecar/sidecar.example.json)，在 `~/.gemini/config/sidecars/line-soul-sidecar/sidecar.json` 建立設定檔：
   * **推薦使用 `uv`（全平台通用，自動載入 `sidecar/pyproject.toml` 環境）**：
     * `command` 填 `"uv"`（若 macOS GUI 啟動時抓不到 PATH，可改填 `which uv` 的絕對路徑，例如 `"/opt/homebrew/bin/uv"` 或 `"/Users/<帳號>/.local/bin/uv"`）。
     * `args` 將兩個 `/ABSOLUTE/PATH/TO/line-soul-bot/sidecar` 替換為你本機的真實絕對路徑。
   * **備案（未安裝 `uv` 時直接用原生 Python 3.11+）**：
     * 因為預設零第三方執行期相依，也可將 `command` 改為 `"python3"`（macOS / Linux）或 `"python"`（Windows），`args` 只留 `["/ABSOLUTE/PATH/TO/line-soul-bot/sidecar/soul_sidecar.py"]`。
2. （選填）在本機測試 Sidecar 單元測試與程式碼檢查：
   ```bash
   cd sidecar
   uv run pytest
   uv run ruff check .
   ```
3. 於 `~/.gemini/config/config.json` 中啟用 `sidecars.line-soul-sidecar`（`"enabled": true`），並重啟 Antigravity。
4. 在 LINE 輸入 `/status`，看到 **選配本機 Sidecar：🟢 本機在線** 即代表打通！

### 運作保障
* **靈魂自動同步**：Worker 派單時會即時將 `config/persona.ts` 組裝好的角色規則下發給 Sidecar，改人設不需改 Python。
* **關機自動保底**：電腦關機超過 45 秒無心跳時，`/think` 與 `/deep` 自動改走雲端思考模式，服務永不中斷。
* **對話不洗版**：Sidecar 產生的思考對話在送出回覆後會自動標記 `archived: true`。
