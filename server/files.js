// files.js – file preview from the chat (2026-11-17): path verification, type, content (read only), images, bulk "is this a file?" check and opening
// in Obsidian / the default app. Allowed roots come from the server (setFiles: `files.roots` in world.json, otherwise the Brain and the root of each building;
// via realpath, a symlink must not lead outside).
// Forbidden: sensitive files (server data/, world.json, .git, node_modules, .env*, keys, cookie/token/secret/heslo/recovery in the name, paths per `files.sensitive` in world.json).
// Errors are Error with a code field (400, 403, 404, 415); routes in server.js return them as { error }. The mobile gateway may only read (no opening).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { t } from './i18n.js';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { PLATFORM } from './platform.js';

const HOME = os.homedir();
const MAX_CONTENT = 1024 * 1024; // nothing more is read into the preview (type "text" with truncated: true)
const SNIFF = 8192;
const MAX_PATHS = 50;

const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const CITY = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const APP_DATA = path.join(CITY, 'data'); // the server's conversations, permissions and attachments are never shown

// Configuration comes from the server (setFiles): { roots: [absolute paths], brain: absolute path of the Obsidian vault | null, sensitive: [regex as text] }.
// Valid for a few seconds (world.json is read rarely), without configuration no root is allowed.
let source = () => ({ roots: [], brain: null, sensitive: [] }), cache = null;
export const setFiles = (f) => { source = f; cache = null; };
// extra single files outside the roots (memory.js previewAllowed: ~/.claude/CLAUDE.md, rules and auto memory); checked lexically and after realpath
let extraAllowed = () => false;
export const setExtraAllowed = (f) => { extraAllowed = typeof f === 'function' ? f : () => false; };
function config() {
  if (cache && Date.now() - cache.time < 5000) return cache;
  let k; try { k = source(); } catch { k = { roots: [], brain: null, sensitive: [] }; }
  const sensitivePatterns = []; for (const x of k.sensitive || []) { try { sensitivePatterns.push(new RegExp(String(x), 'i')); } catch { /* an invalid pattern is skipped */ } }
  const roots = [...new Set((k.roots || []).map((p) => path.resolve(p)))];
  cache = { time: Date.now(), roots, brain: k.brain ? path.resolve(k.brain) : null, sensitive: sensitivePatterns };
  return cache;
}

const error = (code, message) => Object.assign(new Error(message), { code });

const IMAGES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml' };
const TEXT = new Set(('txt json jsonc json5 js mjs cjs ts tsx jsx css scss sass less html htm xml yml yaml py hs cs sql csv tsv log sh zsh bash toml ini cfg conf swift java kt c h cc cpp hpp go rs vue svelte ' +
  'rb php pl lua r tex bib rst org env example gitignore gitattributes editorconfig properties gradle plist srt vtt ics ipynb lock mdx').split(' '));
const BINARY = new Set(('pdf docx doc xlsx xls pptx ppt odt ods odp pages numbers key zip gz tgz bz2 xz 7z rar tar dmg pkg iso app exe dll so dylib bin mp3 mp4 m4a m4v mov avi mkv wav flac aac ogg ' +
  'heic heif tif tiff bmp ico psd assistant fig sketch woff woff2 ttf otf eot sqlite db epub mobi jar class pyc').split(' '));
// never launched when opening in the default app (executables, scripts, bundles, links)
const BANNED_OPEN = new Set('app command sh zsh bash tool terminal scpt applescript workflow pkg dmg jar webloc inetloc fileloc url action prefpane mobileconfig'.split(' '));
const BUNDLE_EXTENSIONS = ['.app', '.workflow', '.action', '.prefpane', '.bundle', '.framework', '.plugin', '.xpc', '.kext', '.appex'];

const withoutDiacritics = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const NAME_SENSITIVE = /cookie|token|secret|heslo|recovery/;
const SEGMENT_SENSITIVE = new Set(['.git', 'node_modules', '.ssh', '.gnupg', '.aws']);

