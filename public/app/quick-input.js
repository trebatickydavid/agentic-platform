// quick-input.js – Quick input (2026-12-04): a small window to write a task to a floor lead from anywhere on macOS.
// Opens on the address /?quick (a global shortcut in Shortcuts / Raycast opens that address, bin/quick-input.sh), or on the launchQueue of an installed
// app (main.js). Sending reuses api.js send() (the same request as the chat: a new conversation with the lead of the chosen floor).
// The City lock applies: the app builds (and this window opens) only after unlock, a later lock covers the window (z-index below #lock).
// Cost in performance: zero for 3D and for the render loop; the module is loaded by dynamic import on the first opening, the DOM is created once.
import { active } from './state.js';
import { esc } from './utils.js';
import { BUILDINGS } from './demo-data.js';
import { send, isReal } from './api.js';
import { floorLabel, CONTROL_CENTER } from './control-center.js';
import { openConvWhere } from './command-palette.js';
import { toastOpen, toast } from './panel.js';
import { t as tr } from './i18n.js';

const FLOOR_KEY = 'city-quick-floor'; // the floor the last quick message went to
const P = { on: false, el: null, n: '', menu: false, busy: false, ago: null };
const readLS = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const CHEVRON = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6.5l4 4 4-4"/></svg>';

const floors = () => BUILDINGS.flatMap((b) => b.floors.map((p) => ({ ...p, b })));
function defaultFloor() {
  const all = floors(), has = (n) => n && all.some((p) => p.n === n);
  const last = readLS(FLOOR_KEY);
  return has(last) ? last : has(active?.n) ? active.n : has(CONTROL_CENTER.n) ? CONTROL_CENTER.n : all[0]?.n || '';
}
function drawFloor() {
  const p = floors().find((x) => x.n === P.n), btn = P.el.querySelector('.quickFloor');
  btn.innerHTML = `${p ? `<span class="point" style="background:${p.b.color}"></span>` : ''}<span class="t">${esc(floorLabel(P.n) || tr('app.quick.noFloor'))}</span>${CHEVRON}`;
  btn.setAttribute('aria-expanded', String(P.menu));
  const m = P.el.querySelector('.quickMenu'); m.hidden = !P.menu;
  if (P.menu) m.innerHTML = BUILDINGS.map((b) => `<div class="sk"><span class="point" style="background:${b.color}"></span>${esc(b.title)}</div>${b.floors.map((p) => `<button type="button" class="po ${p.n === P.n ? 'on' : ''}" data-n="${esc(p.n)}"><b>${esc(floorLabel(p.n))}</b></button>`).join('')}`).join('');
}
function setError(t) { const e = P.el.querySelector('.quickError'); e.textContent = t || ''; }

async function submit() {
  const ta = P.el.querySelector('textarea'), text = ta.value.trim();
  if (!text || P.busy) return;
  const p = floors().find((x) => x.n === P.n);
  if (!p || !isReal()) return setError(tr('app.quick.noFloor'));
  P.busy = true; setError(''); P.el.classList.add('busy');
  try {
    const k = await send({ floor: p.id, agent: 'lead', text });
    try { localStorage.setItem(FLOOR_KEY, P.n); } catch {}
    ta.value = ''; close();
    toastOpen(tr('app.quick.sent', { floor: floorLabel(P.n) }), () => openConvWhere(k)); // the thread opens only on request, the window stays where it was
  } catch (e) { setError(tr('app.quick.failed', { error: e.message })); }
  finally { P.busy = false; P.el.classList.remove('busy'); }
}

function build() {
  const el = document.createElement('div'); el.id = 'quickInput';
  el.innerHTML = `<div class="quickCard box" role="dialog" aria-label="${esc(tr('app.quick.title'))}">
    <div class="quickHead"><b>${esc(tr('app.quick.title'))}</b><div class="quickWhere"><button type="button" class="quickFloor" aria-haspopup="listbox" aria-expanded="false"></button><div class="quickMenu" hidden></div></div></div>
    <textarea rows="4" spellcheck="false" placeholder="${esc(tr('app.quick.placeholder'))}"></textarea>
    <div class="quickError mono" role="alert"></div>
    <div class="quickFoot"><span class="mono">${esc(tr('app.quick.keys'))}</span><div class="btns"><button type="button" class="btn no" data-q="close">${esc(tr('app.quick.cancel'))}</button><button type="button" class="btn ok" data-q="send">${esc(tr('app.quick.send'))}</button></div></div></div>`;
  document.body.appendChild(el); P.el = el;
  el.addEventListener('mousedown', (e) => { if (e.target === el) close(); });
  el.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) { if (P.menu) { P.menu = false; drawFloor(); } return; }
    if (b.classList.contains('quickFloor')) { P.menu = !P.menu; drawFloor(); }
    else if (b.dataset.n != null) { P.n = b.dataset.n; P.menu = false; drawFloor(); el.querySelector('textarea').focus(); }
    else if (b.dataset.q === 'send') submit();
    else if (b.dataset.q === 'close') close();
  });
  addEventListener('keydown', (e) => {
    if (!P.on) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (P.menu) { P.menu = false; drawFloor(); } else close(); return; }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.target === el.querySelector('textarea')) { e.preventDefault(); submit(); }
  }, true);
}

export function openQuick() {
  if (!P.el) build();
  if (P.on) { P.el.querySelector('textarea').focus(); return; }
  if (!isReal()) return toast(tr('app.quick.needsServer'));
  P.on = true; P.menu = false; P.n = defaultFloor(); P.ago = document.activeElement; setError('');
  P.el.classList.add('on'); drawFloor(); P.el.querySelector('textarea').focus();
}
export function close() {
  if (!P.on) return;
  P.on = false; P.menu = false; P.el.classList.remove('on');
  if (P.ago?.isConnected && P.ago.focus) P.ago.focus();
}
