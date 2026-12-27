// workflow-runs.js – Workflow tool runs (Claude Code) on floors (2026-11-29). Workflow agents do not come through the SDK stream like
// Agent subagents (agents.js), so they are read from disk: ~/.claude/projects/<slug>/<sid>/subagents/workflows/<runId>/journal.jsonl
// (append-only: launched, started {key, agentId, label, phase}, result {key}). A finished run has <sid>/workflows/<runId>.json
// (status, durationMs, phases, workflowName). Meta (name, description, phases) of a running run: the session script
// <sid>/workflows/scripts/*-<runId>.js, otherwise the project's .claude/workflows/*.js whose phases cover the journal phases.
// Discovery every 30 s (readdir of the floor's project folders), live runs every 4 s (only appended bytes of journal.jsonl).
// Transcripts of the agents have megabytes, so they are read in pieces and the server answers others in between (test: tests/workflow-runs.test.mjs).
// A key started without a result after the run finished = failed. Closed cards: data/workflow-closed.json. Reads only, writes only that file.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import { readJson as readState, saveJson } from './store.js';
import { units, toPercent } from './usage.js'; // tokens → units → % of the 5 h window (the same calibration as the rest of the City)

const PROJECTS = path.join(os.homedir(), '.claude', 'projects');
const SCAN_MS = 30e3, TICK_MS = 4e3, SHOW_FINISHED_H = 12, STALE_MS = 10 * 60e3, ABANDONED_MS = 12 * 3600e3; // stale: no write to the journal nor any running agent's transcript for 10 min (a stopped run writes no summary)
const PIECE = 256 * 1024, EMPTY = Buffer.alloc(0); // bytes of a transcript read at once
const RUNS = new Map(); // runId → run
let CFG = null, closed = new Set(), tickT = null, lastScan = 0;

const slugs = (p) => [...new Set([p.normalize('NFC'), p.normalize('NFD')].map((x) => x.replace(/[^A-Za-z0-9-]/g, '-')))];
const home = (p) => String(p || '').replace(/^~(?=\/|$)/, os.homedir());
const statQ = (f) => { try { return fs.statSync(f); } catch { return null; } };
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

// meta from a workflow script: the object literal after `export const meta =` (pure literal by the Workflow rules), evaluated in an empty VM context
export function parseMeta(src) {
  const i = String(src || '').search(/export\s+const\s+meta\s*=\s*\{/); if (i < 0) return null;
  const from = src.indexOf('{', i); let depth = 0, q = null;
  for (let j = from; j < src.length; j++) {
    const c = src[j];
    if (q) { if (c === '\\') j++; else if (c === q) q = null; continue; }
    if (c === '"' || c === "'" || c === '`') q = c;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) {
      try { const m = vm.runInNewContext('(' + src.slice(from, j + 1) + ')', Object.create(null), { timeout: 50 }); return m && typeof m === 'object' ? { name: String(m.name || ''), description: String(m.description || ''), phases: Array.isArray(m.phases) ? m.phases.map((p) => ({ title: String(p?.title || ''), detail: String(p?.detail || '') })) : [] } : null; } catch { return null; }
    }
  }
  return null;
}

// journal lines → agents by key (the same key may start again = retry; the last attempt counts)
export function applyLines(run, lines) {
  for (const ln of lines) {
    if (!ln.trim()) continue;
    let e; try { e = JSON.parse(ln); } catch { continue; }
    if (e.type === 'started' && e.key) {
      const a = run.agents.get(e.key);
      if (a) { a.tries++; a.agentId = e.agentId; (a.ids ||= []).push(e.agentId); a.label = e.label || a.label; a.state = 'running'; a.start = Date.now(); a.agentType = null; }
      else run.agents.set(e.key, { key: e.key, agentId: e.agentId, label: e.label || '', phase: e.phase || '', state: 'running', tries: 1, start: Date.now(), end: 0, agentType: null, ids: [e.agentId] });
      if (e.phase && !run.phasesSeen.includes(e.phase)) run.phasesSeen.push(e.phase);
    } else if (e.type === 'result' && e.key) {
      const a = run.agents.get(e.key); if (a) { a.state = 'done'; a.end = Date.now(); }
    }
  }
}

