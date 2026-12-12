import { RATE_HARD, SHORT_WORDS_MAX, MAX_RATE_MIN, DEFAULT_SETTINGS, loadSettings, saveSettings } from '../shared.ts';
import type { StateSnapshot, PopupRequest, UserSettings } from '../shared.ts';
import { AUTO, langName, languageOptions } from '../languages.ts';
import { renderDiagnostics } from './diagnostics.ts';
import { pickVoice } from '../speech/engine.ts';
import { MAX_RULES, MAX_FROM, MAX_TO, newRuleId, sanitizeReadRules, exportRulesJson, parseRulesJson, mergeRules } from '../speech/rules.ts';
import type { ReadRule } from '../speech/rules.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const spEnabled = $<HTMLInputElement>('spEnabled');
const statusEl = $('status');
const statusTitle = $('statusTitle');
const statusSub = $('statusSub');
const retryBtn = $<HTMLButtonElement>('retry');
const chipText = $('chipText');
const eqEl = $('eq');
const spDuck = $<HTMLInputElement>('spDuck');
const spDuckVal = $('spDuckVal');
const spShort = $<HTMLInputElement>('spShort');
const spShortVal = $('spShortVal');
const spVoice = $<HTMLSelectElement>('spVoice');
const spNetwork = $<HTMLInputElement>('spNetwork');
const srcLang = $<HTMLSelectElement>('srcLang');
const tgtLang = $<HTMLSelectElement>('tgtLang');
const languages = languageOptions();
srcLang.append(new Option('Tự động', AUTO), ...languages.map((l) => new Option(l.name, l.code)));
tgtLang.append(...languages.map((l) => new Option(l.name, l.code)));
const spRate = $<HTMLInputElement>('spRate');
const spRateVal = $('spRateVal');
spRate.min = String(MAX_RATE_MIN * 10);
spRate.max = String(RATE_HARD * 10);
const clearCacheBtn = $<HTMLButtonElement>('clearCache');
const cacheInfo = $('cacheInfo');

// ---------- Thanh âm thanh nhấp nhô ----------
// Web Speech API không cho lấy tín hiệu âm thanh đang phát, nên đây là hiệu ứng MÔ PHỎNG: các thanh chuyển động
// khi giọng đang đọc (theo trạng thái thật của engine) và lặng xuống khi dừng. Chúng không phản ánh sóng âm thật.
class Equalizer {
  private bars: HTMLElement[] = [];
  private amp = 0.06;
  private speed = 1;
  private target = 0.06;
  private lastSpeakAt = 0;
  private raf = 0;
  private readonly still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  private readonly phase: number[];
  private readonly freq: number[];

  constructor(private host: HTMLElement, count = 32) {
    this.phase = Array.from({ length: count }, (_, i) => ((i * 2654435761) % 1000) / 159);
    this.freq = Array.from({ length: count }, (_, i) => 2.2 + (((i * 40503) % 97) / 97) * 3.4);
    for (let i = 0; i < count; i++) this.bars.push(this.host.appendChild(document.createElement('i')));
    this.paint(performance.now());
    if (!this.still) this.raf = requestAnimationFrame((t) => this.frame(t));
  }

  set(v: View): void {
    const now = performance.now();
    if (v.eq) this.lastSpeakAt = now;
    const speaking = now - this.lastSpeakAt < 900; // giữ thêm chút để khỏi giật giữa hai câu
    this.speed = v.eq === 'fast' ? 1.6 : 1;
    this.target = speaking ? 1 : v.tone === 'busy' ? 0.28 : v.tone === 'ok' ? 0.1 : 0.05;
    if (this.still) {
      this.amp = speaking ? 0.5 : 0.08;
      this.paint(now);
    }
  }

  private frame(t: number): void {
    this.amp += (this.target - this.amp) * (this.target > this.amp ? 0.22 : 0.08);
    this.paint(t);
    this.raf = requestAnimationFrame((x) => this.frame(x));
  }

