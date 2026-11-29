# line-soul-bot

> A persona-driven, lifelike LINE group & DM AI companion template on **Cloudflare Workers + D1 + Google Gemini API** — supporting **$0 free-tier hosting**, **paid Gemini API upgrades**, and an **optional `uv`-managed local Antigravity Sidecar**.

[![CI](https://github.com/water200427/line-soul-bot/actions/workflows/ci.yml/badge.svg)](https://github.com/water200427/line-soul-bot/actions/workflows/ci.yml)
[![Platform](https://img.shields.io/badge/Platform-macOS%20%7C%20Linux%20%7C%20Windows-lightgrey)](README.md)
[![Runtime](https://img.shields.io/badge/Runtime-Cloudflare%20Workers%20%2B%20D1-F38020?logo=cloudflare&logoColor=white)](https://workers.cloudflare.com/)
[![Framework](https://img.shields.io/badge/Framework-Hono%20%2B%20TypeScript-3178C6?logo=typescript&logoColor=white)](https://hono.dev/)
[![Model](https://img.shields.io/badge/AI-Google%20Gemini%20API-4285F4?logo=google&logoColor=white)](https://ai.google.dev/)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

🌐 **Language**: **English** | [繁體中文 (Traditional Chinese)](README.zh-TW.md)

---

## Why `line-soul-bot`?

Most LINE AI bots instantly feel like customer-support scripts — walls of `**bold**` Markdown, numbered lists, overly enthusiastic emojis, instant millisecond replies, and hallucinated "shared memories."

`line-soul-bot` cleanly decouples a **lifelike chat engine** from **swappable persona cards**:

* **Human-like Pacing & Anti-AI-Slop**: Splits replies into 1–3 short natural chat bubbles (`|||`), adds word-length-based typing delay (`1.8s–4.5s`), and strips raw Markdown syntax automatically.
* **Strict Memory & Boundaries**: Grounds answers strictly in real room history and per-room long-term memory notes — never fabricates shared past events, and knows how to decline out-of-scope requests naturally.
* **Native Group Chat UX**: Passively buffers group context without interrupting; responds only when `@mentioned`, triggered by custom keywords, or quoted via **Quote Reply** on any of its bubbles. Supports real LINE `textV2` `@mentions` (with live membership checks and plain-text fallback) — all over LINE's **unlimited free Reply API**.
* **Self-Aware Avatar Vision Sync**: Checks its own LINE Official Account `pictureUrl` every 15 minutes in the background; when you change the bot's avatar, Gemini Vision automatically describes the new look and remembers the previous one — zero code changes or redeploys required.
* **Flexible 3-Tier Compute Architecture**: Run 100% free on AI Studio Free Tier, flip one flag (`API_TIER = "paid"`) to unlock native Google Search Grounding + cloud thinking models + background Auto-Memory, or attach the optional local `uv` Antigravity Sidecar.

---

## Architecture Overview

```mermaid
flowchart LR
    U["LINE Group / DM"] -->|Webhook + HMAC-SHA256| W["Cloudflare Worker (Hono)"]
    W <--> D1[("Cloudflare D1\nChat History / Long-Term Memory / Profile / Job Queue")]
    W -->|Pluggable Free Tools| T["ToolProvider\nTWSE / Yahoo / Open-Meteo / RSS"]
    W -->|Free / Paid Tiers| G["Google Gemini API\n3-Tier Fallback / Grounding / Thinking / Vision"]
    S["Optional Local Sidecar\n(uv + Antigravity Pro)"] -.->|D1 Polling / No Tunnel Needed| W
    W -->|Free Reply API\nMulti-Bubble + textV2 @tag| U
```

---

## 5 Built-in Soul Presets (Fully Customizable)

Pick a `preset` in [`config/persona.ts`](config/persona.ts) and override any field (name, trigger keywords, personality traits, tone guardrails, bubble rhythm, temperature, background lore, or stock watchlists):

| Preset ID | Style | Default Name | Personality Vibe |
| :--- | :--- | :--- | :--- |
| `lazy-friend` | 🛋️ Couch-Chilling Friend | 小悠 | Calm, relaxed, attentive everyday friend with subtle dry wit (signature preset) |
| `sharp-buddy` | 😼 Sharp-Tongued Buddy | 阿哲 | Fast-paced, playful dry sarcasm yet always the most reliable friend in lab/friend groups |
| `calm-partner` | 📋 Reliable Co-Pilot | 米拉 | Zero-fluff, conclusion-first teammate for project groups, study circles, and planning |
| `midnight-radio` | 🌙 Late-Night Listener | 小夏 | Gentle, unhurried, empathetic listener — validates feelings without lecturing |
| `custom` | 🎨 Blank Canvas | 小幫手 | Keeps the entire lifelike engine intact so you can craft a persona from scratch |

> Deep dive into persona engineering and tuning: [`docs/PERSONA_GUIDE.md`](docs/PERSONA_GUIDE.md) *(zh-TW)*

---

## Compute Tiers Comparison

| Capability | 🆓 Free Cloud Tier | 💎 Paid Cloud Tier | 💻 Optional Local Sidecar (`uv`) |
| :--- | :--- | :--- | :--- |
| **Cost** | $0 (AI Studio Free Tier + CF Free) | Google AI Studio pay-as-you-go (pennies/mo for small groups) | Uses your local Antigravity subscription quota |
| **Live Information** | Built-in keyless tools (stocks, Taiwan weather, Google News RSS) | **Native Gemini Google Search Grounding** (restaurants, guides, niche live info) | Local `search_web` verification |
| **`/think` & `/deep`** | Cloud free-tier serious mode | **100% Cloud Flagship Models** + high `thinkingBudget` (no PC required) | Multi-model local routing (Hydrogen / Neon / Claude) with auto cloud fallback |
| **Long-Term Memory** | Manual or updated via Sidecar | **Cloud Background Auto-Memory** (distills real facts every N messages) | Updated automatically alongside every `/think` or `/deep` reply |
| **How to Enable** | `API_TIER = "free"` *(default)* | `API_TIER = "paid"` | Set `SIDECAR_SECRET` and run `sidecar/` via `uv` |

> **Billing Note**: Google AI Pro (Google One) subscriptions and Google AI Studio Developer API billing are separate systems. See [`docs/PAID_TIER_AND_SIDECAR.md`](docs/PAID_TIER_AND_SIDECAR.md) *(zh-TW)* for setup details and cost-control tips.

---

## 5-Minute Quick Start

### Prerequisites
1. **Node.js >= 20** (macOS / Linux / Windows)
2. **LINE Developers Messaging API Channel**: Get your `Channel secret` and `Channel access token`, enable **Webhook**, disable default auto-reply, and enable "Allow bot to join group chats."
3. **Google AI Studio API Key**: Create a free or billing-enabled key at [aistudio.google.com](https://aistudio.google.com/).
4. **Cloudflare Account**: Free plan works out of the box (100k Workers requests/day + D1 free tier).

### Setup & Deploy

```bash
# 1. Clone the repo (or click "Use this template" on GitHub to create your own repo)
git clone https://github.com/water200427/line-soul-bot.git
cd line-soul-bot
npm install

# 2. Run the interactive setup wizard (choose preset, name, tools, and free/paid tier)
npm run setup

# 3. Log in to Cloudflare and create your D1 database (paste the database_id into wrangler.toml)
npx wrangler login
npx wrangler d1 create line-soul-bot-db

# 4. Apply remote D1 schema migrations
npm run db:init:remote

# 5. Upload secrets safely (cross-platform: macOS / Linux / Windows)
npm run secrets:upload

# 6. Typecheck, run unit tests, and deploy
npm run check
npm run deploy
```

Paste your deployed endpoint `https://<your-worker>.workers.dev/webhook` into the LINE Developers Console **Webhook URL**, click **Verify**, and start chatting!

---

## Built-in Commands

| Command | Scope | Description |
| :--- | :--- | :--- |
| `/help` | Group / DM | Show persona usage guide and active runtime capabilities |
| `/status` | Group / DM | Inspect API tier, model chain, auto-memory, Sidecar heartbeat, and avatar sync |
| `/summary [note]` | Group / DM | Summarize recent group discussion, decisions, and open action items |
| `/think <prompt>` (`/想`) | Allowlist / DM | Structured reasoning and fact-checking mode |
| `/deep <prompt>` (`/深想`) | Allowlist / DM | Flagship deep analysis mode for complex decisions or architecture |
| `/memory [clear]` (`/記憶`) | Allowlist / DM | Inspect or clear the room's long-term memory notes |
| `/clear [all]` | Group / DM | Clear short-term chat buffer (add `all` to also wipe long-term memory) |
| `/whoami` | Group / DM | Display your LINE `userId` and `roomId` for allowlist configuration |
| `/persona` | DM only | View active persona card parameters and enabled tool providers |
| `/benchmark` | DM only | Benchmark candidate Gemini models' latency and availability on your API key |
| `/sync-profile [force]` | DM only | Manually trigger LINE avatar vision sync immediately |
| `/set-status <text>` | DM only | Sync the bot's status message memory (max 20 chars) without redeploying |

---

## Project Structure

```text
line-soul-bot/
├── config/
│   ├── persona.ts          # ★ Single entry point for persona selection & partial overrides
│   └── templates.ts        # 5 curated anti-AI-slop persona presets
├── src/
│   ├── index.ts            # Hono webhook, command router, auto-memory, optional Sidecar API
│   ├── persona-engine.ts   # Preset merger, free/paid feature resolver & dynamic prompt builder
│   ├── gemini.ts           # Gemini API client (grounding, 3-tier fallback, thinking, vision)
│   ├── line.ts             # HMAC-SHA256 verification, multi-bubble Reply & textV2 @mentions
│   ├── db.ts               # Cloudflare D1 queries, room isolation & throttling
│   ├── tools.ts            # Pluggable ToolProvider framework for free live data
│   └── types.ts            # Shared TypeScript definitions
├── migrations/
│   └── 0001_init.sql       # Consolidated D1 initialization schema
├── sidecar/                # Optional local Antigravity Python bridge (standard uv project)
├── scripts/                # Cross-platform Node.js CLI scripts (setup, migrate, secrets, logs)
├── tests/                  # Vitest unit test suite
├── docs/                   # Architecture, Persona Guide & Paid/Sidecar documentation
├── README.md               # English README (default)
└── README.zh-TW.md         # Traditional Chinese README
```

---

## Development & Operations

```bash
npm run dev          # Local Wrangler dev server
npm run typecheck    # Strict TypeScript typecheck
npm test             # Run Vitest unit tests
npm run check        # Run typecheck + unit tests
npm run logs         # View latest 20 cloud diagnostic logs from D1
npm run logs:errors  # Filter WARN / ERROR logs only
npm run logs:tail    # Stream live Cloudflare Workers logs
```

For the optional Python Sidecar (`sidecar/`):

```bash
cd sidecar
uv run ruff check .
uv run pytest
```

## Documentation

* 🤖 **[AI Agent Guide (`AGENTS.md`)](AGENTS.md)** — Fast codebase map, non-interactive agent deployment runbook, and Gemini/LINE guardrails
* 📐 **[Architecture & Extension Guide (`docs/ARCHITECTURE.md`)](docs/ARCHITECTURE.md)** *(zh-TW)* — Request sequence diagram, D1 schema, security boundaries, and custom `ToolProvider` guide
* ✨ **[Persona Engineering Guide (`docs/PERSONA_GUIDE.md`)](docs/PERSONA_GUIDE.md)** *(zh-TW)* — Why the prompts avoid AI-slop and how to craft your own persona
* 💎 **[Paid Tier & Local `uv` Sidecar Guide (`docs/PAID_TIER_AND_SIDECAR.md`)](docs/PAID_TIER_AND_SIDECAR.md)** *(zh-TW)* — Unlocking native Google Search / Auto-Memory or bridging Antigravity Pro
* 🤝 **[Contributing (`CONTRIBUTING.md`)](CONTRIBUTING.md)** | 🔒 **[Security Policy (`SECURITY.md`)](SECURITY.md)** | 📝 **[Changelog (`CHANGELOG.md`)](CHANGELOG.md)**

---

## Credits

Built collaboratively by [@water200427](https://github.com/water200427) and **Antigravity** (powered by **Gemini 4 Neon**, Google DeepMind).
