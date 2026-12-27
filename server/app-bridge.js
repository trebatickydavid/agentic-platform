// app-bridge.js – sessions from the Claude desktop app in the City dispatch (2026-12-08).
//
// Decision: the Claude app is the desk for focused work, the City is dispatch (what waits for you, alerts, handoff to a new session).
// Claude Code hooks in ~/.claude/settings.json (UserPromptSubmit, PreToolUse AskUserQuestion|ExitPlanMode, PostToolUse, Notification,
// Stop, SessionEnd) run scripts/app-hook.sh, which POSTs the hook input (at most 64 kB) in the background to /api/app-bridge/hook.
// server.js takes it before the lock, but only from the loopback address, with X-Agentic-Hook, without Origin / Sec-Fetch-Site (never
// a browser page) and never through the mobile gateway. Only desktop app sessions (CLAUDE_CODE_ENTRYPOINT=claude-desktop) are tracked,
// the City's own SDK sessions and the terminal are skipped by the script and again here.
//
// A session belongs to the floor whose folder contains its cwd (longest path match, like build-world.js).
// Status: 'pending' (approval, a question or a plan), 'reply' (the turn ended, waits for your reply), 'running', 'done' (resolved here).
// "Waiting for you" = pending | reply, the same definition as City conversations.
// Context guard (point 2): the same thresholds as the City's own sessions (usage.js settings: thresholdContext, idleMin; agents.js
// expensiveContinuation): 'context' above thresholdContext tokens, 'cache' idle longer than idleMin with more than 60k tokens.
//
// Cost: no polling of ~/.claude/projects. A hook event reads only the tail (≤ 512 kB) of that one transcript (context size, model,
// last reply) and at most once per 10 s per session for PostToolUse. A 60 s timer walks the in-memory list (idle time for the guard)
// and writes nothing unless a guard changed. State in data/app-bridge.json (debounced 2 s), sessions without an event for 3 days are dropped.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { t } from './i18n.js';
import { settings as usageSettings, toPercent } from './usage.js';
import { readJson, saveJson } from './store.js';
import { inDir } from './platform.js';

const HOME = os.homedir();
const PROJECTS = path.join(HOME, '.claude', 'projects');
const APP_SESSIONS = path.join(HOME, 'Library', 'Application Support', 'Claude', 'claude-code-sessions'); // desktop app records local_<uuid>.json
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOCAL = /^local_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEEP_MS = 3 * 24 * 3600e3, REPLY_MS = 2 * 3600e3, TAIL = 512 * 1024, TOOL_EVERY = 10e3, MAX_ITEMS = 200;
export const MAX_HOOK_BODY = 128 * 1024; // the script sends at most 64 kB, the server reads at most this much
const ASK_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode']);
const nfc = (s) => String(s || '').normalize('NFC');
const tilde = (p) => (p && (p === HOME || p.startsWith(HOME + '/')) ? '~' + p.slice(HOME.length) : p || '');
const clip = (s, n) => { const x = String(s || '').replace(/\s+/g, ' ').trim(); return x.length > n ? x.slice(0, n - 1) + '…' : x; };

let D = { file: null, emit: () => {}, floors: () => [], thresholds: () => usageSettings(), appRecords: APP_SESSIONS, projects: PROJECTS, open: openUrl, now: () => Date.now() };
const S = new Map(); // sid → item
let saveT = null, emitT = null, tickT = null;

// server.js: data folder, SSE emit, floors () => [{ id, n, paths }]; tests may replace thresholds, appRecords, projects, open and now
export function setAppBridge(o = {}) {
  D = { ...D, ...o, file: o.data ? path.join(o.data, 'app-bridge.json') : o.file ?? D.file };
  S.clear();
  if (D.file) for (const x of readJson(D.file, {}).sessions || []) if (UUID.test(x?.sid)) S.set(x.sid, x);
  clearInterval(tickT);
  if (o.timer !== false) { tick(); tickT = setInterval(tick, 60e3); tickT.unref?.(); } // tick right away: stored guards and waiting follow today's rules
}

