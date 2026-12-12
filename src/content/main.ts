import { AUTO, toLangCode, langName, titleCase } from '../languages.ts';
import { TRANSLATION_MODEL_ID, LOOKAHEAD_SEGMENTS, BATCH_SIZE, SETTINGS_KEY, DEFAULT_SETTINGS, sanitizeSettings, loadSettings, getVideoIdFromUrl, toVyronError } from '../shared.ts';
import type { CaptionTrack, TranscriptSegment, TranscriptStats, VyronError, Status, PlaybackSnapshot, StateSnapshot, TranslationSnapshot, GetTracksResult, FetchTrackResult, PopupRequest, UserSettings } from '../shared.ts';
import { findVideoElement, isAdShowing, NAVIGATION_EVENTS, bridgeCall, extensionCache, translationBackend, PlaybackMonitor } from './page.ts';
import type { MonitorEventName } from './page.ts';
import { StatusPill } from './overlay.ts';
import { parseJson3, findSegmentIndex, pickDefaultTrackIndex, findAnchorIndex, mergeIntoSentences } from '../core/transcript.ts';
import { TranslationEngine } from '../core/translation.ts';
import { SpeechDriver } from '../speech/driver.ts';
import { SpeechEngine, VolumeDucker } from '../speech/engine.ts';
import type { UtteranceLike, SynthLike } from '../speech/engine.ts';

const sleep = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));
const fmt = (t: number) => `${t.toFixed(2)}s`;

class VyronController {
  /** Tăng mỗi khi đổi video / chọn track / tải lại. Mọi tác vụ bất đồng bộ phải so khớp trước khi ghi kết quả. */
  private generation = 0;
  private videoId: string | null = null;
  private video: HTMLVideoElement | null = null;
  private monitor: PlaybackMonitor | null = null;

  private status: Status = 'not-video-page';
  private error: VyronError | null = null;
  private tracks: CaptionTrack[] = [];
  private selectedTrackIndex = -1;
  private fetchMethod: string | null = null;
  private fetchNote: string | null = null;
  private segments: TranscriptSegment[] = [];
  private segmentsVersion = 0;
  private stats: TranscriptStats | null = null;
  private currentSegmentIndex = -1;
  private playback: PlaybackSnapshot | null = null;
  private log: string[] = [];
  private pill = new StatusPill();
  private engine: TranslationEngine | null = null;
  private translationVersion = 0;
  private lastAnchor = -1;
  private syncTimer: number | null = null;
  private orphaned = false;

  private settings: UserSettings = DEFAULT_SETTINGS;
  private ducker: VolumeDucker | null = null;
  private speech = new SpeechEngine(
    typeof speechSynthesis !== 'undefined'
      ? {
          synth: speechSynthesis as unknown as SynthLike,
          createUtterance: (text) => new SpeechSynthesisUtterance(text) as unknown as UtteranceLike,
          setTimeout: (fn, ms) => window.setTimeout(fn, ms),
          clearTimeout: (h) => window.clearTimeout(h as number),
          now: () => performance.now(),
        }
      : null,
    () => this.onSpeechChange(),
  );
  private driver = new SpeechDriver({
    speech: this.speech,
    getDucker: () => this.ducker,
    // Cùng ngôn ngữ thì không có gì để dịch hay đọc.
    getSegments: () => (this.engine?.snapshot().phase === 'not-needed' ? [] : this.segments),
    getTranslation: (i) => this.engine?.getTranslation(i) ?? null,
    getSettings: () => this.settings,
  });

  start(): void {
    for (const name of NAVIGATION_EVENTS) window.addEventListener(name, () => this.sync());
    // Lưới an toàn: YouTube có thể thay <video> hoặc đổi URL mà không phát sự kiện.
    this.syncTimer = window.setInterval(() => this.sync(), 1000);
    this.speech.setListener((e) => this.driver.onEngineEvent(e));
    void this.initSpeech();
    // Trả lại âm lượng khi rời trang để YouTube không lưu mức đã bị hạ.
    window.addEventListener('pagehide', () => this.ducker?.dispose());
    chrome.runtime.onMessage.addListener((msg: PopupRequest, _sender, sendResponse) => {
      sendResponse(this.handlePopupMessage(msg));
      return false;
    });
    this.sync();
  }