// new bytes → complete lines; the unfinished line waits in r.rest as bytes, a piece may also end in the middle of a character
function linesOf(r, buf) {
  const i = buf.lastIndexOf(10); if (i < 0) { r.rest = Buffer.concat([r.rest, buf]); return []; }
  const lines = Buffer.concat([r.rest, buf.subarray(0, i)]).toString('utf8').split('\n'); r.rest = Buffer.from(buf.subarray(i + 1));
  return lines;
}
function readNew(run) {
  const st = statQ(run.journal); if (!st || st.size <= run.offset) return false;
  let buf; try { const fd = fs.openSync(run.journal, 'r'); try { buf = Buffer.alloc(st.size - run.offset); fs.readSync(fd, buf, 0, buf.length, run.offset); } finally { fs.closeSync(fd); } } catch { return false; }
  run.offset = st.size;
  const lines = linesOf(run, buf), before = run.agents.size; applyLines(run, lines);
  if (run.first) { // first read of a run already in progress: start times from the agents' transcripts
    run.first = false;
    for (const a of run.agents.values()) { const s = statQ(path.join(run.dir, `agent-${a.agentId}.jsonl`)); if (s) { a.start = s.birthtimeMs; if (a.state === 'done') a.end = s.mtimeMs; } }
  }
  return lines.length > 0 || run.agents.size !== before;
}

// usage of the run: units of every assistant message in the agents' transcripts (only appended bytes; a message repeats per content block, so by message.id)
export function unitsOfLines(lines, seen) {
  let j = 0;
  for (const ln of lines) {
    if (!ln.includes('"usage"')) continue;
    let e; try { e = JSON.parse(ln); } catch { continue; }
    const m = e.message; if (e.type !== 'assistant' || !m?.usage) continue;
    if (m.id) { if (seen.has(m.id)) continue; seen.add(m.id); }
    j += units(m.usage, m.model);
  }
  return j;
}
// → true when something was added. Two callers at once (the tick, the history) wait for the same reading; a finished run is counted only once.
const readUnits = async (run) => (run.counted ? false : (run.reading ||= countUnits(run).finally(() => { run.reading = null; })));
async function countUnits(run) {
  const last = !!run.finished; let ch = false;
  for (const a of run.agents.values()) for (const id of a.ids || [a.agentId]) {
    const f = path.join(run.dir, `agent-${id}.jsonl`), st = statQ(f); if (!st) continue;
    const u = run.usage.get(id) || { off: 0, rest: EMPTY, seen: new Set() }; run.usage.set(id, u);
    if (st.size <= u.off) continue;
    let fh; try {
      fh = await fs.promises.open(f, 'r');
      while (u.off < st.size) {
        const { bytesRead, buffer } = await fh.read({ buffer: Buffer.allocUnsafe(Math.min(PIECE, st.size - u.off)), position: u.off }); if (!bytesRead) break;
        u.off += bytesRead; run.units += unitsOfLines(linesOf(u, buffer.subarray(0, bytesRead)), u.seen); ch = true;
      }
    } catch { /* a live run tries again on the next tick */ } finally { await fh?.close().catch(() => {}); }
  }
  if (last) { run.counted = true; run.usage.clear(); }
  return ch;
}

// agentType from agent-<id>.meta.json (e.g. autor-obsahu = the floor's employee); written when the agent starts, so retried later
function agentTypes(run) {
  for (const a of run.agents.values()) if (!a.agentType) { const m = readJson(path.join(run.dir, `agent-${a.agentId}.meta.json`)); if (m?.agentType) a.agentType = m.agentType; }
}

