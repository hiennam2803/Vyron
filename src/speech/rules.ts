import { processorFor } from './processors.ts';

/**
 * Từ điển cách đọc của người dùng: chỉ đổi thứ giọng nói đọc, KHÔNG đổi chữ hiển thị.
 * Ví dụ: "hello" -> "hé lô". Quy tắc áp theo ngôn ngữ đích, khớp nguyên từ, không phân biệt hoa thường,
 * và được ưu tiên trước bảng phiên âm có sẵn (respellEnglish).
 */
export interface ReadRule {
  id: string;
  /** Ngôn ngữ đích mà quy tắc áp dụng (mã BCP-47 ngắn, ví dụ 'vi'). */
  lang: string;
  from: string;
  to: string;
  enabled: boolean;
}

export const MAX_RULES = 300;
export const MAX_FROM = 60;
export const MAX_TO = 120;

const BEFORE = "(?<![\\p{L}\\p{N}'’])";
const AFTER = "(?![\\p{L}\\p{N}'’])";
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
const keyOf = (r: { lang: string; from: string }) => `${r.lang}|${norm(r.from).toLowerCase()}`;

let idSeq = 0;
export const newRuleId = () => `r${Date.now().toString(36)}${(idSeq++).toString(36)}`;

/** Làm sạch dữ liệu đọc từ storage hoặc file nhập: bỏ dòng hỏng, cắt độ dài, giới hạn số dòng. */
export function sanitizeReadRules(raw: unknown): ReadRule[] {
  if (!Array.isArray(raw)) return [];
  const out: ReadRule[] = [];
  const ids = new Set<string>();
  for (const item of raw) {
    if (out.length >= MAX_RULES) break;
    if (typeof item !== 'object' || item === null) continue;
    const r = item as Record<string, unknown>;
    const from = typeof r.from === 'string' ? norm(r.from).slice(0, MAX_FROM) : '';
    const to = typeof r.to === 'string' ? norm(r.to).slice(0, MAX_TO) : '';
    if (!from || !to) continue;
    let id = typeof r.id === 'string' && r.id ? r.id.slice(0, 40) : newRuleId();
    if (ids.has(id)) id = newRuleId();
    ids.add(id);
    out.push({
      id,
      lang: typeof r.lang === 'string' && r.lang ? r.lang.toLowerCase().slice(0, 12) : 'vi',
      from,
      to,
      enabled: r.enabled !== false,
    });
  }
  return out;
}

/**
 * Biên dịch quy tắc của một ngôn ngữ thành hàm biến văn bản thành văn bản để ĐỌC.
 * Phần khớp quy tắc người dùng được bảo vệ, không bị bảng phiên âm có sẵn đổi lại lần nữa;
 * phần còn lại đi qua phiên âm có sẵn.
 */
export function compileReadRules(rules: readonly ReadRule[], lang: string): (text: string) => string {
  const { respell } = processorFor(lang);
  const map = new Map<string, string>();
  for (const r of rules) {
    if (!r.enabled || r.lang.toLowerCase() !== lang.toLowerCase() || !r.from.trim() || !r.to.trim()) continue;
    const k = norm(r.from).toLowerCase();
    if (!map.has(k)) map.set(k, r.to); // trùng từ gốc: dòng đứng trước thắng
  }
  if (map.size === 0) return respell;
  const alt = [...map.keys()]
    .sort((a, b) => b.length - a.length) // cụm dài khớp trước cụm ngắn
    .map((k) => escapeRe(k).replace(/ /g, '\\s+'))
    .join('|');
  const re = new RegExp(`${BEFORE}(?:${alt})${AFTER}`, 'giu');
  return (text) => {
    let out = '';
    let last = 0;
    for (const m of text.matchAll(re)) {
      const idx = m.index ?? 0;
      out += respell(text.slice(last, idx));
      out += map.get(norm(m[0]).toLowerCase()) ?? m[0];
      last = idx + m[0].length;
    }
    return out + respell(text.slice(last));
  };
}

/** Văn bản đọc ra tiếng = quy tắc người dùng trước, phiên âm có sẵn sau. */
export const speakableText = (text: string, rules: readonly ReadRule[], lang: string): string => compileReadRules(rules, lang)(text);

// ---------- Nhập / xuất JSON ----------
export function exportRulesJson(rules: readonly ReadRule[]): string {
  return JSON.stringify(
    { app: 'vyron', type: 'read-rules', version: 1, rules: rules.map(({ lang, from, to, enabled }) => ({ lang, from, to, enabled })) },
    null,
    2,
  );
}

/** Đọc file nhập: chấp nhận {rules:[...]} hoặc mảng trần. Ném lỗi tiếng Việt nếu không đọc được dòng nào. */
export function parseRulesJson(text: string): ReadRule[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('File không phải JSON hợp lệ.');
  }
  const list = Array.isArray(data) ? data : (data as { rules?: unknown } | null)?.rules;
  if (!Array.isArray(list)) throw new Error('Không tìm thấy danh sách quy tắc trong file.');
  const rules = sanitizeReadRules(list);
  if (rules.length === 0) throw new Error('File không có quy tắc hợp lệ (mỗi dòng cần "from" và "to").');
  return rules;
}

/** Gộp quy tắc nhập vào danh sách hiện có: cùng từ gốc + ngôn ngữ thì cập nhật, còn lại thêm mới. */
export function mergeRules(current: readonly ReadRule[], incoming: readonly ReadRule[]): { rules: ReadRule[]; added: number; updated: number } {
  const out = current.map((r) => ({ ...r }));
  const index = new Map(out.map((r, i) => [keyOf(r), i]));
  let added = 0;
  let updated = 0;
  for (const r of incoming) {
    const i = index.get(keyOf(r));
    if (i !== undefined) {
      out[i] = { ...out[i]!, to: r.to, enabled: r.enabled };
      updated++;
    } else if (out.length < MAX_RULES) {
      out.push({ ...r, id: newRuleId() });
      index.set(keyOf(r), out.length - 1);
      added++;
    }
  }
  return { rules: out, added, updated };
}
