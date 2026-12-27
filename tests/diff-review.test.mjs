// tests/diff-review.test.mjs – Changes in the chat (server/diff-review.js + git-changes.js): a throwaway git repository in the temp
// folder; changed, new, binary and very large files, the floor subfolder limit, secret paths, paths outside the folder, and "since the conversation".
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { reviewState, reviewDiff } from '../server/diff-review.js';
import { changes } from '../server/git-changes.js';

const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'diff-review-')));
const g = (...a) => execFileSync('git', a, { cwd: root, env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' } }).toString().trim();
const w = (f, t) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), t); };
try {
  g('init', '-q', '-b', 'main');
  w('floor/a.txt', 'one\ntwo\nthree\n'); w('floor/secret/key.txt', 'k\n'); w('other/b.txt', 'b\n'); w('floor/gone.txt', 'x\n');
  g('add', '-A'); g('commit', '-q', '-m', 'start');
  const base = g('rev-parse', 'HEAD');
  w('floor/c.txt', 'c1\n'); g('add', '-A'); g('commit', '-q', '-m', 'during the conversation');
  w('floor/a.txt', 'one\nTWO\nthree\nfour\n'); w('floor/new.md', 'hello\nworld\n'); w('floor/img.bin', Buffer.from([1, 0, 2, 0]));
  w('floor/secret/key.txt', 'changed\n'); w('other/b.txt', 'changed\n'); fs.unlinkSync(path.join(root, 'floor/gone.txt'));
  const dir = path.join(root, 'floor');
  const isSecret = (abs) => abs.startsWith(path.join(root, 'floor/secret'));

  // uncommitted only, limited to the floor folder, secret path hidden, paths relative to the folder
  const s = await reviewState(dir, { isSecret });
  assert.equal(s.repo, true); assert.equal(s.since, false); assert.equal(s.scope, 'all');
  assert.deepEqual(s.files.map((f) => f.file), ['a.txt', 'gone.txt', 'img.bin', 'new.md']);
  const a = s.files.find((f) => f.file === 'a.txt');
  assert.equal(a.status, 'zmenený'); assert.equal(a.plus, 2); assert.equal(a.minus, 1);
  assert.equal(s.files.find((f) => f.file === 'new.md').plus, 2);
  assert.equal(s.files.find((f) => f.file === 'gone.txt').status, 'zmazaný');

  // diff of a changed file without headers; a new file as added lines; binary only flagged
  const d = await reviewDiff(dir, 'a.txt', { isSecret });
  assert.equal(d.binary, false); assert.match(d.diff, /^@@ /); assert.match(d.diff, /^-two$/m); assert.match(d.diff, /^\+TWO$/m); assert.doesNotMatch(d.diff, /^(diff --git|\+\+\+ |--- )/m);
  const n = await reviewDiff(dir, 'new.md', { isSecret });
  assert.equal(n.diff, '@@ -0,0 +1,2 @@\n+hello\n+world');
  assert.equal((await reviewDiff(dir, 'img.bin', { isSecret })).binary, true);

  // never outside the list: secret file, a file of another folder, .., absolute paths
  for (const f of ['secret/key.txt', '../other/b.txt', path.join(root, 'other/b.txt'), 'c.txt', '']) await assert.rejects(reviewDiff(dir, f, { isSecret }));

  // since the conversation: the commit made after baseHead counts too
  const c = await reviewState(dir, { isSecret, baseHead: base, scope: 'conv' });
  assert.equal(c.since, true); assert.equal(c.scope, 'conv');
  assert.deepEqual(c.files.map((f) => f.file), ['a.txt', 'c.txt', 'gone.txt', 'img.bin', 'new.md']);
  assert.match((await reviewDiff(dir, 'c.txt', { isSecret, baseHead: base, scope: 'conv' })).diff, /^\+c1$/m);
  // unknown base: falls back to uncommitted
  const u = await reviewState(dir, { isSecret, baseHead: '0'.repeat(40), scope: 'conv' });
  assert.equal(u.since, false); assert.equal(u.scope, 'all');

  // the whole repository (control center): both folders, renames still parsed
  assert.ok((await changes(root)).some((z) => z.s === 'other/b.txt'));

  // a large new file (a video) is in the list and its diff says binary, but nobody opens it: reading it whole used to stop the server
  w('floor/video.mp4', ''); fs.truncateSync(path.join(root, 'floor/video.mp4'), 300e6);
  const opened = [], reading = [[fs, 'readFileSync'], [fs, 'openSync'], [fs, 'createReadStream'], [fs.promises, 'readFile'], [fs.promises, 'open']].map(([o, k]) => [o, k, o[k]]);
  for (const [o, k, f] of reading) o[k] = (p, ...a) => { opened.push(path.basename(String(p))); return f(p, ...a); };
  const t0 = performance.now(), v = (await reviewState(dir, { isSecret })).files.find((f) => f.file === 'video.mp4');
  assert.deepEqual(v, { file: 'video.mp4', status: 'nový', plus: null, minus: 0 });
  assert.deepEqual(await reviewDiff(dir, 'video.mp4', { isSecret }), { file: 'video.mp4', binary: true, diff: '', cut: false });
  assert.ok(performance.now() - t0 < 3000, 'the large file does not hold the list');
  for (const [o, k, f] of reading) o[k] = f;
  assert.ok(opened.includes('new.md'), 'the watch sees what is read: ' + opened); assert.ok(!opened.includes('video.mp4'), 'the large file was opened');
  // a new link to a folder is not a regular file
  if (process.platform !== 'win32') {
    fs.symlinkSync(path.join(root, 'other'), path.join(root, 'floor/link'));
    assert.equal((await reviewState(dir, { isSecret })).files.find((f) => f.file === 'link').plus, null); assert.equal((await reviewDiff(dir, 'link', { isSecret })).binary, true);
  }

  // not a repository
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'diff-review-plain-'));
  assert.deepEqual(await reviewState(plain), { repo: false, files: [] });
  fs.rmSync(plain, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  console.log('diff-review: ok');
} finally {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
