// tour.js – Learn (onboarding, 2026-12-03): the engine of interactive lessons. The lessons themselves
// are data in lessons.js (steps, quick/detail, the live lesson in the Sandbox), the list is in Settings › Learn (settings.js).
// At the first start a small card offers Quick (~1 min) / Detailed (~5 min) / Live in the Sandbox (~3 min) / Later instead of a tour right away.
// A step: phase (city | floor | sandbox | workroom, where it happens), rect (what to cut out of the dimmed layer, null = card in the center),
// body, quick: false (only in the detailed mode), enter (an action before it is shown, e.g. typing a task into the field via setEditor),
// waitFor (a condition checked on CONV_STORE events and every 500 ms: an element appeared, the agent answered, a card came; with auto the lesson
// moves on by itself), open (clicks and keys pass to the app: the user sends the message or approves the card themself).
// Done lessons: localStorage LEARN_KEY ({ id: 'quick' | 'detail' }). A lesson interrupted by a page reload (the Sandbox floor appears only
// after the world is loaded again) continues from sessionStorage RESUME_KEY.
// Cost: zero in the render loop; DOM only while a lesson runs, the floor rectangle (Box3 + 8 projections) is recomputed 2.5× per second only in live steps.
import { $, esc, STANDALONE } from './utils.js';
import { t } from './i18n.js';
import { active, city, workroom } from './state.js';
import { CONV_STORE, isReal } from './api.js';
import { enterFloor, backToCity } from './navigation.js';
import { openWorkroom, closeWorkroom } from './workroom.js';
import { LESSONS, CHOOSER, lessonContext } from './lessons.js';

export const TOUR_KEY = 'agentic-tour-done'; // the first-run choice was shown (or the user is an existing one)
export const LEARN_KEY = 'agentic-learn-done';
const RESUME_KEY = 'agentic-learn-resume';
const TOUR = { on: false, i: 0, el: null, timer: 0, waitT: 0, busy: false, lesson: null, mode: 'detail', steps: [], L: null, ready: false };
const readLS = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const saveLS = (k, v) => { try { localStorage.setItem(k, v); } catch {} };
const ss = { get: (k) => { try { return JSON.parse(sessionStorage.getItem(k) || 'null'); } catch { return null; } }, set: (k, v) => { try { v == null ? sessionStorage.removeItem(k) : sessionStorage.setItem(k, JSON.stringify(v)); } catch {} } };
export const visible = (el) => !!el && el.getClientRects().length > 0 && el.getBoundingClientRect().width > 0; // not offsetParent: it is null for position: fixed
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export function lessonsDone() { try { return JSON.parse(readLS(LEARN_KEY) || '{}') || {}; } catch { return {}; } }
function markDone(id, mode) { const d = lessonsDone(); if (d[id] !== 'detail') d[id] = mode; saveLS(LEARN_KEY, JSON.stringify(d)); dispatchEvent(new Event('city-settings')); }

