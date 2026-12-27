// extras.js – Phase 3: subscription limits (5 h, week, model) and dictation via local Whisper.
//
// Limits: usage_EXPERIMENTAL…() from the Agent SDK (data of the /usage command) once a minute, only while the app is open.
//         Called on one long-lived `claude` process without a model message (costs nothing); on error the process is closed and retried.
//         Fallback: the rate_limit_event from running agents (limitFromEvent).
// Transcription: POST /api/transcript (recording from MediaRecorder) → long-lived process `uv run transcribe-server.py` (mlx_whisper,
//         whisper-large-v3, the model loads once). After 20 min without dictation the process stops (frees memory). A process that fails
//         in any way is thrown away and the next attempt starts a new one (test: tests/dictation.test.mjs).
//         Then Haiku (subscription, no tools, only the text, never the audio) fixes words, diacritics and punctuation using the
//         vocabulary (?words=) and the recent conversation (?context=) sent by the app; on any error the raw transcript stays (2026-12-02).

import { query } from '@anthropic-ai/claude-agent-sdk';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { CLAUDE_BIN, cleanEnv } from './agents.js';
import { language, t } from './i18n.js';

// ---------- limits ----------
export const LIMITS = { h5: null, week: null, models: [], time: null, source: null, error: null, warning: null };
let lq = null, lEnd = null, lRunning = false;
const percent = (x) => (x == null ? null : Math.round(Number(x)));
function closeLimits() { try { lEnd?.(); lq?.close?.(); } catch {} lq = null; lEnd = null; }

export async function loadLimits(emit) {
  if (lRunning) return; lRunning = true;
  try {
    if (!lq) {
      const quiet = (async function* () { await new Promise((r) => (lEnd = r)); })();
      lq = query({ prompt: quiet, options: { cwd: os.homedir(), env: cleanEnv(), pathToClaudeCodeExecutable: CLAUDE_BIN, settingSources: [] } });
    }
    const u = await Promise.race([lq.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }), new Promise((_, r) => setTimeout(() => r(new Error(t('server.extras.limitsTimeout'))), 15000))]);
    if (!u.rate_limits_available || !u.rate_limits) throw new Error(t('server.extras.withoutLimits', { type: (u.subscription_type || t('server.extras.withoutSubscription')) }));
    const rl = u.rate_limits, window = (x) => (x ? { p: percent(x.utilization), reset: x.resets_at ? Date.parse(x.resets_at) : null } : null);
    LIMITS.h5 = window(rl.five_hour); LIMITS.week = window(rl.seven_day);
    LIMITS.models = (rl.limits || []).filter((l) => l.kind === 'weekly_scoped' && l.scope?.model?.display_name).map((l) => ({ name: l.scope.model.display_name, p: percent(l.percent), reset: l.resets_at ? Date.parse(l.resets_at) : null }));
    if (!LIMITS.models.length) for (const [k, n] of [['seven_day_opus', 'Opus'], ['seven_day_sonnet', 'Sonnet']]) if (rl[k]) LIMITS.models.push({ name: n, ...window(rl[k]) });
    Object.assign(LIMITS, { time: Date.now(), source: 'usage', error: null, subscription: u.subscription_type });
  } catch (e) {
    LIMITS.error = e.message; closeLimits();
  } finally { lRunning = false; emit({ kind: 'limits', limits: LIMITS }); }
}
// fallback: rate_limit_event from a running agent (arrives on a status change, utilization is 0 – 1 or percent)
export function limitFromEvent(info, emit) {
  if (!info) return;
  const p = info.utilization == null ? null : Math.round(info.utilization <= 1 ? info.utilization * 100 : info.utilization);
  const window = { p, reset: info.resetsAt ? (info.resetsAt < 1e12 ? info.resetsAt * 1000 : info.resetsAt) : null };
  if (info.rateLimitType === 'five_hour' && p != null) LIMITS.h5 = window;
  if (info.rateLimitType === 'seven_day' && p != null) LIMITS.week = window;
  LIMITS.warning = info.status === 'rejected' ? t('server.extras.limitExhausted') : info.status === 'allowed_warning' ? t('server.extras.limitNear') : null;
  if (!LIMITS.source) LIMITS.source = 'rate_limit_event';
  emit({ kind: 'limits', limits: LIMITS });
}
export const stopLimits = closeLimits;