  private paint(t: number): void {
    const n = this.bars.length;
    const sec = (t / 1000) * this.speed;
    for (let i = 0; i < n; i++) {
      const env = Math.pow(Math.sin((Math.PI * (i + 0.5)) / n), 0.8); // cao ở giữa, thấp ở hai mép
      const wave = 0.55 + 0.45 * Math.sin(sec * this.freq[i]! + this.phase[i]!) * Math.sin(sec * 0.9 + i * 0.35 + 1.3);
      const h = 0.06 + this.amp * env * Math.max(0, wave) * 0.94;
      this.bars[i]!.style.transform = `scaleY(${h.toFixed(3)})`;
    }
  }
}
const eq = new Equalizer(eqEl);

type Tone = 'idle' | 'ok' | 'live' | 'busy' | 'warn' | 'error';
interface View {
  tone: Tone;
  title: string;
  sub?: string;
  retry?: PopupRequest['type'];
  /** Trạng thái giọng cho thanh âm thanh: speak = đang đọc, fast = đang tăng tốc bắt kịp. */
  eq?: 'speak' | 'fast';
}

let tabId: number | null = null;
let settings: UserSettings = DEFAULT_SETTINGS;
let voiceSignature = '';
let retryType: PopupRequest['type'] | null = null;

async function send<T>(msg: PopupRequest): Promise<T | null> {
  if (tabId === null) return null;
  try {
    return (await chrome.tabs.sendMessage(tabId, msg)) as T;
  } catch {
    return null; // tab không có content script (không phải YouTube, hoặc chưa tải lại sau khi nạp extension)
  }
}

/** Gom mọi tình huống thành MỘT dòng trạng thái dễ hiểu cho người dùng. */
function describe(s: StateSnapshot | null, st: UserSettings): View {
  if (!s) {
    return {
      tone: 'warn',
      title: 'Chưa kết nối với trang',
      sub: 'Mở một video trên youtube.com, rồi tải lại trang (F5) nếu vừa cập nhật extension.',
    };
  }
  switch (s.status) {
    case 'not-video-page':
      return { tone: 'idle', title: 'Chưa ở trang video', sub: 'Mở một video YouTube để bắt đầu.' };
    case 'loading':
      return { tone: 'busy', title: 'Đang lấy phụ đề…' };
    case 'error':
      return {
        tone: 'error',
        title: s.error?.code === 'NO_CAPTION_TRACKS' ? 'Video này không có phụ đề' : 'Không lấy được phụ đề',
        sub: s.error?.hint ?? s.error?.message,
        retry: 'RELOAD',
      };
    case 'ready':
      break;
  }

  const t = s.translation;
  const target = langName(st.targetLang);
  switch (t.phase) {
    case 'needs-download':
      return {
        tone: 'warn',
        title: 'Cần tải gói ngôn ngữ',
        sub: 'Bấm nút "Tải về" trên khung video (chỉ một lần). Chrome chỉ cho tải khi bạn bấm trực tiếp trên trang.',
      };
    case 'downloading':
      return { tone: 'busy', title: `Đang tải gói ngôn ngữ… ${(t.progress * 100).toFixed(0)}%` };
    case 'idle':
    case 'checking':
    case 'preparing':
      return { tone: 'busy', title: 'Đang chuẩn bị bộ dịch…' };
    case 'unsupported':
      return { tone: 'error', title: 'Không dịch được', sub: `${t.error?.message ?? ''} ${t.error?.hint ?? ''}` };
    case 'error':
      return { tone: 'error', title: 'Dịch bị lỗi', sub: t.error?.message, retry: 'RETRY_TRANSLATION' };
    case 'not-needed':
      return { tone: 'idle', title: `Phụ đề đã là ${target}`, sub: 'Không cần dịch. Chọn ngôn ngữ đích khác nếu muốn.' };
    case 'ready':
      break;
  }

  if (!st.speechEnabled) return { tone: 'idle', title: 'Giọng đọc đang tắt', sub: 'Bật công tắc phía trên để nghe bản dịch.' };

  const sp = s.speech;
  switch (sp.status) {
    case 'unsupported':
      return { tone: 'error', title: 'Trình duyệt không có giọng đọc' };
    case 'loading':
      return { tone: 'busy', title: 'Đang tải giọng đọc…' };
    case 'no-voice':
      return {
        tone: 'warn',
        title: `Máy chưa có giọng ${target}`,
        sub: `Thêm ${target} kèm giọng đọc trong cài đặt hệ điều hành rồi khởi động lại trình duyệt.`,
      };
    case 'only-network-voice':
      return {
        tone: 'warn',
        title: 'Chỉ có giọng qua mạng',
        sub: 'Mở tab "Nâng cao" và tick "Cho phép giọng qua mạng" nếu bạn đồng ý gửi văn bản dịch tới dịch vụ giọng nói của trình duyệt.',
      };
    case 'ok':
      break;
  }
  if (sp.needsActivation) return { tone: 'warn', title: 'Bấm vào video một lần', sub: 'Chrome chặn đọc cho tới khi bạn có thao tác trên trang.' };
  const voice = sp.selectedVoice?.name ?? '';
  const rate = `${sp.sync.rate.toFixed(2).replace(/0$/, '')}x`;
  if (sp.sync.mode === 'catchup') return { tone: 'busy', title: 'Đang tăng tốc để bắt kịp video', sub: `${voice} · ${rate}`, eq: sp.speaking ? 'fast' : undefined };
  if (sp.speaking) return { tone: 'live', title: 'Đang đọc bản dịch', sub: `${voice} · ${rate}`, eq: 'speak' };
  return { tone: 'ok', title: 'Sẵn sàng', sub: `${voice} · tự điều chỉnh tốc độ theo video` };
}

