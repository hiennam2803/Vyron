import type { VoiceInfo, VoiceStatus } from '../shared.ts';
import { compileReadRules } from './rules.ts';
import type { ReadRule } from './rules.ts';
import { DEFAULT_TARGET, voiceMatches } from '../languages.ts';

export function voicesFor<T extends VoiceInfo>(voices: readonly T[], lang: string): T[] {
  return voices.filter((v) => voiceMatches(v.lang, lang));
}

/** Bỏ dấu, viết thường, chỉ giữ chữ và số: "Hoài My" và "Microsoft HoaiMy Online (Natural)" đều chứa "hoaimy". */
const squash = (name: string) =>
  name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/[^a-z0-9]+/g, '');

/**
 * Thứ tự ưu tiên khi tự chọn giọng Việt: Hoài My, rồi Nam Minh (hai giọng Online (Natural) của Edge, qua mạng),
 * rồi Microsoft An (giọng trên máy), rồi giọng trên máy khác, cuối cùng mới là giọng qua mạng khác.
 */
function voiceRank(v: VoiceInfo): number {
  const n = squash(v.name);
  if (n.includes('hoaimy')) return 0;
  if (n.includes('namminh')) return 1;
  if (/microsoft an(?![a-z])/i.test(v.name)) return 2;
  return v.localService ? 3 : 4;
}

/**
 * Chọn giọng đọc. Giọng người dùng chọn tay được dùng trước; còn lại theo voiceRank. Giọng qua mạng chỉ được dùng
 * khi allowNetwork bật, vì văn bản bị gửi tới dịch vụ bên ngoài.
 */
export function pickVoice<T extends VoiceInfo>(
  voices: readonly T[],
  opts: { preferredName: string | null; allowNetwork: boolean; lang?: string },
): { voice: T | null; status: VoiceStatus } {
  const vi = voicesFor(voices, opts.lang ?? DEFAULT_TARGET);
  if (vi.length === 0) return { voice: null, status: 'no-voice' };
  const usable = vi.filter((v) => v.localService || opts.allowNetwork);
  if (usable.length === 0) return { voice: null, status: 'only-network-voice' };
  const preferred = opts.preferredName ? usable.find((v) => v.name === opts.preferredName) : undefined;
  if (preferred) return { voice: preferred, status: 'ok' };
  const best = usable.reduce((a, b) => (voiceRank(b) < voiceRank(a) ? b : a));
  return { voice: best, status: 'ok' };
}

/**
 * Bọc Web Speech API: một giọng đọc tại một thời điểm, không bao giờ phát chồng.
 * Engine KHÔNG tự cắt câu đang đọc để nhường chỗ (cắt giữa chừng là nguyên nhân bị mất/đứt chữ):
 * việc quyết định đọc gì, lúc nào do SpeechDriver đảm nhiệm; engine chỉ đọc và báo lại thời gian thật
 * (độ trễ khởi động, thời lượng đọc) để driver tự hiệu chỉnh.
 * Sự kiện của utterance đã bị hủy được nhận diện bằng token và bị bỏ qua.
 */

export interface UtteranceLike {
  text: string;
  lang: string;
  voice: unknown;
  rate: number;
  volume: number;
  pitch?: number;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((e: { error?: string }) => void) | null;
}
export interface SynthLike {
  speak(u: UtteranceLike): void;
  cancel(): void;
  resume?(): void;
  getVoices(): Array<VoiceInfo & Record<string, unknown>>;
  addEventListener(type: 'voiceschanged', cb: () => void): void;
}
export interface SpeechDeps {
  synth: SynthLike;
  createUtterance(text: string): UtteranceLike;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  now?(): number;
}
export interface SpeakRequest {
  id: string;
  text: string;
  rate: number;
}
/** Sự kiện báo cho driver. `end` chỉ phát khi câu được đọc xong thật; `abort` khi lỗi/kẹt/bị bỏ. */
export type EngineEvent =
  | { kind: 'start'; id: string; latencyMs: number }
  | { kind: 'end'; id: string; durationMs: number }
  | { kind: 'abort'; id: string; reason: string };

