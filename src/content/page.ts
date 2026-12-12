import { BRIDGE_REQ, BRIDGE_RES } from '../shared.ts';
import type { VyronError, PlaybackSnapshot, BridgeCall, BridgeRequest, BridgeResponse, BridgeProgress, TrAvailabilityResult, TrBatchResult } from '../shared.ts';
import { withFallback } from '../core/translation.ts';
import type { TranslationBackend, TranslationCache } from '../core/translation.ts';

/** Mọi giả định về DOM của YouTube nằm ở đây để dễ sửa khi YouTube thay đổi. */

export function findVideoElement(): HTMLVideoElement | null {
  return (
    document.querySelector<HTMLVideoElement>('#movie_player video.html5-main-video') ??
    document.querySelector<HTMLVideoElement>('video.html5-main-video') ??
    document.querySelector<HTMLVideoElement>('video')
  );
}

/** Khi đang chiếu quảng cáo, <video> phát quảng cáo nên currentTime KHÔNG thuộc video chính. */
export function isAdShowing(): boolean {
  return document.querySelector('.html5-video-player.ad-showing') !== null;
}

export const NAVIGATION_EVENTS = ['yt-navigate-start', 'yt-navigate-finish', 'popstate'] as const;

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: VyronError) => void;
  onProgress: ((p: number) => void) | undefined;
  arm: () => void; // đặt lại đồng hồ timeout
  timer: number;
}
const pending = new Map<number, Pending>();
let nextId = 1;
let listening = false;

function ensureListener(): void {
  if (listening) return;
  listening = true;
  window.addEventListener('message', (ev: MessageEvent) => {
    if (ev.source !== window) return;
    const d = ev.data as BridgeResponse | BridgeProgress | null;
    if (!d || d.source !== BRIDGE_RES || typeof d.id !== 'number') return;
    const p = pending.get(d.id);
    if (!p) return;
    if ('progress' in d) {
      p.onProgress?.(d.progress);
      p.arm(); // còn hoạt động -> gia hạn timeout
      return;
    }
    pending.delete(d.id);
    window.clearTimeout(p.timer);
    if (d.ok) p.resolve(d.data);
    else p.reject(d.error);
  });
}

/** timeoutMs tính từ lần nhận tin gần nhất (kể cả tin tiến độ). */
export function bridgeCall<T>(call: BridgeCall, timeoutMs = 8000, onProgress?: (p: number) => void): Promise<T> {
  ensureListener();
  return new Promise<T>((resolve, reject) => {
    const id = nextId++;
    const entry: Pending = {
      resolve: resolve as (v: unknown) => void,
      reject,
      onProgress,
      timer: 0,
      arm: () => {
        window.clearTimeout(entry.timer);
        entry.timer = window.setTimeout(() => {
          pending.delete(id);
          reject({
            code: 'BRIDGE_TIMEOUT',
            message: 'Không nhận được phản hồi từ page-bridge (MAIN world).',
            hint: 'Kiểm tra Chrome ≥ 111 (chrome://version), nạp lại extension rồi tải lại tab YouTube.',
          } satisfies VyronError);
        }, timeoutMs);
      },
    };
    entry.arm();
    pending.set(id, entry);
    const req: BridgeRequest = { source: BRIDGE_REQ, id, ...call };
    window.postMessage(req, location.origin);
  });
}

async function send<T>(msg: unknown): Promise<T> {
  const res = (await chrome.runtime.sendMessage(msg)) as { ok: boolean; data?: T; error?: string } | undefined;
  if (!res?.ok) throw new Error(res?.error ?? 'service worker không phản hồi');
  return res.data as T;
}

/** Cache nằm ở service worker của extension (IndexedDB của extension, không phải của youtube.com). */
export const extensionCache: TranslationCache = {
  get: (keys) => send<Record<string, string>>({ type: 'CACHE_GET', keys }),
  set: (entries) => send<void>({ type: 'CACHE_SET', entries }),
};

/** Backend dịch dùng Chrome Translator API, chạy qua page-bridge ở MAIN world. */
const chromeTranslatorBackend: TranslationBackend = {
  async availability(source, target) {
    const r = await bridgeCall<TrAvailabilityResult>({ type: 'TR_AVAILABILITY', srcLang: source, tgtLang: target });
    return r.availability;
  },
  async prepare(source, target, onProgress) {
    // Tải gói ngôn ngữ có thể lâu: timeout tính từ lần nhận tiến độ gần nhất.
    await bridgeCall<unknown>({ type: 'TR_PREPARE', srcLang: source, tgtLang: target }, 60_000, onProgress);
  },
  async translateBatch(source, target, texts) {
    const r = await bridgeCall<TrBatchResult>({ type: 'TR_TRANSLATE_BATCH', srcLang: source, tgtLang: target, texts }, 60_000);
    return r.items;
  },
};

/** Thêm dịch vụ dự phòng vào danh sách này. */
export const translationBackend = withFallback([chromeTranslatorBackend]);

const EVENTS = [
  'play', 'playing', 'pause', 'seeking', 'seeked', 'ratechange',
  'ended', 'emptied', 'loadedmetadata', 'waiting',
] as const;

export type MonitorEventName = (typeof EVENTS)[number];

/**
 * Theo dõi trạng thái HTMLMediaElement. Không dựa riêng vào `timeupdate` (chỉ ~4Hz):
 * khi đang phát, thêm tick 100ms để xác định đoạn hiện tại chính xác hơn.
 */
export class PlaybackMonitor {
  private video: HTMLVideoElement;
  private onEvent: (name: MonitorEventName, snap: PlaybackSnapshot) => void;
  private onTick: (snap: PlaybackSnapshot) => void;
  private timer: number | null = null;
  private listeners: Array<[MonitorEventName, () => void]> = [];

  constructor(
    video: HTMLVideoElement,
    onEvent: (name: MonitorEventName, snap: PlaybackSnapshot) => void,
    onTick: (snap: PlaybackSnapshot) => void,
  ) {
    this.video = video;
    this.onEvent = onEvent;
    this.onTick = onTick;
  }

  start(): void {
    for (const name of EVENTS) {
      const handler = () => {
        const snap = this.snapshot();
        this.onEvent(name, snap);
        this.onTick(snap);
        this.updateTimer();
      };
      this.video.addEventListener(name, handler);
      this.listeners.push([name, handler]);
    }
    this.video.addEventListener('timeupdate', this.timeupdate);
    this.updateTimer();
    this.onTick(this.snapshot());
  }

  stop(): void {
    for (const [name, handler] of this.listeners) this.video.removeEventListener(name, handler);
    this.listeners = [];
    this.video.removeEventListener('timeupdate', this.timeupdate);
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
  }

  snapshot(): PlaybackSnapshot {
    const v = this.video;
    return {
      currentTime: v.currentTime,
      duration: Number.isFinite(v.duration) ? v.duration : 0,
      paused: v.paused,
      seeking: v.seeking,
      ended: v.ended,
      playbackRate: v.playbackRate,
      adShowing: isAdShowing(),
    };
  }

  private timeupdate = (): void => {
    this.onTick(this.snapshot());
  };

  private updateTimer(): void {
    const shouldRun = !this.video.paused && !this.video.ended;
    if (shouldRun && this.timer === null) {
      this.timer = window.setInterval(() => this.onTick(this.snapshot()), 100);
    } else if (!shouldRun && this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
  }
}
