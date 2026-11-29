# AGENTS.md — AI Coding Agent Guide for `line-soul-bot`

This repository is designed to be easily understood, customized, and deployed by AI coding agents (Antigravity, Claude Code, Cursor, Codex, Gemini CLI, etc.) on **macOS, Linux, and Windows**.

---

## 1. Architecture & Fast Codebase Map

`line-soul-bot` is a Cloudflare Workers (Hono + TypeScript) + Cloudflare D1 + Google Gemini API LINE bot template with an optional `uv`-managed local Python Sidecar.

| Path | Responsibility | When to Edit |
| :--- | :--- | :--- |
| `config/persona.ts` | **Primary user config** (`definePersona()`) | Change preset, bot name, keywords, status, tools, or override any persona field |
| `config/templates.ts` | 5 built-in anti-AI-slop persona presets | Add a new reusable preset (also update `PersonaPresetId` in `src/types.ts`) |
| `src/persona-engine.ts` | Merges preset + overrides, resolves `API_TIER` (`free`/`paid`), builds cloud & Sidecar prompts | Modify core system prompt rules or runtime feature resolution |
| `src/gemini.ts` | Gemini REST client: native Google Search Grounding, 3-tier fallback chain, `/think` & `/deep` thinking budgets, Auto-Memory extraction, avatar vision, `/benchmark` | Adjust model routing, timeouts, or Gemini payload behavior |
| `src/tools.ts` | Pluggable keyless `ToolProvider` registry (TWSE, Yahoo Finance, Open-Meteo, Google News RSS) | Add custom external data providers |
| `src/line.ts` | Web Crypto HMAC-SHA256 verification, Reply API multi-bubble sender, LINE `textV2` real `@mentions`, Push fallback, media/avatar fetch | Adjust LINE message payload or media handling |
| `src/db.ts` | Cloudflare D1 queries (120-msg room cap, 200-log cap, profile cache, room memories, Sidecar queue) | Extend D1 persistence or query logic |
| `src/index.ts` | Hono routes (`/`, `/webhook`, `/api/sidecar/*`), slash commands, event dispatcher, background Auto-Memory | Add new slash commands or webhook event handlers |
| `migrations/0001_init.sql` | Consolidated single-file D1 SQLite schema | Schema changes (add `0002_*.sql` if modifying an already-deployed DB) |
| `sidecar/soul_sidecar.py` | Optional local Antigravity thinking bridge (PEP 723 + `sidecar/pyproject.toml`, zero runtime deps) | Customize local Sidecar model map or polling behavior |
| `wrangler.toml` | Worker vars (`API_TIER`, model IDs, feature flags) and D1 binding | Configure tier (`free`/`paid`), models, worker name, and D1 `database_id` |

---

## 2. Non-Interactive Reproduction Runbook (Agent-First)

> **CRITICAL FOR AGENTS**: Do **NOT** execute `npm run setup` or `npm run secrets:upload` inside a non-interactive agent shell — both scripts block on interactive `readline` stdin prompts designed for humans. Instead, edit config files directly and use non-interactive CLI flags as shown below.

### Human-in-the-Loop Checkpoints (Ask the User First)
An agent **cannot** perform these 4 external browser/account steps autonomously — ask the user to complete or provide them:
1. **LINE Messaging API credentials**: `LINE_CHANNEL_SECRET` and `LINE_CHANNEL_ACCESS_TOKEN` from LINE Developers Console (ensure **Use webhook** is ON, **Auto-reply messages** is OFF, and **Allow bot to join group chats** is ON).
2. **Google AI Studio API Key**: `GEMINI_API_KEY` from https://aistudio.google.com/ (Free Tier or Pay-as-you-go billing).
3. **Cloudflare auth**: User must complete browser OAuth via `npx wrangler login` (or supply `CLOUDFLARE_API_TOKEN` in env).
4. **Webhook registration**: After `npm run deploy`, give the user `https://<worker-name>.<subdomain>.workers.dev/webhook` to paste into LINE Developers Console and click **Verify**.

### Automated Agent Steps
1. **Install & verify baseline**:
   ```bash
   npm install
   npm run check
   ```
2. **Customize persona & runtime tier**:
   * Edit `config/persona.ts` directly (select `preset`, update `name`, `triggerKeywords`, `tools`, etc.).
   * Edit `wrangler.toml`: set `name`, `API_TIER` (`"free"` or `"paid"`), and `database_name`.
3. **Provision D1 & apply schema**:
   ```bash
   npx wrangler d1 create <database_name>
   ```
   Copy the returned `database_id` into `wrangler.toml`, then run:
   ```bash
   npm run db:init:remote
   ```
4. **Upload Cloudflare Secrets safely (cross-platform, zero trailing-newline bug)**:
   * Write a temporary UTF-8 (no BOM) JSON file containing the user-provided keys:
     `{"GEMINI_API_KEY":"...","LINE_CHANNEL_SECRET":"...","LINE_CHANNEL_ACCESS_TOKEN":"..."}`
     (optionally include `BOT_ADMIN_USER_IDS` and `SIDECAR_SECRET`).
   * Upload with `npx wrangler secret bulk <tmp.json>` and **immediately delete `<tmp.json>`** afterward.
   * **Windows warning**: Never pipe secrets via PowerShell into `wrangler secret put` — PowerShell may append `\r\n`, causing LINE HMAC signature verification (`401`) failures.