  // ---------- Đồng bộ với trang ----------
  // ---------- Giọng đọc ----------
  private async initSpeech(): Promise<void> {
    try {
      this.settings = await loadSettings();
    } catch {
      /* dùng mặc định */
    }
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !changes[SETTINGS_KEY]) return;
      const prev = this.settings;
      this.settings = sanitizeSettings(changes[SETTINGS_KEY].newValue);
      this.applySettings();
      this.onLanguageChange(prev);
    });
    this.applySettings();
    this.onLanguageChange(DEFAULT_SETTINGS);
    await this.speech.init();
  }

  private applySettings(): void {
    this.speech.configure({ preferredName: this.settings.voiceName, allowNetwork: this.settings.allowNetworkVoice, readRules: this.settings.readRules, lang: this.settings.targetLang });
    this.driver.onSettingsChanged();
    this.renderPill();
  }

  private onLanguageChange(prev: UserSettings): void {
    if (prev.sourceLang !== this.settings.sourceLang) {
      if (this.videoId) this.reload();
    } else if (prev.targetLang !== this.settings.targetLang && this.status === 'ready') {
      // Giữ phụ đề, chỉ bỏ bản dịch cũ và dịch lại.
      this.setSegments(this.segments, this.stats);
      const track = this.tracks[this.selectedTrackIndex];
      if (track) this.startTranslation(this.generation, track.languageCode);
    }
  }

  private reload(): void {
    this.generation++;
    this.resetData();
    void this.loadTracks(this.generation);
  }

  private onSpeechChange(): void {
    this.driver.onSpeakingChanged(this.speech.speaking);
    this.renderPill();
  }

  /** Sau khi extension được tải lại/cập nhật, content script cũ mất kết nối và không dùng được chrome.* nữa. */
  private handleOrphaned(): void {
    if (this.orphaned) return;
    this.orphaned = true;
    if (this.syncTimer !== null) window.clearInterval(this.syncTimer);
    this.monitor?.stop();
    this.monitor = null;
    this.engine?.dispose();
    this.engine = null;
    this.speech.cancel();
    this.ducker?.dispose(); // trả lại âm lượng gốc
    this.ducker = null;
    this.pill.show({ tone: 'warn', text: 'VYRON vừa được cập nhật. Bấm F5 để tiếp tục.', sticky: true });
  }

  private sync(): void {
    if (this.orphaned) return;
    if (!chrome.runtime?.id) {
      this.handleOrphaned();
      return;
    }
    const id = getVideoIdFromUrl(location.href);
    if (id !== this.videoId) this.switchVideo(id);
    const el = id ? findVideoElement() : null;
    if (el !== this.video) this.bindVideo(el);
    this.renderPill();
  }

  private switchVideo(id: string | null): void {
    this.generation++; // hủy mọi tác vụ của video trước
    this.videoId = id;
    this.resetData();
    this.status = id ? 'loading' : 'not-video-page';
    this.note(id ? `video: ${id}` : 'không phải trang video');
    if (id) void this.loadTracks(this.generation);
  }

  private resetData(): void {
    this.error = null;
    this.tracks = [];
    this.selectedTrackIndex = -1;
    this.fetchMethod = null;
    this.fetchNote = null;
    this.setSegments([], null);
  }

  private setSegments(segments: TranscriptSegment[], stats: TranscriptStats | null): void {
    this.engine?.dispose(); // bản dịch gắn với danh sách đoạn cũ -> hủy
    this.engine = null;
    this.driver.reset();
    this.lastAnchor = -1;
    this.translationVersion++;
    this.segments = segments;
    this.stats = stats;
    this.segmentsVersion++;
    this.currentSegmentIndex = -1;
  }

  private bindVideo(el: HTMLVideoElement | null): void {
    this.monitor?.stop();
    this.monitor = null;
    this.ducker?.dispose();
    this.ducker = el ? new VolumeDucker(el) : null;
    this.driver.reset();
    this.video = el;
    this.playback = null;
    this.currentSegmentIndex = -1;
    if (!el) return;
    this.monitor = new PlaybackMonitor(
      el,
      (name, snap) => this.onPlaybackEvent(name, snap),
      (snap) => this.onTick(snap),
    );
    this.monitor.start();
    this.driver.setPlaying(!el.paused && !el.seeking);
    this.note('đã gắn vào phần tử <video>');
  }

  // ---------- Theo dõi phát ----------
  private onPlaybackEvent(name: MonitorEventName, snap: PlaybackSnapshot): void {
    const extra = name === 'ratechange' ? ` x${snap.playbackRate}` : '';
    this.note(`${fmt(snap.currentTime)} ${name}${extra}${snap.adShowing ? ' [quảng cáo]' : ''}`);
    switch (name) {
      case 'pause':
        this.driver.onPause();
        break;
      case 'playing':
        this.driver.onPlay();
        break;
      case 'seeking':
        this.driver.onSeeking();
        break;
      case 'seeked':
        this.driver.onSeeked();
        break;
      case 'emptied':
      case 'ended':
        this.driver.reset();
        break;
      default:
        break;
    }
  }

  private onTick(snap: PlaybackSnapshot): void {
    this.playback = snap;
    // Khi đang quảng cáo, currentTime thuộc quảng cáo -> không đối chiếu với phụ đề của video chính.
    if (!snap.adShowing && this.engine) {
      const anchor = findAnchorIndex(this.segments, snap.currentTime);
      if (anchor !== this.lastAnchor) {
        this.lastAnchor = anchor;
        this.engine.setPlayhead(anchor);
      }
    }
    const idx = snap.adShowing ? -1 : findSegmentIndex(this.segments, snap.currentTime);
    this.driver.onAd(snap.adShowing);
    // Luôn cập nhật mốc thời gian (kể cả khi đang tua) để lúc 'seeked' bộ đọc biết đúng vị trí mới.
    if (!snap.adShowing) this.driver.onTime(snap.currentTime, snap.playbackRate);
    if (idx !== this.currentSegmentIndex) {
      this.currentSegmentIndex = idx;
      this.note(idx >= 0 ? `đoạn #${idx} bắt đầu hiệu lực` : 'ngoài mọi đoạn phụ đề');
    }
    this.renderPill();
  }

  // ---------- Lấy phụ đề ----------
  private async loadTracks(gen: number): Promise<void> {
    const videoId = this.videoId;
    if (!videoId) return;
    this.status = 'loading';
    this.error = null;
    try {
      const { tracks } = await this.getTracksWithRetry(videoId, gen);
      if (gen !== this.generation) return;
      this.tracks = tracks;
      this.selectedTrackIndex = pickDefaultTrackIndex(tracks, this.settings.sourceLang === AUTO ? AUTO : this.settings.sourceLang.split('-')[0]);
      this.note(`tìm thấy ${tracks.length} track phụ đề`);
      await this.loadSelectedTrack(gen);
    } catch (e) {
      this.fail(gen, e);
    }
  }

  /** Player có thể chưa nạp xong dữ liệu video mới ngay sau khi điều hướng SPA -> thử lại vài lần. */
  private async getTracksWithRetry(videoId: string, gen: number): Promise<GetTracksResult> {
    const maxAttempts = 12;
    for (let attempt = 1; ; attempt++) {
      try {
        return await bridgeCall<GetTracksResult>({ type: 'GET_TRACKS', videoId });
      } catch (e) {
        const err = toVyronError(e);
        const retryable = err.code === 'NO_PLAYER' || err.code === 'VIDEO_MISMATCH';
        if (!retryable || attempt >= maxAttempts) throw e;
        await sleep(500);
        if (gen !== this.generation) throw { code: 'UNKNOWN', message: 'cancelled' };
      }
    }
  }

  private async loadSelectedTrack(gen: number, attempt = 1): Promise<void> {
    const videoId = this.videoId;
    const track = this.tracks[this.selectedTrackIndex];
    if (!videoId || !track) return;
    this.status = 'loading';
    this.error = null;
    this.fetchMethod = null;
    this.fetchNote = null;
    this.setSegments([], null);
    try {
      // Trong lúc quảng cáo, player thường chưa nạp module phụ đề -> chờ quảng cáo kết thúc (tối đa 2 phút).
      if (isAdShowing()) {
        this.note('đang quảng cáo, chờ kết thúc rồi mới lấy phụ đề');
        for (let i = 0; i < 240 && isAdShowing(); i++) {
          await sleep(500);
          if (gen !== this.generation) return;
        }
      }
      const res = await bridgeCall<FetchTrackResult>({
        type: 'FETCH_TRACK',
        videoId,
        track: { baseUrl: track.baseUrl, languageCode: track.languageCode, kind: track.kind },
      }, 15000); // dài hơn mặc định vì có thể phải tự bật CC và chờ player
      if (gen !== this.generation) return; // video/track đã đổi trong lúc chờ -> bỏ kết quả cũ
      const parsed = parseJson3(res.body, track.languageCode, {
        clipOverlaps: track.kind === 'asr',
      });
      // Gộp các mảnh phụ đề bị cắt giữa câu thành câu hoàn chỉnh trước khi dịch/đọc.
      const merged = mergeIntoSentences(parsed.segments, track.languageCode);
      const segments = merged.segments;
      const stats: TranscriptStats = { ...parsed.stats, count: segments.length, sourceCount: merged.sourceCount };
      if (segments.length === 0) {
        throw {
          code: 'EMPTY_TRANSCRIPT',
          message: 'Tải được phụ đề nhưng không có đoạn nào có nội dung.',
        } satisfies VyronError;
      }
      this.fetchMethod = res.method;
      this.fetchNote = res.firstAttemptFailure;
      this.setSegments(segments, stats);
      this.status = 'ready';
      this.startTranslation(gen, track.languageCode);
      this.note(
        `đã nạp ${segments.length} câu từ ${merged.sourceCount} mảnh phụ đề (gộp ${merged.mergedGroups} câu, ${track.languageCode}/${track.kind}, qua ${res.method})`,
      );
      if (res.firstAttemptFailure) this.note(`dùng cách dự phòng vì: ${res.firstAttemptFailure}`);
      if (this.playback) this.onTick(this.playback);
    } catch (e) {
      const err = toVyronError(e);
      const retryable =
        err.code === 'EMPTY_RESPONSE' || err.code === 'FETCH_FAILED' || err.code === 'BRIDGE_TIMEOUT';
      if (retryable && attempt < 3 && gen === this.generation) {
        this.note(`lấy phụ đề lần ${attempt} thất bại (${err.code}), thử lại sau 2 giây`);
        await sleep(2000);
        if (gen !== this.generation) return;
        return this.loadSelectedTrack(gen, attempt + 1);
      }
      this.fail(gen, e);
    }
  }

  // ---------- Dịch ----------
  private startTranslation(gen: number, languageCode: string): void {
    const source = toLangCode(languageCode);
    const target = this.settings.targetLang;
    const engine: TranslationEngine = new TranslationEngine({
      backend: translationBackend,
      cache: extensionCache,
      segments: this.segments,
      sourceLanguage: source,
      targetLanguage: target,
      modelId: TRANSLATION_MODEL_ID,
      lookahead: LOOKAHEAD_SEGMENTS,
      batchSize: BATCH_SIZE,
      onChange: () => {
        if (gen !== this.generation || this.engine !== engine) return;
        this.translationVersion++;
        this.driver.onTranslationsChanged();
        this.renderPill();
      },
    });
    this.engine = engine;
    this.lastAnchor = this.playback && !this.playback.adShowing ? findAnchorIndex(this.segments, this.playback.currentTime) : 0;
    engine.setPlayhead(this.lastAnchor);
    this.note(`bộ dịch ${source}→${target}: kiểm tra Translator API`);
    void engine.init().then(() => {
      if (this.engine === engine) this.note(`bộ dịch: ${engine.snapshot().phase}`);
    });
  }

  private translationSnapshot(): TranslationSnapshot {
    return (
      this.engine?.snapshot() ?? {
        phase: 'idle',
        progress: 0,
        error: null,
        total: this.segments.length,
        translatedCount: 0,
        failedCount: 0,
        backendCalls: 0,
        sourceLanguage: '',
        targetLanguage: this.settings.targetLang,
      }
    );
  }

  private fail(gen: number, e: unknown): void {
    if (gen !== this.generation) return;
    const err = toVyronError(e);
    this.status = 'error';
    this.error = err;
    this.note(`LỖI ${err.code}: ${err.message}`);
  }

  // ---------- Thông điệp từ popup ----------
  private handlePopupMessage(msg: PopupRequest): unknown {
    switch (msg.type) {
      case 'GET_STATE':
        return this.snapshot();
      case 'RETRY_TRANSLATION':
        void this.engine?.retry();
        return { ok: true };
      case 'RELOAD':
        this.reload();
        return { ok: true };
    }
  }

  private snapshot(): StateSnapshot {
    return {
      status: this.status,
      videoId: this.videoId,
      error: this.error,
      tracks: this.tracks.map(({ baseUrl: _omit, ...info }) => info),
      selectedTrackIndex: this.selectedTrackIndex,
      fetchMethod: this.fetchMethod,
      fetchNote: this.fetchNote,
      segmentsVersion: this.segmentsVersion,
      stats: this.stats,
      playback: this.playback,
      currentSegmentIndex: this.currentSegmentIndex,
      translation: this.translationSnapshot(),
      translationVersion: this.translationVersion,
      speech: { ...this.speech.snapshot(), sync: this.driver.snapshot() },
      current: this.currentSegment(),
      log: this.log.slice(-20),
    };
  }

  private currentSegment(): StateSnapshot['current'] {
    const i = this.currentSegmentIndex;
    const seg = this.segments[i];
    return seg ? { original: seg.originalText, translation: this.engine?.getTranslation(i) ?? null } : null;
  }

  // ---------- Nhật ký và nhãn trên player ----------
  private note(msg: string): void {
    const t = new Date().toLocaleTimeString('vi-VN', { hour12: false });
    this.log.push(`${t} ${msg}`);
    if (this.log.length > 60) this.log.splice(0, this.log.length - 60);
  }

  /** Nhãn nhỏ trên khung video: chỉ nói điều người dùng cần biết. */
  private renderPill(): void {
    if (this.orphaned) return;
    const tr = this.translationSnapshot();
    const sp = this.speech.snapshot();
    if (!this.videoId) return this.pill.clear();
    if (this.status === 'error') {
      const msg = this.error?.code === 'NO_CAPTION_TRACKS' ? 'Video này không có phụ đề' : 'Không lấy được phụ đề';
      return this.pill.show({ tone: 'error', text: msg, meta: 'Mở VYRON để thử lại' });
    }
    if (this.status === 'loading') return this.pill.show({ tone: 'busy', text: 'Đang lấy phụ đề…' });
    if (this.status !== 'ready') return this.pill.clear();

    const target = langName(tr.targetLanguage);
    const meta = `${titleCase(langName(tr.sourceLanguage || this.settings.sourceLang))} → ${target}`;
    switch (tr.phase) {
      case 'needs-download':
        return this.pill.show({
          tone: 'warn',
          text: 'Cần tải gói ngôn ngữ (một lần)',
          meta,
          sticky: true,
          action: { label: 'Tải về', onClick: () => void this.engine?.requestDownload() },
        });
      case 'downloading':
        return this.pill.show({ tone: 'busy', text: `Đang tải gói ngôn ngữ ${(tr.progress * 100).toFixed(0)}%`, meta, progress: tr.progress, sticky: true });
      case 'checking':
      case 'preparing':
        return this.pill.show({ tone: 'busy', text: 'Đang chuẩn bị bộ dịch…', meta });
      case 'unsupported':
      case 'error':
        return this.pill.show({ tone: 'error', text: tr.phase === 'error' ? 'Dịch bị lỗi' : 'Không dịch được', meta: `${meta}. Xem trong popup` });
      case 'not-needed':
        return this.pill.show({ tone: 'info', text: `Phụ đề đã là ${target}`, meta: 'Không cần dịch' });
      default:
        break;
    }
    if (!this.settings.speechEnabled) return this.pill.clear();
    if (sp.status === 'no-voice') return this.pill.show({ tone: 'warn', text: `Máy chưa có giọng ${target}`, meta });
    if (sp.status === 'only-network-voice') return this.pill.show({ tone: 'warn', text: 'Chỉ có giọng qua mạng', meta: 'Cho phép trong popup' });
    if (sp.needsActivation) return this.pill.show({ tone: 'warn', text: 'Bấm vào video để bật giọng đọc', meta });
    if (sp.status !== 'ok') return this.pill.clear();
    const sync = this.driver.snapshot();
    const rate = `${sync.rate.toFixed(2).replace(/0$/, '')}x`;
    this.pill.show(
      sync.mode === 'catchup'
        ? { tone: 'busy', text: 'Đang bắt kịp video', meta: `${meta}, ${rate}` }
        : { tone: 'live', text: 'Đang đọc bản dịch', meta: `${meta}, ${rate}` },
    );
  }
}

new VyronController().start();
