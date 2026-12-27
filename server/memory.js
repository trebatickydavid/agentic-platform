// Instructions & memory of a floor (2026-12-03): what an agent on the floor really loads (the CLAUDE.md chain with @imports)
// and Claude Code's auto memory of the floor folder (~/.claude/projects/<encoded path>/memory/: MEMORY.md index + one .md per memory).
// Read only, except deleting one memory (its file and its line in MEMORY.md). Access to memory files is limited to the memory/
// folder of the given project: plain file names, no ../, no symlinks (lstat + realpath must stay in the folder).
// Loaded only when a floor is opened (GET /api/memory), never in a loop.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { writeFile } from './store.js';

let HOME = process.env.HOME || os.homedir();
export const setHome = (h) => { HOME = h; }; // tests
const claudeDir = () => path.join(HOME, '.claude');
const projectsDir = () => path.join(claudeDir(), 'projects');
const error = (code, message) => Object.assign(new Error(message), { code });

// Claude Code's folder name: every character other than an ASCII letter or digit becomes '-' (checked on ~/.claude/projects:
// '/' '.' '_' ' ' and every diacritic → '-', a decomposed (NFD) name keeps the base letter: Záhrada → Z-hrada, NFD → Za-hrada).
// Names longer than 200 characters are cut and get a hash suffix, those are found by the prefix.
export const encodeProject = (p) => String(p).replace(/[^a-zA-Z0-9]/g, '-');
const MAX_NAME = 200;

// memory/ folder of a project folder or null when Claude Code has no memory for it yet
export function memoryDir(projectPath) {
  if (!projectPath) return null;
  const variants = new Set();
  for (const p of [projectPath, safeReal(projectPath)]) if (p) for (const f of ['NFC', 'NFD']) variants.add(path.resolve(p).normalize(f));
  let names = null;
  for (const v of variants) {
    const enc = encodeProject(v);
    if (enc.length <= MAX_NAME) { const d = path.join(projectsDir(), enc, 'memory'); if (isDir(d)) return d; continue; }
    names ||= safeList(projectsDir());
    const hit = names.find((n) => n.startsWith(enc.slice(0, MAX_NAME) + '-')); if (hit && isDir(path.join(projectsDir(), hit, 'memory'))) return path.join(projectsDir(), hit, 'memory');
  }
  return null;
}
const safeReal = (p) => { try { return fs.realpathSync(p); } catch { return null; } };
const isDir = (p) => { try { return fs.lstatSync(p).isDirectory(); } catch { return false; } };
const safeList = (d) => { try { return fs.readdirSync(d); } catch { return []; } };
const tilde = (p) => (HOME && (p === HOME || p.startsWith(HOME + path.sep)) ? '~' + p.slice(HOME.length) : p);

