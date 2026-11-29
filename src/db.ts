import type {
  AgyJobRecord,
  BotProfileState,
  RoomMember,
  RoomMemory,
  SidecarStatus,
  StoredMessage,
} from './types';

const MAX_STORED_PER_ROOM = 120;
const MAX_DEBUG_LOGS = 200;
const MAX_STORED_AGY_JOBS = 60;
const PROFILE_TTL_MS = 24 * 60 * 60 * 1000;
const HEARTBEAT_WRITE_INTERVAL_MS = 20 * 1000;

/**
 * 儲存一則對話訊息並自動清理過舊紀錄（每聊天室最多保留 120 則）
 */
export async function saveMessage(db: D1Database, msg: StoredMessage): Promise<void> {
  await db
    .prepare(
      `INSERT INTO messages (room_id, line_message_id, role, user_id, display_name, message_type, content, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      msg.room_id,
      msg.line_message_id,
      msg.role,
      msg.user_id,
      msg.display_name,
      msg.message_type,
      msg.content,
      msg.created_at
    )
    .run();

  await db
    .prepare(
      `DELETE FROM messages
       WHERE room_id = ?
         AND id NOT IN (
           SELECT id FROM messages WHERE room_id = ? ORDER BY id DESC LIMIT ?
         )`
    )
    .bind(msg.room_id, msg.room_id, MAX_STORED_PER_ROOM)
    .run();
}

/**
 * 取得近期對話紀錄（由舊到新排序）
 */
export async function getRecentMessages(
  db: D1Database,
  roomId: string,
  limit: number
): Promise<StoredMessage[]> {
  const { results } = await db
    .prepare(
      `SELECT id, room_id, line_message_id, role, user_id, display_name, message_type, content, created_at
       FROM (
         SELECT * FROM messages WHERE room_id = ? ORDER BY id DESC LIMIT ?
       )
       ORDER BY id ASC`
    )
    .bind(roomId, limit)
    .all<StoredMessage>();

  return results ?? [];
}

/**
 * 透過 LINE Message ID 查詢單筆訊息（用於引用回覆辨識）
 */
export async function getMessageByLineId(
  db: D1Database,
  lineMessageId: string
): Promise<StoredMessage | null> {
  const row = await db
    .prepare(
      `SELECT id, room_id, line_message_id, role, user_id, display_name, message_type, content, created_at
       FROM messages
       WHERE line_message_id = ?
       LIMIT 1`
    )
    .bind(lineMessageId)
    .first<StoredMessage>();

  return row ?? null;
}

/**
 * 取得近期 N 秒內最新一則圖片或語音訊息（支援傳完圖後直接提問）
 */
export async function getLatestMediaMessage(
  db: D1Database,
  roomId: string,
  withinSeconds: number
): Promise<StoredMessage | null> {
  const since = Date.now() - withinSeconds * 1000;
  const row = await db
    .prepare(
      `SELECT id, room_id, line_message_id, role, user_id, display_name, message_type, content, created_at
       FROM messages
       WHERE room_id = ?
         AND message_type IN ('image', 'audio')
         AND line_message_id IS NOT NULL
         AND created_at >= ?
       ORDER BY id DESC
       LIMIT 1`
    )
    .bind(roomId, since)
    .first<StoredMessage>();

  return row ?? null;
}

export async function countRoomMessages(db: D1Database, roomId: string): Promise<number> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS cnt FROM messages WHERE room_id = ?`)
    .bind(roomId)
    .first<{ cnt: number }>();

  return row?.cnt ?? 0;
}

export async function countMessagesSinceId(
  db: D1Database,
  roomId: string,
  afterId: number
): Promise<{ count: number; latestId: number }> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS cnt, COALESCE(MAX(id), 0) AS latest_id
       FROM messages
       WHERE room_id = ? AND id > ?`
    )
    .bind(roomId, afterId)
    .first<{ cnt: number; latest_id: number }>();

  return {
    count: row?.cnt ?? 0,
    latestId: row?.latest_id ?? afterId,
  };
}

export async function clearRoomHistory(db: D1Database, roomId: string): Promise<void> {
  await db.prepare(`DELETE FROM messages WHERE room_id = ?`).bind(roomId).run();
}

export async function getCachedDisplayName(
  db: D1Database,
  roomId: string,
  userId: string
): Promise<string | null> {
  const row = await db
    .prepare(
      `SELECT display_name, updated_at FROM user_profiles WHERE room_id = ? AND user_id = ? LIMIT 1`
    )
    .bind(roomId, userId)
    .first<{ display_name: string; updated_at: number }>();

  if (!row) return null;
  if (Date.now() - row.updated_at > PROFILE_TTL_MS) return null;
  return row.display_name;
}

export async function upsertDisplayName(
  db: D1Database,
  roomId: string,
  userId: string,
  displayName: string
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO user_profiles (room_id, user_id, display_name, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(room_id, user_id) DO UPDATE SET
         display_name = excluded.display_name,
         updated_at = excluded.updated_at`
    )
    .bind(roomId, userId, displayName, Date.now())
    .run();
}

