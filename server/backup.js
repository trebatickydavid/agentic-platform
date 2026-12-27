// backup.js – daily copy of the City's state (2026-12-26): .json and .jsonl from data/ and data/messages/ into data/backups/<YYYY-MM-DD>/, the last 7.
// Not copied: images and attachments (hundreds of MB, they never change), files with keys (lock, test key, paired phones, notch) and files that
// would do harm when old (waits, a restart in progress, the mark of a running server, an update in progress).
// On APFS a copy is a clone (no space, no time). A changed .json is read first: a damaged one is replaced by its previous good copy and reported,
// so damage never spreads over all the days. A day appears only when it is complete (written into .<day>.partial and renamed).
// Restore: `npm run restore -- <day>` (scripts/restore.mjs), only with the server stopped. The state before it goes to data/backups/before-restore-<time>/,
// which is never deleted by itself and can be restored the same way. Test: tests/backup.test.mjs.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { BACKUPS, backupDays } from './store.js';

export const KEEP_DAYS = 7;
const PRIVATE = ['devices.json', 'lock.json', 'notch.json', 'zariadenia.json', 'zamok.json']; // keys and paired devices (the last two: names before the data migration)
const SHORT_LIVED = ['wakeups.json', 'restart.json', 'crashes.json', 'update.json', 'update-world.json'];
const SKIP = new Set([...PRIVATE, ...SHORT_LIVED]);
const localDay = (d) => d.toLocaleDateString('sv-SE');
const stampOf = (d) => d.toLocaleString('sv-SE').replace(' ', '-').replace(/:/g, '');
const names = (dir, re) => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && re.test(e.name)).map((e) => e.name).sort(); } catch { return []; } };
// files that make up the state, relative to data/ (or to one backup)
export const stateFiles = (dir) => [...names(dir, /^[^.].*\.jsonl?$/).filter((f) => !SKIP.has(f)), ...names(path.join(dir, 'messages'), /^[^.].*\.json$/).map((f) => 'messages/' + f)];

async function copy(src, dst, st) { // a clone when the file system can, otherwise bytes; the time stays, by it the next backup knows what changed
  await fs.promises.copyFile(src, dst, fs.constants.COPYFILE_FICLONE);
  await fs.promises.utimes(dst, st.atime, st.mtime);
}
const readable = async (f) => { try { JSON.parse(await fs.promises.readFile(f, 'utf8')); return true; } catch { return false; } };

let running = null; // one backup at a time
// → { day, files, damaged: [rel] } | { day, exists: true }
export function backup(o) { return (running ||= make(o).finally(() => { running = null; })); }
async function make({ data, now = new Date(), keep = KEEP_DAYS, problem = () => {} }) {
  const day = localDay(now), root = path.join(data, BACKUPS), dest = path.join(root, day);
  if (fs.existsSync(dest)) return { day, exists: true };
  const tmp = path.join(root, `.${day}.partial`), days = backupDays(data), damaged = [];
  fs.rmSync(tmp, { recursive: true, force: true }); // left by a backup that was interrupted
  fs.mkdirSync(path.join(tmp, 'messages'), { recursive: true, mode: 0o700 });
  const files = stateFiles(data); let i = 0, n = 0;
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (i < files.length) {
      const rel = files[i++], src = path.join(data, rel), dst = path.join(tmp, rel), before = days[0] ? path.join(root, days[0], rel) : null;
      const st = await fs.promises.stat(src).catch(() => null); if (!st) continue; // deleted meanwhile
      const old = before && await fs.promises.stat(before).catch(() => null);
      const same = old && old.size === st.size && Math.abs(old.mtimeMs - st.mtimeMs) < 2;
      if (!same && rel.endsWith('.json') && !(await readable(src))) {
        damaged.push(rel);
        for (const d of days) { const f = path.join(root, d, rel), s = await fs.promises.stat(f).catch(() => null); if (s && await readable(f)) { await copy(f, dst, s); n++; break; } }
        continue;
      }
      await copy(src, dst, st); n++;
    }
  }));
  fs.renameSync(tmp, dest);
  for (const d of backupDays(data).slice(keep)) fs.rmSync(path.join(root, d), { recursive: true, force: true }); // only whole days, never before-restore-*
  for (const file of damaged) problem({ kind: 'damaged', file, error: 'cannot be read, the backup keeps its previous copy' });
  return { day, files: n, damaged };
}

