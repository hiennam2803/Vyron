import { AUTO, DEFAULT_SOURCE, DEFAULT_TARGET } from './languages.ts';
import { sanitizeReadRules } from './speech/rules.ts';
import type { ReadRule } from './speech/rules.ts';

/** Trần tốc độ đọc: nguồn duy nhất cho bộ đồng bộ, cài đặt và popup. */
export const RATE_SOFT = 1.5; // khi đọc bình thường
export const RATE_HARD = 1.7; // khi bắt kịp video (cũng là mức tối đa người dùng chọn được)

export type CaptionKind = 'manual' | 'asr';

export interface CaptionTrack {
  languageCode: string;
  name: string;
  kind: CaptionKind; // 'asr' = phụ đề tự động
  vssId: string;
  baseUrl: string;
  isTranslatable: boolean;
}
export type CaptionTrackInfo = Omit<CaptionTrack, 'baseUrl'>;

export interface TranscriptSegment {
  id: string;
  startTime: number; // giây
  endTime: number; // giây (với phụ đề tự động đã cắt tại thời điểm đoạn kế bắt đầu)
  rawEndTime: number; // endTime gốc từ YouTube, trước khi chuẩn hóa
  originalText: string;
  sourceLanguage: string;
}

export interface TranscriptStats {
  count: number;
  sourceCount?: number; // số mảnh phụ đề gốc trước khi gộp thành câu
  overlapCount: number; // số đoạn bắt đầu trước khi đoạn trước kết thúc
  duplicatesRemoved: number;
  estimatedEndCount: number; // số đoạn thiếu duration phải ước lượng endTime
  clippedCount: number; // số đoạn bị cắt endTime vì chồng lấn (chỉ khi bật clipOverlaps)
  firstStart: number;
  lastEnd: number;
}

export type ErrorCode =
  | 'NO_PLAYER'
  | 'VIDEO_MISMATCH'
  | 'NO_CAPTION_TRACKS'
  | 'FETCH_FAILED'
  | 'EMPTY_RESPONSE'
  | 'PARSE_FAILED'
  | 'EMPTY_TRANSCRIPT'
  | 'BRIDGE_TIMEOUT'
  | 'TRANSLATOR_UNSUPPORTED'
  | 'TRANSLATOR_UNAVAILABLE'
  | 'TRANSLATOR_NEEDS_ACTIVATION'
  | 'TRANSLATOR_FAILED'
  | 'UNKNOWN';

export interface VyronError {
  code: ErrorCode;
  message: string;
  hint?: string | undefined;
}

export type Status = 'not-video-page' | 'loading' | 'ready' | 'error';

export interface PlaybackSnapshot {
  currentTime: number;
  duration: number;
  paused: boolean;
  seeking: boolean;
  ended: boolean;
  playbackRate: number;
  adShowing: boolean;
}

export interface StateSnapshot {
  status: Status;
  videoId: string | null;
  error: VyronError | null;
  tracks: CaptionTrackInfo[];
  selectedTrackIndex: number;
  fetchMethod: string | null;
  fetchNote: string | null; // vì sao cách lấy trực tiếp từ baseUrl thất bại (nếu phải dùng phương án dự phòng)
  segmentsVersion: number;
  stats: TranscriptStats | null;
  playback: PlaybackSnapshot | null;
  currentSegmentIndex: number;
  translation: TranslationSnapshot;
  translationVersion: number;
  speech: SpeechSnapshot;
  current: { original: string; translation: string | null } | null;
  log: string[];
}

export type TranslationPhase =
  | 'idle'
  | 'checking'
  | 'unsupported' // Chrome không có Translator API, hoặc cặp ngôn ngữ không khả dụng
  | 'needs-download' // cần người dùng bấm trên trang để tải gói ngôn ngữ
  | 'downloading'
  | 'preparing'
  | 'ready'
  | 'error'
  | 'not-needed'; // ngôn ngữ nguồn đã là ngôn ngữ đích

export interface TranslationSnapshot {
  phase: TranslationPhase;
  progress: number; // 0..1, khi tải gói ngôn ngữ
  error: VyronError | null;
  total: number;
  translatedCount: number; // số đoạn đã có bản dịch
  failedCount: number; // số đoạn bỏ cuộc sau khi thử lại
  backendCalls: number; // số câu duy nhất thực sự gọi bộ dịch (còn lại lấy từ cache hoặc trùng)
  sourceLanguage: string;
  targetLanguage: string;
}

export interface VoiceInfo {
  name: string;
  lang: string;
  localService: boolean; // true = giọng chạy trên máy; false = có thể gửi văn bản qua mạng
}
export type VoiceStatus = 'loading' | 'ok' | 'no-voice' | 'only-network-voice' | 'unsupported';

