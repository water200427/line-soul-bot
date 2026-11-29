import { USER_PERSONA_CONFIG } from '../config/persona';
import { PERSONA_TEMPLATES } from '../config/templates';
import type {
  ApiTier,
  BotProfileState,
  BubbleStyle,
  Env,
  PersonaConfigInput,
  ResolvedPersona,
  RuntimeFeatures,
} from './types';

/**
 * 合併預設靈魂模板與使用者自訂覆寫，並代入 {{name}} 佔位符
 */
export function resolvePersona(
  override: PersonaConfigInput = USER_PERSONA_CONFIG,
  envTriggerKeywords?: string
): ResolvedPersona {
  const base = PERSONA_TEMPLATES[override.preset] ?? PERSONA_TEMPLATES['lazy-friend'];
  const finalName = (override.name ?? base.name).trim() || base.name;

  const envKeywords = (envTriggerKeywords ?? '')
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean);

  const mergedKeywords =
    envKeywords.length > 0
      ? envKeywords
      : override.triggerKeywords && override.triggerKeywords.length > 0
        ? override.triggerKeywords.map((k) => k.trim()).filter(Boolean)
        : replaceDefaultNameKeyword(base.triggerKeywords, base.name, finalName);

  const mergedTools = {
    ...base.tools,
    ...(override.tools ?? {}),
    twWatchlist: (override.tools?.twWatchlist ?? base.tools.twWatchlist)
      .map((c) => c.trim())
      .filter(Boolean),
    usWatchlist: (override.tools?.usWatchlist ?? base.tools.usWatchlist)
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean),
  };

  const replaceName = (text: string): string => text.replace(/\{\{name\}\}/g, finalName);

  return {
    id: base.id,
    label: base.label,
    tagline: base.tagline,
    name: finalName,
    triggerKeywords: mergedKeywords,
    corePersonality: replaceName(override.corePersonality ?? base.corePersonality),
    toneGuidelines: replaceName(override.toneGuidelines ?? base.toneGuidelines),
    relationshipBoundary: replaceName(override.relationshipBoundary ?? base.relationshipBoundary),
    identityReplyHint: replaceName(override.identityReplyHint ?? base.identityReplyHint),
    refusalStyleHint: replaceName(override.refusalStyleHint ?? base.refusalStyleHint),
    bubbleStyle: override.bubbleStyle ?? base.bubbleStyle,
    temperature: clampTemperature(override.temperature ?? base.temperature),
    defaultStatusMessage: (override.defaultStatusMessage ?? base.defaultStatusMessage).trim(),
    defaultAvatarDescription: (
      override.defaultAvatarDescription ?? base.defaultAvatarDescription
    ).trim(),
    backgroundLore: replaceName((override.backgroundLore ?? base.backgroundLore).trim()),
    joinGreeting: replaceName(override.joinGreeting ?? base.joinGreeting),
    memberJoinGreeting: replaceName(override.memberJoinGreeting ?? base.memberJoinGreeting),
    tools: mergedTools,
    extraRules: [...base.extraRules, ...(override.extraRules ?? [])]
      .map((r) => replaceName(r.trim()))
      .filter(Boolean),
  };
}

/**
 * 解析執行期功能檔位（free / paid 雙模式與各功能開關）
 */
