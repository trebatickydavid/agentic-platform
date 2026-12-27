// Agentic Platform (formerly Mesto agentov) – local server.
// World from real folders (build-world.js), floors = Claude Code agents (agents.js, Agent SDK on top of your
// `claude` CLI), progress goes to the browser via Server-Sent Events and every write and command waits for approval by a click.
// Subscription limits and dictation via local Whisper are in extras.js. Needs Node 22+, `npm install`,
// a logged-in `claude` CLI (`claude auth login`, subscription, never an API key) and `uv` + `ffmpeg` for dictation.
//
// Start:      node server.js → http://localhost:4747 (macOS: optional launchd service via start.sh, label ends with mesto-agentov)
//             service restart: launchctl kickstart -k gui/$(id -u)/<label>
//             agent in the Control center: tool mcp__agentic__restart_server (self-test → process exit → launchd starts it again)
// Modules:    Home, Mail and City on mobile are optional (modules.js, `modules` in world.json); the core runs without them.
// Self-test:  node server.js --selftest (also the old --skuska) loads all modules, builds the world and exits (0 = ok, 1 = error),
//             does not listen on a port and does not write to data/.

import { ended, onCrash, problem, started } from './server/crashes.js'; // the very first: it also records an error while the modules below load
import { migrate, needsMigration } from './server/migrate.js'; // then: also maps the original MESTO_* environment to AGENTIC_* before other modules read it
import http from 'node:http';
import net from 'node:net';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { userLabel, loadSetting, buildWorld, keepWorld, pushGuard } from './server/build-world.js';
import { floorMoves } from './server/floor-moves.js';
import { startBackups } from './server/backup.js';
import { loadModules } from './server/modules.js'; // optional modules Home, Mail, mobile (enabled in world.json)
import { changeLanguage, changeFloor, list as listMessages } from './server/floor-admin.js';
import { status as sandboxStatus, action as sandboxAction } from './server/sandbox.js';
import { language, t } from './server/i18n.js';
import { cleanEnv, openInApp, conversationDetail, image, attachment, saveAttachment, floorConversations, publicTeam, setAgents, sendMessage, editMessage, rewindPreview, rewind, convChanges, convDiff, convWorktree, convWorktreeMerge, convWorktreeDiscard, worktreesSetting, setWorktreesSetting, rules, rename, hide, toTrash, transcriptMessages, resolve as resolveConv, pin, decide, decideCard, cardType, restartFromSettings, restartAvailable, runningTurns, taskCard, newSessionCard, floorState, restartState, saveAll, moveFloors, adoptOrphans, agentActivity, pendingConversations, allSummaries, stop, sendImmediately, cancelFromQueue, floorCommands, cancelRule, promoteMemory, namesState, setNames, CLAUDE_BIN, CLAUDE_VERSION } from './server/agents.js';
import { LIMITS, limitFromEvent, loadLimits, transcription, prepareTranscription, polishTranscript, stopLimits, stopTranscription } from './server/extras.js';
import { commitControlCenter, diffControlCenter, setPushBan, pushControlCenter, watchApp, controlCenterState } from './server/control-center.js';
import { watchStates, notifyMac } from './server/os-notifications.js';
import { setSleep, recompute as recomputeSleep, sleepState, releaseSleep, changeSleep } from './server/sleep.js';
import { mobileDone, setNotifications, notificationState, changeNotifications, show, withSound } from './server/notifications.js';
import { calibrate, setUsage, setSaving, savingState } from './server/usage.js';
import { usageBreakdown } from './server/usage-sessions.js';
import { floorRuns, allRuns, closeRun, runTimeline, historyRuns, runDetail, setWorkflowRuns } from './server/workflow-runs.js'; // Workflow tool runs on floors (journal.jsonl in ~/.claude/projects)
import { brainData, setBrain } from './server/brain-activity.js'; // agent activity in the brain and orphaned notes (Brain)
import { proposeFloor } from './server/router.js';
import { setEscalation, escalationState, changeEscalation, sendTest as sendEscalationTest } from './server/escalation.js'; // phone push for long waiting (2026-11-28)
import { setScribe, scribeState, changeScribe } from './server/scribe.js'; // Scribe after a turn (2026-11-25)
import { pendingQuestions, setChronicler, replyToQuestion, addQuestion, toggle as toggleChronicler, start as startChronicler, chroniclerState } from './server/chronicler-night.js'; // nightly Chronicler and questions in the Brain
import { startTools, toolState } from './server/tools.js';
import { virtualFloor } from './server/virtual-floors.js';
import { dispatcherContext, setDispatch, verifyTasks, prepareTask, splitTasks, decideTask, startTask, dispatchState, cancelTask, moveFloors as moveReadyTasks } from './server/dispatch.js';
import { IS_MAC } from './server/platform.js';
import { LOCK_DISABLED, activity, initLock, unlock, verifyKey, lastCardActivity, watchStream, lock } from './server/lock.js';
import { addClient, clients, sendAll } from './server/streams.js'; // open event streams
import * as notch from './server/notch.js'; // native macOS app Agentic Notch: pairing, session by signature, presence, navigation (2026-11-29)
import { startRun, stopRun, runState, listRuns, setRunCommand, stopAllRuns, killAllRuns } from './server/run-command.js'; // ▶ Run at a bash block in the chat (2026-12-06)
import { allowedDir, suggestFiles, exist as existFiles, rawHeaders, filePreview, setFiles, setExtraAllowed, open as openFile, rawFile, officePreview, officePart } from './server/files.js'; // file preview from the chat
import { floorMemory, deleteMemory, previewAllowed } from './server/memory.js'; // Instructions & memory in the floor panel (2026-12-03)
import { setAppBridge, hook as appHook, list as appSessions, resolve as appResolve, open as appOpen, preview as appPreview, prepareHandoff, startHandoff, MAX_HOOK_BODY } from './server/app-bridge.js'; // Claude app sessions in the dispatch: hooks, Waiting for you, context guard (2026-12-08)

const ROOT = path.dirname(fileURLToPath(import.meta.url));
// canUseTool is deliberately not called for tools from allowedTools (Read, Grep…), the SDK warning on every turn is not needed
process.removeAllListeners('warning');
process.on('warning', (w) => { if (w.code !== 'CLAUDE_SDK_CAN_USE_TOOL_SHADOWED') console.warn(w.name + ': ' + w.message); });
const PORT = Number(process.env.PORT || 4747);
const STARTED = Date.now(); // start of this process: the Restart button in Settings sees the new server by it (/api/restart)
const DATA = path.join(ROOT, 'data');
const PREVIEW = path.join(ROOT, '..', 'mesto-agentov-nahlad', 'public'); // preview branch of the app at /nahlad/ (git worktree)
// self-test before a restart: no port, nothing written to data/. --skuska is the original name of the switch: the running
// server's restart tool (restart_server) still calls it, so the switch stays accepted.
const SELFTEST = process.argv.includes('--selftest') || process.argv.includes('--skuska');
// A second server over the same data/ would overwrite the work of the first one, so the port is tried before anything is read or written.
if (!SELFTEST) {
  const free = await new Promise((ok) => { const s = net.createServer().once('error', (e) => ok(e.code !== 'EADDRINUSE')).listen(PORT, '127.0.0.1', () => s.close(() => ok(true))); });
  if (!free) { console.error(`Port ${PORT} is taken, the server is probably already running. Nothing was started. Another port: PORT=4800 npm start`); process.exit(1); }
}
// One-time migration of the original Slovak svet.json and data/ (migrate.js): before anything reads data/.
// The self-test only runs it dry (with the count checks), so a migration that would fail stops the restart in time.
{
  const pending = needsMigration(ROOT);
  if (pending.conflicts.length || pending.world || pending.data) {
    try {
      const r = migrate({ root: ROOT, dryRun: SELFTEST, log: (m) => console.log('migration: ' + m) });
      if (SELFTEST) console.log(`migration (dry run) ok: world.json ${r.world ? 'from svet.json' : 'exists'}, data/ ${r.data ? `${r.data.renamed.length} names, ${r.data.after.conversations} conversations, ${r.data.after.messageFiles} message files` : 'up to date'}`);
    } catch (e) { console.error('migration failed, nothing changed: ' + e.message); process.exit(1); }
  }
}
let shutdown = () => { ended(); process.exit(0); }; // a signal while the server is still starting; end() below takes over
if (!SELFTEST) { fs.mkdirSync(DATA, { recursive: true }); for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => shutdown()); started({ port: PORT }); keepWorld(path.join(DATA, 'world-last.json')); } // crashes.js: this server runs; the last valid world.json for the time when it is broken
initLock(ROOT, { selftest: SELFTEST, mode: loadSetting(path.join(ROOT, 'world.json')).lock }); // City lock: tab key after Touch ID, 8 min of inactivity (lock.js); `lock` in world.json: "auto" | true | false

