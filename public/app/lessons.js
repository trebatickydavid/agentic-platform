// lessons.js – the Learn lessons as data (2026-12-03, engine tour.js, list in Settings › Learn). Texts app.learn.* (i18n en-learn.js, sk-learn.js).
// Lessons: Basics (the former six-step tour), First task live (in the Sandbox, a real agent and a real card), Workroom, Team and modes,
// Dispatch and memory. A step without `quick: false` is in both modes, `quick: false` only in the detailed one. Fields of a step: tour.js header.
// The live lesson creates the Sandbox floor through the server (server/sandbox.js); the conversation there runs on the floor preset
// (Haiku, low effort, Ask), so it costs little. Nothing is sent for the user: the lesson only types the task in, the user sends it themself.
import * as THREE from 'three';
import { $, esc } from './utils.js';
import { t } from './i18n.js';
import { active, city, workroom, changesView } from './state.js';
import { CONV_STORE, sandbox } from './api.js';
import { WORLD } from './world.js';
import { isControlCenter } from './control-center.js';
import { isDispatch } from './dispatch.js';
import { setEditor } from './editor.js';
import { newConvWith, openConv, convState, height } from './conversations.js';
import { openChanges, closeChanges } from './changes.js';
import { closeWorkroom } from './workroom.js';

const RUNNING = ['running', 'pending'];
const visible = (el) => !!el && el.getClientRects().length > 0 && el.getBoundingClientRect().width > 0;
export const elRect = (...els) => { // union of the visible elements (selectors or elements)
  const rs = els.map((e) => (typeof e === 'string' ? document.querySelector(e) : e)).filter(visible).map((e) => e.getBoundingClientRect()); if (!rs.length) return null;
  return { left: Math.min(...rs.map((r) => r.left)), top: Math.min(...rs.map((r) => r.top)), right: Math.max(...rs.map((r) => r.right)), bottom: Math.max(...rs.map((r) => r.bottom)) };
};
// the floor of a lesson: the one already open, otherwise the most recently active project (not the Brain, Control center, Dispatch or the Sandbox)
function lessonFloor() {
  const project = (n) => { const P = WORLD.floors.get(n); return !!P && !isControlCenter(n) && P.def.id !== 'brain' && !isDispatch(P.def.id) && !P.def.sandbox; };
  if (active && active !== city && active.n && city?.floors?.has(active.n) && project(active.n)) return active.n;
  let best = null, when = -1;
  for (const n of city?.floors?.keys() || []) {
    const P = WORLD.floors.get(n); if (!project(n)) continue;
    const a = P.def.activity || 0; if (a > when) { when = a; best = n; }
  }
  return best;
}
function floorRect(n) { // screen rectangle of a floor in the 3D city (both Layers and the Original city keep the group in city.floors)
  const x = city?.floors?.get(n); if (!x?.g || !city.camera) return null;
  const b = new THREE.Box3().setFromObject(x.g); if (b.isEmpty()) return null;
  let l = Infinity, tp = Infinity, r = -Infinity, bt = -Infinity; const v = new THREE.Vector3();
  for (let k = 0; k < 8; k++) {
    v.set(k & 1 ? b.max.x : b.min.x, k & 2 ? b.max.y : b.min.y, k & 4 ? b.max.z : b.min.z).project(city.camera);
    const sx = (v.x + 1) / 2 * innerWidth, sy = (1 - v.y) / 2 * innerHeight;
    l = Math.min(l, sx); r = Math.max(r, sx); tp = Math.min(tp, sy); bt = Math.max(bt, sy);
  }
  if (r < 0 || l > innerWidth || bt < 0 || tp > innerHeight) return null;
  return { left: l, top: tp, right: r, bottom: bt };
}

// ---------- small building blocks of the cards ----------
const p = (k, v) => `<p>${t(k, v)}</p>`;
const small = (k, v) => `<p class="tourSmall">${t(k, v)}</p>`;
const quote = (text) => `<p class="tourQuote">${esc(text)}</p>`;
const mock = (head, lines, ok, no) => `<div class="tourMock"><div class="mono">${esc(head)}</div>${lines ? `<pre>${esc(lines)}</pre>` : ''}<div class="tourMockBtns"><span class="btn ok">${esc(ok)}</span>${no ? `<span class="btn no">${esc(no)}</span>` : ''}</div></div>`;
const table = (rows) => `<table class="tourTable">${rows.map(([a, b]) => `<tr><th>${a}</th><td>${b}</td></tr>`).join('')}</table>`;
const howTable = () => table([1, 2, 3, 4, 5, 6].map((k) => [t(`app.tour.how.a${k}`), t(`app.tour.how.b${k}`)])) + `<p class="tourRule">${t('app.tour.how.rule')}</p>`;

