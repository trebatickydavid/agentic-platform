// tests/chronicler-app.test.mjs – Claude app and terminal sessions in the nightly Chronicler's material (server/app-turns.js →
// chronicler-night.js): sdk-ts is skipped (already in City conversations), claude-desktop goes to the floor by the longest path,
// turns outside the day, sidechains, tool results and system insertions are not taken, the "Claude app" mark is in the text,
// limits and carry-over apply. Temp dirs only, neutral paths, fixed times, no Claude.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appTurnsWindow, userText } from '../server/app-turns.js';
import { setAppBridge } from '../server/app-bridge.js';
import { collectMaterials, materialText } from '../server/chronicler-night.js';

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'chronicler-app-')));
const projects = path.join(tmp, 'projects');
const DAY = '2026-03-02', T = (hm) => new Date(`${DAY}T${hm}:00`).getTime();
const from = new Date(`${DAY}T00:00:00`).getTime(), po = from + 864e5;
const line = (o) => JSON.stringify(o) + '\n';
const iso = (t) => new Date(t).toISOString();
const user = (entrypoint, cwd, t, content, extra = {}) => line({ type: 'user', entrypoint, cwd, isSidechain: false, timestamp: iso(t), message: { role: 'user', content }, ...extra });
const assistant = (entrypoint, cwd, t, text, extra = {}) => line({ type: 'assistant', entrypoint, cwd, isSidechain: false, timestamp: iso(t), message: { model: 'claude-opus-5-5', content: [{ type: 'text', text }] }, ...extra });
const write = (dir, sid, body, mtime = T('23:00')) => {
  fs.mkdirSync(path.join(projects, dir), { recursive: true });
  const f = path.join(projects, dir, sid + '.jsonl'); fs.writeFileSync(f, body); fs.utimesSync(f, mtime / 1000, mtime / 1000); return f;
};
const SID_APP = '11111111-2222-4333-8444-555555555555', SID_SDK = '22222222-2222-4333-8444-555555555555', SID_CLI = '33333333-2222-4333-8444-555555555555', SID_OLD = '44444444-2222-4333-8444-555555555555';
const D = 'claude-desktop';

// app session in /srv/x/a/b/src: one turn the day before, two turns this day (with a tool result, a system reminder, a sidechain and a peer message between)
write('-srv-x-a-b-src', SID_APP,
  line({ type: 'custom-title', customTitle: 'Rozhodnutie o prihlasovaní' })
  + user(D, '/srv/x/a/b/src', new Date(`2026-03-01T22:00:00`).getTime(), 'Včerajšia otázka')
  + assistant(D, '/srv/x/a/b/src', new Date(`2026-03-01T22:01:00`).getTime(), 'Včerajšia odpoveď')
  + user(D, '/srv/x/a/b/src', T('09:00'), '<system-reminder>\nInterné\n</system-reminder>\nPrihlasovanie spravíme cez passkey, heslá rušíme.', { origin: { kind: 'human' } })
  + assistant(D, '/srv/x/a/b/src', T('09:01'), 'Pozriem kód.')
  + user(D, '/srv/x/a/b/src', T('09:02'), [{ type: 'tool_result', tool_use_id: 'x', content: 'výstup nástroja' }])
  + assistant(D, '/srv/x/a/b/src', T('09:03'), 'subagent text', { isSidechain: true })
  + user(D, '/srv/x/a/b/src', T('09:04'), 'Another Claude session sent a message: hotovo', { isMeta: true, origin: { kind: 'peer' }, promptSource: 'system' })
  + assistant(D, '/srv/x/a/b/src', T('09:05'), 'Rozhodnuté: passkey, heslá preč. Zapísal som to do TODO.')
  + user(D, '/srv/x/a/b/src', T('10:00'), [{ type: 'text', text: '<command-message>skill</command-message>\n<command-name>/nahlas</command-name>\n<command-args>prečítaj súhrn</command-args>' }])
  + assistant(D, '/srv/x/a/b/src', T('10:01'), 'Súhrn prečítaný.')
  + user(D, '/srv/x/a/b/src', T('10:05'), 'Base directory for this skill: /srv/x/skills/nahlas', { isMeta: true })
  + user(D, '/srv/x/a/b/src', new Date(`2026-03-03T08:00:00`).getTime(), 'Zajtrajšia otázka')
  + assistant(D, '/srv/x/a/b/src', new Date(`2026-03-03T08:01:00`).getTime(), 'Zajtrajšia odpoveď'));

// City run via the Agent SDK in the same folder: skipped (it is in the City's conversations)
write('-srv-x-a-b-src', SID_SDK, user('sdk-ts', '/srv/x/a/b/src', T('11:00'), 'Otázka z Mesta') + assistant('sdk-ts', '/srv/x/a/b/src', T('11:01'), 'Odpoveď v Meste'));
// terminal session: a scratch start (no floor) and then the Brain
write('-srv-x-brain', SID_CLI,
  user('cli', '/srv/x/scratch-workspaces/abc', T('12:00'), 'Mimo poschodí') + assistant('cli', '/srv/x/scratch-workspaces/abc', T('12:01'), 'ok')
  + user('cli', '/srv/x/brain/Projekty', T('12:10'), 'Uprac poznámky projektu') + assistant('cli', '/srv/x/brain/Projekty', T('12:11'), 'Upratané.'));
// app session changed before the day: not even read
write('-srv-x-a', SID_OLD, user(D, '/srv/x/a', T('08:00'), 'Stará') + assistant(D, '/srv/x/a', T('08:01'), 'x'), new Date('2026-03-01T23:00:00').getTime());
// subagent transcript in <sid>/subagents/: not read
fs.mkdirSync(path.join(projects, '-srv-x-a-b-src', SID_APP, 'subagents'), { recursive: true });
fs.writeFileSync(path.join(projects, '-srv-x-a-b-src', SID_APP, 'subagents', 'agent-1.jsonl'), user(D, '/srv/x/a', T('09:30'), 'Úloha pre subagenta'));

