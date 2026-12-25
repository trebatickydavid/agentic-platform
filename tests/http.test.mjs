// tests/http.test.mjs – the real server on a free port from a temporary copy (own data/, no lock, no Claude login): requests that used to stop it,
// foreign pages, framing. The running City and its data are never touched. Run: node tests/http.test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'http-test-'))), home = path.join(dir, 'home');
assert.match(fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8'), /initLock\(ROOT, \{[^}]*mode: loadSetting\([^)]*\)\)?\.lock/, 'server.js passes `lock` from world.json to the lock');
for (const f of ['server.js', 'package.json', 'server', 'public/index.html', 'public/app/main.js']) fs.cpSync(path.join(ROOT, f), path.join(dir, f), { recursive: true });
fs.symlinkSync(fs.realpathSync(path.join(ROOT, 'node_modules')), path.join(dir, 'node_modules'), 'junction');
fs.mkdirSync(home);
const port = await new Promise((ok) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
const server = spawn(process.execPath, ['server.js'], { cwd: dir, env: { ...process.env, PORT: String(port), AGENTIC_PLATFORM: 'linux', HOME: home, USERPROFILE: home } });
let log = '', ended = null; server.stdout.on('data', (d) => (log += d)); server.stderr.on('data', (d) => (log += d)); server.on('exit', (c) => (ended = c ?? 'signal'));

// raw HTTP: fetch would normalize the address and refuses to set Host → { status, head, body }
const raw = (text) => new Promise((ok, ko) => {
  const c = net.connect(port, '127.0.0.1', () => c.write(text)); let d = '';
  c.on('data', (x) => (d += x)); c.on('error', ko); c.setTimeout(8000, () => { c.destroy(); ko(new Error('no answer')); });
  c.on('close', () => ok({ status: +(/^HTTP\/1\.1 (\d+)/.exec(d) || [])[1] || 0, head: d.split('\r\n\r\n')[0], body: d.split('\r\n\r\n').slice(1).join('\r\n\r\n') }));
});
const get = (address, headers = {}, method = 'GET') => raw(`${method} ${address} HTTP/1.1\r\n${Object.entries({ Host: `localhost:${port}`, Connection: 'close', ...headers }).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`);

try {
  for (let i = 0; ; i++) { // start
    if (ended != null) throw new Error('the server ended at start: ' + log);
    const r = await get('/').catch(() => null); if (r?.status === 200) break;
    if (i > 150) throw new Error('the server did not start: ' + log);
    await new Promise((r2) => setTimeout(r2, 100));
  }
  // addresses that are not valid URLs used to end the whole process
  for (const a of ['//', '///', '//:x', '/%', '/api/%zz']) {
    const r = await get(a);
    assert.ok([400, 404].includes(r.status), `${a} → ${r.status}`);
    assert.equal((await get('/')).status, 200, `the server must survive ${a}`);
  }
  // only our own page: foreign Host (DNS rebinding) and foreign Origin
  assert.equal((await get('/', { Host: 'evil.example' })).status, 403);
  assert.equal((await get('/api/stop', { Origin: 'https://evil.example', 'Content-Length': 0 }, 'POST')).status, 403);
  // no framing by a foreign page
  const page = await get('/');
  assert.match(page.head, /x-frame-options: SAMEORIGIN/i); assert.match(page.head, /frame-ancestors 'self'/i); assert.match(page.head, /nosniff/i);
  // paths stay inside public/
  for (const a of ['/../server.js', '/..%2fserver.js', '/app/../../package.json']) assert.notEqual((await get(a)).status, 200, a);
  // event stream: a client that disappears does not stop the others
  const c = net.connect(port, '127.0.0.1', () => c.write(`GET /api/events HTTP/1.1\r\nHost: localhost:${port}\r\n\r\n`));
  await new Promise((ok) => c.once('data', ok)); c.destroy();
  await new Promise((r) => setTimeout(r, 200));
  assert.equal((await get('/api/state')).status, 200);
  assert.equal(ended, null, 'the server ended: ' + log);
  assert.equal(JSON.parse((await get('/api/lock/state')).body.replace(/^[0-9a-f]+\r\n|\r\n0\r\n\r\n$/gi, '')).disabled, true, 'no lock outside macOS');
  console.log('http: ok');
} finally { server.kill('SIGKILL'); await new Promise((r) => setTimeout(r, 200)); try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* Windows: a helper process may still hold the folder, the system cleans its temp folder */ } }
process.exit(0);