// ---------- the live lesson (Sandbox) ----------
const conv = (L) => (L.convId ? CONV_STORE.conv.get(L.convId) : null);
const sandboxFloor = () => { for (const [n, P] of WORLD.floors) if (P.def.sandbox) return n; return null; }; // only one Sandbox exists (source.js keeps the flag)
async function prepareSandbox(L) {
  let s = await sandbox();
  if (!s.exists) s = await sandbox({ action: 'create' });
  L.sbLang = s.lang; L.sbPath = s.path;
  L.sandboxN = sandboxFloor();
  if (!L.sandboxN) L.reload = true; // the floor appears only after the world is loaded again: tour.js reloads the page and continues with the next step
}
const pendingCard = () => [...document.querySelectorAll('#content .card [data-sch][data-r="allow"]')].pop()?.closest('.card') || null;
const typeIn = (text) => { setEditor(text); height(); setTimeout(() => $('agText')?.focus(), 0); };
// a turn of the lesson conversation finished: it ran (or waited for a card) and does not run any more
// (L.first: the first turn of a new conversation, its end state counts even when the poll missed 'running')
const ENDED = ['done', 'reply', 'error'];
function turnDone(L) {
  const v = conv(L); if (!v) return false;
  if (RUNNING.includes(v.status)) { L.ran = true; return false; }
  return !!L.ran || (!!L.first && ENDED.includes(v.status));
}
const sbFile = (L) => (L.sbLang === 'sk' ? 'pozdrav.js' : 'greet.js');

const LIVE = {
  id: 'live', persist: true, minutes: { quick: 3, detail: 3 }, single: true,
  context: (L, saved) => Object.assign(L, saved || {}, { sandboxN: saved ? sandboxFloor() : null, save: () => ({ convId: L.convId, sandboxN: L.sandboxN, sbLang: L.sbLang, sbPath: L.sbPath, known: L.known }), finish: () => { if (changesView) closeChanges(); } }),
  steps: [
    { k: 'app.learn.live.intro', body: () => p('app.learn.live.intro.text') + small('app.learn.live.intro.cost') },
    { k: 'app.learn.live.prepare', noBack: true, enter: prepareSandbox, waitFor: (L) => !!L.sandboxN, auto: true, autoDelay: 200 },
    { k: 'app.learn.live.read', phase: 'sandbox', open: true, noBack: true,
      enter: (L) => {
        if (!L.sandboxN || active?.n !== L.sandboxN) throw new Error(t('app.learn.live.noFloor')); // never type the task into another project
        const pid = WORLD.floors.get(L.sandboxN)?.def.id; L.known = [...CONV_STORE.conv.values()].filter((x) => x.floor === pid).map((x) => x.id); L.convId = null; L.ran = false; L.first = true; newConvWith('lead'); typeIn(t('app.learn.live.read.task')); },
      rect: () => elRect('#agEnter'),
      body: () => p('app.learn.live.read.text') + quote(t('app.learn.live.read.task')) + small('app.learn.live.read.send'),
      waitFor: (L) => {
        if (!L.convId) { const known = new Set(L.known || []); const v = [...CONV_STORE.conv.values()].find((x) => !known.has(x.id) && !x.parent && WORLD.floors.get(L.sandboxN)?.def.id === x.floor); if (v) L.convId = v.id; }
        if (L.convId) turnDone(L);
        return !!L.convId;
      }, auto: true, autoDelay: 300 },
    { k: 'app.learn.live.answer', phase: 'sandbox', open: true, noBack: true, rect: () => elRect('#content'), waitFor: turnDone, auto: true, autoDelay: 1500 },
    { k: 'app.learn.live.write', phase: 'sandbox', open: true, noBack: true,
      enter: (L) => { if (L.convId && convState.open !== L.convId) openConv(L.convId); L.ran = false; L.first = false; L.turnCount = conv(L)?.count || 0; typeIn(t('app.learn.live.write.task', { file: sbFile(L) })); },
      rect: () => elRect('#agEnter'),
      body: (L) => p('app.learn.live.write.text') + quote(t('app.learn.live.write.task', { file: sbFile(L) })),
      waitFor: (L) => { const v = conv(L); if (!v) return false; if (v.status === 'pending' && pendingCard()) return true; turnDone(L); return !!L.ran && !RUNNING.includes(v.status); }, auto: true, autoDelay: 400 },
    { k: 'app.learn.live.card', phase: 'sandbox', open: true, live: true, noBack: true,
      enter: (L) => { L.hadCard = !!pendingCard(); },
      rect: () => elRect(pendingCard() || '#content'),
      body: (L) => (L.hadCard ? p('app.learn.live.card.text') + small('app.learn.live.card.note') : p('app.learn.live.card.none')),
      waitFor: (L) => !L.hadCard || (!pendingCard() && conv(L)?.status !== 'pending'), auto: true, autoDelay: 500 },
    { k: 'app.learn.live.result', phase: 'sandbox', open: true, noBack: true, rect: () => elRect('#content'),
      waitFor: (L) => !RUNNING.includes(conv(L)?.status) },
    { k: 'app.learn.live.changes', phase: 'sandbox', open: true, noBack: true,
      enter: async (L) => { // opens the panel and unfolds the first changed file, so the diff is visible right away
        if (!L.convId) return; openChanges(L.convId);
        for (let k = 0; k < 15; k++) { await new Promise((r) => setTimeout(r, 200)); const f = document.querySelector('#changesPanel .chFile[data-chf]'); if (f) { if (!f.classList.contains('open')) f.click(); break; } }
      },
      rect: () => elRect('#changesPanel') || elRect('.chBtn'),
      body: () => p('app.learn.live.changes.text') + small('app.learn.live.changes.note') },
    { k: 'app.learn.live.undo', phase: 'sandbox', noBack: true, rect: () => null,
      body: (L) => p('app.learn.live.undo.text') + (L.resetDone ? `<p><b>${t('app.learn.live.undo.done')}</b></p>` : `<p><button class="btn no" data-tour="act">${t('app.learn.live.undo.btn')}</button></p>`) + small('app.learn.live.undo.note'),
      action: async (L) => { await sandbox({ action: 'reset' }); L.resetDone = true; if (changesView) closeChanges(); } },
  ],
};