// sensitive path? `segments` = path segments relative to the root, `abs` = full path
function sensitive(segments, abs) {
  const name = segments.at(-1) || '', m = withoutDiacritics(name);
  if (segments.some((s) => SEGMENT_SENSITIVE.has(s))) return true;
  if (abs === APP_DATA || abs.startsWith(APP_DATA + path.sep)) return true;
  const rel = withoutDiacritics(segments.join('/'));
  if (config().sensitive.some((re) => re.test(rel))) return true;
  if (m === 'world.json' || m.startsWith('.env') || /\.(pem|key|p12|pfx)$/.test(m) || m.startsWith('id_rsa') || m.startsWith('id_ed25519') || m.startsWith('id_ecdsa')) return true;
  return NAME_SENSITIVE.test(m);
}

// rel to the root (lexical and real) or null when outside
const inRoots = (p, root) => { const r = path.relative(root, p); return r && !r.startsWith('..') && !path.isAbsolute(r) ? r.split(path.sep) : null; };

function expand(filePath, base) {
  let c = String(filePath ?? '').trim();
  if (!c || c.length > 2000 || c.includes('\0')) throw error(400, t('server.files.errorPath'));
  if (c === '~') c = HOME; else if (c.startsWith('~/')) c = path.join(HOME, c.slice(2));
  if (path.isAbsolute(c)) return path.resolve(c);
  const z = String(base ?? '').trim();
  if (!z) throw error(400, t('server.files.baseRequired'));
  const zr = z === '~' ? HOME : z.startsWith('~/') ? path.join(HOME, z.slice(2)) : z;
  if (!path.isAbsolute(zr)) throw error(400, t('server.files.baseAbsolute'));
  return path.resolve(zr, c);
}

// Verifies a path and returns { abs (lexical, normalized), real (realpath), st }. Throws Error with code 400/403/404.
// A non-existent path outside the roots is 403 (we do not reveal what is on disk), inside the roots 404.
export function verifyPath(filePath, base) {
  const abs = expand(filePath, base);
  const roots = config().roots;
  const lex = roots.map((d) => inRoots(abs, d)).find((r) => r);
  if (!lex && extraAllowed(abs)) { // instructions and memory (2026-12-03): only exact .md files, no folders, no symlinks leading out
    let st; try { st = fs.statSync(abs); } catch { throw error(404, t('server.files.missing')); }
    if (!st.isFile()) throw error(400, t('server.files.noIsFile'));
    return { abs, real: fs.realpathSync(abs), st };
  }
  if (!lex) throw error(403, t('server.files.outsideFolders'));
  if (sensitive(lex, abs)) throw error(403, t('server.files.notShown'));
  let realPath;
  try { realPath = fs.realpathSync(abs); } catch (e) { throw error(e.code === 'ENOENT' || e.code === 'ENOTDIR' ? 404 : 403, e.code === 'ENOENT' || e.code === 'ENOTDIR' ? t('server.files.missing') : t('server.files.unreadable')); }
  const sk = roots.map((d) => inRoots(realPath, real(d))).find((r) => r);
  if (!sk) throw error(403, t('server.files.pathOutside'));
  if (sensitive(sk, realPath) || sensitive(sk, abs)) throw error(403, t('server.files.notShown'));
  let st;
  try { st = fs.statSync(realPath); } catch { throw error(404, t('server.files.missing')); }
  if (!st.isFile()) throw error(400, t('server.files.noIsFile'));
  return { abs, real: realPath, st };
}

const extensionFrom = (name) => { const i = name.lastIndexOf('.'); return i > 0 ? name.slice(i + 1).toLowerCase() : ''; };

function hasZero(realPath) {
  let fd; try { fd = fs.openSync(realPath, 'r'); const b = Buffer.alloc(SNIFF), n = fs.readSync(fd, b, 0, SNIFF, 0); return b.subarray(0, n).includes(0); }
  catch { return true; } finally { if (fd != null) try { fs.closeSync(fd); } catch { /* nothing */ } }
}