const START_TIMEOUT_MS = 4000;
// Chrome đôi khi không bao giờ phát onend (ví dụ sau khi trang khác gọi cancel): quá hạn thì bỏ câu để không kẹt "đang đọc".
const MAX_UTTERANCE_MS = 30000;
const MIN_DEADLINE_MS = 8000;
const MS_PER_CHAR = 200; // rộng gấp vài lần thời gian đọc thật
const VOICE_LOAD_TIMEOUT_MS = 2000;

type Voice = VoiceInfo & Record<string, unknown>;

export class SpeechEngine {
  private deps: SpeechDeps | null;
  private onChange: () => void;
  private voices: Voice[] = [];
  private voice: Voice | null = null;
  private status: VoiceStatus;
  private preferredName: string | null = null;
  private allowNetwork = false;
  private toSpeech: (text: string) => string = compileReadRules([], DEFAULT_TARGET);
  private lang = DEFAULT_TARGET;

  private current: { req: SpeakRequest; utterance: UtteranceLike } | null = null; // giữ tham chiếu: Chrome có thể ngừng đọc nếu utterance bị thu gom
  private token = 0;
  private isSpeaking = false;
  private lastError: string | null = null;
  private activationNeeded = false;
  private listener: ((e: EngineEvent) => void) | null = null;

  constructor(deps: SpeechDeps | null, onChange: () => void = () => {}) {
    this.deps = deps;
    this.onChange = onChange;
    this.status = deps ? 'loading' : 'unsupported';
  }

  setListener(fn: ((e: EngineEvent) => void) | null): void {
    this.listener = fn;
  }

  /** Nạp danh sách giọng. Chrome nạp bất đồng bộ nên có thể phải chờ sự kiện voiceschanged. */
  async init(): Promise<void> {
    const deps = this.deps;
    if (!deps) return;
    deps.synth.addEventListener('voiceschanged', () => this.refreshVoices());
    this.refreshVoices();
    if (this.voices.length > 0) return;
    await new Promise<void>((resolve) => {
      const h = deps.setTimeout(resolve, VOICE_LOAD_TIMEOUT_MS);
      deps.synth.addEventListener('voiceschanged', () => {
        deps.clearTimeout(h);
        resolve();
      });
    });
    this.refreshVoices();
  }

  configure(opts: { preferredName: string | null; allowNetwork: boolean; readRules?: readonly ReadRule[]; lang?: string }): void {
    this.lang = opts.lang ?? DEFAULT_TARGET;
    this.preferredName = opts.preferredName;
    this.allowNetwork = opts.allowNetwork;
    this.toSpeech = compileReadRules(opts.readRules ?? [], this.lang);
    this.repick();
    this.onChange();
  }

  private refreshVoices(): void {
    if (!this.deps) return;
    this.voices = this.deps.synth.getVoices();
    this.repick();
    this.onChange();
  }

  private repick(): void {
    if (!this.deps) return;
    if (this.voices.length === 0) {
      this.voice = null;
      this.status = 'loading';
      return;
    }
    const r = pickVoice(this.voices, { preferredName: this.preferredName, allowNetwork: this.allowNetwork, lang: this.lang });
    this.voice = r.voice;
    this.status = r.status;
  }

  get ready(): boolean {
    return !!this.deps && !!this.voice;
  }
  /** Đang có một câu được giao cho Chrome (chưa kết thúc). */
  get busy(): boolean {
    return this.current !== null;
  }
  get voiceName(): string | null {
    return this.voice?.name ?? null;
  }