export type SyncMode = 'natural' | 'catchup';
export interface SyncSnapshot {
  mode: SyncMode;
  rate: number; // tốc độ của câu gần nhất
  lagSeconds: number; // giây thực mà giọng đang chậm hơn phụ đề
  skipped: number; // số đoạn bị bỏ nguyên vì quá cũ
  unitsPerSecond: number; // tốc độ đọc đo được của giọng ở 1.0x
}

export interface SpeechSnapshot {
  status: VoiceStatus;
  voices: VoiceInfo[]; // chỉ giọng của ngôn ngữ đích
  selectedVoice: VoiceInfo | null;
  speaking: boolean;
  lastError: string | null;
  needsActivation: boolean; // Chrome chặn đọc vì trang chưa có thao tác của người dùng
  sync: SyncSnapshot;
}

// ---- content script (isolated world) <-> page bridge (MAIN world), qua window.postMessage ----
export const BRIDGE_REQ = 'vyron-content' as const;
export const BRIDGE_RES = 'vyron-page' as const;

export type BridgeCall =
  | { type: 'GET_TRACKS'; videoId: string }
  | {
      type: 'FETCH_TRACK';
      videoId: string;
      track: Pick<CaptionTrack, 'baseUrl' | 'languageCode' | 'kind'>;
    }
  | { type: 'TR_AVAILABILITY'; srcLang: string; tgtLang: string }
  | { type: 'TR_PREPARE'; srcLang: string; tgtLang: string }
  | { type: 'TR_TRANSLATE_BATCH'; srcLang: string; tgtLang: string; texts: string[] };

export type BridgeRequest = { source: typeof BRIDGE_REQ; id: number } & BridgeCall;
export type BridgeResponse = { source: typeof BRIDGE_RES; id: number } & (
  | { ok: true; data: unknown }
  | { ok: false; error: VyronError }
);

/** Tiến độ gửi kèm id của yêu cầu đang chạy (ví dụ tải gói ngôn ngữ). */
export interface BridgeProgress {
  source: typeof BRIDGE_RES;
  id: number;
  progress: number;
}

export type TrAvailability = 'available' | 'downloadable' | 'downloading' | 'unavailable' | 'unsupported-api';
export interface TrAvailabilityResult {
  availability: TrAvailability;
}
export interface TrBatchResult {
  items: Array<{ ok: true; text: string } | { ok: false; message: string }>;
}

export interface GetTracksResult {
  tracks: CaptionTrack[];
}
export interface FetchTrackResult {
  method: 'baseUrl' | 'player-captured';
  body: string;
  firstAttemptFailure: string | null; // lý do baseUrl thất bại khi method = 'player-captured'
}

// ---- popup <-> content script, qua chrome.tabs.sendMessage ----
export type PopupRequest = { type: 'GET_STATE' } | { type: 'RELOAD' } | { type: 'RETRY_TRANSLATION' };

/** Đổi giá trị này khi đổi bộ dịch để cache cũ không bị dùng nhầm. */
export const TRANSLATION_MODEL_ID = 'chrome-translator-v1';
/** Số đoạn dịch trước tính từ vị trí đang phát. Không dịch toàn bộ video. */
export const LOOKAHEAD_SEGMENTS = 30;
/** Số câu gửi cho bộ dịch mỗi lô. Lô nhỏ để hủy/chuyển hướng nhanh khi người dùng tua. */
export const BATCH_SIZE = 6;

export const SETTINGS_KEY = 'vyron.settings';

/**
 * Chỉ giữ những gì người dùng thật sự cần chọn. Tốc độ đọc, chế độ đồng bộ, bỏ nhãn âm thanh
 * đều do VYRON tự quyết định (xem speech/driver.ts).
 */
export interface UserSettings {
  settingsVersion: number;
  speechEnabled: boolean;
  /** Âm lượng video khi giọng dịch đang đọc, theo tỷ lệ âm lượng gốc (0 - 1). */
  duckLevel: number;
  /** Giọng chọn tay. null = tự chọn giọng tiếng Việt tốt nhất chạy trên máy. */
  voiceName: string | null;
  /** Giọng qua mạng (như Hoài My, Nam Minh trên Edge) gửi văn bản tới dịch vụ giọng nói -> mặc định bật, tắt được trong popup. */
  allowNetworkVoice: boolean;
  /** Câu có tối đa chừng này từ thì bỏ dấu câu để đọc lướt liền mạch (0 = luôn giữ dấu câu). */
  shortSentenceWords: number;
  /** Tốc độ đọc tối đa khi phải bắt kịp video (1.1 - 1.7). Thấp hơn thì nghe tự nhiên hơn nhưng dễ bỏ sót câu. */
  maxRate: number;
  /** Ngôn ngữ phụ đề ưu tiên ('auto' = theo video) và ngôn ngữ dịch sang. */
  sourceLang: string;
  targetLang: string;
  /** Từ điển cách đọc của người dùng (chỉ đổi giọng đọc, không đổi chữ hiển thị). */
  readRules: ReadRule[];
}

