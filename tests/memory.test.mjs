// tests/memory.test.mjs – Instructions & memory of a floor (server/memory.js): folder encoding, reading, deleting, path protection,
// the CLAUDE.md chain with @imports and the preview allow-list. Temp HOME, fixed dates, no Claude, no network.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setHome, encodeProject, memoryDir, listMemory, deleteMemory, readMemory, instructionChain, previewAllowed, parseMemory, floorMemory } from '../server/memory.js';

const H = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'memory-test-')));
setHome(H);
try {
  // encoding as in ~/.claude/projects: everything other than [A-Za-z0-9] → '-'
  assert.equal(encodeProject('/srv/x/Dev/_sandbox/city-test'), '-srv-x-Dev--sandbox-city-test');
  assert.equal(encodeProject('/srv/x/Work/Záhrada Lipa'), '-srv-x-Work-Z-hrada-Lipa');
  assert.equal(encodeProject('/srv/x/Work/Záhrada Lipa'.normalize('NFD')), '-srv-x-Work-Za-hrada-Lipa');

  const proj = path.join(H, 'Dev', 'Záhrada app'); fs.mkdirSync(proj, { recursive: true });
  assert.equal(memoryDir(proj), null); // no memory yet
  assert.deepEqual(floorMemory({ path: proj }).memory, { dir: null, items: [] });
  assert.deepEqual(floorMemory({ virtual: true }), { available: false }); // virtual floor without a folder
  const mem = path.join(H, '.claude', 'projects', encodeProject(proj.normalize('NFD')), 'memory'); fs.mkdirSync(mem, { recursive: true });
  assert.equal(memoryDir(proj), mem); // an NFD folder name is found for an NFC path

  const put = (f, text, day) => { const p = path.join(mem, f); fs.writeFileSync(p, text); const d = new Date(`2026-11-${day}T12:00:00`); fs.utimesSync(p, d, d); return p; };
  put('a.md', '---\nname: rule-a\ndescription: First fact\nmetadata:\n  type: feedback\n---\n\nFirst fact body.\n**Why:** because.\n', 10);
  put('b.md', '---\nname: b\ndescription: "Quoted"\ntype: project\n---\nBody B\n', 12);
  put('MEMORY.md', '- [A](a.md) — first\n- [B](b.md) — second\n', 12);
  const outside = path.join(H, 'secret.md'); fs.writeFileSync(outside, 'secret');
  fs.symlinkSync(outside, path.join(mem, 'link.md'));

  const l = listMemory(proj);
  assert.deepEqual(l.items.map((x) => [x.file, x.name, x.description, x.type, x.inIndex]), [['b.md', 'b', 'Quoted', 'project', true], ['a.md', 'rule-a', 'First fact', 'feedback', true]]); // newest first, symlink skipped
  assert.equal(l.items[1].changed, new Date('2026-11-10T12:00:00').getTime());
  assert.equal(readMemory(proj, 'a.md').body, 'First fact body.\n**Why:** because.');
  assert.equal(parseMemory('no frontmatter').body, 'no frontmatter');

  // path protection: only plain .md names in the memory folder, no symlinks, no index
  for (const bad of ['../secret.md', '../../secret.md', '/etc/passwd', 'MEMORY.md', 'link.md', '.hidden.md', 'a.txt', 'x/../a.md', '']) {
    assert.throws(() => deleteMemory(proj, bad), (e) => [400, 403, 404].includes(e.code), bad);
  }
  assert.ok(fs.existsSync(outside) && fs.existsSync(path.join(mem, 'link.md')));

  // delete: the file and its line in MEMORY.md
  assert.deepEqual(deleteMemory(proj, 'a.md'), { ok: true, file: 'a.md', indexRows: 1 });
  assert.ok(!fs.existsSync(path.join(mem, 'a.md')));
  assert.equal(fs.readFileSync(path.join(mem, 'MEMORY.md'), 'utf8'), '- [B](b.md) — second\n');
  assert.throws(() => deleteMemory(proj, 'a.md'), (e) => e.code === 404);

  // preview allow-list: user CLAUDE.md, rules and memory files only (lexically and after realpath)
  fs.writeFileSync(path.join(H, '.claude', 'CLAUDE.md'), 'User rules. See @~/notes/extra.md and `@not/this.md`.\n```\n@nor/this.md\n```\n');
  fs.writeFileSync(path.join(H, '.claude', 'settings.json'), '{}');
  assert.equal(previewAllowed(path.join(H, '.claude', 'CLAUDE.md')), true);
  assert.equal(previewAllowed(path.join(mem, 'b.md')), true);
  assert.equal(previewAllowed(path.join(mem, 'link.md')), false); // symlink out of ~/.claude
  assert.equal(previewAllowed(path.join(H, '.claude', 'settings.json')), false);
  assert.equal(previewAllowed(path.join(mem, '..', '..', '..', 'settings.json')), false);
  assert.equal(previewAllowed(outside), false);

  // instruction chain: user, then folders from the root down, local, imports (relative and ~/), cycles once, code ignored
  fs.mkdirSync(path.join(H, 'notes'), { recursive: true });
  fs.writeFileSync(path.join(H, 'notes', 'extra.md'), 'extra, back to @~/.claude/CLAUDE.md');
  fs.writeFileSync(path.join(H, 'Dev', 'CLAUDE.md'), 'dev, ask @someone about it');
  fs.writeFileSync(path.join(proj, 'CLAUDE.md'), 'project\n@./docs/stav.md');
  fs.mkdirSync(path.join(proj, 'docs')); fs.writeFileSync(path.join(proj, 'docs', 'stav.md'), 'state');
  fs.writeFileSync(path.join(proj, 'CLAUDE.local.md'), 'local');
  const ch = instructionChain(proj).filter((x) => x.path.startsWith(H)).map((x) => [x.kind, path.relative(H, x.path).split(path.sep).join('/'), x.depth]);
  assert.deepEqual(ch, [
    ['user', '.claude/CLAUDE.md', 0], ['import', 'notes/extra.md', 1],
    ['project', 'Dev/CLAUDE.md', 0],
    ['project', 'Dev/Záhrada app/CLAUDE.md', 0], ['import', 'Dev/Záhrada app/docs/stav.md', 1],
    ['local', 'Dev/Záhrada app/CLAUDE.local.md', 0],
  ]);
} finally {
  fs.rmSync(H, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log('memory ok');
