// ▶ Run at a ```bash block in the chat (2026-12-06): the command runs on the server in the conversation folder, the output streams to the City tabs
// (SSE `run`, only City tabs, not mobile or the notch) and stays in memory, so the window under the block survives a re-render or a reload.
// Started only by a click in the app (onlyClick in server.js, CLICK_API in agents.js), the folder must be inside the allowed roots (files.js allowedDir).
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';

const MAX_OUT = 200 * 1024, MAX_RUNS = 30, TIMEOUT = 30 * 60e3, KILL_AFTER = 3000, FLUSH_MS = 120;
const runs = new Map(); // id → run (newest last)
let emitter = () => {}, dirAllowed = () => false, shell = null, env = () => process.env;
// macOS: zsh as in the Terminal. Linux: the user's bash or zsh, otherwise bash or sh. Windows: bash from Git (Claude Code needs it there too), never
// the bash.exe from System32 (that one is WSL with other paths)
export function defaultShell(platform = process.platform, e = process.env, exists = fs.existsSync) {
  if (platform === 'darwin') return '/bin/zsh';
  if (platform === 'win32') {
    const w = path.win32, list = [e.CLAUDE_CODE_GIT_BASH_PATH, ...[e.ProgramFiles, e['ProgramFiles(x86)'], e.LOCALAPPDATA && w.join(e.LOCALAPPDATA, 'Programs')].filter(Boolean).map((d) => w.join(d, 'Git', 'bin', 'bash.exe'))].filter(Boolean);
    return list.find((p) => exists(p)) || null;
  }
  return [/\/(bash|zsh)$/.test(e.SHELL || '') ? e.SHELL : null, '/bin/bash', '/bin/sh'].filter(Boolean).find((p) => exists(p)) || '/bin/sh';
}
const WIN = process.platform === 'win32';
// emit = sends an event to City tabs, allowed = (absolute folder) → true when inside the allowed roots
export function setRunCommand(o = {}) {
  if (o.emit) emitter = o.emit;
  if (o.allowed) dirAllowed = o.allowed;
  if (o.shell) shell = o.shell;
  if (o.env) env = o.env;
}
const error = (code, message) => Object.assign(new Error(message), { code });
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;
export const stripAnsi = (s) => String(s).replace(ANSI, '').replace(/\r\n/g, '\n').replace(/[^\n]*\r(?!\n)/g, ''); // \r alone = progress line rewritten in place
const pub = (r) => ({ id: r.id, key: r.key, command: r.command, path: r.path, status: r.status, code: r.code, signal: r.signal, start: r.start, end: r.end, out: r.out, cut: r.cut });

function append(r, text) {
  const s = stripAnsi(text); if (!s) return;
  r.out += s;
  if (r.out.length > MAX_OUT) { r.out = r.out.slice(-MAX_OUT); r.cut = true; } // keeps the end, the beginning is dropped
  r.pending += s;
  if (!r.flushT) r.flushT = setTimeout(() => flush(r), FLUSH_MS); // at most ~8 events per second per run
}
function flush(r) {
  clearTimeout(r.flushT); r.flushT = null;
  if (!r.pending) return;
  const chunk = r.pending.length > MAX_OUT ? r.pending.slice(-MAX_OUT) : r.pending; r.pending = '';
  emitter({ kind: 'run', id: r.id, key: r.key, chunk });
}

// { command, path, key } → public run; key = client binding (message id + block order), at most one running run per key
export function startRun({ command, path: dir, key } = {}) {
  const cmd = String(command || '').trim(), k = String(key || '').slice(0, 300);
  if (!cmd || cmd.length > 4000 || /\0/.test(cmd)) throw error(400, 'command');
  const abs = path.resolve(String(dir || '').replace(/^~(?=\/|$)/, os.homedir())); // floor paths in world.json are often ~/… (like /api/terminal)
  if (!dir || !fs.statSync(abs, { throwIfNoEntry: false })?.isDirectory()) throw error(400, 'folder');
  if (!dirAllowed(abs)) throw error(403, 'outside');
  const sh = shell || defaultShell(); if (!sh) throw error(500, 'Git Bash not found (https://git-scm.com/downloads/win)');
  for (const r of runs.values()) if (k && r.key === k && r.status === 'running') throw error(409, 'running');
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const r = { id, key: k, command: cmd, path: abs, status: 'running', code: null, signal: null, start: Date.now(), end: null, out: '', cut: false, pending: '', flushT: null };
  const child = spawn(sh, ['-lc', cmd], { cwd: abs, env: { ...env(), TERM: 'dumb', NO_COLOR: '1', CLICOLOR: '0' }, stdio: ['ignore', 'pipe', 'pipe'], detached: !WIN, windowsHide: true }); // detached = own process group; on Windows it would open a console window
  r.child = child;
  const out = new StringDecoder('utf8'), err = new StringDecoder('utf8'); // a character may be split between two chunks
  child.stdout.on('data', (b) => append(r, out.write(b)));
  child.stderr.on('data', (b) => append(r, err.write(b)));
  child.on('error', (e) => { append(r, `\n${e.message}\n`); finish(r, 127, null); });
  child.on('close', (code, signal) => { append(r, out.end() + err.end()); finish(r, code, signal); });
  r.timer = setTimeout(() => { append(r, '\n[timeout 30 min]\n'); stopRun(id); }, TIMEOUT);
  runs.set(id, r);
  while (runs.size > MAX_RUNS) { const old = [...runs.values()].find((x) => x.status !== 'running'); if (!old) break; runs.delete(old.id); }
  emitter({ kind: 'run', id, key: k, status: 'running', start: r.start, command: cmd });
  return pub(r);
}
function finish(r, code, signal) {
  if (r.status !== 'running') return;
  clearTimeout(r.timer); clearTimeout(r.killT);
  flush(r);
  r.code = code ?? (signal ? 128 : 1); r.signal = signal || null; r.end = Date.now();
  r.status = r.stopped ? 'stopped' : r.code === 0 ? 'done' : 'error';
  r.child = null;
  emitter({ kind: 'run', id: r.id, key: r.key, status: r.status, code: r.code, end: r.end });
}
// to the whole process group (the shell and its children); Windows has no groups, there taskkill ends the tree
const kill = (r, sig) => { if (WIN && r.child) return void spawnSync('taskkill', ['/pid', String(r.child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); try { process.kill(-r.child.pid, sig); } catch { try { r.child?.kill(sig); } catch { /* already gone */ } } };
// SIGTERM, after 3 s SIGKILL
export function stopRun(id) {
  const r = runs.get(String(id || ''));
  if (!r) throw error(404, 'missing');
  if (r.status !== 'running' || !r.child) return pub(r);
  r.stopped = true;
  kill(r, 'SIGTERM');
  r.killT = setTimeout(() => { if (r.status === 'running') kill(r, 'SIGKILL'); }, KILL_AFTER);
  return pub(r);
}
export const runState = (id) => { const r = runs.get(String(id || '')); if (!r) throw error(404, 'missing'); return pub(r); };
export const listRuns = () => ({ runs: [...runs.values()].map(pub) });
export function stopAllRuns() { for (const r of runs.values()) if (r.status === 'running') try { stopRun(r.id); } catch { /* ignore */ } }
// right before the server exits: the SIGKILL from stopRun would no longer come and a command that ignores SIGTERM would stay running
export function killAllRuns() { for (const r of runs.values()) if (r.status === 'running') { r.stopped = true; kill(r, 'SIGKILL'); } }
