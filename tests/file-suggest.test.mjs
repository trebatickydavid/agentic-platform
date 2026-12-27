// tests/file-suggest.test.mjs – the @file menu (server/files.js suggestFiles): fuzzy order, sensitive files, skipped folders, limits, git and walk lists.
// Temp folder, no Claude, no network.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { setFiles, suggestFiles, suggestScore, clearSuggestCache } from '../server/files.js';

const R = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'suggest-test-')));
try {
  const put = (rel, text = 'x') => { const p = path.join(R, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
  const walkDir = path.join(R, 'plain'), gitDir = path.join(R, 'repo');
  setFiles(() => ({ roots: [R], brain: null, sensitive: ['private-notes'] }));
  const files = ['src/app.js', 'src/lib/server.js', 'docs/server-notes.md', 'README.md', '.env', 'src/secret-token.txt', 'private-notes/a.md', 'node_modules/x/index.js', 'data/store.json', 'dist/out.js', '.hidden/h.txt', 'Súbor-č.txt'];

  // score: the name beats the path, subsequence is the last resort
  assert.equal(suggestScore('src/app.js', 'app'), 1);
  assert.equal(suggestScore('src/myapp.js', 'app'), 2);
  assert.equal(suggestScore('app/main.js', 'app'), 3);
  assert.equal(suggestScore('src/server.js', 'svr'), 4);
  assert.equal(suggestScore('src/foo/bar.js', 'sfb'), 5);
  assert.equal(suggestScore('src/app.js', 'zzz'), -1);

  // a plain folder (walk)
  for (const f of files) put('plain/' + f);
  let r = await suggestFiles(walkDir, '');
  assert.ok(r.files.includes('src/app.js') && r.files.includes('README.md'));
  for (const bad of ['.env', 'src/secret-token.txt', 'private-notes/a.md', 'node_modules/x/index.js', 'data/store.json', 'dist/out.js', '.hidden/h.txt']) assert.ok(!r.files.includes(bad), bad);
  assert.equal(r.files[0], 'README.md'); // shallowest first with an empty query
  r = await suggestFiles(walkDir, 'server');
  assert.deepEqual(r.files, ['docs/server-notes.md', 'src/lib/server.js']); // starts with → equal, then shallower/shorter first
  r = await suggestFiles(walkDir, 'SUBOR'); assert.deepEqual(r.files, ['Súbor-č.txt']); // without diacritics, case insensitive
  assert.deepEqual((await suggestFiles(walkDir, 'zzzz')).files, []);

  // limit of results and of the walk
  for (let i = 0; i < 70; i++) put(`many/f${String(i).padStart(2, '0')}.txt`);
  clearSuggestCache();
  r = await suggestFiles(path.join(R, 'many'), '');
  assert.equal(r.files.length, 50); assert.equal(r.total, 70);
  put('deep/1/2/3/4/5/6/7/too-deep.txt'); put('deep/1/2/3/4/5/ok.txt');
  r = await suggestFiles(path.join(R, 'deep'), '');
  assert.ok(r.files.includes('1/2/3/4/5/ok.txt') && !r.files.some((f) => f.includes('too-deep')));

  // the folder of the conversation is itself an allowed root (a floor = a building root, the Control center)
  assert.ok((await suggestFiles(R, 'readme')).files.includes('plain/README.md'));

  // a git repository: tracked + untracked, ignored ones are left out
  put('repo/.gitignore', 'ignored.txt\n'); put('repo/a.txt'); put('repo/ignored.txt'); put('repo/sub/b.txt'); put('repo/.env');
  const git = (...a) => execFileSync('git', a, { cwd: gitDir, stdio: 'ignore' });
  git('init', '-q'); git('add', 'a.txt');
  clearSuggestCache();
  r = await suggestFiles(gitDir, '');
  assert.ok(r.files.includes('a.txt') && r.files.includes('sub/b.txt') && r.files.includes('.gitignore'));
  assert.ok(!r.files.includes('ignored.txt') && !r.files.includes('.env'));

  // outside the roots, a file instead of a folder, missing, no base
  await assert.rejects(() => suggestFiles('/srv/x/outside', ''), (e) => e.code === 404 || e.code === 403);
  await assert.rejects(() => suggestFiles(os.tmpdir(), ''), (e) => e.code === 403);
  await assert.rejects(() => suggestFiles(path.join(walkDir, 'README.md'), ''), (e) => e.code === 404);
  await assert.rejects(() => suggestFiles('', ''), (e) => e.code === 400);
  console.log('file-suggest: ok');
} finally { fs.rmSync(R, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
