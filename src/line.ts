import type { LineBotInfo, LineSource, MediaAttachment, RoomMember } from './types';

const LINE_API_BASE = 'https://api.line.me/v2/bot';
const LINE_DATA_API_BASE = 'https://api-data.line.me/v2/bot';
const MAX_MEDIA_BYTES = 8 * 1024 * 1024;
const MAX_MENTIONS_PER_MESSAGE = 20;
const MENTION_TOKEN_REGEX = /@?\[\[@\s*([^\]]+?)\s*\]\]/g;

/**
 * 使用 Web Crypto API 驗證 LINE Webhook HMAC-SHA256 簽章
 */
export async function verifyLineSignature(
  rawBody: string,
  signature: string | undefined,
  channelSecret: string
): Promise<boolean> {
  if (!signature || !channelSecret) return false;

  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(channelSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const macBuffer = await crypto.subtle.sign('HMAC', key, encoder.encode(rawBody));
  const computed = arrayBufferToBase64(macBuffer);

  return timingSafeEqual(computed, signature);
}

/**
 * 常數時間字串比較，避免時序側通道攻擊
 */
export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export interface SentBubble {
  id: string | null;
  text: string;
  mentionCount?: number;
}

export interface ReplyTextOptions {
  quoteToken?: string;
  isGroup?: boolean;
  roomMembers?: RoomMember[];
  /** 送出 textV2 前驗證該 userId 是否仍在群組中（回傳 false 時降級為純文字） */
  verifyMemberInRoom?: (userId: string) => Promise<boolean>;
}

type ResolvedMention =
  | { kind: 'all'; label: string }
  | { kind: 'user'; userId: string; label: string }
  | { kind: 'plain'; label: string };

function resolveMentionToken(rawTarget: string, members: RoomMember[]): ResolvedMention {
  const cleaned = rawTarget.replace(/^@+/, '').trim();
  if (!cleaned) {
    return { kind: 'plain', label: '' };
  }

  if (/^all$/i.test(cleaned)) {
    return { kind: 'all', label: '@All' };
  }

  // 1. 優先匹配 1-based 成員名單編號
  if (/^\d+$/.test(cleaned)) {
    const idx = Number(cleaned) - 1;
    const member = members[idx];
    if (member) {
      return {
        kind: 'user',
        userId: member.user_id,
        label: `@${member.display_name}`,
      };
    }
    return { kind: 'plain', label: '' };
  }

  // 2. 容錯：若模型直接寫暱稱，嘗試精確或唯一部分匹配
  const lower = cleaned.toLowerCase();
  const exact = members.find((m) => m.display_name.trim().toLowerCase() === lower);
  if (exact) {
    return {
      kind: 'user',
      userId: exact.user_id,
      label: `@${exact.display_name}`,
    };
  }

  const partialMatches = members.filter((m) => m.display_name.toLowerCase().includes(lower));
  if (partialMatches.length === 1) {
    const matched = partialMatches[0];
    return {
      kind: 'user',
      userId: matched.user_id,
      label: `@${matched.display_name}`,
    };
  }

  return { kind: 'plain', label: `@${cleaned}` };
}

function escapeTextV2Literal(text: string): string {
  return text.replace(/\{/g, '{{').replace(/\}/g, '}}');
}

/**
 * 將單則泡泡轉換為 LINE Message 物件（含真實 textV2 mention 與純文字降級版本）
 */
export function buildLineBubblePayload(
  chunk: string,
  params: {
    allowMention: boolean;
    members: RoomMember[];
    validUserIds: Set<string>;
    quoteToken?: string;
  }
): {
  primaryMessage: Record<string, unknown>;
  fallbackMessage: Record<string, unknown>;
  readableText: string;
  mentionCount: number;
  usedTextV2: boolean;
} {
  const { allowMention, members, validUserIds, quoteToken } = params;
  const substitution: Record<string, unknown> = {};
  let v2Text = '';
  let readableText = '';
  let mentionCount = 0;
  let lastIndex = 0;

  MENTION_TOKEN_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MENTION_TOKEN_REGEX.exec(chunk)) !== null) {
    const plainSegment = chunk.slice(lastIndex, match.index);
    v2Text += escapeTextV2Literal(plainSegment);
    readableText += plainSegment;

    const resolved = resolveMentionToken(match[1], members);
    if (resolved.kind === 'all' && allowMention && mentionCount < MAX_MENTIONS_PER_MESSAGE) {
      const key = `m${mentionCount}`;
      substitution[key] = {
        type: 'mention',
        mentionee: { type: 'all' },
      };
      v2Text += `{${key}}`;
      readableText += resolved.label;
      mentionCount += 1;
    } else if (
      resolved.kind === 'user' &&
      allowMention &&
      mentionCount < MAX_MENTIONS_PER_MESSAGE &&
      validUserIds.has(resolved.userId)
    ) {
      const key = `m${mentionCount}`;
      substitution[key] = {
        type: 'mention',
        mentionee: {
          type: 'user',
          userId: resolved.userId,
        },
      };
      v2Text += `{${key}}`;
      readableText += resolved.label;
      mentionCount += 1;
    } else {
      v2Text += escapeTextV2Literal(resolved.label);
      readableText += resolved.label;
    }

    lastIndex = match.index + match[0].length;
  }

  const tailSegment = chunk.slice(lastIndex);
  v2Text += escapeTextV2Literal(tailSegment);
  readableText += tailSegment;

  const cleanReadable = readableText.trim() || '剛剛好像卡了一下，你再說一次';
  const fallbackMessage: Record<string, unknown> = {
    type: 'text',
    text: cleanReadable,
  };
  if (quoteToken) {
    fallbackMessage.quoteToken = quoteToken;
  }

  if (mentionCount > 0) {
    const primaryMessage: Record<string, unknown> = {
      type: 'textV2',
      text: v2Text.trim(),
      substitution,
    };
    if (quoteToken) {
      primaryMessage.quoteToken = quoteToken;
    }
    return {
      primaryMessage,
      fallbackMessage,
      readableText: cleanReadable,
      mentionCount,
      usedTextV2: true,
    };
  }

  return {
    primaryMessage: fallbackMessage,
    fallbackMessage,
    readableText: cleanReadable,
    mentionCount: 0,
    usedTextV2: false,
  };
}

