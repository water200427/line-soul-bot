export type ApiTier = 'free' | 'paid';

export type PersonaPresetId =
  | 'lazy-friend'
  | 'sharp-buddy'
  | 'calm-partner'
  | 'midnight-radio'
  | 'custom';

export type BubbleStyle = 'short-burst' | 'balanced' | 'concise-single';

export interface ToolSettings {
  /** 是否啟用 Open-Meteo 台灣縣市即時天氣工具 */
  weather: boolean;
  /** 是否啟用 Google News 繁體中文 RSS 工具（paid 模式下原生 Google Search 會優先支援更廣泛查詢） */
  news: boolean;
  /** 是否啟用台灣證交所（TWSE）免費即時台股／ETF 工具 */
  twStocks: boolean;
  /** 是否啟用 Yahoo Finance 免費美股工具 */
  usStocks: boolean;
  /** 輸入「自選股」時要查詢的台股代碼（4~6 碼，例如 ['0050', '2330']） */
  twWatchlist: string[];
  /** 輸入「自選股」或「美股」時要查詢的美股代號（例如 ['NVDA', 'VOO']） */
  usWatchlist: string[];
}

export interface PersonaTemplate {
  /** 模板識別 ID */
  id: PersonaPresetId;
  /** 模板顯示名稱（供 /persona 與安裝精靈顯示） */
  label: string;
  /** 一句話風格簡介 */
  tagline: string;
  /** 機器人預設名字 */
  name: string;
  /** 群組內除了直接 @機器人 與引用回覆外的額外喚醒詞 */
  triggerKeywords: string[];
  /** 核心性格、語氣步調與互動氛圍描述 */
  corePersonality: string;
  /** 語氣偏好與禁忌（例如驚嘆號、Emoji、口頭禪控制） */
  toneGuidelines: string;
  /** 關係定位與界線（例如「大家的朋友，不自稱伴侶」或「低調靠譜的工作搭檔」） */
  relationshipBoundary: string;
  /** 被問到「你是誰」時的招牌自然回法參考 */
  identityReplyHint: string;
  /** 遇到超出能力或太龐大請求時的拒絕口吻範例 */
  refusalStyleHint: string;
  /** 泡泡連發風格：short-burst（1~3 則短訊）、balanced（1~2 則）、concise-single（精簡單則） */
  bubbleStyle: BubbleStyle;
  /** Gemini 生成溫度（建議 0.5 ~ 0.85；越低越冷靜精準，越高越隨興有生活感） */
  temperature: number;
  /** 預設狀態消息（LINE 官方帳號上限 20 字；亦可於私聊用 /set-status 動態更新） */
  defaultStatusMessage: string;
  /** 尚未自動看圖同步前的預設頭像描述（選填；留空則由 LINE 官方帳號頭像自動看圖產生） */
  defaultAvatarDescription: string;
  /** 可選的生活背景／主頁背景彩蛋（留空則不注入；平常不硬提，聊到才帶到） */
  backgroundLore: string;
  /** 加入群組時的打招呼文案（可用 ||| 拆多泡） */
  joinGreeting: string;
  /** 新成員進群時的簡短歡迎文案 */
  memberJoinGreeting: string;
  /** 內建免費即時工具與自選股預設設定 */
  tools: ToolSettings;
  /** 額外自訂規則（每條會附加到 System Prompt 中） */
  extraRules: string[];
}

export interface PersonaConfigInput {
  /** 選擇作為基底的靈魂模板 ID */
  preset: PersonaPresetId;
  /** 以下所有欄位皆為選填，有填就會精準覆寫模板預設值 */
  name?: string;
  triggerKeywords?: string[];
  corePersonality?: string;
  toneGuidelines?: string;
  relationshipBoundary?: string;
  identityReplyHint?: string;
  refusalStyleHint?: string;
  bubbleStyle?: BubbleStyle;
  temperature?: number;
  defaultStatusMessage?: string;
  defaultAvatarDescription?: string;
  backgroundLore?: string;
  joinGreeting?: string;
  memberJoinGreeting?: string;
  tools?: Partial<ToolSettings>;
  extraRules?: string[];
}

export type ResolvedPersona = PersonaTemplate;

