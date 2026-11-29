import type { ResolvedPersona } from './types';

export interface LiveToolResult {
  source: string;
  summary: string;
}

export interface ToolQueryContext {
  userPrompt: string;
  quotedText?: string;
  combined: string;
  wantsWatchlist: boolean;
  persona: ResolvedPersona;
  /** 當 Gemini 原生 Google Search Grounding 已開啟時為 true（可用於避免與低解析度 RSS 重複） */
  nativeSearchEnabled: boolean;
}

/**
 * 可插拔即時工具介面：
 * 想擴充自訂資料源（例如 arXiv、GitHub、台鐵、氣象雷達等），
 * 只需實作此介面並加入下方 TOOL_PROVIDERS 陣列即可自動併發執行。
 */
export interface ToolProvider {
  id: string;
  shouldRun(ctx: ToolQueryContext): boolean;
  execute(ctx: ToolQueryContext): Promise<LiveToolResult | null>;
}

const TAIWAN_CITIES: Array<{ names: string[]; label: string; lat: number; lon: number }> = [
  { names: ['台北', '臺北', '北市'], label: '台北', lat: 25.033, lon: 121.5654 },
  { names: ['新北', '板橋', '三重', '中和', '永和', '新莊', '淡水'], label: '新北', lat: 25.012, lon: 121.4657 },
  { names: ['基隆'], label: '基隆', lat: 25.1276, lon: 121.7392 },
  { names: ['桃園', '中壢'], label: '桃園', lat: 24.9936, lon: 121.301 },
  { names: ['新竹', '竹北'], label: '新竹', lat: 24.8138, lon: 120.9675 },
  { names: ['苗栗'], label: '苗栗', lat: 24.5602, lon: 120.8214 },
  { names: ['台中', '臺中'], label: '台中', lat: 24.1477, lon: 120.6736 },
  { names: ['彰化'], label: '彰化', lat: 24.0518, lon: 120.5161 },
  { names: ['南投'], label: '南投', lat: 23.961, lon: 120.9719 },
  { names: ['雲林'], label: '雲林', lat: 23.7092, lon: 120.4313 },
  { names: ['嘉義'], label: '嘉義', lat: 23.4801, lon: 120.4491 },
  { names: ['台南', '臺南'], label: '台南', lat: 22.9999, lon: 120.227 },
  { names: ['高雄'], label: '高雄', lat: 22.6273, lon: 120.3014 },
  { names: ['屏東'], label: '屏東', lat: 22.6762, lon: 120.4929 },
  { names: ['宜蘭'], label: '宜蘭', lat: 24.757, lon: 121.753 },
  { names: ['花蓮'], label: '花蓮', lat: 23.9872, lon: 121.6015 },
  { names: ['台東', '臺東'], label: '台東', lat: 22.7583, lon: 121.1444 },
  { names: ['澎湖'], label: '澎湖', lat: 23.5712, lon: 119.5793 },
  { names: ['金門'], label: '金門', lat: 24.4493, lon: 118.3767 },
];

const WEATHER_CODE_MAP: Record<number, string> = {
  0: '晴朗',
  1: '大致晴朗',
  2: '多雲時晴',
  3: '陰天',
  45: '有霧',
  48: '濃霧',
  51: '微毛毛雨',
  53: '毛毛雨',
  55: '細雨',
  61: '小雨',
  63: '中雨',
  65: '大雨',
  80: '短暫陣雨',
  81: '陣雨',
  82: '強陣雨',
  95: '雷陣雨',
  96: '雷雨',
  99: '劇烈雷雨',
};

const WATCHLIST_REGEX = /自選股?|關注的?股|持股|庫存|我的股票|今天股票/i;
const TW_STOCK_REGEX = /台股|大盤|加權|指數|台積電|鴻海|聯發科|0050|0056|00878|2330|2317|2454|股價|股市|股票/i;
const COMMON_US_TICKERS = ['NVDA', 'AAPL', 'TSLA', 'MSFT', 'GOOGL', 'AMZN', 'META', 'TSM', 'QQQ', 'VOO', 'SPY', 'AMD'];
const WEATHER_REGEX = /天氣|氣溫|幾度|下雨|降雨|冷不冷|熱不熱|會不會冷|會不會熱|穿什麼/i;
const NEWS_REGEX =
  /新聞|最新|最近發生|時事|查一下|幫我查|去查|查查|發生什麼|比賽|比分|戰績|電影|上映|匯率|油價|黃金|比特幣|地震|颱風/i;

