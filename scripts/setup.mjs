#!/usr/bin/env node
/**
 * line-soul-bot 跨平台互動式安裝精靈（零外部相依，Node.js >= 20）
 * 引導選擇靈魂模板、自訂名字／自選股與 API 檔位（free / paid），自動產出 config/persona.ts 與 wrangler.toml。
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const PRESETS = [
  {
    id: 'lazy-friend',
    label: '🛋️  慵懶沙發友（經典原型）',
    desc: '文靜鬆弛、偶爾冷靜小吐槽、像窩在沙發順手回訊的細心朋友',
    defaultName: '小悠',
    defaultStatus: '在線放空中。',
  },
  {
    id: 'sharp-buddy',
    label: '😼 嘴硬心軟損友',
    desc: '反應快、精準淡淡吐槽但永遠最靠譜，最適合實驗室／死黨群',
    defaultName: '阿哲',
    defaultStatus: '有事直說，別只打在嗎。',
  },
  {
    id: 'calm-partner',
    label: '📋 低調靠譜搭檔',
    desc: '去客服腔的聰明同事風格：重結論與邏輯，適合專案／讀書會／揪團群',
    defaultName: '米拉',
    defaultStatus: '先講結論，細節放後面。',
  },
  {
    id: 'midnight-radio',
    label: '🌙 深夜慢拍傾聽者',
    desc: '溫柔安靜、先接住情緒但不說教不灌雞湯，適合一對一陪伴',
    defaultName: '小夏',
    defaultStatus: '慢慢說，我有在聽。',
  },
  {
    id: 'custom',
    label: '🎨 空白自訂畫布',
    desc: '保留底層去 AI 味、反幻覺、多泡與看頭像引擎，性格自由發揮',
    defaultName: '小幫手',
    defaultStatus: '在線待命中。',
  },
];

function escapeSingleQuote(str) {
  return str.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function parseList(raw, fallback) {
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  return trimmed
    .split(/[\s,，、]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

async function main() {
  const rl = readline.createInterface({ input, output });
  try {
    console.log('\n====================================================');
    console.log('  ✨ line-soul-bot 靈魂與部署設定精靈');
    console.log('====================================================\n');

    console.log('【步驟 1/4】請選擇一個靈魂預設模板（之後所有細節都能在 config/persona.ts 微調）：');
    PRESETS.forEach((p, i) => {
      console.log(`  ${i + 1}. ${p.label}`);
      console.log(`     ${p.desc}`);
    });
    const presetIdxRaw = (await rl.question('\n請輸入編號 (預設 1): ')).trim();
    const presetIdx = Math.min(PRESETS.length, Math.max(1, Number(presetIdxRaw || '1') || 1)) - 1;
    const preset = PRESETS[presetIdx];

    console.log(`\n【步驟 2/4】角色基本資料（已選：${preset.label}）`);
    const botName = (await rl.question(`機器人名字 (預設 ${preset.defaultName}): `)).trim() || preset.defaultName;
    const defaultTriggers = [botName, '@bot', '小幫手', '/ai', '/bot', '/問'];
    const triggersRaw = await rl.question(
      `群組喚醒詞，以逗號分隔 (預設 ${defaultTriggers.join(', ')}): `
    );
    const triggerKeywords = parseList(triggersRaw, defaultTriggers);
    const statusMsg =
      (await rl.question(`預設狀態消息，上限 20 字 (預設 ${preset.defaultStatus}): `)).trim() ||
      preset.defaultStatus;

    console.log('\n【步驟 3/4】Google Gemini API 方案檔位與內建工具');
    console.log('  1. free — 0 元免費層（免費三層模型＋內建免費天氣／新聞／股市工具）');
    console.log('  2. paid — Google AI Studio 課金強化（自動開原生 Google 搜尋＋雲端 /think /deep＋自動長期記憶）');
    const tierChoice = (await rl.question('請選擇檔位 1 或 2 (預設 1): ')).trim();
    const apiTier = tierChoice === '2' || tierChoice.toLowerCase() === 'paid' ? 'paid' : 'free';

    const enableStocksRaw = (await rl.question('是否啟用免費台美股即時查詢工具？(Y/n，預設 Y): '))
      .trim()
      .toLowerCase();
    const stocksEnabled = enableStocksRaw !== 'n' && enableStocksRaw !== 'no';
    let twWatchlist = ['0050', '2330'];
    let usWatchlist = ['NVDA', 'VOO'];
    if (stocksEnabled) {
      const twRaw = await rl.question('台股自選股代號，逗號分隔 (預設 0050,2330): ');
      twWatchlist = parseList(twRaw, twWatchlist);
      const usRaw = await rl.question('美股自選股代號，逗號分隔 (預設 NVDA,VOO): ');
      usWatchlist = parseList(usRaw, usWatchlist).map((s) => s.toUpperCase());
    }

    console.log('\n【步驟 4/4】Cloudflare Workers 與 D1 設定');
    const workerName =
      (await rl.question('Cloudflare Worker 名稱 (預設 my-line-soul-bot): ')).trim() ||
      'my-line-soul-bot';
    const dbName =
      (await rl.question('Cloudflare D1 資料庫名稱 (預設 line-soul-bot-db): ')).trim() ||
      'line-soul-bot-db';
    const dbId =
      (await rl.question('若已建立 D1，請貼上 database_id（尚未建立請直接按 Enter 略過）: ')).trim() ||
      'REPLACE_WITH_YOUR_D1_DATABASE_ID';

    const personaTs = `import type { PersonaConfigInput } from '../src/types';

/**
 * 輔助函式：提供完整 TypeScript 型別檢查與 IDE 自動補全
 */
