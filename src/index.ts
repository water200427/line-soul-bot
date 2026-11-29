import { Hono } from 'hono';
import {
  claimNextPendingAgyJob,
  clearRoomHistory,
  clearRoomMemory,
  completeAgyJob,
  countMessagesSinceId,
  countRoomMessages,
  createAgyJob,
  deleteRoomMember,
  failAgyJob,
  getAgyJobById,
  getBotProfileState,
  getCachedDisplayName,
  getLatestMediaMessage,
  getMessageByLineId,
  getRecentMessages,
  getRoomMembers,
  getRoomMemory,
  getSidecarStatus,
  markRoomMemoryCursor,
  saveMessage,
  touchBotProfileChecked,
  touchSidecarHeartbeat,
  updateBotStatusMessage,
  upsertBotAvatarProfile,
  upsertDisplayName,
  upsertRoomMemory,
  writeDebugLog,
} from './db';
import {
  benchmarkCandidateModels,
  describeBotAvatar,
  extractRoomMemoryUpdate,
  formatForLine,
  generateGeminiReply,
} from './gemini';
import {
  checkLineMemberStatus,
  downloadLineMedia,
  downloadPublicImage,
  fetchLineBotInfo,
  fetchLineDisplayName,
  fetchLineMediaResponse,
  fetchLineMemberDisplayName,
  getRoomId,
  pushDirectTextMessage,
  replyTextMessage,
  replyTextMessageDetailed,
  showLoadingAnimation,
  timingSafeEqual,
  verifyLineSignature,
} from './line';
import type { SentBubble } from './line';
import {
  buildSidecarPersonaBlock,
  resolvePersona,
  resolveRuntimeFeatures,
} from './persona-engine';
import { fetchLiveContext } from './tools';
import type {
  BotProfileState,
  Env,
  LineMentionee,
  LineSource,
  LineWebhookBody,
  LineWebhookEvent,
  MediaAttachment,
  ResolvedPersona,
  RoomMember,
  RuntimeFeatures,
  StoredMessage,
} from './types';

const BOT_PROFILE_CHECK_INTERVAL_MS = 15 * 60 * 1000;
const BOT_PROFILE_BOOTSTRAP_COOLDOWN_MS = 60 * 1000;
const SIDECAR_ONLINE_TTL_MS = 45 * 1000;
const AUTO_MEMORY_COOLDOWN_MS = 5 * 60 * 1000;

const MEDIA_HINT_REGEX =
  /圖|照片|截圖|菜單|發票|收據|帳單|畫面|這張|上面|翻譯這|語音|錄音|講什麼|說什麼|聽一下|逐字稿/;

const SIDECAR_MODEL_ALIASES = new Set([
  'flash',
  'pro',
  'hydrogen',
  'hydrogen-high',
  'neon',
  'neon-high',
  'carbon',
  'claude',
  'sonnet',
  'opus',
  'high',
]);

const app = new Hono<{ Bindings: Env }>();

function buildHelpText(
  persona: ResolvedPersona,
  features: RuntimeFeatures,
  isGroup: boolean,
  sidecarConfigured: boolean
): string {
  const triggerPreview = persona.triggerKeywords.slice(0, 4).join('、');
  const lines = [
    `${persona.name} 的使用說明（${persona.label} · ${features.apiTier.toUpperCase()}）`,
    '',
    '【怎麼叫我】',
    `• 群組內直接 @我、用「${triggerPreview}」開頭，或對我說過的話按「回覆」就會接話`,
    '• 一對一私訊直接傳文字、圖片或語音都會回覆',
    '',
    '【認真思考與長期記憶】',
    '• /think 問題（或 /想）— 進入認真思考模式（有條理分析與查證）',
    '• /deep 問題（或 /深想）— 旗艦深度分析模式（適合複雜比較與決策）',
    '• /memory（或 /記憶）— 查看本聊天室長期記憶筆記（/memory clear 清空）',
    sidecarConfigured
      ? '• 若已啟動選配本機 Antigravity Sidecar 會優先借腦，離線自動無縫切換雲端'
      : `• 目前採純雲端運行（${features.googleSearchEnabled ? '已啟用原生 Google 搜尋' : '使用免費即時工具包'}）`,
    '',
    '【日常功能】',
    '• /summary — 整理剛剛大家聊了什麼與待辦事項',
    '• 即時查詢 — 支援天氣、新聞與自選台美股（課金模式額外支援原生 Google 搜尋）',
    '• 群組 @標註 — 可以請我在群組直接 tag 講過話的成員（會觸發通知）',
    '• 看圖／聽語音 — 對群組圖片或語音按「回覆」並 @我（或剛傳完直接問）',
    '• /status — 查看模型、方案檔位與記憶狀態',
    '• /whoami — 查詢你的 LINE userId（設定白名單用）',
    '• /clear — 清除近期對話（/clear all 連長期記憶一起清）',
    '• /help — 顯示這份說明',
  ];

  if (!isGroup) {
    lines.push(
      '',
      '【私聊管理指令】',
      '• /persona — 檢視目前靈魂模板與功能開關',
      '• /sync-profile [force] — 立即檢查並看圖同步最新 LINE 頭像',
      '• /set-status <20字內文案> — 同步更新狀態消息記憶',
      '• /benchmark — 實測你的 Gemini API Key 對各候選模型的可用性與速度'
    );
  }

  return lines.join('\n');
}

app.get('/', (c) => {
  const persona = resolvePersona(undefined, c.env.BOT_TRIGGER_KEYWORDS);
  const features = resolveRuntimeFeatures(c.env);
  return c.json({
    ok: true,
    service: 'line-soul-bot',
    persona: {
      preset: persona.id,
      label: persona.label,
      name: persona.name,
      bubbleStyle: persona.bubbleStyle,
    },
    runtime: {
      apiTier: features.apiTier,
      primaryModel: features.primaryModel,
      fallbackModel: features.fallbackModel,
      googleSearchEnabled: features.googleSearchEnabled,
      autoMemoryEnabled: features.autoMemoryEnabled,
      sidecarConfigured: Boolean(c.env.SIDECAR_SECRET?.trim()),
    },
  });
});

/**
 * LINE Messaging API Webhook 入口
 */
app.post('/webhook', async (c) => {
  const rawBody = await c.req.text();
  const signature = c.req.header('x-line-signature');

  const isValid = await verifyLineSignature(rawBody, signature, c.env.LINE_CHANNEL_SECRET);
  if (!isValid) {
    console.warn('LINE Webhook 簽章驗證失敗');
    return c.text('Invalid signature', 401);
  }

  let body: LineWebhookBody;
  try {
    body = JSON.parse(rawBody) as LineWebhookBody;
  } catch {
    return c.text('Invalid JSON', 400);
  }

  if (!body.events || body.events.length === 0) {
    return c.json({ ok: true });
  }

  const persona = resolvePersona(undefined, c.env.BOT_TRIGGER_KEYWORDS);
  const features = resolveRuntimeFeatures(c.env);

  const hasManualProfileSync = body.events.some(
    (e) =>
      e.type === 'message' &&
      e.message?.type === 'text' &&
      /^\/sync-profile(\s|$)/i.test((e.message.text ?? '').trim())
  );

  const tasks: Array<Promise<unknown>> = body.events.map((event) =>
    handleLineEvent(c.env, persona, features, event)
  );
  if (!hasManualProfileSync) {
    tasks.unshift(syncBotProfileIfNeeded(c.env, persona));
  }
  c.executionCtx.waitUntil(Promise.allSettled(tasks));

  return c.json({ ok: true });
});