  /** Đọc ngay. Nếu đang đọc dở câu khác thì câu đó bị hủy (driver chỉ làm vậy khi pause/tua). Trả false nếu không thể đọc. */
  speak(req: SpeakRequest): boolean {
    const deps = this.deps;
    const voice = this.voice;
    if (!deps || !voice) return false;
    if (this.current) this.cancelInternal();
    const token = ++this.token;
    const now = () => deps.now?.() ?? Date.now();
    // Luôn đọc cả câu bằng MỘT giọng (giọng của ngôn ngữ đã chọn), không đổi giọng giữa câu.
    // Quy tắc của người dùng được áp trước, rồi tới phiên âm có sẵn; chữ hiển thị không bị đổi.
    const text = this.toSpeech(req.text);
    const u = deps.createUtterance(text);
    u.voice = voice;
    u.lang = voice.lang;
    u.rate = Math.min(2, Math.max(0.5, req.rate));
    u.volume = 1; // mức tối đa mà Web Speech cho phép
    if ('pitch' in u) u.pitch = 1;
    const requestedAt = now();
    let startedAt = 0;
    let started = false;
    let startWatch: unknown = null;
    let endWatch: unknown = null;
    const clearWatch = () => {
      if (startWatch !== null) deps.clearTimeout(startWatch);
      if (endWatch !== null) deps.clearTimeout(endWatch);
      startWatch = endWatch = null;
    };
    const finish = (event: EngineEvent) => {
      clearWatch();
      this.current = null;
      this.setSpeaking(false);
      this.listener?.(event);
    };

    startWatch = deps.setTimeout(() => {
      if (token !== this.token || started) return;
      this.token++; // bỏ utterance bị kẹt để driver có thể thử câu khác
      this.lastError = 'Giọng đọc không bắt đầu (hết thời gian chờ).';
      deps.synth.cancel();
      finish({ kind: 'abort', id: req.id, reason: 'start-timeout' });
    }, START_TIMEOUT_MS);

    u.onstart = () => {
      if (token !== this.token) return;
      started = true;
      startedAt = now();
      if (startWatch !== null) deps.clearTimeout(startWatch);
      startWatch = null;
      endWatch = deps.setTimeout(() => {
        if (token !== this.token) return;
        this.token++;
        deps.synth.cancel();
        this.lastError = 'Giọng đọc bị treo, đã bỏ câu này.';
        finish({ kind: 'end', id: req.id, durationMs: 0 }); // 0: không dùng để đo tốc độ giọng
      }, Math.min(MAX_UTTERANCE_MS, Math.max(MIN_DEADLINE_MS, (text.length * MS_PER_CHAR) / u.rate)));
      this.lastError = null;
      this.activationNeeded = false;
      this.setSpeaking(true);
      this.listener?.({ kind: 'start', id: req.id, latencyMs: startedAt - requestedAt });
    };
    u.onend = () => {
      if (token !== this.token) return;
      const ended = now();
      finish({ kind: 'end', id: req.id, durationMs: started ? ended - startedAt : 0 });
    };
    const onError = (e: { error?: string }) => {
      if (token !== this.token) return;
      const err = e?.error ?? 'unknown';
      if (err !== 'canceled' && err !== 'interrupted') {
        this.lastError = err;
        this.activationNeeded = err === 'not-allowed';
      }
      finish({ kind: 'abort', id: req.id, reason: err });
    };
    u.onerror = onError;

    this.current = { req, utterance: u };
    deps.synth.resume?.(); // Chrome đôi khi kẹt ở trạng thái paused sau nhiều lần cancel
    deps.synth.speak(u);
    return true;
  }

  cancel(): void {
    this.cancelInternal();
    this.setSpeaking(false);
  }

  private cancelInternal(): void {
    this.token++; // vô hiệu hóa mọi sự kiện muộn của utterance cũ
    this.current = null;
    this.deps?.synth.cancel();
  }

  private setSpeaking(v: boolean): void {
    this.isSpeaking = v;
    this.onChange();
  }

  get speaking(): boolean {
    return this.isSpeaking;
  }

  snapshot(): {
    status: VoiceStatus;
    voices: VoiceInfo[];
    selectedVoice: VoiceInfo | null;
    speaking: boolean;
    lastError: string | null;
    needsActivation: boolean;
  } {
    return {
      status: this.status,
      voices: voicesFor(this.voices, this.lang).map((v) => ({ name: v.name, lang: v.lang, localService: v.localService })),
      selectedVoice: this.voice ? { name: this.voice.name, lang: this.voice.lang, localService: this.voice.localService } : null,
      speaking: this.isSpeaking,
      lastError: this.lastError,
      needsActivation: this.activationNeeded,
    };
  }
}