// minimal frontmatter: name, description, type (top level or under metadata:)
export function parseMemory(text) {
  const m = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  const out = { name: '', description: '', type: '', body: (m ? text.slice(m[0].length) : text).trim() };
  if (!m) return out;
  for (const row of m[1].split(/\r?\n/)) {
    const r = /^\s*(name|description|type)\s*:\s*(.*)$/.exec(row); if (!r) continue;
    let v = r[2].trim(); if (/^(['"]).*\1$/.test(v)) v = v.slice(1, -1);
    if (!out[r[1]]) out[r[1]] = v;
  }
  return out;
}
const TYPES = new Set(['user', 'feedback', 'project', 'reference']);

// a memory file name → absolute path inside dir, or throws (plain name, .md, not MEMORY.md, a regular file, not a symlink)
function memoryFile(dir, file) {
  const f = String(file ?? '');
  if (!f || f.length > 255 || f !== path.basename(f) || f.startsWith('.') || f.includes('\0') || !/\.md$/i.test(f) || f === 'MEMORY.md') throw error(400, 'Invalid memory file');
  const abs = path.join(dir, f);
  let st; try { st = fs.lstatSync(abs); } catch { throw error(404, 'Memory not found'); }
  if (!st.isFile() || st.isSymbolicLink()) throw error(403, 'Not a memory file');
  const realDir = safeReal(dir), real = safeReal(abs);
  if (!realDir || !real || path.dirname(real) !== realDir) throw error(403, 'Not a memory file');
  return abs;
}

// { dir, items: [{ file, name, description, type, changed, size, inIndex }] } newest first; null when there is no memory folder
export function listMemory(projectPath) {
  const dir = memoryDir(projectPath); if (!dir) return null;
  let index = ''; try { index = fs.readFileSync(path.join(dir, 'MEMORY.md'), 'utf8'); } catch {}
  const items = [];
  for (const f of safeList(dir)) {
    if (!/\.md$/i.test(f) || f === 'MEMORY.md' || f.startsWith('.')) continue;
    const abs = path.join(dir, f);
    let st; try { st = fs.lstatSync(abs); } catch { continue; }
    if (!st.isFile()) continue; // symlinks and folders are skipped
    let head = ''; try { const fd = fs.openSync(abs, 'r'); try { const b = Buffer.alloc(Math.min(st.size, 4096)); head = b.subarray(0, fs.readSync(fd, b, 0, b.length, 0)).toString('utf8'); } finally { fs.closeSync(fd); } } catch { continue; }
    const p = parseMemory(head);
    items.push({ file: f, path: abs, name: p.name || f.replace(/\.md$/i, ''), description: p.description, type: TYPES.has(p.type) ? p.type : '', changed: Math.round(st.mtimeMs), size: st.size, inIndex: index.includes(`(${f})`) });
  }
  items.sort((a, b) => b.changed - a.changed || a.file.localeCompare(b.file));
  return { dir: tilde(dir), index: path.join(dir, 'MEMORY.md'), items };
}

// the whole text of one memory (for promoting it to a rule)
export function readMemory(projectPath, file) {
  const dir = memoryDir(projectPath); if (!dir) throw error(404, 'No memory for this folder');
  const abs = memoryFile(dir, file), text = fs.readFileSync(abs, 'utf8');
  return { abs, ...parseMemory(text) };
}

// deletes the memory file and its line(s) in MEMORY.md (a line linking to (file))
export function deleteMemory(projectPath, file) {
  const dir = memoryDir(projectPath); if (!dir) throw error(404, 'No memory for this folder');
  const abs = memoryFile(dir, file);
  fs.unlinkSync(abs);
  const idx = path.join(dir, 'MEMORY.md');
  let removed = 0;
  try {
    const st = fs.lstatSync(idx);
    if (st.isFile()) {
      const rows = fs.readFileSync(idx, 'utf8').split('\n'), link = `(${file})`, keep = rows.filter((r) => !r.includes(link));
      removed = rows.length - keep.length;
      if (removed) writeFile(idx, keep.join('\n'));
    }
  } catch { /* no index */ }
  return { ok: true, file, indexRows: removed };
}

// ---------- instructions: the CLAUDE.md chain ----------
// As Claude Code loads it with settingSources user + project + local: ~/.claude/CLAUDE.md and ~/.claude/rules/*.md, then from the
// filesystem root down to the floor folder in every folder CLAUDE.md, .claude/CLAUDE.md, CLAUDE.local.md and .claude/rules/*.md;
// @path imports (relative to the importing file, ~/ allowed, outside code blocks and code spans, at most 5 levels deep).
const MAX_DEPTH = 5;
const fileOk = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const rulesIn = (d) => safeList(path.join(d, '.claude', 'rules')).filter((f) => /\.md$/i.test(f)).sort().map((f) => path.join(d, '.claude', 'rules', f));

export function importsOf(text, from) {
  const clean = String(text).replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
  const out = [];
  for (const m of clean.matchAll(/(?:^|[\s(])@((?:~\/|\/|\.{0,2}\/)?[^\s`()<>"']+)/gm)) {
    let p = m[1].replace(/[.,;:!?]+$/, '');
    if (!/[/.]/.test(p) || /^[\w.-]+@/.test(p)) continue; // @mentions and e-mails are not imports
    p = p.startsWith('~/') ? path.join(HOME, p.slice(2)) : path.resolve(path.dirname(from), p);
    out.push(p);
  }
  return out;
}

export function instructionChain(projectPath) {
  const out = [], seen = new Set();
  const addFile = (p, kind, depth = 0, via = null) => {
    const real = safeReal(p) || p;
    if (seen.has(real) || !fileOk(p)) return;
    seen.add(real);
    let text = ''; try { text = fs.readFileSync(p, 'utf8'); } catch { return; }
    out.push({ path: p, show: tilde(p), kind, depth, via: via ? tilde(via) : null, size: Buffer.byteLength(text) });
    if (depth >= MAX_DEPTH) return;
    for (const imp of importsOf(text, p)) addFile(imp, 'import', depth + 1, p);
  };
  addFile(path.join(claudeDir(), 'CLAUDE.md'), 'user');
  for (const r of rulesIn(claudeDir())) addFile(r, 'rules');
  const target = path.resolve(projectPath), dirs = [];
  for (let d = target; ; d = path.dirname(d)) { dirs.unshift(d); if (path.dirname(d) === d) break; }
  for (const d of dirs) {
    addFile(path.join(d, 'CLAUDE.md'), 'project');
    addFile(path.join(d, '.claude', 'CLAUDE.md'), 'project');
    addFile(path.join(d, 'CLAUDE.local.md'), 'local');
    for (const r of rulesIn(d)) addFile(r, 'rules');
  }
  return out;
}

// GET /api/memory?floor= → { available, instructions, memory }; P = floor with `path` (a virtual floor without a real folder → available false)
export function floorMemory(P) {
  if (!P?.path || !isDir(P.path)) return { available: false };
  return { available: true, instructions: instructionChain(P.path), memory: listMemory(P.path) || { dir: null, items: [] } };
}

// for the file preview (files.js): memory files and the user's ~/.claude/CLAUDE.md and ~/.claude/rules/*.md, which are outside the
// allowed roots. `p` is checked lexically and after realpath, so a symlink pointing elsewhere does not pass.
export function previewAllowed(p) {
  const ok = (x) => {
    if (!x || !/\.md$/i.test(x)) return false;
    const c = claudeDir(), rel = path.relative(c, x);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
    const s = rel.split(path.sep);
    return (s.length === 1 && s[0] === 'CLAUDE.md') || (s.length === 2 && s[0] === 'rules') || (s.length === 4 && s[0] === 'projects' && s[2] === 'memory' && !s[3].startsWith('.'));
  };
  return ok(path.resolve(p)) && ok(safeReal(p));
}
