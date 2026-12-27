// tests/store.test.mjs – state on the disk (server/store.js): kill -9 in the middle of a write leaves a readable file, a failed write leaves the old one,
// a damaged file is moved aside and replaced from the backup and never overwritten by an empty state, delayed saving. Run: node tests/store.test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readJson, saveJson, saver, setStore, writeFile, writeJson } from '../server/store.js';

const HERE = path.dirname(fileURLToPath(import.meta.url)), T = fs.mkdtempSync(path.join(os.tmpdir(), 'store-')), D = path.join(T, 'data'), f = path.join(D, 'state.json');
fs.mkdirSync(path.join(D, 'messages'), { recursive: true });
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms)), read = (x) => fs.readFileSync(x, 'utf8'), problems = [], quiet = console.error; console.error = () => {};
setStore({ data: D, problem: (p) => problems.push(p) });
const posix = process.platform !== 'win32', root = process.getuid?.() === 0;

// ---------- kill -9 while a large file is being written over and over ----------
const big = path.join(D, 'big.json');
const child = `import { writeJson } from ${JSON.stringify(pathToFileURL(path.join(HERE, '..', 'server', 'store.js')).href)};
  const rows = Array.from({ length: 30000 }, (_, i) => ({ id: 'k' + i, title: 'conversation number ' + i })); let n = 0;
  while (true) { writeJson(${JSON.stringify(big)}, { n: ++n, rows, end: n }); if (n === 1) process.stdout.write('go'); }`;
fs.writeFileSync(path.join(T, 'child.mjs'), child);
for (let i = 0; i < 12; i++) {
  const p = spawn(process.execPath, [path.join(T, 'child.mjs')]); let err = ''; p.stderr.on('data', (d) => (err += d));
  await new Promise((ok, no) => { p.stdout.once('data', ok); p.once('exit', () => no(new Error(err))); });
  await wait(3 + i * 5); const gone = new Promise((ok) => p.once('exit', ok)); p.kill('SIGKILL'); await gone;
  const x = JSON.parse(read(big)); assert.equal(x.n, x.end, 'the file is whole'); assert.equal(x.rows.length, 30000);
}

// ---------- writing ----------
writeJson(f, { a: 1 }, { mode: 0o600 }); assert.deepEqual(readJson(f), { a: 1 });
if (posix) { writeJson(f, { a: 2 }); assert.equal(fs.statSync(f).mode & 0o777, 0o600, 'the rights of the file stay'); }
if (posix) { const link = path.join(T, 'link.md'), real = path.join(T, 'real.md'); fs.writeFileSync(real, 'old'); fs.symlinkSync(real, link); writeFile(link, 'new'); assert.ok(fs.lstatSync(link).isSymbolicLink()); assert.equal(read(real), 'new'); }
fs.mkdirSync(f + '.tmp'); assert.throws(() => writeJson(f, { a: 3 })); assert.equal(saveJson(f, { a: 3 }), false); assert.equal(problems.at(-1).kind, 'unsaved');
assert.ok(readJson(f).a < 3, 'a failed write leaves the old state'); fs.rmdirSync(f + '.tmp');

// ---------- reading: missing = new, damaged = aside ----------
assert.deepEqual(readJson(path.join(D, 'none.json'), { fresh: true }), { fresh: true });
const aside = (x) => fs.readdirSync(path.dirname(x)).filter((n) => n.startsWith(path.basename(x) + '.damaged-'));
fs.writeFileSync(f, '{"a": 1, "b": ['); assert.deepEqual(readJson(f, { empty: true }), { empty: true });
assert.equal(aside(f).length, 1); assert.equal(read(path.join(D, aside(f)[0])), '{"a": 1, "b": [', 'nothing is deleted'); assert.ok(!fs.existsSync(f));
writeJson(f, { a: 9 }); assert.equal(aside(f).length, 1, 'the next save does not touch the damaged file');
fs.writeFileSync(f, '[]'); assert.equal(readJson(f, null), null, 'a list instead of an object'); assert.equal(aside(f).length, 2);

// ---------- the backup takes its place, the newest readable one, and is written back at once ----------
const day = (d, rel, text) => { const x = path.join(D, 'backups', d, rel); fs.mkdirSync(path.dirname(x), { recursive: true }); fs.writeFileSync(x, text); };
day('2026-01-01', 'conversations.json', '{"conversations":[{"id":"old"}]}'); day('2026-01-02', 'conversations.json', '{"conversations":[{"id":"good"}]}'); day('2026-01-03', 'conversations.json', '{"conv');
const c = path.join(D, 'conversations.json'); fs.writeFileSync(c, ''); // an empty file, as a power cut leaves it
assert.equal(readJson(c, null, { valid: (v) => Array.isArray(v?.conversations) }).conversations[0].id, 'good'); assert.equal(JSON.parse(read(c)).conversations[0].id, 'good');
assert.equal(problems.at(-1).backup, '2026-01-02');
day('2026-01-02', 'messages/k1.json', '[{"i":0}]'); const m = path.join(D, 'messages', 'k1.json'); fs.writeFileSync(m, 'x'); assert.deepEqual(readJson(m, [], { valid: Array.isArray }), [{ i: 0 }]);
day('2026-01-02', 'wakeups.json', '[1]'); const w = path.join(D, 'wakeups.json'); fs.writeFileSync(w, 'x'); assert.deepEqual(readJson(w, [], { valid: Array.isArray, backup: false }), [], 'old waits are not taken back');

// ---------- cannot be read and cannot be moved: never overwritten ----------
if (posix && !root) {
  const dir = path.join(T, 'locked'), x = path.join(dir, 'x.json'); fs.mkdirSync(dir); fs.writeFileSync(x, '{broken'); fs.chmodSync(dir, 0o500);
  try { assert.deepEqual(readJson(x, {}), {}); assert.throws(() => writeJson(x, {})); } finally { fs.chmodSync(dir, 0o700); }
  assert.equal(read(x), '{broken'); writeJson(x, { ok: 1 }); assert.deepEqual(readJson(x), { ok: 1 }); assert.equal(aside(x).length, 1, 'first aside, then the new state');
}

// ---------- delayed saving ----------
let writes = 0, broken = false; const s = saver(f, () => { if (broken) throw new Error('disk full'); writes++; }, { delay: 40, max: 120, retry: 60 });
for (let i = 0; i < 20; i++) { s.later(); await wait(15); } assert.ok(writes >= 1 && writes <= 6, `a stream of changes is saved on the way, not every time (${writes})`);
await wait(80); const before = writes; broken = true; s.later(); await wait(100); assert.equal(writes, before); broken = false; await wait(120); assert.equal(writes, before + 1, 'a failed write is tried again');
assert.equal(s.waiting(), false); s.later(); assert.equal(s.now(), true); assert.equal(writes, before + 2);

// ---------- no module writes its state past the store ----------
const allowed = { 'store.js': 1, 'agents.js': 1, 'extras.js': 1, 'house.js': 1, 'library.js': 1, 'lock.js': 1, 'mail.js': 2, 'migrate.js': 1, 'sandbox.js': 2, 'sorting.js': 1, 'speak.js': 1, 'task-office.js': 1 }; // new files with a unique name, temporary files, notes with their own rename
const dir = path.join(HERE, '..', 'server');
for (const n of fs.readdirSync(dir).filter((x) => x.endsWith('.js'))) { const k = (read(path.join(dir, n)).match(/\bwriteFileSync\(/g) || []).length; assert.ok(k <= (allowed[n] || 0), `${n}: writeFileSync ${k}×, state belongs into store.js`); }

console.error = quiet; fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log('store: ok');
