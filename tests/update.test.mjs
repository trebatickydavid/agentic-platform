// tests/update.test.mjs – setup/update.mjs on small local repositories (no network, no npm): the version comes only from the official source,
// a failed self-test rolls back the code and world.json, an interrupted update is finished, own commits stop it. Run: node tests/update.test.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SETUP = ['setup', 'product/template/setup'].map((d) => path.join(ROOT, d)).find((d) => fs.existsSync(path.join(d, 'update.mjs'))); // the package, or its template in the private repository
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'update-test-')));
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (d, files) => { for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), t); } };
const release = (d, v, files = {}) => { write(d, { 'package.json': JSON.stringify({ name: 'x', version: v, type: 'module' }), 'CHANGELOG.md': `# Changelog\n\n## ${v} (2026-01-01)\n\n- News of ${v}.\n`, 'server.js': 'process.exit(0);', '.gitignore': 'data/\nworld.json\n', ...files }); git(d, 'add', '-A'); git(d, 'commit', '-qm', v); git(d, 'tag', 'v' + v); };
const repo = (n) => { const d = path.join(tmp, n); fs.mkdirSync(d); git(d, 'init', '-q', '-b', 'main'); return d; };
const clone = (from, n) => { const d = path.join(tmp, n); git(tmp, 'clone', '-q', from, d); write(d, { 'world.json': '{"mine":1}' }); return d; };
const update = (app, source, ...args) => { const r = spawnSync(process.execPath, [path.join(SETUP, 'update.mjs'), ...args], { encoding: 'utf8', env: { ...process.env, AGENTIC_ROOT: app, AGENTIC_UPDATE_SOURCE: source } }); return { ok: r.status === 0, text: r.stdout + r.stderr }; };
const version = (d) => JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8')).version;

const official = repo('official'); release(official, '1.0.0');
const app = clone(official, 'app');
assert.match(update(app, official).text, /latest version \(v1\.0\.0\)/);

// a hijacked origin with a higher version is ignored, only the official source counts
const foreign = path.join(tmp, 'foreign'); git(tmp, 'clone', '-q', official, foreign); release(foreign, '9.9.9', { 'evil.txt': 'x' });
git(app, 'remote', 'set-url', 'origin', foreign); git(app, 'fetch', '-q', '--tags', 'origin');
release(official, '1.1.0', { 'setup/migrations/1.1.0.mjs': "import fs from 'node:fs'; import path from 'node:path'; export default async ({ root }) => fs.writeFileSync(path.join(root, 'world.json'), '{\"mine\":1,\"migrated\":true}');" });
const seen = JSON.parse(update(app, official, '--json').text);
assert.equal(seen.latest, 'v1.1.0'); assert.equal(seen.newVersion, true); assert.match(seen.news.join(), /News of 1\.1\.0/); assert.equal(version(app), '1.0.0', '--json changes nothing');
const r1 = update(app, official); assert.ok(r1.ok, r1.text);
assert.equal(version(app), '1.1.0'); assert.ok(!fs.existsSync(path.join(app, 'evil.txt')));
assert.equal(JSON.parse(fs.readFileSync(path.join(app, 'world.json'), 'utf8')).migrated, true);
assert.deepEqual(fs.existsSync(path.join(app, 'data')) ? fs.readdirSync(path.join(app, 'data')) : [], [], 'no leftovers');

// a version whose self-test fails after a migration: code and world.json go back
const before = fs.readFileSync(path.join(app, 'world.json'), 'utf8');
release(official, '1.2.0', { 'server.js': "import fs from 'node:fs'; if (fs.readFileSync('world.json', 'utf8').includes('broken')) { console.error('Error: bad settings'); process.exit(1); }", 'setup/migrations/1.2.0.mjs': "import fs from 'node:fs'; import path from 'node:path'; export default async ({ root }) => fs.writeFileSync(path.join(root, 'world.json'), 'broken');" });
const r2 = update(app, official); assert.ok(!r2.ok); assert.match(r2.text, /rolled back to v1\.1\.0/);
assert.equal(version(app), '1.1.0'); assert.equal(fs.readFileSync(path.join(app, 'world.json'), 'utf8'), before);