const CHIP: Record<Tone, string> = { idle: 'Nghỉ', ok: 'Sẵn sàng', live: 'Đang đọc', busy: 'Đang xử lý', warn: 'Cần chú ý', error: 'Lỗi' };

function renderStatus(v: View): void {
  eq.set(v);
  chipText.textContent = CHIP[v.tone];
  statusEl.dataset.tone = v.tone;
  statusTitle.textContent = v.title;
  statusSub.textContent = v.sub ?? '';
  retryType = v.retry ?? null;
  retryBtn.hidden = !retryType;
}

function renderVoices(s: StateSnapshot | null): void {
  const voices = s?.speech.voices ?? [];
  const sig = settings.targetLang + voices.map((v) => `${v.name}|${v.localService}`).join(',');
  if (sig !== voiceSignature) {
    voiceSignature = sig;
    const auto = document.createElement('option');
    auto.value = '';
    auto.textContent = settings.targetLang === 'vi' ? 'Tự chọn (ưu tiên Hoài My, Nam Minh)' : 'Tự chọn';
    spVoice.replaceChildren(
      auto,
      ...voices.map((v) => {
        const o = document.createElement('option');
        o.value = v.name;
        o.textContent = `${v.name} · ${v.localService ? 'trên máy' : 'qua mạng'}`;
        return o;
      }),
    );
  }
  spVoice.disabled = voices.length === 0;
  if (document.activeElement !== spVoice) {
    spVoice.value = voices.some((v) => v.name === settings.voiceName) ? (settings.voiceName ?? '') : '';
  }
}

