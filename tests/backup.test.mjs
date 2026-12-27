// tests/backup.test.mjs – daily copy of data/ and its restore (server/backup.js, scripts/restore.mjs): what is copied and what never, 7 days, a damaged
// file does not replace its good copy, restore puts today's state aside and refuses while the server runs. Fixed days, a temporary folder.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { backup, backups, restore, serverRunning } from '../server/backup.js';

const HERE = path.dirname(fileURLToPath(import.meta.url)), T = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-')), D = path.join(T, 'data'), B = path.join(D, 'backups');
const put = (rel, v, o) => { const f = path.join(D, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v), o); }, get = (rel) => JSON.parse(fs.readFileSync(path.join(D, rel), 'utf8'));
const at = (day) => new Date(day + 'T12:00:00'), has = (day, rel) => fs.existsSync(path.join(B, day, rel));
put('conversations.json', { conversations: [{ id: 'k1' }] }); put('messages/k1.json', [{ i: 0, text: 'one' }]); put('permissions.json', { x: ['Edit'] }); put('scribe.jsonl', '{"a":1}\n'); put('postman.json', {}, { mode: 0o600 });
for (const f of ['lock.json', 'devices.json', 'notch.json', 'wakeups.json', 'restart.json', 'crashes.json']) put(f, {}); put('test-key', 'k'); put('images/a.png', 'png'); put('attachments/2026-01-01/a.pdf', 'pdf'); put('conversations.json.tmp', '{'); put('usage.json.damaged-2026', '{');

const r = await backup({ data: D, now: at('2026-01-01') });
assert.deepEqual([r.day, r.files, r.damaged], ['2026-01-01', 5, []]); assert.deepEqual(await backup({ data: D, now: at('2026-01-01') }), { day: '2026-01-01', exists: true }, 'once a day');
for (const f of ['conversations.json', 'messages/k1.json', 'permissions.json', 'scribe.jsonl', 'postman.json']) assert.ok(has('2026-01-01', f), f);
for (const f of ['lock.json', 'devices.json', 'notch.json', 'test-key', 'wakeups.json', 'restart.json', 'crashes.json', 'images', 'attachments', 'conversations.json.tmp', 'backups']) assert.ok(!has('2026-01-01', f), `${f} must not be in the backup`);
if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(B, '2026-01-01', 'postman.json')).mode & 0o777, 0o600);

// a damaged file: the backup keeps its last good copy and says so; an interrupted backup is no backup
put('messages/k1.json', '[{"i":0,'); put('conversations.json', { conversations: [{ id: 'k1' }, { id: 'k2' }] }); fs.mkdirSync(path.join(B, '.2026-01-02.partial')); const told = [];
const r2 = await backup({ data: D, now: at('2026-01-02'), problem: (p) => told.push(p) });
assert.deepEqual(r2.damaged, ['messages/k1.json']); assert.equal(told[0].file, 'messages/k1.json'); assert.equal(JSON.parse(fs.readFileSync(path.join(B, '2026-01-02', 'messages/k1.json'), 'utf8'))[0].text, 'one');
assert.deepEqual(fs.readdirSync(B).sort(), ['2026-01-01', '2026-01-02']);

// 7 days
for (let i = 3; i <= 9; i++) await backup({ data: D, now: at(`2026-01-0${i}`) });
assert.deepEqual(backups(D).map((b) => b.name), ['09', '08', '07', '06', '05', '04', '03'].map((x) => '2026-01-' + x));

// restore through the command, in a copy with its own data/
for (const f of ['server', 'scripts', 'package.json']) fs.cpSync(path.join(HERE, '..', f), path.join(T, f), { recursive: true });
const port = await new Promise((ok) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
const run = (...a) => { const x = spawnSync(process.execPath, ['scripts/restore.mjs', ...a], { cwd: T, encoding: 'utf8', env: { ...process.env, HOME: T, USERPROFILE: T, PORT: String(port), AGENTIC_LANG: 'en' } }); return { code: x.status, out: x.stdout + x.stderr }; };
put('conversations.json', { conversations: [{ id: 'k3' }] }); put('messages/k3.json', [{ i: 0, text: 'three' }]); put('wakeups.json', [1]);
assert.match(run().out, /2026-01-09/); assert.equal(run('2020-01-01').code, 1);
const server = net.createServer().listen(port, '127.0.0.1'); await new Promise((ok) => server.once('listening', ok)); // something listens where the server does
assert.match(await serverRunning(D, port), /port/); const no = run('2026-01-09'); assert.equal(no.code, 1); assert.match(no.out, /server is running/i); assert.equal(get('conversations.json').conversations[0].id, 'k3', 'nothing changed');
await new Promise((ok) => server.close(ok));
const yes = run('2026-01-09'); assert.equal(yes.code, 0, yes.out); assert.equal(get('conversations.json').conversations.length, 2); assert.equal(get('messages/k1.json')[0].text, 'one'); assert.ok(!fs.existsSync(path.join(D, 'wakeups.json')), 'waits of the newer state are gone');
const aside = backups(D).find((b) => b.name.startsWith('before-restore-')).name; assert.ok(yes.out.includes(aside)); assert.ok(fs.existsSync(path.join(D, 'lock.json')), 'keys stay');
assert.equal(run(aside).code, 0); assert.equal(get('conversations.json').conversations[0].id, 'k3', 'and back'); assert.equal(get('messages/k3.json')[0].text, 'three');
// a damaged backup changes nothing
fs.writeFileSync(path.join(B, '2026-01-08', 'conversations.json'), '{'); assert.throws(() => restore({ data: D, name: '2026-01-08' }), /damaged/); assert.equal(get('conversations.json').conversations[0].id, 'k3');
await backup({ data: D, now: at('2026-01-20') }); assert.ok(backups(D).some((b) => b.name === aside), 'the state put aside is never deleted by itself');
fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log('backup: ok');