// ---------- hook input ----------
// JSON of the hook; when the script cut it at 64 kB (a large tool_response), the leading fields are taken by regex
function parseHook(raw) {
  const s = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw || '');
  try { const j = JSON.parse(s); if (j && typeof j === 'object') return j; } catch {}
  const field = (k) => { const m = new RegExp(`"${k}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(s); if (!m) return undefined; try { return JSON.parse(`"${m[1]}"`); } catch { return undefined; } };
  return { session_id: field('session_id'), transcript_path: field('transcript_path'), cwd: field('cwd'), hook_event_name: field('hook_event_name'), tool_name: field('tool_name'), notification_type: field('notification_type'), message: field('message'), truncated: true };
}

// floor by the longest path match (build-world.js)
export function floorFor(cwd) {
  const c = nfc(cwd); if (!c) return null;
  const targets = [];
  for (const p of D.floors() || []) for (const x of p.paths?.length ? p.paths : [p.path]) if (x) targets.push({ c: nfc(x), p });
  targets.sort((a, b) => b.c.length - a.c.length);
  const hit = targets.find(({ c: x }) => inDir(c, x));
  return hit ? { id: hit.p.id, n: hit.p.n } : null;
}

// transcript of the session: the path from the hook only inside ~/.claude/projects, otherwise found by sid
function transcriptOf(sid, given) {
  const root = D.projects;
  if (given) { const f = path.resolve(String(given)); if (f.startsWith(root + path.sep) && f.endsWith(sid + '.jsonl') && fs.existsSync(f)) return f; }
  try { for (const d of fs.readdirSync(root)) { const f = path.join(root, d, sid + '.jsonl'); if (fs.existsSync(f)) return f; } } catch {}
  return null;
}

// tail of the transcript: context tokens of the last main-thread call, model, last assistant text, last time, title
export function readTail(file) {
  const out = { context: 0, model: '', last: '', lastAt: 0, title: '' };
  let fd; try { fd = fs.openSync(file, 'r'); } catch { return out; }
  try {
    const size = fs.fstatSync(fd).size, from = Math.max(0, size - TAIL), buf = Buffer.alloc(size - from);
    fs.readSync(fd, buf, 0, buf.length, from);
    const rows = buf.toString('utf8').split('\n'); if (from > 0) rows.shift(); // the first line may be cut
    for (let i = rows.length - 1; i >= 0; i--) {
      const r = rows[i]; if (!r) continue;
      if (!out.title && (r.includes('"custom-title"') || r.includes('"ai-title"'))) { try { const j = JSON.parse(r); out.title = j.customTitle || j.aiTitle || ''; } catch {} continue; }
      if (!r.includes('"type":"assistant"')) { if (!out.lastAt && r.includes('"timestamp"')) { try { out.lastAt = Date.parse(JSON.parse(r).timestamp) || 0; } catch {} } continue; }
      let j; try { j = JSON.parse(r); } catch { continue; }
      if (j.isSidechain) continue;
      if (!out.lastAt) out.lastAt = Date.parse(j.timestamp) || 0;
      const u = j.message?.usage;
      if (!out.context && u && j.message?.model !== '<synthetic>') { out.context = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0); out.model = j.message.model || ''; }
      if (!out.last) { const b = (j.message?.content || []).filter((x) => x.type === 'text' && x.text?.trim()).pop(); if (b) out.last = b.text; }
      if (out.context && out.last && out.title) break;
    }
  } catch {} finally { try { fs.closeSync(fd); } catch {} }
  return out;
}

// desktop app record (local_<uuid>.json): title and the id the app opens; found in <account>/<org>/, the path is cached
const recordPath = new Map();
function appRecord(local) {
  if (!LOCAL.test(local || '')) return null;
  let f = recordPath.get(local);
  if (!f || !fs.existsSync(f)) {
    f = null;
    try { for (const a of fs.readdirSync(D.appRecords)) { const da = path.join(D.appRecords, a); for (const o of fs.readdirSync(da)) { const x = path.join(da, o, local + '.json'); if (fs.existsSync(x)) { f = x; break; } } if (f) break; } } catch {}
    if (f) recordPath.set(local, f);
  }
  if (!f) return null;
  try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); return { title: j.title || '', cliSessionId: j.cliSessionId || '', isArchived: !!j.isArchived }; } catch { return null; }
}
// local_<uuid> by the CLI session id (when the hook came without CLAUDE_CODE_HOST_SESSION_ID): one pass over the records, newest first,
// only on demand (Open, handoff). The result is cached per sid, a miss for 5 min (the app may write the record a bit later).
const localCache = new Map(); // sid → { local, at }
const LOCAL_MISS_MS = 5 * 60e3;
function localFor(sid) {
  const c = localCache.get(sid);
  if (c && (c.local || D.now() - c.at < LOCAL_MISS_MS)) return c.local;
  let local = null;
  try {
    const files = [];
    for (const a of fs.readdirSync(D.appRecords)) { const da = path.join(D.appRecords, a); for (const o of fs.readdirSync(da)) { const dd = path.join(da, o); for (const f of fs.readdirSync(dd)) {
      if (!f.startsWith('local_') || !f.endsWith('.json')) continue;
      const x = path.join(dd, f); try { files.push([x, fs.statSync(x).mtimeMs]); } catch {}
    } } }
    files.sort((a, b) => b[1] - a[1]);
    for (const [x] of files) {
      let s = ''; try { s = fs.readFileSync(x, 'utf8'); } catch { continue; }
      if (s.includes(`"cliSessionId":"${sid}"`)) { local = path.basename(x, '.json'); recordPath.set(local, x); break; }
    }
  } catch {}
  localCache.set(sid, { local, at: D.now() });
  return local;
}

// what the session waits for: the first question of AskUserQuestion, the first line of a plan
function askText(name, input) {
  if (name === 'AskUserQuestion') return clip(input?.questions?.[0]?.question || input?.question || '', 160);
  if (name === 'ExitPlanMode') return clip(String(input?.plan || '').split('\n').find((r) => r.trim()) || '', 160);
  return '';
}

// One hook event. meta = { entrypoint, local } from the script's headers. Returns { ok, ignored?, sid?, status? }.
export function hook(raw, meta = {}) {
  const h = parseHook(raw), ev = String(h.hook_event_name || ''), sid = String(h.session_id || '');
  if (!UUID.test(sid) || !ev) return { ok: false, ignored: 'invalid' };
  if (meta.entrypoint && meta.entrypoint !== 'claude-desktop') return { ok: true, ignored: 'entrypoint' }; // the City (sdk-ts) and the terminal have their own place
  const now = D.now();
  if (ev === 'SessionEnd') { if (S.delete(sid)) changed(); return { ok: true, sid, status: 'gone' }; }
  let x = S.get(sid);
  const isNew = !x;
  if (!x) {
    if (S.size >= MAX_ITEMS) dropOldest();
    x = { sid, local: null, cwd: '', where: '', floor: null, floorName: '', title: '', status: 'running', reason: '', text: '', since: 0, at: now, context: 0, model: '', transcript: null, tailAt: 0, guard: null };
    S.set(sid, x);
  }
  const before = JSON.stringify([x.status, x.reason, x.text, x.floor, x.title, x.context, x.local]);
  if (meta.local && LOCAL.test(meta.local)) x.local = meta.local;
  if (h.cwd) { const c = nfc(h.cwd); if (c !== x.cwd) { x.cwd = c; x.where = tilde(c); const f = floorFor(c); x.floor = f?.id || null; x.floorName = f?.n || ''; } }
  x.at = now;
  x.transcript = transcriptOf(sid, h.transcript_path) || x.transcript;
  const set = (status, reason = '', text = '') => { if (status !== x.status || reason !== x.reason) x.since = now; x.status = status; x.reason = reason; x.text = text; };

  if (ev === 'UserPromptSubmit') set('running');
  else if (ev === 'PreToolUse') { if (ASK_TOOLS.has(h.tool_name)) set('pending', h.tool_name === 'AskUserQuestion' ? 'question' : 'plan', askText(h.tool_name, h.tool_input)); }
  else if (ev === 'PostToolUse') { if (x.status !== 'running') set('running'); }
  else if (ev === 'Notification') {
    const n = String(h.notification_type || ''), msg = clip(h.message, 160);
    if (n === 'permission_prompt' || n === 'elicitation_dialog' || (!n && /permission|approv|schv/i.test(msg))) set('pending', n === 'elicitation_dialog' ? 'question' : 'permission', msg);
    else if (n === 'idle_prompt' || !n) { if (x.status === 'running' || x.status === 'reply') set('reply', x.reason === 'turn' ? 'turn' : 'idle', x.text || msg); } // not after Resolved in the City
  } else if (ev === 'Stop') set('reply', 'turn', '');

  // tail of the transcript: always for Stop and new sessions, for tool events at most once per 10 s
  if (x.transcript && (ev !== 'PostToolUse' || isNew || now - x.tailAt > TOOL_EVERY)) {
    const r = readTail(x.transcript); x.tailAt = now;
    if (r.context) { x.context = r.context; x.model = r.model; }
    if (r.title) x.tTitle = r.title;
    if (ev === 'Stop' && r.last) x.text = clip(r.last, 200);
  }
  if (isNew || ev === 'Stop' || !x.aTitle) { const rec = x.local ? appRecord(x.local) : null; if (rec?.title) x.aTitle = rec.title; } // the title in the app's sidebar wins
  x.title = plainTitle(x.aTitle || x.tTitle || '');
  x.guard = guardOf(x);
  if (JSON.stringify([x.status, x.reason, x.text, x.floor, x.title, x.context, x.local]) !== before || isNew) changed();
  else save();
  return { ok: true, sid, status: x.status };
}

// the app's sidebar titles may start with an emoji ("📊 Results"); the City shows no emoji as icons (2026-12-13)
export const plainTitle = (s) => String(s || '').replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}\u{1F3FB}-\u{1F3FF}]/gu, '').replace(/\s+/g, ' ').trim();

function dropOldest() { let o = null; for (const x of S.values()) if (!o || x.at < o.at) o = x; if (o) S.delete(o.sid); }

// ---------- context guard (point 2) ----------
// The same rule as agents.js expensiveContinuation: 'cache' after idleMin minutes without a turn with more than 60k tokens (the cache
// expired, the next message writes the whole context again), otherwise 'context' above thresholdContext. Not while the session works.
export function guardOf(x, now = D.now()) {
  // after a handoff or Resolved (status 'done', 2026-12-09) no more alerts; the next event of the session changes the status and the guard returns
  if (!x || x.status === 'running' || x.status === 'done' || !x.context || x.handoff || !waiting(x, now)) return null;
  const n = D.thresholds(), minutes = Math.round((now - (x.at || now)) / 60000), ctx = x.context;
  if (minutes > n.idleMin && ctx > 60000) return { kind: 'cache', context: ctx, minutes, p: toPercent(ctx * 2) };
  if (ctx > n.thresholdContext) return { kind: 'context', context: ctx, minutes, p: toPercent(ctx * 0.1), pMessage: toPercent(ctx * 0.1 * 8) };
  return null;
}

// ---------- state for the app ----------
// A finished turn ('reply') waits for you only REPLY_MS (2026-12-13): a reply you read in the app without answering sends no hook,
// so it used to stay under Waiting for you for 3 days; approvals, questions and plans ('pending') wait until resolved
const waiting = (x, now = D.now()) => x.status === 'pending' || (x.status === 'reply' && now - (x.at || 0) < REPLY_MS);
// scratch folders of the Claude app (a chat without a folder) have no floor and a long path: the client shows a short label
const SCRATCH = path.join(HOME, 'Library', 'Application Support', 'Claude', 'scratch-workspaces') + '/';
const pub = ({ transcript, tailAt, aTitle, tTitle, wasWaiting, ...x }) => ({ ...x, title: plainTitle(x.title), waiting: waiting(x), link: !!(x.local || x.sid), scratch: !!x.cwd && x.cwd.startsWith(SCRATCH) });
export function list() {
  return [...S.values()].sort((a, b) => waiting(b) - waiting(a) || b.at - a.at).map(pub);
}
export const waitingCount = () => [...S.values()].filter((x) => waiting(x)).length;
export const item = (sid) => (S.has(sid) ? pub(S.get(sid)) : null);
const errorK = (m, code = 400) => Object.assign(new Error(m), { code });
const mustItem = (sid) => { const x = S.get(String(sid || '')); if (!x) throw errorK(t('server.appBridge.unknown'), 404); return x; };

// "Resolved" in the City: out of Waiting for you until the next event of the session
export function resolve({ sid }) {
  const x = mustItem(sid);
  if (x.status !== 'running') { x.status = 'done'; x.reason = ''; x.since = D.now(); x.guard = guardOf(x); changed(); }
  return { ok: true, item: pub(x) };
}

// deep link: claude://claude.ai/epitaxy/local_<uuid> opens the existing session in the Code tab (claudeURLHandler, case Epitaxy);
// without local_ the app's Resume link imports the CLI session by its id (claude://resume?session=<uuid>)
export function linkFor(x) {
  const local = x.local || localFor(x.sid);
  if (local) { x.local = local; return `claude://claude.ai/epitaxy/${local}`; }
  return `claude://resume?session=${x.sid}`;
}
function openUrl(url) {
  if (process.platform !== 'darwin') return Promise.reject(errorK(t('server.app.mac'), 501));
  return new Promise((resolve, reject) => execFile('open', [url], { timeout: 15000 }, (e, _o, se) => (e ? reject(errorK(t('server.appBridge.notOpened', { error: String(se || e.message).trim() }), 500)) : resolve())));
}
export async function open({ sid }) {
  const x = mustItem(sid), url = linkFor(x);
  await D.open(url);
  return { ok: true, url };
}

// read-only preview: the transcript converted by agents.js (passed in as `convert`), at most the last 120 messages
export async function preview({ sid }, convert) {
  const x = mustItem(sid);
  let messages = [];
  try { messages = (await convert(x.sid, x.cwd)).slice(-120); } catch (e) { messages = [{ type: 'info', text: e.message }]; }
  return { item: pub(x), messages };
}

// ---------- handoff to a new session in the Claude app (point 3) ----------
// Like run_in_new_session: a standalone task with everything the new session needs, here written from the transcript.
// 1) extract: the first task, files written and read, the last task list, the latest messages (≤ ~24k characters);
// 2) a model without tools (newest Sonnet, one turn, settingSources [], no session saved) writes the task in the City language;
//    when it fails, the extract itself is the task (the handoff never depends on the model);
// 3) the user edits it in the City and Open sends it via claude://code/new?q=…&folder=<cwd> (the prompt is filled in, not sent,
//    the app cuts q at 14,336 characters like run_in_claude_app); the old session then counts as resolved.
const IM_APP = 14336, EXTRACT_MAX = 24000;
const WRITES = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
export function handoffExtract(x, messages) {
  const msgs = messages || [], written = new Set(), read = new Set();
  let todo = null;
  for (const s of msgs) {
    if (s.type === 'steps') for (const k of s.steps || []) if (k.f) (WRITES.has(k.n) ? written : read).add(tilde(k.f));
    if (s.type === 'todo') todo = s.items;
  }
  const first = msgs.find((s) => s.type === 'user' && String(s.text || '').trim());
  const recent = []; let n = 0;
  for (let i = msgs.length - 1; i >= 0 && n < EXTRACT_MAX; i--) {
    const s = msgs[i]; if (s === first || (s.type !== 'user' && s.type !== 'assistant') || !String(s.text || '').trim()) continue;
    const row = `${s.type === 'user' ? t('prompt.appBridge.you') : 'Claude'}: ${clip(s.text, 2500)}`;
    recent.unshift(row); n += row.length;
  }
  const sec = (h, body) => (body ? `## ${h}\n${body}\n\n` : '');
  return (sec(t('prompt.appBridge.goal'), first ? clip(first.text, 4000) : '')
    + sec(t('prompt.appBridge.written'), [...written].slice(-30).map((f) => '- ' + f).join('\n'))
    + sec(t('prompt.appBridge.read'), [...read].filter((f) => !written.has(f)).slice(-15).map((f) => '- ' + f).join('\n'))
    + sec(t('prompt.appBridge.todo'), (todo || []).map((u) => `- [${u.status === 'completed' ? 'x' : ' '}] ${u.text || u.content || ''}`).join('\n'))
    + sec(t('prompt.appBridge.recent'), recent.join('\n\n'))).trim();
}
const handoffFooter = (x) => t('prompt.appBridge.footer', { title: x.title || x.sid.slice(0, 8), where: x.where || x.cwd, transcript: tilde(x.transcript || '') });

// the default model call: lazy imports, so app-bridge.js stays light for tests and the self-test
async function askModel(system, prompt) {
  const [{ query }, { CLAUDE_BIN, cleanEnv }, { latestModel }] = await Promise.all([import('@anthropic-ai/claude-agent-sdk'), import('./agents.js'), import('./models.js')]);
  const ac = new AbortController(), timer = setTimeout(() => ac.abort(), 120e3);
  let out = '', error = null;
  try {
    const q = query({ prompt, options: {
      model: latestModel('sonnet') || 'sonnet', cwd: os.tmpdir(), pathToClaudeCodeExecutable: CLAUDE_BIN, env: cleanEnv(), abortController: ac,
      systemPrompt: system, tools: [], allowedTools: [], mcpServers: {}, strictMcpConfig: true, settingSources: [],
      maxTurns: 1, permissionMode: 'default', persistSession: false, thinking: { type: 'disabled' },
      canUseTool: async () => ({ behavior: 'deny', message: 'no tools' }),
    } });
    for await (const u of q) if (u.type === 'result') { if (u.subtype === 'success') out = u.result || ''; else error = u.errors?.join(', ') || u.subtype; }
  } catch (e) { error = ac.signal.aborted ? 'timeout' : e.message; } finally { clearTimeout(timer); }
  if (error) throw new Error(error);
  return out;
}

// → { prompt, folder, model: true | false (the extract only), error? }
export async function prepareHandoff({ sid }, convert) {
  const x = mustItem(sid);
  let messages = []; try { messages = await convert(x.sid, x.cwd); } catch {}
  const extract = handoffExtract(x, messages);
  if (!extract) throw errorK(t('server.appBridge.empty'), 409);
  const max = IM_APP - handoffFooter(x).length - 50;
  try {
    const text = String(await (D.ask || askModel)(t('prompt.appBridge.system', { max }), t('prompt.appBridge.input', { title: x.title || '', where: x.where || x.cwd, extract }))).trim();
    if (!text) throw new Error('empty');
    return { prompt: text.slice(0, max), folder: x.where || x.cwd, model: true };
  } catch (e) {
    return { prompt: `${t('prompt.appBridge.fallback')}\n\n${extract}`.slice(0, max), folder: x.where || x.cwd, model: false, error: e.message };
  }
}
export function handoffLink(x, prompt) {
  const footer = handoffFooter(x), body = String(prompt || '').trim();
  const max = IM_APP - footer.length, cut = body.length > max ? body.slice(0, max - 1).replace(/[\ud800-\udbff]$/, '') + '…' : body;
  return { url: `claude://code/new?q=${encodeURIComponent(cut + footer)}&folder=${encodeURIComponent(x.cwd)}`, trimmed: cut !== body };
}
export async function startHandoff({ sid, prompt }) {
  const x = mustItem(sid);
  if (!String(prompt || '').trim()) throw errorK(t('server.app.assignment'));
  if (!x.cwd || !fs.existsSync(x.cwd)) throw errorK(t('server.appBridge.folder', { path: x.where || x.cwd || '?' }), 409);
  const { url, trimmed } = handoffLink(x, prompt);
  await D.open(url);
  x.status = 'done'; x.reason = 'handoff'; x.since = D.now(); x.handoff = D.now(); x.guard = guardOf(x); changed();
  return { ok: true, trimmed };
}

// ---------- saving, SSE, timer ----------
function save() {
  if (!D.file) return;
  clearTimeout(saveT);
  saveT = setTimeout(() => saveJson(D.file, { sessions: [...S.values()] }, { indent: 0 }), 2000);
  saveT.unref?.();
}
function changed() {
  save();
  clearTimeout(emitT);
  emitT = setTimeout(() => D.emit({ kind: 'appSessions', items: list() }), 250);
  emitT.unref?.();
}
// every 60 s: drop old sessions, recompute guards (idle time grows without any event); emits only when something changed
export function tick(now = D.now()) {
  let ch = false;
  for (const x of [...S.values()]) {
    if (now - x.at > KEEP_MS) { S.delete(x.sid); ch = true; continue; }
    const g = guardOf(x, now), k = (v) => (v ? v.kind + Math.floor(v.context / 1e4) : ''), w = waiting(x, now);
    if (k(g) !== k(x.guard) || (x.wasWaiting ?? w) !== w) ch = true;
    x.guard = g; x.wasWaiting = w;
  }
  if (ch) changed();
  return ch;
}
export const _state = S; // tests
