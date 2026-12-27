// tests/live-dictation.test.mjs – unit test of live dictation (public/app/live-dictation.js): cutting at pauses, dropping silence
// with a pre-roll, the hard length limit, flush at stop and the 16 kHz WAV output. Synthetic audio only, no microphone or server.
import assert from 'node:assert/strict';
import { Segmenter, wav, RATE } from '../public/app/live-dictation.js';

const SR = 48000, FRAME = 128;
const tone = (ms, amp = 0.2) => Float32Array.from({ length: Math.round((SR * ms) / 1000) }, (_, i) => amp * Math.sin((2 * Math.PI * 220 * i) / SR));
const quiet = (ms) => Float32Array.from({ length: Math.round((SR * ms) / 1000) }, () => (Math.random() - 0.5) * 0.002);
function run(seg, ...parts) {
  const out = [];
  for (const p of parts) for (let i = 0; i < p.length; i += FRAME) out.push(...seg.push(p.subarray(i, i + FRAME)));
  return out;
}
const sec = (a) => a.length / SR;

// leading silence is dropped down to the pre-roll, speech + pause = one piece
let s = new Segmenter(SR);
let pieces = run(s, quiet(3000), tone(2000), quiet(800));
assert.equal(pieces.length, 1, 'one piece after a pause');
assert.ok(sec(pieces[0]) > 2.5 && sec(pieces[0]) < 3.3, `pre-roll + speech + pause, got ${sec(pieces[0]).toFixed(2)} s`);

// two sentences with a pause between them = two pieces; a short breath (200 ms) does not cut
s = new Segmenter(SR);
pieces = run(s, tone(1500), quiet(200), tone(1500), quiet(900), tone(1800), quiet(900));
assert.equal(pieces.length, 2, 'two sentences = two pieces');
assert.ok(sec(pieces[0]) > 3, 'the short breath stayed inside the first piece');

// a click shorter than MIN_VOICE_MS is not a piece
s = new Segmenter(SR);
pieces = run(s, quiet(500), tone(100), quiet(1500));
assert.equal(pieces.length, 0, 'a click is not speech');
assert.equal(s.flush(), null, 'flush without speech returns null');

// speaking without any pause is cut at the hard limit (30 s)
s = new Segmenter(SR);
pieces = run(s, tone(31000));
assert.equal(pieces.length, 1, 'hard limit');
assert.ok(Math.abs(sec(pieces[0]) - 30) < 0.1);

// stop in the middle of a sentence: flush returns the rest
s = new Segmenter(SR);
pieces = run(s, tone(1200));
assert.equal(pieces.length, 0);
assert.ok(s.flush()?.length > 0, 'flush returns the unfinished sentence');

// WAV: 16 kHz mono 16-bit, length resampled from 48 kHz
const b = wav(tone(1000), SR), v = new DataView(b);
assert.equal(String.fromCharCode(...new Uint8Array(b, 0, 4)), 'RIFF');
assert.equal(v.getUint32(24, true), RATE);
assert.equal(v.getUint16(22, true), 1);
assert.equal(v.getUint32(40, true), RATE * 2);

console.log('live-dictation.test.mjs: OK');
