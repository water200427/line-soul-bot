# Changelog

All notable changes to this project will be documented in this file.

## [1.0.0] - 2026-11-29

### Added
- **靈魂模板引擎（`config/templates.ts`、`config/persona.ts`、`src/persona-engine.ts`）**：內建 5 套去 AI 味預設靈魂（`lazy-friend`、`sharp-buddy`、`calm-partner`、`midnight-radio`、`custom`），支援強型別局部欄位覆寫。
- **Free / Paid 雙檔位運行模式**：支援 `API_TIER = "free" | "paid"` 一鍵切換，課金版自動啟用 Gemini 原生 Google Search Grounding、雲端 `/think` & `/deep` 高階思考鏈、以及背景自動長期記憶萃取（Auto-Memory）。
- **可插拔即時工具架構（`src/tools.ts`）**：透過 `ToolProvider` 介面支援參數化台美股自選股、Open-Meteo 台灣 19 縣市天氣與 Google News 繁中 RSS。
- **LINE 原生擬真體驗（`src/line.ts`）**：多則短泡泡拆分、自然打字延遲、群組 `textV2` 真實 `@mention`（含離群驗證與純文字降級）、引用回覆接話、以及背景頭像自動看圖同步。
- **選配本機 Antigravity Sidecar（`sidecar/`）**：標準 `uv` Python 專案（含 `pyproject.toml`、PEP 723 標頭、`ruff` 與 `pytest` 單元測試），零硬編碼動態繼承 Worker 下發之角色規則，離線自動無縫切換雲端。
- **開箱工具與工程品質**：全平台通用（macOS / Linux / Windows）的 `npm run setup` 設定精靈、安全 Secrets 批次上傳與雲端查日誌工具、Vitest 單元測試、Linux/macOS 雙平台 GitHub Actions CI 與完整分層文件。