// ============================================================
// 選配本機 Antigravity Sidecar 橋接 API（D1 輪詢，免開 Port / Tunnel）
// ============================================================

function verifySidecarAuth(env: Env, providedSecret: string | undefined): boolean {
  const expected = env.SIDECAR_SECRET?.trim();
  if (!expected || !providedSecret) return false;
  return timingSafeEqual(providedSecret.trim(), expected);
}

app.post('/api/sidecar/poll', async (c) => {
  if (!verifySidecarAuth(c.env, c.req.header('x-sidecar-secret'))) {
    return c.json({ ok: false, error: 'Unauthorized' }, 401);
  }

  let body: { hostInfo?: string; version?: string } = {};
  try {
    body = (await c.req.json()) as { hostInfo?: string; version?: string };
  } catch {
    // 允許空 body
  }

  await touchSidecarHeartbeat(c.env.DB, {
    hostInfo: body.hostInfo ?? null,
    sidecarVersion: body.version ?? null,
  });

  const job = await claimNextPendingAgyJob(c.env.DB);
  return c.json({ ok: true, job });
});

app.get('/api/sidecar/media/:messageId', async (c) => {
  if (!verifySidecarAuth(c.env, c.req.header('x-sidecar-secret'))) {
    return c.text('Unauthorized', 401);
  }
  const messageId = c.req.param('messageId');
  if (!/^[A-Za-z0-9_-]{4,128}$/.test(messageId)) {
    return c.text('Invalid messageId', 400);
  }

  const upstream = await fetchLineMediaResponse(c.env.LINE_CHANNEL_ACCESS_TOKEN, messageId);
  if (!upstream.ok) {
    return c.text(`Upstream LINE media error (${upstream.status})`, 502);
  }

  const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
  const buf = await upstream.arrayBuffer();
  if (buf.byteLength > 8 * 1024 * 1024) {
    return c.text('Media too large', 413);
  }

  return new Response(buf, {
    status: 200,
    headers: { 'Content-Type': contentType },
  });
});

app.post('/api/sidecar/complete', async (c) => {
  if (!verifySidecarAuth(c.env, c.req.header('x-sidecar-secret'))) {
    return c.json({ ok: false, error: 'Unauthorized' }, 401);
  }

  let body: {
    jobId?: string;
    replyText?: string;
    memoryUpdate?: string | null;
    conversationId?: string | null;
    modelUsed?: string | null;
    durationMs?: number | null;
  };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: 'Invalid JSON' }, 400);
  }

  const jobId = body.jobId?.trim();
  const rawReply = body.replyText?.trim();
  if (!jobId || !rawReply) {
    return c.json({ ok: false, error: 'Missing jobId or replyText' }, 400);
  }

  const job = await getAgyJobById(c.env.DB, jobId);
  if (!job) {
    return c.json({ ok: false, error: 'Job not found' }, 404);
  }
  if (job.status !== 'processing') {
    return c.json({ ok: true, skipped: true, status: job.status });
  }

  const persona = resolvePersona(undefined, c.env.BOT_TRIGGER_KEYWORDS);
  const isGroup = job.is_group === 1;
  const source = safeJsonParse<LineSource>(job.source_json, { type: isGroup ? 'group' : 'user' });
  const roomMembers = safeJsonParse<RoomMember[]>(job.members_json, []);
  const formattedReply = formatForLine(rawReply);

  let deliveryMode: 'reply' | 'push_fallback' | 'expired' = 'reply';
  let sendResult = await replyTextMessageDetailed(
    c.env.LINE_CHANNEL_ACCESS_TOKEN,
    job.reply_token,
    formattedReply,
    {
      quoteToken: job.quote_token ?? undefined,
      isGroup,
      roomMembers,
      verifyMemberInRoom: isGroup
        ? async (userId: string) => {
            const status = await checkLineMemberStatus(
              c.env.LINE_CHANNEL_ACCESS_TOKEN,
              source,
              userId
            );
            if (status === 'not_found') {
              await deleteRoomMember(c.env.DB, job.room_id, userId);
              return false;
            }
            return true;
          }
        : undefined,
    }
  );

  // 私聊 replyToken 過期時自動降級一次 Push 保底；群組絕不誤扣多人 Push 額度
  if (!sendResult.ok) {
    if (!isGroup && source.userId) {
      sendResult = await pushDirectTextMessage(
        c.env.LINE_CHANNEL_ACCESS_TOKEN,
        source.userId,
        formattedReply
      );
      deliveryMode = sendResult.ok ? 'push_fallback' : 'expired';
    } else {
      deliveryMode = 'expired';
    }
  }

  if (sendResult.ok) {
    await saveSentBubbles(c.env.DB, job.room_id, persona.name, sendResult.bubbles);
  }

  let memoryUpdated = false;
  const nextMemory = typeof body.memoryUpdate === 'string' ? body.memoryUpdate.trim() : '';
  if (
    nextMemory &&
    nextMemory.toUpperCase() !== 'UNCHANGED' &&
    nextMemory !== (job.memory_text ?? '').trim()
  ) {
    const { latestId } = await countMessagesSinceId(c.env.DB, job.room_id, 0);
    await upsertRoomMemory(
      c.env.DB,
      job.room_id,
      nextMemory,
      body.modelUsed ? `sidecar:${body.modelUsed}` : 'sidecar',
      latestId
    );
    memoryUpdated = true;
  }

  await completeAgyJob(c.env.DB, {
    jobId,
    conversationId: body.conversationId ?? null,
    modelUsed: body.modelUsed ?? job.requested_model,
    resultText: formattedReply,
  });

  const mentionCount = sendResult.bubbles.reduce((sum, b) => sum + (b.mentionCount ?? 0), 0);
  await writeDebugLog(c.env.DB, {
    level: sendResult.ok ? 'info' : 'warn',
    event: 'sidecar_replied',
    roomId: job.room_id,
    model: body.modelUsed ? `sidecar:${body.modelUsed}` : `sidecar:${job.requested_model}`,
    detail: `job=${jobId} cmd=${job.command} delivery=${deliveryMode} bubbles=${sendResult.bubbles.length} mentions=${mentionCount} memUpdated=${memoryUpdated}`,
    durationMs: Date.now() - job.created_at,
  });

  return c.json({
    ok: true,
    delivered: sendResult.ok,
    deliveryMode,
    memoryUpdated,
    bubbles: sendResult.bubbles.length,
  });
});

