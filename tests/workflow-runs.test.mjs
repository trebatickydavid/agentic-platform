// tests/workflow-runs.test.mjs – Workflow tool runs read from disk (server/workflow-runs.js) over a temporary home folder: the history has the right
// numbers, large transcripts do not stop the server, two calls at once read them once, a line and a character split between two reads stay whole.
// Made-up runs, no Claude. Run: node tests/workflow-runs.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-runs-'))), data = path.join(home, 'data');
process.env.HOME = process.env.USERPROFILE = home; // the module reads ~/.claude/projects
const { setWorkflowRuns, historyRuns, floorRuns, runDetail, closeRun } = await import('../server/workflow-runs.js');
const { units, toPercent } = await import('../server/usage.js');

// ---------- made-up runs ----------
const session = path.join(home, '.claude', 'projects', path.join(home, 'proj').replace(/[^A-Za-z0-9-]/g, '-'), 'session-1');
const USAGE = { input_tokens: 1000, output_tokens: 90000, cache_read_input_tokens: 150000 }, MODEL = 'claude-opus-5-5'; // about 1 % each, so one message more or less shows
const pct = (messages) => Math.round(toPercent(messages * units(USAGE, MODEL)) * 10) / 10;
const row = (o) => JSON.stringify(o) + '\n';
const message = (id, text = 'ok') => row({ type: 'assistant', message: { id, model: MODEL, usage: USAGE, content: [{ type: 'text', text }] } });
const started = (key, agentId, label, phase = 'Kontrola') => row({ type: 'started', key, agentId, label, phase }), result = (key) => row({ type: 'result', key });
const BIG = 60000, big = Array.from({ length: BIG }, (_, i) => message('m' + i, 'Žltý kôň číta ďalšie správy.')).join(''); // about 14 MB
const file = (id, name) => path.join(session, 'subagents', 'workflows', id, name), summaryFile = (id) => path.join(session, 'workflows', id + '.json');
function run(id, journal, transcripts) {
  fs.mkdirSync(path.dirname(file(id, 'x')), { recursive: true }); fs.writeFileSync(file(id, 'journal.jsonl'), journal);
  for (const [agent, text] of Object.entries(transcripts)) { fs.writeFileSync(file(id, `agent-${agent}.jsonl`), text); fs.writeFileSync(file(id, `agent-${agent}.meta.json`), row({ agentType: 'tester' })); }
}
function finished(id, name, { daysAgo = 0 } = {}) {
  fs.mkdirSync(path.dirname(summaryFile(id)), { recursive: true });
  fs.writeFileSync(summaryFile(id), row({ status: 'completed', durationMs: 60000, totalTokens: 1234, script: `export const meta = { name: '${name}', description: 'Popis', phases: [{ title: 'Kontrola' }, { title: 'Oprava' }] };` }));
  const t = Date.now() / 1000 - daysAgo * 86400; fs.utimesSync(summaryFile(id), t, t);
}
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const until = async (what, f) => { for (let i = 0; !f(); i++) { assert.ok(i < 1500, 'nothing happened: ' + what); await wait(10); } };
// the longest stop of the event loop while f runs: about 100 ms at most, on a slow computer a small part of the whole reading
async function flowing(what, f) {
  let last = performance.now(), stop = 0; const t0 = last, beat = () => { const n = performance.now(); stop = Math.max(stop, n - last); last = n; }, timer = setInterval(beat, 5);
  const value = await f(); beat(); clearInterval(timer);
  assert.ok(stop < Math.max(100, (last - t0) * 0.4), `${what}: the event loop stood still for ${stop.toFixed(0)} ms of ${(last - t0).toFixed(0)} ms`);
  return value;
}

