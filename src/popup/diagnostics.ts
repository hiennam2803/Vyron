import { langName, titleCase } from '../languages.ts';
import type { StateSnapshot, TranslationPhase } from '../shared.ts';

const $ = (id: string) => document.getElementById(id)!;
type Tone = 'ok' | 'busy' | 'warn' | 'error' | 'idle';

function el(tag: string, text = '', cls = ''): HTMLElement {
  const n = document.createElement(tag);
  n.textContent = text;
  n.className = cls;
  return n;
}
const pairs = (rows: Array<[string, string]>, wrap = true) =>
  rows.flatMap(([k, v]) => {
    const nodes = [el('dt', k), el('dd', v)];
    if (!wrap) return nodes;
    const box = el('div');
    box.append(...nodes);
    return [box];
  });

const PHASE: Record<TranslationPhase, [string, Tone]> = {
  idle: ['Chờ', 'idle'], checking: ['Đang kiểm tra', 'busy'], unsupported: ['Không hỗ trợ', 'error'],
  'needs-download': ['Cần tải gói', 'warn'], downloading: ['Đang tải gói', 'busy'], preparing: ['Đang chuẩn bị', 'busy'],
  ready: ['Sẵn sàng', 'ok'], error: ['Lỗi', 'error'], 'not-needed': ['Không cần', 'ok'],
};

let report = '';

export function renderDiagnostics(s: StateSnapshot | null): void {
  $('diagEmpty').hidden = !!s;
  $('diag').hidden = !s;
  if (!s) return;
  const t = s.translation;
  const sp = s.speech;
  const sync = sp.sync;
  const track = s.tracks[s.selectedTrackIndex];
  const [phase, phaseTone] = PHASE[t.phase];
  const captions: [string, Tone] =
    s.status === 'ready' ? [`${s.stats?.count ?? 0} câu`, 'ok'] : s.status === 'loading' ? ['Đang lấy', 'busy'] : s.status === 'error' ? ['Lỗi', 'error'] : ['Chờ', 'idle'];
  const voice: [string, Tone] =
    sp.status === 'ok' ? (sp.speaking ? ['Đang đọc', 'ok'] : ['Sẵn sàng', 'ok']) : sp.status === 'loading' ? ['Đang tải', 'busy'] : ['Chưa dùng được', 'warn'];

  $('dFlow').replaceChildren(
    ...([['Phụ đề', ...captions], ['Dịch', phase, phaseTone], ['Giọng đọc', ...voice]] as const).map(([name, value, tone]) => {
      const li = el('li');
      li.dataset.tone = tone;
      li.append(el('span', name), el('strong', value));
      return li;
    }),
  );

  const stats: Array<[string, string]> = [
    ['Tốc độ', `${sync.rate}x`],
    ['Độ trễ', `${sync.lagSeconds}s`],
    ['Đã bỏ', String(sync.skipped)],
    ['Gọi bộ dịch', String(t.backendCalls)],
  ];
  const facts: Array<[string, string]> = [
    ['Giọng', sp.selectedVoice?.name ?? 'Chưa có'],
    ['Đồng bộ', sync.mode === 'catchup' ? 'Bắt kịp video' : 'Tự nhiên'],
    ['Nhịp giọng', `${sync.unitsPerSecond} âm tiết/giây`],
    ['Đã dịch', `${t.translatedCount}/${t.total}${t.failedCount ? `, lỗi ${t.failedCount}` : ''}`],
    ['Phụ đề', track ? `${titleCase(langName(track.languageCode.split('-')[0]!))}, ${track.kind === 'asr' ? 'tự động' : 'thủ công'}, ${s.fetchMethod ?? 'chưa tải'}` : 'Chưa có'],
  ];
  $('dStats').replaceChildren(...pairs(stats));
  $('dFacts').replaceChildren(...pairs(facts, false));

  const err = s.error ?? (t.phase === 'ready' ? null : t.error);
  const errText = err ? `${err.message}${err.hint ? ` ${err.hint}` : ''} (${err.code})` : sp.lastError ? `Giọng đọc: ${sp.lastError}` : '';
  $('dError').textContent = errText;
  $('dError').hidden = !errText;

  $('dNow').hidden = !s.current;
  $('dOrig').textContent = s.current?.original ?? '';
  $('dTrans').textContent = s.current ? (s.current.translation ?? 'Chưa dịch') : '';
  $('dLog').replaceChildren(...s.log.slice().reverse().map((line) => el('li', line)));

  report = [
    `VYRON ${chrome.runtime.getManifest().version} | ${navigator.userAgent}`,
    `video: ${s.videoId ?? '-'} | trạng thái: ${s.status} | dịch: ${t.sourceLanguage}>${t.targetLanguage} ${t.phase}`,
    ...[...stats, ...facts].map(([k, v]) => `${k}: ${v}`),
    `lỗi gần nhất: ${errText || 'không'}`,
    s.fetchNote ? `ghi chú lấy phụ đề: ${s.fetchNote}` : '',
    ...s.log,
  ].filter(Boolean).join('\n');
}

$('dCopy').addEventListener('click', async () => {
  const button = $('dCopy');
  try {
    await navigator.clipboard.writeText(report);
    button.textContent = 'Đã sao chép';
  } catch {
    button.textContent = 'Không sao chép được';
  }
  setTimeout(() => (button.textContent = 'Sao chép báo cáo'), 1500);
});