function findMeta(run) {
  const scripts = path.join(run.sessionDir, 'workflows', 'scripts');
  let files = []; try { files = fs.readdirSync(scripts).filter((f) => f.endsWith('.js')).map((f) => path.join(scripts, f)); } catch {}
  const exact = files.find((f) => path.basename(f).includes(run.id));
  if (exact) { const m = parseMeta(fs.readFileSync(exact, 'utf8')); if (m) return m; }
  const proj = (run.paths || []).flatMap((p) => { const d = path.join(home(p), '.claude', 'workflows'); try { return fs.readdirSync(d).filter((f) => f.endsWith('.js')).map((f) => path.join(d, f)); } catch { return []; } });
  const cands = [...files, ...proj].map((f) => ({ f, m: (() => { try { return parseMeta(fs.readFileSync(f, 'utf8')); } catch { return null; } })(), t: statQ(f)?.mtimeMs || 0 })).filter((x) => x.m);
  const titles = (x) => new Set(x.m.phases.map((p) => p.title));
  const fit = cands.filter((x) => run.phasesSeen.length && run.phasesSeen.every((p) => titles(x).has(p))).sort((a, b) => b.t - a.t)[0];
  return fit?.m || null;
}

function finish(run) {
  const j = readJson(path.join(run.sessionDir, 'workflows', run.id + '.json'));
  if (!j) return false;
  readNew(run); // the summary is written last, so now the journal has every result
  run.finished = { status: j.status || 'completed', durationMs: j.durationMs || 0, agentCount: j.agentCount || 0, totalTokens: j.totalTokens || 0, summary: String(j.summary || '').slice(0, 300) };
  run.end = run.start + (j.durationMs || 0) || Date.now();
  const m = parseMeta(j.script); // the summary carries the exact script of the run
  if (m) run.meta = m;
  else if (j.workflowName || j.phases) run.meta = { name: j.workflowName || run.meta?.name || '', description: run.meta?.description || String(j.summary || '').slice(0, 200), phases: Array.isArray(j.phases) ? j.phases.map((p) => ({ title: String(p?.title || ''), detail: String(p?.detail || '') })) : run.meta?.phases || [] };
  for (const a of run.agents.values()) if (a.state === 'running') a.state = 'failed';
  return true;
}

// public summary for the app (card + figures)
export function summary(run) {
  const phases = (run.meta?.phases?.length ? run.meta.phases.map((p) => p.title) : []).concat(run.phasesSeen.filter((p) => !run.meta?.phases?.some((x) => x.title === p)));
  const per = phases.map((title) => ({ title, detail: run.meta?.phases?.find((p) => p.title === title)?.detail || '', running: 0, done: 0, failed: 0 }));
  const agents = [];
  for (const a of run.agents.values()) {
    const p = per.find((x) => x.title === a.phase); if (p) p[a.state]++;
    if (a.state === 'running') agents.push({ label: a.label, phase: a.phase, agentType: a.agentType || '', start: a.start, tries: a.tries });
  }
  const all = [...run.agents.values()], count = (s) => all.filter((a) => a.state === s).length;
  const list = all.map((a) => ({ label: a.label, phase: a.phase, state: a.state })); // every agent (last attempt) for the detail in the Workroom
  return { id: run.id, floor: run.floor, sid: run.sid, name: run.meta?.name || run.id, description: run.meta?.description || '', phases: per, started: all.length, running: count('running'), done: count('done'), failed: count('failed'), retries: all.reduce((s, a) => s + a.tries - 1, 0), start: run.start, end: run.end || 0, status: run.finished ? run.finished.status : run.stale ? 'stale' : 'running', durationMs: run.finished?.durationMs || 0, totalTokens: run.finished?.totalTokens || 0, pct: Math.round(toPercent(run.units) * 10) / 10, agents, list };
}