const twStockProvider: ToolProvider = {
  id: 'twse',
  shouldRun(ctx) {
    if (!ctx.persona.tools.twStocks) return false;
    if (ctx.wantsWatchlist || TW_STOCK_REGEX.test(ctx.combined)) return true;
    return ctx.persona.tools.twWatchlist.some((code) => ctx.combined.includes(code));
  },
  async execute(ctx) {
    const codes: string[] = ['tse_t00.tw'];
    const watchlist = ctx.persona.tools.twWatchlist.map(normalizeTwCode);

    if (ctx.wantsWatchlist) {
      for (const c of watchlist) {
        if (!codes.includes(c)) codes.push(c);
      }
    }

    const commonMap: Array<{ match: RegExp; code: string }> = [
      { match: /台積電|2330/, code: 'tse_2330.tw' },
      { match: /鴻海|2317/, code: 'tse_2317.tw' },
      { match: /聯發科|2454/, code: 'tse_2454.tw' },
      { match: /0050|元大台灣50/, code: 'tse_0050.tw' },
      { match: /0056/, code: 'tse_0056.tw' },
      { match: /00878/, code: 'tse_00878.tw' },
    ];

    for (const item of commonMap) {
      if (item.match.test(ctx.combined) && !codes.includes(item.code)) {
        codes.push(item.code);
      }
    }

    const customMatches = ctx.combined.matchAll(/\b(\d{4,6})\b/g);
    for (const m of customMatches) {
      const candidate = `tse_${m[1]}.tw`;
      if (!codes.includes(candidate)) {
        codes.push(candidate);
      }
    }

    try {
      const url = `https://mis.twse.com.tw/stock/api/getStockInfo.jsp?ex_ch=${encodeURIComponent(codes.join('|'))}&json=1&delay=0`;
      const resp = await fetchWithTimeout(url, 4500, {
        'User-Agent': 'Mozilla/5.0',
        Referer: 'https://mis.twse.com.tw/stock/index.jsp',
      });
      if (!resp.ok) return null;

      const data = (await resp.json()) as {
        msgArray?: Array<{
          c?: string;
          n?: string;
          z?: string;
          y?: string;
          d?: string;
          t?: string;
        }>;
      };

      const items = data.msgArray ?? [];
      if (items.length === 0) return null;

      const lines: string[] = [];
      for (const s of items) {
        const name = s.n || s.c || '未知標的';
        const prevClose = Number(s.y);
        const current = Number(s.z);
        const price = Number.isFinite(current) && current > 0 ? current : prevClose;
        if (!Number.isFinite(price) || price <= 0) continue;

        const diff = Number.isFinite(prevClose) && prevClose > 0 ? price - prevClose : 0;
        const pct = Number.isFinite(prevClose) && prevClose > 0 ? (diff / prevClose) * 100 : 0;
        const sign = diff > 0 ? '+' : '';
        const dateStr = s.d ? `${s.d.slice(0, 4)}/${s.d.slice(4, 6)}/${s.d.slice(6, 8)}` : '';
        const timeStr = s.t ? ` ${s.t}` : '';

        lines.push(
          `• ${name} (${s.c})：${price.toFixed(2)}（${sign}${diff.toFixed(2)} / ${sign}${pct.toFixed(2)}%，昨收 ${prevClose.toFixed(2)}，資料時間 ${dateStr}${timeStr}）`
        );
      }

      if (lines.length === 0) return null;
      return {
        source: 'twse',
        summary: `【台灣證交所即時／最新收盤行情】\n${lines.join('\n')}`,
      };
    } catch (err) {
      console.warn('TWSE 台股查詢失敗:', err instanceof Error ? err.message : String(err));
      return null;
    }
  },
};

