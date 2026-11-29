-- ============================================================
-- line-soul-bot 完整初始化 Schema（Cloudflare D1 / SQLite）
-- ============================================================

-- 1. 群組／聊天室短期對話記憶（各聊天室完全隔離）
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id TEXT NOT NULL,
  line_message_id TEXT,
  role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
  user_id TEXT,
  display_name TEXT NOT NULL DEFAULT '成員',
  message_type TEXT NOT NULL DEFAULT 'text',
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_messages_room_id ON messages (room_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_messages_line_msg_id ON messages (line_message_id);

-- 2. 群組成員暱稱快取（減少 LINE Profile API 請求並支援真實 @tag）
CREATE TABLE IF NOT EXISTS user_profiles (
  room_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (room_id, user_id)
);

-- 3. 雲端除錯診斷日誌（自動只保留最新 200 筆，不記錄金鑰與對話全文）
CREATE TABLE IF NOT EXISTS debug_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  level TEXT NOT NULL CHECK(level IN ('info', 'warn', 'error')),
  event TEXT NOT NULL,
  room_id TEXT,
  model TEXT,
  detail TEXT NOT NULL,
  duration_ms INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_debug_logs_created ON debug_logs (id DESC);

-- 4. 機器人頭像與狀態消息快取（單列，支援自動看圖同步與舊頭像記憶）
CREATE TABLE IF NOT EXISTS bot_profile_state (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  display_name TEXT,
  avatar_url TEXT,
  avatar_description TEXT,
  previous_avatar_description TEXT,
  status_message TEXT,
  avatar_updated_at INTEGER,
  last_checked_at INTEGER NOT NULL DEFAULT 0
);

-- 5. 每聊天室專屬長期記憶筆記（雲端與選配 Sidecar 共享、各房嚴格隔離）
CREATE TABLE IF NOT EXISTS room_memories (
  room_id TEXT PRIMARY KEY,
  memory_text TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT,
  last_summarized_msg_id INTEGER NOT NULL DEFAULT 0
);

-- 6. 選配本機 Antigravity Sidecar 心跳與在線狀態（單列）
CREATE TABLE IF NOT EXISTS sidecar_status (
  id TEXT PRIMARY KEY,
  last_seen_at INTEGER NOT NULL,
  host_info TEXT,
  sidecar_version TEXT
);

-- 7. 選配本機 Antigravity Sidecar 任務佇列（無須對外開 Port 或 Tunnel）
CREATE TABLE IF NOT EXISTS agy_jobs (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  is_group INTEGER NOT NULL,
  source_json TEXT NOT NULL,
  sender_user_id TEXT NOT NULL,
  sender_name TEXT NOT NULL,
  command TEXT NOT NULL,
  requested_model TEXT NOT NULL,
  user_prompt TEXT NOT NULL,
  reply_token TEXT NOT NULL,
  quote_token TEXT,
  quoted_speaker TEXT,
  quoted_content TEXT,
  media_line_message_id TEXT,
  media_type TEXT,
  history_json TEXT NOT NULL,
  members_json TEXT,
  memory_text TEXT,
  bot_profile_json TEXT,
  live_context_text TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  conversation_id TEXT,
  model_used TEXT,
  result_text TEXT,
  error_message TEXT,
  created_at INTEGER NOT NULL,
  claimed_at INTEGER,
  completed_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_agy_jobs_status_created
  ON agy_jobs (status, created_at ASC);