// ---------- world: buildings and floors ----------

// Phase 2: the world is built from real folders (build-world.js, read only).
// Manual edits: world.json (template svet.example.json, ignored in git). Without it the city is empty, only the Control center remains.
const WORLD_JSON = path.join(ROOT, 'world.json');
let world = buildWorld({ fileSettings: WORLD_JSON });
// Every later change of the world goes through here: a floor that got another id (title, building) takes its conversations, "Always" rules, cards, waits
// and prepared tasks with it, no matter whether it was changed in Floor management or by hand in world.json.
function refreshWorld() {
  const before = world; world = buildWorld({ fileSettings: WORLD_JSON });
  const moves = floorMoves(before, world);
  if (moves.size) { try { moveFloors(moves); moveReadyTasks(new Map([...moves].map(([from, P]) => [from, P.id]))); } catch (e) { console.error('moving floors:', e); } }
  return world;
}
const HOME = process.env.HOME || os.homedir(); // Windows has no HOME
const MOD = await loadModules(loadSetting(WORLD_JSON).modules); // only enabled modules whose files exist
const who = () => userLabel(world.user?.name);
function findFloor(id) {
  const p = world.buildings.flatMap((b) => [...b.floors, ...b.archive]).find((x) => x.id === id || x.n === id);
  if (p) return p;
  const m = world.brain; // Brain pavilion = floor "Second Brain"
  if (m?.path && (id === 'brain' || id === 'Second Brain')) return { ...m, id: 'brain', n: 'Second Brain', shortPath: m.path.startsWith(HOME) ? '~' + m.path.slice(HOME.length) : m.path };
  if (world.controlCenter && (id === 'control-center' || id === world.controlCenter.n)) return { ...world.controlCenter, id: 'control-center' }; // Control center = the city app
  return virtualFloor(id, who()) || MOD.floor(id); // virtual floors: control-center/dispatch (virtual-floors.js) and module floors (Home: home/<k>, brain/universal); not in the world nor in the towers
}
// for the router and Dispatch: active floors with the building name, Brain, Control center and Universal (not the archive)
const floorRouter = () => [...world.buildings.flatMap((b) => b.floors.map((p) => ({ ...p, building: b.title }))), ...['brain', 'control-center', 'brain/universal'].map(findFloor).filter((p) => p?.path)];
const allFloor = () => [...world.buildings.flatMap((b) => [...b.floors, ...b.archive]), ...(world.controlCenter ? [world.controlCenter] : [])];

// ---------- SSE ----------

// macOS notifications from the server when no open app window shows them itself (os-notifications.js)
const onStatusConv = watchStates({
  port: PORT, floor: (k) => findFloor(k.floor),
  who: (k, P) => (k.agent === 'lead' ? P?.lead?.name || t('server.router.lead') : publicTeam(P).find((a) => a.k === k.agent)?.name || k.agent),
  canApp: () => [...clients].some((r) => r.notif),
  show, withSound, mobileDone, // muting notifications from the ⋯ menu and push on completion (notifications.js)
  toApp: (o) => emit({ kind: 'notify', ...o }), // the completion notification is shown by the app window with ?notif=1 (api.js)
  push: MOD.modules.mobile?.sendPush, cardActive: () => Date.now() - lastCardActivity() < 120e3, // push to mobile only when no app tab on the Mac has been active for 2 min
});
// City tabs only (not the phone, not the notch): res.who is set when /api/events opens
const cityTabs = () => [...clients].filter((r) => r.who === 'city').length;
const sendToCity = (event) => sendAll(`data: ${JSON.stringify(event)}\n\n`, 'city');
function emit(event) {
  if (event.kind === 'conv') { try { onStatusConv(event.conv); } catch (e) { console.warn('notification:', e.message); } try { recomputeSleep(); } catch (e) { console.warn('sleep:', e.message); } } // a conversation state change immediately recomputes Mac sleep
  sendAll(`data: ${JSON.stringify(event)}\n\n`);
}

notch.setNotch({ file: path.join(DATA, 'notch.json'), emit, toCity: sendToCity }); // Agentic Notch: devices in data/notch.json (read lazily, nothing is written in --selftest)

if (SELFTEST) { // modules loaded (the import would fail otherwise), the world was built; check the Control center floor and exit
  if (!world?.buildings?.length && !world?.controlCenter) { console.error(t('server.selftest.withoutWorld')); process.exit(1); }
  if (world.controlCenter && !findFloor('control-center')) { console.error(t('server.selftest.withoutControlCenter')); process.exit(1); }
  for (const id of MOD.selftest) if (!findFloor(id)) { console.error(t('server.selftest.withoutFloor', { id })); process.exit(1); }
  if (!findFloor('control-center/dispatch')?.virtual) { console.error(t('server.selftest.withoutDispatch')); process.exit(1); }
  if (!findFloor('control-center/chronicler')?.chronicler) { console.error(t('server.selftest.withoutChronicler')); process.exit(1); }
  if (MOD.loaded.home && !floorRouter().some((p) => p.id === 'brain/universal')) { console.error(t('server.selftest.withoutUniversal')); process.exit(1); }
  console.log(t('server.selftest.passed', { buildings: world.buildings.length, floors: allFloor().length, modules: Object.entries(MOD.loaded).filter(([, v]) => v).map(([k]) => k).join(', ') || t('server.selftest.none'), claude: CLAUDE_VERSION || '?' }));
  process.exit(0);
}

// process exit on a restart from the Control center (launchd KeepAlive starts it again) and on SIGTERM/SIGINT: save, close helper processes
let ending = false;
function end(code = 0, { stopping = false } = {}) {
  if (ending) return; ending = true;
  try { saveAll(); } catch (e) { console.error('saving before the end:', e.message); }
  ended(); // crashes.js: a clean end
  if (stopping) releaseSleep();
  // Mac sleep is deliberately not restored here: launchd starts the server again right away and it reconciles the state (data/sleep.json held),
  // otherwise a Mac with a closed lid would fall asleep during the restart. It is restored only on SIGTERM/SIGINT (service shutdown).
  stopTranscription(); stopLimits(); stopAllRuns();
  for (const res of clients) { try { res.end(); } catch {} }
  setTimeout(() => { killAllRuns(); process.exit(code); }, 300); // ▶ Run commands that ignored SIGTERM must not outlive the server
}
shutdown = () => end(0, { stopping: true }); // SIGTERM, Ctrl+C, SIGHUP = the terminal with npm start was closed
onCrash(saveAll); onCrash(() => { stopTranscription(); stopLimits(); killAllRuns(); }); // an unknown error: save what there is, the rest is in crashes.js