app.post('/api/sidecar/fail', async (c) => {
  if (!verifySidecarAuth(c.env, c.req.header('x-sidecar-secret'))) {
    return c.json({ ok: false, error: 'Unauthorized' }, 401);
  }

  let body: { jobId?: string; errorMessage?: string; conversationId?: string | null };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, error: 'Invalid JSON' }, 400);
  }

  const jobId = body.jobId?.trim();
  if (!jobId) {
    return c.json({ ok: false, error: 'Missing jobId' }, 400);
  }

  const job = await getAgyJobById(c.env.DB, jobId);
  if (!job || job.status !== 'processing') {
    return c.json({ ok: true, skipped: true });
  }

  const errMsg = (body.errorMessage || '本機 Sidecar 處理失敗').trim();
  await failAgyJob(c.env.DB, jobId, errMsg, body.conversationId ?? null);

  let rescued = false;
  if (Date.now() - job.created_at <= 5 * 60 * 1000) {
    try {
      const persona = resolvePersona(undefined, c.env.BOT_TRIGGER_KEYWORDS);
      const isGroup = job.is_group === 1;
      const history = safeJsonParse<StoredMessage[]>(job.history_json, []);
      const roomMembers = safeJsonParse<RoomMember[]>(job.members_json, []);
      const meta = safeJsonParse<{ profile?: BotProfileState | null } | BotProfileState | null>(
        job.bot_profile_json,
        null
      );
      const botProfile = meta && 'profile' in meta ? (meta.profile ?? null) : (meta as BotProfileState | null);
      const source = safeJsonParse<LineSource>(job.source_json, { type: isGroup ? 'group' : 'user' });

      let media: MediaAttachment | null = null;
      if (job.media_line_message_id && job.media_type) {
        media = await downloadLineMedia(
          c.env.LINE_CHANNEL_ACCESS_TOKEN,
          job.media_line_message_id,
          job.media_type
        );
      }

      const fallbackRes = await generateGeminiReply({
        env: c.env,
        persona,
        roomId: job.room_id,
        history,
        roomMemory: job.memory_text,
        userPrompt: job.user_prompt,
        senderName: job.sender_name,
        isGroup,
        roomMembers,
        botProfile,
        media,
        quotedMessage: job.quoted_content
          ? {
              room_id: job.room_id,
              line_message_id: null,
              role: job.quoted_speaker === '你自己' ? 'assistant' : 'user',
              user_id: null,
              display_name: job.quoted_speaker || '成員',
              message_type: 'text',
              content: job.quoted_content,
              created_at: job.created_at,
            }
          : null,
        liveContext: job.live_context_text
          ? { source: 'cloud_cache', summary: job.live_context_text }
          : null,
        mode: job.command === 'deep' ? 'deep' : 'think',
      });

      const finalText = `${fallbackRes.text}|||（剛剛本機有點卡住，改用雲端認真模式幫你回）`;
      const sendRes = await replyTextMessageDetailed(
        c.env.LINE_CHANNEL_ACCESS_TOKEN,
        job.reply_token,
        finalText,
        {
          quoteToken: job.quote_token ?? undefined,
          isGroup,
          roomMembers,
          verifyMemberInRoom: isGroup
            ? async (userId: string) => {
                const status = await checkLineMemberStatus(
                  c.env.LINE_CHANNEL_ACCESS_TOKEN,
                  source,
                  userId
                );
                if (status === 'not_found') {
                  await deleteRoomMember(c.env.DB, job.room_id, userId);
                  return false;
                }
                return true;
              }
            : undefined,
        }
      );
      if (sendRes.ok) {
        await saveSentBubbles(c.env.DB, job.room_id, persona.name, sendRes.bubbles);
        rescued = true;
      }
    } catch (rescueErr) {
      console.error(`[Sidecar] job=${jobId} 雲端救場失敗:`, rescueErr);
    }
  }

  await writeDebugLog(c.env.DB, {
    level: 'warn',
    event: 'sidecar_job_failed',
    roomId: job.room_id,
    model: `sidecar:${job.requested_model}`,
    detail: `job=${jobId} rescued=${rescued} err=${errMsg}`,
    durationMs: Date.now() - job.created_at,
  });

  return c.json({ ok: true, rescued });
});

// ============================================================
// LINE Webhook 核心事件處理
// ============================================================