export interface RuntimeFeatures {
  apiTier: ApiTier;
  googleSearchEnabled: boolean;
  autoMemoryEnabled: boolean;
  autoMemoryMinMessages: number;
  typingDelayEnabled: boolean;
  primaryModel: string;
  secondaryModel: string;
  fallbackModel: string;
  thinkModel: string;
  deepModel: string;
  memoryModel: string;
  maxHistoryMessages: number;
}

export interface Env {
  DB: D1Database;
  GEMINI_API_KEY: string;
  LINE_CHANNEL_SECRET: string;
  LINE_CHANNEL_ACCESS_TOKEN: string;
  /** 選填：白名單 LINE userId（逗號分隔；填 "*" 表示全體開放） */
  BOT_ADMIN_USER_IDS?: string;
  /** 選填：本機 Antigravity Sidecar 共用密鑰 */
  SIDECAR_SECRET?: string;
  API_TIER?: string;
  GEMINI_PRIMARY_MODEL?: string;
  GEMINI_SECONDARY_MODEL?: string;
  GEMINI_FALLBACK_MODEL?: string;
  GEMINI_THINK_MODEL?: string;
  GEMINI_DEEP_MODEL?: string;
  GEMINI_MEMORY_MODEL?: string;
  ENABLE_GOOGLE_SEARCH?: string;
  AUTO_MEMORY_ENABLED?: string;
  AUTO_MEMORY_MIN_MESSAGES?: string;
  BOT_TRIGGER_KEYWORDS?: string;
  MAX_HISTORY_MESSAGES?: string;
  TYPING_DELAY_ENABLED?: string;
}

export interface RoomMemory {
  room_id: string;
  memory_text: string;
  updated_at: number;
  updated_by: string | null;
  last_summarized_msg_id: number;
}

export interface SidecarStatus {
  id: string;
  last_seen_at: number;
  host_info: string | null;
  sidecar_version: string | null;
}

export interface AgyJobRecord {
  id: string;
  room_id: string;
  is_group: number;
  source_json: string;
  sender_user_id: string;
  sender_name: string;
  command: string;
  requested_model: string;
  user_prompt: string;
  reply_token: string;
  quote_token: string | null;
  quoted_speaker: string | null;
  quoted_content: string | null;
  media_line_message_id: string | null;
  media_type: 'image' | 'audio' | null;
  history_json: string;
  members_json: string | null;
  memory_text: string | null;
  bot_profile_json: string | null;
  live_context_text: string | null;
  status: 'pending' | 'processing' | 'done' | 'failed' | 'expired';
  conversation_id: string | null;
  model_used: string | null;
  result_text: string | null;
  error_message: string | null;
  created_at: number;
  claimed_at: number | null;
  completed_at: number | null;
}

export interface StoredMessage {
  id?: number;
  room_id: string;
  line_message_id: string | null;
  role: 'user' | 'assistant';
  user_id: string | null;
  display_name: string;
  message_type: 'text' | 'image' | 'audio';
  content: string;
  created_at: number;
}

export interface RoomMember {
  user_id: string;
  display_name: string;
}

export interface BotProfileState {
  display_name: string | null;
  avatar_url: string | null;
  avatar_description: string | null;
  previous_avatar_description: string | null;
  status_message: string | null;
  avatar_updated_at: number | null;
  last_checked_at: number;
}

export interface LineBotInfo {
  userId: string;
  basicId?: string;
  displayName?: string;
  pictureUrl?: string;
}

export interface MediaAttachment {
  mimeType: string;
  base64Data: string;
  type: 'image' | 'audio';
}

export interface LineSource {
  type: 'user' | 'group' | 'room';
  userId?: string;
  groupId?: string;
  roomId?: string;
}

export interface LineMentionee {
  index: number;
  length: number;
  type: 'user' | 'all';
  userId?: string;
  isSelf?: boolean;
}

export interface LineMessagePayload {
  id: string;
  type: string;
  text?: string;
  quoteToken?: string;
  quotedMessageId?: string;
  mention?: {
    mentionees: LineMentionee[];
  };
}

export interface LineWebhookEvent {
  type: string;
  timestamp: number;
  source: LineSource;
  replyToken?: string;
  message?: LineMessagePayload;
  joined?: {
    members: Array<{ type: string; userId: string }>;
  };
}

export interface LineWebhookBody {
  destination: string;
  events: LineWebhookEvent[];
}