setUsage({ data: DATA, worldJson: WORLD_JSON, limits: () => LIMITS });
setNotifications({ data: DATA }); // muting notifications (menu ⋯ Notifications) // estimate of 5h limit usage per message (usage.js)
setSleep({ data: DATA, activity: agentActivity, alert: (title, text) => { if (!show()) return; try { MOD.modules.mobile?.sendPush?.({ title: title, text, url: '/' }); } catch {} notifyMac({ title: title, text, group: 'sleep', quiet: !withSound() }); } }); // Mac sleep: disablesleep by mode and agent work (sleep.js)
// after loading limits also the 5 h window breakdown from transcripts (at most once a minute): the real units / % ratio for estimates
// in the chat, so "this conversation" matches the Limit usage window (usage-sessions.js → setWindowRatio)
let breakdownT = 0;
const emitLimits = (e) => {
  calibrate(LIMITS); emit(e);
  if (Date.now() - breakdownT > 60e3 && LIMITS.h5?.reset) { breakdownT = Date.now(); usageBreakdown('h5', { limits: LIMITS, conversations: allSummaries() }).catch(() => {}); }
};
setDispatch({ data: DATA }); // Dispatch: prepared tasks in data/dispecing.json
setAgents({ problem, questionChronicler: addQuestion, dispatcher: { verify: (u) => verifyTasks(u, floorRouter()), context: () => dispatcherContext(floorRouter()) }, data: DATA, root: ROOT, end, worldJson: WORLD_JSON, findFloor, emit, allPaths: () => allFloor().flatMap((p) => p.paths || [p.path]), limits: (info) => limitFromEvent(info, emitLimits), limitsStatus: () => LIMITS });
{ const B = loadSetting(WORLD_JSON).brain; setBrain({ data: DATA, emit, root: B ? path.resolve(String(B.path).replace(/^~(?=\/|$)/, os.homedir())).normalize('NFC') : null, privateFolders: B?.private, omitOrphaned: B?.omitOrphaned }); } // activity record from the PostToolUse hook (agents.js)
setEscalation({ data: DATA, waiting: pendingConversations, calendar: async (a, b) => { const f = path.join(ROOT, 'server', 'calendar.js'); return fs.existsSync(f) ? (await import(pathToFileURL(f).href)).eventsIcloud(a, b) : { events: [] }; }, /* optional: calendar.js belongs to the Home module */ push: (p) => MOD.modules.mobile?.sendPush?.(p) ?? { sent: 0, failed: 0 }, baseUrl: () => MOD.modules.mobile?.mobileBase?.() || '' }); // phone push after a long wait (escalation.js, data/escalation.json)
setScribe({ data: DATA }); // Scribe after a turn: state and unresolved cards data/scribe.json, log data/scribe.jsonl
setChronicler({ data: DATA, emit, sendMessage, stop, findFloor });
setWorkflowRuns({ data: DATA, emit, floors: () => [...allFloor(), findFloor('brain')].filter(Boolean) }); // Workflow runs: card and figures on the floor (workflow-runs.js), poll 4 s // nightly Chronicler 23:30 (on by default), questions data/chronicler-questions.json
MOD.set({ data: DATA, emit, sendMessage, stop, floors: floorRouter, push: MOD.modules.mobile?.sendPush }); // schedulers of enabled modules (Home: sorting, house, library, playground, task office; Mail: belt and overview), not in --selftest
{ const f = path.join(ROOT, 'server', 'github-traffic.js'); if (fs.existsSync(f)) import(pathToFileURL(f).href).then((m) => m.start({ data: DATA })).catch((e) => console.error('github-traffic: ' + e.message)); } // optional, private Mesto only: daily archive of GitHub traffic, data/github-traffic.json
// Claude app sessions (app-bridge.js): floors with all their paths, the Brain and the Control center, longest path wins
setAppBridge({ data: DATA, emit, floors: () => [...world.buildings.flatMap((b) => [...b.floors, ...b.archive]), ...(world.brain?.path ? [{ id: 'brain', n: 'Second Brain', path: world.brain.path }] : []), ...(world.controlCenter ? [{ ...world.controlCenter, id: 'control-center' }] : [])] });
setPushBan(() => pushGuard(WORLD_JSON)); // Control center commit/push: never to hosts from world.json `guards.bannedPush`, nowhere when it cannot be read
// Daily copy of data/ (backup.js). Once a copy of today exists, conversations of floors that disappeared are put where their folder says (floor-moves.js).
{ const today = startBackups({ data: DATA, problem }); setTimeout(() => today().then(() => adoptOrphans(buildWorld({ fileSettings: WORLD_JSON, all: true }))).catch((e) => console.error('backup:', e.message)), 15e3).unref(); }
setRunCommand({ emit: sendToCity, allowed: allowedDir, env: cleanEnv }); // ▶ Run: output only to City tabs, the folder inside the file preview roots
setExtraAllowed(previewAllowed); // ~/.claude/CLAUDE.md, ~/.claude/rules and auto memory files (memory.js), nothing else in ~/.claude
setFiles(() => { // allowed file preview roots: `files.roots` in world.json, otherwise the Brain, every building root and the app folder
  const N = loadSetting(WORLD_JSON), m = N.brain, ex = N.files && typeof N.files === 'object' ? N.files : {};
  const roots = Array.isArray(ex.roots) && ex.roots.length ? ex.roots : [m?.path, ...Object.values(N.buildings).map((b) => b.root), ROOT];
  return { roots: roots.filter(Boolean).map((p) => p.replace(/^~(?=\/|$)/, HOME)), brain: m?.kind === 'obsidian' ? m.path.replace(/^~(?=\/|$)/, HOME) : null, sensitive: Array.isArray(ex.sensitive) ? ex.sensitive : [] };
});

// limits once a minute, only while the app is open (after 10 min without a browser the helper process closes)
let withoutClient = Date.now();
setInterval(() => {
  if (clients.size) { withoutClient = Date.now(); loadLimits(emitLimits); }
  else if (Date.now() - withoutClient > 10 * 60 * 1000) stopLimits();
}, 60 * 1000);
setInterval(() => sendAll(': tik\n\n'), 25000);
watchApp(ROOT, emit); // Control center: frontend change → SSE `app` (the app reloads itself), server code → `controlCenter`

function verifyLogin() {
  return new Promise((resolve) => {
    execFile('claude', ['auth', 'status'], { env: cleanEnv(), timeout: 15000 }, (err, stdout) => {
      try {
        resolve(JSON.parse(stdout));
      } catch {
        resolve({ loggedIn: false, error: err ? err.message : t('server.http.unknownReply') });
      }
    });
  });
}

// ---------- HTTP ----------

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json; charset=utf-8' };
// KaTeX (formulas in the chat) is served straight from node_modules, loaded only with the first message containing a formula
const KATEX = path.join(ROOT, 'node_modules', 'katex', 'dist');
const VENDOR = { '/vendor/katex/': KATEX, '/vendor/hljs/': path.join(ROOT, 'node_modules', '@highlightjs', 'cdn-assets', 'es') }; // libraries from node_modules that the app loads only when needed