function renderSettingsControls(): void {
  spEnabled.checked = settings.speechEnabled;
  spNetwork.checked = settings.allowNetworkVoice;
  srcLang.value = settings.sourceLang;
  tgtLang.value = settings.targetLang;
  $('powerSub').textContent = `Giọng ${langName(settings.targetLang)}, tự khớp tốc độ video`;
  if (document.activeElement !== spRate) spRate.value = String(Math.round(settings.maxRate * 10));
  paintRate(Math.round(settings.maxRate * 10));
  const pct = Math.round(settings.duckLevel * 100);
  if (document.activeElement !== spDuck) spDuck.value = String(pct);
  paintSlider(pct);
  if (document.activeElement !== spShort) spShort.value = String(settings.shortSentenceWords);
  paintShort(settings.shortSentenceWords);
}

function paintRate(tenths: number): void {
  spRateVal.textContent = `${(tenths / 10).toFixed(1)}x`;
  spRate.style.setProperty('--fill', `${((tenths / 10 - MAX_RATE_MIN) / (RATE_HARD - MAX_RATE_MIN)) * 100}%`);
}

function paintShort(words: number): void {
  spShortVal.textContent = words === 0 ? 'Luôn giữ dấu' : `≤ ${words} từ`;
  spShort.style.setProperty('--fill', `${(words / SHORT_WORDS_MAX) * 100}%`);
}

function paintSlider(pct: number): void {
  spDuckVal.textContent = `${pct}%`;
  spDuck.style.setProperty('--fill', `${pct}%`);
}

async function refreshCacheInfo(): Promise<void> {
  try {
    const res = (await chrome.runtime.sendMessage({ type: 'CACHE_STATS' })) as
      | { ok: boolean; data?: { entries: number } }
      | undefined;
    cacheInfo.textContent = res?.ok && res.data ? `${res.data.entries} mục` : '';
  } catch {
    cacheInfo.textContent = '';
  }
}

async function refresh(): Promise<void> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tab?.id ?? null;
  const state = await send<StateSnapshot>({ type: 'GET_STATE' });
  renderStatus(describe(state, settings));
  renderVoices(state);
  renderDiagnostics(state);
}

// ---------- Tab ----------
const tabs = [...document.querySelectorAll<HTMLButtonElement>('.tab')];
function selectTab(tab: HTMLButtonElement, focus = false): void {
  for (const t of tabs) {
    const on = t === tab;
    t.setAttribute('aria-selected', String(on));
    t.tabIndex = on ? 0 : -1;
    $(t.getAttribute('aria-controls')!).hidden = !on;
  }
  if (focus) tab.focus();
}
for (const t of tabs) t.addEventListener('click', () => selectTab(t));
$('panel-main').parentElement?.querySelector('.tabs')?.addEventListener('keydown', (e) => {
  const ev = e as KeyboardEvent;
  const cur = tabs.findIndex((t) => t.getAttribute('aria-selected') === 'true');
  if (ev.key === 'ArrowRight') selectTab(tabs[(cur + 1) % tabs.length]!, true);
  else if (ev.key === 'ArrowLeft') selectTab(tabs[(cur - 1 + tabs.length) % tabs.length]!, true);
});

// ---------- Từ điển cách đọc ----------
const ruleFrom = $<HTMLInputElement>('ruleFrom');
const ruleTo = $<HTMLInputElement>('ruleTo');
const ruleList = $('ruleList');
const ruleMsg = $('ruleMsg');
const ruleCount = $('ruleCount');
const dictBadge = $('dictBadge');
const ruleFile = $<HTMLInputElement>('ruleFile');
let rules: ReadRule[] = [];
const isMine = (r: ReadRule) => r.lang.toLowerCase() === settings.targetLang.toLowerCase();
const keyOf = (from: string) => from.replace(/\s+/g, ' ').trim().toLowerCase();

function say(text: string, error = false): void {
  ruleMsg.textContent = text;
  ruleMsg.classList.toggle('err', error);
}

function persistRules(save = true): void {
  settings = { ...settings, readRules: rules };
  if (save) void saveSettings({ readRules: rules });
  const mine = rules.filter(isMine);
  const active = mine.filter((r) => r.enabled).length;
  ruleCount.textContent = mine.length ? `${active}/${mine.length} đang bật cho ${langName(settings.targetLang)}` : '';
  dictBadge.hidden = active === 0;
  dictBadge.textContent = String(active);
}

