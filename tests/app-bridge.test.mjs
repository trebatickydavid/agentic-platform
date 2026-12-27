// Claude app sessions in the dispatch (server/app-bridge.js): hook events → status, floor by the longest path, context guard
// with the City thresholds, deep links, truncated hook input, resolve, cleanup. Temp dirs only, no Claude, no network, fixed times.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setAppBridge, hook, list, item, resolve, open, preview, guardOf, linkFor, floorFor, readTail, tick, waitingCount, handoffExtract, prepareHandoff, startHandoff, handoffLink, plainTitle, _state } from '../server/app-bridge.js';

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'app-bridge-')));
const projects = path.join(tmp, 'projects'), records = path.join(tmp, 'records', 'acc', 'org');
fs.mkdirSync(path.join(projects, '-srv-x-a-b'), { recursive: true }); fs.mkdirSync(records, { recursive: true });
const SID = '11111111-2222-4333-8444-555555555555', SID2 = '66666666-7777-4888-8999-aaaaaaaaaaaa', LOCAL = 'local_aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', LOCAL2 = 'local_bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const transcript = path.join(projects, '-srv-x-a-b', SID + '.jsonl');
const T0 = new Date('2026-03-02T12:00:00').getTime();
let now = T0;
const line = (o) => JSON.stringify(o) + '\n';
const assistant = (text, ctx, ts) => line({ type: 'assistant', isSidechain: false, timestamp: new Date(ts).toISOString(), message: { model: 'claude-opus-5-5', content: [{ type: 'text', text }], usage: { input_tokens: 10, cache_read_input_tokens: ctx - 1010, cache_creation_input_tokens: 1000, output_tokens: 50 } } });
fs.writeFileSync(transcript, line({ type: 'user', timestamp: new Date(T0).toISOString(), message: { role: 'user', content: 'ahoj' } })
  + line({ type: 'ai-title', aiTitle: 'Oprava prihlasovania' })
  + assistant('Prvá odpoveď', 40000, T0)
  + line({ type: 'assistant', isSidechain: true, timestamp: new Date(T0).toISOString(), message: { model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'subagent' }], usage: { input_tokens: 5 } } })
  + assistant('Hotovo, pozri zmeny v súbore app.js.', 210000, T0 + 1000));
fs.writeFileSync(path.join(records, LOCAL + '.json'), JSON.stringify({ sessionId: LOCAL, cliSessionId: SID, title: 'Prihlasovanie v appke' }));
fs.writeFileSync(path.join(records, LOCAL2 + '.json'), JSON.stringify({ sessionId: LOCAL2, cliSessionId: SID2, title: 'Druhá session z appky' }));

const events = [], opened = [], asked = [];
let askReply = 'Cieľ: dokonči opravu prihlasovania.';
setAppBridge({
  timer: false, projects, appRecords: path.join(tmp, 'records'), now: () => now, emit: (e) => events.push(e), open: async (u) => { opened.push(u); },
  thresholds: () => ({ thresholdContext: 150000, idleMin: 55 }),
  ask: async (system, prompt) => { asked.push({ system, prompt }); if (askReply instanceof Error) throw askReply; return askReply; },
  floors: () => [{ id: 'b/A', n: 'Projekt A', path: '/srv/x/a' }, { id: 'b/AB', n: 'Podprojekt', paths: ['/srv/x/other', '/srv/x/a/b'] }],
});
const ev = (o, meta = { entrypoint: 'claude-desktop' }) => hook(Buffer.from(JSON.stringify({ session_id: SID, transcript_path: transcript, cwd: '/srv/x/a/b/src', ...o })), meta);