export interface ReplyTextResult {
  ok: boolean;
  status: number;
  errorDetail?: string;
  bubbles: SentBubble[];
}

/**
 * 透過免費 Reply API 回覆文字訊息（支援 `|||` 多泡連發與群組 `textV2` 真實 @標註）
 */
export async function replyTextMessageDetailed(
  accessToken: string,
  replyToken: string,
  text: string,
  quoteOrOptions?: string | ReplyTextOptions
): Promise<ReplyTextResult> {
  const options: ReplyTextOptions =
    typeof quoteOrOptions === 'string' ? { quoteToken: quoteOrOptions } : (quoteOrOptions ?? {});
  const allowMention = Boolean(options.isGroup);
  const members = options.roomMembers ?? [];

  const bubbles = splitBubblesForLine(text);

  const validUserIds = new Set<string>(members.map((m) => m.user_id));
  if (allowMention && options.verifyMemberInRoom && members.length > 0) {
    const referencedUserIds = new Set<string>();
    for (const chunk of bubbles) {
      MENTION_TOKEN_REGEX.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = MENTION_TOKEN_REGEX.exec(chunk)) !== null) {
        const resolved = resolveMentionToken(m[1], members);
        if (resolved.kind === 'user') {
          referencedUserIds.add(resolved.userId);
        }
      }
    }

    if (referencedUserIds.size > 0) {
      await Promise.all(
        Array.from(referencedUserIds).map(async (uid) => {
          const isValid = await options.verifyMemberInRoom!(uid);
          if (!isValid) {
            validUserIds.delete(uid);
          }
        })
      );
    }
  }

  const built = bubbles.map((chunk, idx) =>
    buildLineBubblePayload(chunk, {
      allowMention,
      members,
      validUserIds,
      quoteToken: idx === 0 ? options.quoteToken : undefined,
    })
  );

  const primaryMessages = built.map((b) => b.primaryMessage);
  const hasTextV2 = built.some((b) => b.usedTextV2);

  let resp = await sendReplyPayload(accessToken, replyToken, primaryMessages);
  let usedFallbackPlain = false;

  if (!resp.ok && hasTextV2) {
    const detail = await resp.text();
    console.warn(`LINE textV2 Reply 失敗 (${resp.status})，降級純文字重送:`, detail);
    const fallbackMessages = built.map((b) => b.fallbackMessage);
    resp = await sendReplyPayload(accessToken, replyToken, fallbackMessages);
    usedFallbackPlain = true;
  }

  if (!resp.ok) {
    const detail = await resp.text();
    console.error(`LINE Reply API 失敗 (${resp.status}):`, detail);
    return {
      ok: false,
      status: resp.status,
      errorDetail: detail,
      bubbles: built.map((b) => ({
        id: null,
        text: b.readableText,
        mentionCount: usedFallbackPlain ? 0 : b.mentionCount,
      })),
    };
  }

  try {
    const data = (await resp.json()) as { sentMessages?: Array<{ id?: string }> };
    const sent = data.sentMessages ?? [];
    return {
      ok: true,
      status: resp.status,
      bubbles: built.map((b, idx) => ({
        id: sent[idx]?.id ?? null,
        text: b.readableText,
        mentionCount: usedFallbackPlain ? 0 : b.mentionCount,
      })),
    };
  } catch {
    return {
      ok: true,
      status: resp.status,
      bubbles: built.map((b) => ({
        id: null,
        text: b.readableText,
        mentionCount: usedFallbackPlain ? 0 : b.mentionCount,
      })),
    };
  }
}

