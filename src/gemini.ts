import { writeDebugLog } from './db';
import { buildSystemPrompt, resolvePersona, resolveRuntimeFeatures } from './persona-engine';
import type { LiveToolResult } from './tools';
import type {
  BotProfileState,
  Env,
  MediaAttachment,
  ResolvedPersona,
  RoomMember,
  StoredMessage,
} from './types';

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

export type GeminiReplyMode = 'chat' | 'summary' | 'think' | 'deep';

export interface GenerateReplyOptions {
  env: Env;
  persona?: ResolvedPersona;
  roomId?: string;
  history: StoredMessage[];
  roomMemory?: string | null;
  userPrompt: string;
  senderName: string;
  isGroup: boolean;
  roomMembers?: RoomMember[];
  botProfile?: BotProfileState | null;
  media?: MediaAttachment | null;
  quotedMessage?: StoredMessage | null;
  liveContext?: LiveToolResult | null;
  mode?: GeminiReplyMode;
}

export interface GenerateReplyResult {
  text: string;
  modelUsed: string;
  usedFallback: boolean;
  searchQueries: string[];
}

interface GeminiCandidatePart {
  text?: string;
  thought?: boolean;
}

interface GeminiResponse {
  candidates?: Array<{
    content?: {
      parts?: GeminiCandidatePart[];
    };
    finishReason?: string;
    groundingMetadata?: {
      webSearchQueries?: string[];
    };
  }>;
  error?: {
    code?: number;
    message?: string;
    status?: string;
  };
}

export const SEARCH_HINT_REGEX =
  /天氣|氣溫|冷不冷|熱不熱|下雨|颱風|地震|新聞|最新|最近|時事|台股|美股|大盤|加權|指數|股價|股市|台積電|漲|跌|匯率|美金|日幣|比特幣|黃金|油價|營業|幾點|地址|電話|怎麼去|推薦|評價|多少錢|價錢|價格|票價|比賽|比分|戰績|電影|上映|開賣|搶票|發售|攻略|官網|網址|論文|版本|文件|查一下|幫我查|去查|查查|搜尋|google|是誰|是什麼|發生什麼|202[5-9]|今天|明天|這週|本週|週末|查/i;

/**
 * 呼叫 Gemini 產生回覆，支援免費／課金雙檔位、原生 Google Search Grounding、
 * 思考模式（/think、/deep）與三層自動容錯降級
 */