try {
  // floor by the longest path match, a sibling prefix does not match
  assert.equal(floorFor('/srv/x/a/b/src')?.id, 'b/AB');
  assert.equal(floorFor('/srv/x/a')?.id, 'b/A');
  assert.equal(floorFor('/srv/x/ab'), null, 'sibling folder with the same prefix is not a match');

  // only desktop app sessions; an invalid id is refused
  assert.equal(ev({ hook_event_name: 'Stop' }, { entrypoint: 'sdk-ts' }).ignored, 'entrypoint');
  assert.equal(hook('{"session_id":"x","hook_event_name":"Stop"}').ok, false);
  assert.equal(list().length, 0);

  // prompt → running, floor and title from the transcript, context of the last main-thread call (sidechain skipped)
  ev({ hook_event_name: 'UserPromptSubmit', prompt: 'oprav to' }, { entrypoint: 'claude-desktop', local: LOCAL });
  let x = item(SID);
  assert.equal(x.status, 'running'); assert.equal(x.floor, 'b/AB'); assert.equal(x.floorName, 'Podprojekt');
  assert.equal(x.title, 'Prihlasovanie v appke', 'the title from the app sidebar wins over the transcript title'); assert.equal(x.context, 210000); assert.equal(x.waiting, false);
  assert.equal(x.where, '/srv/x/a/b/src');
  assert.equal(x.guard, null, 'no guard while it works');

  // question → pending with its text; a tool after it → running again
  ev({ hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Ktorú verziu chceš?' }] } });
  x = item(SID); assert.equal(x.status, 'pending'); assert.equal(x.reason, 'question'); assert.equal(x.text, 'Ktorú verziu chceš?'); assert.equal(waitingCount(), 1);
  ev({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' } });
  assert.equal(item(SID).status, 'pending', 'other PreToolUse does not change the status');
  ev({ hook_event_name: 'PostToolUse', tool_name: 'AskUserQuestion' });
  assert.equal(item(SID).status, 'running');

  // permission prompt → pending; Stop → reply with the last reply text, context guard above the threshold
  ev({ hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' });
  x = item(SID); assert.equal(x.status, 'pending'); assert.equal(x.reason, 'permission'); assert.match(x.text, /permission/);
  ev({ hook_event_name: 'Stop', stop_hook_active: false });
  x = item(SID); assert.equal(x.status, 'reply'); assert.equal(x.reason, 'turn'); assert.equal(x.text, 'Hotovo, pozri zmeny v súbore app.js.');
  assert.equal(x.guard?.kind, 'context'); assert.equal(x.guard.context, 210000); assert.ok(x.guard.p >= 0 && x.guard.pMessage >= x.guard.p);

  // idle notification keeps the turn text; after Resolved it does not bring the session back
  ev({ hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'Claude is waiting for your input' });
  assert.equal(item(SID).text, 'Hotovo, pozri zmeny v súbore app.js.');
  resolve({ sid: SID });
  assert.equal(item(SID).status, 'done'); assert.equal(waitingCount(), 0);
  ev({ hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'Claude is waiting for your input' });
  assert.equal(item(SID).status, 'done', 'idle prompt after Resolved stays resolved');

  // idle longer than idleMin with > 60k tokens → 'cache' guard (the same rule as expensiveContinuation); the timer notices it
  now = T0 + 70 * 60e3;
  assert.equal(guardOf(_state.get(SID)), null, 'no guard after Resolved');
  assert.equal(tick(), false, 'a resolved session stays quiet');
  _state.get(SID).status = 'reply';
  assert.equal(guardOf(_state.get(SID)).kind, 'cache');
  assert.equal(tick(), true); assert.equal(item(SID).guard.kind, 'cache'); assert.equal(item(SID).guard.minutes, 70);
  assert.equal(tick(), false, 'no change, no event');
  // 2026-12-13: a finished turn waits for you only 2 h; then it leaves Waiting for you without a guard (one event from the timer)
  now = T0 + 121 * 60e3;
  assert.equal(tick(), true); assert.equal(item(SID).waiting, false); assert.equal(item(SID).guard, null); assert.equal(waitingCount(), 0);
  assert.equal(tick(), false, 'stays quiet after it left');
  _state.get(SID).status = 'pending';
  assert.equal(item(SID).waiting, true, 'approvals, questions and plans wait until resolved');
  _state.get(SID).status = 'reply'; now = T0 + 70 * 60e3; tick();
  assert.equal(plainTitle('📊 Prehľad výsledkov'), 'Prehľad výsledkov'); assert.equal(plainTitle('Post 04 ❤️ Website'), 'Post 04 Website');

  // truncated hook input (the script keeps 64 kB): leading fields by regex
  const big = JSON.stringify({ session_id: SID, transcript_path: transcript, cwd: '/srv/x/a/b', hook_event_name: 'UserPromptSubmit', prompt: 'x'.repeat(70000) }).slice(0, 65536);
  assert.equal(hook(big, { entrypoint: 'claude-desktop' }).status, 'running');

  // deep links: local_ → the Code tab route; local_ found in the app records by the CLI id; otherwise the Resume link
  assert.equal(linkFor(_state.get(SID)), `claude://claude.ai/epitaxy/${LOCAL}`);
  hook(JSON.stringify({ session_id: SID2, cwd: '/srv/x/a', hook_event_name: 'Stop' }), { entrypoint: 'claude-desktop' });
  assert.equal(item(SID2).title, '', 'no title without a local_ id and a transcript');
  assert.equal(linkFor(_state.get(SID2)), `claude://claude.ai/epitaxy/${LOCAL2}`, 'local_ found by cliSessionId');
  const SID3 = '99999999-0000-4000-8000-000000000000';
  hook(JSON.stringify({ session_id: SID3, cwd: '/srv/elsewhere', hook_event_name: 'Stop' }), { entrypoint: 'claude-desktop' });
  assert.equal(item(SID3).floor, null);
  assert.equal(linkFor(_state.get(SID3)), `claude://resume?session=${SID3}`);
  assert.equal((await open({ sid: SID })).url, `claude://claude.ai/epitaxy/${LOCAL}`); assert.equal(opened.length, 1);
  await assert.rejects(open({ sid: 'nope' }), (e) => e.code === 404);

  // read-only preview: the converter gets sid and cwd, at most 120 messages
  const pv = await preview({ sid: SID }, async (sid, cwd) => { assert.equal(sid, SID); assert.equal(cwd, '/srv/x/a/b'); return Array.from({ length: 150 }, (_, i) => ({ type: 'assistant', text: 'm' + i })); });
  assert.equal(pv.messages.length, 120); assert.equal(pv.messages[0].text, 'm30'); assert.equal(pv.item.sid, SID);
  assert.ok(!('transcript' in pv.item), 'the transcript path is not sent to the app');

  // waiting first in the list; SessionEnd removes; 3 days without an event → dropped by the timer
  assert.equal(list()[0].waiting, true);
  hook(JSON.stringify({ session_id: SID3, hook_event_name: 'SessionEnd' }), { entrypoint: 'claude-desktop' });
  assert.equal(item(SID3), null);
  now = T0 + 4 * 24 * 3600e3; tick();
  assert.equal(list().length, 0);

  // readTail on a file whose first line is cut by the 512 kB window still finds the last call
  const huge = path.join(projects, '-srv-x-a-b', 'huge.jsonl');
  fs.writeFileSync(huge, line({ type: 'user', message: { content: 'y'.repeat(600 * 1024) } }) + assistant('koniec', 90000, T0));
  assert.equal(readTail(huge).context, 90000); assert.equal(readTail(huge).last, 'koniec');

  // handoff (point 3): extract from the converted messages, a model writes the task, fallback to the extract, deep link into a new session
  now = T0;
  const SID4 = '44444444-4444-4444-8444-444444444444', work = path.join(tmp, 'work'); fs.mkdirSync(work);
  hook(JSON.stringify({ session_id: SID4, cwd: work, hook_event_name: 'Stop' }), { entrypoint: 'claude-desktop' });
  const conv = [
    { type: 'user', text: 'Oprav prihlasovanie cez Google a pridaj test.' },
    { type: 'steps', steps: [{ n: 'Read', f: work + '/src/auth.js' }, { n: 'Edit', f: work + '/src/auth.js' }, { n: 'Write', f: work + '/tests/auth.test.js' }] },
    { type: 'todo', items: [{ text: 'callback', status: 'completed' }, { text: 'test na mobile', status: 'pending' }] },
    { type: 'assistant', text: 'Chyba bola v redirect_uri, opravené.' },
    { type: 'user', text: 'Ešte over mobil.' },
  ];
  const ex = handoffExtract(_state.get(SID4), conv);
  assert.match(ex, /Oprav prihlasovanie cez Google/); assert.match(ex, /tests\/auth\.test\.js/); assert.match(ex, /\[x\] callback/); assert.match(ex, /\[ \] test na mobile/);
  assert.ok(!/Read[^\n]*\n[^\n]*src\/auth\.js\n[^\n]*src\/auth\.js/.test(ex), 'a written file is not listed again as read');
  assert.match(ex, /Ešte over mobil/);
  const ph = await prepareHandoff({ sid: SID4 }, async () => conv);
  assert.equal(ph.model, true); assert.equal(ph.prompt, askReply); assert.equal(asked.length, 1); assert.match(asked[0].prompt, /redirect_uri/);
  askReply = new Error('timeout');
  const fb = await prepareHandoff({ sid: SID4 }, async () => conv);
  assert.equal(fb.model, false); assert.match(fb.prompt, /Oprav prihlasovanie/); assert.equal(fb.error, 'timeout');
  await assert.rejects(prepareHandoff({ sid: SID4 }, async () => []), (e) => e.code === 409);
  const { url, trimmed } = handoffLink(_state.get(SID4), 'x'.repeat(20000));
  assert.ok(url.startsWith('claude://code/new?q=')); assert.equal(trimmed, true);
  assert.equal(new URL(url).searchParams.get('folder'), work);
  assert.ok(new URL(url).searchParams.get('q').length <= 14336, 'the app cuts q at 14,336 characters');
  _state.get(SID4).context = 300000; _state.get(SID4).guard = guardOf(_state.get(SID4)); assert.equal(_state.get(SID4).guard.kind, 'context');
  const n0 = opened.length;
  assert.equal((await startHandoff({ sid: SID4, prompt: 'Dokonči to.' })).ok, true);
  assert.equal(opened.length, n0 + 1); assert.match(opened.at(-1), /^claude:\/\/code\/new\?q=Dokon/);
  assert.equal(item(SID4).status, 'done'); assert.equal(item(SID4).reason, 'handoff'); assert.equal(item(SID4).guard, null, 'no guard after the handoff');
  await assert.rejects(startHandoff({ sid: SID4, prompt: '  ' }), (e) => e.code === 400);
  hook(JSON.stringify({ session_id: SID3, cwd: path.join(tmp, 'gone'), hook_event_name: 'Stop' }), { entrypoint: 'claude-desktop' });
  await assert.rejects(startHandoff({ sid: SID3, prompt: 'x' }), (e) => e.code === 409);

  // localFor: a miss is cached for 5 min (no new pass over the records), then looked up again
  const SID5 = '55555555-5555-4555-8555-555555555555', LOCAL5 = 'local_cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  hook(JSON.stringify({ session_id: SID5, cwd: '/srv/x/a', hook_event_name: 'Stop' }), { entrypoint: 'claude-desktop' });
  assert.equal(linkFor(_state.get(SID5)), `claude://resume?session=${SID5}`);
  fs.writeFileSync(path.join(records, LOCAL5 + '.json'), JSON.stringify({ sessionId: LOCAL5, cliSessionId: SID5 }));
  assert.equal(linkFor(_state.get(SID5)), `claude://resume?session=${SID5}`, 'the miss is cached');
  now += 6 * 60e3;
  assert.equal(linkFor(_state.get(SID5)), `claude://claude.ai/epitaxy/${LOCAL5}`, 'looked up again after 5 min');

  // SSE: debounced appSessions event with the list
  await new Promise((r) => setTimeout(r, 320));
  assert.ok(events.some((e) => e.kind === 'appSessions' && Array.isArray(e.items)));
  console.log('app-bridge: ok');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
