// ▶ Run at a bash block (server/run-command.js): start, output stream, exit code, stop, nothing left after the server exits, folder outside
// the roots, click-only routes.
// Temp dirs only, no Claude, no network, no dependence on today's date.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startRun, stopRun, runState, listRuns, setRunCommand, stripAnsi, stopAllRuns, defaultShell } from '../server/run-command.js';

// which shell: macOS zsh, Linux the user's bash or zsh and never fish, Windows bash from Git and never the one of WSL
{
  const only = (...l) => (p) => l.includes(p), GB = 'C:\\Program Files\\Git\\bin\\bash.exe';
  assert.equal(defaultShell('darwin', {}, only()), '/bin/zsh');
  assert.equal(defaultShell('linux', { SHELL: '/usr/bin/zsh' }, only('/usr/bin/zsh', '/bin/bash')), '/usr/bin/zsh');
  assert.equal(defaultShell('linux', { SHELL: '/usr/bin/fish' }, only('/usr/bin/fish', '/bin/bash')), '/bin/bash');
  assert.equal(defaultShell('linux', {}, only('/bin/sh')), '/bin/sh');
  assert.equal(defaultShell('win32', { ProgramFiles: 'C:\\Program Files' }, only(GB)), GB);
  assert.equal(defaultShell('win32', { ProgramFiles: 'C:\\Program Files', CLAUDE_CODE_GIT_BASH_PATH: 'D:\\g\\bash.exe' }, only(GB, 'D:\\g\\bash.exe')), 'D:\\g\\bash.exe');
  assert.equal(defaultShell('win32', { ProgramFiles: 'C:\\Program Files' }, only()), null);
}
if (process.platform === 'win32') { console.log('run-command: ok (only the choice of the shell, the rest needs /bin/sh)'); process.exit(0); }

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'run-command-')));
const inside = path.join(tmp, 'proj'); fs.mkdirSync(inside);
const outside = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'run-outside-')));
const events = [];
setRunCommand({ emit: (e) => events.push(e), allowed: (d) => d === inside || d.startsWith(inside + path.sep), shell: '/bin/sh', env: () => ({ PATH: process.env.PATH }) });
const done = (id, ms = 10000) => new Promise((res, rej) => {
  const t0 = Date.now(), tick = () => { const r = runState(id); if (r.status !== 'running') return res(r); if (Date.now() - t0 > ms) return rej(new Error('timeout ' + id)); setTimeout(tick, 30); }; tick();
});
const fail = (f, code) => assert.throws(f, (e) => e.code === code, `expected error ${code}`);

