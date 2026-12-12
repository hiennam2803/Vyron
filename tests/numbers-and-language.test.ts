import { test } from 'node:test';
import assert from 'node:assert/strict';
import { integerToWords, normalizeNumbers } from '../src/speech/lang-vi.ts';
import { respellEnglish } from '../src/speech/lang-vi.ts';
import { DEFAULT_SETTINGS, sanitizeSettings } from '../src/shared.ts';
import { toSpeakable } from '../src/speech/text.ts';
import { SpeechEngine } from '../src/speech/engine.ts';
import type { SpeechDeps, UtteranceLike } from '../src/speech/engine.ts';

test('integerToWords: quy tắc đọc số tiếng Việt', () => {
  const c: Array<[string, string]> = [
    ['0', 'không'], ['5', 'năm'], ['10', 'mười'], ['15', 'mười lăm'], ['21', 'hai mươi mốt'], ['25', 'hai mươi lăm'],
    ['100', 'một trăm'], ['105', 'một trăm linh năm'], ['110', 'một trăm mười'], ['1000', 'một nghìn'],
    ['10000', 'mười nghìn'], ['100000', 'một trăm nghìn'], ['2024', 'hai nghìn không trăm hai mươi bốn'],
    ['1000000', 'một triệu'], ['1005000', 'một triệu không trăm linh năm nghìn'], ['2500000000', 'hai tỷ năm trăm triệu'],
  ];
  for (const [n, w] of c) assert.equal(integerToWords(n), w, n);
});

test('normalizeNumbers: dấu nghìn, thập phân, tiền, phần trăm, giờ, ngày, đơn vị', () => {
  assert.equal(normalizeNumbers('10.000 đô'), 'mười nghìn đô');
  assert.equal(normalizeNumbers('10,000 đô'), 'mười nghìn đô');
  assert.equal(normalizeNumbers('1.234.567'), 'một triệu hai trăm ba mươi bốn nghìn năm trăm sáu mươi bảy');
  assert.equal(normalizeNumbers('2,5 lần'), 'hai phẩy năm lần');
  assert.equal(normalizeNumbers('0,05'), 'không phẩy không năm');
  assert.equal(normalizeNumbers('$10,000'), 'mười nghìn đô la');
  assert.equal(normalizeNumbers('$2M'), 'hai triệu đô la');
  assert.equal(normalizeNumbers('50%'), 'năm mươi phần trăm');
  assert.equal(normalizeNumbers('lúc 3:05'), 'lúc ba giờ không năm');
  assert.equal(normalizeNumbers('25/12/2024'), 'ngày hai mươi lăm tháng mười hai năm hai nghìn không trăm hai mươi bốn');
  assert.equal(normalizeNumbers('5 km'), 'năm ki lô mét');
  assert.equal(normalizeNumbers('10.000đ'), 'mười nghìn đồng');
  assert.equal(normalizeNumbers('2020-2024'), 'hai nghìn không trăm hai mươi đến hai nghìn không trăm hai mươi bốn');
  assert.equal(normalizeNumbers('-5'), 'âm năm');
});

test('normalizeNumbers: số điện thoại/mã đọc từng chữ số; số dính chữ giữ nguyên cho giọng Anh', () => {
  assert.equal(normalizeNumbers('0901234567'), 'không chín không một hai ba bốn năm sáu bảy');
  assert.equal(normalizeNumbers('3D và 5G'), '3D và 5G');
  assert.equal(normalizeNumbers('GPT-4'), 'GPT bốn');
});

// ---------- SpeechEngine ----------
type V = { name: string; lang: string; localService: boolean };
function makeEngine(voices: V[]) {
  const spoken: Array<{ text: string; voice: string; lang: string }> = [];
  const queue: UtteranceLike[] = [];
  const synth = {
    speak(u: UtteranceLike) { queue.push(u); spoken.push({ text: u.text, voice: (u.voice as V).name, lang: u.lang }); },
    cancel() { queue.length = 0; },
    getVoices: () => voices,
    addEventListener() {},
  };
  const deps: SpeechDeps = {
    synth,
    createUtterance: (text) => ({ text, lang: '', voice: null, rate: 1, volume: 1, onstart: null, onend: null, onerror: null }),
    setTimeout: () => 0,
    clearTimeout: () => {},
    now: () => 0,
  };
  const engine = new SpeechEngine(deps);
  return { engine, spoken, queue };
}
const VI: V = { name: 'Viet', lang: 'vi-VN', localService: true };
const EN: V = { name: 'English', lang: 'en-US', localService: true };

test('SpeechEngine: máy có giọng Anh vẫn đọc cả câu bằng MỘT giọng Việt, từ Anh được phiên âm', async () => {
  const { engine, spoken, queue } = makeEngine([VI, EN]);
  await engine.init();
  engine.configure({ preferredName: null, allowNetwork: false });
  const events: string[] = [];
  engine.setListener((e) => events.push(e.kind));
  assert.equal(engine.speak({ id: 'a', text: 'Chúng ta dùng electric logo này', rate: 1 }), true);
  assert.deepEqual(spoken.map((s) => [s.text, s.voice, s.lang]), [['Chúng ta dùng i léc trích lô gô này', 'Viet', 'vi-VN']]);
  assert.equal('englishVoice' in engine.snapshot(), false);
  queue[0]!.onstart?.();
  queue[0]!.onend?.();
  assert.deepEqual(events, ['start', 'end']);
});