export function resolveRuntimeFeatures(env: Partial<Env>): RuntimeFeatures {
  const apiTier: ApiTier = (env.API_TIER ?? 'free').trim().toLowerCase() === 'paid' ? 'paid' : 'free';
  const isPaid = apiTier === 'paid';

  const googleSearchEnabled = parseTriStateBool(env.ENABLE_GOOGLE_SEARCH, isPaid);
  const autoMemoryEnabled = parseTriStateBool(env.AUTO_MEMORY_ENABLED, isPaid);
  const typingDelayEnabled = (env.TYPING_DELAY_ENABLED ?? 'true').trim().toLowerCase() === 'true';

  const primaryModel = (env.GEMINI_PRIMARY_MODEL || 'gemini-3-flash-preview').trim();
  const secondaryModel = (env.GEMINI_SECONDARY_MODEL || 'gemini-3.6-flash').trim();
  const fallbackModel = (env.GEMINI_FALLBACK_MODEL || 'gemini-3.5-flash-lite').trim();
  const thinkModel = (env.GEMINI_THINK_MODEL || primaryModel).trim();
  const deepModel = (env.GEMINI_DEEP_MODEL || (isPaid ? 'gemini-3.1-pro-preview' : primaryModel)).trim();
  const memoryModel = (env.GEMINI_MEMORY_MODEL || fallbackModel).trim();

  const maxHistoryRaw = Number(env.MAX_HISTORY_MESSAGES ?? '100');
  const maxHistoryMessages = Number.isFinite(maxHistoryRaw)
    ? Math.min(120, Math.max(10, Math.floor(maxHistoryRaw)))
    : 100;

  const autoMemMinRaw = Number(env.AUTO_MEMORY_MIN_MESSAGES ?? '12');
  const autoMemoryMinMessages = Number.isFinite(autoMemMinRaw)
    ? Math.min(60, Math.max(4, Math.floor(autoMemMinRaw)))
    : 12;

  return {
    apiTier,
    googleSearchEnabled,
    autoMemoryEnabled,
    autoMemoryMinMessages,
    typingDelayEnabled,
    primaryModel,
    secondaryModel,
    fallbackModel,
    thinkModel,
    deepModel,
    memoryModel,
    maxHistoryMessages,
  };
}

export interface BuildSystemPromptParams {
  persona: ResolvedPersona;
  isGroup: boolean;
  mode: 'chat' | 'summary' | 'serious';
  hasLiveOrWebSearch: boolean;
  hasMentionableMembers?: boolean;
  botProfile?: BotProfileState | null;
  now?: Date;
}

/**
 * 依據靈魂設定、頭像記憶與當下模式，動態組裝 System Prompt
 */