function addRun(floor, sessionDir, runDir) {
  const id = path.basename(runDir), journal = path.join(runDir, 'journal.jsonl'), st = statQ(journal);
  if (!st || RUNS.has(id) || closed.has(id)) return;
  const done = statQ(path.join(sessionDir, 'workflows', id + '.json'));
  if (done && Date.now() - done.mtimeMs > SHOW_FINISHED_H * 3600e3) return; // old finished runs are not shown
  if (!done && Date.now() - st.mtimeMs > ABANDONED_MS) return; // abandoned long ago (no summary, no writes)
  RUNS.set(id, makeRun(floor, sessionDir, runDir));
}
function makeRun(floor, sessionDir, runDir) { // without the usage, that one is read by readUnits()
  const id = path.basename(runDir), journal = path.join(runDir, 'journal.jsonl'), st = statQ(journal);
  const run = { id, floor: floor.id, paths: floor.paths || [floor.path], sid: path.basename(sessionDir), sessionDir, dir: runDir, journal, offset: 0, rest: EMPTY, first: true, agents: new Map(), phasesSeen: [], meta: null, start: st?.birthtimeMs || 0, end: 0, finished: null, stale: false, sig: '', usage: new Map(), units: 0, counted: false, reading: null };
  readNew(run); agentTypes(run); run.meta = findMeta(run); finish(run);
  return run;
}
// every run folder of every floor: cb(floor, sessionDir, runDir)
function eachRunDir(cb) {
  for (const floor of CFG.floors()) {
    if (!floor?.id) continue;
    for (const p of floor.paths || [floor.path]) {
      if (!p) continue;
      for (const slug of slugs(home(p))) {
        const proj = path.join(PROJECTS, slug);
        let ses = []; try { ses = fs.readdirSync(proj, { withFileTypes: true }).filter((d) => d.isDirectory()); } catch { continue; }
        for (const d of ses) {
          const wf = path.join(proj, d.name, 'subagents', 'workflows');
          let runs = []; try { runs = fs.readdirSync(wf).filter((x) => x.startsWith('wf_')); } catch { continue; }
          for (const r of runs) cb(floor, path.join(proj, d.name), path.join(wf, r));
        }
      }
    }
  }
}

function scan() { lastScan = Date.now(); eachRunDir(addRun); }

// ---------- history (2026-11-29): finished runs of the last 30 days, closed ones too; finished runs do not change, so cached ----------
const HIST = new Map(), HISTORY_DAYS = 30;
let loading = null;
export const historyRuns = () => (loading ||= loadHistory().finally(() => { loading = null; })); // two windows at once share one reading
async function loadHistory() {
  const from = Date.now() - HISTORY_DAYS * 864e5, found = [], out = [];
  eachRunDir((floor, sessionDir, runDir) => {
    const id = path.basename(runDir), st = statQ(path.join(sessionDir, 'workflows', id + '.json'));
    if (st && st.mtimeMs >= from) found.push({ id, floor, sessionDir, runDir }); // otherwise running or older
  });
  for (const { id, floor, sessionDir, runDir } of found) {
    let run = HIST.get(id) || (RUNS.get(id)?.finished ? RUNS.get(id) : null);
    if (!run) { run = makeRun(floor, sessionDir, runDir); if (!run.finished) continue; }
    HIST.set(id, run); await readUnits(run);
    const { agents, list, ...x } = summary(run); out.push({ ...x, closed: closed.has(id) });
  }
  return out.sort((a, b) => b.start - a.start);
}
export function runDetail(id) { const run = RUNS.get(String(id || '')) || HIST.get(String(id || '')); if (!run) throw Object.assign(new Error('unknown run'), { code: 404 }); return { ...summary(run), closed: closed.has(run.id) }; }

let ticking = false; // the first reading of a large run may take longer than the pause between two ticks
async function tick() {
  if (ticking) return; ticking = true;
  try {
    if (Date.now() - lastScan > SCAN_MS) scan();
    const changed = new Set();
    for (const run of RUNS.values()) {
      if (run.counted) continue; // finished and counted, nothing changes any more
      let ch = false;
      if (!run.finished) {
        ch = readNew(run); agentTypes(run);
        if (!run.meta && run.phasesSeen.length) run.meta = findMeta(run);
        if (finish(run)) ch = true;
        else { const m = statQ(run.journal)?.mtimeMs || 0, live = [...run.agents.values()].some((a) => a.state === 'running' && Date.now() - (statQ(path.join(run.dir, `agent-${a.agentId}.jsonl`))?.mtimeMs || 0) < STALE_MS); const st = !live && Date.now() - m > STALE_MS; if (st !== run.stale) { run.stale = st; ch = true; } }
      }
      if (await readUnits(run)) ch = true; // after finish(), so a finished run is counted with everything in it
      const s = JSON.stringify(summary(run)); if (ch || s !== run.sig) { run.sig = s; changed.add(run.floor); }
    }
    for (const f of changed) CFG.emit({ kind: 'workflows', floor: f, runs: floorRuns(f) });
  } catch (e) { console.error('workflow-runs:', e.message); } finally { ticking = false; }
}

