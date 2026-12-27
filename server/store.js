// store.js – how the City keeps its state on disk (2026-12-26). Every file in data/ that would hurt to lose is written and read here.
// Write: into <file>.tmp, flushed to the disk and renamed over the old file. A crash, kill -9, a power cut or a full disk leaves either the old
//        or the new content, never half of it. A failed write throws and the old file stays.
// Read:  only a missing file means "nothing yet". A damaged or unreadable one is moved aside (<name>.damaged-<time>, never deleted) and the newest
//        good copy from the daily backup (backup.js, data/backups/<day>/) takes its place. It is never overwritten by an empty state.
// Problems go to onProblem (crashes.js writes them to data/crashes.json). Test: tests/store.test.mjs.
import fs from 'node:fs';
import path from 'node:path';

export const BACKUPS = 'backups', DAY = /^\d{4}-\d{2}-\d{2}$/; // data/backups/<YYYY-MM-DD>/ has the same layout as data/
let DATA = null, onProblem = null;
export function setStore({ data, problem } = {}) { if (data !== undefined) DATA = data; if (problem !== undefined) onProblem = problem; }
function report(kind, file, detail) {
  const p = { kind, file: DATA && file.startsWith(DATA + path.sep) ? path.relative(DATA, file) : path.basename(file), ...detail };
  console.error(`store: ${p.kind} ${p.file}: ${p.error || ''}${p.aside ? `, moved to ${p.aside}` : ''}${p.backup ? `, restored from the backup of ${p.backup}` : ''}`);
  try { onProblem?.(p); } catch {}
}

const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// a busy file (Windows: an antivirus or a reader holds it; too many open files) is tried again for a moment
function patiently(f, codes) { for (let i = 0; ; i++) { try { return f(); } catch (e) { if (i >= 5 || !codes.includes(e.code)) throw e; sleepSync(20 * (i + 1)); } } }

const HELD = new Set(); // files that could not be read nor moved aside: nothing may overwrite them
// mode: permissions of the file (0o600 for private ones), otherwise those of the old file. A symbolic link stays a link, the file behind it is replaced.
export function writeFile(file, content, { mode, flush = true } = {}) {
  if (HELD.has(file)) { if (!setAside(file)) throw new Error(`${path.basename(file)} is unreadable and cannot be moved aside, not overwriting it`); HELD.delete(file); }
  let target = file;
  try { target = fs.realpathSync(file); mode ??= fs.statSync(target).mode & 0o777; } catch {}
  const tmp = target + '.tmp';
  try {
    fs.writeFileSync(tmp, content, { flush, ...(mode != null ? { mode } : {}) });
    if (mode != null) fs.chmodSync(tmp, mode); // `mode` above applies only to a new file and is cut by umask
    patiently(() => fs.renameSync(tmp, target), process.platform === 'win32' ? ['EPERM', 'EACCES', 'EBUSY'] : []);
  } catch (e) { try { fs.rmSync(tmp, { force: true }); } catch {} throw e; }
}
export const writeJson = (file, value, { indent = 1, ...o } = {}) => writeFile(file, JSON.stringify(value, null, indent), o);
// state saved on the way (schedulers, settings): a failed write is reported and the caller goes on with the state in memory
export function saveJson(file, value, o) { try { writeJson(file, value, o); return true; } catch (e) { report('unsaved', file, { error: e.message }); return false; } }

const stamp = (d = new Date()) => d.toLocaleString('sv-SE').replace(' ', '-').replace(/:/g, '');
function setAside(file) { // → new name or null
  let name = `${file}.damaged-${stamp()}`; for (let i = 2; fs.existsSync(name); i++) name = `${file}.damaged-${stamp()}-${i}`;
  try { fs.renameSync(file, name); return path.basename(name); } catch { return null; }
}
// days that have a backup, the newest first
export function backupDays(data = DATA) { try { return fs.readdirSync(path.join(data, BACKUPS)).filter((d) => DAY.test(d)).sort().reverse(); } catch { return []; } }
function fromBackup(file, valid) { // → { day, text, value } the newest copy that can be read
  const rel = DATA && path.relative(DATA, file); if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  for (const day of backupDays()) { try { const text = fs.readFileSync(path.join(DATA, BACKUPS, day, rel), 'utf8'), value = JSON.parse(text); if (valid(value)) return { day, text, value }; } catch {} }
  return null;
}

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
// fallback: the state when there is no file yet (or nothing readable is left); valid(value): false = damaged too; backup false = a state that is
// harmful when old (waits, a restart in progress), only moved aside
export function readJson(file, fallback = null, { valid = isObject, backup = true, mode } = {}) {
  let error;
  try {
    const value = JSON.parse(patiently(() => fs.readFileSync(file, 'utf8'), ['EMFILE', 'ENFILE', 'EAGAIN', 'EBUSY']));
    if (valid(value)) return value;
    error = 'unexpected content';
  } catch (e) { if (e.code === 'ENOENT') return fallback; error = e.message; }
  const aside = setAside(file); if (!aside) HELD.add(file);
  const spare = backup ? fromBackup(file, valid) : null;
  if (spare && aside) try { writeFile(file, spare.text, { mode }); } catch (e) { error += `; ${e.message}`; } // right away: a crash before the next save must not leave the file missing
  report('damaged', file, { error, aside, backup: spare?.day || null });
  return spare ? spare.value : fallback;
}

// Delayed saving: `delay` ms after the last change, at most `max` ms after the first one (a long stream of changes is saved on the way too).
// A failed write does not stop the server, it is tried again every `retry` ms while the old file stays.
export function saver(file, write, { delay = 300, max = 3000, retry = 15e3 } = {}) {
  let timer = null, first = 0, failed = false;
  function run() {
    clearTimeout(timer); timer = null; first = 0;
    try { write(); failed = false; return true; }
    catch (e) { if (!failed) report('unsaved', file, { error: e.message }); failed = true; timer = setTimeout(run, retry); timer.unref?.(); return false; }
  }
  return {
    later() { const now = Date.now(); first ||= now; clearTimeout(timer); timer = setTimeout(run, Math.max(0, Math.min(delay, first + max - now))); },
    now: run, cancel() { clearTimeout(timer); timer = null; first = 0; }, waiting: () => !!timer,
  };
}
