#!/usr/bin/env node
/**
 * 自動從 wrangler.toml 解析 D1 database_name 並執行遠端 Migration，避免改名後指令失效。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const wranglerPath = path.join(rootDir, 'wrangler.toml');

if (!fs.existsSync(wranglerPath)) {
  console.error('[錯誤] 找不到 wrangler.toml，請先執行 npm run setup 或複製 wrangler.toml.example。');
  process.exit(1);
}

const raw = fs.readFileSync(wranglerPath, 'utf-8');
const nameMatch = raw.match(/database_name\s*=\s*"([^"]+)"/);
const idMatch = raw.match(/database_id\s*=\s*"([^"]+)"/);
const dbName = nameMatch?.[1]?.trim();
const dbId = idMatch?.[1]?.trim();

if (!dbName) {
  console.error('[錯誤] wrangler.toml 中找不到 database_name 設定。');
  process.exit(1);
}
if (!dbId || dbId === 'REPLACE_WITH_YOUR_D1_DATABASE_ID') {
  console.error(`[錯誤] 請先執行 \`npx wrangler d1 create ${dbName}\` 並將 database_id 填入 wrangler.toml。`);
  process.exit(1);
}

const isWin = process.platform === 'win32';
const bin = path.join(rootDir, 'node_modules', '.bin', isWin ? 'wrangler.cmd' : 'wrangler');
const cmd = fs.existsSync(bin) ? bin : isWin ? 'npx.cmd' : 'npx';
const args = fs.existsSync(bin)
  ? ['d1', 'migrations', 'apply', dbName, '--remote', '-y']
  : ['wrangler', 'd1', 'migrations', 'apply', dbName, '--remote', '-y'];

console.log(`正在對遠端 D1 (${dbName}) 套用 Migrations...`);
const res = spawnSync(cmd, args, { stdio: 'inherit', cwd: rootDir, shell: isWin });
process.exit(res.status ?? 1);
