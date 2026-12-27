// git-changes.js – read-only git changes of a working tree (2026-12-03), shared by the control center (control-center.js) and the diff
// review in the chat (diff-review.js). Only status, diff and rev-parse, never a command that writes.
// Status values stay the Slovak wire values the apps already map ('nový', 'zmazaný', 'premenovaný', 'pridaný', 'zmenený').
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const error = (message, code = 400) => Object.assign(new Error(message), { code });

export function git(cwd, args, { timeout = 10000, max = 8e6 } = {}) {
  return new Promise((resolve, reject) => execFile('git', ['-c', 'core.quotepath=false', ...args], { cwd, timeout, maxBuffer: max, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' } },
    (e, out, err) => (e ? reject(error(String(err || e.message).trim().split('\n').slice(-3).join('\n'), 500)) : resolve(out))));
}

// content of an untracked file, or null for a binary, a file of at least `max` bytes and anything that is not a regular file. The size comes first:
// a large video must not even be opened, reading it whole used to stop the server.
async function newFile(root, s, max) {
  const f = path.join(root, s), st = await fs.promises.stat(f);
  if (!st.isFile() || st.size >= max) return null;
  const b = await fs.promises.readFile(f); return b.includes(0) ? null : b;
}
// untracked file: number of lines, or '-' for a binary or a very large file
async function newLines(root, s) {
  try { const b = await newFile(root, s, 2e6); if (!b) return '-'; const r = String(b).split('\n'); return r.length - (r.at(-1) === '' ? 1 : 0); } catch { return '-'; }
}
const nsStatus = (c) => (c === 'A' ? 'pridaný' : c === 'D' ? 'zmazaný' : 'zmenený');

// Changed files of the working tree at `root` (the repository top level).
// base 'HEAD' (default): porcelain -z (on rename the original path follows), +/− from numstat, untracked counted by lines.
// base = a commit: everything that differs from that commit (committed since and uncommitted), without rename detection, plus untracked.
// under: optional path prefix ('sub/dir/') that limits the list to one folder of the repository.
export async function changes(root, { base = 'HEAD', under = '' } = {}) {
  const spec = under ? ['--', under] : [];
  const head = base === 'HEAD';
  const [st, num, ns] = await Promise.all([
    git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all', ...spec]),
    git(root, ['diff', '--numstat', ...(head ? [] : ['--no-renames']), base, ...spec]).catch(() => ''),
    head ? '' : git(root, ['diff', '--name-status', '-z', '--no-renames', base, ...spec]),
  ]);
  const pm = new Map();
  for (const r of num.split('\n')) { const [p, m, ...s] = r.split('\t'); if (s.length) pm.set(s.join('\t').replace(/^.*=> /, '').replace(/[{}]/g, ''), [p, m]); }
  const out = [], seen = new Set();
  const push = (s, status, plus, minus) => { if (seen.has(s)) return; seen.add(s); out.push({ s, status, plus: plus === '-' ? null : +plus, minus: minus === '-' ? null : +minus }); };
  if (!head) { const p = ns.split('\0'); for (let i = 0; i + 1 < p.length; i += 2) if (p[i]) { const [pl, mi] = pm.get(p[i + 1]) || [0, 0]; push(p[i + 1], nsStatus(p[i][0]), pl, mi); } }
  const parts = st.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const x = parts[i]; if (x.length < 4) continue;
    const xy = x.slice(0, 2), s = x.slice(3);
    if (xy[0] === 'R' || xy[0] === 'C') i++; // original path
    if (!head && xy !== '??') continue; // with a base commit, tracked files come from the diff above
    let [plus, minus] = pm.get(s) || [0, 0];
    if (xy === '??') { plus = await newLines(root, s); minus = 0; }
    push(s, xy === '??' ? 'nový' : xy.includes('D') ? 'zmazaný' : xy.includes('R') ? 'premenovaný' : xy.includes('A') ? 'pridaný' : 'zmenený', plus, minus);
  }
  return out;
}

// Diff of one file from the change list (no other file). A new file comes as all added lines. Headers (diff --git, index, ---, +++)
// are dropped. binary: true when git or the content says so, also for a new file over 5 MB. text is cut at maxChars.
export async function fileDiff(root, file, { base = 'HEAD', list = null, maxChars = 200000 } = {}) {
  const z = (list || await changes(root, { base })).find((x) => x.s === file);
  if (!z) throw error('not in changes', 404);
  let d, binary = false;
  if (z.status === 'nový') {
    const buf = await newFile(root, file, 5e6);
    if (!buf) binary = true;
    else { const rows = String(buf).split('\n'); if (rows.at(-1) === '') rows.pop(); d = `@@ -0,0 +1,${rows.length} @@\n` + rows.map((r) => '+' + r).join('\n'); }
  } else {
    const raw = await git(root, ['diff', ...(base === 'HEAD' ? [] : ['--no-renames']), base, '--', file]);
    if (/^Binary files /m.test(raw)) binary = true;
    else d = raw.split('\n').filter((r) => !/^(diff --git|index |--- |\+\+\+ |new file mode|deleted file mode|old mode|new mode|similarity index|rename (from|to) )/.test(r)).join('\n');
  }
  if (binary) return { file, binary: true, diff: '', cut: false };
  return { file, binary: false, diff: d.length > maxChars ? d.slice(0, maxChars) : d, cut: d.length > maxChars, status: z.status };
}

// repository top level of a folder and the folder's prefix inside it ('' = the root itself); null = not a git repository
export async function repoOf(dir) {
  const top = (await git(dir, ['rev-parse', '--show-toplevel']).catch(() => '')).trim();
  if (!top) return null;
  let real = dir; try { real = fs.realpathSync(dir); } catch {}
  let topReal = top; try { topReal = fs.realpathSync(top); } catch {}
  const rel = path.relative(topReal, real);
  if (rel.startsWith('..') || path.isAbsolute(rel)) { // git writes the same folder in another way (Windows: a short name like RUNNER~1, another case): ask git for the prefix
    if (process.platform !== 'win32') return null;
    return { top: path.resolve(topReal), under: (await git(dir, ['rev-parse', '--show-prefix']).catch(() => '')).trim() };
  }
  return { top: path.resolve(topReal), under: rel ? rel.split(path.sep).join('/') + '/' : '' };
}

export async function headOf(dir) {
  return (await git(dir, ['rev-parse', '--verify', '-q', 'HEAD']).catch(() => '')).trim() || null;
}
