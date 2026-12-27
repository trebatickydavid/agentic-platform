// worktrees.js – own working copy (git worktree) for a conversation that runs next to another one in the same repository (2026-12-04).
// Two conversations in one folder overwrite each other's files, so the second one gets `git worktree add -b agentic/<id>` outside the
// repository (~/.agentic-worktrees/<repo>-<id>, never inside the repo and not next to it, where a sync or backup client could be watching). Pure git helpers,
// no knowledge of conversations: agents.js decides when (first turn, no sid) and stores { path, branch, base, repo, under } in k.worktree.
// Merge: uncommitted changes are committed on the branch (git identity of the repo), then `git merge --no-ff` in the main working tree;
// on any failure the merge is aborted and everything stays as it was. Cleanup of orphans only logs (never deletes).
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { repoOf } from './git-changes.js';

const error = (message, code = 400) => Object.assign(new Error(message), { code });
export const worktreesRoot = () => process.env.AGENTIC_WORKTREES_DIR || path.join(os.homedir(), '.agentic-worktrees');
export const BRANCH_PREFIX = 'agentic/';

// like git-changes.git but also for writing commands; stderr goes into the error (untrimmed text is cut to 3 lines)
function run(cwd, args, { timeout = 60000 } = {}) {
  return new Promise((resolve, reject) => execFile('git', ['-c', 'core.quotepath=false', ...args], { cwd, timeout, maxBuffer: 8e6, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' } },
    (e, out, err) => (e ? reject(Object.assign(new Error(String(err || e.message).trim().split('\n').slice(-4).join('\n')), { code: 500, stdout: String(out) })) : resolve(String(out).trim()))));
}
const cleanId = (id) => String(id).replace(/[^a-z0-9]/gi, '').toLowerCase() || Date.now().toString(36); // the whole id: its first 8 characters are only the time to 36 ms, two tasks of one batch got the same branch
const same = (a, b) => { try { return fs.realpathSync(a) === fs.realpathSync(b); } catch { return a === b; } };

// worktree of the conversation: { path (top level of the copy), cwd (where the agent works, = path + the floor's prefix), branch, base (commit), baseBranch, repo, under }
export async function createWorktree(dir, { id, root = worktreesRoot() } = {}) {
  const repo = await repoOf(dir);
  if (!repo) throw error('not a git repository', 409);
  const base = await run(repo.top, ['rev-parse', '--verify', 'HEAD']).catch(() => '');
  if (!base) throw error('repository without a commit', 409);
  const baseBranch = (await run(repo.top, ['symbolic-ref', '--short', '-q', 'HEAD']).catch(() => '')) || null;
  const sid = cleanId(id), branch = BRANCH_PREFIX + sid;
  const wt = path.join(root, `${path.basename(repo.top)}-${sid}`);
  fs.mkdirSync(root, { recursive: true });
  await run(repo.top, ['worktree', 'add', '-q', '-b', branch, wt, base]);
  const real = fs.realpathSync(wt);
  return { path: real, cwd: repo.under ? path.join(real, repo.under.replace(/\/$/, '')) : real, branch, base, baseBranch, repo: repo.top, under: repo.under };
}

// state of the copy for the header: how many commits ahead of the main branch, uncommitted files, whether the copy still exists
export async function worktreeState(w) {
  if (!w?.path || !fs.existsSync(w.path)) return { exists: false };
  const dirty = (await run(w.path, ['status', '--porcelain', '-z']).catch(() => '')).split('\0').filter((x) => x.length > 3).length;
  const base = w.baseBranch || 'HEAD'; let ahead = +(await run(w.repo, ['rev-list', '--count', `${base}..${w.branch}`]).catch(() => '0')) || 0;
  if (ahead) ahead = +(await run(w.repo, ['rev-list', '--count', '--right-only', '--cherry-pick', `${base}...${w.branch}`]).catch(() => String(ahead))) || 0; // a commit already carried over by cherry-pick is not unmerged work
  return { exists: true, dirty, ahead, branch: w.branch, baseBranch: w.baseBranch };
}

// Merge into the main working tree. Returns { merged, commits, committed }. isSecret(absPath) refuses to commit secret files.
// Does NOT remove the copy: the session is resumable only in the same cwd, so the copy stays (released by discard, or on trashing the conversation).
export async function mergeWorktree(w, { message = 'Agentic: conversation work', isSecret = () => false } = {}) {
  if (!w?.path || !fs.existsSync(w.path)) throw error('the copy no longer exists', 404);
  const files = (await run(w.path, ['status', '--porcelain', '-z', '--untracked-files=all'])).split('\0').filter((x) => x.length > 3).map((x) => x.slice(3));
  const secret = files.find((f) => isSecret(path.join(w.path, f)));
  if (secret) throw error(`secret file in the copy: ${secret}`, 409);
  let committed = false;
  if (files.length) { await run(w.path, ['add', '-A']); await run(w.path, ['commit', '-q', '-m', message]); committed = true; }
  const target = w.baseBranch || null;
  const current = (await run(w.repo, ['symbolic-ref', '--short', '-q', 'HEAD']).catch(() => '')) || null;
  if (target && current !== target) throw error(`the main folder is on "${current || 'detached HEAD'}", not on "${target}"`, 409);
  const commits = +(await run(w.repo, ['rev-list', '--count', `${target || 'HEAD'}..${w.branch}`])) || 0;
  if (!commits) return { merged: false, commits: 0, committed };
  if (fs.existsSync(path.join(await run(w.repo, ['rev-parse', '--absolute-git-dir']), 'MERGE_HEAD'))) throw error('a merge is already in progress in the main folder', 409);
  try { await run(w.repo, ['merge', '--no-ff', '-m', `Merge ${w.branch}`, w.branch]); }
  catch (e) {
    const conflicts = (await run(w.repo, ['diff', '--name-only', '--diff-filter=U']).catch(() => '')).split('\n').filter(Boolean);
    await run(w.repo, ['merge', '--abort']).catch(() => {}); // no MERGE_HEAD (git refused to start, e.g. an uncommitted file in the way): nothing to undo
    throw Object.assign(error(conflicts.length ? `conflict in: ${conflicts.join(', ')}` : e.message, 409), { conflicts });
  }
  return { merged: true, commits, committed };
}

// Remove the copy and its branch (after the user's confirmation). force: also with uncommitted changes.
export async function removeWorktree(w, { force = true } = {}) {
  if (w?.path && fs.existsSync(w.path)) await run(w.repo, ['worktree', 'remove', ...(force ? ['--force'] : []), w.path]);
  await run(w.repo, ['worktree', 'prune']).catch(() => {});
  await run(w.repo, ['branch', force ? '-D' : '-d', w.branch]).catch(() => {});
}

// trashing a conversation: remove the copy only when no work would be lost (nothing uncommitted, branch merged)
export async function releaseIfSafe(w) {
  const s = await worktreeState(w); if (!s.exists) return true;
  if (s.dirty || s.ahead) return false;
  await removeWorktree(w, { force: false }); return true;
}

// state of a copy no conversation knows (what would be lost with it); its repository is read from git
export async function orphanState(p) {
  const repo = path.dirname(await run(p, ['rev-parse', '--path-format=absolute', '--git-common-dir'])), branch = await run(p, ['symbolic-ref', '--short', '-q', 'HEAD']);
  return worktreeState({ path: p, repo, branch, baseBranch: await run(repo, ['symbolic-ref', '--short', '-q', 'HEAD']).catch(() => '') || null });
}
// at server start: copies in the worktrees root that no conversation knows. Only logs, never deletes.
export function orphanWorktrees(knownPaths, root = worktreesRoot()) {
  let names = []; try { names = fs.readdirSync(root); } catch { return []; }
  const known = (knownPaths || []).filter(Boolean);
  return names.map((n) => path.join(root, n)).filter((p) => fs.existsSync(path.join(p, '.git')) && !known.some((k) => same(k, p)));
}