export function floorRuns(floorId) { return [...RUNS.values()].filter((r) => r.floor === floorId && !closed.has(r.id)).sort((a, b) => b.start - a.start).map(summary); }
export function allRuns() { return [...RUNS.values()].filter((r) => !closed.has(r.id)).map(summary); }

// closing the card: only a finished run (a running one would come back on the next scan anyway)
export function closeRun({ id } = {}) {
  const run = RUNS.get(String(id || '')); if (!run) throw Object.assign(new Error('unknown run'), { code: 404 });
  closed.add(run.id); if (run.finished) HIST.set(run.id, run); RUNS.delete(run.id);
  saveJson(path.join(CFG.data, 'workflow-closed.json'), [...closed].slice(-500), { indent: 0 });
  CFG.emit({ kind: 'workflows', floor: run.floor, runs: floorRuns(run.floor) });
  return { ok: true };
}

export function setWorkflowRuns({ data, emit, floors }) {
  CFG = { data, emit, floors };
  closed = new Set(readState(path.join(data, 'workflow-closed.json'), [], { valid: Array.isArray }));
  clearInterval(tickT); tickT = setInterval(tick, TICK_MS); tickT.unref?.();
  tick();
}

// ---------- timeline of a run for the replay in the app (?wfReplay=<runId>, workflows.js) ----------
// Every attempt of every agent with the real start and end from its transcript (first and last `timestamp` in agent-<id>.jsonl).
// An attempt that was started again under the same key, or has no result, is failed.
const stamp = (buf) => { const m = buf.match(/"timestamp":"([^"]+)"/g); return m ? m.map((x) => Date.parse(x.slice(13, -1))).filter(Boolean) : []; };
function transcriptTimes(f) {
  try {
    const st = fs.statSync(f), fd = fs.openSync(f, 'r');
    try {
      const n = Math.min(st.size, 8192), head = Buffer.alloc(n), tail = Buffer.alloc(n);
      fs.readSync(fd, head, 0, n, 0); fs.readSync(fd, tail, 0, n, st.size - n);
      const a = stamp(head.toString('utf8')), b = stamp(tail.toString('utf8'));
      return { start: a[0] || st.birthtimeMs, end: b[b.length - 1] || st.mtimeMs };
    } finally { fs.closeSync(fd); }
  } catch { return null; }
}
export async function runTimeline(id) { // one transcript after another, the server answers others in between
  const run = RUNS.get(String(id || '')) || HIST.get(String(id || '')); if (!run) throw Object.assign(new Error('unknown run'), { code: 404 });
  const tries = [], lastOf = new Map(), result = new Set();
  for (const ln of fs.readFileSync(run.journal, 'utf8').split('\n')) {
    let e; try { e = JSON.parse(ln); } catch { continue; }
    if (e.type === 'started' && e.key) { lastOf.set(e.key, tries.length); tries.push({ key: e.key, agentId: e.agentId, label: e.label || '', phase: e.phase || '' }); }
    else if (e.type === 'result' && e.key) result.add(e.key);
  }
  const agents = [];
  for (const [i, a] of tries.entries()) {
    const t = transcriptTimes(path.join(run.dir, `agent-${a.agentId}.jsonl`)), m = readJson(path.join(run.dir, `agent-${a.agentId}.meta.json`));
    let pct = 0; try { pct = toPercent(unitsOfLines((await fs.promises.readFile(path.join(run.dir, `agent-${a.agentId}.jsonl`), 'utf8')).split('\n'), new Set())); } catch {}
    agents.push({ pct, label: a.label, phase: a.phase, agentType: m?.agentType || '', start: t?.start || 0, end: t?.end || 0, state: lastOf.get(a.key) === i && result.has(a.key) ? 'done' : 'failed', retry: lastOf.get(a.key) !== i });
  }
  const s = summary(run);
  return { id: run.id, floor: run.floor, name: s.name, description: s.description, phases: (run.meta?.phases || []).map((p) => ({ title: p.title, detail: p.detail })), status: s.status, totalTokens: s.totalTokens, agents: agents.filter((a) => a.start) };
}