// ---------- lessons ----------
export const LESSONS = [
  { id: 'basics', minutes: { quick: 1, detail: 5 }, steps: [
    { k: 'app.tour.how', body: howTable, wide: true },
    { k: 'app.tour.floor', phase: 'city', rect: (L) => floorRect(L.n), live: true, body: (L) => p('app.tour.floor.text', { n: esc(L.n || '') }) },
    { k: 'app.tour.field', phase: 'floor', rect: () => elRect('#agEnter .convField'), body: () => p('app.tour.field.text') + quote(t('app.conv.first1')) },
    { k: 'app.tour.mode', phase: 'floor', quick: false, rect: () => elRect('#agChoiceBtn') },
    { k: 'app.tour.card', phase: 'floor', rect: () => elRect('#content'), body: () => p('app.tour.card.text') + mock(t('app.tour.card.mockHead'), `+ ## ${t('app.tour.card.mockLine')}\n+ npm start`, t('app.conv.allow'), t('app.conv.reject')) },
    { k: 'app.learn.basics.team', phase: 'floor', quick: false, rect: () => elRect('#team') },
    { k: 'app.tour.router', phase: 'city', rect: () => elRect('#prNewH', '#router'), body: () => p('app.tour.router.text') + small('app.tour.router.keys') },
    { k: 'app.learn.basics.next', quick: false, body: () => p('app.learn.basics.next.text') + table(['live', 'workroom', 'team', 'dispatch'].map((id) => [t(`app.learn.${id}.title`), t(`app.learn.${id}.description`)])) },
  ] },
  LIVE,
  { id: 'workroom', minutes: { quick: 1, detail: 3 },
    context: (L) => { L.wasWorkroom = !!workroom; L.finish = () => { if (!L.wasWorkroom && workroom) closeWorkroom(); }; },
    steps: [
      { k: 'app.learn.workroom.intro', phase: 'workroom', rect: () => null },
      { k: 'app.learn.workroom.list', phase: 'workroom', rect: () => elRect('#workroom .pr-list') },
      { k: 'app.learn.workroom.filters', phase: 'workroom', quick: false, rect: () => elRect('#workroom .pr-zh', '#prFl') },
      { k: 'app.learn.workroom.chat', phase: 'workroom', rect: () => elRect('#panel') },
      { k: 'app.learn.workroom.status', phase: 'workroom', quick: false, rect: () => elRect('#workroom .pr-status') },
      { k: 'app.learn.workroom.resume', phase: 'workroom', quick: false, rect: () => elRect('#workroom .pr-list') },
      { k: 'app.learn.workroom.exit', phase: 'workroom', rect: () => elRect('#workroom .pr-top') },
    ] },
  { id: 'team', minutes: { quick: 1, detail: 3 }, steps: [
    { k: 'app.learn.team.panel', phase: 'floor', rect: () => elRect('#team') },
    { k: 'app.learn.team.propose', phase: 'floor', rect: () => elRect('#agEnter'),
      body: () => p('app.learn.team.propose.text') + quote(t('app.conv.first3')) + mock(t('app.learn.team.propose.mockHead'), t('app.learn.team.propose.mockLines'), t('app.learn.team.propose.hire'), t('app.learn.team.propose.no')) },
    { k: 'app.learn.team.deleg', phase: 'floor', quick: false, rect: () => elRect('#content'),
      body: () => p('app.learn.team.deleg.text') + mock(t('app.learn.team.deleg.mockHead'), t('app.learn.team.deleg.mockLines'), t('app.learn.team.deleg.ok'), t('app.learn.team.deleg.self')) },
    { k: 'app.learn.team.modes', phase: 'floor', wide: true, rect: () => elRect('#agChoiceBtn'),
      body: () => p('app.learn.team.modes.text') + table(['ask', 'edits', 'plan', 'auto'].map((m) => [t(`app.learn.team.modes.${m}`), t(`app.learn.team.modes.${m}D`)])) },
    { k: 'app.learn.team.guards', quick: false, rect: () => null },
  ] },
  { id: 'dispatch', minutes: { quick: 1, detail: 3 }, steps: [
    { k: 'app.learn.dispatch.router', phase: 'city', rect: () => elRect('#prNewH', '#router') },
    { k: 'app.learn.dispatch.dispatch', phase: 'city', rect: () => null },
    { k: 'app.learn.dispatch.memory', phase: 'floor', rect: () => elRect('#content'),
      body: () => p('app.learn.dispatch.memory.text') + mock(t('app.learn.dispatch.memory.mockHead'), t('app.learn.dispatch.memory.mockLine'), t('app.learn.dispatch.memory.add'), t('app.learn.dispatch.memory.no')) },
    { k: 'app.learn.dispatch.scribe', quick: false, rect: () => null },
    { k: 'app.learn.dispatch.changes', phase: 'floor', rect: () => elRect('.chBtn') || elRect('#content') },
    { k: 'app.learn.dispatch.undo', quick: false, phase: 'floor', rect: () => elRect('#content') },
  ] },
];