// At server start and then whenever a new day begins (checked every 30 min, a sleeping Mac catches up after wake). → a function that makes today's
// backup right now (or waits for the one in progress)
export function startBackups({ data, problem, first = 60e3, every = 30 * 60e3, log = console.log }) {
  const run = () => backup({ data, problem }).then((r) => { if (!r.exists) log(`backup: ${r.files} files in data/${BACKUPS}/${r.day}${r.damaged.length ? `, damaged: ${r.damaged.join(', ')}` : ''}`); return r; });
  const quiet = () => run().catch((e) => { console.error('backup:', e.message); problem?.({ kind: 'backup', file: BACKUPS, error: e.message }); });
  setTimeout(quiet, first).unref(); setInterval(quiet, every).unref();
  return run;
}

// what can be restored, the newest first: days and the states put aside by an earlier restore
export function backups(data) {
  let aside = []; try { aside = fs.readdirSync(path.join(data, BACKUPS)).filter((d) => d.startsWith('before-restore-')).sort().reverse(); } catch {}
  return [...backupDays(data), ...aside].map((name) => ({ name, files: stateFiles(path.join(data, BACKUPS, name)).length }));
}
// Does the server of this data/ run? By its mark in crashes.json (pid, port), or by the port alone (a server older than the mark). → description or null
export async function serverRunning(data, port) {
  let mark = null; try { mark = JSON.parse(fs.readFileSync(path.join(data, 'crashes.json'), 'utf8')).running; } catch {}
  if (mark?.pid && process.platform !== 'win32') { try { if (/\bserver\.js\b/.test(execFileSync('ps', ['-p', String(mark.pid), '-o', 'command='], { encoding: 'utf8' }))) return `pid ${mark.pid}, port ${mark.port}`; } catch {} } // no such process, or its number belongs to another program now
  const p = mark?.port || port;
  return await new Promise((ok) => { const c = net.connect({ port: p, host: '127.0.0.1' }); c.once('connect', () => { c.destroy(); ok(`port ${p}`); }).once('error', () => ok(null)); });
}
// Replaces the state in data/ by a backup (the caller has made sure the server does not run). Everything is copied aside first; files that the
// backup does not have (newer conversations) stay on the disk. → { files, aside, skipped: [damaged files of the backup] }
export function restore({ data, name, now = new Date() }) {
  const root = path.join(data, BACKUPS), from = path.join(root, String(name || ''));
  if (!backups(data).some((b) => b.name === name)) throw Object.assign(new Error(`no backup "${name}"`), { code: 'NO_BACKUP' });
  const files = stateFiles(from), skipped = files.filter((f) => { if (!f.endsWith('.json')) return false; try { JSON.parse(fs.readFileSync(path.join(from, f), 'utf8')); return false; } catch { return true; } });
  if (!files.length || skipped.includes('conversations.json')) throw Object.assign(new Error(`the backup "${name}" is damaged`), { code: 'DAMAGED' });
  let aside = `before-restore-${stampOf(now)}`; for (let i = 2; fs.existsSync(path.join(root, aside)); i++) aside = `before-restore-${stampOf(now)}-${i}`;
  const to = path.join(root, aside);
  fs.mkdirSync(path.join(to, 'messages'), { recursive: true, mode: 0o700 });
  for (const f of stateFiles(data)) { const st = fs.statSync(path.join(data, f)); fs.copyFileSync(path.join(data, f), path.join(to, f), fs.constants.COPYFILE_FICLONE); fs.utimesSync(path.join(to, f), st.atime, st.mtime); }
  for (const f of ['wakeups.json', 'restart.json']) if (fs.existsSync(path.join(data, f))) fs.renameSync(path.join(data, f), path.join(to, f)); // belong to the newer state
  fs.mkdirSync(path.join(data, 'messages'), { recursive: true });
  for (const f of files) {
    if (skipped.includes(f)) continue;
    const tmp = path.join(data, f + '.tmp'), st = fs.statSync(path.join(from, f));
    fs.copyFileSync(path.join(from, f), tmp, fs.constants.COPYFILE_FICLONE); fs.utimesSync(tmp, st.atime, st.mtime); fs.renameSync(tmp, path.join(data, f));
  }
  return { files: files.length - skipped.length, aside, skipped };
}