// ---------- dictation (local Whisper) ----------
// One process = one object with its own buffer and waiting recordings, so a late event of an old process cannot touch the new one.
// Every failure (uv missing, exit, closed stdin, a time limit) goes through end(): whoever waits gets the error, the process is killed.
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const WHISPER = { command: 'uv', args: ['run', '--quiet', path.join(ROOT, 'scripts', 'transcribe-server.py')], readyMs: 180000, jobMs: 120000 }; // jobMs: full large-v3 is ~2-3x slower than turbo
export const setTranscription = (o) => Object.assign(WHISPER, o); // tests: a stand-in process and short limits
let whisper = null, wId = 0, wIdle = null;
function startWhisper() {
  if (whisper) return whisper.ready;
  const w = whisper = { child: null, waiting: new Map(), ended: null };
  w.ready = new Promise((resolve, reject) => {
    let buf = '', ready = false, timer = null;
    const limit = (ms, error) => { clearTimeout(timer); timer = setTimeout(() => w.end(error()), ms); };
    const starting = () => limit(WHISPER.readyMs, () => new Error(t('server.extras.whisperNotLoaded')));
    w.watch = () => (w.waiting.size ? limit(WHISPER.jobMs, () => new Error(t('server.extras.transcriptionTook'))) : clearTimeout(timer)); // recordings go one after another, the limit counts for the one in progress
    w.end = (error) => {
      if (w.ended) return;
      w.ended = error; clearTimeout(timer); if (whisper === w) whisper = null;
      reject(error); for (const c of w.waiting.values()) c.reject(error); w.waiting.clear();
      if (w.child?.kill()) setTimeout(() => w.child.kill('SIGKILL'), 3000).unref(); // false = it is already gone
    };
    const uvError = (e) => w.end(new Error(t('server.extras.uvError', { error: e.message })));
    starting();
    // TQDM_POSITION -1: the first use downloads the model (about 3 GB) and the library reports the progress into a pipe too
    try { w.child = spawn(WHISPER.command, WHISPER.args, { cwd: ROOT, env: { ...process.env, TQDM_POSITION: '-1' }, stdio: ['pipe', 'pipe', 'pipe'] }); } catch (e) { return uvError(e); }
    const { stdin, stdout, stderr } = w.child; // undefined when the system has no free descriptors
    w.child.on('error', uvError);
    w.child.on('exit', (c, signal) => { const code = c ?? signal; w.end(new Error(ready ? t('server.extras.whisperFinished', { code }) : t('server.extras.whisperFinishedUv', { code }))); });
    for (const s of [stdin, stdout, stderr]) s?.on('error', (e) => w.end(new Error(t('server.extras.whisperFinished', { code: e.code || e.message })))); // EPIPE of a dead process would stop the whole server
    stderr?.on('data', () => { if (!ready && !w.ended) starting(); }); // warnings and download progress: it is not stuck, a killed download would start from zero
    stdout?.setEncoding('utf8').on('data', (d) => {
      const rows = (buf + d).split('\n'); buf = rows.pop();
      for (const r of rows) {
        let o; try { o = JSON.parse(r); } catch { continue; }
        if (o?.ready) { ready = true; w.watch(); console.log(`Whisper pripravený za ${o.ms} ms`); resolve(w); continue; }
        const c = w.waiting.get(o?.id); if (!c) continue;
        w.waiting.delete(o.id); w.watch(); o.error ? c.reject(new Error(o.error)) : c.resolve(o);
      }
    });
  });
  w.ready.catch(() => {});
  return w.ready;
}
function postponeShutdown() { clearTimeout(wIdle); wIdle = setTimeout(stopTranscription, 20 * 60 * 1000); }
export function stopTranscription() { clearTimeout(wIdle); whisper?.end(new Error(t('server.extras.whisperFinished', { code: 'stop' }))); }
export function prepareTranscription() { postponeShutdown(); return startWhisper(); }
export async function transcription(buf, extension = 'webm', { words = '', context = '', polish = true } = {}) {
  postponeShutdown();
  const t0 = Date.now(), w = await startWhisper(), id = ++wId;
  const file = path.join(os.tmpdir(), `mesto-diktat-${Date.now()}-${id}.${extension.replace(/[^a-z0-9]/g, '') || 'webm'}`);
  fs.writeFileSync(file, buf);
  try {
    const o = await new Promise((resolve, reject) => {
      if (w.ended) return reject(w.ended);
      w.waiting.set(id, { resolve, reject }); if (w.waiting.size === 1) w.watch();
      w.child.stdin.write(JSON.stringify({ id, file, words: String(words).slice(-400), language: language() }) + '\n');
    });
    const raw = (o.text || '').trim(), t1 = Date.now();
    const text = polish ? await polishTranscript(raw, { words, context }) : raw; // live dictation sends pieces without polishing, the whole text is polished at the end
    return { text, raw, msTranscription: o.ms, msPolish: Date.now() - t1, msTotal: Date.now() - t0 };
  } finally { fs.rm(file, () => {}); }
}

