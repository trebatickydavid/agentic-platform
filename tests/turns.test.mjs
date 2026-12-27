// tests/turns.test.mjs – life of a turn in agents.js with a fake SDK (fake-sdk.mjs): messages of the City itself get through also with a large context,
// Stop works when the CLI is stuck, two cards at once, a process in the background does not hold the turn, a restart does not kill working employees and
// loses no queued message, what a crash interrupted is visible, one turn per conversation. No Claude, no network, everything in a temporary folder.
import { register } from 'node:module';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const T = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'turns-'))), DATA = path.join(T, 'data'), FLOOR = path.join(T, 'floor');
Object.assign(process.env, { HOME: T, USERPROFILE: T, AGENTIC_LANG: 'en', AGENTIC_WORKTREES_DIR: path.join(T, 'copies') }); // before the imports: nothing of the user is read
fs.mkdirSync(path.join(DATA, 'messages'), { recursive: true }); fs.mkdirSync(FLOOR);
register('./fake-sdk-hooks.mjs', import.meta.url);
const F = await import('./fake-sdk.mjs'), A = await import('../server/agents.js'), W = await import('../server/wakeups.js');
const { until } = F, wait = (ms) => new Promise((ok) => setTimeout(ok, ms));

const P = { id: 'projects/test', n: 'Test', path: FLOOR, building: 'Projects' }, big = { total: 600000, max: 1000000 }, now = Date.now();
const conv = (id, o = {}) => ({ id, sid: `10000000-0000-4000-8000-${id.replace(/\D/g, '').padStart(12, '0')}`, cwd: FLOOR, floor: P.id, agent: 'lead', title: id, parent: null, created: now - 9e6, changed: now - 9e6, endTurn: now - 9e6, context: 0, status: 'done', count: 2, ...o });
const thread = (id, list) => fs.writeFileSync(path.join(DATA, 'messages', id + '.json'), JSON.stringify(list.map((s, i) => ({ i, ...s }))));
const approve = (id, tool) => ({ type: 'approve', id, tool, key: null, what: 'x', where: 'y', content: 'z' });
// the state a stopped server left behind: k3 was in the middle of a turn, k4 and k6 waited on a card, k5 for the Claude app
const list = [conv('k1', { breakdown: big }), conv('k2', { breakdown: big }), conv('k3', { status: 'running' }), conv('k31', { status: 'running', parent: 'k3', sid: null, agent: 'helper', delegateIndex: 2 }),
  conv('k4', { status: 'pending' }), conv('k5', { status: 'running', waitsApp: true }), conv('k6', { status: 'pending', mode: 'plan' }), conv('k7', { breakdown: big }), conv('k8'), conv('k9')];
fs.writeFileSync(path.join(DATA, 'conversations.json'), JSON.stringify({ conversations: list }));
thread('k3', [{ type: 'user', text: 'go' }, { type: 'assistant', text: 'half an ans', writing: true }, { type: 'delegate', who: 'helper', title: 'task', thread: 'k31', status: 'running' }, { type: 'steps', steps: [{ n: 'Bash', d: 'ls' }], running: true }]);
thread('k4', [{ type: 'user', text: 'go' }, approve('p4', 'Write')]); thread('k6', [{ type: 'user', text: 'plan it' }, approve('p6', 'ExitPlanMode')]);
thread('k8', [{ type: 'user', text: 'first', uuid: 'u8' }, { type: 'assistant', text: 'answer' }]);
thread('k9', [{ type: 'user', text: 'go' }, approve('p9', 'Edit')]);
fs.writeFileSync(path.join(DATA, 'pending-cards.json'), JSON.stringify({ p9: { type: 'approve', conv: 'k9', i: 1, floor: P.id, tool: 'Edit', enter: { file_path: 'z' }, when: now }, p4: { type: 'approve', conv: 'k4', i: 1, floor: P.id, tool: 'Write', enter: {}, when: now }, p6: { type: 'approve', conv: 'k6', i: 1, floor: P.id, tool: 'ExitPlanMode', enter: { plan: 'x' }, when: now } }));
fs.writeFileSync(path.join(DATA, 'restart.json'), JSON.stringify({ conv: 'k1', sid: list[0].sid, reason: 'test', time: now }));
fs.writeFileSync(path.join(T, 'job.txt'), 'finished');
fs.writeFileSync(path.join(DATA, 'wakeups.json'), JSON.stringify([{ id: 'w1', conv: 'k2', floor: P.id, agent: 'lead', file: path.join(T, 'job.txt'), process: '', message: 'the job is over', created: now, deadline: now + 9e6, size: -1, stable: 0 }]));

