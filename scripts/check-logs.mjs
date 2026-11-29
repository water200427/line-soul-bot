#!/usr/bin/env node
/**
 * 跨平台雲端診斷日誌查詢工具（支援 macOS / Linux / Windows，零外部相依）
 * 自動讀取 wrangler.toml 中的 D1 database_name。
 *
 * 用法：
 *   node scripts/check-logs.mjs [--limit 20] [--errors] [--tail]
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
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

function parseArgs(argv) {
  let limit = 20;
  let errorsOnly = false;
  let tail = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--errors' || arg === '-e') {
      errorsOnly = true;
    } else if (arg === '--tail' || arg === '-t') {
      tail = true;
    } else if (arg === '--limit' || arg === '-n') {
      const next = Number(argv[i + 1]);
      if (Number.isFinite(next) && next > 0) {
        limit = Math.min(200, Math.floor(next));
        i += 1;
      }
    }
  }
  return { limit, errorsOnly, tail };
}

function readDbName() {
  const tomlPath = path.join(rootDir, 'wrangler.toml');
  if (fs.existsSync(tomlPath)) {
    const raw = fs.readFileSync(tomlPath, 'utf-8');
    const match = raw.match(/database_name\s*=\s*"([^"]+)"/);
    if (match?.[1]?.trim()) {
      return match[1].trim();
    }
  }
  return 'line-soul-bot-db';
}

function formatTaipeiTime(ms) {
  const d = new Date(Number(ms));
  if (Number.isNaN(d.getTime())) return '-';
  return new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(d);
}

function main() {
  const { limit, errorsOnly, tail } = parseArgs(process.argv.slice(2));
  const { cmd, prefixArgs, isWin } = resolveWranglerCommand();

  if (tail) {
    console.log('正在開啟 Cloudflare Workers 即時串流日誌 (Ctrl+C 結束)...');
    const res = spawnSync(cmd, [...prefixArgs, 'tail'], {
      cwd: rootDir,
      stdio: 'inherit',
      shell: isWin,
    });
    process.exit(res.status ?? 0);
  }

  const dbName = readDbName();
  const whereClause = errorsOnly ? "WHERE level IN ('warn', 'error')" : '';
  const sql = `SELECT id, level, event, COALESCE(model, '-') AS model, COALESCE(duration_ms, 0) AS ms, detail, created_at FROM debug_logs ${whereClause} ORDER BY id DESC LIMIT ${limit};`;

  const res = spawnSync(
    cmd,
    [...prefixArgs, 'd1', 'execute', dbName, '--remote', '--json', '--command', sql],
    {
      cwd: rootDir,
      encoding: 'utf-8',
      shell: isWin,
    }
  );

  if ((res.status ?? 1) !== 0) {
    console.error(`[錯誤] 無法讀取雲端 debug_logs (D1=${dbName})：`);
    console.error(res.stderr || res.stdout);
    process.exit(res.status ?? 1);
  }

  const out = res.stdout || '';
  const startIdx = out.indexOf('[');
  if (startIdx < 0) {
    console.log(out);
    return;
  }

  const parsed = JSON.parse(out.slice(startIdx));
  const rows = parsed?.[0]?.results ?? [];
  if (rows.length === 0) {
    console.log('目前雲端 debug_logs 尚無紀錄（先去 LINE 傳一句訊息後再查一次即可）。');
    return;
  }

  const formatted = rows.map((r) => ({
    ID: r.id,
    Time: formatTaipeiTime(r.created_at),
    Level: String(r.level || '').toUpperCase(),
    Event: r.event,
    Model: r.model,
    Ms: `${r.ms}ms`,
    Detail: r.detail,
  }));

  console.table(formatted);
}

main();