function previewSpeech(text: string): void {
  const synth = window.speechSynthesis;
  if (!synth) return;
  // cancel() dừng giọng của CẢ trình duyệt, kể cả giọng đang đọc trên video: chỉ gọi khi chính popup đang nghe thử.
  if (synth.speaking) synth.cancel();
  const { voice } = pickVoice(synth.getVoices(), { preferredName: settings.voiceName, allowNetwork: settings.allowNetworkVoice, lang: settings.targetLang });
  const u = new SpeechSynthesisUtterance(text);
  u.lang = voice?.lang ?? settings.targetLang;
  if (voice) u.voice = voice;
  synth.speak(u);
}

function ruleRow(rule: ReadRule): HTMLLIElement {
  const li = document.createElement('li');
  li.className = 'rule' + (rule.enabled ? '' : ' off');
  li.dataset.id = rule.id;

  const sw = document.createElement('label');
  sw.className = 'mini';
  sw.title = 'Bật / tắt dòng này';
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.checked = rule.enabled;
  cb.setAttribute('aria-label', `Bật quy tắc ${rule.from}`);
  sw.append(cb, document.createElement('span'));

  const from = document.createElement('input');
  from.type = 'text';
  from.value = rule.from;
  from.maxLength = MAX_FROM;
  from.spellcheck = false;
  from.title = rule.from;
  from.setAttribute('aria-label', 'Từ gốc');
  const arrow = document.createElement('span');
  arrow.className = 'arrow';
  arrow.textContent = '→';
  const to = document.createElement('input');
  to.type = 'text';
  to.value = rule.to;
  to.maxLength = MAX_TO;
  to.spellcheck = false;
  to.title = rule.to;
  to.setAttribute('aria-label', 'Cách đọc');

  const play = document.createElement('button');
  play.type = 'button';
  play.className = 'icon';
  play.title = 'Nghe thử';
  play.textContent = '▶';
  play.setAttribute('aria-label', `Nghe thử ${rule.to}`);
  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'icon del';
  del.title = 'Xóa';
  del.textContent = '✕';
  del.setAttribute('aria-label', `Xóa quy tắc ${rule.from}`);

  cb.addEventListener('change', () => {
    rule.enabled = cb.checked;
    li.classList.toggle('off', !rule.enabled);
    persistRules();
  });
  const commit = (input: HTMLInputElement, field: 'from' | 'to') => () => {
    const v = input.value.replace(/\s+/g, ' ').trim();
    const clash = field === 'from' && rules.some((r) => r !== rule && r.lang === rule.lang && keyOf(r.from) === keyOf(v));
    if (!v || clash) {
      input.value = rule[field]; // trả về giá trị cũ
      say(clash ? 'Từ gốc này đã có ở dòng khác.' : 'Không được để trống.', true);
      return;
    }
    if (v !== rule[field]) {
      rule[field] = v;
      input.title = v;
      say('');
      persistRules();
    }
  };
  from.addEventListener('change', commit(from, 'from'));
  to.addEventListener('change', commit(to, 'to'));
  play.addEventListener('click', () => previewSpeech(to.value));
  del.addEventListener('click', () => {
    rules = rules.filter((r) => r !== rule);
    li.remove();
    say('');
    persistRules();
  });

  li.append(sw, from, arrow, to, play, del);
  return li;
}

function renderRules(): void {
  ruleList.replaceChildren(...rules.filter(isMine).map(ruleRow));
}

