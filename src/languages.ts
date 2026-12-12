/** Ngôn ngữ: mặc định, chuẩn hóa mã, tên hiển thị, khớp giọng đọc. */
export const AUTO = 'auto';
export const DEFAULT_SOURCE = 'en';
export const DEFAULT_TARGET = 'vi';

// Danh sách để chọn. Cặp nào trình duyệt không dịch được sẽ được báo khi kiểm tra availability().
const CODES = (
  'af am ar az be bg bn bs ca cs cy da de el en es et eu fa fi fr ga gl gu ha he hi hr hu hy id ig is it ja jv ka kk km kn ko ' +
  'ku ky la lo lt lv mg mk ml mn mr ms mt my ne nl no or pa pl ps pt ro ru rw sd si sk sl so sq sr su sv sw ta te tg th tk tl ' +
  'tr tt ug uk ur uz vi xh yi yo zh zh-Hant zu'
).split(' ');
const ALIASES: Record<string, string> = { iw: 'he', in: 'id', nb: 'no', nn: 'no', fil: 'tl', jw: 'jv', cmn: 'zh', yue: 'zh-Hant' };

/** Mã phụ đề/giọng (en-US, zh-TW, iw...) -> mã dùng cho bộ dịch. */
export function toLangCode(code: string): string {
  const [base = '', ...rest] = code.toLowerCase().replace(/_/g, '-').split('-');
  if (base === 'zh') return rest.some((p) => p === 'hant' || p === 'tw' || p === 'hk' || p === 'mo') ? 'zh-Hant' : 'zh';
  return ALIASES[base] ?? base;
}

let names: Intl.DisplayNames | null = null;
/** Tên tiếng Việt của ngôn ngữ, ví dụ "tiếng Anh". */
export function langName(code: string): string {
  if (code === AUTO) return 'tự động theo phụ đề';
  if (code === 'zh') return 'tiếng Trung (giản thể)';
  if (code === 'zh-Hant') return 'tiếng Trung (phồn thể)';
  names ??= new Intl.DisplayNames(['vi'], { type: 'language' });
  const n = names.of(code) ?? code;
  return n.charAt(0).toLocaleLowerCase('vi') + n.slice(1);
}
export const titleCase = (s: string) => s.charAt(0).toLocaleUpperCase('vi') + s.slice(1);

export function languageOptions(): Array<{ code: string; name: string }> {
  return CODES.map((code) => ({ code, name: titleCase(langName(code)) })).sort((a, b) => a.name.localeCompare(b.name, 'vi'));
}

export function voiceMatches(voiceLang: string, target: string): boolean {
  return toLangCode(voiceLang) === toLangCode(target);
}
