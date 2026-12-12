/**
 * Chuyển số, tiền, phần trăm, giờ, ngày, đơn vị trong văn bản tiếng Việt thành chữ để giọng đọc không đọc từng chữ số
 * ("10.000" -> "mười nghìn", chứ không phải "một không không không không").
 * Quy ước dấu: nhóm đúng 3 chữ số sau dấu chấm/phẩy là hàng nghìn (10.000, 1,000); còn lại là số thập phân (3,5 / 3.5).
 */

const DIGITS = ['không', 'một', 'hai', 'ba', 'bốn', 'năm', 'sáu', 'bảy', 'tám', 'chín'];
const SCALES = ['', 'nghìn', 'triệu', 'tỷ', 'nghìn tỷ', 'triệu tỷ'];
const MAX_DIGITS = 15;

function readGroup(n: number, full: boolean): string {
  const h = Math.floor(n / 100);
  const t = Math.floor(n / 10) % 10;
  const u = n % 10;
  const out: string[] = [];
  if (h > 0 || (full && (t > 0 || u > 0))) out.push(`${DIGITS[h]} trăm`);
  if (t > 1) out.push(`${DIGITS[t]} mươi`);
  else if (t === 1) out.push('mười');
  else if (u > 0 && (h > 0 || full)) out.push('linh');
  if (u > 0) {
    if (t >= 2 && u === 1) out.push('mốt');
    else if (t >= 1 && u === 5) out.push('lăm');
    else out.push(DIGITS[u]!);
  }
  return out.join(' ');
}

/** Đọc từng chữ số: dùng cho số điện thoại, mã, số có số 0 đứng đầu, số quá dài. */
export function digitsToWords(s: string): string {
  return [...s].map((c) => DIGITS[Number(c)] ?? c).join(' ');
}

/** Số nguyên không dấu -> chữ (tối đa 15 chữ số). */
export function integerToWords(digits: string): string {
  const s = digits.replace(/^0+(?=\d)/, '');
  if (/^0$/.test(s)) return 'không';
  if (s.length > MAX_DIGITS) return digitsToWords(digits);
  const groups: number[] = [];
  for (let end = s.length; end > 0; end -= 3) groups.unshift(Number(s.slice(Math.max(0, end - 3), end)));
  const out: string[] = [];
  let first = true;
  groups.forEach((g, i) => {
    if (g === 0) return;
    const scale = SCALES[groups.length - 1 - i] ?? '';
    out.push(`${readGroup(g, !first)}${scale ? ` ${scale}` : ''}`);
    first = false;
  });
  return out.join(' ');
}

function plainInt(s: string): string {
  if ((s.length > 1 && s.startsWith('0')) || s.length > MAX_DIGITS) return digitsToWords(s);
  return integerToWords(s);
}

function fraction(s: string): string {
  return s.length <= 2 && !s.startsWith('0') ? integerToWords(s) : digitsToWords(s);
}

/** Một cụm số (có thể kèm . , :) -> chữ. */
export function numberTokenToWords(tok: string): string {
  const time = /^(\d{1,2}):(\d{2})$/.exec(tok);
  if (time) {
    const [, h, m] = time as unknown as [string, string, string];
    const mins = m === '00' ? '' : m.startsWith('0') ? ` không ${DIGITS[Number(m[1])]}` : ` ${integerToWords(m)}`;
    return `${plainInt(h)} giờ${mins}`;
  }
  if (tok.includes(':')) return tok.split(':').map(plainInt).join(' ');
  if (!/[.,]/.test(tok)) return plainInt(tok);

  if (tok.includes('.') && tok.includes(',')) {
    const last = Math.max(tok.lastIndexOf('.'), tok.lastIndexOf(','));
    return `${plainInt(tok.slice(0, last).replace(/[.,]/g, ''))} phẩy ${fraction(tok.slice(last + 1))}`;
  }
  const sep = tok.includes('.') ? '.' : ',';
  const parts = tok.split(sep) as [string, ...string[]];
  const thousands = parts.slice(1).every((p) => p.length === 3) && parts[0].length <= 3 && !parts[0].startsWith('0');
  if (thousands) return plainInt(parts.join(''));
  if (parts.length === 2) return `${plainInt(parts[0])} phẩy ${fraction(parts[1]!)}`;
  return parts.map(plainInt).join(sep === '.' ? ' chấm ' : ' ');
}