const usStockProvider: ToolProvider = {
  id: 'yahoo_us',
  shouldRun(ctx) {
    if (!ctx.persona.tools.usStocks) return false;
    if (ctx.wantsWatchlist || /美股/.test(ctx.combined)) return true;
    const allTickers = Array.from(new Set([...COMMON_US_TICKERS, ...ctx.persona.tools.usWatchlist]));
    const pattern = new RegExp(`\\b(${allTickers.map(escapeRegex).join('|')})\\b`, 'i');
    return pattern.test(ctx.combined);
  },
  async execute(ctx) {
    const tickers: string[] = [];
    if (ctx.wantsWatchlist || /美股/.test(ctx.combined)) {
      for (const t of ctx.persona.tools.usWatchlist) {
        if (!tickers.includes(t)) tickers.push(t);
      }
    }

    const allTickers = Array.from(new Set([...COMMON_US_TICKERS, ...ctx.persona.tools.usWatchlist]));
    const pattern = new RegExp(`\\b(${allTickers.map(escapeRegex).join('|')})\\b`, 'gi');
    for (const m of ctx.combined.matchAll(pattern)) {
      const sym = m[1].toUpperCase();
      if (!tickers.includes(sym)) tickers.push(sym);
    }

    if (tickers.length === 0) return null;

    const lines = (
      await Promise.all(
        tickers.slice(0, 6).map(async (sym) => {
          try {
            const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?interval=1d&range=2d`;
            const resp = await fetchWithTimeout(url, 4500, { 'User-Agent': 'Mozilla/5.0' });
            if (!resp.ok) return null;
            const data = (await resp.json()) as {
              chart?: {
                result?: Array<{
                  meta?: {
                    shortName?: string;
                    regularMarketPrice?: number;
                    chartPreviousClose?: number;
                    currency?: string;
                  };
                }>;
              };
            };
            const meta = data.chart?.result?.[0]?.meta;
            if (!meta || typeof meta.regularMarketPrice !== 'number') return null;

            const price = meta.regularMarketPrice;
            const prev =
              typeof meta.chartPreviousClose === 'number' && meta.chartPreviousClose > 0
                ? meta.chartPreviousClose
                : price;
            const diff = price - prev;
            const pct = prev > 0 ? (diff / prev) * 100 : 0;
            const sign = diff > 0 ? '+' : '';
            const name = meta.shortName ? ` ${meta.shortName.trim()}` : '';
            const cur = meta.currency || 'USD';

            return `• ${sym}${name}：${cur} ${price.toFixed(2)}（${sign}${diff.toFixed(2)} / ${sign}${pct.toFixed(2)}%，前收 ${prev.toFixed(2)}）`;
          } catch {
            return null;
          }
        })
      )
    ).filter((l): l is string => l !== null);

    if (lines.length === 0) return null;
    return {
      source: 'yahoo_us',
      summary: `【美股最新行情（Yahoo Finance）】\n${lines.join('\n')}`,
    };
  },
};

const taiwanWeatherProvider: ToolProvider = {
  id: 'open_meteo',
  shouldRun(ctx) {
    return ctx.persona.tools.weather && WEATHER_REGEX.test(ctx.combined);
  },
  async execute(ctx) {
    let city = TAIWAN_CITIES[0];
    for (const c of TAIWAN_CITIES) {
      if (c.names.some((n) => ctx.combined.includes(n))) {
        city = c;
        break;
      }
    }

    try {
      const url =
        `https://api.open-meteo.com/v1/forecast?latitude=${city.lat}&longitude=${city.lon}` +
        `&current=temperature_2m,apparent_temperature,weather_code` +
        `&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max` +
        `&timezone=Asia%2FTaipei&forecast_days=2`;

      const resp = await fetchWithTimeout(url, 4500);
      if (!resp.ok) return null;

      const data = (await resp.json()) as {
        current?: {
          temperature_2m?: number;
          apparent_temperature?: number;
          weather_code?: number;
        };
        daily?: {
          temperature_2m_max?: number[];
          temperature_2m_min?: number[];
          precipitation_probability_max?: number[];
        };
      };

      const cur = data.current;
      const daily = data.daily;
      if (!cur) return null;

      const desc = WEATHER_CODE_MAP[cur.weather_code ?? -1] ?? '多雲';
      const todayRange =
        daily?.temperature_2m_min?.[0] !== undefined && daily?.temperature_2m_max?.[0] !== undefined
          ? `${daily.temperature_2m_min[0]}°C～${daily.temperature_2m_max[0]}°C`
          : '未知';
      const todayRain = daily?.precipitation_probability_max?.[0] ?? 0;
      const tomorrowRange =
        daily?.temperature_2m_min?.[1] !== undefined && daily?.temperature_2m_max?.[1] !== undefined
          ? `${daily.temperature_2m_min[1]}°C～${daily.temperature_2m_max[1]}°C（降雨機率 ${daily.precipitation_probability_max?.[1] ?? 0}%）`
          : '';

      const summary = [
        `【${city.label}即時天氣（Open-Meteo）】`,
        `• 現在：${desc}，氣溫 ${cur.temperature_2m}°C（體感 ${cur.apparent_temperature}°C）`,
        `• 今日高低溫：${todayRange}，降雨機率 ${todayRain}%`,
        tomorrowRange ? `• 明日預報：${tomorrowRange}` : '',
      ]
        .filter(Boolean)
        .join('\n');

      return { source: `weather:${city.label}`, summary };
    } catch (err) {
      console.warn('Open-Meteo 天氣查詢失敗:', err instanceof Error ? err.message : String(err));
      return null;
    }
  },
};

const googleNewsProvider: ToolProvider = {
  id: 'google_news_rss',
  shouldRun(ctx) {
    if (!ctx.persona.tools.news) return false;
    // 若課金模式已啟用 Gemini 原生 Google Search Grounding，把廣泛查詢讓給更強的原生搜尋
    if (ctx.nativeSearchEnabled) return false;
    return NEWS_REGEX.test(ctx.combined) || /查/.test(ctx.userPrompt);
  },
  async execute(ctx) {
    const query = buildNewsQuery(ctx.userPrompt, ctx.quotedText, ctx.persona.name);
    if (!query) return null;

    try {
      const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=zh-TW&gl=TW&ceid=TW:zh-Hant`;
      const resp = await fetchWithTimeout(url, 4500, { 'User-Agent': 'Mozilla/5.0' });
      if (!resp.ok) return null;

      const xml = await resp.text();
      const items: string[] = [];
      const itemRegex = /<item>([\s\S]*?)<\/item>/g;
      let match: RegExpExecArray | null;

      while ((match = itemRegex.exec(xml)) !== null && items.length < 5) {
        const block = match[1];
        const titleMatch = block.match(/<title>([\s\S]*?)<\/title>/);
        const dateMatch = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/);
        if (!titleMatch) continue;

        const title = decodeXmlEntities(titleMatch[1].replace(/<!\[CDATA\[|\]\]>/g, '').trim());
        const pubDate = dateMatch ? formatPubDateTaipei(dateMatch[1].trim()) : '';
        items.push(`• ${title}${pubDate ? `（${pubDate}）` : ''}`);
      }

      if (items.length === 0) return null;
      return {
        source: 'google_news_rss',
        summary: `【最新繁中新聞搜尋：${query}】\n${items.join('\n')}`,
      };
    } catch (err) {
      console.warn('Google News RSS 查詢失敗:', err instanceof Error ? err.message : String(err));
      return null;
    }
  },
};

/**
 * 註冊的工具清單（可自行擴充自訂 ToolProvider）
 */
export const TOOL_PROVIDERS: ToolProvider[] = [
  twStockProvider,
  usStockProvider,
  taiwanWeatherProvider,
  googleNewsProvider,
];

/**
 * 依提問內容併發執行所有命中的免費公開即時工具
 */
export async function fetchLiveContext(params: {
  userPrompt: string;
  quotedText?: string;
  persona: ResolvedPersona;
  nativeSearchEnabled: boolean;
}): Promise<LiveToolResult | null> {
  const combined = `${params.quotedText ?? ''} ${params.userPrompt}`.trim();
  if (!combined) return null;

  const ctx: ToolQueryContext = {
    userPrompt: params.userPrompt,
    quotedText: params.quotedText,
    combined,
    wantsWatchlist: WATCHLIST_REGEX.test(combined),
    persona: params.persona,
    nativeSearchEnabled: params.nativeSearchEnabled,
  };

  const activeProviders = TOOL_PROVIDERS.filter((p) => p.shouldRun(ctx));
  if (activeProviders.length === 0) return null;

  const results = (await Promise.all(activeProviders.map((p) => p.execute(ctx)))).filter(
    (r): r is LiveToolResult => r !== null
  );

  if (results.length === 0) return null;

  return {
    source: results.map((r) => r.source).join('+'),
    summary: results.map((r) => r.summary).join('\n\n'),
  };
}

function normalizeTwCode(raw: string): string {
  const clean = raw.trim();
  if (clean.startsWith('tse_') || clean.startsWith('otc_')) return clean;
  return `tse_${clean}.tw`;
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildNewsQuery(userPrompt: string, quotedText: string | undefined, botName: string): string {
  const namePattern = botName ? `${escapeRegex(botName)}|` : '';
  const stripRegex = new RegExp(
    `${namePattern}幫我|請|可以|嗎|呢|啊|喔|哦|去查|查一下|查查|查|搜尋|google|看看`,
    'gi'
  );

  const stripped = userPrompt
    .replace(stripRegex, '')
    .replace(/[？?！!。,.，\s]+/g, ' ')
    .trim();

  if (stripped.length >= 2) return stripped.slice(0, 40);

  if (quotedText) {
    const qStripped = quotedText
      .replace(new RegExp(`${namePattern}幫我|請|可以|嗎|呢|啊|喔|哦`, 'gi'), '')
      .replace(/[？?！!。,.，\s]+/g, ' ')
      .trim();
    if (qStripped.length >= 2) return qStripped.slice(0, 40);
  }
  return '';
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function formatPubDateTaipei(pubDateStr: string): string {
  const d = new Date(pubDateStr);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);
}

async function fetchWithTimeout(
  url: string,
  timeoutMs: number,
  headers?: Record<string, string>
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { headers, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}
