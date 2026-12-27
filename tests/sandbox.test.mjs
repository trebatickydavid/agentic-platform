// tests/sandbox.test.mjs – the Sandbox of Learn lessons (server/sandbox.js + build-world.js + agents.js floorDefaults): created on request
// with sample files and a git commit, a floor of the first building (lowest, never archived), reset only when the marker is there,
// a foreign folder of the same name is never touched. Everything in a temp folder (AGENTIC_SANDBOX_ROOT).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'sandbox-')));
process.env.AGENTIC_SANDBOX_ROOT = path.join(tmp, 'Agentic Platform');
process.env.AGENTIC_LANG = 'en';
const sb = await import('../server/sandbox.js');
const { buildWorld } = await import('../server/build-world.js');
const { floorDefaults } = await import('../server/agents.js');
try {
  assert.equal(sb.status().exists, false);
  assert.equal(sb.status().name, 'Sandbox');

  const s = sb.create();
  assert.equal(s.exists, true);
  for (const f of ['README.md', 'greet.js', 'shopping.md', 'CLAUDE.md', '.agentic-sandbox']) assert.ok(fs.existsSync(path.join(s.path, f)), f);
  assert.match(fs.readFileSync(path.join(s.path, 'greet.js'), 'utf8'), /nmae/); // the small bug the live lesson fixes
  if (s.git) assert.ok(fs.existsSync(path.join(s.path, '.git')));

  // a floor in the first building without subject codes, lowest, not archived even when old
  const projects = path.join(tmp, 'projects'); fs.mkdirSync(path.join(projects, 'alpha'), { recursive: true });
  const ws = path.join(tmp, 'world.json');
  fs.writeFileSync(ws, JSON.stringify({ buildings: { study: { title: 'Study', root: path.join(tmp, 'study'), subjectCode: true }, work: { title: 'Work', root: projects, archive: true } }, controlCenter: false }));
  const w = buildWorld({ fileSettings: ws, now: Date.parse('2030-01-01T12:00:00Z') });
  const b = w.buildings.find((x) => x.key === 'work');
  const p = b.floors.find((x) => x.sandbox);
  assert.ok(p, 'sandbox floor in the tower');
  assert.equal(p.path, s.path);
  assert.equal(p.order, -1);
  assert.ok(!b.archive.some((x) => x.sandbox));
  const d = floorDefaults(p);
  assert.equal(d.effort, 'low'); assert.equal(d.mode, 'default'); assert.match(d.model, /haiku/);

  // reset: a changed file comes back, a new file is gone
  fs.writeFileSync(path.join(s.path, 'greet.js'), 'changed\n'); fs.writeFileSync(path.join(s.path, 'extra.txt'), 'x');
  sb.reset();
  assert.match(fs.readFileSync(path.join(s.path, 'greet.js'), 'utf8'), /nmae/);
  assert.ok(!fs.existsSync(path.join(s.path, 'extra.txt')));

  // remove, then a foreign folder of the same name is never touched
  sb.remove();
  assert.ok(!fs.existsSync(s.path));
  fs.mkdirSync(s.path, { recursive: true }); fs.writeFileSync(path.join(s.path, 'mine.txt'), 'mine');
  assert.throws(() => sb.create(), /not a sandbox/);
  assert.throws(() => sb.reset(), /not a sandbox/);
  sb.remove();
  assert.ok(fs.existsSync(path.join(s.path, 'mine.txt')));
  assert.ok(!buildWorld({ fileSettings: ws }).buildings.flatMap((x) => x.floors).some((x) => x.sandbox));
  console.log('sandbox: ok');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