// documents previewed like in the Claude app (2026-12-07): PDF through the browser's viewer, Office and iWork through macOS Quick Look as HTML
const OFFICE = new Set('docx doc rtf rtfd odt xlsx xls ods pptx ppt odp pages numbers key'.split(' '));
export function fileType(realPath, extension) {
  if (extension === 'md') return 'md';
  if (IMAGES[extension]) return 'image';
  if (extension === 'pdf') return 'pdf';
  if (OFFICE.has(extension) && PLATFORM === 'darwin') return 'office';
  if (TEXT.has(extension)) return 'text';
  if (BINARY.has(extension)) return 'other';
  return hasZero(realPath) ? 'other' : 'text';
}

const relShow = (abs) => (abs === HOME || abs.startsWith(HOME + path.sep) ? '~' + abs.slice(HOME.length) : abs);

function vaultPath(realPath) {
  const v = config().brain; if (!v) return undefined;
  const r = path.relative(real(v), realPath);
  return r && !r.startsWith('..') && !path.isAbsolute(r) ? r.split(path.sep).join('/') : undefined;
}

// GET /api/file
export function filePreview(filePath, base) {
  const { abs, real: realPath, st } = verifyPath(filePath, base);
  const name = path.basename(abs), extension = extensionFrom(name);
  let type = fileType(realPath, extension);
  const out = { path: abs, rel: relShow(abs), name, type, extension, size: st.size, changed: st.mtimeMs };
  const vault = vaultPath(realPath); if (vault) out.vault = vault;
  if (type === 'md' || type === 'text') {
    const trimmed = st.size > MAX_CONTENT;
    let buf;
    try {
      const fd = fs.openSync(realPath, 'r');
      try { buf = Buffer.alloc(Math.min(st.size, MAX_CONTENT)); const n = fs.readSync(fd, buf, 0, buf.length, 0); buf = buf.subarray(0, n); } finally { fs.closeSync(fd); }
    } catch { throw error(403, t('server.files.unreadable')); }
    let txt = buf.toString('utf8');
    if (trimmed) { txt = txt.replace(/�+$/, ''); type = 'text'; out.type = 'text'; out.trimmed = true; } // a truncated file is shown as plain text
    out.content = txt;
  }
  return out;
}

// GET /api/file/raw – { real, mime, size, svg } or error 415 for types other than images and PDF
export function rawFile(filePath, base) {
  const { abs, real: realPath, st } = verifyPath(filePath, base);
  const extension = extensionFrom(path.basename(abs));
  const mime = IMAGES[extension] || (extension === 'pdf' ? 'application/pdf' : '');
  if (!mime) throw error(415, 'Tento typ sa neposiela');
  return { real: realPath, mime, size: st.size, svg: extension === 'svg' };
}