5. **Verify & deploy**:
   ```bash
   npm run check
   npm run deploy
   ```
6. **Post-deploy smoke test (guide the user in LINE DM)**:
   * Send `/status` (verifies D1, tier, models), `/whoami` (returns LINE `userId` for `BOT_ADMIN_USER_IDS`), `/persona`, and `/benchmark` (tests which Gemini models work on their API key).

---

## 3. Hard-Won Guardrails & Pitfalls (Do Not Regress)

### Google Gemini API
* **Never pass `thinkingConfig` to `*lite*` models**: e.g., `gemini-3.5-flash-lite` rejects `thinkingConfig` with `HTTP 400 INVALID_ARGUMENT`. Always keep the `!model.includes('lite')` guard in `src/gemini.ts`.
* **Free Tier Search Quota is 0**: On AI Studio Free Tier, native `tools: [{ google_search: {} }]` returns `HTTP 429`. Keep `API_TIER = "free"` (which resolves `googleSearchEnabled = false` and uses `src/tools.ts` keyless providers) unless the user has enabled billing (`API_TIER = "paid"`).
* **Billing separation**: Google AI Pro (Google One) subscriptions do **not** provide Google AI Studio Developer API paid credits. Pro subscribers who want to use Pro quota without API billing should use the optional `sidecar/` module.
* **Model deprecation safety**: Do not hardcode untested model IDs without checking. Use `/benchmark` in LINE DM to verify live model availability and latency.

### LINE Messaging API
* **Protect the 200/month free Push quota**: All regular DM and group replies MUST use `/v2/bot/message/reply` (unlimited free). Never switch multi-bubble replies to Push API for artificial delays — use `applyNaturalTypingDelay()` before replying instead. Group chat never falls back to Push API.
* **No write API for bot profile**: LINE Messaging API is read-only for bot profile (`GET /v2/bot/info`). Do not attempt to implement API endpoints to change the bot's avatar, display name, or status message.
* **`textV2` safety**: When modifying `src/line.ts`, preserve literal brace escaping (`{` -> `{{`, `}` -> `}}`), member-in-room verification before sending `textV2`, and automatic downgrade to plain `type: "text"` if LINE rejects `textV2`.

### Security & Persona Integrity
* **Secrets hygiene**: Never write real API keys, LINE tokens, personal `database_id`, or absolute home paths (`C:\Users\...`, `/Users/...`) into tracked files. Keep `sidecar/config.json` and `.dev.vars` untracked.
* **Sidecar Prompt-Injection boundary**: In `sidecar/soul_sidecar.py`, keep untrusted LINE chat history strictly wrapped inside `<LINE_CHAT_CONTEXT>` and keep the explicit prohibition on file-write, command-execution, and workspace-read tools.
* **Persona sync contract**: Keep passing `botName` and `personaBlock` inside `agy_jobs.bot_profile_json` so `sidecar/soul_sidecar.py` always inherits `config/persona.ts` dynamically without duplicating persona text in Python.

---

## 4. Common Extension Recipes

### Adding a Pluggable Keyless Tool (`src/tools.ts`)
Implement `ToolProvider` (`id`, `shouldRun(ctx)`, `execute(ctx)`) and append it to `TOOL_PROVIDERS`:
* Always use `fetchWithTimeout(url, 4500)` so external latency never stalls replies.
* Return `null` silently on network/parse errors so normal chat continues uninterrupted.
* Respect `ctx.nativeSearchEnabled` if your provider overlaps with Gemini native Google Search.

### Adding a New Persona Preset (`config/templates.ts`)
1. Add the preset key to `PersonaPresetId` in `src/types.ts`.
2. Add the preset definition to `PERSONA_TEMPLATES` in `config/templates.ts` (avoid customer-support phrasing, define clear `relationshipBoundary` and `identityReplyHint`, support `{{name}}` interpolation).
3. Add the option to `PRESETS` in `scripts/setup.mjs` and verify with `npm run check`.

### Managing the Optional Python Sidecar with `uv`
* `sidecar/` is a standard `uv` project (`sidecar/pyproject.toml` with `[tool.uv] package = false`) and `sidecar/soul_sidecar.py` includes PEP 723 inline metadata.
* Add third-party Python dependencies via `cd sidecar && uv add <package>`.
* Keep zero required runtime dependencies by default so users without `uv` can still run `python3 sidecar/soul_sidecar.py`.

---

## 5. Mandatory Verification Before Finishing or Pushing

Run all applicable checks after every change:

```bash
# 1. TypeScript strict typecheck + Vitest unit tests (13 tests)
npm run check

# 2. Cross-platform CLI scripts syntax check
node --check scripts/setup.mjs
node --check scripts/run-d1-migrations.mjs
node --check scripts/upload-secrets.mjs
node --check scripts/check-logs.mjs

# 3. Optional Sidecar lint + unit tests (if sidecar/ was touched)
cd sidecar && uv run ruff check . && uv run pytest
# Fallback without uv:
python3 -m py_compile sidecar/soul_sidecar.py && python3 -m unittest discover -s sidecar/tests -v
```
