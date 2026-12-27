// diff-review.js – Changes in the chat (2026-12-03), like the diff review in the Claude app: changed files of the floor folder and the
// diff of one of them, read-only through git-changes.js. Paths stay inside the floor folder (git pathspec + prefix check) and secret
// paths (isSecret from agents.js) are never listed nor diffed. The comments the user writes to lines go to the agent as an ordinary message.
import path from 'node:path';
import { changes, fileDiff, repoOf, git } from './git-changes.js';

const error = (message, code = 400) => Object.assign(new Error(message), { code });

// scope 'conv' = since the conversation started (baseHead remembered at its first turn), otherwise 'all' = everything uncommitted
async function resolve(dir, baseHead, scope, isSecret) {
  const repo = await repoOf(dir);
  if (!repo) return { repo: null };
  const since = baseHead ? !!(await git(repo.top, ['cat-file', '-e', baseHead + '^{commit}']).then(() => true, () => false)) : false;
  const base = scope === 'conv' && since ? baseHead : 'HEAD';
  const list = (await changes(repo.top, { base, under: repo.under }))
    .filter((z) => z.s.startsWith(repo.under) && !isSecret(path.join(repo.top, z.s)));
  return { repo, since, base, list };
}

export async function reviewState(dir, { baseHead = null, scope = 'all', isSecret = () => false } = {}) {
  const r = await resolve(dir, baseHead, scope, isSecret);
  if (!r.repo) return { repo: false, files: [] };
  const cut = r.repo.under.length;
  return {
    repo: true, since: r.since, scope: r.base === 'HEAD' ? 'all' : 'conv',
    files: r.list.map((z) => ({ file: z.s.slice(cut), status: z.status, plus: z.plus, minus: z.minus })).sort((a, b) => a.file.localeCompare(b.file)),
  };
}

// file is relative to the floor folder and must be in the (secret-filtered) change list
export async function reviewDiff(dir, file, { baseHead = null, scope = 'all', isSecret = () => false } = {}) {
  file = String(file || '');
  if (!file || file.includes('\0') || path.isAbsolute(file) || file.split('/').includes('..')) throw error('bad path');
  const r = await resolve(dir, baseHead, scope, isSecret);
  if (!r.repo) throw error('not a git repository', 409);
  const full = r.repo.under + file;
  if (!r.list.some((z) => z.s === full)) throw error('not in changes', 404);
  const d = await fileDiff(r.repo.top, full, { base: r.base, list: r.list, maxChars: 400000 });
  return { ...d, file };
}