const states = []; // [id, status] from the events
let floorGone = false, ended = 0;
const CC = { id: 'control-center', n: 'Control center', path: FLOOR }, ROOT = path.join(T, 'app'); // restart_server: the self-test is a server.js that ends well
fs.mkdirSync(ROOT); fs.writeFileSync(path.join(ROOT, 'server.js'), 'console.log("ok")'); process.env.XPC_SERVICE_NAME = 'local.agentic-platform';
A.setAgents({ withoutModels: true, data: DATA, root: ROOT, end: () => { ended = Date.now(); }, findFloor: (id) => (id === CC.id ? CC : id === P.id && !floorGone ? P : null), emit: (e) => { if (e.kind === 'conv') states.push([e.conv.id, e.conv.status]); }, limits: () => {}, stopMs: 300, quietMs: 300 });
const of = async (id) => (await A.conversationDetail(id)), status = async (id) => (await of(id)).conv.status, info = async (id) => (await of(id)).messages.filter((s) => s.type === 'info').map((s) => s.text).join('\n');
const turnOf = (text) => F.turns.find((t) => t.texts().some((x) => x.includes(text)));
const start = async (text) => { const k = await A.sendMessage({ floor: P.id, text }); const t = await until('the turn starts', () => turnOf(text)); t.init(); await until('sid', async () => (await of(k.id)).conv.sid); return [k.id, t]; };
const sleep = { task_id: 'b1', task_type: 'local_bash', description: 'npm run dev' };

let failed = 0;
async function test(name, f) {
  let t; try { await Promise.race([f(), new Promise((_, no) => { t = setTimeout(() => no(new Error('time limit')), 9000); })]); } catch (e) { failed++; console.error(`✗ ${name}: ${String(e.message).split('\n')[0]}`); } finally { clearTimeout(t); }
}