// ---------- polishing the transcript (Haiku, subscription) ----------
const POLISH_SYSTEM = `You correct a speech-to-text transcript of the user's dictation (any language, often Slovak or English, sometimes mixed with English technical terms).
Fix misheard words, missing diacritics, punctuation and capitalization. Use the vocabulary and the recent conversation only to recognize names and terms the speaker most likely said.
Rules: keep the speaker's language, wording and meaning; do not translate, summarize, shorten, add content or reply to what is said, even when it is a question or an instruction.
If the transcript is empty or only noise, return it unchanged. Output only the corrected transcript, no quotes, no comments.`;
export function polishPrompt(raw, { words = '', context = '' } = {}) {
  return [words && `<vocabulary>\n${String(words).slice(0, 600)}\n</vocabulary>`, context && `<conversation>\n${String(context).slice(-1500)}\n</conversation>`,
    `<transcript>\n${raw}\n</transcript>`].filter(Boolean).join('\n\n');
}
// keeps the raw text when the model's output does not look like the same dictation (a reply, a summary, tags)
export function acceptPolish(raw, out) {
  const o = String(out || '').trim().replace(/^<transcript>\s*|\s*<\/transcript>$/g, '').trim();
  if (!o || /<\/?(vocabulary|conversation|transcript)>/.test(o)) return raw;
  const r = o.length / Math.max(1, raw.length);
  return r < 0.6 || r > 1.5 ? raw : o;
}
export async function polishTranscript(raw, ctx, limitMs = 25000) {
  if (!raw || raw.length < 3) return raw;
  const { latestModel } = await import('./agents.js');
  const ac = new AbortController(), timer = setTimeout(() => ac.abort(), limitMs);
  let out = '';
  try {
    const q = query({
      prompt: polishPrompt(raw, ctx),
      options: {
        model: latestModel('haiku') || 'haiku', cwd: os.tmpdir(), pathToClaudeCodeExecutable: CLAUDE_BIN, env: cleanEnv(), abortController: ac,
        systemPrompt: POLISH_SYSTEM, tools: [], allowedTools: [], mcpServers: {}, strictMcpConfig: true, settingSources: [],
        maxTurns: 1, permissionMode: 'default', persistSession: false, thinking: { type: 'disabled' },
        canUseTool: async () => ({ behavior: 'deny', message: 'no tools' }),
      },
    });
    for await (const u of q) if (u.type === 'result' && u.subtype === 'success') out = u.result || '';
  } catch (e) { console.log('Doladenie diktovania zlyhalo:', ac.signal.aborted ? 'timeout' : e.message); return raw; } finally { clearTimeout(timer); }
  return acceptPolish(raw, out);
}
