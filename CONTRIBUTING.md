# Contributing to line-soul-bot

歡迎提交 Issue 與 Pull Request！無論是新增有趣的靈魂模板、擴充免費即時 `ToolProvider`、修正邊界 Bug 或改善文件都很歡迎。

## 開發環境設置

```bash
npm install
npm run check   # 同時執行 TypeScript 型別檢查與 Vitest 單元測試
```

## 貢獻方向

### 1. 新增靈魂預設模板
* 編輯 `config/templates.ts` 與 `src/types.ts` 中的 `PersonaPresetId`。
* 確保模板文字**避免客服 AI 腔**、明確界定 `relationshipBoundary` 與 `identityReplyHint`，並於 `tests/persona-engine.test.ts` 補上基本解析測試。

### 2. 新增可插拔 `ToolProvider`
* 編輯 `src/tools.ts`，依 `ToolProvider` 介面實作並註冊到 `TOOL_PROVIDERS`。
* 外部網路請求請務必使用 `fetchWithTimeout`（建議 <= 4500ms）且失敗時靜默回傳 `null`，避免拖慢整體回覆。

### 3. 提交規範
* 提交前請務必確認 `npm run check` 全數通過。
* 若有修改 `sidecar/`，請額外在 `sidecar/` 目錄下執行 `uv run ruff check . && uv run pytest`（或 `python3 -m unittest`）。
* **嚴禁提交任何真實金鑰、LINE Token、個人 D1 `database_id` 或本機絕對路徑**。