/**
 * Hạ âm lượng video khi giọng dịch đang đọc, rồi trả về mức cũ.
 * - Nhớ âm lượng gốc của người dùng; luôn trả về đúng mức đó.
 * - Nếu người dùng tự kéo âm lượng trong lúc đang hạ, không ghi đè lựa chọn của họ.
 * - Chờ một khoảng ngắn trước khi trả âm lượng để giữa các câu liền nhau không bị lên xuống liên tục.
 * Hạ âm lượng là hạ cả giọng gốc, nhạc và hiệu ứng: không tách riêng được giọng nói.
 */
export interface MediaLike extends EventTarget {
  volume: number;
}
export interface Timers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}
const realTimers: Timers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

export class VolumeDucker {
  private media: MediaLike;
  private timers: Timers;
  private rampMs: number;
  private saved: number | null = null; // âm lượng gốc của người dùng khi đang hạ
  private pendingRestore: number | null = null; // mức đang được trả về (nếu hạ lại giữa chừng thì lấy mức này, không lấy giá trị dở dang)
  private lastSet = -1;
  private overridden = false;
  private releaseTimer: unknown = null;
  private rampToken = 0;

  constructor(media: MediaLike, opts: { rampMs?: number; timers?: Timers } = {}) {
    this.media = media;
    this.rampMs = opts.rampMs ?? 150;
    this.timers = opts.timers ?? realTimers;
  }

  duck(level: number): void {
    this.clearRelease();
    if (this.saved === null) {
      this.saved = this.pendingRestore ?? this.media.volume;
      this.pendingRestore = null;
      this.overridden = false;
      this.media.addEventListener('volumechange', this.onVolumeChange);
    }
    if (this.overridden) return; // người dùng đã tự chỉnh: để yên
    this.rampTo(clamp01(this.saved * clamp01(level)));
  }

  /** Trả âm lượng sau delayMs; nếu duck() được gọi lại trước đó thì hủy. */
  release(delayMs: number): void {
    if (this.saved === null) return;
    this.clearRelease();
    if (delayMs <= 0) this.restoreNow();
    else this.releaseTimer = this.timers.setTimeout(() => this.restoreNow(), delayMs);
  }

  restoreNow(): void {
    this.clearRelease();
    if (this.saved === null) return;
    const saved = this.saved;
    this.media.removeEventListener('volumechange', this.onVolumeChange);
    this.saved = null;
    if (!this.overridden) {
      this.pendingRestore = saved;
      this.rampTo(saved);
    }
    this.overridden = false;
  }

  dispose(): void {
    this.rampToken++;
    this.restoreNow();
    this.rampToken++;
    if (this.pendingRestore !== null) this.apply(this.pendingRestore); // không để volume kẹt ở mức thấp khi hủy
    this.pendingRestore = null;
  }

  private rampTo(target: number): void {
    const token = ++this.rampToken;
    const from = this.media.volume;
    if (this.rampMs <= 0 || Math.abs(target - from) < 0.01) {
      this.apply(target);
      this.finishRamp(target);
      return;
    }
    const steps = 5;
    let i = 0;
    const step = () => {
      if (token !== this.rampToken || this.overridden) return;
      i++;
      this.apply(from + ((target - from) * i) / steps);
      if (i < steps) this.timers.setTimeout(step, this.rampMs / steps);
      else this.finishRamp(target);
    };
    step();
  }

  private finishRamp(target: number): void {
    if (this.pendingRestore !== null && Math.abs(this.pendingRestore - target) < 1e-9) this.pendingRestore = null;
  }

  private apply(v: number): void {
    const c = clamp01(v);
    this.lastSet = c;
    this.media.volume = c;
  }

  private clearRelease(): void {
    if (this.releaseTimer !== null) {
      this.timers.clearTimeout(this.releaseTimer);
      this.releaseTimer = null;
    }
  }

  private onVolumeChange = (): void => {
    if (this.saved === null || Math.abs(this.media.volume - this.lastSet) < 0.01) return; // do chính ta đặt
    this.overridden = true; // người dùng tự chỉnh: lấy mức mới làm mức gốc, hủy mọi hiệu ứng chuyển
    this.saved = this.media.volume;
    this.rampToken++;
  };
}