async function goPhase(phase) { // moves the app to where the step happens; returns when the scene is there
  const L = TOUR.L;
  if (phase !== 'workroom' && workroom) { closeWorkroom(); await wait(250); }
  const n = phase === 'sandbox' ? L.sandboxN : phase === 'floor' ? L.n : null;
  if (n && (active === city || active?.n !== n)) { await enterFloor(n); await wait(450); }
  if (phase === 'city' && active && active !== city) { await backToCity(); await wait(450); }
  if (phase === 'workroom' && !workroom) { await openWorkroom(); await wait(350); }
}
function build() {
  const el = document.createElement('div'); el.id = 'tour';
  el.innerHTML = '<div id="tourBlock"></div><div id="tourSpot"></div><div id="tourCard" class="box" role="dialog" aria-modal="true"></div>';
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-tour]'); if (!b || b.disabled) return;
    const a = b.dataset.tour;
    if (a === 'next') step(TOUR.i + 1); else if (a === 'back') step(TOUR.i - 1);
    else if (a === 'pick') { const id = b.dataset.l, mode = b.dataset.m; end(false); if (id) startLesson(id, mode); else laterHint(); }
    else if (a === 'act') { const S = TOUR.steps[TOUR.i]; b.disabled = true; try { await S.action?.(TOUR.L, b.dataset.v); } catch (err) { TOUR.L.error = err.message; } if (TOUR.on && TOUR.steps[TOUR.i] === S) draw(); }
    else end(false);
  });
  document.body.append(el); return el;
}
function laterHint() { import('./panel.js').then((m) => m.toast(t('app.learn.later'))).catch(() => {}); }
function place() { // cut-out and the card next to it (below, above, or beside the cut-out; in the center without one)
  if (!TOUR.on) return;
  const S = TOUR.steps[TOUR.i]; if (!S) return;
  let r = null; try { r = S.rect ? S.rect(TOUR.L) : null; } catch {}
  const spot = $('tourSpot'), card = $('tourCard'), pad = 8, gap = 14;
  card.classList.toggle('wide', !!S.wide);
  TOUR.el.classList.toggle('center', !r);
  if (!r) { card.style.left = Math.max(12, (innerWidth - card.offsetWidth) / 2) + 'px'; card.style.top = Math.max(12, (innerHeight - card.offsetHeight) / 2) + 'px'; return; }
  const L = Math.max(4, r.left - pad), T = Math.max(4, r.top - pad), R = Math.min(innerWidth - 4, r.right + pad), B = Math.min(innerHeight - 4, r.bottom + pad);
  Object.assign(spot.style, { left: L + 'px', top: T + 'px', width: (R - L) + 'px', height: (B - T) + 'px' });
  const w = card.offsetWidth, h = card.offsetHeight, clampX = (x) => Math.min(innerWidth - w - 12, Math.max(12, x)), clampY = (y) => Math.min(innerHeight - h - 12, Math.max(12, y));
  let x, y;
  if (B + gap + h < innerHeight) { x = clampX(L + (R - L) / 2 - w / 2); y = B + gap; }
  else if (T - gap - h > 0) { x = clampX(L + (R - L) / 2 - w / 2); y = T - gap - h; }
  else if (L - gap - w > 0) { x = L - gap - w; y = clampY(T + (B - T) / 2 - h / 2); }
  else { x = clampX(R + gap); y = clampY(T + (B - T) / 2 - h / 2); }
  card.style.left = x + 'px'; card.style.top = y + 'px';
}
const satisfied = (S) => { if (!S.waitFor) return true; try { return !!S.waitFor(TOUR.L); } catch { return false; } };
function draw() { // the card of the current step (also redrawn when its waitFor condition changes)
  const S = TOUR.steps[TOUR.i], i = TOUR.i, n = TOUR.steps.length, last = i === n - 1, L = TOUR.L;
  const ok = satisfied(S), single = n === 1;
  const title = S.title ? S.title(L) : t(`${S.k}.title`);
  const body = S.body ? S.body(L) : `<p>${t(`${S.k}.text`)}</p>`;
  const waiting = !ok ? `<div class="tourWait"><span class="tourDot"></span><b>${S.waitText ? S.waitText(L) : t(`${S.k}.wait`)}</b></div>` : '';
  const err = L.error ? `<p class="tourErr">${esc(L.error)}</p>` : '';
  const btns = S.noButtons ? '' : `<div class="tourBtns">${last ? '' : `<button class="btn no" data-tour="skip">${t(TOUR.lesson === 'basics' ? 'app.tour.skip' : 'app.learn.stop')}</button>`}<span class="tourGap"></span>${i && !S.noBack ? `<button class="btn no" data-tour="back">${t('app.tour.back')}</button>` : ''}${S.auto && !ok ? '' : `<button class="btn ok" data-tour="next" ${ok ? '' : 'disabled'}>${last ? t('app.tour.done') : t('app.tour.next')}</button>`}</div>`;
  $('tourCard').innerHTML = `<div class="tourHead"><span class="mono">${single ? esc(S.kicker ? S.kicker(L) : '') : esc(t('app.tour.count', { i: i + 1, n })) + (TOUR.lesson ? ' · ' + esc(t(`app.learn.${TOUR.lesson}.title`)) : '')}</span><b>${title}</b></div>
    <div class="tourBody">${body}${err}${waiting}</div>${btns}`;
  TOUR.drawn = ok;
  place();
  if (!S.open) $('tourCard').querySelector('[data-tour="next"]:not([disabled])')?.focus();
}
function check() { // waitFor: the condition is met → redraw (or move on by itself with auto)
  if (!TOUR.on || TOUR.busy) return;
  const S = TOUR.steps[TOUR.i]; if (!S?.waitFor) return;
  const ok = satisfied(S);
  if (ok && S.auto) { const i = TOUR.i; clearInterval(TOUR.waitT); setTimeout(() => { if (TOUR.on && TOUR.i === i) step(i + 1); }, S.autoDelay ?? 600); return; }
  if (ok !== TOUR.drawn) draw();
}
async function step(i) {
  if (TOUR.busy) return;
  if (i >= TOUR.steps.length) return end(true);
  i = Math.max(0, i); const S = TOUR.steps[i];
  TOUR.busy = true; TOUR.el.classList.add('moving'); clearInterval(TOUR.waitT); clearInterval(TOUR.timer);
  TOUR.L.error = '';
  try { if (S.phase) await goPhase(S.phase); if (S.enter) await S.enter(TOUR.L); } catch (err) { TOUR.L.error = err.message || String(err); }
  if (!TOUR.on) return;
  if (TOUR.L.reload) { ss.set(RESUME_KEY, { id: TOUR.lesson, mode: TOUR.mode, i: i + 1, L: TOUR.L.save?.() }); location.reload(); return; } // a new floor (Sandbox): the world is loaded again, the lesson continues
  TOUR.i = i; TOUR.busy = false; TOUR.el.classList.remove('moving');
  TOUR.el.classList.toggle('open', !!S.open);
  if (TOUR.lesson && TOUR.persist) ss.set(RESUME_KEY, { id: TOUR.lesson, mode: TOUR.mode, i, L: TOUR.L.save?.() });
  draw();
  if (S.live || S.open) TOUR.timer = setInterval(place, 400); // the city may rotate or fly, the chat grows
  if (S.waitFor) { TOUR.waitT = setInterval(check, 500); check(); }
}
function onKey(e) { // while a lesson runs, the app's shortcuts are off: → and Enter next, ← back, Esc ends it; open steps let keys through (typing, ⌘↵)
  if (!TOUR.on) return;
  const S = TOUR.steps[TOUR.i];
  if (S?.open && !e.target.closest?.('#tourCard')) { if (e.key === 'Escape' && !document.querySelector('#agChoiceUi.on, #recipientUi.on, #plusUi.on')) { e.stopPropagation(); e.preventDefault(); end(false); } return; }
  e.stopPropagation();
  if (e.key === 'Escape') { e.preventDefault(); end(false); }
  else if ((e.key === 'ArrowRight' || e.key === 'Enter') && satisfied(S) && !S.noButtons) { e.preventDefault(); step(TOUR.i + 1); }
  else if (e.key === 'ArrowLeft' && !S.noButtons) { e.preventDefault(); step(TOUR.i - 1); }
  else if (e.key !== 'Tab') e.preventDefault();
}
const onConv = () => check();
// starts a lesson: id from LESSONS, mode 'quick' | 'detail'; from = step index (resume after a reload), saved = the lesson's saved state
export async function startLesson(id, mode = 'detail', from = 0, saved = null) {
  if (TOUR.on || STANDALONE || !city) return;
  const def = id === 'chooser' ? CHOOSER : LESSONS.find((x) => x.id === id); if (!def) return;
  $('nsWindow')?.classList.remove('on');
  TOUR.lesson = id === 'chooser' ? null : id; TOUR.mode = mode; TOUR.persist = !!def.persist;
  TOUR.L = lessonContext(def, saved);
  TOUR.steps = def.steps.filter((S) => (mode === 'quick' ? S.quick !== false : S.detail !== false));
  TOUR.on = true; TOUR.busy = false;
  TOUR.el = TOUR.el || build(); TOUR.el.classList.add('on');
  document.body.classList.add('tourOn');
  addEventListener('keydown', onKey, true); addEventListener('resize', place); CONV_STORE.listen.add(onConv);
  step(Math.min(from, TOUR.steps.length - 1));
}
export const startTour = (mode = 'detail') => startLesson('basics', mode); // the Basics lesson (former six-step tour)
export function end(finished = false) {
  if (!TOUR.on) return;
  const id = TOUR.lesson, mode = TOUR.mode;
  TOUR.on = false; TOUR.busy = false; clearInterval(TOUR.timer); clearInterval(TOUR.waitT);
  TOUR.el.classList.remove('on', 'moving', 'open'); document.body.classList.remove('tourOn');
  removeEventListener('keydown', onKey, true); removeEventListener('resize', place); CONV_STORE.listen.delete(onConv);
  ss.set(RESUME_KEY, null);
  saveLS(TOUR_KEY, '1');
  if (finished && id) markDone(id, mode);
  try { TOUR.L?.finish?.(finished); } catch {}
}
export const lessonRunning = () => TOUR.on;
// at app start (main.js, after the city and the address are ready): a lesson interrupted by a reload continues; otherwise the first time only
// (real mode, city overview, unlocked) the small choice card instead of a tour right away
export function initTour() {
  $('tourBtn')?.addEventListener('click', () => { document.body.classList.remove('hintOn'); import('./settings.js').then((m) => m.openSettings('learn')); });
  if (!isReal() || STANDALONE) return;
  const resume = ss.get(RESUME_KEY);
  if (!resume && readLS(TOUR_KEY)) return;
  if (!resume && CONV_STORE.conv.size) return saveLS(TOUR_KEY, '1'); // an existing user: conversations in the app already, nothing by itself
  let tries = 0;
  const go = () => {
    if (TOUR.on || (!resume && readLS(TOUR_KEY))) return;
    const locked = visible($('lock'));
    if (locked || (!resume && (active !== city || workroom))) { if (++tries < 120) setTimeout(go, 1000); return; } // waits up to 2 min for unlocking or the return to the city
    if (resume) startLesson(resume.id, resume.mode, resume.i, resume.L); else startLesson('chooser');
  };
  setTimeout(go, 1200);
}