function addRule(): void {
  const from = ruleFrom.value.replace(/\s+/g, ' ').trim();
  const to = ruleTo.value.replace(/\s+/g, ' ').trim();
  if (!from || !to) return say('Nhập cả từ gốc và cách đọc.', true);
  const existing = rules.find((r) => isMine(r) && keyOf(r.from) === keyOf(from));
  if (existing) {
    existing.to = to;
    existing.enabled = true;
    say(`Đã cập nhật "${existing.from}".`);
  } else {
    if (rules.length >= MAX_RULES) return say(`Tối đa ${MAX_RULES} quy tắc.`, true);
    rules.unshift({ id: newRuleId(), lang: settings.targetLang.toLowerCase(), from, to, enabled: true });
    say(`Đã thêm "${from}" → "${to}".`);
  }
  ruleFrom.value = '';
  ruleTo.value = '';
  renderRules();
  persistRules();
  ruleFrom.focus();
}

$('ruleAdd').addEventListener('click', addRule);
for (const el of [ruleFrom, ruleTo]) el.addEventListener('keydown', (e) => { if (e.key === 'Enter') addRule(); });

$('ruleExport').addEventListener('click', () => {
  if (rules.length === 0) return say('Chưa có quy tắc để xuất.', true);
  const url = URL.createObjectURL(new Blob([exportRulesJson(rules)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'vyron-tu-dien-cach-doc.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  say(`Đã xuất ${rules.length} quy tắc.`);
});
$('ruleImport').addEventListener('click', () => ruleFile.click());
ruleFile.addEventListener('change', async () => {
  const file = ruleFile.files?.[0];
  ruleFile.value = '';
  if (!file) return;
  try {
    const res = mergeRules(rules, parseRulesJson(await file.text()));
    rules = res.rules;
    renderRules();
    persistRules();
    say(`Đã nhập: thêm ${res.added}, cập nhật ${res.updated}.`);
  } catch (e) {
    say(e instanceof Error ? e.message : 'Không nhập được file.', true);
  }
});

// ---------- Cài đặt (lưu ở chrome.storage.local; content script tự nhận thay đổi) ----------
const save = (patch: Partial<UserSettings>) => {
  settings = { ...settings, ...patch };
  void saveSettings(patch);
  void refresh();
};
srcLang.addEventListener('change', () => save({ sourceLang: srcLang.value }));
tgtLang.addEventListener('change', () => {
  save({ targetLang: tgtLang.value, voiceName: null });
  renderSettingsControls();
  renderRules();
  persistRules(false);
});
spEnabled.addEventListener('change', () => save({ speechEnabled: spEnabled.checked }));
spNetwork.addEventListener('change', () => save({ allowNetworkVoice: spNetwork.checked }));
spRate.addEventListener('input', () => paintRate(Number(spRate.value)));
spRate.addEventListener('change', () => save({ maxRate: Number(spRate.value) / 10 }));
spVoice.addEventListener('change', () => save({ voiceName: spVoice.value || null }));
spShort.addEventListener('input', () => paintShort(Number(spShort.value)));
spShort.addEventListener('change', () => save({ shortSentenceWords: Number(spShort.value) }));
spDuck.addEventListener('input', () => paintSlider(Number(spDuck.value)));
spDuck.addEventListener('change', () => save({ duckLevel: Number(spDuck.value) / 100 }));
retryBtn.addEventListener('click', () => {
  if (retryType) void send({ type: retryType });
});
clearCacheBtn.addEventListener('click', async () => {
  if (!confirm('Xóa toàn bộ bản dịch đã lưu? Các đoạn sẽ được dịch lại khi cần.')) return;
  try {
    await chrome.runtime.sendMessage({ type: 'CACHE_CLEAR' });
  } catch {
    /* số mục hiển thị bên cạnh sẽ cho thấy kết quả thật */
  }
  await refreshCacheInfo();
});

void loadSettings().then((s) => {
  settings = s;
  rules = sanitizeReadRules(s.readRules);
  renderRules();
  persistRules(false);
  renderSettingsControls();
  void refresh();
});
void refreshCacheInfo();
window.setInterval(() => void refresh(), 400);