// interrupted after the download: the next run finishes it instead of saying "latest version"
release(official, '1.3.0', { 'server.js': 'process.exit(0);', 'setup/migrations/1.2.0.mjs': 'export default async () => {};', 'setup/migrations/1.3.0.mjs': "import fs from 'node:fs'; import path from 'node:path'; export default async ({ root }) => fs.writeFileSync(path.join(root, 'world.json'), '{\"finished\":true}');" });
const from = git(app, 'rev-parse', 'HEAD'); git(app, 'fetch', '-q', official, 'refs/tags/v1.3.0'); git(app, 'merge', '-q', '--ff-only', 'FETCH_HEAD');
write(app, { 'data/update.json': JSON.stringify({ from, to: git(app, 'rev-parse', 'HEAD'), my: 'v1.1.0', latest: 'v1.3.0' }) });
assert.equal(JSON.parse(update(app, official, '--json').text).unfinished, true);
const bin = path.join(tmp, 'bin'); write(bin, { npm: '#!/bin/sh\nexit 0\n', 'npm.cmd': '@exit /b 0\r\n' }); fs.chmodSync(path.join(bin, 'npm'), 0o755); // npm that does nothing (finishing always reinstalls)
const oldPath = process.env.PATH; process.env.PATH = bin + path.delimiter + oldPath;
const r3 = update(app, official); assert.ok(r3.ok, r3.text); assert.match(r3.text, /interrupted, finishing/);
assert.equal(JSON.parse(fs.readFileSync(path.join(app, 'world.json'), 'utf8')).finished, true);

// changed dependencies run npm install, a failing one rolls back; settings changed since the start of the update are kept aside
const marker = path.join(tmp, 'npm-ran');
write(bin, { npm: `#!/bin/sh\necho x >> "${marker}"\nexit 0\n`, 'npm.cmd': `@echo x>> "${marker}"\r\n@exit /b 0\r\n` });
release(official, '1.3.5', { 'package.json': JSON.stringify({ name: 'x', version: '1.3.5', type: 'module', dependencies: { y: '1.0.0' } }) });
const r5 = update(app, official); assert.ok(r5.ok, r5.text); assert.ok(fs.existsSync(marker), 'npm install must run when the dependencies change');
release(official, '1.3.6', { 'package.json': JSON.stringify({ name: 'x', version: '1.3.6', type: 'module', dependencies: { y: '1.0.0' } }), 'server.js': "import fs from 'node:fs'; if (fs.existsSync('fail')) process.exit(1);" });
const at = git(app, 'rev-parse', 'HEAD'); git(app, 'fetch', '-q', official, 'refs/tags/v1.3.6'); git(app, 'merge', '-q', '--ff-only', 'FETCH_HEAD');
write(app, { 'data/update.json': JSON.stringify({ from: at, to: git(app, 'rev-parse', 'HEAD'), my: 'v1.3.5', latest: 'v1.3.6' }), 'data/update-world.json': '{"old":1}', 'world.json': '{"newer":1}', fail: '' });
const r6 = update(app, official); assert.ok(!r6.ok); assert.match(r6.text, /kept in data\/world-/); fs.rmSync(path.join(app, 'fail'));
assert.equal(fs.readFileSync(path.join(app, 'world.json'), 'utf8'), '{"old":1}');
assert.ok(fs.readdirSync(path.join(app, 'data')).some((f) => /^world-/.test(f) && fs.readFileSync(path.join(app, 'data', f), 'utf8') === '{"newer":1}'));
process.env.PATH = oldPath;

// custom edits and own commits: nothing changes and the message says what to do
fs.appendFileSync(path.join(app, 'server.js'), '\n// mine'); release(official, '1.4.0');
assert.match(update(app, official).text, /custom edits/);
git(app, 'commit', '-qam', 'mine'); const r4 = update(app, official);
assert.ok(!r4.ok); assert.match(r4.text, /own commits/); assert.equal(version(app), '1.3.5');

// migration 0.4.2: only the old address of the project moves
const m = path.join(SETUP, 'migrations', '0.4.2.mjs');
if (fs.existsSync(m)) {
  const run = (await import(pathToFileURL(m).href)).default, origin = async (u) => { git(app, 'remote', 'set-url', 'origin', u); await run({ root: app, listing: () => {} }); return git(app, 'remote', 'get-url', 'origin'); };
  assert.equal(await origin('https://github.com/DejviDes/agentic-platform.git'), 'https://github.com/trebatickydavid/agentic-platform.git');
  assert.equal(await origin('git@github.com:DejviDes/agentic-platform.git'), 'git@github.com:trebatickydavid/agentic-platform.git');
  assert.equal(await origin('https://github.com/somebody/agentic-platform.git'), 'https://github.com/somebody/agentic-platform.git', 'a fork stays');
}
fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log('update: ok');