// ⌘ terminal: a new iTerm window (Terminal.app if missing) with `cd <folder> && claude --resume <sid>`.
// The command goes to osascript as an argument (not by composing AppleScript), sid only a UUID, the folder must exist.
// ▶ on a bash block in the chat (2026-11-14): with `command` instead of `sid` it opens iTerm in the conversation folder and only TYPES
// the command (newline NO), the user presses Enter, so one click does not run something the agent's guards would stop. One line only.
// Without iTerm, Terminal.app with `cd` and the command goes to the clipboard (do script would run it right away).
function openTerminal({ sid, path: folder, command: entry } = {}) {
  if (!IS_MAC) throw Object.assign(new Error(t('server.terminal.onlyMac')), { code: 501 });
  const error = (m) => Object.assign(new Error(m), { code: 400 });
  if (entry != null) {
    entry = String(entry).trim();
    if (!entry || entry.length > 2000 || /[\r\n\0]/.test(entry)) throw error(t('server.terminal.oneRow'));
  } else if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sid || '')) throw error(t('server.terminal.invalidId'));
  const dir = String(folder || '').replace(/^~(?=\/|$)/, HOME);
  if (!path.isAbsolute(dir) || !fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw error(t('server.terminal.folder', { path: folder }));
  const q = (s) => `'${s.replace(/'/g, `'\\''`)}'`;
  const iterm = fs.existsSync('/Applications/iTerm.app');
  if (entry != null) {
    const script = iterm
      ? ['on run argv', 'tell application "iTerm"', 'activate', 'set w to (create window with default profile)', 'tell current session of w', 'write text (item 1 of argv)', 'write text (item 2 of argv) newline NO', 'end tell', 'end tell', 'end run']
      : ['on run argv', 'set the clipboard to (item 2 of argv)', 'tell application "Terminal"', 'activate', 'do script (item 1 of argv)', 'end tell', 'end run'];
    return new Promise((resolve, reject) => execFile('osascript', [...script.flatMap((r) => ['-e', r]), `cd ${q(dir)}`, entry], { timeout: 15000 },
      (err, _o, se) => (err ? reject(new Error(t('server.terminal.notOpened', { error: (se || err.message).trim() }))) : resolve({ ok: true, app: iterm ? 'iTerm' : 'Terminal', entered: iterm }))));
  }
  const command = `cd ${q(dir)} && claude --resume ${sid}`;
  const script = iterm
    ? ['on run argv', 'tell application "iTerm"', 'activate', 'set w to (create window with default profile)', 'tell current session of w to write text (item 1 of argv)', 'end tell', 'end run']
    : ['on run argv', 'tell application "Terminal"', 'activate', 'do script (item 1 of argv)', 'end tell', 'end run'];
  return new Promise((resolve, reject) => execFile('osascript', [...script.flatMap((r) => ['-e', r]), command], { timeout: 15000 },
    (err, _o, se) => (err ? reject(new Error(t('server.terminal.notOpened', { error: (se || err.message).trim() }))) : resolve({ ok: true, app: iterm ? 'iTerm' : 'Terminal', command }))));
}

// 📁 Floor management: Finder "Choose folder" window (osascript choose folder), returns the path with ~ instead of the home folder.
// The browser never reveals a file or folder path, so the server on the Mac does the picking (2026-11-14). Only one window at a time.
let selectRunning = false;
function selectFolder() {
  if (!IS_MAC) return Promise.reject(Object.assign(new Error(t('server.pick.onlyMac')), { code: 501 }));
  if (selectRunning) return Promise.reject(Object.assign(new Error(t('server.pick.alreadyOpen')), { code: 409 }));
  selectRunning = true;
  const start = fs.existsSync(path.join(HOME, 'Development')) ? path.join(HOME, 'Development') : HOME;
  const script = ['on run argv', 'activate', t('server.pick.script'), 'end run'];
  return new Promise((resolve, reject) => execFile('osascript', [...script.flatMap((r) => ['-e', r]), start], { timeout: 300e3 }, (err, out, se) => {
    selectRunning = false;
    if (err) return /-128/.test(String(se)) ? resolve({ cancelled: true }) : reject(new Error(t('server.pick.failed', { error: (se || err.message).trim() })));
    let c = String(out).trim().replace(/\/$/, '');
    if (c === HOME || c.startsWith(HOME + '/')) c = '~' + c.slice(HOME.length);
    resolve({ path: c });
  }));
}

// app pages and files: never inside a frame of a foreign page (a click on Allow could be lured out there, outside macOS there is no lock);
// frame-src: a visual in the chat cannot send its content away by going to a foreign address
const PAGE = { 'X-Frame-Options': 'SAMEORIGIN', 'Content-Security-Policy': "frame-ancestors 'self'; frame-src 'self' https://www.youtube-nocookie.com https://player.vimeo.com; object-src 'none'; base-uri 'self'", 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
// a file that disappears or cannot be read ends only this response; a client that leaves in the middle closes the file (pipe() alone leaves it open)
const stream = (file, res) => { const s = fs.createReadStream(file).on('error', () => res.destroy()); res.on('close', () => s.destroy()); s.pipe(res); };

// JSON body, at most 40 MB (a message may carry screenshots as base64)
async function body(req) {
  const d = (await bodyBin(req, 40e6, t('server.body.tooBig'))).toString('utf8'); // decoded as a whole: a letter with a diacritic may be split between two pieces
  return d ? JSON.parse(d) : {};
}

const json = (res, code, obj) => {
  if (res.headersSent || res.destroyed) return void res.destroy(); // an error in the middle of an answer: end it, a second header would throw again
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
};

// raw body (recording for transcription at most 25 MB, attachment 50 MB)
function bodyBin(req, max = 25e6, error = t('server.body.recording')) {
  return new Promise((resolve, reject) => {
    const pieces = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > max) { reject(new Error(error)); req.destroy(); } else pieces.push(c); });
    req.on('end', () => resolve(Buffer.concat(pieces)));
    req.on('error', reject); req.on('close', () => { if (!req.complete) reject(new Error('the connection ended')); }); // otherwise the request would wait forever
  });
}

// core POST addresses that only the app page may send (module addresses are added by modules.js)
const onlyClickCore = () => ({ // a function: texts are composed in the City language only when used
  '/api/permission': t('server.onlyClick.permission'),
  '/api/card': t('server.onlyClick.card'),
  '/api/rules': t('server.onlyClick.rules'),
  '/api/control-center/commit': t('server.onlyClick.commit'),
  '/api/control-center/push': t('server.onlyClick.push'),
  '/api/control-center/restart': t('server.onlyClick.restart'),
  '/api/terminal': t('server.onlyClick.terminal'),
  '/api/run/start': t('server.onlyClick.run'),
  '/api/run/stop': t('server.onlyClick.run'),
  '/api/conv/rewind': t('server.onlyClick.app'),
  '/api/conv/worktree-merge': t('server.onlyClick.app'),
  '/api/conv/worktree-discard': t('server.onlyClick.app'),
  '/api/worktrees': t('server.onlyClick.app'),
  '/api/memory/delete': t('server.onlyClick.app'),
  '/api/memory/promote': t('server.onlyClick.app'),
  '/api/claude-app': t('server.onlyClick.claudeApp'),
  '/api/new-session': t('server.onlyClick.newSession'),
  '/api/app-sessions/open': t('server.onlyClick.claudeApp'),
  '/api/app-sessions/handoff-prepare': t('server.onlyClick.claudeApp'), // spends tokens (a model writes the task)
  '/api/app-sessions/handoff': t('server.onlyClick.claudeApp'),
  '/api/world/floor': t('server.onlyClick.floor'),
  '/api/language': t('server.onlyClick.language'),
  '/api/sandbox': t('server.onlyClick.sandbox'),
  '/api/world/select': t('server.onlyClick.pick'),
  '/api/dispatch/run': t('server.onlyClick.dispatchStart'),
  '/api/dispatch/prepare': t('server.onlyClick.dispatchPrepare'),
  '/api/dispatch/cancel': t('server.onlyClick.dispatchCancel'),
  '/api/dispatch/card': t('server.onlyClick.dispatchCard'),
  '/api/file/open': t('server.onlyClick.fileOpen'),
  '/api/sleep': t('server.onlyClick.sleep'),
  '/api/brain/answer': t('server.onlyClick.brainReply'),
  '/api/chronicler/toggle': t('server.onlyClick.chroniclerToggle'),
  '/api/chronicler/run': t('server.onlyClick.chroniclerStart'),
  '/api/scribe': t('server.onlyClick.scribe'),
  '/api/escalation': t('server.onlyClick.escalation'),
  '/api/escalation/test': t('server.onlyClick.escalation'),
  '/api/notch/pairing': t('server.onlyClick.notchPairing'),
  '/api/notch/remove': t('server.onlyClick.notchRemove'),
});

// Mobile security (2026-11-24, risk from the atlas): tool permissions and cards that change agent rules (memory = CLAUDE.md, hiring = .claude/agents/)
// pass from mobile only with a Face ID no older than 2 min. The session (30 min) is enough for reading and writing messages. Always allow only on the Mac. Does not apply to the Mac (without req.fromMobile).
const FACE_ID_MS = 2 * 60e3, CARDS_FACE_ID = new Set(['memory', 'hire']);
const freshFaceId = (req) => !req.fromMobile || req.fromMobile.fromFaceId <= FACE_ID_MS;
const handler = async (req, res) => { // also for the mobile gateway (gateway.js): it sets req.fromMobile only after verifying the device, Face ID and a listed route
  // Protection against foreign pages: another website in the browser could otherwise send a task to an agent or click Allow (CSRF),
  // or reach the server via DNS rebinding. Host must be localhost/127.0.0.1 and POST only from our own page (Origin), or without Origin (curl).
  const host = String(req.headers.host || ''), allowed = [`localhost:${PORT}`, `127.0.0.1:${PORT}`];
  const origin = req.headers.origin, site = req.headers['sec-fetch-site'];
  if (!req.fromMobile && (!allowed.includes(host) || (req.method !== 'GET' && req.method !== 'HEAD' && ((origin && !allowed.some((h) => origin === `http://${h}`)) || (site && site !== 'same-origin' && site !== 'none'))))) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end(t('server.http.banned'));
  }
  let url; // an address like "//" is not valid; without this check one such request, also from a foreign web page, stopped the whole server
  try { url = new URL(req.url, `http://${host}`); } catch { res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end(t('server.http.notFound')); }
  const post = req.method === 'POST', route = url.pathname, q = (k) => url.searchParams.get(k);
  // Claude Code hook from a Claude app session (scripts/app-hook.sh → app-bridge.js): before the lock (the script has no tab key), so only
  // from the loopback address, with X-Agentic-Hook (a page cannot send it cross-origin without a preflight), without Origin / Sec-Fetch-Site
  // and never through the mobile gateway or the notch. Answers 204 right away, the hook does not wait for anything.
  if (route === '/api/app-bridge/hook') {
    const loop = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket?.remoteAddress);
    if (!post || req.fromMobile || !loop || req.headers['x-agentic-hook'] !== '1' || origin || site) { res.writeHead(403); return res.end(); }
    const parts = []; let n = 0;
    req.on('data', (c) => { if (n < MAX_HOOK_BODY) { parts.push(c); n += c.length; } });
    req.on('end', () => {
      res.writeHead(204); res.end();
      try { appHook(Buffer.concat(parts).subarray(0, MAX_HOOK_BODY), { entrypoint: String(req.headers['x-claude-entrypoint'] || ''), local: String(req.headers['x-claude-host-session'] || '') }); } catch (e) { console.warn('app-bridge hook:', e.message); }
    });
    return;
  }
  // Agentic Notch (notch.js): its own API before the city lock; the ordinary /api/* routes with X-Notch-Token get req.fromMobile like a phone (token + session, allowed routes only).
  // The Host check above has already run (not through the mobile gateway: it sets req.fromMobile itself and this block is skipped).
  if (await notch.intercept({ req, res, route, post, body, json, cityTabs })) return;
  // Approvals, cards and commit/push may be sent only by the app page (the browser adds Origin and Sec-Fetch-Site same-origin).
  // An agent could otherwise approve its own card via curl (2026-11-10, guard also in the agents.js hook).
  const onlyClick = { ...onlyClickCore(), ...MOD.onlyClick }[route]; // core addresses + enabled modules
  if (post && onlyClick && !req.fromMobile && (!origin || site !== 'same-origin')) return json(res, 403, { error: onlyClick }); // from mobile the gateway has already decided (token + Face ID + allowed route)
  try {
    // Lock (lock.js): without a valid tab key nothing under /api/* is reachable except the state and unlocking via Touch ID.
    if (route === '/api/lock/state') return json(res, 200, LOCK_DISABLED ? { unlocked: true, disabled: true } : { unlocked: verifyKey(req, url) });
    if (post && route === '/api/lock/unlock') {
      if (!origin || site !== 'same-origin') return json(res, 403, { error: t('server.lock.unlock') });
      const r = await unlock(); return json(res, r.ok ? 200 : 401, r);
    }
    if (post && route === '/api/lock/lock') { lock(req, url); return json(res, 200, { ok: true }); }
    if (post && route === '/api/presence') { // the City tab is on screen (heartbeat): an exception to the lock (a locked tab is on screen too), the Host/Origin check above applies
      try { return json(res, 200, notch.setPresence(await body(req))); } catch (e) { return json(res, 400, { error: e.message }); }
    }
    if (route.startsWith('/api/') && !req.fromMobile && !verifyKey(req, url)) return json(res, 401, { error: t('server.lock.locked'), locked: true });
    if (post && route === '/api/lock/activity') { activity(req, url); return json(res, 200, { ok: true }); }
    if (route === '/api/world') {
      refreshWorld();
      const complete = (p) => ({ ...p, ...floorState(p.id), team: publicTeam(p) });
      const m = world.brain && { ...world.brain, id: 'brain', ...floorState('brain'), team: world.brain.path ? publicTeam(world.brain.path) : [] };
      const c = world.controlCenter && { ...world.controlCenter, id: 'control-center', ...floorState('control-center'), team: publicTeam(world.controlCenter) };
      const home = MOD.floors(); // Home module buildings for mobile (virtual floors, not in the world)
      return json(res, 200, { ...world, modules: MOD.loaded, brain: m, controlCenter: c, home, buildings: world.buildings.map((b) => ({ ...b, floors: b.floors.map(complete), archive: b.archive.map(complete) })) });
    }
    if (route === '/api/sandbox') { // Learn lessons (sandbox.js): GET state, POST { action: create | reset | remove }
      if (!post) return json(res, 200, sandboxStatus());
      if (req.fromMobile) return json(res, 403, { error: t('server.onlyClick.sandbox') });
      try { return json(res, 200, sandboxAction(await body(req))); } catch (e) { return json(res, e.code || 500, { error: e.message }); }
    }
    if (route === '/api/world/message') return json(res, 200, listMessages(WORLD_JSON)); // Floor management: all candidates including hidden and archived (floor-admin.js)
    if (post && route === '/api/language') { // City language: writes `language` to world.json (other keys stay) and applies right away to server texts and agent prompts
      if (req.fromMobile) return json(res, 403, { error: t('server.language.mobile') });
      try { const d = await body(req); changeLanguage(WORLD_JSON, d?.language); refreshWorld(); emit({ kind: 'language', language: language() }); return json(res, 200, { ok: true, language: language() }); } catch (e) { return json(res, e.code || 400, { error: e.message }); }
    }
    if (post && route === '/api/world/floor') {
      try { const r = changeFloor(WORLD_JSON, await body(req)); refreshWorld(); return json(res, 200, r); } catch (e) { return json(res, e.code || 400, { error: e.message }); }
    }
    if (post && route === '/api/world/select') {
      try { return json(res, 200, await selectFolder()); } catch (e) { return json(res, e.code || 500, { error: e.message }); }
    }
    if (route === '/api/login') return json(res, 200, await verifyLogin());
    if (route === '/api/notifications') { // muting notifications: GET state, POST { rezim } or { quietMin } (notifications.js)
      if (!post) return json(res, 200, notificationState());
      try { const r = changeNotifications(await body(req)); emit({ kind: 'notifications', status: r }); return json(res, 200, r); } catch (e) { return json(res, e.code || 400, { error: e.message }); }
    }
    if (route === '/api/sleep') { // Mac sleep: GET state, POST { rezim: bezny | agenti | nikdy } (sleep.js); from mobile via the gateway
      if (!post) return json(res, 200, sleepState());
      try { return json(res, 200, changeSleep(await body(req))); } catch (e) { return json(res, e.code || 400, { error: e.message }); }
    }
    if (route === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': ahoj\n\n');
      res.notif = q('notif') === '1'; // an app window with 🔔 on and browser notifications allowed shows them itself
      res.who = req.fromMobile ? (req.fromMobile.notch ? 'notch' : 'mobile') : 'city';
      if (req.fromMobile?.notch) notch.watchStream(res, req.fromMobile.id); // the notch stream ends when the device is removed
      addClient(res); withoutClient = Date.now(); if (!req.fromMobile) watchStream(req, url, res);
      if (res.who === 'city') { const nav = notch.takePending(); if (nav) res.write(`data: ${JSON.stringify(nav)}\n\n`); } // navigation from the notch that found no City tab (30 s) // the mobile stream is closed by the gateway when the session expires
      if (!LIMITS.time || Date.now() - LIMITS.time > 55000) loadLimits(emitLimits);
      req.on('close', () => clients.delete(res));
      return;
    }
    // phase 3: conversations with agents
    if (route === '/api/state') return json(res, 200, { conversations: allSummaries(), limits: LIMITS, appSessions: appSessions() });
    // Claude app sessions (app-bridge.js): list, read-only preview, open in the app (click only), resolved
    if (route === '/api/app-sessions') return json(res, 200, { items: appSessions() });
    if (route === '/api/app-sessions/view') { try { return json(res, 200, await appPreview({ sid: q('sid') }, transcriptMessages)); } catch (e) { return json(res, e.code || 500, { error: e.message }); } }
    if (post && ['/api/app-sessions/open', '/api/app-sessions/resolve', '/api/app-sessions/handoff-prepare', '/api/app-sessions/handoff'].includes(route)) { // handoff: point 3, a standalone task → new session in the app
      try {
        const d = await body(req);
        const r = route === '/api/app-sessions/open' ? await appOpen(d) : route === '/api/app-sessions/resolve' ? appResolve(d) : route === '/api/app-sessions/handoff' ? await startHandoff(d) : await prepareHandoff(d, transcriptMessages);
        return json(res, 200, r);
      } catch (e) { return json(res, e.code || 500, { error: e.message }); }
    }
    if (route === '/api/workflows/history') { try { return json(res, 200, { runs: await historyRuns() }); } catch (e) { return json(res, 500, { error: e.message }); } } // Workflow history in the Workroom (30 days)
    if (route === '/api/workflows/run') { try { return json(res, 200, runDetail(q('id'))); } catch (e) { return json(res, e.code || 500, { error: e.message }); } }
    if (route === '/api/workflows/timeline') { try { return json(res, 200, await runTimeline(q('id'))); } catch (e) { return json(res, e.code || 500, { error: e.message }); } } // replay of a run (?wfReplay in the app)
    if (route === '/api/workflows') return json(res, 200, { runs: q('floor') ? floorRuns(q('floor')) : allRuns() }); // Workflow runs (workflow-runs.js)
    if (post && route === '/api/workflows/close') { try { return json(res, 200, closeRun(await body(req))); } catch (e) { return json(res, e.code || 500, { error: e.message }); } }
    if (route === '/api/conversations') {
      const d = await floorConversations(q('floor'));
      return d ? json(res, 200, d) : json(res, 404, { error: t('server.http.unknownFloor') });
    }
    if (route === '/api/commands') { // slash commands for the menu after "/" (agents.js floorCommands, cache 10 min)
      try { const z = await floorCommands(q('floor')); return z ? json(res, 200, { commands: z }) : json(res, 404, { error: t('server.http.unknownFloor') }); }
      catch (e) { return json(res, 500, { error: e.message }); }
    }
    if (route === '/api/conversation') {
      const d = await conversationDetail(q('id') || '');
      return d ? json(res, 200, d) : json(res, 404, { error: t('server.http.unknownConversation') });
    }
    if (post && route === '/api/message') {
      try { return json(res, 200, { conv: await sendMessage(await body(req)) }); }
      catch (e) { return json(res, e.code || 500, { error: e.message, ...(e.alert ? { alert: e.alert } : {}) }); } // 428: warning about an expensive continuation
    }
    if (post && ['/api/conv/rename', '/api/conv/hide', '/api/conv/trash', '/api/conv/resolve', '/api/conv/edit', '/api/conv/pin', '/api/conv/rewind-preview', '/api/conv/rewind'].includes(route)) { // rename, hide, trash, resolve, pin, edit a sent message, rewind (2026-12-03)
      const f = { '/api/conv/rename': rename, '/api/conv/hide': hide, '/api/conv/trash': toTrash, '/api/conv/resolve': resolveConv, '/api/conv/edit': editMessage, '/api/conv/pin': pin, '/api/conv/rewind-preview': rewindPreview, '/api/conv/rewind': rewind }[route];
      try { return json(res, 200, await f(await body(req))); } catch (e) { return json(res, e.code || 500, { error: e.message }); }
    }
    if (route === '/api/conv/changes' || route === '/api/conv/changes-diff') { // Changes in the chat (diff-review.js), read-only (2026-12-03)
      try { return json(res, 200, route === '/api/conv/changes' ? await convChanges({ id: q('id') || '', scope: q('scope') }) : await convDiff({ id: q('id') || '', file: q('file') || '', scope: q('scope') })); }
      catch (e) { return json(res, e.code || 500, { error: e.message }); }
    }
    if (route === '/api/conv/worktree' && !post) { // own working copy of a conversation (server/worktrees.js, 2026-12-04): state, merge, discard
      try { return json(res, 200, await convWorktree({ id: q('id') || '' })); } catch (e) { return json(res, e.code || 500, { error: e.message }); }
    }
    if (post && (route === '/api/conv/worktree-merge' || route === '/api/conv/worktree-discard')) {
      try { return json(res, 200, await (route === '/api/conv/worktree-merge' ? convWorktreeMerge : convWorktreeDiscard)(await body(req))); } catch (e) { return json(res, e.code || 500, { error: e.message }); }
    }
    if (route === '/api/worktrees') { // setting: own copy for parallel conversations (agents.js ownCopyIfNeeded), Settings window → Chat
      if (!post) return json(res, 200, worktreesSetting());
      try { return json(res, 200, setWorktreesSetting(await body(req))); } catch (e) { return json(res, e.code || 400, { error: e.message }); }
    }
    if (post && route === '/api/terminal') { // ⌘ terminal: opens iTerm (otherwise Terminal) with claude --resume in the session folder (2026-11-12)
      try { return json(res, 200, await openTerminal(await body(req))); } catch (e) { return json(res, e.code || 500, { error: e.message }); }
    }
    if (route === '/api/run' || route.startsWith('/api/run/')) { // ▶ Run at a bash block (run-command.js): POST start / stop only by a click, GET state or list; not from mobile
      if (req.fromMobile) return json(res, 403, { error: t('server.onlyClick.run') });
      try {
        if (post && route === '/api/run/start') return json(res, 200, startRun(await body(req)));
        if (post && route === '/api/run/stop') return json(res, 200, stopRun((await body(req))?.id));
        if (!post && route === '/api/run') return json(res, 200, q('id') ? runState(q('id')) : listRuns());
        return json(res, 404, { error: 'not found' });
      } catch (e) {
        const texts = { command: () => t('server.run.command'), folder: () => t('server.run.folder'), outside: () => t('server.run.outside'), running: () => t('server.run.running'), missing: () => t('server.run.missing') };
        return json(res, e.code || 500, { error: texts[e.message]?.() || e.message });
      }
    }
    if (post && route === '/api/claude-app') { // "run in Claude app" card: deep link claude://code/new via `open` (2026-11-16)
      try { const d = await body(req); if (req.fromMobile && d.no !== true) return json(res, 403, { error: t('server.http.mobileCard') }); return json(res, 200, await openInApp(d)); } catch (e) { return json(res, e.code || 500, { error: e.message }); } // mobile (2026-11-23): Close only
    }
    if (post && route === '/api/new-session') { // "run in a new session" card (run_in_new_session): a new conversation via startTask like Dispatch, or No
      try {
        const d = await body(req), K = newSessionCard(String(d.id || ''), String(d.kid || ''));
        if (!K) return json(res, 404, { error: t('server.http.cardNotFound') });
        if (K.s.status !== 'proposed') return json(res, 400, { error: t('server.http.cardResolved') });
        if (d.no === true) { K.edit({ status: 'no' }); return json(res, 200, { ok: true }); }
        // mobile may start it too (2026-11-28): the same as sending a message from mobile, the new session runs with the usual guards and approvals
        const assignment = String(d.assignment ?? K.s.assignment ?? '').trim(), title = String(d.title ?? K.s.title ?? '').trim();
        K.edit({ status: 'starts' }); // blocks a double click while the conversation is being created
        try {
          const r = await startTask({ floor: K.floor, agent: 'lead', title: title, message: assignment }, { sendMessage, findFloor });
          K.edit({ status: 'started', conv: r.id, assignment, title });
          return json(res, 200, { ok: true, conv: r.id });
        } catch (e) { K.edit({ status: 'proposed' }); throw e; }
      } catch (e) { return json(res, e.code || 500, { error: e.message }); }
    }
    if (post && route === '/api/stop') { const { id } = await body(req); return json(res, (await stop(id)) ? 200 : 404, { ok: true }); }
    if (post && route === '/api/send-now') { const { id } = await body(req); return json(res, 200, { ok: sendImmediately(id) }); } // queued message: interrupt the turn so the agent reads it right away
    if (post && route === '/api/cancel-from-queue') { const { id, uuid } = await body(req); return json(res, 200, { ok: await cancelFromQueue(id, uuid) }); } // queued message: take it out before the agent reads it
    if (post && route === '/api/permission') {
      const { id, decision, message } = await body(req);
      if (!['allow', 'always', 'reject'].includes(decision)) return json(res, 400, { error: t('server.http.unknownDecision') });
      if (req.fromMobile && decision === 'always') return json(res, 403, { error: t('server.http.allowAlways') });
      if (decision === 'allow' && !freshFaceId(req)) return json(res, 401, { error: t('server.http.faceId'), freshFaceId: true });
      const r = decide(id, decision, message); // true | false (not waiting) | { error } (expired card from before a restart)
      return r === true ? json(res, 200, { ok: true }) : json(res, 404, { error: r?.error || t('server.card.noPending') });
    }
    if (post && route === '/api/card') { const d = await body(req); if (d.yes && CARDS_FACE_ID.has(cardType(d.id)) && !freshFaceId(req)) return json(res, 401, { error: t('server.http.faceId'), freshFaceId: true }); const r = decideCard(d.id, d); return json(res, r.error ? 404 : 200, r); }
    if (route === '/api/rules') {
      if (post) return json(res, 200, { rules: cancelRule(q('floor'), (await body(req)).key) });
      return json(res, 200, { rules: rules(q('floor')) });
    }
    if (route === '/api/image') { // screenshot from a message (data/obrazky, name = content hash)
      const s = image(q('id') || '');
      if (!s) { res.writeHead(404); return res.end(t('server.http.notFound')); }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(s)] || 'application/octet-stream', 'Cache-Control': 'private, max-age=31536000, immutable' });
      return stream(s, res);
    }
    if (post && route === '/api/attachment') { // file upload: body = content, ?title= original name
      try { return json(res, 200, saveAttachment(q('title'), await bodyBin(req, 50e6, t('server.http.file50')))); }
      catch (e) { return json(res, 400, { error: e.message }); }
    }
    // File preview (files.js): allowed roots only (Brain, buildings), read only; opening in Obsidian / an app only by a click (onlyClick), not from mobile
    if (!post && route === '/api/file') { try { return json(res, 200, filePreview(q('path'), q('base'))); } catch (e) { return json(res, e.code || 400, { error: e.message }); } }
    if (!post && route === '/api/files/suggest') { try { return json(res, 200, await suggestFiles(q('base'), q('q'))); } catch (e) { return json(res, e.code || 400, { error: e.message }); } } // @file menu in the message field
    if (!post && route === '/api/file/raw') {
      let s; try { s = rawFile(q('path'), q('base')); } catch (e) { return json(res, e.code || 400, { error: e.message }); }
      res.writeHead(200, rawHeaders(s));
      return stream(s.real, res);
    }
    if (!post && route === '/api/file/office') { try { return json(res, 200, await officePreview(q('path'), q('base'))); } catch (e) { return json(res, e.code || 400, { error: e.message }); } } // Word, Excel, PowerPoint, iWork via Quick Look
    if (!post && route === '/api/file/office/part') {
      let s; try { s = officePart(q('id'), q('name')); } catch (e) { return json(res, e.code || 400, { error: e.message }); }
      res.writeHead(200, rawHeaders(s));
      return stream(s.real, res);
    }
    if (post && route === '/api/file/exist') { try { const d = await body(req); return json(res, 200, existFiles(d.paths, d.base)); } catch (e) { return json(res, e.code || 400, { error: e.message }); } }
    // Instructions & memory of a floor (memory.js): read when the floor is opened, delete one memory, promote it to a rule card
    if (!post && route === '/api/memory') { const P = findFloor(q('floor') || ''); if (!P) return json(res, 404, { error: t('server.http.unknownFloor') }); try { return json(res, 200, floorMemory(P)); } catch (e) { return json(res, 500, { error: e.message }); } }
    if (post && (route === '/api/memory/delete' || route === '/api/memory/promote')) {
      try {
        const d = await body(req), P = findFloor(String(d.floor || '')); if (!P?.path) return json(res, 404, { error: t('server.http.unknownFloor') });
        return json(res, 200, route === '/api/memory/delete' ? deleteMemory(P.path, d.file) : promoteMemory(P.id, d.file));
      } catch (e) { return json(res, e.code || 400, { error: e.message }); }
    }
    if (post && route === '/api/file/open') { try { const d = await body(req); return json(res, 200, await openFile(d.path, d.where, d.base)); } catch (e) { return json(res, e.code || 400, { error: e.message }); } }
    if (route === '/api/attachment') { // opening an attachment from its chip; nothing in it runs as an app page (sandbox, nosniff)
      const s = attachment(q('id') || '');
      if (!s) { res.writeHead(404); return res.end(t('server.http.notFound')); }
      const ext = path.extname(s).toLowerCase(), text = ['.json', '.txt', '.csv', '.md', '.log', '.xml', '.yml', '.yaml', '.py', '.js', '.ts', '.hs', '.html', '.css', '.sql'].includes(ext);
      const type = ext === '.pdf' ? 'application/pdf' : ['.png', '.jpg', '.gif', '.webp'].includes(ext) ? TYPES[ext] : text ? 'text/plain; charset=utf-8' : 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox', 'Cache-Control': 'no-store',
        'Content-Disposition': `${type === 'application/octet-stream' ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(path.basename(s))}` });
      return stream(s, res);
    }
    // Control center: app git state, file diff, commit (and push) only by a click in the app (POST with Origin and Sec-Fetch-Site same-origin, not curl without them)
    // Settings › Mac › Restart server (2026-12-01): state for the button (phase, waiting turns, start time to see the new process) and the restart itself
    if (route === '/api/restart' && !post) return json(res, 200, { available: restartAvailable(), restart: restartState(), running: runningTurns(), started: STARTED });
    if (post && route === '/api/control-center/restart') { const r = await restartFromSettings(); return json(res, r.error ? 409 : 200, r); }
    if (route === '/api/control-center') return json(res, 200, { ...(await controlCenterState(ROOT)), restart: restartState() });
    if (route === '/api/control-center/diff') { try { return json(res, 200, await diffControlCenter(ROOT, q('file') || '')); } catch (e) { return json(res, e.code || 500, { error: e.message }); } }
    if (post && route === '/api/control-center/push') { // push of unpushed commits (main → origin), without a commit
      try { const r = await pushControlCenter(ROOT); emit({ kind: 'control-center', push: r.dest }); return json(res, 200, r); }
      catch (e) { return json(res, e.code || 500, { error: e.message }); }
    }
    if (post && route === '/api/control-center/commit') {
      try { const r = await commitControlCenter(ROOT, await body(req)); emit({ kind: 'control-center', commit: r.hash }); return json(res, 200, r); }
      catch (e) { return json(res, e.code || 500, { error: e.message }); }
    }
    if (post && route === '/api/router') { // router: Haiku proposes a floor and an agent, runs nothing (router.js)
      const { text } = await body(req);
      const r = await proposeFloor(text, floorRouter());
      return json(res, r.error ? (r.error === t('server.router.emptyText') ? 400 : 502) : 200, r);
    }
    // Dispatch (dispatch.js): splitting free text into tasks (Sonnet), starting a task = a new conversation, prepared tasks in data/dispecing.json
    if (route === '/api/dispatch' && !post) return json(res, 200, dispatchState());
    if (post && route.startsWith('/api/dispatch/')) {
      try {
        const d = await body(req);
        if (route === '/api/dispatch/split') {
          const r = await splitTasks(d.text, floorRouter());
          return json(res, r.error ? (r.error === t('server.router.emptyText') ? 400 : 502) : 200, r);
        }
        if (route === '/api/dispatch/run') return json(res, 200, await startTask(d, { sendMessage, findFloor }));
        if (route === '/api/dispatch/prepare') return json(res, 200, prepareTask(d, { findFloor }));
        if (route === '/api/dispatch/cancel') return json(res, 200, cancelTask(d));
        if (route === '/api/dispatch/card') return json(res, 200, await decideTask(d, { sendMessage, findFloor, taskCard })); // task card in the Dispatcher chat (propose_tasks)
        return json(res, 404, { error: t('server.http.unknownActionDispatch') });
      } catch (e) { return json(res, e.code || 400, { error: e.message }); }
    }
    if (route === '/api/tools') return json(res, 200, toolState()); // MCP servers from `claude mcp list` (tools.js, cache 15 min)
    if (route === '/api/limits') return json(res, 200, LIMITS);
    if (route === '/api/names') { // running conversation title (agents.js instructionTitle), Settings window → Chat
      if (!post) return json(res, 200, namesState());
      try { return json(res, 200, setNames(await body(req))); } catch (e) { return json(res, e.code || 400, { error: e.message }); }
    }
    if (route === '/api/saving') { // saving level = cap of a single message (usage.js UROVNE), Settings window → Usage
      if (!post) return json(res, 200, savingState());
      try { return json(res, 200, setSaving((await body(req)).level)); } catch (e) { return json(res, e.code || 400, { error: e.message }); }
    }
    if (route === '/api/limits/breakdown' && !post) { // how much of the 5 h / week each session used, Claude app included (usage-sessions.js, 2026-11-19)
      try { return json(res, 200, await usageBreakdown(q('window') === 'week' ? 'week' : 'h5', { limits: LIMITS, conversations: allSummaries(), floors: [...allFloor(), findFloor('brain')].filter(Boolean) })); } catch (e) { return json(res, 500, { error: e.message }); }
    }
    // Routes of optional modules (Home, Mail, City on mobile): modules.js loads them only when enabled in world.json, otherwise these addresses do not exist
    // Brain: activity, orphaned notes and Chronicler questions to confirm (chronicler-night.js); answer only by a click in the app (onlyClick, not from mobile)
    if (route === '/api/brain' && !post) { try { return json(res, 200, { ...brainData(), questions: pendingQuestions(), chronicler: chroniclerState() }); } catch (e) { return json(res, 500, { error: e.message }); } }
    if (post && route === '/api/brain/answer') { try { return json(res, 200, replyToQuestion(await body(req))); } catch (e) { return json(res, e.code || 400, { error: e.message }); } }
    // Chronicler (chronicler-night.js): nightly run over the notes, 23:30, off by default; toggle and Run now only by a click (onlyClick)
    if (route === '/api/chronicler' && !post) return json(res, 200, chroniclerState());
    if (post && route.startsWith('/api/chronicler/')) {
      try {
        const d = await body(req);
        if (route === '/api/chronicler/toggle') { const r = toggleChronicler(d.task, d.enabled === true); emit({ kind: 'brain', type: 'chronicler' }); return json(res, 200, r); }
        if (route === '/api/chronicler/run') { await startChronicler(d.task); return json(res, 200, chroniclerState()); }
        return json(res, 404, { error: t('server.http.unknownActionChronicler') });
      } catch (e) { return json(res, e.code || 400, { error: e.message }); }
    }
    if (route === '/api/notch/devices' && !post) return json(res, 200, { devices: notch.list(), pairing: notch.pairingState() }); // Settings › Mac › Agentic Notch
    if (post && route === '/api/notch/pairing') { try { return json(res, 200, notch.pairingRequest()); } catch (e) { return json(res, e.code || 400, { error: e.message, ...(e.wait_s ? { wait_s: e.wait_s } : {}) }); } }
    if (post && route === '/api/notch/remove') { try { return json(res, 200, notch.remove((await body(req)).id)); } catch (e) { return json(res, e.code || 400, { error: e.message }); } }
    if (route === '/api/escalation' || route === '/api/escalation/test') { // phone push for long waiting (escalation.js), Settings window → Notifications
      if (!post) return json(res, 200, escalationState());
      try {
        if (route === '/api/escalation/test') return json(res, 200, await sendEscalationTest());
        return json(res, 200, changeEscalation(await body(req)));
      } catch (e) { return json(res, e.code || 400, { error: e.message }); }
    }
    if (route === '/api/scribe') { // Scribe after a turn (scribe.js), Settings window → Chat; change only by a click (onlyClick)
      if (!post) return json(res, 200, scribeState());
      try { return json(res, 200, changeScribe(await body(req))); } catch (e) { return json(res, e.code || 400, { error: e.message }); }
    }
    if (await MOD.handle({ req, res, url, post, path: route, q, body, bodyBin, json: (r, code, obj) => { json(r, code, obj); return true; } })) return;
    if (['/api/today', '/api/home', '/api/tower'].includes(route) && !MOD.loaded.home) return json(res, 404, { error: t('server.http.moduleHome') }); // the app takes 404 as "without Home"
    if (post && route === '/api/speak') { // Autopilot on mobile: text → MP3 (Azure, speak.js)
      if (!fs.existsSync(path.join(ROOT, 'server', 'speak.js'))) return json(res, 404, { error: t('server.http.voice') }); // optional, in the package it belongs to the mobile module
      try { const { speak } = await import('./server/speak.js'); const { b, type, voice } = await speak((await body(req)).text); res.writeHead(200, { 'Content-Type': type, 'Content-Length': b.length, 'Cache-Control': 'no-store', 'X-Hlas': voice }); return res.end(b); }
      catch (e) { return json(res, e.code || 500, { error: e.message }); }
    }
    if (post && route === '/api/transcript/polish') { // end of live dictation: Haiku polishes the whole text once
      try { const d = await body(req); const raw = String(d.text || '').slice(0, 20000); return json(res, 200, { text: await polishTranscript(raw, { words: String(d.words || '').slice(0, 600), context: String(d.context || '').slice(-1500) }) }); }
      catch (e) { return json(res, 500, { error: e.message }); }
    }
    if (post && route === '/api/transcript/prepare') { prepareTranscription().catch(() => {}); return json(res, 200, { ok: true }); }
    if (post && route === '/api/transcript') {
      try {
        const type = String(req.headers['content-type'] || 'audio/webm');
        const ctx = { words: (url.searchParams.get('words') || '').slice(0, 900), context: (url.searchParams.get('context') || '').slice(0, 1500), polish: url.searchParams.get('polish') !== '0' }; // optional, from the app (vocabulary, recent messages; polish=0 = live piece)
        return json(res, 200, await transcription(await bodyBin(req), type.includes('mp4') ? 'mp4' : type.includes('ogg') ? 'ogg' : type.includes('wav') ? 'wav' : 'webm', ctx));
      } catch (e) { return json(res, 500, { error: e.message }); }
    }

    // Preview: /nahlad/ = the app from the worktree ../mesto-agentov-nahlad (preview branch), on the same API and data.
    if (url.pathname === '/preview') { res.writeHead(302, { Location: '/preview/' }); return res.end(); }
    if (url.pathname.startsWith('/preview/') && fs.existsSync(PREVIEW)) {
      const rest = url.pathname.slice('/preview'.length), s = path.join(PREVIEW, rest === '/' ? 'index.html' : rest);
      if (!s.startsWith(PREVIEW + path.sep) || !fs.existsSync(s) || !fs.statSync(s).isFile()) { res.writeHead(404); return res.end(t('server.http.notFound')); }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(s)] || 'application/octet-stream', 'Cache-Control': 'no-cache', ...PAGE });
      return stream(s, res);
    }

    // static files from public/ (and KaTeX, highlight.js from node_modules under /vendor/…)
    const ven = Object.keys(VENDOR).find((v) => url.pathname.startsWith(v)), root = ven ? VENDOR[ven] : path.join(ROOT, 'public');
    const file = ven ? path.join(root, url.pathname.slice(ven.length)) : path.join(ROOT, 'public', url.pathname === '/' ? 'index.html' : url.pathname);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404);
      return res.end(t('server.http.notFound'));
    }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', ...PAGE }); // always current modules after an app change (the browser only asks whether they changed)
    stream(file, res);
  } catch (e) {
    json(res, 500, { error: e.message });
  }
};
// an error outside the handler's own try/catch ends only that request, not the server
const server = http.createServer((req, res) => { handler(req, res).catch((e) => { console.error('http:', req.method, e); try { if (res.headersSent) res.destroy(); else json(res, 500, { error: e.message }); } catch {} }); });