export async function getRoomMembers(
  db: D1Database,
  roomId: string,
  limit = 50
): Promise<RoomMember[]> {
  const { results } = await db
    .prepare(
      `SELECT user_id, display_name
       FROM user_profiles
       WHERE room_id = ?
       ORDER BY updated_at DESC
       LIMIT ?`
    )
    .bind(roomId, limit)
    .all<RoomMember>();

  return results ?? [];
}

export async function deleteRoomMember(
  db: D1Database,
  roomId: string,
  userId: string
): Promise<void> {
  await db
    .prepare(`DELETE FROM user_profiles WHERE room_id = ? AND user_id = ?`)
    .bind(roomId, userId)
    .run();
}

/**
 * 寫入雲端診斷日誌（僅保留最新 200 筆，失敗時靜默不影響主流程）
 */
export async function writeDebugLog(
  db: D1Database,
  entry: {
    level: 'info' | 'warn' | 'error';
    event: string;
    roomId?: string | null;
    model?: string | null;
    detail: string;
    durationMs?: number | null;
  }
): Promise<void> {
  try {
    const truncatedDetail =
      entry.detail.length > 500 ? `${entry.detail.slice(0, 500)}...` : entry.detail;

    await db
      .prepare(
        `INSERT INTO debug_logs (level, event, room_id, model, detail, duration_ms, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        entry.level,
        entry.event,
        entry.roomId ?? null,
        entry.model ?? null,
        truncatedDetail,
        entry.durationMs ?? null,
        Date.now()
      )
      .run();

    await db
      .prepare(
        `DELETE FROM debug_logs
         WHERE id NOT IN (SELECT id FROM debug_logs ORDER BY id DESC LIMIT ?)`
      )
      .bind(MAX_DEBUG_LOGS)
      .run();
  } catch {
    // 診斷日誌寫入失敗不應中斷正常回覆
  }
}

export async function getBotProfileState(db: D1Database): Promise<BotProfileState | null> {
  try {
    const row = await db
      .prepare(
        `SELECT display_name, avatar_url, avatar_description, previous_avatar_description,
                status_message, avatar_updated_at, last_checked_at
         FROM bot_profile_state
         WHERE id = 1
         LIMIT 1`
      )
      .first<BotProfileState>();

    return row ?? null;
  } catch {
    return null;
  }
}

export async function touchBotProfileChecked(
  db: D1Database,
  checkedAt: number,
  displayName?: string | null
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO bot_profile_state (id, display_name, last_checked_at)
       VALUES (1, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         display_name = COALESCE(excluded.display_name, bot_profile_state.display_name),
         last_checked_at = excluded.last_checked_at`
    )
    .bind(displayName ?? null, checkedAt)
    .run();
}

export async function upsertBotAvatarProfile(
  db: D1Database,
  params: {
    displayName: string | null;
    avatarUrl: string;
    avatarDescription: string;
    previousAvatarDescription: string | null;
    updatedAt: number;
  }
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO bot_profile_state (
         id, display_name, avatar_url, avatar_description,
         previous_avatar_description, avatar_updated_at, last_checked_at
       )
       VALUES (1, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         display_name = COALESCE(excluded.display_name, bot_profile_state.display_name),
         avatar_url = excluded.avatar_url,
         avatar_description = excluded.avatar_description,
         previous_avatar_description = excluded.previous_avatar_description,
         avatar_updated_at = excluded.avatar_updated_at,
         last_checked_at = excluded.last_checked_at`
    )
    .bind(
      params.displayName,
      params.avatarUrl,
      params.avatarDescription,
      params.previousAvatarDescription,
      params.updatedAt,
      params.updatedAt
    )
    .run();
}

export async function updateBotStatusMessage(
  db: D1Database,
  statusMessage: string
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO bot_profile_state (id, status_message, last_checked_at)
       VALUES (1, ?, 0)
       ON CONFLICT(id) DO UPDATE SET
         status_message = excluded.status_message`
    )
    .bind(statusMessage)
    .run();
}

// ============================================================
// 每房專屬長期記憶（雲端 Auto-Memory 與選配 Sidecar 共享）
// ============================================================

export async function getRoomMemory(db: D1Database, roomId: string): Promise<RoomMemory | null> {
  try {
    const row = await db
      .prepare(
        `SELECT room_id, memory_text, updated_at, updated_by, last_summarized_msg_id
         FROM room_memories
         WHERE room_id = ?
         LIMIT 1`
      )
      .bind(roomId)
      .first<RoomMemory>();
    return row ?? null;
  } catch {
    return null;
  }
}

export async function upsertRoomMemory(
  db: D1Database,
  roomId: string,
  memoryText: string,
  updatedBy: string,
  lastSummarizedMsgId?: number
): Promise<void> {
  const cleaned = memoryText.trim().slice(0, 2400);
  if (!cleaned) return;
  const cursorId = lastSummarizedMsgId ?? 0;

  await db
    .prepare(
      `INSERT INTO room_memories (room_id, memory_text, updated_at, updated_by, last_summarized_msg_id)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(room_id) DO UPDATE SET
         memory_text = excluded.memory_text,
         updated_at = excluded.updated_at,
         updated_by = excluded.updated_by,
         last_summarized_msg_id = MAX(room_memories.last_summarized_msg_id, excluded.last_summarized_msg_id)`
    )
    .bind(roomId, cleaned, Date.now(), updatedBy, cursorId)
    .run();
}

export async function markRoomMemoryCursor(
  db: D1Database,
  roomId: string,
  lastSummarizedMsgId: number
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO room_memories (room_id, memory_text, updated_at, updated_by, last_summarized_msg_id)
       VALUES (?, '', ?, 'auto-check', ?)
       ON CONFLICT(room_id) DO UPDATE SET
         updated_at = excluded.updated_at,
         last_summarized_msg_id = MAX(room_memories.last_summarized_msg_id, excluded.last_summarized_msg_id)`
    )
    .bind(roomId, Date.now(), lastSummarizedMsgId)
    .run();
}

export async function clearRoomMemory(db: D1Database, roomId: string): Promise<void> {
  try {
    await db.prepare(`DELETE FROM room_memories WHERE room_id = ?`).bind(roomId).run();
  } catch {
    // 靜默略過
  }
}

// ============================================================
// 選配本機 Antigravity Sidecar 心跳與任務佇列
// ============================================================

export async function getSidecarStatus(
  db: D1Database,
  sidecarId = 'soul-sidecar'
): Promise<SidecarStatus | null> {
  try {
    const row = await db
      .prepare(
        `SELECT id, last_seen_at, host_info, sidecar_version
         FROM sidecar_status
         WHERE id = ?
         LIMIT 1`
      )
      .bind(sidecarId)
      .first<SidecarStatus>();
    return row ?? null;
  } catch {
    return null;
  }
}

export async function touchSidecarHeartbeat(
  db: D1Database,
  params: { sidecarId?: string; hostInfo?: string | null; sidecarVersion?: string | null }
): Promise<void> {
  const sidecarId = params.sidecarId || 'soul-sidecar';
  const now = Date.now();
  const current = await getSidecarStatus(db, sidecarId);
  if (current && now - current.last_seen_at < HEARTBEAT_WRITE_INTERVAL_MS) {
    return;
  }
  await db
    .prepare(
      `INSERT INTO sidecar_status (id, last_seen_at, host_info, sidecar_version)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         last_seen_at = excluded.last_seen_at,
         host_info = COALESCE(excluded.host_info, sidecar_status.host_info),
         sidecar_version = COALESCE(excluded.sidecar_version, sidecar_status.sidecar_version)`
    )
    .bind(sidecarId, now, params.hostInfo ?? null, params.sidecarVersion ?? null)
    .run();
}

export async function createAgyJob(
  db: D1Database,
  job: Omit<
    AgyJobRecord,
    'status' | 'conversation_id' | 'model_used' | 'result_text' | 'error_message' | 'claimed_at' | 'completed_at'
  >
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO agy_jobs (
         id, room_id, is_group, source_json, sender_user_id, sender_name,
         command, requested_model, user_prompt, reply_token, quote_token,
         quoted_speaker, quoted_content, media_line_message_id, media_type,
         history_json, members_json, memory_text, bot_profile_json, live_context_text,
         status, created_at
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
    )
    .bind(
      job.id,
      job.room_id,
      job.is_group,
      job.source_json,
      job.sender_user_id,
      job.sender_name,
      job.command,
      job.requested_model,
      job.user_prompt,
      job.reply_token,
      job.quote_token,
      job.quoted_speaker,
      job.quoted_content,
      job.media_line_message_id,
      job.media_type,
      job.history_json,
      job.members_json,
      job.memory_text,
      job.bot_profile_json,
      job.live_context_text,
      job.created_at
    )
    .run();

  await db
    .prepare(
      `DELETE FROM agy_jobs
       WHERE id NOT IN (SELECT id FROM agy_jobs ORDER BY created_at DESC LIMIT ?)`
    )
    .bind(MAX_STORED_AGY_JOBS)
    .run();
}

export async function claimNextPendingAgyJob(
  db: D1Database,
  maxPendingAgeMs = 180_000
): Promise<AgyJobRecord | null> {
  const now = Date.now();
  const pendingCutoff = now - maxPendingAgeMs;

  const candidate = await db
    .prepare(
      `SELECT * FROM agy_jobs
       WHERE status = 'pending'
       ORDER BY created_at ASC
       LIMIT 1`
    )
    .first<AgyJobRecord>();

  if (!candidate) {
    return null;
  }

  if (candidate.created_at < pendingCutoff) {
    await db
      .prepare(
        `UPDATE agy_jobs
         SET status = 'expired', error_message = '超過待認領時限', completed_at = ?
         WHERE status = 'pending' AND created_at < ?`
      )
      .bind(now, pendingCutoff)
      .run();

    const fresh = await db
      .prepare(
        `SELECT * FROM agy_jobs
         WHERE status = 'pending' AND created_at >= ?
         ORDER BY created_at ASC
         LIMIT 1`
      )
      .bind(pendingCutoff)
      .first<AgyJobRecord>();
    if (!fresh) return null;

    const claimRes = await db
      .prepare(
        `UPDATE agy_jobs
         SET status = 'processing', claimed_at = ?
         WHERE id = ? AND status = 'pending'`
      )
      .bind(now, fresh.id)
      .run();
    return (claimRes.meta?.changes ?? 0) > 0 ? { ...fresh, status: 'processing', claimed_at: now } : null;
  }

  const claimRes = await db
    .prepare(
      `UPDATE agy_jobs
       SET status = 'processing', claimed_at = ?
       WHERE id = ? AND status = 'pending'`
    )
    .bind(now, candidate.id)
    .run();

  if ((claimRes.meta?.changes ?? 0) === 0) {
    return null;
  }

  return { ...candidate, status: 'processing', claimed_at: now };
}

export async function getAgyJobById(db: D1Database, jobId: string): Promise<AgyJobRecord | null> {
  const row = await db
    .prepare(`SELECT * FROM agy_jobs WHERE id = ? LIMIT 1`)
    .bind(jobId)
    .first<AgyJobRecord>();
  return row ?? null;
}

export async function completeAgyJob(
  db: D1Database,
  params: {
    jobId: string;
    conversationId?: string | null;
    modelUsed?: string | null;
    resultText: string;
  }
): Promise<void> {
  await db
    .prepare(
      `UPDATE agy_jobs
       SET status = 'done',
           conversation_id = ?,
           model_used = ?,
           result_text = ?,
           completed_at = ?
       WHERE id = ?`
    )
    .bind(
      params.conversationId ?? null,
      params.modelUsed ?? null,
      params.resultText.slice(0, 4000),
      Date.now(),
      params.jobId
    )
    .run();
}

export async function failAgyJob(
  db: D1Database,
  jobId: string,
  errorMessage: string,
  conversationId?: string | null
): Promise<void> {
  await db
    .prepare(
      `UPDATE agy_jobs
       SET status = 'failed',
           conversation_id = COALESCE(?, conversation_id),
           error_message = ?,
           completed_at = ?
       WHERE id = ?`
    )
    .bind(conversationId ?? null, errorMessage.slice(0, 500), Date.now(), jobId)
    .run();
}