export async function replyTextMessage(
  accessToken: string,
  replyToken: string,
  text: string,
  quoteOrOptions?: string | ReplyTextOptions
): Promise<SentBubble[]> {
  const res = await replyTextMessageDetailed(accessToken, replyToken, text, quoteOrOptions);
  return res.bubbles;
}

/**
 * 主動 Push 文字訊息（僅用於私聊 replyToken 過期保底，避免誤耗群組 Push 額度）
 */
export async function pushDirectTextMessage(
  accessToken: string,
  targetId: string,
  text: string
): Promise<ReplyTextResult> {
  const chunks = splitBubblesForLine(text);
  const messages = chunks.map((c) => ({ type: 'text', text: c }));
  const resp = await fetch(`${LINE_API_BASE}/message/push`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      to: targetId,
      messages,
    }),
  });

  if (!resp.ok) {
    const detail = await resp.text();
    console.error(`LINE Push API 失敗 (${resp.status}):`, detail);
    return {
      ok: false,
      status: resp.status,
      errorDetail: detail,
      bubbles: chunks.map((c) => ({ id: null, text: c, mentionCount: 0 })),
    };
  }

  try {
    const data = (await resp.json()) as { sentMessages?: Array<{ id?: string }> };
    const sent = data.sentMessages ?? [];
    return {
      ok: true,
      status: resp.status,
      bubbles: chunks.map((c, idx) => ({
        id: sent[idx]?.id ?? null,
        text: c,
        mentionCount: 0,
      })),
    };
  } catch {
    return {
      ok: true,
      status: resp.status,
      bubbles: chunks.map((c) => ({ id: null, text: c, mentionCount: 0 })),
    };
  }
}

export function splitBubblesForLine(text: string): string[] {
  const rawSegments = text
    .split('|||')
    .map((s) => s.trim())
    .filter(Boolean);

  const bubbles: string[] = [];
  for (const seg of rawSegments) {
    for (const piece of splitTextForLine(seg)) {
      if (bubbles.length < 5) {
        bubbles.push(piece);
      }
    }
  }

  if (bubbles.length === 0) {
    bubbles.push('剛剛好像卡了一下，你再說一次');
  }

  return bubbles;
}

async function sendReplyPayload(
  accessToken: string,
  replyToken: string,
  messages: Array<Record<string, unknown>>
): Promise<Response> {
  return fetch(`${LINE_API_BASE}/message/reply`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      replyToken,
      messages,
    }),
  });
}

function splitTextForLine(text: string): string[] {
  const maxLen = 4500;
  if (text.length <= maxLen) return [text];

  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > 0 && chunks.length < 5) {
    if (remaining.length <= maxLen) {
      chunks.push(remaining);
      break;
    }
    let cut = remaining.lastIndexOf('\n', maxLen);
    if (cut < maxLen * 0.5) {
      cut = maxLen;
    }
    chunks.push(remaining.slice(0, cut).trimEnd());
    remaining = remaining.slice(cut).trimStart();
  }
  return chunks;
}

export async function showLoadingAnimation(
  accessToken: string,
  userId: string,
  loadingSeconds = 20
): Promise<void> {
  const clamped = Math.min(60, Math.max(5, Math.round(loadingSeconds / 5) * 5));
  try {
    await fetch(`${LINE_API_BASE}/chat/loading/start`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        chatId: userId,
        loadingSeconds: clamped,
      }),
    });
  } catch {
    // 動畫失敗不影響主流程
  }
}