// localhost only, never to the network (mobile goes through the gateway.js gateway, which calls `handler` only after verification).
server.on('error', (e) => { console.error(`server: ${e.message}`); if (!server.listening) { ended(); process.exit(1); } }); // before it listens: the port was taken at the last moment, this process saves nothing over the other one; later (a connection that could not be accepted) the server goes on
server.listen(PORT, '127.0.0.1', () => {
  console.log(t('server.start.running', { port: PORT }));
  for (const p of MOD.start({ handler })) Promise.resolve(p).then((b) => b?.status && console.log(t('server.start.brana', { status: b.status().status, detail: b.status().detail ? ' (' + b.status().detail + ')' : '' }))).catch((e) => console.warn(t('server.start.moduleError'), e.message)); // mobile gateway (module-mobile.js)
  verifyLogin().then((a) => {
    if (!a.loggedIn) console.log(t('server.start.loggedOut'));
    else console.log(t('server.start.login', { method: a.authMethod, subscription: a.subscriptionType ? ' (' + a.subscriptionType + ')' : '' }));
    console.log(t('server.start.agents', { version: CLAUDE_VERSION || '?', source: CLAUDE_BIN ? t('server.start.your') : t('server.start.bundled') }));
  });
  startTools({ bin: CLAUDE_BIN, env: cleanEnv() }); // `claude mcp list` in the background after start
});
