import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileReadRules, speakableText, sanitizeReadRules, parseRulesJson, exportRulesJson, mergeRules } from '../src/speech/rules.ts';
import type { ReadRule } from '../src/speech/rules.ts';
import { sanitizeSettings, DEFAULT_SETTINGS } from '../src/shared.ts';
import { SpeechEngine } from '../src/speech/engine.ts';
import type { SpeechDeps, UtteranceLike } from '../src/speech/engine.ts';

const rule = (from: string, to: string, extra: Partial<ReadRule> = {}): ReadRule => ({ id: from + to, lang: 'vi', from, to, enabled: true, ...extra });

test('quy tắc đọc: không phân biệt hoa thường, khớp nguyên từ, chỉ đổi phần khớp', () => {
  const rules = [rule('hello', 'hé lô')];
  assert.equal(speakableText('Hello, các bạn. HELLO nhé', rules, 'vi'), 'hé lô, các bạn. hé lô nhé');
  assert.equal(speakableText('helloworld và shello', rules, 'vi'), 'helloworld và shello'); // không khớp giữa từ
});

test('quy tắc đọc: ưu tiên quy tắc người dùng trước phiên âm có sẵn, và kết quả không bị phiên âm lại', () => {
  // "email" có sẵn là "i meo"; người dùng ép thành "ê meo"
  assert.equal(speakableText('Gửi email nhé', [rule('email', 'ê meo')], 'vi'), 'Gửi ê meo nhé');
  // kết quả chứa từ có trong bảng có sẵn thì vẫn giữ nguyên, không bị đổi lần hai
  assert.equal(speakableText('chào hello', [rule('hello', 'hello email')], 'vi'), 'chào hello email');
  // phần không khớp vẫn được phiên âm có sẵn
  assert.equal(speakableText('Gửi email, hello', [rule('hello', 'hé lô')], 'vi'), 'Gửi i meo, hé lô');
});

test('quy tắc đọc: cụm nhiều từ, cụm dài thắng cụm ngắn, dòng trùng thì dòng trước thắng', () => {
  const rules = [rule('machine', 'mơ sin'), rule('machine learning', 'mơ sin lơ ninh'), rule('Hello', 'a'), rule('hello', 'b')];
  assert.equal(speakableText('machine learning và machine', rules, 'vi'), 'mơ sin lơ ninh và mơ sin');
  assert.equal(speakableText('machine   learning', rules, 'vi'), 'mơ sin lơ ninh'); // nhiều khoảng trắng vẫn khớp
  assert.equal(speakableText('hello', rules, 'vi'), 'a');
});

test('quy tắc đọc: ký tự đặc biệt được thoát, tiếng Việt có dấu khớp nguyên từ', () => {
  assert.equal(speakableText('Dùng C++ và c++.', [rule('C++', 'xi cộng cộng')], 'vi'), 'Dùng xi cộng cộng và xi cộng cộng.');
  assert.equal(speakableText('ba Ba bà', [rule('ba', 'ma')], 'vi'), 'ma ma bà'); // "bà" là từ khác
  assert.equal(speakableText('giá $5 (rẻ)', [rule('(rẻ)', 'rẻ')], 'vi'), 'giá $5 rẻ');
});

test('quy tắc đọc: dòng tắt và quy tắc của ngôn ngữ khác không áp dụng', () => {
  assert.equal(speakableText('quasar', [rule('quasar', 'quây sa', { enabled: false })], 'vi'), 'quasar');
  assert.equal(speakableText('quasar', [rule('quasar', 'cua da', { lang: 'es' })], 'vi'), 'quasar');
  assert.equal(speakableText('quasar', [rule('quasar', 'cua da', { lang: 'es' })], 'es'), 'cua da');
  assert.equal(speakableText('hello', [rule('hello', 'hé lô', { enabled: false })], 'vi'), 'hê lô'); // tắt dòng: rơi về phiên âm có sẵn
  assert.equal(compileReadRules([], 'vi')('Gửi email'), 'Gửi i meo'); // không có quy tắc: chỉ còn phiên âm có sẵn
});

