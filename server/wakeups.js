// wake_when (2026-11-28): the agent asks the server to wake it (a new turn in the same conversation) when a long detached job finishes
// (file stops growing / process is gone). The server polls every 30 s (no Claude involved); waits are kept in data/wakeups.json (survive a restart).
// 2026-12-26: a wait is deleted only after the agent really got its turn (3 wake-ups were lost); a failed one is tried again and the thread says why.
// "The process is gone" only when pgrep says so, any other error means "not known yet".
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { readJson, saveJson } from './store.js';

const EVERY = 30e3, DEFAULT_MIN = 180, MAX_MIN = 360, MAX_TRIES = 6;
let FILE = null, host = null, WAITS = [], timer = null, busy = false;

const save = () => { if (FILE) saveJson(FILE, WAITS); };
const expand = (p) => String(p || '').trim().replace(/^~(?=\/|$)/, os.homedir());
// true = such a process runs, false = pgrep found none (code 1), null = pgrep could not tell (a bad pattern, no pgrep on this system)
const probe = (pattern) => new Promise((done) => execFile('pgrep', ['-f', '--', pattern], (e, out) => done(!e ? String(out).trim() !== '' : e.code === 1 ? false : null)));
const plain = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// the pattern as plain text ("video (1).mp4") and also as the regular expression it may be ("render.*mp4"): it runs when either finds it
// One after the other: pgrep leaves out only itself, two at once find the pattern on each other's command line and the job would never end.
export async function processRuns(pattern) {
  const text = await probe(plain(pattern)); if (text) return true;
  if (plain(pattern) !== pattern && await probe(pattern)) return true;
  if (text === null) throw new Error(`pgrep cannot look for "${pattern}"`);
  return false;
}

// host: { data, exists(convId), wake(w, reason: 'done' | 'timeout') -> Promise (rejects = the agent did not get the turn, with { postponed: true } = not now, ask again on every check), failed?(w, error) = given up }
export function init(h) {
  host = h; FILE = path.join(h.data, 'wakeups.json');
  WAITS = readJson(FILE, [], { valid: Array.isArray, backup: false }); // an old copy would wake agents for jobs finished long ago
  if (WAITS.length) start();
}

function start() { if (!timer) { timer = setInterval(tick, EVERY); timer.unref?.(); } }

export function register({ conv, floor, agent, file, process: proc, message, timeoutMinutes }) {
  const f = file ? path.resolve(expand(file)) : '', p = String(proc || '').trim();
  if (!f && !p) return { error: 'noCondition' };
  if (p && p.length < 3) return { error: 'shortProcess' };
  const min = Math.min(MAX_MIN, Math.max(1, Math.round(Number(timeoutMinutes) || DEFAULT_MIN)));
  const w = { id: 'w' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), conv, floor, agent, file: f, process: p, message: String(message || '').trim(), created: Date.now(), deadline: Date.now() + min * 60e3, size: -1, stable: 0 };
  WAITS.push(w); save(); start();
  return { wait: w, minutes: min };
}

export function cancelFor(conv) { const n = WAITS.length; WAITS = WAITS.filter((w) => w.conv !== conv); if (WAITS.length !== n) save(); return n - WAITS.length; }
export const pending = () => WAITS.length;
// a floor got another id (agents.js moveFloors)
export function moveFloors(map) { let n = 0; for (const w of WAITS) if (map.has(w.floor)) { w.floor = map.get(w.floor); n++; } if (n) save(); return n; }

async function check(w) { // true = condition met
  if (w.file) {
    let size = -1; try { size = fs.statSync(w.file).size; } catch {}
    if (size < 0) { w.size = -1; w.stable = 0; return false; }
    w.stable = size === w.size ? w.stable + 1 : 0; w.size = size;
    if (w.stable < 1) return false; // size unchanged in 2 checks in a row
  }
  if (w.process && await processRuns(w.process)) return false;
  return true;
}

const drop = (w) => { WAITS = WAITS.filter((x) => x !== w); save(); };
async function tick() {
  if (busy) return; busy = true;
  try {
    for (const w of [...WAITS]) {
      if (!host.exists(w.conv)) { drop(w); continue; }
      if (w.next && Date.now() < w.next) continue;
      let reason = w.reason || null; // met before, only the wake-up did not get through
      if (!reason) { try { if (await check(w)) reason = 'done'; } catch (e) { if (!w.warned) console.warn('wakeups check:', e.message); w.warned = true; } }
      if (!reason && Date.now() >= w.deadline) reason = 'timeout';
      if (!reason || !WAITS.includes(w)) continue; // cancelled while it was being checked
      try { await host.wake(w, reason); drop(w); }
      catch (e) {
        if (e.postponed) { if (!w.reason) { w.reason = reason; save(); } continue; }
        console.warn('wakeups wake:', e.message);
        w.reason = reason; w.tries = (w.tries || 0) + 1; w.next = Date.now() + w.tries * 60e3; // after 1, 2, 3… minutes, also after a restart
        if (w.tries < MAX_TRIES) { save(); continue; }
        drop(w); try { host.failed?.(w, e); } catch {}
      }
    }
  } finally { busy = false; }
  if (!WAITS.length && timer) { clearInterval(timer); timer = null; }
}
export const tickNow = () => tick(); // for tests