await test('after a crash: the interrupted turn says so, its employee is not done, nothing is being written', async () => {
  assert.equal(await status('k3'), 'error'); assert.match(await info('k3'), /interrupted because the server stopped/);
  const m = (await of('k3')).messages; assert.equal(m[1].writing, false); assert.equal(m[3].running, false); assert.equal(m[2].status, 'error');
  assert.equal(await status('k31'), 'error');
});
await test('after a crash: a surviving card waits for the user, waiting for the Claude app is over', async () => {
  assert.equal(await status('k4'), 'reply'); assert.equal(await status('k6'), 'reply'); assert.equal(await status('k5'), 'done'); assert.match(await info('k5'), /Claude app/);
  assert.equal(A.decide('p4', 'reject'), true); assert.equal(await status('k4'), 'done', 'a rejected card leaves nothing to wait for');
});
await test('a plan approved after a restart ends the Plan mode', async () => {
  assert.equal(A.decide('p6', 'allow'), true); const t = await until('a turn', () => turnOf('approved the plan'));
  assert.equal(t.options.permissionMode, 'default'); t.init().say('Working on it.').result(); await until('done', async () => (await status('k6')) === 'done');
});
await test('the warning about a large context stays for the user, also when the request pretends to be the server', async () => {
  await assert.rejects(() => A.sendMessage({ id: 'k7', text: 'next', fromServer: true }), (e) => e.code === 428);
});
await test('wake_when: a failed wake-up is not lost, the thread says why, then it gets through a large context', async () => {
  floorGone = true; await W.tickNow(); await W.tickNow(); floorGone = false;
  assert.equal(W.pending(), 1, 'the wait stays'); assert.match(await info('k2'), /could not be woken/);
  const saved = JSON.parse(fs.readFileSync(path.join(DATA, 'wakeups.json'), 'utf8')); assert.equal(saved[0].reason, 'done');
  const real = Date.now; Date.now = () => real() + 120e3; try { await W.tickNow(); } finally { Date.now = real; }
  const t = await until('the turn', () => turnOf('the job is over')); assert.equal(W.pending(), 0); assert.equal(await status('k2'), 'running');
  t.init().say('Thanks.').result(); await until('done', async () => (await status('k2')) === 'done');
});
await test('two cards at once: after the first one it still waits', async () => {
  const [id, t] = await start('two cards'); t.use('Write', { file_path: 'a', content: '1' }, 't1').use('Write', { file_path: 'b', content: '2' }, 't2');
  const a = t.ask('Write', { file_path: 'a', content: '1' }, 't1'), b = t.ask('Write', { file_path: 'b', content: '2' }, 't2');
  const cards = await until('two cards', async () => { const c = (await of(id)).messages.filter((s) => s.type === 'approve'); return c.length === 2 && c; });
  assert.equal(await status(id), 'pending'); A.decide(cards[0].id, 'allow'); await a; assert.equal(await status(id), 'pending', 'the second card waits');
  A.decide(cards[1].id, 'allow'); await b; assert.equal(await status(id), 'running'); t.say('Done.').result(); await until('done', async () => (await status(id)) === 'done');
});
await test("an employee's card does not make the lead wait, a restart waits for a working employee, an unfinished one is an error", async () => {
  const [id, t] = await start('with an employee');
  t.use('Agent', { subagent_type: 'helper', description: 'one', prompt: 'p', run_in_background: true }, 'a1').returns('a1', 'Async agent launched', { tool_use_result: { status: 'async_launched' } }).background([{ task_id: 'x', task_type: 'local_agent', description: 'one' }]);
  const d = await until('the task', async () => (await of(id)).messages.find((s) => s.type === 'delegate')); t.use('Bash', { command: 'ls x' }, 't3', 'a1');
  await until('its step', async () => (await of(d.thread)).messages.some((s) => s.type === 'steps'));
  const questions = t.ask('AskUserQuestion', { questions: [{ question: 'Which one?', options: [{ label: 'A' }, { label: 'B' }] }] }, 't4');
  const q = await until('questions', async () => (await of(id)).messages.find((s) => s.type === 'questions'));
  assert.equal(await status(id), 'pending'); assert.equal(await status(d.thread), 'running'); assert.equal(A.runningTurns(), 1, 'the employee works, a restart must wait');
  const own = t.ask('Bash', { command: 'ls x' }, 't3'); const c = await until('its card', async () => (await of(d.thread)).messages.find((s) => s.type === 'approve'));
  assert.equal(await status(d.thread), 'pending'); assert.equal(A.runningTurns(), 0, 'everything stands on cards that survive a restart');
  A.decideCard(q.id, { yes: true, answers: ['A'] }); await questions; assert.equal(await status(id), 'running', "the lead goes on, the employee's card is not its own"); assert.equal(await status(d.thread), 'pending');
  A.decide(c.id, 'allow'); await own; assert.equal(await status(d.thread), 'running');
  t.fail('the CLI fell'); await until('the end', async () => (await status(id)) === 'error'); assert.equal(await status(d.thread), 'error', 'no final report: not done');
  assert.equal((await of(id)).messages.find((s) => s.type === 'delegate').status, 'error');
});
await test('a process in the background does not hold the turn: done, no restart waits, a new message goes at once', async () => {
  const [id, t] = await start('start the dev server'); t.background([sleep]).say('It runs.').result();
  await until('done', async () => (await status(id)) === 'done'); assert.equal(t.closed, false, 'the process lives on'); assert.equal(A.runningTurns(), 0);
  assert.match(await info(id), /in the background: npm run dev/); assert.deepEqual((await of(id)).conv.background, ['npm run dev']);
  await A.sendMessage({ id, text: 'change the colour' }); const t2 = await until('the next turn', () => turnOf('change the colour'));
  assert.equal(t.closed, true); assert.equal(await status(id), 'running'); t2.init().say('Changed.').result(); await until('done', async () => (await status(id)) === 'done');
});
await test('the process ends by itself: the agent speaks up, it is running and then done again', async () => {
  const [id, t] = await start('build it'); t.background([{ ...sleep, description: 'long build' }]).say('Building.').result(); await until('done', async () => (await status(id)) === 'done');
  states.length = 0; t.busy = true; t.background([]).init().say('The build is over.').result(); await until('done again', () => states.filter(([x]) => x === id).map(([, s]) => s).join().includes('running,done'));
  await until('the CLI ended', async () => !(await of(id)).conv.background); assert.equal(await status(id), 'done');
});
await test('a message sent during the turn the CLI started by itself does not wait for another process', async () => {
  const [id, t] = await start('server and build'); t.background([sleep, { ...sleep, task_id: 'b2', description: 'build' }]).say('Both run.').result(); await until('done', async () => (await status(id)) === 'done');
  t.busy = true; t.background([sleep]).init().say('The build is over, looking at it.'); await until('awake', async () => (await status(id)) === 'running');
  const card = t.ask('Write', { file_path: 'x', content: '1' }, 'own'); A.decide((await until('a card in a turn the CLI started', async () => (await of(id)).messages.find((s) => s.type === 'approve'))).id, 'allow'); assert.equal((await card).behavior, 'allow'); assert.equal(t.inputEnded, false, 'with a closed input the CLI would deny it by itself');
  await A.sendMessage({ id, text: 'sent during its turn', when: 'next' }); assert.ok(await until('its turn', () => turnOf('sent during its turn')) === t, 'the running agent reads it'); t.say('Here.').result(); await until('done', async () => (await status(id)) === 'done'); assert.equal((await of(id)).conv.queue, null); assert.deepEqual((await of(id)).conv.background, ['npm run dev']);
  await A.stop(id); await until('the process ended', async () => !(await of(id)).conv.background); assert.equal(await status(id), 'done');
});
await test('a preview of a rewind and a wake-up do not end the process, a message of the user does', async () => {
  const [id, t] = await start('render in the background'); t.background([{ ...sleep, description: 'render' }]).say('Rendering.').result(); await until('done', async () => (await status(id)) === 'done');
  await A.rewindPreview({ id, i: 0 }); assert.equal(t.closed, false, 'only a look');
  fs.writeFileSync(path.join(T, 'render.txt'), 'x'); W.register({ conv: id, floor: P.id, file: path.join(T, 'render.txt'), message: 'look at the render' }); for (let i = 0; i < 4; i++) await W.tickNow();
  assert.equal(t.closed, false, 'the City does not end the work of the agent'); assert.equal(W.pending(), 1); assert.equal((await info(id)).match(/The agent is woken when it ends/g).length, 1);
  t.background([]); const t2 = await until('woken', async () => { await W.tickNow(); return turnOf('look at the render'); }); assert.equal(W.pending(), 0); t2.init().say('Seen.').result(); await until('done', async () => (await status(id)) === 'done');
});
await test('a card from before a restart settled while only a process runs: the turn starts at once', async () => {
  await A.sendMessage({ id: 'k9', text: 'something else first' }); const t = await until('the turn', () => turnOf('something else first')); t.init().background([sleep]).say('Runs.').result(); await until('done', async () => (await status('k9')) === 'done');
  assert.equal(A.decide('p9', 'allow'), true); const t2 = await until('the turn after the click', () => turnOf('approved Edit')); assert.equal(t.closed, true); t2.init().say('Done.').result(); await until('done', async () => (await status('k9')) === 'done');
});
await test('a workflow in the background is still the turn and its tools need the input', async () => {
  const [id, t] = await start('run the workflow'); t.background([{ task_id: 'w', task_type: 'local_workflow', description: 'review' }, sleep]).say('Started.').result(); await wait(150);
  assert.equal(await status(id), 'running'); assert.equal(t.inputEnded, false); t.busy = true; t.background([]).init().say('The workflow is over.').result(); await until('done', async () => (await status(id)) === 'done'); await until('the CLI closed', () => t.inputEnded);
});
await test('a CLI nobody needs any more is closed, also when another event comes after the last process', async () => {
  const [id, t] = await start('quiet end'); t.background([sleep]).say('Runs.').result(); await until('done', async () => (await status(id)) === 'done'); t.background([]); t.raw({ type: 'system', subtype: 'task_updated', task_id: 'b1', patch: { status: 'completed' } }); await until('closed', () => t.inputEnded); assert.equal(await status(id), 'done');
});
await test('the first word after a process ended comes late: the turn has begun, its input stays open', async () => {
  const [id, t] = await start('slow model'); t.background([sleep]).say('Runs.').result(); await until('done', async () => (await status(id)) === 'done'); t.background([]).init(); t.raw({ type: 'system', subtype: 'status', status: 'requesting' }); await wait(700);
  assert.equal(t.inputEnded, false); t.busy = true; t.say('It has finished.').result(); await until('closed', () => t.inputEnded); assert.equal(await status(id), 'done');
});
await test('a delegation card prepared as the turn ends is not shown', async () => {
  const [id, t] = await start('delegates and falls'), hook = t.options.hooks.PreToolUse.find((h) => h.matcher === 'Agent|Task').hooks[0], answer = hook({ tool_name: 'Agent', tool_input: { description: 'late', prompt: 'p' } }, 'unseen', {}); await wait(50); t.fail('the CLI fell');
  assert.equal((await answer).hookSpecificOutput.permissionDecision, 'deny'); await wait(50); assert.equal(await status(id), 'error'); assert.ok(!(await of(id)).messages.some((s) => s.status === 'proposed'));
});
await test('Stop: a stuck interrupt() does not keep the turn running', async () => {
  const [id, t] = await start('stuck'); F.settings.interrupt = 'hangs';
  try { const r = await Promise.race([A.stop(id), wait(7000).then(() => 'hangs')]); assert.equal(r, true); await until('stopped', async () => (await status(id)) === 'none'); assert.equal(t.closed, true); } finally { F.settings.interrupt = 'ends'; }
});
await test('a card asked for at the moment the turn ends does not leave the conversation waiting for good', async () => {
  const [id, t] = await start('ends right now'); const answer = t.ask('Write', { file_path: 'late', content: '1' }, 'not-seen-yet'); await A.stop(id); // the server waits a moment for the call to appear in the stream
  assert.equal((await answer).behavior, 'deny'); await until('stopped', async () => (await status(id)) === 'none'); await wait(120); assert.equal(await status(id), 'none'); assert.ok(!(await of(id)).messages.some((s) => s.type === 'approve' && !s.resolved));
});
await test('Stop while the instructions are being put together: the CLI does not start', async () => {
  F.settings.sessionsMs = 150; let k; try { k = await A.sendMessage({ floor: P.id, text: 'never sent' }); assert.equal(await A.stop(k.id), true); await wait(400); } finally { F.settings.sessionsMs = 0; }
  assert.equal(turnOf('never sent'), undefined); assert.equal(await status(k.id), 'none');
});
await test('editing with a file rewind: a message sent meanwhile does not start a second turn', async () => {
  const dir = path.join(T, '.claude', 'projects', 'x'); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, list[8].sid + '.jsonl'), JSON.stringify({ uuid: 'u8', parentUuid: null }) + '\n');
  F.settings.rewindMs = 250; const edit = A.editMessage({ id: 'k8', i: 0, text: 'first, better', files: true }); await wait(100);
  await assert.rejects(() => A.sendMessage({ id: 'k8', text: 'in between' }), (e) => e.code === 409);
  await edit; const t = await until('the turn', () => turnOf('first, better')); assert.equal(turnOf('in between'), undefined); t.init().say('Better.').result(); await until('done', async () => (await status('k8')) === 'done');
});
await test('the message after a restart gets through a large context', async () => {
  const t = await until('the message', () => turnOf('Reason: test'), 6000); t.init().say('Checked.').result(); await until('done', async () => (await status('k1')) === 'done');
});
await test('a file that cannot be read is not replaced by one line, a missing one is new', async () => {
  const f = path.join(FLOOR, 'notes.md'); A.writeNote(P, f, 'first'); assert.match(fs.readFileSync(f, 'utf8'), /first/);
  assert.throws(() => A.writeNote(P, FLOOR, 'a folder instead of a file')); // EISDIR stands for any error other than "missing"
  if (process.platform === 'win32' || process.getuid?.() === 0) return;
  fs.chmodSync(f, 0o200); try { assert.throws(() => A.writeNote(P, f, 'second'), /EACCES/); } finally { fs.chmodSync(f, 0o644); } assert.match(fs.readFileSync(f, 'utf8'), /first/);
});
await test('an attachment with a long name keeps its extension', async () => {
  const a = A.saveAttachment('x'.repeat(300) + '.pdf', Buffer.from('1')); assert.match(a.title, /\.pdf$/); assert.ok(a.title.length <= 120); assert.equal(A.saveAttachment('a.txt', Buffer.from('1')).title, 'a.txt');
});
if (process.platform === 'darwin') await test('restart from a conversation: it waits for its own working employee and writes the time of the exit', async () => {
  const k = await A.sendMessage({ floor: CC.id, text: 'restart it' }), t = await until('the turn', () => turnOf('restart it')); t.init();
  t.use('Agent', { subagent_type: 'helper', description: 'two', prompt: 'p', run_in_background: true }, 'r1').returns('r1', 'Async agent launched', { tool_use_result: { status: 'async_launched' } }).background([{ task_id: 'y', task_type: 'local_agent', description: 'two' }]);
  await until('the task', async () => (await of(k.id)).messages.some((s) => s.type === 'delegate')); const answer = t.city('restart_server', { reason: 'test' });
  A.decide((await until('the card', async () => (await of(k.id)).messages.find((s) => s.type === 'approve'))).id, 'allow'); assert.match((await answer).content[0].text, /check passed/i);
  const asked = JSON.parse(fs.readFileSync(path.join(DATA, 'restart.json'), 'utf8')).time; t.say('Restarting.').result(); await wait(2300); assert.equal(ended, 0, 'the employee still works');
  const [, other] = await start('another one'); // the restart waits for other conversations as well
  t.busy = true; t.raw({ type: 'system', subtype: 'task_notification', tool_use_id: 'r1', task_id: 'y', status: 'completed', summary: 'Finished.' }).background([]).say('Both done.').result();
  await wait(1200); assert.equal(ended, 0, 'another turn is running'); other.say('ok').result(); await until('the exit', () => ended, 6000);
  assert.ok(JSON.parse(fs.readFileSync(path.join(DATA, 'restart.json'), 'utf8')).time > asked + 2000, 'the time of the exit, not of the check');
});
await test('the end of the server: the queue is kept in the thread, the running turn is known', async () => {
  const [id] = await start('last one'), text = 'also this ' + 'long text '.repeat(150) + 'to the very end'; F.turns.at(-1).got.push = () => 0; // the CLI does not read it any more
  await A.sendMessage({ id, text, when: 'next' }); A.saveAll();
  const m = JSON.parse(fs.readFileSync(path.join(DATA, 'messages', id + '.json'), 'utf8')), saved = JSON.parse(fs.readFileSync(path.join(DATA, 'conversations.json'), 'utf8')).conversations.find((x) => x.id === id);
  assert.ok(m.some((s) => s.type === 'info' && /not sent/.test(s.text) && s.text.includes('to the very end')), 'the queued message is in the thread'); assert.equal(saved.status, 'running');
});

fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log(failed ? `turns: ${failed} failed` : 'turns: ok');
process.exit(failed ? 1 : 0);