test('sanitizeReadRules: bỏ dòng hỏng, cắt độ dài, mặc định bật và ngôn ngữ vi', () => {
  const out = sanitizeReadRules([{ from: '  hello ', to: 'hé lô' }, { from: '', to: 'x' }, { from: 'a', to: '' }, null, 5, { from: 'x'.repeat(200), to: 'y', enabled: false }]);
  assert.equal(out.length, 2);
  assert.deepEqual([out[0]!.from, out[0]!.to, out[0]!.enabled, out[0]!.lang], ['hello', 'hé lô', true, 'vi']);
  assert.equal(out[1]!.from.length, 60);
  assert.equal(out[1]!.enabled, false);
  assert.notEqual(out[0]!.id, out[1]!.id);
  assert.deepEqual(sanitizeReadRules('x'), []);
  assert.equal(sanitizeReadRules(Array.from({ length: 400 }, (_, i) => ({ from: `w${i}`, to: 'x' }))).length, 300);
});

test('sanitizeSettings: readRules mặc định rỗng và được làm sạch', () => {
  assert.deepEqual(DEFAULT_SETTINGS.readRules, []);
  assert.deepEqual(sanitizeSettings({}).readRules, []);
  assert.equal(sanitizeSettings({ readRules: [{ from: 'hello', to: 'hé lô' }, { from: '' }] }).readRules.length, 1);
});

test('nhập / xuất JSON: xuất rồi nhập lại giữ nguyên; file hỏng báo lỗi rõ ràng', () => {
  const rules = [rule('hello', 'hé lô'), rule('OK', 'ô kê', { enabled: false })];
  const back = parseRulesJson(exportRulesJson(rules));
  assert.deepEqual(back.map(({ from, to, enabled, lang }) => ({ from, to, enabled, lang })), rules.map(({ from, to, enabled, lang }) => ({ from, to, enabled, lang })));
  assert.equal(parseRulesJson('[{"from":"a","to":"b"}]').length, 1); // mảng trần cũng được
  assert.throws(() => parseRulesJson('không phải json'), /JSON/);
  assert.throws(() => parseRulesJson('{"x":1}'), /danh sách/);
  assert.throws(() => parseRulesJson('{"rules":[{"from":""}]}'), /hợp lệ/);
});

test('mergeRules: cùng từ gốc thì cập nhật, từ mới thì thêm', () => {
  const cur = [rule('hello', 'hé lô'), rule('ok', 'ô kê')];
  const { rules, added, updated } = mergeRules(cur, [rule('HELLO', 'hê lô'), rule('bye', 'bai')]);
  assert.equal(added, 1);
  assert.equal(updated, 1);
  assert.deepEqual(rules.map((r) => [r.from, r.to]), [['hello', 'hê lô'], ['ok', 'ô kê'], ['bye', 'bai']]);
});

// ---------- Engine: giọng đọc dùng quy tắc, chữ hiển thị (req.text của driver) không bị đổi ----------
test('SpeechEngine: áp quy tắc người dùng khi đọc', async () => {
  const spoken: string[] = [];
  const voices = [{ name: 'Viet', lang: 'vi-VN', localService: true }];
  const deps: SpeechDeps = {
    synth: { speak: (u: UtteranceLike) => void spoken.push(u.text), cancel() {}, getVoices: () => voices, addEventListener() {} },
    createUtterance: (text) => ({ text, lang: '', voice: null, rate: 1, volume: 1, onstart: null, onend: null, onerror: null }),
    setTimeout: () => 0,
    clearTimeout: () => {},
    now: () => 0,
  };
  const engine = new SpeechEngine(deps);
  await engine.init();
  engine.configure({ preferredName: null, allowNetwork: false, readRules: [rule('hello', 'hé lô')] });
  engine.speak({ id: 'a', text: 'Hello và email', rate: 1 });
  assert.deepEqual(spoken, ['hé lô và i meo']);
  engine.configure({ preferredName: null, allowNetwork: false, readRules: [] }); // xóa quy tắc: có hiệu lực ngay
  engine.speak({ id: 'b', text: 'Hello và email', rate: 1 });
  assert.deepEqual(spoken, ['hé lô và i meo', 'hê lô và i meo']); // còn lại phiên âm có sẵn
});