const UNITS: Record<string, string> = {
  'km/h': 'ki lô mét trên giờ',
  km: 'ki lô mét',
  kg: 'ki lô gam',
  cm: 'xen ti mét',
  mm: 'mi li mét',
  ml: 'mi li lít',
  mg: 'mi li gam',
  GB: 'gi ga bai',
  MB: 'mê ga bai',
  TB: 'tê ra bai',
  GHz: 'gi ga héc',
  MHz: 'mê ga héc',
  kW: 'ki lô oát',
  đ: 'đồng',
  '₫': 'đồng',
};
const CURRENCY: Record<string, string> = { $: 'đô la', 'US$': 'đô la', '€': 'ơ rô', '£': 'bảng Anh' };
const MAGNITUDE: Record<string, string> = { k: 'nghìn', m: 'triệu', b: 'tỷ' };

const NUMBER_RE =
  /(US\$|[$€£])?(?<![\p{L}\d.,:])(\d+(?:[.,:]\d+)*)(?:(\s?%)|\s?(km\/h|km|kg|cm|mm|ml|mg|GB|MB|TB|GHz|MHz|kW|đ|₫)(?![\p{L}\d])|°([CF])|([kKmMbB])(?![\p{L}\d]))?(?![\p{L}\d])/gu;

export function normalizeNumbers(text: string): string {
  return text
    .replace(/\bUSD\b/g, 'đô la Mỹ')
    .replace(/\bVND\b/g, 'đồng')
    .replace(/\bEUR\b/g, 'ơ rô')
    .replace(/(?<![\d/])(\d{1,2})\/(\d{1,2})\/(\d{4})(?![\d/])/g, (_m, d: string, mo: string, y: string) =>
      `ngày ${plainInt(d)} tháng ${plainInt(mo)} năm ${plainInt(y)}`,
    )
    .replace(/(^|\s)-(?=\d)/g, '$1âm ')
    .replace(/(?<=\p{L})-(?=\d)/gu, ' ') // GPT-4 -> GPT 4
    .replace(/(?<![\d-])(\d[\d.,]*)\s?[-–—]\s?(\d[\d.,]*)(?![\d-])/g, '$1 đến $2')
    .replace(
      NUMBER_RE,
      (_m, cur?: string, num?: string, pct?: string, unit?: string, deg?: string, mag?: string) => {
        let w = numberTokenToWords(num ?? '');
        if (mag) w += ` ${MAGNITUDE[mag.toLowerCase()]}`;
        if (pct) w += ' phần trăm';
        if (unit) w += ` ${UNITS[unit]}`;
        if (deg) w += ` độ ${deg === 'C' ? 'xê' : 'ép'}`;
        if (cur) w += ` ${CURRENCY[cur]}`;
        return ` ${w} `;
      },
    )
    .replace(/(?<=\s)đ(?=\s|$)/g, 'đồng') // "10k đ"
    .replace(/\s*&\s*/g, ' và ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Phiên âm sẵn kiểu Việt cho từ tiếng Anh thông dụng, để giọng Việt đọc liền một mạch. Cách đọc chỉ gần đúng và chỉ phủ
 * những từ có trong danh sách; từ không có trong danh sách được giữ nguyên và giọng Việt đọc theo vần Việt.
 *
 * Mỗi âm tiết cách nhau bằng dấu cách (không dùng gạch nối) để giọng Việt đọc từng âm tiết rõ ràng.
 * Muốn thêm từ: thêm một dòng vào WORDS (không phân biệt hoa thường) hoặc ACRONYMS (phải viết HOA đúng như vậy).
 * Chỉ thêm những từ KHÔNG trùng với âm tiết tiếng Việt không dấu (như "an", "tin", "ban").
 */
const WORDS: Record<string, string> = {
  // Thương hiệu, nền tảng
  youtube: 'diu túp', youtuber: 'diu túp bơ', google: 'gu gồ', facebook: 'phây búc', instagram: 'in sờ ta gram',
  tiktok: 'tích tóc', twitter: 'tguýt tơ', netflix: 'nét phờ lích', amazon: 'a ma dôn', apple: 'áp pồ',
  iphone: 'ai phôn', ipad: 'ai pét', android: 'an đờ roi', windows: 'guyn đâu', microsoft: 'mai cờ rô sóp',
  samsung: 'sam sung', tesla: 'téc la', zoom: 'dum', whatsapp: 'guót áp', telegram: 'te lê gram',
  messenger: 'mét sen giơ', linkedin: 'lính kờ đin', reddit: 'rét đít', twitch: 'tuýt', spotify: 'sờ pót ti phai',
  uber: 'u bơ', grab: 'grép', nvidia: 'en vi đi a', intel: 'in teo', nike: 'nai ki', adidas: 'a đi đát',
  chatgpt: 'chát gi pi ti', openai: 'âu pần ây ai', bitcoin: 'bít coi', blockchain: 'bờ lóc chên',
  // Công nghệ, mạng xã hội
  email: 'i meo', website: 'guép sai', link: 'lính', chat: 'chát', like: 'lai', share: 'se', subscribe: 'sấp cờ rai',
  channel: 'chan nồ', comment: 'com men', livestream: 'lai strim', podcast: 'póc cát', update: 'úp đết',
  download: 'đao lốt', upload: 'úp lốt', smartphone: 'sờ mát phôn', software: 'sóp guê', hardware: 'hát guê',
  bluetooth: 'blu tút', robot: 'rô bốt', camera: 'ca me ra', logo: 'lô gô', electric: 'i léc trích',
  digital: 'đi di tồ', hacker: 'hách cơ', hack: 'hách', selfie: 'sên phi', vlog: 'vờ lóc', hashtag: 'hát tách',
  viral: 'vai rồ', trend: 'trên', trailer: 'trây lơ', startup: 'sờ tát âp', marketing: 'ma két tinh',
  // Công việc, đời sống
  ok: 'ô kê', okay: 'ô kê', hello: 'hê lô', bye: 'bai', yes: 'ét', sorry: 'so ri', boss: 'bót', fan: 'phen',
  fans: 'phen', feedback: 'phít bách', team: 'tim', leader: 'li đơ', manager: 'ma ne giơ', meeting: 'mi tinh',
  deadline: 'đét lai', project: 'pờ rô gék', design: 'đi zai', designer: 'đi zai nơ', brand: 'bran',
  content: 'con ten', creator: 'cờ ri ây tơ', idol: 'ai đồ', concert: 'con sớt', fashion: 'phé sần',
  style: 'sờ tai', sale: 'sêu', free: 'phri', premium: 'prê mi âm', vip: 'vít', pro: 'prô', max: 'mác',
  plus: 'plát', mini: 'mi ni',
};

/** Từ viết tắt: phải viết HOA đúng như vậy mới được thay (để "ai" tiếng Việt, nghĩa là "người nào", không bị đổi). */
const ACRONYMS: Record<string, string> = {
  AI: 'ây ai', CEO: 'xi i ô', USB: 'diu ét bi', GPS: 'gi pi ét', TV: 'ti vi', PC: 'pi xi', CPU: 'xi pi diu',
  GPU: 'gi pi diu', GPT: 'gi pi ti', VR: 'vi a', AR: 'ây a', SUV: 'ét diu vi', DNA: 'đi en ây', FBI: 'ép bi ai',
  CIA: 'xi ai ây', USA: 'diu ét ây', UK: 'diu kây', UFO: 'diu ép ô', PDF: 'pi đi ép', SMS: 'ét em ét',
  HD: 'ếch đi', ID: 'ai đi', IT: 'ai ti', NASA: 'na sa', NATO: 'na tô', COVID: 'cô vít',
};

const BOUNDARY_BEFORE = "(?<![\\p{L}\\p{N}'’])";
const BOUNDARY_AFTER = "(?![\\p{L}\\p{N}'’])";
const alternation = (keys: string[]) => [...keys].sort((a, b) => b.length - a.length).join('|');
const WORD_RE = new RegExp(`${BOUNDARY_BEFORE}(${alternation(Object.keys(WORDS))})${BOUNDARY_AFTER}`, 'giu');
const ACRONYM_RE = new RegExp(`${BOUNDARY_BEFORE}(${alternation(Object.keys(ACRONYMS))})${BOUNDARY_AFTER}`, 'gu');

/** Thay từ tiếng Anh thông dụng bằng cách phiên âm kiểu Việt. Từ không có trong danh sách giữ nguyên. */
export function respellEnglish(text: string): string {
  return text.replace(ACRONYM_RE, (m) => ACRONYMS[m] ?? m).replace(WORD_RE, (m) => WORDS[m.toLowerCase()] ?? m);
}
