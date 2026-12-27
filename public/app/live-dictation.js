// live-dictation.js – live dictation (2026-12-02): the microphone runs through an AudioWorklet, the audio is cut into pieces at short
// pauses (end of a sentence) and every piece goes to /api/transcript?polish=0 right away, so the text grows in the field while the
// user speaks. On stop only the last piece is transcribed; the caller then has the whole text polished once (/api/transcript/polish).
// Pure module (no imports): Segmenter and wav() are also used by tests/live-dictation.test.mjs.

export const RATE = 16000; // Whisper's sample rate; pieces are sent as 16 kHz mono 16-bit WAV
const PAUSE_MS = 650, MIN_VOICE_MS = 350, MIN_PIECE_MS = 1200, SOFT_MAX_MS = 20000, HARD_MAX_MS = 30000, PREROLL_MS = 400;

// Cuts a stream of mono Float32 frames into speech pieces. push() returns finished pieces (Float32Array at the input rate).
// Speech = frame energy above an adaptive threshold (noise floor × 3, at least 0.006). A piece ends after PAUSE_MS of silence,
// after SOFT_MAX_MS at a shorter pause (200 ms) and at HARD_MAX_MS always. Silence without speech is dropped except a short
// pre-roll, so a word starting right after a pause keeps its beginning.
export class Segmenter {
  constructor(rate) { this.rate = rate; this.reset(); this.floor = 0.003; }
  reset() { this.frames = []; this.len = 0; this.voiceMs = 0; this.silentMs = 0; }
  ms(n) { return (n / this.rate) * 1000; }
  push(f) {
    let e = 0; for (let i = 0; i < f.length; i++) e += f[i] * f[i];
    const rms = Math.sqrt(e / Math.max(1, f.length)), dur = this.ms(f.length);
    const thr = Math.max(0.006, this.floor * 3), voiced = rms > thr;
    if (!voiced) this.floor = Math.min(0.05, this.floor * 0.995 + rms * 0.005); // the noise floor adapts only in silence (in speech it would creep up and cut a long sentence)
    this.frames.push(f); this.len += f.length;
    if (voiced) { this.voiceMs += dur; this.silentMs = 0; } else this.silentMs += dur;
    const total = this.ms(this.len), out = [];
    if (this.voiceMs < MIN_VOICE_MS) { // no speech yet: keep only the pre-roll
      if (this.silentMs > PREROLL_MS) this.trimTo(PREROLL_MS);
      return out;
    }
    const pause = this.silentMs >= PAUSE_MS && total >= MIN_PIECE_MS, soft = total >= SOFT_MAX_MS && this.silentMs >= 200;
    if (pause || soft || total >= HARD_MAX_MS) out.push(this.take());
    return out;
  }
  trimTo(keepMs) {
    let keep = Math.round((keepMs / 1000) * this.rate), fr = [];
    for (let i = this.frames.length - 1; i >= 0 && keep > 0; i--) { const f = this.frames[i]; fr.unshift(f.length <= keep ? f : f.subarray(f.length - keep)); keep -= f.length; }
    this.frames = fr; this.len = fr.reduce((a, f) => a + f.length, 0); this.voiceMs = 0;
  }
  take() { const a = new Float32Array(this.len); let o = 0; for (const f of this.frames) { a.set(f, o); o += f.length; } this.reset(); return a; }
  // the rest at stop: a piece only when it contains speech
  flush() { return this.voiceMs >= MIN_VOICE_MS ? this.take() : (this.reset(), null); }
}

// Float32 at `rate` → 16 kHz mono 16-bit WAV (linear interpolation is enough for speech)
export function wav(samples, rate) {
  const n = Math.floor((samples.length * RATE) / rate), b = new ArrayBuffer(44 + n * 2), v = new DataView(b), r = rate / RATE;
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE'); str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, RATE, true); v.setUint32(28, RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const x = i * r, j = Math.floor(x), t = x - j, a = samples[j] || 0, c = samples[j + 1] ?? a;
    const s = Math.max(-1, Math.min(1, a + (c - a) * t)); v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return b;
}

const WORKLET = `class P extends AudioWorkletProcessor { process(i) { const c = i[0] && i[0][0]; if (c) this.port.postMessage(c.slice(0)); return true; } }
registerProcessor('city-pcm', P);`;

// Starts live dictation on a granted microphone stream.
// opts: { transcribe(wavBuffer, previousText) → Promise<text>, onText(fullText, pending), onReady(), onError(err) }
// Returns { stop() → Promise<fullText> }. Pieces are transcribed strictly one after another, so the text keeps its order.
export async function startLiveDictation(stream, { transcribe, onText = () => {}, onReady = () => {}, onError = () => {} }) {
  const ac = new AudioContext(), url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
  try { await ac.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
  const src = ac.createMediaStreamSource(stream), node = new AudioWorkletNode(ac, 'city-pcm'), seg = new Segmenter(ac.sampleRate);
  const mute = ac.createGain(); mute.gain.value = 0; // the worklet has to be connected to run; muted, nothing is played back
  src.connect(node); node.connect(mute); mute.connect(ac.destination);
  const parts = []; let chain = Promise.resolve(), pending = 0, ready = false, stopped = false;
  const text = () => parts.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  const send = (samples) => {
    pending++; onText(text(), pending);
    const buf = wav(samples, ac.sampleRate), slot = parts.length; parts.push('');
    chain = chain.then(async () => {
      try { parts[slot] = (await transcribe(buf, text().slice(-200))).trim(); } catch (e) { onError(e); }
      pending--; onText(text(), pending);
    });
  };
  node.port.onmessage = (e) => {
    if (stopped) return;
    if (!ready) { ready = true; onReady(); }
    for (const piece of seg.push(e.data)) send(piece);
  };
  return {
    async stop() {
      if (stopped) return chain.then(text);
      stopped = true; node.port.onmessage = null;
      const rest = seg.flush(); if (rest) send(rest);
      try { src.disconnect(); node.disconnect(); mute.disconnect(); } catch {}
      stream.getTracks().forEach((t) => t.stop()); ac.close().catch(() => {});
      await chain; return text();
    },
  };
}
