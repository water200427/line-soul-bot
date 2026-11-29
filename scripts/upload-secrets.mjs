#!/usr/bin/env node
/**
 * 跨平台安全批次上傳 Cloudflare Secrets（支援 macOS / Linux / Windows，零外部相依）
 * 透過無 BOM UTF-8 暫存 JSON 呼叫 `wrangler secret bulk` 並在 finally 立刻刪除暫存檔，
 * 同時避開不同作業系統殼層換行字元與跳脫問題。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { spawnSync } from 'node:child_process';
import { stdin as input, stdout as output } from 'node:process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function resolveWranglerCommand() {
  const isWin = process.platform === 'win32';
  const localBin = path.join(rootDir, 'node_modules', '.bin', isWin ? 'wrangler.cmd' : 'wrangler');
  if (fs.existsSync(localBin)) {
    return { cmd: localBin, prefixArgs: [], isWin };
  }
  return { cmd: isWin ? 'npx.cmd' : 'npx', prefixArgs: ['wrangler'], isWin };
}

async function main() {
  const rl = readline.createInterface({ input, output });
  const secrets = {};

  try {
    console.log('\n====================================================');
    console.log('  🔐 Cloudflare Secrets 安全批次上傳工具 (macOS / Linux / Windows)');
    console.log('====================================================');
    console.log('提示：留空的選填欄位不會覆蓋雲端既有值；暫存檔會在完成後立即銷毀。\n');

    const geminiKey = (await rl.question('1. GEMINI_API_KEY（必填，Google AI Studio Key）: ')).trim();
    if (geminiKey) secrets.GEMINI_API_KEY = geminiKey;

    const lineSecret = (await rl.question('2. LINE_CHANNEL_SECRET（必填）: ')).trim();
    if (lineSecret) secrets.LINE_CHANNEL_SECRET = lineSecret;

    const lineToken = (await rl.question('3. LINE_CHANNEL_ACCESS_TOKEN（必填）: ')).trim();
    if (lineToken) secrets.LINE_CHANNEL_ACCESS_TOKEN = lineToken;

    const adminIds = (
      await rl.question('4. BOT_ADMIN_USER_IDS（選填，逗號分隔 LINE userId 或填 * 開放全員，可先略過）: ')
    ).trim();
    if (adminIds) secrets.BOT_ADMIN_USER_IDS = adminIds;

    const sidecarSecret = (
      await rl.question('5. SIDECAR_SECRET（選填，僅搭配本機 Antigravity Sidecar 時需要，可略過）: ')
    ).trim();
    if (sidecarSecret) secrets.SIDECAR_SECRET = sidecarSecret;
  } finally {
    rl.close();
  }

  const keys = Object.keys(secrets);
  if (keys.length === 0) {
    console.log('\n沒有輸入任何金鑰，已取消上傳。');
    return;
  }

  const tmpFile = path.join(rootDir, `secrets.tmp.${crypto.randomUUID()}.json`);
  try {
    fs.writeFileSync(tmpFile, JSON.stringify(secrets, null, 2), {
      encoding: 'utf-8',
      mode: 0o600,
    });

    const { cmd, prefixArgs, isWin } = resolveWranglerCommand();
    console.log(`\n正在批次上傳 ${keys.length} 組 Secrets 至 Cloudflare Workers...`);
    const res = spawnSync(cmd, [...prefixArgs, 'secret', 'bulk', tmpFile], {
      cwd: rootDir,
      stdio: 'inherit',
      shell: isWin,
    });

    if ((res.status ?? 1) === 0) {
      console.log('\n✅ Secrets 上傳完成！');
    } else {
      console.error('\n❌ 上傳失敗，請確認已執行 `npx wrangler login` 且 wrangler.toml 設定正確。');
      process.exit(res.status ?? 1);
    }
  } finally {
    if (fs.existsSync(tmpFile)) {
      try {
        fs.unlinkSync(tmpFile);
      } catch {
        // ignore cleanup error
      }
    }
  }
}

main().catch((err) => {
  console.error('上傳發生錯誤:', err);
  process.exit(1);
});
