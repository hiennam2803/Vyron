import { normalizeNumbers, respellEnglish } from './lang-vi.ts';

/** Xử lý văn bản riêng theo ngôn ngữ đích. Ngôn ngữ chưa có bộ xử lý thì đọc nguyên văn. */
export interface TargetProcessor {
  normalize(text: string): string; // số, tiền, ngày... thành chữ
  respell(text: string): string; // phiên âm từ ngoại lai
}
const identity = (t: string) => t;
const NONE: TargetProcessor = { normalize: identity, respell: identity };
const PROCESSORS: Record<string, TargetProcessor> = { vi: { normalize: normalizeNumbers, respell: respellEnglish } };

export const processorFor = (lang: string): TargetProcessor => PROCESSORS[lang] ?? NONE;

/** Chữ viết không tách từ bằng dấu cách (Trung, Nhật, Thái...). */
export const NO_SPACE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/gu;