export async function generateGeminiReply(
  options: GenerateReplyOptions
): Promise<GenerateReplyResult> {
  const { env } = options;
  const persona = options.persona ?? resolvePersona(undefined, env.BOT_TRIGGER_KEYWORDS);
  const features = resolveRuntimeFeatures(env);
  const mode: GeminiReplyMode = options.mode ?? 'chat';
  const promptMode: 'chat' | 'summary' | 'serious' =
    mode === 'think' || mode === 'deep' ? 'serious' : mode;
  const isSeriousMode = promptMode === 'serious';

  const searchAllowed = features.googleSearchEnabled && mode !== 'summary' && !options.media;
  const textForSearchCheck = `${options.quotedMessage?.content ?? ''} ${options.userPrompt}`;
  const shouldUseNativeSearch =
    searchAllowed && (isSeriousMode || SEARCH_HINT_REGEX.test(textForSearchCheck));

  const contents = buildConversationContents(options);

  const hasMentionableMembers =
    options.isGroup &&
    mode !== 'summary' &&
    Boolean(options.roomMembers && options.roomMembers.length > 0);

  // 1. 課金版或啟用原生 Google Search 時：優先嘗試原生 Grounding 搜尋
  if (shouldUseNativeSearch) {
    const searchModel =
      mode === 'deep'
        ? features.deepModel
        : mode === 'think'
          ? features.thinkModel
          : features.primaryModel;
    const searchStart = Date.now();
    try {
      const systemInstruction = buildSystemPrompt({
        persona,
        isGroup: options.isGroup,
        mode: promptMode,
        hasLiveOrWebSearch: true,
        hasMentionableMembers,
        botProfile: options.botProfile,
      });
      const result = await callGeminiModel({
        apiKey: env.GEMINI_API_KEY,
        model: searchModel,
        systemInstruction,
        contents,
        enableSearch: true,
        allowThinkingConfig: isSeriousMode && !searchModel.includes('lite'),
        thinkingBudget: mode === 'deep' ? 4096 : mode === 'think' ? 2048 : 0,
        temperature: isSeriousMode ? Math.min(persona.temperature, 0.65) : persona.temperature,
        maxOutputTokens: isSeriousMode ? 2400 : 1200,
        timeoutMs: mode === 'deep' ? 28000 : isSeriousMode ? 20000 : 14000,
      });
      await writeDebugLog(env.DB, {
        level: 'info',
        event: 'gemini_search_ok',
        roomId: options.roomId,
        model: `${searchModel}+search`,
        detail: `mode=${mode} queries=${JSON.stringify(result.searchQueries)}`,
        durationMs: Date.now() - searchStart,
      });
      return {
        text: formatForLine(result.text),
        modelUsed: `${searchModel}+search`,
        usedFallback: false,
        searchQueries: result.searchQueries,
      };
    } catch (searchErr) {
      const errMsg = searchErr instanceof Error ? searchErr.message : String(searchErr);
      console.warn(`模型 ${searchModel} (原生 Google Search) 失敗，改以純對話鏈重試: ${errMsg}`);
      await writeDebugLog(env.DB, {
        level: 'warn',
        event: 'gemini_search_fail',
        roomId: options.roomId,
        model: `${searchModel}+search`,
        detail: errMsg,
        durationMs: Date.now() - searchStart,
      });
    }
  }

  // 2. 模型容錯鏈（依模式組出不重複的降級順序）
  const hasLiveData = Boolean(options.liveContext);
  const systemInstruction = buildSystemPrompt({
    persona,
    isGroup: options.isGroup,
    mode: promptMode,
    hasLiveOrWebSearch: hasLiveData,
    hasMentionableMembers,
    botProfile: options.botProfile,
  });

  const liveSources = options.liveContext ? [options.liveContext.source] : [];
  const thinkingBudget =
    mode === 'deep' ? (features.apiTier === 'paid' ? 4096 : 2048) : mode === 'think' ? 2048 : 0;
  const maxOutputTokens = mode === 'deep' ? 2600 : mode === 'think' ? 2000 : 1000;
  const temperature = isSeriousMode ? Math.min(persona.temperature, 0.65) : persona.temperature;

  const rawModels =
    mode === 'deep'
      ? [features.deepModel, features.thinkModel, features.primaryModel, features.fallbackModel]
      : mode === 'think'
        ? [features.thinkModel, features.primaryModel, features.secondaryModel, features.fallbackModel]
        : [features.primaryModel, features.secondaryModel, features.fallbackModel];

  const uniqueModels = Array.from(new Set(rawModels.filter(Boolean)));
  const chain = uniqueModels.map((model, idx) => ({
    model,
    allowThinkingConfig: !model.includes('lite'),
    timeoutMs:
      mode === 'deep' && idx === 0
        ? 28000
        : isSeriousMode
          ? 18000
          : idx === uniqueModels.length - 1
            ? 12000
            : 8000,
  }));

  let lastErr: unknown;
  for (let i = 0; i < chain.length; i++) {
    const step = chain[i];
    const stepStart = Date.now();
    try {
      const result = await callGeminiModel({
        apiKey: env.GEMINI_API_KEY,
        model: step.model,
        systemInstruction,
        contents,
        enableSearch: false,
        allowThinkingConfig: step.allowThinkingConfig,
        thinkingBudget,
        temperature,
        maxOutputTokens,
        timeoutMs: step.timeoutMs,
      });
      return {
        text: formatForLine(result.text),
        modelUsed: isSeriousMode ? `${step.model}(${mode})` : step.model,
        usedFallback: i > 0,
        searchQueries: liveSources,
      };
    } catch (err) {
      lastErr = err;
      const errMsg = err instanceof Error ? err.message : String(err);
      const nextModel = chain[i + 1]?.model ?? 'none';
      console.warn(`模型 ${step.model} 失敗，嘗試下一個 (${nextModel}): ${errMsg}`);
      await writeDebugLog(env.DB, {
        level: 'warn',
        event: i === 0 ? 'gemini_primary_fail' : 'gemini_secondary_fail',
        roomId: options.roomId,
        model: step.model,
        detail: `mode=${mode} err=${errMsg}`,
        durationMs: Date.now() - stepStart,
      });
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('All Gemini models failed');
}

/**
 * 雲端背景自動長期記憶萃取（課金版預設啟用；免費版亦可手動開啟）
 * 回傳整合後的新記憶文字；若無值得更新的新事實則回傳 null
 */
export async function extractRoomMemoryUpdate(params: {
  env: Env;
  roomId: string;
  botName: string;
  existingMemory: string;
  recentMessages: StoredMessage[];
}): Promise<{ memoryText: string | null; modelUsed: string }> {
  const features = resolveRuntimeFeatures(params.env);
  const candidates = Array.from(
    new Set([features.memoryModel, features.fallbackModel, features.primaryModel].filter(Boolean))
  );

  const historyLines = params.recentMessages.slice(-40).map((m) => {
    const timeStr = formatTimeTaipei(m.created_at);
    const speaker = m.role === 'assistant' ? params.botName : m.display_name;
    return `[${timeStr}] ${speaker}: ${m.content}`;
  });

  const systemInstruction = [
    `你是負責為 LINE 聊天室維護長期記憶筆記的精簡摘要器（服務角色「${params.botName}」）。`,
    '你的任務是閱讀「既有長期記憶筆記」與「近期對話紀錄」，判斷是否有出現新的、已確認且值得長期記住的事實。',
    '值得記錄的內容：成員的真實喜好與忌口、綽號與彼此稱呼、學校／工作／專業背景、寵物或家庭日常、進行中的專案或長期約定、群組重要共識。',
    '絕對不可記錄：未曾出現或推測出來的事、一次性股價／天氣／新聞、無關緊要的打招呼與短暫閒聊。',
    '輸出規則：',
    '1. 若沒有值得新增或修正的長期事實，請只輸出 UNCHANGED（不要加任何其他字）。',
    '2. 若有更新，請直接輸出整合後的完整精簡筆記（純文字「• 」條列，總字數控制在 800 字以內，淘汰明顯過時的舊事項，不要使用 Markdown 粗體或標題）。',
  ].join('\n');

  const userPrompt = [
    '=== 既有長期記憶筆記 ===',
    params.existingMemory.trim() || '（目前尚無筆記）',
    '=== 既有筆記結束 ===',
    '',
    '=== 近期對話紀錄 ===',
    historyLines.join('\n'),
    '=== 對話紀錄結束 ===',
  ].join('\n');

  let lastErr: unknown;
  for (const model of candidates) {
    try {
      const res = await callGeminiModel({
        apiKey: params.env.GEMINI_API_KEY,
        model,
        systemInstruction,
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        enableSearch: false,
        allowThinkingConfig: false,
        temperature: 0.2,
        maxOutputTokens: 900,
        timeoutMs: 12000,
      });

      const cleaned = formatForLine(res.text).replace(/\|\|\|/g, '\n').trim();
      if (
        !cleaned ||
        cleaned.toUpperCase() === 'UNCHANGED' ||
        /^(無|沒有|無變動|（無）)$/.test(cleaned)
      ) {
        return { memoryText: null, modelUsed: model };
      }
      return { memoryText: cleaned.slice(0, 2200), modelUsed: model };
    } catch (err) {
      lastErr = err;
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('Auto-memory extraction failed');
}

/**
 * 平行實測目前 API Key 對各候選模型的可用性與延遲（供私聊 /benchmark 使用）
 */
export async function benchmarkCandidateModels(env: Env): Promise<string> {
  const features = resolveRuntimeFeatures(env);
  const candidates = [
    'gemini-4-neon',
    'gemini-4-hydrogen',
    'gemini-3.1-pro-preview',
    'gemini-3.6-flash',
    'gemini-3.5-flash',
    'gemini-3-flash-preview',
    'gemini-3.5-flash-lite',
    'gemini-2.5-pro',
    'gemini-2.5-flash',
  ];

  const results = await Promise.all(
    candidates.map(async (model) => {
      const start = Date.now();
      try {
        const res = await callGeminiModel({
          apiKey: env.GEMINI_API_KEY,
          model,
          systemInstruction: '用繁體中文回一句5字內的話就好。',
          contents: [{ role: 'user', parts: [{ text: '嗨' }] }],
          enableSearch: false,
          allowThinkingConfig: false,
          timeoutMs: 8000,
        });
        const ms = Date.now() - start;
        return `✅ ${model} (${ms}ms) -> ${res.text.slice(0, 12)}`;
      } catch (err) {
        const ms = Date.now() - start;
        const msg = err instanceof Error ? err.message : String(err);
        const shortErr = msg.includes('Abort')
          ? '逾時(>8s)'
          : msg.match(/HTTP \d+/)?.[0] ?? msg.slice(0, 30);
        return `❌ ${model} (${ms}ms) -> ${shortErr}`;
      }
    })
  );

  const report = [
    `📊 候選模型實測（目前檔位：${features.apiTier.toUpperCase()}，8 秒逾時）`,
    '',
    ...results,
    '',
    '💡 測出 ✅ 的模型都可直接填進 wrangler.toml 的 GEMINI_*_MODEL 變數。',
  ].join('\n');

  await writeDebugLog(env.DB, {
    level: 'info',
    event: 'benchmark',
    detail: results.join(' | '),
  });
  return report;
}

/**
 * 使用 Gemini 多模態模型自動分析機器人最新的 LINE 頭像圖片
 */
export async function describeBotAvatar(
  env: Env,
  persona: ResolvedPersona,
  media: MediaAttachment,
  roomId?: string
): Promise<{ description: string; modelUsed: string }> {
  const features = resolveRuntimeFeatures(env);
  const models = Array.from(
    new Set([features.primaryModel, features.secondaryModel, features.fallbackModel].filter(Boolean))
  );

  const systemInstruction = `你是精準客觀的圖片描述助手，負責幫名為「${persona.name}」的 LINE 機器人看懂自己目前使用的頭像圖片。請用自然流暢的台灣繁體中文寫出一段 45～100 字的單段純文字描述：直接說明畫面主角的外型特徵（人物／動物／插畫風格、髮型髮色、服裝、表情姿勢、手持物品與背景氛圍）。不要使用 Markdown、不要條列、不要加「這張圖片是」等前綴，只描述畫面裡真的看得到的細節，絕對不要腦補不存在的物件。`;

  const contents: Array<Record<string, unknown>> = [
    {
      role: 'user',
      parts: [
        {
          text: `請幫「${persona.name}」看一下這張最新頭像並寫成一段簡潔描述，讓他在跟朋友聊天時自然知道自己現在換了什麼頭像。`,
        },
        {
          inline_data: {
            mime_type: media.mimeType,
            data: media.base64Data,
          },
        },
      ],
    },
  ];

  let lastErr: unknown;
  for (const model of models) {
    const start = Date.now();
    try {
      const result = await callGeminiModel({
        apiKey: env.GEMINI_API_KEY,
        model,
        systemInstruction,
        contents,
        enableSearch: false,
        allowThinkingConfig: !model.includes('lite'),
        timeoutMs: 12000,
        temperature: 0.3,
        maxOutputTokens: 320,
      });
      const cleaned = formatForLine(result.text)
        .replace(/\|\|\|/g, ' ')
        .replace(/\s*\n+\s*/g, ' ')
        .replace(/^[「『"']+|[」』"']+$/g, '')
        .trim();
      if (!cleaned) {
        throw new Error('頭像描述結果為空');
      }
      return { description: cleaned, modelUsed: model };
    } catch (err) {
      lastErr = err;
      const errMsg = err instanceof Error ? err.message : String(err);
      await writeDebugLog(env.DB, {
        level: 'warn',
        event: 'bot_avatar_vision_fail',
        roomId,
        model,
        detail: errMsg,
        durationMs: Date.now() - start,
      });
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('All Gemini models failed for avatar vision');
}

async function callGeminiModel(params: {
  apiKey: string;
  model: string;
  systemInstruction: string;
  contents: Array<Record<string, unknown>>;
  enableSearch: boolean;
  allowThinkingConfig: boolean;
  thinkingBudget?: number;
  timeoutMs: number;
  temperature?: number;
  maxOutputTokens?: number;
}): Promise<{ text: string; searchQueries: string[] }> {
  const {
    apiKey,
    model,
    systemInstruction,
    contents,
    enableSearch,
    allowThinkingConfig,
    thinkingBudget = 0,
    timeoutMs,
    temperature = 0.72,
    maxOutputTokens = 1000,
  } = params;

  const generationConfig: Record<string, unknown> = {
    temperature,
    maxOutputTokens,
  };

  if (allowThinkingConfig) {
    generationConfig.thinkingConfig = { thinkingBudget };
  }

  const payload: Record<string, unknown> = {
    system_instruction: {
      parts: [{ text: systemInstruction }],
    },
    contents,
    generationConfig,
  };

  if (enableSearch) {
    payload.tools = [{ google_search: {} }];
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const resp = await fetch(`${GEMINI_API_BASE}/${model}:generateContent`, {
      method: 'POST',
      headers: {
        'x-goog-api-key': apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    const data = (await resp.json()) as GeminiResponse;

    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}: ${data.error?.message ?? 'Unknown Gemini API error'}`);
    }

    const candidate = data.candidates?.[0];
    const parts = candidate?.content?.parts ?? [];
    const text = parts
      .filter((p) => !p.thought && typeof p.text === 'string')
      .map((p) => p.text)
      .join('')
      .trim();

    if (!text) {
      throw new Error(`模型 ${model} 回傳空白內容 (finishReason=${candidate?.finishReason})`);
    }

    const searchQueries = candidate?.groundingMetadata?.webSearchQueries ?? [];
    return { text, searchQueries };
  } finally {
    clearTimeout(timer);
  }
}

function buildConversationContents(options: GenerateReplyOptions): Array<Record<string, unknown>> {
  const {
    history,
    roomMemory,
    userPrompt,
    senderName,
    isGroup,
    roomMembers,
    media,
    quotedMessage,
    liveContext,
    mode,
  } = options;

  const historyLines = history.map((m) => {
    const timeStr = formatTimeTaipei(m.created_at);
    const speaker = m.role === 'assistant' ? '你自己' : m.display_name;
    return `[${timeStr}] ${speaker}: ${m.content}`;
  });

  const promptBlocks: string[] = [];
  if (roomMemory && roomMemory.trim()) {
    promptBlocks.push(
      '=== 你對這個聊天室的長期記憶筆記（已確認過的真實事實，僅自然運用不要生硬背誦） ==='
    );
    promptBlocks.push(roomMemory.trim());
    promptBlocks.push('=== 長期記憶筆記結束 ===\n');
  }

  if (historyLines.length > 0) {
    promptBlocks.push('=== 近期聊天室對話紀錄 ===');
    promptBlocks.push(historyLines.join('\n'));
    promptBlocks.push('=== 對話紀錄結束 ===\n');
  }

  if (isGroup && mode !== 'summary' && roomMembers && roomMembers.length > 0) {
    const memberLines = roomMembers.map((m, idx) => `${idx + 1}: ${m.display_name}`);
    promptBlocks.push(
      '=== 本群組可標註成員名單（真的要 tag 並通知對方時，請寫 [[@編號]] 或 [[@all]]） ==='
    );
    promptBlocks.push(memberLines.join('\n'));
    promptBlocks.push('=== 名單結束 ===\n');
  }

  if (liveContext) {
    promptBlocks.push('=== 剛才查到的最新即時資料（請以此真實數據為準） ===');
    promptBlocks.push(liveContext.summary);
    promptBlocks.push('=== 即時資料結束 ===\n');
  }

  if (mode === 'summary') {
    promptBlocks.push(
      `請幫 ${senderName} 總結以上聊天室近期討論的重點。${userPrompt ? `（補充要求：${userPrompt}）` : ''}`
    );
  } else {
    if (quotedMessage) {
      const quotedSpeaker = quotedMessage.role === 'assistant' ? '你自己' : quotedMessage.display_name;
      promptBlocks.push(
        `（${senderName} 正針對 ${quotedSpeaker} 先前說的「${quotedMessage.content}」按回覆）`
      );
    }
    promptBlocks.push(`現在「${senderName}」對你說：\n${userPrompt}`);
  }

  const userParts: Array<Record<string, unknown>> = [{ text: promptBlocks.join('\n') }];

  if (media) {
    userParts.push({
      inline_data: {
        mime_type: media.mimeType,
        data: media.base64Data,
      },
    });
  }

  return [{ role: 'user', parts: userParts }];
}

function formatTimeTaipei(timestampMs: number): string {
  return new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(timestampMs));
}

/**
 * 清理 Markdown 符號，讓回覆在 LINE 訊息框裡更清爽好讀（對每個 ||| 泡泡獨立處理）
 */
export function formatForLine(text: string): string {
  return text
    .split(/\s*\|\|\|\s*/)
    .map((segment) =>
      segment
        .trim()
        .replace(/\*\*(.+?)\*\*/g, '$1')
        .replace(/^#{1,6}\s+/gm, '▸ ')
        .replace(/^\*\s+/gm, '• ')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
    )
    .filter(Boolean)
    .join('|||');
}