/** Bản cài đặt hiện tại. Bản < 2 chưa có giọng qua mạng bật sẵn nên được chuyển sang bật một lần. */
export const SETTINGS_VERSION = 2;
export const SHORT_WORDS_MAX = 12;
export const MAX_RATE_MIN = 1.1;
export const MAX_RATE_MAX = RATE_HARD;

export const DEFAULT_SETTINGS: UserSettings = {
  settingsVersion: SETTINGS_VERSION,
  speechEnabled: true,
  duckLevel: 0.15,
  voiceName: null,
  allowNetworkVoice: true,
  shortSentenceWords: 5,
  maxRate: RATE_HARD,
  sourceLang: DEFAULT_SOURCE,
  targetLang: DEFAULT_TARGET,
  readRules: [],
};

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const isLang = (v: unknown): v is string => typeof v === 'string' && /^[a-z]{2,3}(-Hant)?$/.test(v);
const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

export function sanitizeSettings(raw: unknown): UserSettings {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  return {
    settingsVersion: SETTINGS_VERSION,
    speechEnabled: typeof r.speechEnabled === 'boolean' ? r.speechEnabled : DEFAULT_SETTINGS.speechEnabled,
    duckLevel: clamp(num(r.duckLevel, DEFAULT_SETTINGS.duckLevel), 0, 1),
    voiceName: typeof r.voiceName === 'string' && r.voiceName ? r.voiceName : null,
    allowNetworkVoice: r.settingsVersion === SETTINGS_VERSION && typeof r.allowNetworkVoice === 'boolean' ? r.allowNetworkVoice : true,
    shortSentenceWords: Math.round(clamp(num(r.shortSentenceWords, DEFAULT_SETTINGS.shortSentenceWords), 0, SHORT_WORDS_MAX)),
    maxRate: Math.round(clamp(num(r.maxRate, DEFAULT_SETTINGS.maxRate), MAX_RATE_MIN, MAX_RATE_MAX) * 10) / 10,
    sourceLang: r.sourceLang === AUTO || isLang(r.sourceLang) ? r.sourceLang : DEFAULT_SOURCE,
    targetLang: isLang(r.targetLang) ? r.targetLang : DEFAULT_TARGET,
    readRules: sanitizeReadRules(r.readRules),
  };
}

export async function loadSettings(): Promise<UserSettings> {
  const o = (await chrome.storage.local.get(SETTINGS_KEY)) as Record<string, unknown>;
  return sanitizeSettings(o[SETTINGS_KEY]);
}

export async function saveSettings(patch: Partial<UserSettings>): Promise<void> {
  const cur = await loadSettings();
  await chrome.storage.local.set({ [SETTINGS_KEY]: sanitizeSettings({ ...cur, ...patch }) });
}

/** Trả về video ID (11 ký tự) nếu URL là trang xem video YouTube, ngược lại null. */
export function getVideoIdFromUrl(href: string): string | null {
  let u: URL;
  try {
    u = new URL(href);
  } catch {
    return null;
  }
  if (!/(^|\.)youtube\.com$/.test(u.hostname)) return null;

  if (u.pathname === '/watch') {
    const v = u.searchParams.get('v');
    return v && /^[\w-]{11}$/.test(v) ? v : null;
  }
  const m = u.pathname.match(/^\/(?:shorts|live|embed)\/([\w-]{11})(?:\/|$)/);
  return m && m[1] ? m[1] : null;
}

export function normalizeText(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/** Khóa cache gồm phiên bản bộ dịch, cặp ngôn ngữ và nội dung nguồn; không phụ thuộc video nên dùng lại được giữa các video. */
export function makeCacheKey(modelId: string, source: string, target: string, text: string): string {
  return `${modelId}|${source}>${target}|${text}`;
}

/** Đổi mọi thứ bị ném ra thành VyronError. */
export function toVyronError(e: unknown, fallback: ErrorCode = 'UNKNOWN'): VyronError {
  if (typeof e === 'object' && e !== null && 'code' in e && 'message' in e) {
    const o = e as { code: unknown; message: unknown; hint?: unknown };
    return { code: o.code as ErrorCode, message: String(o.message), hint: typeof o.hint === 'string' ? o.hint : undefined };
  }
  return { code: fallback, message: e instanceof Error ? e.message : String(e) };
}
