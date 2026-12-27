// tests/wakeups.test.mjs – wake_when (server/wakeups.js) with a real process: while it runs nobody is woken, after its end the agent is, also with a name
// that is not a valid regular expression and with a pattern that is one; without pgrep nothing is announced as finished; a wait is dropped only after
// the agent really got its turn. No Claude, a temporary folder.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { init, pending, processRuns, register, tickNow } from '../server/wakeups.js';

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'wakeups-')), woken = [], id = Math.random().toString(36).slice(2), file = path.join(T, 'wakeups.json'); let answer = async () => {};
const waits = () => JSON.parse(fs.readFileSync(file, 'utf8')), warn = console.warn; console.warn = () => {};
init({ data: T, exists: () => true, wake: async (w, reason) => { await answer(w, reason); woken.push([w.message, reason]); }, failed: (w) => woken.push([w.message, 'given up']) });
const has = spawnSync('pgrep', ['-f', 'x'.repeat(40)]).status === 1;
if (has) {
  const job = (name) => new Promise((ok) => { const p = spawn(process.execPath, ['-e', 'console.log(1); setInterval(() => {}, 1000)', name], { stdio: ['ignore', 'pipe', 'ignore'] }); p.stdout.once('data', () => ok(p)); }), end = (p) => new Promise((ok) => { p.once('exit', ok); p.kill('SIGKILL'); });
  for (let i = 0; i < 10; i++) assert.equal(await processRuns(`nothing-${id} (${i}).mp4`), false, 'nobody finds itself or the other search');
  const a = await job(`video ${id} (1).mp4`), b = await job(`render-${id}-final`);
  register({ conv: 'k', process: `video ${id} (1).mp4`, message: 'text' }); register({ conv: 'k', process: `render-${id}.*final`, message: 'regex' }); register({ conv: 'k', process: `video ${id} (1`, message: 'half' });
  await tickNow(); await tickNow(); assert.deepEqual(woken, [], 'both jobs run'); assert.equal(pending(), 3);
  await end(a); await tickNow(); assert.deepEqual(woken.sort(), [['half', 'done'], ['text', 'done']]); await end(b); await tickNow(); assert.equal(woken.length, 3); assert.equal(pending(), 0); assert.deepEqual(waits(), []);
}
// no pgrep (Windows, a slim container): not known = not finished, only the time limit wakes
woken.length = 0; const PATH = process.env.PATH; process.env.PATH = T; register({ conv: 'k', process: `whatever-${id}`, message: 'unknown' }); await tickNow(); await tickNow(); assert.deepEqual(woken, []);
const now = Date.now; Date.now = () => now() + 7 * 3600e3; await tickNow(); assert.deepEqual(woken, [['unknown', 'timeout']]); Date.now = now; process.env.PATH = PATH;
// not now: asked again at every check, the wait stays on the disk; an error: again later, given up after several attempts
woken.length = 0; fs.writeFileSync(path.join(T, 'out.txt'), 'x'); register({ conv: 'k', file: path.join(T, 'out.txt'), message: 'file' });
answer = async () => { throw Object.assign(new Error('later'), { postponed: true }); }; for (let i = 0; i < 9; i++) await tickNow(); assert.equal(pending(), 1); assert.equal(waits()[0].reason, 'done');
answer = async () => {}; await tickNow(); assert.deepEqual(woken, [['file', 'done']]);
woken.length = 0; register({ conv: 'k', file: path.join(T, 'out.txt'), message: 'fails' }); answer = async () => { throw new Error('no'); }; let hours = 0; Date.now = () => now() + hours * 600e3; for (let i = 0; i < 9; i++) { hours++; await tickNow(); } Date.now = now; assert.deepEqual(woken, [['fails', 'given up']]); assert.equal(pending(), 0);
console.warn = warn; fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log(`wakeups: ok${has ? '' : ' (without pgrep)'}`);
process.exit(0);
