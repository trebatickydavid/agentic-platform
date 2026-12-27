// tests/dictation.test.mjs – the dictation process (server/extras.js): a process that fails in any way is thrown away and the next attempt works,
// a write to a dead process does not stop the server, a character split between two chunks arrives whole. A stand-in Node script instead of
// uv and Whisper, without polishing (no Claude, no network). Run: node tests/dictation.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'dictation-'))), script = path.join(dir, 'whisper.mjs'), pids = path.join(dir, 'pids');
process.env.AGENTIC_LANG = 'en';
process.env.PATH = dir; // agents.js looks for `claude` when it is imported: here it finds nothing, so nothing of it runs
const { setTranscription, transcription, prepareTranscription, stopTranscription } = await import('../server/extras.js');

// the protocol of scripts/transcribe-server.py, recordings one after another; the text = the content of the recording
fs.writeFileSync(script, `import fs from 'node:fs';
import readline from 'node:readline';
const [mode, pids] = process.argv.slice(2), wait = (ms) => new Promise((ok) => setTimeout(ok, ms)), send = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
fs.appendFileSync(pids, process.pid + ' ');
if (mode === 'silent') { process.on('SIGTERM', () => setTimeout(() => process.exit(7), 400)); await wait(60000); }
if (mode === 'download') for (let i = 0; i < 16; i++) { process.stderr.write('\\r' + i + ' MB'); await wait(100); }
if (mode === 'deaf') { fs.closeSync(0); send({ ready: true, ms: 1 }); await wait(60000); }
send({ ready: true, ms: 1 });
for await (const row of readline.createInterface({ input: process.stdin })) {
  const { id, file } = JSON.parse(row), text = fs.readFileSync(file, 'utf8');
  if (mode === 'crash') process.exit(3);
  if (mode === 'hang') await wait(60000);
  if (mode === 'slow') await wait(300);
  if (mode !== 'bytes') { send({ id, text, ms: 1 }); continue; }
  for (const b of Buffer.from(JSON.stringify({ id, text, ms: 1 }) + '\\n')) { process.stdout.write(Buffer.from([b])); await wait(2); }
}
`);
const use = (mode, limits = {}) => setTranscription({ command: process.execPath, args: [script, mode, pids], readyMs: 15000, jobMs: 15000, ...limits });
const say = async (text) => (await transcription(Buffer.from(text), 'webm', { polish: false })).text;
const started = () => fs.readFileSync(pids, 'utf8').trim().split(' ').map(Number);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const gone = async (pid, why) => { for (let i = 0; alive(pid); i++) { assert.ok(i < 100, why); await new Promise((ok) => setTimeout(ok, 50)); } };
const next = async (after) => { use('ok'); assert.equal(await say('Ďalší pokus'), 'Ďalší pokus', 'the next attempt after ' + after); stopTranscription(); };

try {
  // the command does not exist (uv is not installed), then it does
  setTranscription({ command: path.join(dir, 'missing'), args: [] });
  await assert.rejects(say('x'), /cannot be started.*ENOENT/);
  await assert.rejects(prepareTranscription(), /cannot be started.*ENOENT/);
  await next('a missing command');

  // it does not report in time: whoever waits gets the error, the process ends; its late exit does not touch the new one, which is just working
  use('silent', { readyMs: 700 });
  await Promise.all([assert.rejects(prepareTranscription(), /did not load/), assert.rejects(say('x'), /did not load/)]);
  const silent = started().at(-1); use('slow');
  assert.equal(await say('Nový proces'), 'Nový proces', 'the next attempt after a silent process');
  const fresh = started().at(-1); await gone(silent, 'the silent process was ended');
  assert.equal(await say('Ešte raz'), 'Ešte raz'); assert.equal(started().at(-1), fresh, 'the new process survived the exit of the old one');
  stopTranscription();

  // the first use downloads the model and reports progress on stderr: the limit counts only the silence
  use('download', { readyMs: 1200 });
  assert.equal(await say('Po stiahnutí'), 'Po stiahnutí', 'a start with progress may take longer than the limit'); stopTranscription();

  // it ends in the middle of a transcription: every waiting recording gets the error
  use('crash');
  await Promise.all([assert.rejects(say('x'), /exited/), assert.rejects(say('y'), /exited/)]);
  await next('a crash');

  // it does not read any more (a write ends with EPIPE): an error for the caller, not for the whole server
  if (process.platform !== 'win32') { // on Windows a write into such a pipe does not fail, the time limit ends it (below)
    use('deaf');
    await assert.rejects(say('x'), /exited/);
    await gone(started().at(-1), 'the deaf process was ended'); await next('a closed stdin');
  }

  // one recording over the limit = a stuck process
  use('hang', { jobMs: 400 });
  await assert.rejects(say('x'), /transcription took/);
  await gone(started().at(-1), 'the stuck process was ended'); await next('a stuck transcription');

  // recordings that only wait for their turn are not stuck (4 × 300 ms) and each gets its own text
  use('slow', { jobMs: 900 });
  assert.deepEqual(await Promise.all(['prvá', 'druhá', 'tretia', 'štvrtá'].map(say)), ['prvá', 'druhá', 'tretia', 'štvrtá']);
  stopTranscription();

  // the answer comes byte by byte
  use('bytes');
  assert.equal(await say('Žltý kôň číta ďalšie správy 🐎'), 'Žltý kôň číta ďalšie správy 🐎');
  const last = started().at(-1); stopTranscription(); await gone(last, 'stopTranscription ends the process');
  console.log('dictation: ok');
} finally { stopTranscription(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
process.exit(0);