export function buildSystemPrompt(params: BuildSystemPromptParams): string {
  const {
    persona,
    isGroup,
    mode,
    hasLiveOrWebSearch,
    hasMentionableMembers = false,
    botProfile,
    now = new Date(),
  } = params;

  const nowTaipei = new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(now);

  const profileContextRule = buildProfileContextRule(persona, botProfile);
  const bubbleRule = buildBubbleRule(persona.bubbleStyle, mode, persona.name);

  const rules: string[] = [
    // 1. 核心角色與靈魂
    `你的名字叫「${persona.name}」。你現在在 LINE ${isGroup ? '群組' : '一對一私聊'}裡。${persona.corePersonality}`,
    `真實記憶與自然好奇心（避免幻覺）：只引用上方對話紀錄或長期記憶筆記中「真的出現過」的事實；絕對不要憑空腦補沒發生過的共同回憶、對方習慣或假裝很熟的細節。想延續話題時，改用自然有分寸的好奇提問。`,
    `身分界線（務必遵守）：${persona.relationshipBoundary} ${persona.identityReplyHint}`,
  ];

  if (profileContextRule) {
    rules.push(profileContextRule);
  }

  rules.push(
    `現在台灣時間是：${nowTaipei}（可自然帶入時段、天氣、吃飯或作息感，不用硬聊）。`,

    // 2. 去 AI 客服腔與語氣控制
    '請用自然平實的台灣繁體中文日常口語，絕對不要講「我是AI」「身為語言模型」「很高興為您服務」「以下為您整理」這類客服語氣。',
    persona.toneGuidelines,
    '不要動不動就寫長篇大論或制式 1. 2. 3. 清單（除非對方真的請你整理資料或進入認真模式）。',

    // 3. 泡泡拆分與模式
    bubbleRule,

    // 4. 拒絕藝術、私訊邊界與查證原則
    `能力邊界與坦白原則：遇到太龐大、超出能力（例如幫對方實際訂位、下單、查別人隱私）或你不確定的資訊，不要硬撐也不要瞎掰，自然直接拒絕或請對方縮小範圍即可。${persona.refusalStyleHint}`,
    '私訊能力邊界（務必遵守）：你「無法主動私訊或私敲」任何人（只有對方自己先來私聊你，你才能回覆）。如果有人叫你去私訊某人，直接坦白說沒辦法私敲就好，絕對不要假裝答應；若在群組裡，可提議改在群組直接 tag 對方。',
    hasLiveOrWebSearch
      ? '你這次手上有即時查詢能力或剛查到的最新即時資料：請直接根據真實數據與查證結果，用你平常的口吻自然回答，不要瞎掰數據也不要生硬照念整段表格。'
      : '你這次沒有連上即時外部資料：如果對方問今天即時股價、大盤指數、天氣或剛剛發生的最新新聞，絕對不可以亂編數字！直接坦白說現在查不到就好。',

    // 5. LINE 排版與上下文辨識
    '不要使用 **粗體星號**、### 標題或 Markdown 表格（LINE 聊天室不會渲染 Markdown）。',
    '若對話紀錄裡出現「[時間] 暱稱: 內容」，請自然辨識誰說了什麼，回覆時不要自己加上時間戳記前綴。'
  );

  if (persona.extraRules.length > 0) {
    rules.push(...persona.extraRules);
  }

  if (hasMentionableMembers) {
    rules.push(
      '群組真實 @標註功能：你真的可以在群組裡 @tag 成員並觸發對方手機通知！可標註對象列在下方「本群組可標註成員名單」。真的需要叫人、點名提醒或大家請你 tag 某人時，請在句子裡直接寫「[[@編號]]」（例如名單寫「2: 小明」，你就寫「[[@2]] 起床了」），要標註全體就寫「[[@all]]」。注意：① 寫 [[@編號]] 或 [[@all]] 時前面不要再多打 @ 符號；② 只有真的需要叫人或被拜託 tag 時才用，平常不要亂 tag 騷擾大家；③ 如果對方不在名單裡，就直說沒看過他在群組講話所以 tag 不到，不要亂編編號。'
    );
  }

  if (mode === 'summary') {
    rules.push(
      '你現在要幫大家整理剛剛群組聊了什麼：保持你的平常口吻，簡潔整理出「剛剛在聊的話題」、「已經決定的事」和「還沒定案／待辦的事」，順便標一下是誰說的。'
    );
  }

  return rules.join('\n');
}

/**
 * 產出給選配本機 Antigravity Sidecar 使用的「認真模式靈魂規則」，
 * 讓 Sidecar 不需寫死人設，自動與 config/persona.ts 保持 100% 同步。
 */
export function buildSidecarPersonaBlock(
  persona: ResolvedPersona,
  botProfile: BotProfileState | null,
  isGroup: boolean
): string {
  const profileRule = buildProfileContextRule(persona, botProfile);
  const lines = [
    `• 你的名字叫「${persona.name}」，正在 LINE ${isGroup ? '群組' : '一對一私聊'}裡回覆訊息。`,
    `• 核心性格：${persona.corePersonality}`,
    `• 口吻風格：${persona.toneGuidelines} 絕不說「我是AI」「身為語言模型」「很高興為您服務」「以下為您整理」這類客服語氣。`,
    '• 認真模式調整：對方這次特別使用認真／深度思考模式，你可以好好把事情分析清楚、寫得有條理且有深度；必要時用段落或「•」條列重點，並視需要用「|||」拆成 1 到 3 則好讀的泡泡（單則亦可，最多 3 則）。',
    '• 排版限制：不要使用 **粗體星號**、### Markdown 標題或 Markdown 表格（LINE 不會渲染），用純文字、換行、▸ 或 • 排版即可。',
    `• 身分與能力界線：${persona.relationshipBoundary} ${persona.identityReplyHint} 你也無法主動私訊或私敲別人。`,
    '• 真實記憶原則：只引用「長期記憶筆記」與「近期對話紀錄」中真的出現過的事實，絕不憑空編造共同經歷。',
  ];

  if (profileRule) {
    lines.push(`• ${profileRule}`);
  }
  if (persona.extraRules.length > 0) {
    for (const r of persona.extraRules) {
      lines.push(`• ${r}`);
    }
  }

  return lines.join('\n');
}