export function definePersona(config: PersonaConfigInput): PersonaConfigInput {
  return config;
}

/**
 * 由 \`npm run setup\` 生成，隨時可直接手動微調任何欄位後 \`npm run deploy\`
 */
export const USER_PERSONA_CONFIG = definePersona({
  preset: '${preset.id}',
  name: '${escapeSingleQuote(botName)}',
  triggerKeywords: [${triggerKeywords.map((k) => `'${escapeSingleQuote(k)}'`).join(', ')}],
  defaultStatusMessage: '${escapeSingleQuote(statusMsg)}',
  tools: {
    weather: true,
    news: true,
    twStocks: ${stocksEnabled},
    usStocks: ${stocksEnabled},
    twWatchlist: [${twWatchlist.map((c) => `'${escapeSingleQuote(c)}'`).join(', ')}],
    usWatchlist: [${usWatchlist.map((s) => `'${escapeSingleQuote(s)}'`).join(', ')}],
  },
  // 需要更深入客製時，取消以下任意欄位的註解即可覆寫預設模板：
  // corePersonality: '...',
  // toneGuidelines: '...',
  // relationshipBoundary: '...',
  // identityReplyHint: '...',
  // bubbleStyle: 'short-burst',
  // temperature: 0.72,
  // backgroundLore: '...',
  // extraRules: [],
});
`;

    const wranglerToml = `name = "${workerName}"
main = "src/index.ts"
compatibility_date = "2026-11-01"

[observability]
enabled = true

[vars]
# "free"（0 元免費層）或 "paid"（Google AI Studio Pay-as-you-go 課金強化）
API_TIER = "${apiTier}"

# 日常對話三層自動容錯模型鏈（上線後可在私聊輸入 /benchmark 實測你的 API Key）
GEMINI_PRIMARY_MODEL = "gemini-3-flash-preview"
GEMINI_SECONDARY_MODEL = "gemini-3.6-flash"
GEMINI_FALLBACK_MODEL = "gemini-3.5-flash-lite"

# 雲端 /think、/deep 與背景長期記憶模型
GEMINI_THINK_MODEL = "gemini-3-flash-preview"
GEMINI_DEEP_MODEL = "gemini-3.1-pro-preview"
GEMINI_MEMORY_MODEL = "gemini-3.5-flash-lite"

# "auto" 會依 API_TIER 自動切換（free=false, paid=true），也可強制改為 "true" / "false"
ENABLE_GOOGLE_SEARCH = "auto"
AUTO_MEMORY_ENABLED = "auto"
AUTO_MEMORY_MIN_MESSAGES = "12"

MAX_HISTORY_MESSAGES = "100"
TYPING_DELAY_ENABLED = "true"
BOT_TRIGGER_KEYWORDS = ""

[[d1_databases]]
binding = "DB"
database_name = "${dbName}"
database_id = "${dbId}"
migrations_dir = "migrations"
`;

    fs.writeFileSync(path.join(rootDir, 'config', 'persona.ts'), personaTs, 'utf-8');
    fs.writeFileSync(path.join(rootDir, 'wrangler.toml'), wranglerToml, 'utf-8');

    console.log('\n✅ 已自動更新 config/persona.ts 與 wrangler.toml！');
    console.log('\n接下來只要執行這 4 步就能讓機器人上線：');
    if (dbId === 'REPLACE_WITH_YOUR_D1_DATABASE_ID') {
      console.log(`  1. 建立 D1 並把回傳的 database_id 貼回 wrangler.toml：`);
      console.log(`     npx wrangler login`);
      console.log(`     npx wrangler d1 create ${dbName}`);
    } else {
      console.log('  1. D1 database_id 已設定完成');
    }
    console.log('  2. 套用雲端資料表初始化：');
    console.log('     npm run db:init:remote');
    console.log('  3. 安全上傳 3 把機密金鑰（全平台通用：macOS / Linux / Windows）：');
    console.log('     npm run secrets:upload');
    console.log('  4. 檢查型別、測試並部署上雲：');
    console.log('     npm run check && npm run deploy');
    console.log('\n最後把部署出來的 https://<worker>.workers.dev/webhook 貼到 LINE Developers 後台就完成了！\n');
  } finally {
    rl.close();
  }
}

main().catch((err) => {
  console.error('Setup 失敗:', err);
  process.exit(1);
});