async function handleLineEvent(
  env: Env,
  persona: ResolvedPersona,
  features: RuntimeFeatures,
  event: LineWebhookEvent
): Promise<void> {
  const startedAt = Date.now();
  try {
    if (event.type === 'join' && event.replyToken) {
      const roomId = getRoomId(event.source);
      const sent = await replyTextMessage(
        env.LINE_CHANNEL_ACCESS_TOKEN,
        event.replyToken,
        persona.joinGreeting
      );
      await saveSentBubbles(env.DB, roomId, persona.name, sent);
      return;
    }

    if (event.type === 'memberJoined' && event.replyToken) {
      const roomId = getRoomId(event.source);
      const joinedMembers = event.joined?.members ?? [];
      if (joinedMembers.length > 0) {
        await Promise.allSettled(
          joinedMembers.map(async (m) => {
            if (!m.userId) return;
            const name = await fetchLineMemberDisplayName(
              env.LINE_CHANNEL_ACCESS_TOKEN,
              event.source,
              m.userId
            );
            if (name) {
              await upsertDisplayName(env.DB, roomId, m.userId, name);
            }
          })
        );
      }
      const sent = await replyTextMessage(
        env.LINE_CHANNEL_ACCESS_TOKEN,
        event.replyToken,
        persona.memberJoinGreeting
      );
      await saveSentBubbles(env.DB, roomId, persona.name, sent);
      return;
    }

    if (event.type !== 'message' || !event.message) {
      return;
    }

    const roomId = getRoomId(event.source);
    const isGroup = event.source.type === 'group' || event.source.type === 'room';
    const senderName = await resolveSenderName(env, roomId, event);
    const msg = event.message;

    // 圖片／語音訊息
    if (msg.type === 'image' || msg.type === 'audio') {
      const label = msg.type === 'image' ? '[傳送了一張圖片]' : '[傳送了一則語音訊息]';
      await saveMessage(env.DB, {
        room_id: roomId,
        line_message_id: msg.id,
        role: 'user',
        user_id: event.source.userId ?? null,
        display_name: senderName,
        message_type: msg.type,
        content: label,
        created_at: event.timestamp || Date.now(),
      });

      if (!isGroup && event.replyToken) {
        if (event.source.userId) {
          await showLoadingAnimation(env.LINE_CHANNEL_ACCESS_TOKEN, event.source.userId);
        }
        const media = await downloadLineMedia(env.LINE_CHANNEL_ACCESS_TOKEN, msg.id, msg.type);
        if (!media) {
          await replyTextMessage(
            env.LINE_CHANNEL_ACCESS_TOKEN,
            event.replyToken,
            '抱歉，這個檔案太大或暫時無法讀取，再傳一次看看。',
            msg.quoteToken
          );
          return;
        }
        const [history, botProfile, roomMemory] = await Promise.all([
          getRecentMessages(env.DB, roomId, features.maxHistoryMessages),
          getBotProfileState(env.DB),
          getRoomMemory(env.DB, roomId),
        ]);
        const autoPrompt =
          msg.type === 'image'
            ? '請幫我看看這張圖片的內容並簡要說明重點；若是外文菜單或文件請協助翻譯重點。'
            : '請幫我聽這段語音，提供簡潔的重點摘要。';

        const result = await generateGeminiReply({
          env,
          persona,
          roomId,
          history,
          roomMemory: roomMemory?.memory_text ?? null,
          userPrompt: autoPrompt,
          senderName,
          isGroup: false,
          botProfile,
          media,
        });

        const sent = await replyTextMessage(
          env.LINE_CHANNEL_ACCESS_TOKEN,
          event.replyToken,
          result.text,
          msg.quoteToken
        );
        await saveSentBubbles(env.DB, roomId, persona.name, sent);
        await maybeRunAutoMemory(env, persona, features, roomId);
      }
      return;
    }

    if (msg.type !== 'text' || !msg.text) {
      return;
    }

    const rawText = msg.text.trim();

    if (isGroup && msg.mention?.mentionees?.length) {
      await cacheMentionedMembers(env, roomId, event.source, msg.text, msg.mention.mentionees);
    }

    const quotedMessage: StoredMessage | null = msg.quotedMessageId
      ? await getMessageByLineId(env.DB, msg.quotedMessageId)
      : null;
    const isReplyingToBot = quotedMessage?.role === 'assistant';

    const triggerCheck = checkShouldReply(
      rawText,
      isGroup,
      msg.mention?.mentionees,
      isReplyingToBot,
      persona
    );

    if (!triggerCheck.shouldReply) {
      await saveMessage(env.DB, {
        room_id: roomId,
        line_message_id: msg.id,
        role: 'user',
        user_id: event.source.userId ?? null,
        display_name: senderName,
        message_type: 'text',
        content: rawText,
        created_at: event.timestamp || Date.now(),
      });
      return;
    }

    if (!event.replyToken) return;

    const cleanPrompt = triggerCheck.cleanedText;
    const sidecarConfigured = Boolean(env.SIDECAR_SECRET?.trim());
    const hasPowerAccess = canUsePowerCommands(env, event.source.userId, isGroup);

    // /help
    if (/^\/help$/i.test(cleanPrompt)) {
      await replyTextMessage(
        env.LINE_CHANNEL_ACCESS_TOKEN,
        event.replyToken,
        buildHelpText(persona, features, isGroup, sidecarConfigured),
        msg.quoteToken
      );
      return;
    }

    // /whoami — 一鍵查出自己的 LINE userId，設定白名單零痛點
    if (/^\/whoami$/i.test(cleanPrompt)) {
      const uid = event.source.userId ?? '(無法取得，請先加官方帳號好友或私訊試試)';
      const lines = [
        `🪪 你的識別資訊`,
        `• 暱稱：${senderName}`,
        `• LINE userId：${uid}`,
        `• 目前聊天室 roomId：${roomId}`,
        `• 進階指令權限：${hasPowerAccess ? '✅ 已開啟' : '⚪ 未在白名單'}`,
        '',
        '💡 若要開放 /think、/deep、/memory，把上方的 userId 設進 Cloudflare Secret 的 BOT_ADMIN_USER_IDS 即可（多人用逗號分隔，填 * 代表全體開放）。',
      ];
      await replyTextMessage(
        env.LINE_CHANNEL_ACCESS_TOKEN,
        event.replyToken,
        lines.join('\n'),
        msg.quoteToken
      );
      return;
    }

    // /persona（僅私聊）— 查看目前靈魂設定與開關
    if (!isGroup && /^\/persona$/i.test(cleanPrompt)) {
      const enabledTools = [
        persona.tools.weather ? '天氣' : null,
        persona.tools.news && !features.googleSearchEnabled ? '新聞RSS' : null,
        persona.tools.twStocks ? `台股(${persona.tools.twWatchlist.join(',') || '無自選'})` : null,
        persona.tools.usStocks ? `美股(${persona.tools.usWatchlist.join(',') || '無自選'})` : null,
      ].filter(Boolean);

      const text = [
        `✨ 目前靈魂設定卡`,
        `• 模板：${persona.label} (${persona.id})`,
        `• 名字：${persona.name}`,
        `• 喚醒詞：${persona.triggerKeywords.join('、')}`,
        `• 泡泡風格：${persona.bubbleStyle}（temperature=${persona.temperature}）`,
        `• API 檔位：${features.apiTier.toUpperCase()}`,
        `• 原生 Google 搜尋：${features.googleSearchEnabled ? '開啟' : '關閉'}`,
        `• 雲端自動長期記憶：${features.autoMemoryEnabled ? `開啟（每滿 ${features.autoMemoryMinMessages} 則）` : '關閉'}`,
        `• 內建免費工具：${enabledTools.join(' / ') || '全部關閉'}`,
        '',
        '修改 config/persona.ts 後執行 npm run deploy 即可換靈魂。',
      ].join('\n');
      await replyTextMessage(
        env.LINE_CHANNEL_ACCESS_TOKEN,
        event.replyToken,
        text,
        msg.quoteToken
      );
      return;
    }

    // /clear [all]
    if (/^\/clear(\s+all)?$/i.test(cleanPrompt)) {
      const clearAll = /\ball$/i.test(cleanPrompt);
      await clearRoomHistory(env.DB, roomId);
      if (clearAll) {
        if (hasPowerAccess) {
          await clearRoomMemory(env.DB, roomId);
          await replyTextMessage(
            env.LINE_CHANNEL_ACCESS_TOKEN,
            event.replyToken,
            '嗯，近期對話跟長期記憶我都清掉了|||重新聊吧',
            msg.quoteToken
          );
        } else {
          await replyTextMessage(
            env.LINE_CHANNEL_ACCESS_TOKEN,
            event.replyToken,
            '近期對話清掉了|||不過長期記憶只有管理白名單能清喔',
            msg.quoteToken
          );
        }
      } else {
        const mem = await getRoomMemory(env.DB, roomId);
        const hint = mem?.memory_text
          ? '嗯，前面的對話我都清掉了|||長期記憶筆記還有留著，要一起清再打 /clear all'
          : '嗯，前面的對話我都清掉了|||重新聊吧';
        await replyTextMessage(
          env.LINE_CHANNEL_ACCESS_TOKEN,
          event.replyToken,
          hint,
          msg.quoteToken
        );
      }
      return;
    }

    // /memory [clear]
    if (/^\/(memory|記憶)(\s|$)/i.test(cleanPrompt)) {
      if (!hasPowerAccess) {
        await replyTextMessage(
          env.LINE_CHANNEL_ACCESS_TOKEN,
          event.replyToken,
          '這個目前只開給名單裡的朋友看喔（管理員可透過 /whoami 查 userId 設定白名單）',
          msg.quoteToken
        );
        return;
      }
      const subArg = cleanPrompt.replace(/^\/(memory|記憶)\s*/i, '').trim().toLowerCase();
      if (subArg === 'clear' || subArg === '清除') {
        await clearRoomMemory(env.DB, roomId);
        await replyTextMessage(
          env.LINE_CHANNEL_ACCESS_TOKEN,
          event.replyToken,
          '好，這個聊天室的長期記憶筆記我清掉了',
          msg.quoteToken
        );
        return;
      }
      const mem = await getRoomMemory(env.DB, roomId);
      if (!mem?.memory_text) {
        await replyTextMessage(
          env.LINE_CHANNEL_ACCESS_TOKEN,
          event.replyToken,
          '這個聊天室目前還沒有長期記憶筆記|||之後常聊天（開啟自動記憶）或用 /think、/deep 就會慢慢記下來',
          msg.quoteToken
        );
        return;
      }
      const updatedLabel = formatDateTimeTaipei(mem.updated_at);
      await replyTextMessage(
        env.LINE_CHANNEL_ACCESS_TOKEN,
        event.replyToken,
        `📝 本聊天室長期記憶（更新於 ${updatedLabel}）\n\n${mem.memory_text}`,
        msg.quoteToken
      );
      return;
    }

    // /benchmark（僅私聊）
    if (!isGroup && /^\/benchmark$/i.test(cleanPrompt)) {
      if (event.source.userId) {
        await showLoadingAnimation(env.LINE_CHANNEL_ACCESS_TOKEN, event.source.userId);
      }
      const report = await benchmarkCandidateModels(env);
      await replyTextMessage(
        env.LINE_CHANNEL_ACCESS_TOKEN,
        event.replyToken,
        report,
        msg.quoteToken
      );
      return;
    }

    // /sync-profile [force]（僅私聊）
    if (!isGroup && /^\/sync-profile(\s+force)?$/i.test(cleanPrompt)) {
      if (event.source.userId) {
        await showLoadingAnimation(env.LINE_CHANNEL_ACCESS_TOKEN, event.source.userId);
      }
      const forceReanalyze = /\bforce$/i.test(cleanPrompt);
      const syncResult = await syncBotProfileIfNeeded(env, persona, {
        force: true,
        forceReanalyze,
        roomId,
      });
      const profile = syncResult.profile;
      const lines: string[] = [];
      if (syncResult.status === 'updated') {
        lines.push(`✨ 已完成最新頭像看圖同步（${syncResult.modelUsed ?? 'Gemini'}）`);
      } else if (syncResult.status === 'unchanged') {
        lines.push('👌 檢查過了，目前頭像沒有變動（若要強制重看一次圖可輸入 /sync-profile force）');
      } else {
        lines.push(`⚠️ 頭像同步失敗：${syncResult.detail ?? '未知錯誤'}`);
      }
      if (profile?.avatar_description) {
        lines.push('', `【目前頭像記憶】\n${profile.avatar_description}`);
      }
      if (profile?.previous_avatar_description) {
        lines.push('', `【上一張舊頭像記憶】\n${profile.previous_avatar_description}`);
      }
      lines.push(
        '',
        `【目前狀態消息記憶】\n${profile?.status_message || persona.defaultStatusMessage || '（未設定）'}`
      );
      await replyTextMessage(
        env.LINE_CHANNEL_ACCESS_TOKEN,
        event.replyToken,
        lines.join('\n'),
        msg.quoteToken
      );
      return;
    }

    // /set-status <文案>（僅私聊）
    if (!isGroup && /^\/set-status(\s|$)/i.test(cleanPrompt)) {
      const newStatus = cleanPrompt.replace(/^\/set-status\s*/i, '').trim();
      if (!newStatus) {
        const profile = await getBotProfileState(env.DB);
        await replyTextMessage(
          env.LINE_CHANNEL_ACCESS_TOKEN,
          event.replyToken,
          `目前記住的狀態消息是：\n「${profile?.status_message || persona.defaultStatusMessage || '（未設定）'}」\n\n要更新請輸入：/set-status 你的新狀態消息（LINE 官方帳號上限 20 字）`,
          msg.quoteToken
        );
        return;
      }
      const charCount = Array.from(newStatus).length;
      if (charCount > 20) {
        await replyTextMessage(
          env.LINE_CHANNEL_ACCESS_TOKEN,
          event.replyToken,
          `這句有 ${charCount} 字，超過 LINE 官方帳號狀態消息 20 字上限，精簡一點再設一次吧`,
          msg.quoteToken
        );
        return;
      }
      await updateBotStatusMessage(env.DB, newStatus);
      await replyTextMessage(
        env.LINE_CHANNEL_ACCESS_TOKEN,
        event.replyToken,
        `好，我記住新的狀態消息了：「${newStatus}」（${charCount} 字）|||記得 LINE Official Account Manager 後台也要同步改一下喔`,
        msg.quoteToken
      );
      return;
    }

    // /status
    if (/^\/status$/i.test(cleanPrompt)) {
      const [count, botProfile, roomMemory, sidecarStatus] = await Promise.all([
        countRoomMessages(env.DB, roomId),
        getBotProfileState(env.DB),
        getRoomMemory(env.DB, roomId),
        getSidecarStatus(env.DB),
      ]);
      const avatarSyncLabel = botProfile?.avatar_updated_at
        ? formatDateTimeTaipei(botProfile.avatar_updated_at)
        : '尚未自動同步';
      const sidecarAgeSec = sidecarStatus
        ? Math.max(0, Math.round((Date.now() - sidecarStatus.last_seen_at) / 1000))
        : null;
      const sidecarOnline =
        sidecarConfigured &&
        sidecarAgeSec !== null &&
        Date.now() - sidecarStatus!.last_seen_at <= SIDECAR_ONLINE_TTL_MS;
      const sidecarLabel = !sidecarConfigured
        ? '未啟用（純雲端模式）'
        : sidecarOnline
          ? `🟢 本機在線（${sidecarAgeSec} 秒前心跳）`
          : sidecarStatus
            ? `⚪ 本機離線（上次在線：${formatDateTimeTaipei(sidecarStatus.last_seen_at)}）`
            : '⚪ 已設定但尚未連線';
      const memLen = roomMemory?.memory_text ? Array.from(roomMemory.memory_text).length : 0;

      const statusText = [
        `📊 ${persona.name} 目前狀態（${persona.label}）`,
        `• API 檔位：${features.apiTier.toUpperCase()}（原生搜尋：${features.googleSearchEnabled ? '開' : '關'}）`,
        `• 雲端日常模型：${features.primaryModel} → ${features.fallbackModel}`,
        `• 雲端思考模型：/think=${features.thinkModel} | /deep=${features.deepModel}`,
        `• 雲端自動長期記憶：${features.autoMemoryEnabled ? '開啟' : '關閉'}`,
        `• 選配本機 Sidecar：${sidecarLabel}`,
        `• 本聊天室短期對話：${count} 則`,
        `• 本聊天室長期記憶：${memLen > 0 ? `${memLen} 字` : '尚無筆記'}`,
        `• 頭像看圖同步：${avatarSyncLabel}`,
        `• 狀態消息記憶：${botProfile?.status_message || persona.defaultStatusMessage || '（未設定）'}`,
      ].join('\n');

      await replyTextMessage(
        env.LINE_CHANNEL_ACCESS_TOKEN,
        event.replyToken,
        statusText,
        msg.quoteToken
      );
      return;
    }

    // /think 與 /deep 指令解析
    const powerCmd = parsePowerCommand(cleanPrompt);
    const isPowerCmd = Boolean(powerCmd);

    if (!isGroup && event.source.userId) {
      await showLoadingAnimation(
        env.LINE_CHANNEL_ACCESS_TOKEN,
        event.source.userId,
        isPowerCmd ? 60 : 20
      );
    }

    const [history, roomMemory] = await Promise.all([
      getRecentMessages(env.DB, roomId, features.maxHistoryMessages),
      getRoomMemory(env.DB, roomId),
    ]);

    if (powerCmd) {
      if (!powerCmd.prompt && !quotedMessage) {
        await replyTextMessage(
          env.LINE_CHANNEL_ACCESS_TOKEN,
          event.replyToken,
          '後面加上你想問的事就好，例如：\n/think 幫我比較這兩個方案的優缺點\n/deep 幫我分析這份架構有沒有瓶頸',
          msg.quoteToken
        );
        return;
      }

      const effectivePrompt =
        powerCmd.prompt || '請針對剛剛被回覆的那則訊息或內容，認真幫我分析並回答。';

      if (hasPowerAccess) {
        const [sidecarStatus, liveContext, roomMembers, botProfile, relatedMediaMeta] =
          await Promise.all([
            sidecarConfigured ? getSidecarStatus(env.DB) : Promise.resolve(null),
            fetchLiveContext({
              userPrompt: effectivePrompt,
              quotedText: quotedMessage?.content,
              persona,
              nativeSearchEnabled: features.googleSearchEnabled,
            }),
            isGroup ? getRoomMembers(env.DB, roomId) : Promise.resolve([]),
            getBotProfileState(env.DB),
            resolveRelatedMediaMeta(env, roomId, quotedMessage, effectivePrompt),
          ]);

        await saveMessage(env.DB, {
          room_id: roomId,
          line_message_id: msg.id,
          role: 'user',
          user_id: event.source.userId ?? null,
          display_name: senderName,
          message_type: 'text',
          content: rawText,
          created_at: event.timestamp || Date.now(),
        });

        const sidecarOnline =
          sidecarConfigured &&
          Boolean(sidecarStatus) &&
          Date.now() - sidecarStatus!.last_seen_at <= SIDECAR_ONLINE_TTL_MS;

        // 1) 若選配本機 Sidecar 在線 → 派單給本機 Antigravity（並把目前靈魂規則一併下發！）
        if (sidecarOnline) {
          const jobId = crypto.randomUUID();
          const quotedSpeaker = quotedMessage
            ? quotedMessage.role === 'assistant'
              ? '你自己'
              : quotedMessage.display_name
            : null;
          const sidecarMeta = {
            botName: persona.name,
            personaBlock: buildSidecarPersonaBlock(persona, botProfile, isGroup),
            profile: botProfile,
          };

          await createAgyJob(env.DB, {
            id: jobId,
            room_id: roomId,
            is_group: isGroup ? 1 : 0,
            source_json: JSON.stringify(event.source),
            sender_user_id: event.source.userId || 'unknown',
            sender_name: senderName,
            command: powerCmd.command,
            requested_model: powerCmd.requestedModel,
            user_prompt: effectivePrompt,
            reply_token: event.replyToken,
            quote_token: msg.quoteToken ?? null,
            quoted_speaker: quotedSpeaker,
            quoted_content: quotedMessage?.content ?? null,
            media_line_message_id: relatedMediaMeta?.lineMessageId ?? null,
            media_type: relatedMediaMeta?.type ?? null,
            history_json: JSON.stringify(history),
            members_json: isGroup ? JSON.stringify(roomMembers) : null,
            memory_text: roomMemory?.memory_text ?? null,
            bot_profile_json: JSON.stringify(sidecarMeta),
            live_context_text: liveContext?.summary ?? null,
            created_at: Date.now(),
          });

          await writeDebugLog(env.DB, {
            level: 'info',
            event: 'sidecar_job_queued',
            roomId,
            model: `sidecar:${powerCmd.requestedModel}`,
            detail: `job=${jobId} cmd=${powerCmd.command} sender=${senderName}`,
            durationMs: Date.now() - startedAt,
          });
          return;
        }

        // 2) 純雲端認真／深度思考模式（課金版自動動用高階思考模型＋原生 Google Search）
        const media = relatedMediaMeta
          ? await downloadLineMedia(
              env.LINE_CHANNEL_ACCESS_TOKEN,
              relatedMediaMeta.lineMessageId,
              relatedMediaMeta.type
            )
          : null;

        const cloudResult = await generateGeminiReply({
          env,
          persona,
          roomId,
          history,
          roomMemory: roomMemory?.memory_text ?? null,
          userPrompt: effectivePrompt,
          senderName,
          isGroup,
          roomMembers,
          botProfile,
          media,
          quotedMessage,
          liveContext,
          mode: powerCmd.command,
        });

        const finalReplyText = sidecarConfigured
          ? `${cloudResult.text}|||（本機現在沒開，先用雲端認真模式幫你想的）`
          : cloudResult.text;

        const sentBubbles = await replyTextMessage(
          env.LINE_CHANNEL_ACCESS_TOKEN,
          event.replyToken,
          finalReplyText,
          {
            quoteToken: msg.quoteToken,
            isGroup,
            roomMembers,
            verifyMemberInRoom: isGroup
              ? async (userId: string) => {
                  const status = await checkLineMemberStatus(
                    env.LINE_CHANNEL_ACCESS_TOKEN,
                    event.source,
                    userId
                  );
                  if (status === 'not_found') {
                    await deleteRoomMember(env.DB, roomId, userId);
                    return false;
                  }
                  return true;
                }
              : undefined,
          }
        );

        await saveSentBubbles(env.DB, roomId, persona.name, sentBubbles);
        await writeDebugLog(env.DB, {
          level: 'info',
          event: sidecarConfigured ? 'sidecar_offline_cloud_fallback' : 'cloud_power_replied',
          roomId,
          model: cloudResult.modelUsed,
          detail: `cmd=${powerCmd.command} bubbles=${sentBubbles.length} queries=${JSON.stringify(cloudResult.searchQueries)}`,
          durationMs: Date.now() - startedAt,
        });
        await maybeRunAutoMemory(env, persona, features, roomId);
        return;
      }

      // 非白名單成員：不掃興，優雅退回一般雲端聊天
      await writeDebugLog(env.DB, {
        level: 'info',
        event: 'power_cmd_denied_fallback_chat',
        roomId,
        detail: `user=${event.source.userId ?? 'unknown'} cmd=${powerCmd.command}`,
      });
    }

    // 一般對話與 /summary
    const isSummary = /^\/summary(\s|$)/i.test(cleanPrompt);
    const promptForAi = isSummary
      ? cleanPrompt.replace(/^\/summary\s*/i, '').trim()
      : powerCmd
        ? powerCmd.prompt || '你好，請問有什麼需要幫忙的嗎？'
        : cleanPrompt || '嗨，叫我有什麼事？';

    let media: MediaAttachment | null = null;
    let liveContext = null;
    let roomMembers: RoomMember[] = [];
    let botProfile: BotProfileState | null = null;

    if (!isSummary) {
      [media, liveContext, roomMembers, botProfile] = await Promise.all([
        resolveRelatedMedia(env, roomId, quotedMessage, promptForAi),
        fetchLiveContext({
          userPrompt: promptForAi,
          quotedText: quotedMessage?.content,
          persona,
          nativeSearchEnabled: features.googleSearchEnabled,
        }),
        isGroup ? getRoomMembers(env.DB, roomId) : Promise.resolve([]),
        getBotProfileState(env.DB),
      ]);
    } else {
      botProfile = await getBotProfileState(env.DB);
    }

    await saveMessage(env.DB, {
      room_id: roomId,
      line_message_id: msg.id,
      role: 'user',
      user_id: event.source.userId ?? null,
      display_name: senderName,
      message_type: 'text',
      content: rawText,
      created_at: event.timestamp || Date.now(),
    });

    const result = await generateGeminiReply({
      env,
      persona,
      roomId,
      history,
      roomMemory: roomMemory?.memory_text ?? null,
      userPrompt: promptForAi,
      senderName,
      isGroup,
      roomMembers,
      botProfile,
      media,
      quotedMessage,
      liveContext,
      mode: isSummary ? 'summary' : 'chat',
    });

    await applyNaturalTypingDelay(features, result.text, startedAt);

    const sentBubbles = await replyTextMessage(
      env.LINE_CHANNEL_ACCESS_TOKEN,
      event.replyToken,
      result.text,
      {
        quoteToken: msg.quoteToken,
        isGroup,
        roomMembers,
        verifyMemberInRoom: isGroup
          ? async (userId: string) => {
              const status = await checkLineMemberStatus(
                env.LINE_CHANNEL_ACCESS_TOKEN,
                event.source,
                userId
              );
              if (status === 'not_found') {
                await deleteRoomMember(env.DB, roomId, userId);
                return false;
              }
              return true;
            }
          : undefined,
      }
    );

    await saveSentBubbles(env.DB, roomId, persona.name, sentBubbles);

    const mentionCount = sentBubbles.reduce((sum, b) => sum + (b.mentionCount ?? 0), 0);
    await writeDebugLog(env.DB, {
      level: 'info',
      event: 'replied',
      roomId,
      model: result.modelUsed,
      detail: `reason=${triggerCheck.reason} mode=${isSummary ? 'summary' : 'chat'} media=${media?.type ?? 'none'} fallback=${result.usedFallback} bubbles=${sentBubbles.length} mentions=${mentionCount} queries=${JSON.stringify(result.searchQueries)}`,
      durationMs: Date.now() - startedAt,
    });

    if (!isSummary) {
      await maybeRunAutoMemory(env, persona, features, roomId);
    }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    console.error('處理 LINE 事件失敗:', errMsg);
    await writeDebugLog(env.DB, {
      level: 'error',
      event: 'event_error',
      roomId: getRoomId(event.source),
      detail: errMsg,
      durationMs: Date.now() - startedAt,
    });
    if (event.replyToken) {
      await replyTextMessage(
        env.LINE_CHANNEL_ACCESS_TOKEN,
        event.replyToken,
        '剛剛好像卡住了，晚點再叫我一下',
        event.message?.quoteToken
      );
    }
  }
}

