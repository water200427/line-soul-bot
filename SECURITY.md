# Security Policy

## 機密與隱私保護原則

1. **零硬編碼金鑰**：所有敏感憑證（`GEMINI_API_KEY`、`LINE_CHANNEL_SECRET`、`LINE_CHANNEL_ACCESS_TOKEN`、`BOT_ADMIN_USER_IDS`、`SIDECAR_SECRET`）一律存放於 Cloudflare Workers Secrets，絕不寫入 `wrangler.toml` 或原始碼。
2. **Webhook 嚴格驗簽**：所有進入 `/webhook` 的請求皆須通過 HMAC-SHA256 簽章驗證與常數時間比較（`timingSafeEqual`），驗簽失敗即回傳 `401`。
3. **日誌去敏化**：D1 `debug_logs` 只記錄事件類別、模型名稱、耗時與錯誤摘要，不記錄使用者對話全文或任何金鑰。
4. **選配 Sidecar 隔離**：
   * 本機無須持有 LINE Channel Access Token，媒體由 Worker 代理下載。
   * 傳入本機 Agent 的聊天內容均置於 `<LINE_CHAT_CONTEXT>` 非信任資料區塊，並明文禁止任何檔案寫入、命令執行與工作區讀取。

## 回報安全漏洞

若你發現任何安全漏洞（例如簽章驗證繞過、Prompt Injection 越權或金鑰洩漏風險），請勿直接公開於 Issue，請透過 GitHub Security Advisory 或私下聯繫專案維護者處理。