// headers for a raw image or PDF (svg: nothing in it runs as a page; the PDF goes to the browser's own viewer)
export function rawHeaders(s) {
  const h = { 'Content-Type': s.mime, 'Content-Length': s.size, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-cache' };
  if (s.svg) h['Content-Security-Policy'] = 'sandbox';
  return h;
}

// Office / iWork preview (2026-12-07): `qlmanage -p -o` writes Preview.html with attachments (images of slides, sheets) into a folder.
// Cached per real path + mtime in the temp folder (at most QL_MAX folders, the oldest are removed). The HTML goes to the app as text
// and is shown in an iframe without scripts (sandbox=""); attachments are served by officePart only from that folder.
const QL_ROOT = path.join(os.tmpdir(), 'agentic-preview');
const QL_MAX = 12;
const QL = new Map(); // id → folder with Preview.html
const QL_PENDING = new Map(); // id → Promise (the same document is converted only once at a time)
function qlPrune() {
  try {
    const dirs = fs.readdirSync(QL_ROOT).map((n) => { const p = path.join(QL_ROOT, n); try { return { n, p, t: fs.statSync(p).mtimeMs }; } catch { return null; } }).filter(Boolean).sort((a, b) => b.t - a.t);
    for (const d of dirs.slice(QL_MAX)) { QL.delete(d.n); fs.rmSync(d.p, { recursive: true, force: true }); }
  } catch { /* nothing to prune */ }
}
function qlFolder(dir) {
  try { const sub = fs.readdirSync(dir).find((n) => n.endsWith('.qlpreview')); const p = sub ? path.join(dir, sub) : dir; return fs.existsSync(path.join(p, 'Preview.html')) ? p : null; } catch { return null; }
}
// GET /api/file/office – { html } with attachment links /api/file/office/part?id=…&name=… (the app adds the lock key)
export async function officePreview(filePath, base) {
  const { real: realPath, st } = verifyPath(filePath, base);
  if (fileType(realPath, extensionFrom(path.basename(realPath))) !== 'office') throw error(415, 'Tento typ sa neposiela');
  const id = createHash('sha1').update(realPath + '\n' + st.mtimeMs + '\n' + st.size).digest('hex').slice(0, 20);
  let folder = QL.get(id) || qlFolder(path.join(QL_ROOT, id));
  if (!folder) {
    if (!QL_PENDING.has(id)) {
      QL_PENDING.set(id, (async () => {
        const dir = path.join(QL_ROOT, id);
        fs.mkdirSync(dir, { recursive: true });
        await new Promise((ok) => execFile('qlmanage', ['-p', '-o', dir, realPath], { timeout: 30000 }, () => ok()));
        const f = qlFolder(dir);
        if (!f) { fs.rmSync(dir, { recursive: true, force: true }); throw error(415, t('server.files.noPreview')); }
        qlPrune();
        return f;
      })().finally(() => QL_PENDING.delete(id)));
    }
    folder = await QL_PENDING.get(id);
  }
  QL.set(id, folder);
  let html = fs.readFileSync(path.join(folder, 'Preview.html'), 'utf8');
  html = html.replace(/<script[\s\S]*?<\/script>/gi, '') // nothing runs (the iframe has no scripts anyway)
    .replace(/(\b(?:src|href)\s*=\s*["']|url\(\s*["']?)(?!https?:|data:|#|\/)(?:cid:)?([\w.-]+\.(?:png|jpe?g|gif|tiff?|pdf|css|svg))/gi, (_, a, n) => `${a}/api/file/office/part?id=${id}&name=${encodeURIComponent(n)}`);
  // text documents (Word, RTF, Pages): Quick Look draws Times at the very edge and tables without borders, a light style like a page in the app
  if (/^(docx?|rtfd?|odt|pages)$/.test(extensionFrom(path.basename(realPath)))) html = DOC_STYLE + html;
  return { html, id };
}
const DOC_STYLE = '<style>html{background:#fff}body{font-family:-apple-system,BlinkMacSystemFont,"Helvetica Neue",sans-serif!important;font-size:14px!important;line-height:1.5;color:#1d1d1f;padding:22px 28px!important;max-width:820px;margin:0 auto!important}'
  + 'p,span,div,li,td,th{font-family:inherit!important}table{border-collapse:collapse;margin:8px 0}td,th{border:1px solid #d9d9de;padding:5px 10px;text-align:left}img{max-width:100%;height:auto}</style>';
// GET /api/file/office/part – one attachment from a converted folder (only names without a path)
const PART_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', tif: 'image/tiff', tiff: 'image/tiff', css: 'text/css', svg: 'image/svg+xml', pdf: 'application/pdf' };
export function officePart(id, name) {
  const folder = QL.get(String(id || ''));
  const n = String(name || '');
  if (!folder || !/^[\w.-]+$/.test(n) || n.startsWith('.')) throw error(404, t('server.files.missing'));
  const p = path.join(folder, n);
  let st; try { st = fs.statSync(p); } catch { throw error(404, t('server.files.missing')); }
  const mime = PART_MIME[extensionFrom(n)]; if (!mime || !st.isFile()) throw error(415, 'Tento typ sa neposiela');
  return { real: p, mime, size: st.size, svg: mime === 'image/svg+xml' };
}

// GET /api/files/suggest?base=<folder>&q=<text> (2026-12-04): the @file menu in the chat message field. Lists files of the conversation's folder
// (git ls-files with untracked, otherwise a limited walk), cache 30 s per folder, never sensitive paths. Returns { files: [relative paths], total }.
const SUGGEST_LIMIT = 50, SUGGEST_MAX = 5000, SUGGEST_DEPTH = 6, SUGGEST_TTL = 30000;
const SUGGEST_SKIP = new Set(['node_modules', 'dist', 'build', 'data']);
const suggestCache = new Map();
export const clearSuggestCache = () => suggestCache.clear();
function listGit(dir) {
  return new Promise((ok) => execFile('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: dir, timeout: 8000, maxBuffer: 32 * 1024 * 1024 }, (e, out) => {
    ok(e ? null : [...new Set(String(out).split('\0').filter(Boolean))]);
  }));
}
function listWalk(dir) {
  const out = [], walk = (d, depth) => {
    if (out.length >= SUGGEST_MAX || depth > SUGGEST_DEPTH) return;
    let items; try { items = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of items) {
      if (out.length >= SUGGEST_MAX) return;
      if (e.name.startsWith('.') || SUGGEST_SKIP.has(e.name) || e.isSymbolicLink()) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full, depth + 1); else if (e.isFile()) out.push(path.relative(dir, full).split(path.sep).join('/'));
    }
  };
  walk(dir, 0); return out;
}
// fuzzy score (lower is better, -1 = no match): the file name counts more than the rest of the path
export function suggestScore(rel, q) {
  if (!q) return 0;
  const low = withoutDiacritics(rel), name = low.slice(low.lastIndexOf('/') + 1);
  if (name.startsWith(q)) return 1;
  if (name.includes(q)) return 2;
  if (low.includes(q)) return 3;
  const sub = (h) => { let i = 0; for (const c of h) if (c === q[i] && ++i === q.length) return true; return false; };
  if (sub(name)) return 4;
  return sub(low) ? 5 : -1;
}
const within = (p, root) => (path.relative(root, p) === '' ? [] : inRoots(p, root)); // the root folder itself counts too (a floor = a building root or the app folder)
// an existing folder inside the allowed roots (lexically and after realpath), not sensitive: ▶ Run in the chat (run-command.js)
export function allowedDir(dir) {
  const abs = path.resolve(String(dir || '')), roots = config().roots;
  let realDir; try { realDir = fs.realpathSync(abs); if (!fs.statSync(realDir).isDirectory()) return false; } catch { return false; }
  const lex = roots.map((d) => within(abs, d)).find((r) => r), rr = roots.map((d) => within(realDir, real(d))).find((r) => r);
  return !!(lex && rr && !sensitive(lex, abs) && !sensitive(rr, realDir));
}
export async function suggestFiles(base, query) {
  const z = String(base ?? '').trim(); if (!z) throw error(400, t('server.files.baseRequired'));
  const dir = expand('.', z), roots = config().roots;
  let realDir; try { realDir = fs.realpathSync(dir); if (!fs.statSync(realDir).isDirectory()) throw 0; } catch { throw error(404, t('server.files.missing')); }
  const lex = roots.map((d) => within(dir, d)).find((r) => r), rr = roots.map((d) => within(realDir, real(d))).find((r) => r);
  if (!lex || !rr || sensitive(lex, dir) || sensitive(rr, realDir)) throw error(403, t('server.files.outsideFolders'));
  let c = suggestCache.get(realDir);
  if (!c || Date.now() - c.time > SUGGEST_TTL) {
    const all = (await listGit(realDir)) || listWalk(realDir);
    const list = all.filter((rel) => { const seg = rel.split('/'); return !seg.some((x) => SUGGEST_SKIP.has(x)) && !sensitive([...rr, ...seg], path.join(realDir, rel)); }).slice(0, SUGGEST_MAX);
    c = { time: Date.now(), list: list.map((rel) => [rel, withoutDiacritics(rel)]) }; suggestCache.set(realDir, c);
    if (suggestCache.size > 20) suggestCache.delete(suggestCache.keys().next().value);
  }
  const q = withoutDiacritics(String(query ?? '').slice(0, 200)).replace(/\s+/g, '');
  const hits = [];
  for (const [rel] of c.list) { const s = suggestScore(rel, q); if (s >= 0) hits.push([rel, s]); }
  hits.sort((a, b) => a[1] - b[1] || a[0].split('/').length - b[0].split('/').length || a[0].length - b[0].length || a[0].localeCompare(b[0]));
  return { files: hits.slice(0, SUGGEST_LIMIT).map(([rel]) => rel), total: hits.length };
}

// POST /api/file/exist – { results: { [originalPath]: { path, type, name, vault? } | null } }
export function exist(paths, base) {
  if (!Array.isArray(paths)) throw error(400, t('server.files.errorList'));
  if (paths.length > MAX_PATHS) throw error(400, `Najviac ${MAX_PATHS} ciest naraz`);
  const results = {};
  for (const c of paths) {
    if (typeof c !== 'string') continue;
    try {
      const { abs, real: realPath } = verifyPath(c, base), name = path.basename(abs);
      const r = { path: abs, type: fileType(realPath, extensionFrom(name)), name };
      const v = vaultPath(realPath); if (v) r.vault = v;
      results[c] = r;
    } catch (e) { results[c] = e.code === 403 ? onDisk(c, base) : null; }
  }
  return { results };
}

// A path outside the allowed roots (2026-11-30): no preview, but when it exists on disk the chat makes it a link that reveals it in Finder.
// Sensitive paths stay hidden (the same rule as inside the roots).
function onDisk(c, base) {
  try {
    const abs = expand(c, base);
    if (sensitive(abs.split(path.sep), abs)) return null;
    const st = fs.statSync(abs);
    return { path: abs, name: path.basename(abs) || abs, outside: true, dir: st.isDirectory() };
  } catch { return null; }
}
// POST /api/file/open where 'finder': reveal any existing file or folder in Finder (open -R, nothing is launched)
function reveal(filePath, base) {
  const abs = expand(filePath, base);
  if (!fs.existsSync(abs)) throw error(404, t('server.files.missing'));
  if (PLATFORM !== 'darwin') return start([path.dirname(abs)]);
  return new Promise((ok, wrong) => execFile('open', ['-R', abs], { timeout: 8000 }, (e) => (e ? wrong(error(500, 'Otvorenie zlyhalo')) : ok({ ok: true }))));
}

// POST /api/file/open – where: 'obsidian' (only files in the Brain vault, if `brain.kind` is obsidian) or 'app' (the default app, not executables)
export function open(filePath, where, base) {
  if (where === 'finder') return reveal(filePath, base);
  const { abs, real: realPath, st } = verifyPath(filePath, base);
  if (where === 'obsidian') {
    const v = vaultPath(realPath);
    if (!v) throw error(403, t('server.files.obsidian'));
    const f = v.replace(/\.md$/i, '');
    return start(['obsidian://open?vault=' + encodeURIComponent(path.basename(config().brain)) + '&file=' + encodeURIComponent(f)]);
  }
  if (where !== 'app') throw error(400, t('server.files.unknownPlace'));
  const segment = realPath.split(path.sep).map((s) => s.toLowerCase());
  if (st.mode & 0o111) throw error(403, t('server.files.executable'));
  if (BANNED_OPEN.has(extensionFrom(path.basename(realPath))) || BANNED_OPEN.has(extensionFrom(path.basename(abs)))) throw error(403, t('server.files.typeBanned'));
  if (segment.some((s) => BUNDLE_EXTENSIONS.some((b) => s.endsWith(b)))) throw error(403, t('server.files.bundle'));
  return start([realPath]);
}

function start(args) {
  const [command, pa] = PLATFORM === 'darwin' ? ['open', args] : PLATFORM === 'win32' ? ['cmd', ['/c', 'start', '', ...args]] : ['xdg-open', args]; // opening with the default app per OS
  return new Promise((ok, wrong) => execFile(command, pa, { timeout: 8000 }, (e) => (e ? wrong(error(500, 'Otvorenie zlyhalo')) : ok({ ok: true }))));
}

// SSE event after a tool write: absolute file path from the tool input (or null)
export const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
export const FILE_TOOLS = new Set(['Read', ...WRITE_TOOLS]);
export function toolPath(title, enter, cwd) {
  const f = enter?.file_path || enter?.notebook_path;
  if (!FILE_TOOLS.has(title) || typeof f !== 'string' || !f) return null;
  return path.resolve(cwd || HOME, f.replace(/^~(?=\/|$)/, HOME));
}