/**
 * 雲端背景自動長期記憶（於回覆送出後執行，零延遲影響）
 */
async function maybeRunAutoMemory(
  env: Env,
  persona: ResolvedPersona,
  features: RuntimeFeatures,
  roomId: string
): Promise<void> {
  if (!features.autoMemoryEnabled) return;

  try {
    const existing = await getRoomMemory(env.DB, roomId);
    const now = Date.now();
    if (existing && now - existing.updated_at < AUTO_MEMORY_COOLDOWN_MS) {
      return;
    }

    const lastCursor = existing?.last_summarized_msg_id ?? 0;
    const { count, latestId } = await countMessagesSinceId(env.DB, roomId, lastCursor);
    if (count < features.autoMemoryMinMessages || latestId <= lastCursor) {
      return;
    }

    const recentMessages = await getRecentMessages(env.DB, roomId, 40);
    const start = Date.now();
    const extracted = await extractRoomMemoryUpdate({
      env,
      roomId,
      botName: persona.name,
      existingMemory: existing?.memory_text ?? '',
      recentMessages,
    });

    if (extracted.memoryText) {
      await upsertRoomMemory(
        env.DB,
        roomId,
        extracted.memoryText,
        `auto:${extracted.modelUsed}`,
        latestId
      );
      await writeDebugLog(env.DB, {
        level: 'info',
        event: 'auto_memory_updated',
        roomId,
        model: extracted.modelUsed,
        detail: `newMsgs=${count} chars=${Array.from(extracted.memoryText).length}`,
        durationMs: Date.now() - start,
      });
    } else {
      await markRoomMemoryCursor(env.DB, roomId, latestId);
    }
  } catch (err) {
    console.warn('背景自動記憶萃取失敗（不影響對話）:', err instanceof Error ? err.message : String(err));
  }
}