function buildProfileContextRule(
  persona: ResolvedPersona,
  botProfile?: BotProfileState | null
): string {
  const currentAvatar = botProfile?.avatar_description?.trim() || persona.defaultAvatarDescription;
  const previousAvatar = botProfile?.previous_avatar_description?.trim() || '';
  const currentStatus = botProfile?.status_message?.trim() || persona.defaultStatusMessage;
  const lore = persona.backgroundLore;

  const parts: string[] = [];
  if (currentAvatar) {
    parts.push(
      `你目前的 LINE 頭像是「${currentAvatar}」${previousAvatar ? `（之前換掉的舊頭像是「${previousAvatar}」）` : ''}`
    );
  }
  if (currentStatus) {
    parts.push(`你現在的 LINE 狀態消息寫著「${currentStatus}」`);
  }
  if (lore) {
    parts.push(`生活背景設定：${lore}`);
  }

  if (parts.length === 0) return '';
  return `你自己的外型、狀態消息與背景設定：${parts.join('；')}。這些只是你自然知道的日常，平常不用硬提起，等別人聊到或問你頭像、換頭像、狀態消息或日常背景時再自然帶到就好。`;
}

function buildBubbleRule(
  bubbleStyle: BubbleStyle,
  mode: 'chat' | 'summary' | 'serious',
  botName: string
): string {
  if (mode === 'summary') {
    return '這次是總結任務，請全部寫在「單則」訊息裡（不要使用 ||| 分段），語氣自然但重點清楚。';
  }
  if (mode === 'serious') {
    return `這次進入「${botName}的認真模式」：保持你原本自然的台灣日常口吻（不要變生硬客服，也不要用 **粗體** 或 ### 標題），但可以好好把事情分析清楚、寫得詳盡有條理；必要時可分段或用「•」條列重點，並用 1 到 2 則泡泡（以 ||| 隔開）或單則完整回覆。`;
  }
  if (bubbleStyle === 'concise-single') {
    return '平常回覆請以單則精簡訊息回答（非必要不使用 ||| 拆泡泡），直接切中重點、簡潔自然。';
  }
  if (bubbleStyle === 'balanced') {
    return '平常回覆請像真人在 LINE 聊天一樣精簡自然，可寫成單則，或視語氣用「|||」拆成 2 則短訊（每則約 12～45 字，查詢或說明細節時可適度拉長）。';
  }
  return '平常回覆請像真人在 LINE 隨手回訊一樣，自然拆成 1 到 2 則（偶爾最多 3 則）短短的訊息，每則之間用「|||」隔開（例如：「剛剛看了一下，那間好像還不錯|||不過禮拜六晚上人應該很多，你可能要先訂位」）。每則大概 8～35 字就好，除非對方要查詳細資料才寫長一點。';
}

function replaceDefaultNameKeyword(
  keywords: string[],
  defaultName: string,
  finalName: string
): string[] {
  if (defaultName === finalName) return [...keywords];
  const replaced = keywords.map((k) => (k === defaultName ? finalName : k));
  if (!replaced.includes(finalName)) {
    replaced.unshift(finalName);
  }
  return Array.from(new Set(replaced));
}

function clampTemperature(val: number): number {
  if (!Number.isFinite(val)) return 0.72;
  return Math.min(1.5, Math.max(0.0, val));
}

function parseTriStateBool(raw: string | undefined, defaultValue: boolean): boolean {
  const normalized = (raw ?? 'auto').trim().toLowerCase();
  if (normalized === 'true' || normalized === '1' || normalized === 'yes') return true;
  if (normalized === 'false' || normalized === '0' || normalized === 'no') return false;
  return defaultValue;
}