try {
  // echo: output, stream events, exit 0, cwd = the folder
  const a = startRun({ command: 'echo ahoj; pwd; echo err 1>&2', path: inside, key: 'conv:3:0' });
  assert.equal(a.status, 'running');
  const ra = await done(a.id);
  assert.equal(ra.status, 'done'); assert.equal(ra.code, 0);
  assert.match(ra.out, /ahoj\n/); assert.ok(ra.out.includes(inside), 'runs in the given folder'); assert.match(ra.out, /err/, 'stderr in the same output');
  const ev = events.filter((e) => e.id === a.id);
  assert.equal(ev[0].status, 'running'); assert.equal(ev.at(-1).status, 'done'); assert.equal(ev.at(-1).key, 'conv:3:0');
  assert.equal(ev.filter((e) => e.chunk).map((e) => e.chunk).join(''), ra.out, 'chunks add up to the output');

  // non-zero exit = error with the code; stdin is closed (read gets EOF, no hang)
  const b = startRun({ command: 'read x; echo "got:$x"; exit 3', path: inside, key: 'conv:3:1' });
  const rb = await done(b.id);
  assert.equal(rb.status, 'error'); assert.equal(rb.code, 3); assert.match(rb.out, /got:/);

  // ANSI colours and \r progress lines are stripped
  assert.equal(stripAnsi('\x1b[31mred\x1b[0m ok\n'), 'red ok\n');
  assert.equal(stripAnsi('10%\r50%\r100%\n'), '100%\n');

  // stop: SIGTERM to the process group, status stopped; the same key cannot run twice at once
  const c = startRun({ command: 'echo start; sleep 30', path: inside, key: 'conv:4:0' });
  fail(() => startRun({ command: 'echo x', path: inside, key: 'conv:4:0' }), 409);
  await new Promise((r) => setTimeout(r, 200));
  stopRun(c.id);
  const rc = await done(c.id, 6000);
  assert.equal(rc.status, 'stopped'); assert.match(rc.out, /start/);

  // a character split between two writes arrives whole, stdout and stderr each on its own; an unfinished one at the end shows as a replacement mark
  const d = startRun({ command: `printf '\\304'; printf '\\305' 1>&2; sleep 0.1; printf '\\215 \\360\\237'; printf '\\276' 1>&2; sleep 0.1; printf '\\230\\200 ok\\n\\304'`, path: inside, key: 'conv:5:0' });
  const rd = await done(d.id);
  assert.ok(rd.out.includes('ž'), 'stderr: ' + rd.out); assert.equal(rd.out.replace('ž', ''), 'č 😀 ok\n\ufffd');

  // the server exits right after the stop: a command that ignores SIGTERM and its child must not stay running
  const code = `import fs from 'node:fs'; import { setRunCommand, startRun, stopAllRuns, killAllRuns } from ${JSON.stringify(new URL('../server/run-command.js', import.meta.url).href)};
    setRunCommand({ allowed: () => true, shell: '/bin/sh', emit: (e) => { if (e.chunk) { fs.writeSync(1, e.chunk); stopAllRuns(); killAllRuns(); process.exit(0); } } });
    startRun({ command: "trap '' TERM; sleep 60 & echo $$ $!; wait", path: ${JSON.stringify(inside)}, key: 'k' });`;
  const pids = execFileSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' }).trim().split(' ').map(Number);
  assert.equal(pids.length, 2); assert.ok(pids.every((p) => p > 1), 'pids of the shell and its child: ' + pids);
  const left = () => pids.filter((p) => { try { process.kill(p, 0); return true; } catch { return false; } });
  for (let i = 0; i < 40 && left().length; i++) await new Promise((r) => setTimeout(r, 50));
  const survived = left(); for (const p of survived) process.kill(p, 'SIGKILL');
  assert.deepEqual(survived, [], 'still running after the server exit');

  // folder outside the allowed roots, missing folder, empty command, unknown run
  fail(() => startRun({ command: 'echo x', path: outside, key: 'k' }), 403);
  fail(() => startRun({ command: 'echo x', path: path.join(tmp, 'missing'), key: 'k' }), 400);
  fail(() => startRun({ command: '  ', path: inside, key: 'k' }), 400);
  fail(() => runState('nope'), 404);
  // ~/… from world.json is expanded to the home folder (the home itself is outside the test roots → 403, not 400 "missing folder")
  fail(() => startRun({ command: 'echo x', path: '~', key: 'k' }), 403);
  assert.equal(listRuns().runs.length, 4);

  // only by a click: both POST routes are in onlyClick of server.js and in the agent hook (CLICK_API in agents.js)
  const server = fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  const core = server.slice(server.indexOf('const onlyClickCore'), server.indexOf('});', server.indexOf('const onlyClickCore')));
  for (const r of ['start', 'stop']) assert.ok(core.includes(`'/api/run/${r}'`), `onlyClick: /api/run/${r}`);
  const agents = fs.readFileSync(new URL('../server/agents.js', import.meta.url), 'utf8');
  const click = new RegExp(/const CLICK_API = \/(.*)\/;/.exec(agents)[1]);
  for (const r of ['start', 'stop']) assert.ok(click.test(`curl -X POST http://127.0.0.1:4747/api/run/${r}`), `CLICK_API: /api/run/${r}`);
  for (const r of ['conv/rewind', 'conv/worktree-merge', 'conv/worktree-discard', 'worktrees', 'memory/delete', 'memory/promote', 'sandbox', 'app-sessions/open']) assert.ok(click.test(`curl -X POST http://127.0.0.1:4747/api/${r}`), `CLICK_API: /api/${r}`);
  assert.ok(!click.test('curl http://127.0.0.1:4747/api/run'), 'GET state stays readable');
  console.log('run-command: ok');
} finally {
  stopAllRuns();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); fs.rmSync(outside, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