// the first-run card: Quick / Detailed / Live in the Sandbox / Later (one step without the usual buttons)
const choice = (l, m, key, min) => `<button class="tourPick" data-tour="pick" data-l="${l}" data-m="${m}"><b>${t(key)}</b><span>${t('app.learn.minutes', { n: min })}${l === 'live' ? ' · ' + t('app.learn.choose.liveCost') : ''}</span></button>`;
export const CHOOSER = { id: 'chooser', steps: [
  { k: 'app.learn.choose', noButtons: true, kicker: () => t('app.learn.choose.kicker'),
    body: () => p('app.learn.choose.text') + `<div class="tourPicks">${choice('basics', 'quick', 'app.learn.choose.quick', 1)}${choice('basics', 'detail', 'app.learn.choose.detail', 5)}${choice('live', 'detail', 'app.learn.choose.live', 3)}</div>`
      + `<div class="tourBtns"><span class="tourGap"></span><button class="btn no" data-tour="pick" data-l="">${t('app.learn.choose.later')}</button></div>` },
] };

// state of one run of a lesson (L): the lesson floor, the Sandbox, the conversation; saved = state from before a page reload (live lesson)
export function lessonContext(def, saved) {
  const L = { n: lessonFloor(), error: '' };
  def.context?.(L, saved);
  return L;
}