setAppBridge({ timer: false, floors: () => [{ id: 'b/A', n: 'Projekt A', path: '/srv/x/a' }, { id: 'b/AB', n: 'Podprojekt', paths: ['/srv/x/other', '/srv/x/a/b'] }, { id: 'brain', n: 'Second Brain', path: '/srv/x/brain' }] });

try {
  // system insertions and tool results are not user text
  assert.equal(userText({ type: 'user', message: { content: [{ type: 'tool_result', content: 'x' }] } }), '');
  assert.equal(userText({ type: 'user', isCompactSummary: true, message: { content: 'This session is being continued' } }), '');
  assert.equal(userText({ type: 'user', message: { content: '<task-notification>\n<task-id>x</task-id>' } }), '');
  assert.equal(userText({ type: 'user', message: { content: '<command-name>/compact</command-name>\n<command-args></command-args>' } }), '');
  assert.equal(userText({ type: 'user', message: { content: '<pasted_content id="x">\nZadanie úlohy\n</pasted_content id="x">' } }), 'Zadanie úlohy');

  const out = appTurnsWindow(from, po, { projects });
  const app = out.filter((x) => x.conv === SID_APP), cli = out.filter((x) => x.conv === SID_CLI);
  assert.ok(!out.some((x) => x.conv === SID_SDK), 'sdk-ts session is skipped');
  assert.ok(!out.some((x) => x.conv === SID_OLD), 'a transcript changed before the day is skipped');
  assert.equal(app.length, 1);
  assert.deepEqual({ floor: app[0].floor, source: app[0].source, title: app[0].title }, { floor: 'b/AB', source: 'app', title: 'Rozhodnutie o prihlasovaní' }, 'claude-desktop → floor by the longest path');
  assert.deepEqual(app[0].turns.map((x) => [x.when, x.user, x.assistant]), [
    [T('09:00'), 'Prihlasovanie spravíme cez passkey, heslá rušíme.', 'Rozhodnuté: passkey, heslá preč. Zapísal som to do TODO.'],
    [T('10:00'), '/nahlas prečítaj súhrn', 'Súhrn prečítaný.'],
  ], 'turns outside the day, tool results, sidechains and insertions are not taken; the last assistant text belongs to the turn');
  assert.deepEqual(cli.map((x) => [x.floor, x.source, x.turns.map((y) => y.user)]), [['brain', 'cli', ['Uprac poznámky projektu']]], 'scratch cwd without a floor is skipped');

  // Chronicler's material: City conversation + app session on the same floor, the mark in the text, carry-over for app floors too
  const P = { b: { id: 'b/AB', n: 'Podprojekt', path: '/srv/x/a/b' }, brain: { id: 'brain', n: 'Second Brain', path: '/srv/x/brain' } };
  const c = { kind: 'file', file: '/srv/x/a/b/README.md', exists: true, folder: '/srv/x/a/b' };
  const z = {
    turnsWindow: () => [{ conv: 'k1', floor: 'b/AB', agent: 'lead', title: 'Mesto', turns: [{ when: T('08:00'), user: 'Otázka v Meste', assistant: 'Odpoveď' }] }],
    appTurnsWindow: (a, b) => appTurnsWindow(a, b, { projects }),
    findFloor: (id) => (id === 'b/AB' ? P.b : id === 'brain' ? P.brain : null), noteTarget: () => c,
    recordsFrom: () => [], unresolved: () => [], commits: () => [], carry: [],
  };
  const d = collectMaterials(DAY, z);
  assert.deepEqual(d.floors.map((p) => [p.id, p.conv.map((k) => k.source || 'city')]), [['b/AB', ['city', 'app']], ['brain', ['cli']]]);
  const tx = materialText(d);
  assert.match(tx, /### Rozhodnutie o prihlasovaní \[11111111-2222-4333-8444-555555555555, Claude (appka|app)\]/);
  assert.match(tx, /\[33333333-2222-4333-8444-555555555555, Claude Code (v termináli|in the terminal)\]/);
  assert.match(tx, /### Mesto \[k1\]\n/, 'City conversations have no source mark');
  assert.ok(!/Včerajšia|Zajtrajšia|subagent|Otázka z Mesta|Interné/.test(tx));
  // the app floor that does not fit goes to the next night
  const small = materialText(collectMaterials(DAY, { ...z, turnsWindow: () => [{ conv: 'k1', floor: 'b/AB', agent: 'lead', title: 'Mesto', turns: Array.from({ length: 30 }, () => ({ when: T('08:00'), user: 'x'.repeat(5000), assistant: 'y'.repeat(5000) })) }] }), 5000);
  assert.ok(small.length <= 5000);
  const d2 = collectMaterials(DAY, { ...z, turnsWindow: () => [{ conv: 'k1', floor: 'b/AB', agent: 'lead', title: 'Mesto', turns: Array.from({ length: 30 }, () => ({ when: T('08:00'), user: 'x'.repeat(5000), assistant: 'y'.repeat(5000) })) }] });
  materialText(d2, 5000);
  assert.deepEqual(d2.leftover, [{ date: DAY, id: 'brain' }]);
  const next = collectMaterials('2026-03-03', { ...z, turnsWindow: () => [], carry: d2.leftover });
  assert.deepEqual(next.floors.map((p) => `${p.day} ${p.id} ${p.conv.map((k) => k.source).join(',')}`), [`${DAY} brain cli`]);
  console.log('chronicler-app: ok');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
