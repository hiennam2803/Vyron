import test from 'node:test';
import assert from 'node:assert/strict';
import { toLangCode, voiceMatches } from '../src/languages.ts';
import { toSpeakable } from '../src/speech/text.ts';
import { compileReadRules } from '../src/speech/rules.ts';
import { pickVoice, SpeechEngine, type EngineEvent, type UtteranceLike } from '../src/speech/engine.ts';
import { countSpeechUnits } from '../src/speech/driver.ts';
import { pickDefaultTrackIndex } from '../src/core/transcript.ts';
import { withFallback, type TranslationBackend } from '../src/core/translation.ts';
import { sanitizeSettings } from '../src/shared.ts';

test('cài đặt mặc định: tiếng Anh sang tiếng Việt, mã lạ bị loại', () => {
  const d = sanitizeSettings({ targetLang: 'x<y' });
  assert.deepEqual([d.sourceLang, d.targetLang], ['en', 'vi']);
  assert.equal(sanitizeSettings({ targetLang: 'zh-Hant' }).targetLang, 'zh-Hant');
});

test('mã ngôn ngữ và giọng', () => {
  assert.deepEqual(['en-US', 'zh-TW', 'zh-Hans', 'iw'].map(toLangCode), ['en', 'zh-Hant', 'zh', 'he']);
  assert.ok(voiceMatches('zh-HK', 'zh-Hant') && voiceMatches('nb-NO', 'no') && !voiceMatches('zh-TW', 'zh'));
  const voices = [{ name: 'An', lang: 'vi-VN', localService: true }, { name: 'Kyoko', lang: 'ja-JP', localService: true }];
  assert.equal(pickVoice(voices, { preferredName: 'An', allowNetwork: false, lang: 'ja' }).voice?.name, 'Kyoko');
});

test('ngôn ngữ chưa có bộ xử lý thì đọc nguyên văn', () => {
  assert.equal(toSpeakable('Tengo 25 gatos en mi casa ahora mismo.', true, 5, 'es'), 'Tengo 25 gatos en mi casa ahora mismo.');
  assert.equal(compileReadRules([], 'es')('email hello'), 'email hello');
  assert.equal(toSpeakable('今日はいい天気ですね。', true, 5, 'ja'), '今日はいい天気ですね。');
  assert.ok(countSpeechUnits('今日はいい天気ですね') > 3);
});

test('chọn track: tự động theo người nói, hoặc ngôn ngữ đã chọn', () => {
  const tracks = [{ languageCode: 'es', kind: 'manual' as const }, { languageCode: 'ja', kind: 'asr' as const }];
  assert.equal(pickDefaultTrackIndex(tracks, 'auto'), 1);
  assert.equal(pickDefaultTrackIndex(tracks, 'en'), 0);
  assert.equal(pickDefaultTrackIndex(tracks, 'es'), 0);
});

test('withFallback: chuyển sang bộ dịch dự phòng khi bộ đầu không hỗ trợ cặp', async () => {
  const make = (a: 'available' | 'unavailable', tag: string): TranslationBackend => ({
    availability: async () => a,
    prepare: async () => {},
    translateBatch: async () => [{ ok: true, text: tag }],
  });
  const b = withFallback([make('unavailable', 'A'), make('available', 'B')]);
  assert.equal(await b.availability('en', 'vi'), 'available');
  assert.deepEqual(await b.translateBatch('en', 'vi', ['x']), [{ ok: true, text: 'B' }]);
  assert.equal(await withFallback([make('unavailable', 'A')]).availability('en', 'vi'), 'unavailable');
});

test('giọng đọc bị treo (không có onend) được giải phóng theo độ dài câu', () => {
  const timers: Array<{ fn: () => void; ms: number }> = [];
  let spoken: UtteranceLike | null = null;
  const voices = [{ name: 'An', lang: 'vi-VN', localService: true }];
  const engine = new SpeechEngine({
    synth: { speak: (u) => { spoken = u; }, cancel() {}, getVoices: () => voices, addEventListener() {} },
    createUtterance: (text) => ({ text, lang: '', voice: null, rate: 1, volume: 1, onstart: null, onend: null, onerror: null }),
    setTimeout: (fn, ms) => timers.push({ fn, ms }),
    clearTimeout: () => {},
  });
  const events: EngineEvent[] = [];
  engine.setListener((e) => events.push(e));
  void engine.init();
  engine.speak({ id: 'a', text: 'xin chào', rate: 1 });
  spoken!.onstart!();
  timers.at(-1)!.fn();
  assert.equal(timers.at(-1)!.ms, 8000);
  assert.equal(engine.busy, false);
  assert.equal(engine.speaking, false);
  assert.equal(events.at(-1)!.kind, 'end');
});