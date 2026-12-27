// crashes.js – what stopped the server (2026-12-26). The first import of server.js, so it also sees an error while the other modules load
// (on 2026-11-27 the server fell 65 times in a row and nobody knew).
// uncaughtException  = the state is saved (onCrash), a line in the log and in data/crashes.json, the process ends with code 1 and launchd (systemd…)
//                      starts it again. Going on would be worse: after an unknown error nobody knows what state the server is in.
// unhandledRejection = only the log and a count, the server goes on (one failed promise is not worth killing the running turns).
// data/crashes.json: { total, crashes: [{ when, last, times, kind: 'exception' | 'killed', error, where, stack, up }], rejections: { total, last… },
//   problems: [{ when, kind, file… }] (store.js), running: { pid, port, from } }. The same error in a row is one row with `times`. `running` disappears
//   on a clean end, so after a kill -9 or a power cut the next start adds a row 'killed'. Shown in Settings later (phase 7), so far only written.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson, setStore, writeJson } from './store.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url))), DATA = path.join(ROOT, 'data'), FILE = path.join(DATA, 'crashes.json');
const SELFTEST = process.argv.includes('--selftest') || process.argv.includes('--skuska'); // writes nothing to data/
const FROM = Date.now(), MAX = 50, SAME_MS = 10 * 60e3; // a crash loop = the same error again within 10 min of the previous one
let S = null, dying = false;
const cleanup = [];

const load = () => (S ||= { total: 0, crashes: [], rejections: { total: 0 }, problems: [], ...readJson(FILE, {}) });
const save = () => { if (!SELFTEST) try { writeJson(FILE, S); } catch (e) { console.error('crashes.json:', e.message); } };
// "ReferenceError: os is not defined" + the first own line of the stack (server.js:139)
const describe = (e) => {
  const stack = String(e?.stack || e), where = (stack.split('\n').find((l) => /^\s+at /.test(l) && !/node:|node_modules/.test(l)) || '').match(/([\w.-]+\.m?js:\d+)/)?.[1] || '';
  return { error: String(e?.message || e).split('\n')[0].slice(0, 300), where, stack: stack.slice(0, 2000) };
};
function add(kind, e) {
  load(); const now = Date.now(), d = describe(e), last = S.crashes[0]; S.total++;
  if (last && last.kind === kind && last.error === d.error && last.where === d.where && now - last.last < SAME_MS) { last.times++; last.last = now; last.up = Math.round((now - FROM) / 1000); }
  else S.crashes.unshift({ when: now, last: now, times: 1, kind, ...d, up: Math.round((now - FROM) / 1000) });
  S.crashes = S.crashes.slice(0, MAX);
}

function crash(e, origin) {
  if (dying) return; dying = true; // an error while saving must not start this again
  console.error(`--- ${new Date().toLocaleString('sv-SE')} the server crashed (${origin || 'uncaughtException'}):`, e);
  if (!SELFTEST) {
    for (const f of cleanup) { try { f(); } catch (x) { console.error('saving after the crash:', x.message); } }
    try { add('exception', e); delete S.running; save(); } catch (x) { console.error('crashes.json:', x.message); }
  }
  process.exit(1);
}
process.on('uncaughtException', crash);
process.on('unhandledRejection', (e) => {
  console.error('unhandled rejection:', e);
  if (SELFTEST || dying) return;
  load(); S.rejections = { total: (S.rejections?.total || 0) + 1, last: Date.now(), ...describe(e) }; save();
});

export const onCrash = (f) => { cleanup.push(f); }; // save the state, stop helper processes; synchronous, the process ends right after
// after the port is known to be free (server.js): a mark left by a server that is gone means it did not end cleanly
export function started({ port } = {}) {
  setStore({ data: DATA, problem }); load();
  if (S.running) { S.total++; S.crashes.unshift({ when: S.running.from, last: Date.now(), times: 1, kind: 'killed', error: `the server (pid ${S.running.pid}) ended without saving: kill -9, power cut or a system crash`, where: '', stack: '', up: null }); S.crashes = S.crashes.slice(0, MAX); }
  S.running = { pid: process.pid, port, from: FROM }; save();
}
export function ended() { if (!S) return; delete S.running; save(); } // a clean end (restart, SIGTERM)
export function problem(p) { load(); S.problems = [{ when: Date.now(), ...p }, ...(S.problems || []).filter((x) => x.kind !== p.kind || x.file !== p.file)].slice(0, MAX); save(); } // the same one again only gets a new time
export function crashState() { const { total, crashes, rejections, problems } = load(); return { total, crashes, rejections, problems }; }