async function applyNaturalTypingDelay(
  features: RuntimeFeatures,
  replyText: string,
  startedAt: number
): Promise<void> {
  if (!features.typingDelayEnabled) return;
  const cleanLength = replyText
    .replace(/\|\|\|/g, '')
    .replace(/@?\[\[@[^\]]+\]\]/g, '@成員')
    .trim().length;
  const targetMs = Math.min(4500, Math.max(1800, 1000 + cleanLength * 45));
  const remainingMs = targetMs - (Date.now() - startedAt);
  if (remainingMs > 150) {
    await new Promise((resolve) => setTimeout(resolve, remainingMs));
  }
}

async function saveSentBubbles(
  db: D1Database,
  roomId: string,
  botName: string,
  bubbles: SentBubble[]
): Promise<void> {
  const baseTime = Date.now();
  for (let i = 0; i < bubbles.length; i++) {
    const b = bubbles[i];
    await saveMessage(db, {
      room_id: roomId,
      line_message_id: b.id,
      role: 'assistant',
      user_id: null,
      display_name: botName,
      message_type: 'text',
      content: b.text,
      created_at: baseTime + i,
    });
  }
}

export function checkShouldReply(
  text: string,
  isGroup: boolean,
  mentionees: LineMentionee[] | undefined,
  isReplyingToBot: boolean,
  persona: ResolvedPersona
): { shouldReply: boolean; cleanedText: string; reason: string } {
  if (/^\/(help|summary|clear|status|whoami|think|想|deep|深想|memory|記憶)(\s|$)/i.test(text)) {
    return { shouldReply: true, cleanedText: text, reason: 'command' };
  }
  if (!isGroup && /^\/(persona|benchmark|sync-profile|set-status)(\s|$)/i.test(text)) {
    return { shouldReply: true, cleanedText: text, reason: 'command' };
  }

  if (!isGroup) {
    return { shouldReply: true, cleanedText: text, reason: 'dm' };
  }

  if (isReplyingToBot) {
    const selfMention = mentionees?.find((m) => m.isSelf);
    if (selfMention) {
      const before = text.slice(0, selfMention.index);
      const after = text.slice(selfMention.index + selfMention.length);
      return {
        shouldReply: true,
        cleanedText: `${before} ${after}`.replace(/\s+/g, ' ').trim(),
        reason: 'reply_to_bot',
      };
    }
    return { shouldReply: true, cleanedText: text, reason: 'reply_to_bot' };
  }

  const selfMention = mentionees?.find((m) => m.isSelf);
  if (selfMention) {
    const before = text.slice(0, selfMention.index);
    const after = text.slice(selfMention.index + selfMention.length);
    return {
      shouldReply: true,
      cleanedText: `${before} ${after}`.replace(/\s+/g, ' ').trim(),
      reason: 'mention',
    };
  }

  const lower = text.toLowerCase();
  for (const kw of persona.triggerKeywords) {
    if (kw && lower.startsWith(kw.toLowerCase())) {
      return {
        shouldReply: true,
        cleanedText: text.slice(kw.length).replace(/^[\s,:：，]+/, '').trim(),
        reason: 'keyword',
      };
    }
  }

  return { shouldReply: false, cleanedText: text, reason: 'none' };
}

