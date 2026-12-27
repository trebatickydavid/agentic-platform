// tests/worktrees.test.mjs – own working copy of a parallel conversation (server/worktrees.js): a throwaway git repository in the temp folder;
// creation (also for a floor that is a subfolder), write in the copy, merge without a conflict, a conflict leaves everything as it was,
// a secret file is not committed, discard, safe release and orphan listing. No real paths, no dates.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createWorktree, mergeWorktree, removeWorktree, worktreeState, releaseIfSafe, orphanWorktrees } from '../server/worktrees.js';

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'worktrees-')));
const repo = path.join(tmp, 'proj'), copies = path.join(tmp, 'copies');
const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' };
const g = (cwd, ...a) => execFileSync('git', a, { cwd, env }).toString().trim();
const w = (root, f, t) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), t); };
const branches = () => g(repo, 'branch', '--list', 'agentic/*');
try {
  fs.mkdirSync(repo); g(repo, 'init', '-q', '-b', 'main'); g(repo, 'config', 'core.autocrlf', 'false'); g(repo, 'config', 'user.name', 't'); g(repo, 'config', 'user.email', 't@x'); // Git for Windows would turn \n into \r\n
  w(repo, 'floor/a.txt', 'one\ntwo\n'); w(repo, 'floor/b.txt', 'b\n'); g(repo, 'add', '-A'); g(repo, 'commit', '-q', '-m', 'start');
  const floor = path.join(repo, 'floor');

  // creation: the copy is outside the repo, the cwd keeps the floor's subfolder, base = HEAD
  const c1 = await createWorktree(floor, { id: 'conv-aaaa-1111', root: copies });
  assert.equal(c1.branch, 'agentic/convaaaa1111', 'the whole id: conversations started within a moment differ only at its end'); assert.equal(c1.base, g(repo, 'rev-parse', 'HEAD')); assert.equal(c1.baseBranch, 'main');
  assert.ok(!c1.path.startsWith(repo + path.sep)); assert.equal(c1.cwd, path.join(c1.path, 'floor')); assert.ok(fs.existsSync(path.join(c1.cwd, 'a.txt')));
  assert.equal((await worktreeState(c1)).dirty, 0);

  // write in the copy, the main folder stays untouched; merge commits it and merges with --no-ff
  w(c1.cwd, 'a.txt', 'one\ntwo\nthree\n'); w(c1.cwd, 'new.txt', 'n\n');
  assert.equal(fs.readFileSync(path.join(floor, 'a.txt'), 'utf8'), 'one\ntwo\n'); assert.ok(!fs.existsSync(path.join(floor, 'new.txt')));
  assert.equal((await worktreeState(c1)).dirty, 2);
  const m = await mergeWorktree(c1, { message: 'copy work' });
  assert.equal(m.merged, true); assert.equal(m.committed, true); assert.equal(m.commits, 1);
  assert.equal(fs.readFileSync(path.join(floor, 'a.txt'), 'utf8'), 'one\ntwo\nthree\n'); assert.ok(fs.existsSync(path.join(floor, 'new.txt')));
  assert.equal(g(repo, 'log', '-1', '--format=%P').split(' ').length, 2, 'merge commit with two parents');
  assert.ok(fs.existsSync(c1.path), 'the copy stays after the merge (the session resumes in it)');
  assert.equal((await mergeWorktree(c1)).merged, false, 'second merge: nothing new');

  // a conflict: nothing changes, no merge in progress, the copy keeps its work
  w(c1.cwd, 'b.txt', 'from copy\n'); w(floor, 'b.txt', 'from main\n'); g(repo, 'add', '-A'); g(repo, 'commit', '-q', '-m', 'main moves');
  const head = g(repo, 'rev-parse', 'HEAD');
  await assert.rejects(() => mergeWorktree(c1), (e) => e.code === 409 && /b\.txt/.test(e.message));
  assert.equal(g(repo, 'rev-parse', 'HEAD'), head); assert.equal(g(repo, 'status', '--porcelain'), '');
  assert.ok(!fs.existsSync(path.join(repo, '.git', 'MERGE_HEAD'))); assert.equal(fs.readFileSync(path.join(floor, 'b.txt'), 'utf8'), 'from main\n');
  assert.equal(fs.readFileSync(path.join(c1.cwd, 'b.txt'), 'utf8'), 'from copy\n');

  // another branch checked out in the main folder: refused
  g(repo, 'checkout', '-q', '-b', 'other');
  await assert.rejects(() => mergeWorktree(c1), (e) => e.code === 409 && /other/.test(e.message));
  g(repo, 'checkout', '-q', 'main');

  // a secret file in the copy is never committed
  const c2 = await createWorktree(repo, { id: 'conv-bbbb-2222', root: copies });
  w(c2.cwd, 'key.txt', 's\n'); w(c2.cwd, 'ok.txt', 'ok\n');
  await assert.rejects(() => mergeWorktree(c2, { isSecret: (abs) => abs.endsWith('key.txt') }), (e) => e.code === 409 && /key\.txt/.test(e.message));
  assert.equal((await worktreeState(c2)).ahead, 0);

  // orphans: only the copies no conversation knows (listed, never deleted)
  assert.deepEqual(orphanWorktrees([c1.path], copies), [c2.path]); assert.ok(fs.existsSync(c2.path));
  assert.deepEqual(orphanWorktrees([c1.path, c2.path], copies), []); assert.deepEqual(orphanWorktrees([], path.join(tmp, 'none')), []);

  // safe release keeps unsaved work, discard removes the copy and the branch
  assert.equal(await releaseIfSafe(c2), false); assert.ok(fs.existsSync(c2.path));
  await removeWorktree(c2); assert.ok(!fs.existsSync(c2.path)); assert.ok(!/convbbbb/.test(branches())); assert.equal((await worktreeState(c2)).exists, false);
  assert.equal(await releaseIfSafe(c1), false, 'the conflicting commit is still only on the branch');
  await removeWorktree(c1); assert.ok(!fs.existsSync(c1.path)); assert.equal(branches(), '');
  // work carried over by cherry-pick is in the main folder already: nothing to remind of
  const c4 = await createWorktree(repo, { id: 'conv-dddd-4444', root: copies }); w(c4.cwd, 'picked.txt', 'p\n'); g(c4.path, 'add', '-A'); g(c4.path, 'commit', '-q', '-m', 'picked');
  assert.equal((await worktreeState(c4)).ahead, 1); w(repo, 'other.txt', 'o\n'); g(repo, 'add', '-A'); g(repo, 'commit', '-q', '-m', 'main goes on'); g(repo, 'cherry-pick', c4.branch); assert.equal((await worktreeState(c4)).ahead, 0); await removeWorktree(c4);
  const c3 = await createWorktree(repo, { id: 'conv-cccc-3333', root: copies });
  assert.equal(await releaseIfSafe(c3), true); assert.ok(!fs.existsSync(c3.path), 'a clean copy is released');
  console.log('worktrees test OK');
} finally { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