test('SpeechEngine: máy chỉ có giọng Việt -> vẫn đọc bình thường', async () => {
  const { engine, spoken } = makeEngine([VI]);
  await engine.init();
  engine.configure({ preferredName: null, allowNetwork: false });
  engine.speak({ id: 'a', text: 'Dùng electric logo', rate: 1 });
  assert.equal(spoken.length, 1);
  assert.equal(spoken[0]!.voice, 'Viet');
});

test('SpeechEngine: lỗi khi đọc -> báo abort một lần', async () => {
  const { engine, queue } = makeEngine([VI, EN]);
  await engine.init();
  engine.configure({ preferredName: null, allowNetwork: false });
  const events: string[] = [];
  engine.setListener((e) => events.push(e.kind));
  engine.speak({ id: 'a', text: 'Dùng electric logo này', rate: 1 });
  queue[0]!.onerror?.({ error: 'synthesis-failed' });
  assert.deepEqual(events, ['abort']);
});

// ---------- Phiên âm từ tiếng Anh + cài đặt ----------
test('respellEnglish: thay từ thông dụng, giữ nguyên từ khác, phân biệt AI viết tắt với "ai"', () => {
  assert.equal(respellEnglish('Tôi dùng electric logo'), 'Tôi dùng i léc trích lô gô');
  assert.equal(respellEnglish('Xem trên YouTube và Google'), 'Xem trên diu túp và gu gồ');
  assert.equal(respellEnglish('Gửi email nhé'), 'Gửi i meo nhé');
  assert.equal(respellEnglish('Ai biết không? AI sẽ làm'), 'Ai biết không? ây ai sẽ làm');
  assert.equal(respellEnglish('Từ lạ như quasar giữ nguyên'), 'Từ lạ như quasar giữ nguyên');
  assert.equal(respellEnglish("it's like that"), "it's lai that"); // "it's" không bị cắt giữa chừng
  assert.equal(respellEnglish('linkedinx'), 'linkedinx'); // chỉ thay nguyên từ
});

test('SpeechEngine: từ Anh thông dụng được phiên âm, từ lạ giữ nguyên, tất cả đọc bằng giọng Việt', async () => {
  const { engine, spoken } = makeEngine([VI, EN]);
  await engine.init();
  engine.configure({ preferredName: null, allowNetwork: false });
  engine.speak({ id: 'a', text: 'Chúng ta dùng electric logo với quasar', rate: 1 });
  assert.deepEqual(spoken.map((s) => [s.text, s.voice]), [['Chúng ta dùng i léc trích lô gô với quasar', 'Viet']]);
});

test('sanitizeSettings: shortSentenceWords kẹp 0-12 và làm tròn; maxRate kẹp 1.1-1.7 bước 0.1', () => {
  assert.equal(sanitizeSettings({}).shortSentenceWords, DEFAULT_SETTINGS.shortSentenceWords);
  assert.equal(sanitizeSettings({ shortSentenceWords: 99 }).shortSentenceWords, 12);
  assert.equal(sanitizeSettings({ shortSentenceWords: -3 }).shortSentenceWords, 0);
  assert.equal(sanitizeSettings({ shortSentenceWords: 6.6 }).shortSentenceWords, 7);
  assert.equal(sanitizeSettings({ shortSentenceWords: 'x' }).shortSentenceWords, DEFAULT_SETTINGS.shortSentenceWords);
  assert.equal(sanitizeSettings({}).maxRate, 1.7);
  assert.equal(sanitizeSettings({ maxRate: 5 }).maxRate, 1.7);
  assert.equal(sanitizeSettings({ maxRate: 0.5 }).maxRate, 1.1);
  assert.equal(sanitizeSettings({ maxRate: 1.34 }).maxRate, 1.3);
  assert.equal('readEnglish' in sanitizeSettings({ readEnglish: false }), false); // tùy chọn cũ bị bỏ, không còn lưu
});

test('sanitizeSettings: giọng qua mạng bật sẵn; cài đặt cũ (chưa có phiên bản) được chuyển sang bật, sau đó tôn trọng lựa chọn', () => {
  assert.equal(sanitizeSettings({}).allowNetworkVoice, true);
  assert.equal(sanitizeSettings({ allowNetworkVoice: false }).allowNetworkVoice, true); // bản cũ: chuyển một lần
  const saved = sanitizeSettings({ allowNetworkVoice: false });
  assert.equal(sanitizeSettings({ ...saved, allowNetworkVoice: false }).allowNetworkVoice, false); // đã có phiên bản: giữ lựa chọn tắt
});