export function parsePowerCommand(
  text: string
): { command: 'think' | 'deep'; requestedModel: string; prompt: string } | null {
  const match = text.match(/^\/(think|想|deep|深想)(?:\s+([\s\S]*))?$/i);
  if (!match) return null;

  const rawCmd = match[1].toLowerCase();
  const command: 'think' | 'deep' = rawCmd === 'deep' || rawCmd === '深想' ? 'deep' : 'think';
  const rest = (match[2] ?? '').trim();

  if (!rest) {
    return { command, requestedModel: command, prompt: '' };
  }

  const firstSpace = rest.search(/\s/);
  if (firstSpace > 0) {
    const firstWord = rest.slice(0, firstSpace).toLowerCase();
    const remainder = rest.slice(firstSpace + 1).trim();
    if (SIDECAR_MODEL_ALIASES.has(firstWord) && remainder) {
      const normalizedModel =
        firstWord === 'high' ? (command === 'deep' ? 'neon-high' : 'hydrogen-high') : firstWord;
      return { command, requestedModel: normalizedModel, prompt: remainder };
    }
  }

  return { command, requestedModel: command, prompt: rest };
}

export function canUsePowerCommands(
  env: Partial<Env>,
  userId: string | undefined,
  isGroup: boolean
): boolean {
  const raw = env.BOT_ADMIN_USER_IDS?.trim();
  if (!raw) {
    // 尚未設定白名單時：私聊預設放行方便自測，群組預設關閉以保護 API 額度
    return !isGroup;
  }
  if (raw === '*') return true;
  if (!userId) return false;
  const allowSet = new Set(
    raw
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean)
  );
  return allowSet.has(userId);
}