try {
  fs.mkdirSync(data); const events = [];
  // small: one agent done, one done on the second attempt, one without a result; a message is in the transcript once per content block
  run('wf_small', row({ type: 'launched' }) + started('a', 'a1', 'Prvý') + started('b', 'b1', 'Druhý') + result('a') + started('b', 'b2', 'Druhý') + started('c', 'c1', 'Tretí', 'Oprava') + result('b'),
    { a1: message('x') + message('x') + message('y'), b1: message('x'), b2: message('z'), c1: row({ type: 'user', message: { content: '"usage"' } }) + message('x') });
  finished('wf_small', 'malý-beh', { daysAgo: 2 }); // over 12 hours: only in the history, not as a card on the floor
  run('wf_big', started('a', 'a1', 'Prvý') + started('b', 'b1', 'Druhý') + started('c', 'c1', 'Tretí') + result('a') + result('b') + result('c'), { a1: big, b1: big, c1: big });
  finished('wf_big', 'veľký-beh', { daysAgo: 1 });
  finished('wf_old', 'starý-beh', { daysAgo: 40 }); run('wf_old', started('a', 'a1', 'x') + result('a'), { a1: message('x') });
  // live: the last line of the journal is written only up to the middle of „č“, the last line of one transcript up to its middle
  const four = ['a', 'b', 'c', 'd'].map((k) => started(k, k + '1', 'Agent ' + k)).join('');
  const fifth = Buffer.from(started('e', 'e1', 'Kontrola č. 5')), cut = fifth.indexOf(Buffer.from('č')) + 1, tail = message('last'), half = tail.length >> 1;
  run('wf_live', Buffer.concat([Buffer.from(four), fifth.subarray(0, cut)]), { a1: big + tail.slice(0, half), b1: big, c1: big, d1: big, e1: message('x') });
  const cfg = { data, emit: (e) => events.push(e), floors: () => [{ id: 'projects/test', path: '~/proj' }] };
  const tick = async (what) => { const n = events.length; setWorkflowRuns(cfg); await until(what, () => events.length > n); return floorRuns('projects/test'); };

  // the first reading of a live run with large transcripts
  let [live, ...more] = await flowing('first tick', () => tick('first tick'));
  assert.deepEqual(more, []); assert.equal(live.id, 'wf_live'); assert.equal(live.status, 'running');
  assert.equal(live.running, 4, 'an unfinished line waits'); assert.equal(live.pct, pct(4 * BIG)); assert.equal(events.at(-1).runs[0].pct, live.pct);
  // the rest of both lines arrives
  fs.appendFileSync(file('wf_live', 'journal.jsonl'), fifth.subarray(cut)); fs.appendFileSync(file('wf_live', 'agent-a1.jsonl'), tail.slice(half));
  [live] = await tick('second tick');
  assert.equal(live.running, 5); assert.equal(live.agents[4].label, 'Kontrola č. 5'); assert.equal(live.agents[4].agentType, 'tester'); assert.equal(live.pct, pct(4 * BIG + 2));

  // the history: two windows ask at once, every transcript is read once; the next question reads nothing
  const opened = [], open = fs.promises.open; fs.promises.open = (f, ...a) => { opened.push(path.relative(path.dirname(path.dirname(file('x', 'y'))), String(f))); return open(f, ...a); };
  const [h, same] = await flowing('history', () => Promise.all([historyRuns(), historyRuns()]));
  assert.deepEqual(h, same); assert.deepEqual(h.map((r) => r.id).sort(), ['wf_big', 'wf_small'], 'no live run and nothing older than 30 days');
  assert.equal(opened.length, 7, 'every transcript once: ' + opened); assert.equal(new Set(opened).size, 7);
  assert.deepEqual(await historyRuns(), h); assert.equal(opened.length, 7, 'finished runs do not change'); fs.promises.open = open;
  const small = h.find((r) => r.id === 'wf_small'), large = h.find((r) => r.id === 'wf_big');
  assert.deepEqual([small.name, small.description, small.status, small.closed, small.floor, small.sid], ['malý-beh', 'Popis', 'completed', false, 'projects/test', 'session-1']);
  assert.deepEqual([small.started, small.done, small.failed, small.running, small.retries, small.durationMs, small.totalTokens], [3, 2, 1, 0, 1, 60000, 1234]);
  assert.deepEqual(Array.from(small.phases, (p) => [p.title, p.done, p.failed]), [['Kontrola', 2, 0], ['Oprava', 0, 1]]);
  assert.equal(small.pct, pct(5), 'a repeated message counts once'); assert.equal(large.pct, pct(3 * BIG)); assert.equal(large.done, 3);
  assert.ok(!('list' in small) && !('agents' in small)); assert.deepEqual(runDetail('wf_small').list.map((a) => a.state), ['done', 'done', 'failed']);

  // the live run finishes, its card is closed and it stays in the history
  fs.appendFileSync(file('wf_live', 'journal.jsonl'), ['a', 'b', 'c', 'd', 'e'].map(result).join('')); fs.appendFileSync(file('wf_live', 'agent-b1.jsonl'), message('end')); finished('wf_live', 'živý-beh');
  [live] = await tick('finished run');
  assert.deepEqual([live.status, live.done, live.failed, live.name, live.pct], ['completed', 5, 0, 'živý-beh', pct(4 * BIG + 3)]);
  closeRun({ id: 'wf_live' }); assert.deepEqual(floorRuns('projects/test'), []);
  const now = (await historyRuns()).find((r) => r.id === 'wf_live'); assert.equal(now.closed, true); assert.equal(now.pct, live.pct);
  console.log('workflow-runs: ok');
} finally { fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
