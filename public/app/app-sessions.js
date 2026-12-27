// app-sessions.js – Claude app sessions in the City dispatch (2026-12-08, server app-bridge.js).
// The Claude app is the desk for focused work, the City is dispatch: Claude Code hooks report what a session in the app waits for,
// the server keeps the list (CONV_STORE.apps from /api/state and the SSE event appSessions) and this module only shows it:
// rows "Waiting for you (Claude app)" in the Workroom, the count in the top bar, a read-only preview of the session's progress,
// Open in app (deep link on the Mac), Resolved and the context guard with the same thresholds and texts as City conversations.
// Buttons carry data-ab (own prefix, never data-v / data-pa). UI state of the preview only via setState({ appPreview }).
// Cost: zero for 3D; the preview fetches the transcript only while open and at most once per 2 s after a change of that session.
import { $, esc, idleText } from './utils.js';
import { CONV_STORE, isReal, appSessionView, appSessionAction } from './api.js';
import { appPreview, setState } from './state.js';
import { md } from './conversations.js';
import { ico } from './icons.js';
import { t as T, locale } from './i18n.js';
import { toast } from './panel.js';

const V = { sid: null, data: null, error: '', loading: false, at: 0, timer: 0, busy: '', handoff: null }; // data of the open preview (not UI state); handoff = { sid, text, loading, model, error } of point 3
export const appItems = () => (isReal() ? CONV_STORE.apps || [] : []);
export const appWaiting = () => appItems().filter((x) => x.waiting);
const find = (sid) => appItems().find((x) => x.sid === sid);
const fmtP = (p) => (p < 0.1 ? '<' + (0.1).toLocaleString(locale()) : p < 10 ? p.toLocaleString(locale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : String(Math.round(p)));
const title = (x) => x.title || T('app.apps.untitled');

// what the session waits for, in the words of City conversations
export function reasonText(x) {
  if (x.status === 'pending') return T(x.reason === 'question' ? 'app.apps.reason.question' : x.reason === 'plan' ? 'app.apps.reason.plan' : 'app.apps.reason.permission');
  if (x.status === 'reply') return T(x.reason === 'idle' ? 'app.apps.reason.idle' : 'app.apps.reason.turn');
  return T(x.status === 'running' ? 'app.apps.status.running' : 'app.apps.status.done');
}

// context guard (server guardOf, thresholds of agents.js expensiveContinuation): two lines like the bar above the City input field;
// compact = one line in a narrow Workroom row (the Hand off button is then in the row's actions)
export function guardHtml(x, withButton = true, compact = false) {
  const g = x.guard; if (!g) return '';
  const minutes = Math.max(g.minutes || 0, Math.round((Date.now() - (x.at || Date.now())) / 60000));
  const head = g.kind === 'cache' ? T('app.conv.alertCache', { min: idleText(minutes) }) : T('app.conv.alertContext', { n: Math.round(g.context / 1000) });
  const sub = g.kind === 'cache' ? T('app.conv.alertCache2', { n: Math.round(g.context / 1000), p: fmtP(g.p) }) : T('app.conv.alertContext2', { p: fmtP(g.p), s: fmtP(g.pMessage) });
  if (compact) return `<div class="abGuard abCompact" title="${esc(sub)}"><span class="abDot"></span><span class="tx">${esc(head)}</span></div>`;
  return `<div class="abGuard"><span class="abDot"></span><span class="tx"><b>${esc(head)}</b><span>${esc(sub)}</span></span>${withButton ? `<button class="pr-b small" data-ab="handoff" data-sid="${esc(x.sid)}" title="${esc(T('app.apps.handoffT'))}">${esc(T('app.apps.handoff'))}</button>` : ''}</div>`;
}

// one row in the Workroom (2026-12-13: the context guard and Hand off are only in the preview, the row stays short); I = floor info from workroom.js ({ n, color }) or null (a folder outside the city)
export function appRowHtml(x, I, when = '') {
  const point = x.waiting ? 'pending' : x.status === 'running' ? 'work' : '';
  const where = `${I ? esc(I.n) : x.scratch ? esc(T('app.apps.scratch')) : esc(x.where || '')} · ${esc(T('app.apps.label'))}`;
  let h = `<div class="pr-r abRow ${point ? 'sb' : ''} ${x.waiting ? 'pending' : ''}" tabindex="0" role="button" data-ab="view" data-sid="${esc(x.sid)}" title="${esc(`${title(x)}\n${x.where || ''}`)}">${point ? `<span class="point ${point}"></span>` : ''}<div style="min-width:0">`
    + `<div class="t">${esc(title(x))}</div><div class="m"><span class="fd" style="--fb:${I?.color || 'var(--muted)'}"></span>${where}</div>`
    + `<div class="plan">${ico(x.status === 'pending' ? 'pending' : x.waiting ? 'chat' : 'monitor')} ${esc(reasonText(x))}</div>`
    + (x.text ? `<div class="abText">${esc(x.text)}</div>` : '')
    + `<div class="actions"><button class="pr-b ok small" data-ab="open" data-sid="${esc(x.sid)}" title="${esc(T('app.apps.openT'))}">${esc(T('app.apps.open'))}</button>`
    + (x.status !== 'done' && x.status !== 'running' ? `<button class="pr-b no small" data-ab="resolve" data-sid="${esc(x.sid)}" title="${esc(T('app.apps.resolvedT'))}">${esc(T('app.apps.resolved'))}</button>` : '')
    + `</div></div><div class="pr-rc">${when ? `<div class="tm">${esc(when)}</div>` : ''}</div></div>`;
  return h;
}

// ---------- read-only preview ----------
export function openAppPreview(sid) {
  if (!find(sid)) return;
  let el = $('abPan');
  if (!el) {
    el = document.createElement('div'); el.id = 'abPan';
    el.addEventListener('click', (e) => { if (e.target.id === 'abPan') closeAppPreview(); });
    document.body.appendChild(el);
    addEventListener('keydown', (e) => { if (e.key === 'Escape' && appPreview) { e.stopPropagation(); closeAppPreview(); } }, true);
  }
  setState({ appPreview: { sid } });
  if (V.sid !== sid) Object.assign(V, { sid, data: null, error: '', at: 0 });
  el.classList.add('on'); draw(); load();
}
export function closeAppPreview() { setState({ appPreview: null }); clearTimeout(V.timer); $('abPan')?.classList.remove('on'); }

async function load() {
  const sid = V.sid; if (!sid || V.loading) return;
  V.loading = true; V.at = find(sid)?.at || 0;
  try { const d = await appSessionView(sid); if (V.sid === sid) { V.data = d; V.error = ''; } }
  catch (e) { if (V.sid === sid) V.error = e.message; }
  V.loading = false; draw(true);
}
// a hook event of the open session → reload (at most once per 2 s)
function onChange() {
  if (!appPreview) return;
  const x = find(appPreview.sid);
  if (!x) { draw(); return; }
  if (x.at !== V.at && !V.timer) V.timer = setTimeout(() => { V.timer = 0; load(); }, 2000);
  else draw();
}

function stepsHtml(s) {
  const rows = (s.steps || []).slice(-8).map((k) => `<li class="${k.error ? 'err' : ''}"><b>${esc(k.n)}</b> ${esc(String(k.d || '').slice(0, 140))}</li>`).join('');
  const more = (s.steps || []).length > 8 ? `<li class="more">${esc(T('app.apps.moreSteps', { n: s.steps.length - 8 }))}</li>` : '';
  return `<ul class="abSteps">${more}${rows}</ul>`;
}
function messageHtml(s) {
  switch (s.type) {
    case 'user': return `<div class="msg user abMsg u">${md(s.text || '', true)}${s.images?.length ? `<div class="note">${esc(T('app.apps.images', { n: s.images.length }))}</div>` : ''}</div>`;
    case 'assistant': return `<div class="msg abMsg a">${md(s.text || '')}</div>`;
    case 'steps': return stepsHtml(s);
    case 'todo': return `<ul class="abTodo">${(s.items || []).map((u) => `<li class="${esc(u.status || '')}">${esc(u.text || u.content || '')}</li>`).join('')}</ul>`;
    case 'delegate': return `<div class="abNote">${ico('people')} ${esc(s.who || '')} · ${esc(s.title || '')}</div>`;
    case 'fromApp': return `<div class="msg abMsg a"><div class="note">${esc(s.from || T('app.apps.label'))}</div>${md(s.text || '')}</div>`;
    case 'info': return `<div class="abNote">${esc(s.text || '')}</div>`;
    default: return '';
  }
}
function draw(scrollDown = false) {
  const el = $('abPan'); if (!el || !appPreview) return;
  const x = find(appPreview.sid) || V.data?.item; if (!x) return closeAppPreview();
  const msgs = V.data?.messages || [], ho = V.handoff?.sid === x.sid ? V.handoff : null;
  if (ho) return drawHandoff(el, x, ho);
  const body = V.error ? `<div class="abNote err">${ico('warning')} ${esc(V.error)}</div>`
    : !V.data ? `<div class="abNote">${esc(T('app.apps.loading'))}</div>`
    : msgs.length ? msgs.map(messageHtml).join('') : `<div class="abNote">${esc(T('app.apps.empty'))}</div>`;
  const h = `<div class="spWindow abWindow" role="dialog" aria-label="${esc(title(x))}"><div class="spHl"><span class="point ${x.waiting ? 'pending' : x.status === 'running' ? 'work' : ''}"></span><span class="abHead"><b>${esc(title(x))}</b><span>${esc(x.floorName || x.where || '')} · ${esc(T('app.apps.label'))} · ${esc(reasonText(x))}</span></span>`
    + `<button class="btn" data-ab="refresh" title="${esc(T('app.apps.refresh'))}">${ico('refresh')}</button><button class="btn" data-ab="close" aria-label="${esc(T('app.apps.close'))}">${ico('x')}</button></div>`
    + `<div class="abBody">${body}</div>`
    + `<div class="abFoot">${guardHtml(x)}<div class="abBtns"><span class="note">${esc(T('app.apps.readOnly'))}</span>`
    + (x.waiting ? `<button class="pr-b no" data-ab="resolve" data-sid="${esc(x.sid)}">${esc(T('app.apps.resolved'))}</button>` : '')
    + `<button class="pr-b ok" data-ab="open" data-sid="${esc(x.sid)}">${ico('out')} ${esc(T('app.apps.open'))}</button></div></div></div>`;
  if (el._h !== h) {
    const b = el.querySelector('.abBody'), atEnd = !b || b.scrollHeight - b.scrollTop - b.clientHeight < 40, top = b?.scrollTop || 0;
    el._h = h; el.innerHTML = h;
    const nb = el.querySelector('.abBody'); if (nb) nb.scrollTop = scrollDown && atEnd ? nb.scrollHeight : top;
  }
}

// ---------- actions (one handler for the Workroom rows, the top bar and the preview) ----------
async function act(a, sid, btn) {
  if (a === 'close') return closeAppPreview();
  if (a === 'refresh') return load();
  if (a === 'view') return openAppPreview(sid);
  if (V.busy) return;
  V.busy = a; if (btn) btn.disabled = true;
  try {
    if (a === 'open') await appSessionAction('open', { sid });
    else if (a === 'resolve') { await appSessionAction('resolve', { sid }); if (appPreview?.sid === sid) closeAppPreview(); }
    else if (a === 'handoff') await handoff(sid);
    else if (a === 'handoffStart') await handoffStart(sid);
    else if (a === 'handoffBack') { V.handoff = null; draw(); }
  } catch (e) { toast(e.message); } finally { V.busy = ''; if (btn) btn.disabled = false; }
}

// ---------- handoff to a new session (point 3) ----------
// The server reads the transcript and a model writes a standalone task (server app-bridge.js prepareHandoff). The window shows it
// in a field to edit; Open sends it via claude://code/new into a new session in the same folder (filled in, the user presses Enter in the app).
// The field is written only when the window is drawn anew (the text lives in V.handoff), so typing is never interrupted by SSE.
async function handoff(sid) {
  if (appPreview?.sid !== sid) openAppPreview(sid);
  if (V.handoff?.sid === sid && (V.handoff.loading || V.handoff.text)) return draw();
  V.handoff = { sid, loading: true, text: '' }; draw();
  try { const d = await appSessionAction('handoff-prepare', { sid }); if (V.handoff?.sid === sid) Object.assign(V.handoff, { loading: false, text: d.prompt || '', model: d.model, error: d.error || '', folder: d.folder }); }
  catch (e) { if (V.handoff?.sid === sid) Object.assign(V.handoff, { loading: false, error: e.message, failed: true }); }
  draw();
}
function drawHandoff(el, x, ho) {
  const note = ho.loading ? T('app.apps.handoffLoading') : ho.failed ? ho.error : ho.model === false ? T('app.apps.handoffFallback', { error: ho.error || '?' }) : T('app.apps.handoffIntro');
  const h = `<div class="spWindow abWindow" role="dialog" aria-label="${esc(T('app.apps.handoffTitle'))}"><div class="spHl"><span class="abHead"><b>${esc(T('app.apps.handoffTitle'))}</b><span>${esc(title(x))} · ${esc(ho.folder || x.where || '')}</span></span><button class="btn" data-ab="close" aria-label="${esc(T('app.apps.close'))}">${ico('x')}</button></div>`
    + `<div class="abBody abHandoff"><div class="abNote${ho.failed ? ' err' : ''}">${ho.loading ? '<span class="point work"></span> ' : ''}${esc(note)}</div>${ho.loading || ho.failed ? '' : `<textarea id="abHandoff" spellcheck="false"></textarea><div class="abNote abCount"></div>`}</div>`
    + `<div class="abFoot"><div class="abBtns"><span class="note">${esc(T('app.apps.handoffHint'))}</span><button class="pr-b no" data-ab="handoffBack" data-sid="${esc(x.sid)}">${esc(T('app.apps.handoffBack'))}</button>`
    + `<button class="pr-b ok" data-ab="handoffStart" data-sid="${esc(x.sid)}" ${ho.loading || ho.failed ? 'disabled' : ''}>${ico('out')} ${esc(T('app.apps.handoffStart'))}</button></div></div></div>`;
  if (el._h === h) return; // the text and its count are not part of the HTML, so typing never redraws the window
  el._h = h; el.innerHTML = h;
  const ta = el.querySelector('#abHandoff'), count = () => { const c = el.querySelector('.abCount'); if (c) c.textContent = T('app.apps.handoffCount', { n: ta.value.length }); };
  if (ta) { ta.value = ho.text || ''; count(); ta.addEventListener('input', () => { ho.text = ta.value; count(); }); }
}
async function handoffStart(sid) {
  const ho = V.handoff; if (!ho || ho.sid !== sid || !ho.text.trim()) return;
  const r = await appSessionAction('handoff', { sid, prompt: ho.text });
  V.handoff = null; closeAppPreview();
  toast(T(r.trimmed ? 'app.apps.handoffTrimmed' : 'app.apps.handoffDone'));
}

export function initAppSessions() {
  document.addEventListener('click', (e) => {
    const t = e.target.closest?.('[data-ab]'); if (!t) return;
    e.preventDefault(); e.stopPropagation();
    act(t.dataset.ab, t.dataset.sid || appPreview?.sid, t.tagName === 'BUTTON' ? t : null);
  });
  document.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('[role="button"][data-ab]')) { e.preventDefault(); e.target.click(); } });
  CONV_STORE.listen.add((type) => { if (type === 'change') onChange(); });
}