export async function fetchLineMediaResponse(
  accessToken: string,
  messageId: string
): Promise<Response> {
  return fetch(`${LINE_DATA_API_BASE}/message/${messageId}/content`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
}

export async function fetchLineDisplayName(
  accessToken: string,
  source: LineSource
): Promise<string | null> {
  if (!source.userId) return null;
  return fetchLineMemberDisplayName(accessToken, source, source.userId);
}

export async function fetchLineMemberDisplayName(
  accessToken: string,
  source: LineSource,
  userId: string
): Promise<string | null> {
  const url = buildMemberProfileUrl(source, userId);
  try {
    const resp = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as { displayName?: string };
    return data.displayName ?? null;
  } catch {
    return null;
  }
}

export async function checkLineMemberStatus(
  accessToken: string,
  source: LineSource,
  userId: string
): Promise<'active' | 'not_found' | 'unknown'> {
  if (source.type !== 'group' && source.type !== 'room') {
    return 'unknown';
  }
  const url = buildMemberProfileUrl(source, userId);
  try {
    const resp = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (resp.ok) return 'active';
    if (resp.status === 404) return 'not_found';
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

function buildMemberProfileUrl(source: LineSource, userId: string): string {
  if (source.type === 'group' && source.groupId) {
    return `${LINE_API_BASE}/group/${source.groupId}/member/${userId}`;
  }
  if (source.type === 'room' && source.roomId) {
    return `${LINE_API_BASE}/room/${source.roomId}/member/${userId}`;
  }
  return `${LINE_API_BASE}/profile/${userId}`;
}

export async function downloadLineMedia(
  accessToken: string,
  messageId: string,
  expectedType: 'image' | 'audio'
): Promise<MediaAttachment | null> {
  try {
    const resp = await fetch(`${LINE_DATA_API_BASE}/message/${messageId}/content`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    if (!resp.ok) {
      console.error(`下載 LINE 媒體失敗 (${resp.status}) messageId=${messageId}`);
      return null;
    }

    const contentLength = Number(resp.headers.get('content-length') ?? '0');
    if (contentLength > MAX_MEDIA_BYTES) {
      console.warn(`媒體檔案過大 (${contentLength} bytes)，略過下載`);
      return null;
    }

    const buf = await resp.arrayBuffer();
    if (buf.byteLength > MAX_MEDIA_BYTES) {
      console.warn(`媒體檔案過大 (${buf.byteLength} bytes)，略過處理`);
      return null;
    }

    const headerMime = resp.headers.get('content-type')?.split(';')[0]?.trim();
    const fallbackMime = expectedType === 'image' ? 'image/jpeg' : 'audio/mp4';

    return {
      mimeType: headerMime || fallbackMime,
      base64Data: arrayBufferToBase64(buf),
      type: expectedType,
    };
  } catch (err) {
    console.error('下載 LINE 媒體發生錯誤:', err);
    return null;
  }
}

export async function fetchLineBotInfo(accessToken: string): Promise<LineBotInfo | null> {
  try {
    const resp = await fetch(`${LINE_API_BASE}/info`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!resp.ok) {
      console.warn(`查詢 LINE Bot Info 失敗 (${resp.status})`);
      return null;
    }
    const data = (await resp.json()) as LineBotInfo;
    if (!data?.userId) return null;
    return data;
  } catch (err) {
    console.error('查詢 LINE Bot Info 發生錯誤:', err);
    return null;
  }
}

export async function downloadPublicImage(imageUrl: string): Promise<MediaAttachment | null> {
  try {
    const parsed = new URL(imageUrl);
    if (parsed.protocol !== 'https:') {
      return null;
    }

    const resp = await fetch(imageUrl);
    if (!resp.ok) return null;

    const contentLength = Number(resp.headers.get('content-length') ?? '0');
    if (contentLength > MAX_MEDIA_BYTES) return null;

    const buf = await resp.arrayBuffer();
    if (buf.byteLength === 0 || buf.byteLength > MAX_MEDIA_BYTES) return null;

    const headerMime = resp.headers.get('content-type')?.split(';')[0]?.trim();
    if (headerMime && !headerMime.startsWith('image/')) return null;

    return {
      mimeType: headerMime || 'image/jpeg',
      base64Data: arrayBufferToBase64(buf),
      type: 'image',
    };
  } catch {
    return null;
  }
}

export function getRoomId(source: LineSource): string {
  if (source.type === 'group' && source.groupId) return `group:${source.groupId}`;
  if (source.type === 'room' && source.roomId) return `room:${source.roomId}`;
  if (source.userId) return `user:${source.userId}`;
  return 'unknown';
}