async function resolveRelatedMediaMeta(
  env: Env,
  roomId: string,
  quotedMessage: StoredMessage | null,
  promptText: string
): Promise<{ lineMessageId: string; type: 'image' | 'audio' } | null> {
  if (
    quotedMessage?.line_message_id &&
    (quotedMessage.message_type === 'image' || quotedMessage.message_type === 'audio')
  ) {
    return {
      lineMessageId: quotedMessage.line_message_id,
      type: quotedMessage.message_type,
    };
  }

  if (MEDIA_HINT_REGEX.test(promptText)) {
    const latest = await getLatestMediaMessage(env.DB, roomId, 180);
    if (
      latest?.line_message_id &&
      (latest.message_type === 'image' || latest.message_type === 'audio')
    ) {
      return {
        lineMessageId: latest.line_message_id,
        type: latest.message_type,
      };
    }
  }

  return null;
}

async function resolveRelatedMedia(
  env: Env,
  roomId: string,
  quotedMessage: StoredMessage | null,
  promptText: string
): Promise<MediaAttachment | null> {
  const meta = await resolveRelatedMediaMeta(env, roomId, quotedMessage, promptText);
  if (!meta) return null;
  return downloadLineMedia(env.LINE_CHANNEL_ACCESS_TOKEN, meta.lineMessageId, meta.type);
}

async function resolveSenderName(
  env: Env,
  roomId: string,
  event: LineWebhookEvent
): Promise<string> {
  const userId = event.source.userId;
  if (!userId) return '成員';

  const cached = await getCachedDisplayName(env.DB, roomId, userId);
  if (cached) return cached;

  const fetched = await fetchLineDisplayName(env.LINE_CHANNEL_ACCESS_TOKEN, event.source);
  if (fetched) {
    await upsertDisplayName(env.DB, roomId, userId, fetched);
    return fetched;
  }

  return '成員';
}

async function cacheMentionedMembers(
  env: Env,
  roomId: string,
  source: LineSource,
  originalText: string,
  mentionees: LineMentionee[]
): Promise<void> {
  const candidates = mentionees.filter((m) => m.type === 'user' && m.userId && !m.isSelf);
  if (candidates.length === 0) return;

  await Promise.allSettled(
    candidates.map(async (m) => {
      const uid = m.userId!;
      const cached = await getCachedDisplayName(env.DB, roomId, uid);
      if (cached) return;

      const fetched = await fetchLineMemberDisplayName(env.LINE_CHANNEL_ACCESS_TOKEN, source, uid);
      const mentionLabel = originalText
        .slice(m.index, m.index + m.length)
        .replace(/^@/, '')
        .trim();
      const nameToStore = fetched || mentionLabel;
      if (nameToStore) {
        await upsertDisplayName(env.DB, roomId, uid, nameToStore);
      }
    })
  );
}

async function syncBotProfileIfNeeded(
  env: Env,
  persona: ResolvedPersona,
  options?: { force?: boolean; forceReanalyze?: boolean; roomId?: string }
): Promise<{
  status: 'skipped' | 'unchanged' | 'updated' | 'error';
  profile: BotProfileState | null;
  modelUsed?: string;
  detail?: string;
}> {
  const startedAt = Date.now();
  const current = await getBotProfileState(env.DB);
  const now = Date.now();

  if (!options?.force && current) {
    const hasSyncedAvatar = Boolean(current.avatar_url && current.avatar_description);
    const cooldownMs = hasSyncedAvatar
      ? BOT_PROFILE_CHECK_INTERVAL_MS
      : BOT_PROFILE_BOOTSTRAP_COOLDOWN_MS;
    if (now - current.last_checked_at < cooldownMs) {
      return { status: 'skipped', profile: current };
    }
  }

  try {
    await touchBotProfileChecked(env.DB, now);

    const botInfo = await fetchLineBotInfo(env.LINE_CHANNEL_ACCESS_TOKEN);
    if (!botInfo) {
      return { status: 'error', profile: current, detail: '無法讀取 LINE Bot Info' };
    }

    const latestUrl = botInfo.pictureUrl?.trim() || null;
    const latestName = botInfo.displayName?.trim() || current?.display_name || persona.name;

    if (!latestUrl) {
      await touchBotProfileChecked(env.DB, Date.now(), latestName);
      const updated = await getBotProfileState(env.DB);
      return { status: 'unchanged', profile: updated, detail: '官方帳號尚未設定頭像' };
    }

    const isUnchanged =
      latestUrl === current?.avatar_url &&
      Boolean(current?.avatar_description) &&
      !options?.forceReanalyze;

    if (isUnchanged) {
      await touchBotProfileChecked(env.DB, Date.now(), latestName);
      const refreshed = await getBotProfileState(env.DB);
      return { status: 'unchanged', profile: refreshed };
    }

    const media = await downloadPublicImage(latestUrl);
    if (!media) {
      return { status: 'error', profile: current, detail: '下載最新頭像圖片失敗' };
    }

    const analyzed = await describeBotAvatar(env, persona, media, options?.roomId);
    const avatarActuallyChanged =
      Boolean(current?.avatar_url) &&
      current?.avatar_url !== latestUrl &&
      Boolean(current?.avatar_description);
    const previousAvatarDescription = avatarActuallyChanged
      ? current!.avatar_description
      : current?.previous_avatar_description ?? null;

    await upsertBotAvatarProfile(env.DB, {
      displayName: latestName,
      avatarUrl: latestUrl,
      avatarDescription: analyzed.description,
      previousAvatarDescription,
      updatedAt: Date.now(),
    });

    await writeDebugLog(env.DB, {
      level: 'info',
      event: 'bot_avatar_synced',
      roomId: options?.roomId,
      model: analyzed.modelUsed,
      detail: `changed=${avatarActuallyChanged} desc=${analyzed.description}`,
      durationMs: Date.now() - startedAt,
    });

    const latestProfile = await getBotProfileState(env.DB);
    return {
      status: 'updated',
      profile: latestProfile,
      modelUsed: analyzed.modelUsed,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    await writeDebugLog(env.DB, {
      level: 'warn',
      event: 'bot_avatar_sync_fail',
      roomId: options?.roomId,
      detail: errMsg,
      durationMs: Date.now() - startedAt,
    });
    return { status: 'error', profile: current, detail: errMsg };
  }
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function formatDateTimeTaipei(timestampMs: number): string {
  return new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(timestampMs));
}

export default app;
