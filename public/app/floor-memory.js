// floor-memory.js – section "Instructions & memory" in the floor's Team panel (2026-12-03), like Environment in the Claude app.
// Instructions = the CLAUDE.md chain an agent on the floor really loads, memory = Claude Code's auto memory of the floor folder
// (server/memory.js). Loaded once when the floor is opened (GET /api/memory), never in a loop. A click opens the file in the preview
// beside the chat (file-view.js). Delete with an inline confirmation, Promote = a "rule" card in the lead's chat (after Add the memory is deleted).
// A dot by the count when a memory appeared since the last visit of the floor (last seen in localStorage).
import { esc, ago } from './utils.js';
import { ico } from './icons.js';
import { t } from './i18n.js';
import { openPreview } from './file-view.js';
import { loadConv } from './api.js';
import { openConv } from './conversations.js';

const SEEN_KEY = 'agentic-memory-seen';
// one state per place (slot 'panel' = Team panel on the floor, 'workroom' = right column of the Workroom), so the two never reload each other
const SLOTS = {};
const slot = (k) => (SLOTS[k] ||= { pid: null, data: null, loading: false, error: '', confirm: null, busy: null, redraw: null, visit: null });
const FRESH = new Map(); // pid → Set of memory files new since the last visit (shared by both places)
let listening = false;
const readSeen = () => { try { return JSON.parse(localStorage.getItem(SEEN_KEY) || '{}'); } catch { return {}; } };
const saveSeen = (pid, v) => { try { const m = readSeen(); m[pid] = v; localStorage.setItem(SEEN_KEY, JSON.stringify(m)); } catch {} };

// a different floor or a new visit = a new load, otherwise the cached data
function ensure(S, pid, redraw, visit) {
  S.redraw = redraw;
  if (!listening) { listening = true; window.addEventListener('agentic-memory-changed', () => { for (const x of Object.values(SLOTS)) if (x.pid) load(x, x.pid); }); } // a decided "rule" card from a memory (conversations.js)
  if (S.pid === pid && S.visit === visit) return;
  S.pid = pid; S.visit = visit; S.data = null; S.error = ''; S.confirm = null; S.busy = null;
  load(S, pid, true);
}
async function load(S, pid, visit = false) {
  S.loading = true;
  try {
    const r = await fetch(`/api/memory?floor=${encodeURIComponent(pid)}`, { cache: 'no-store' });
    const d = await r.json().catch(() => ({}));
    if (S.pid !== pid) return;
    if (!r.ok || d.error) throw new Error(d.error || r.status);
    S.data = d; S.error = '';
    if (visit && d.available) { // new since the last visit: compared with the stored newest time, then the newest is stored
      const items = d.memory?.items || [], seen = readSeen()[pid], newest = Math.max(0, ...items.map((x) => x.changed || 0));
      const fresh = new Set(seen == null ? [] : items.filter((x) => x.changed > seen).map((x) => x.file));
      if (fresh.size || !FRESH.has(pid)) FRESH.set(pid, fresh);
      if (newest && newest !== seen) saveSeen(pid, newest);
    }
    const f = FRESH.get(pid), files = new Set((d.memory?.items || []).map((x) => x.file)); if (f) for (const x of f) if (!files.has(x)) f.delete(x);
  } catch (e) { if (S.pid === pid) S.error = e.message; }
  finally { if (S.pid === pid) { S.loading = false; S.redraw?.(); } }
}

const KIND = { user: 'app.memory.kindUser', project: 'app.memory.kindProject', local: 'app.memory.kindLocal', rules: 'app.memory.kindRules', import: 'app.memory.kindImport' };
const TYPE = { user: 'app.memory.typeUser', feedback: 'app.memory.typeFeedback', project: 'app.memory.typeProject', reference: 'app.memory.typeReference' };
const kb = (n) => (n >= 1024 ? (n / 1024).toFixed(1).replace(/\.0$/, '') + ' kB' : n + ' B');
const fname = (p) => String(p).split('/').pop();
const dirShort = (p) => { const d = String(p).split('/').slice(0, -1); return d.length > 2 ? '…/' + d.slice(-2).join('/') : d.join('/') || '/'; };

// HTML of the section; place = 'panel' | 'workroom', head(k, title, n) = the place's collapsible heading, packed = collapsed state
// visit = a value that changes with every new visit (panel.js passes `active`, the Workroom the floor id): a new visit = a new load
export function memoryHtml(place, pid, visit, head, packed, redraw) {
  const S = slot(place); ensure(S, pid, redraw, visit);
  const d = S.data, fresh = FRESH.get(pid) || new Set();
  if (d && !d.available) return ''; // virtual floor without a real folder
  if (!d && S.error && place === 'workroom') return ''; // e.g. a Home conversation: the floor is not known to /api/memory, the Workroom shows nothing
  const items = d?.memory?.items || [], ins = d?.instructions || [];
  const dot = fresh.size ? `<span class="point fresh" title="${esc(t('app.memory.freshTitle', { n: fresh.size }))}"></span>` : '';
  let h = `<div class="teamLast teamMemory">${head('memory', t('app.memory.title'), d ? `${items.length}${dot}` : '')}`;
  if (packed) return h + '</div>';
  if (!d) return h + `<div class="memNote">${esc(S.error ? t('app.memory.error', { error: S.error }) : t('app.memory.loading'))}</div></div>`;
  h += `<div class="memSub mono">${t('app.memory.instructions')}<span>${ins.length}</span></div>`;
  h += ins.length ? ins.map((x) => `<button type="button" class="memRow" data-mem-open="${esc(x.path)}" title="${esc(x.show + (x.via ? ' ← ' + x.via : ''))}" style="padding-left:${8 + Math.min(x.depth, 3) * 14}px">
      <span class="memIco">${ico('document')}</span><span class="memT">${esc(fname(x.show))}</span><span class="memU">${esc(t(KIND[x.kind] || KIND.project))} · ${esc(dirShort(x.show))} · ${kb(x.size)}</span></button>`).join('')
    : `<div class="memNote">${t('app.memory.noInstructions')}</div>`;
  h += `<div class="memSub mono">${t('app.memory.memory')}<span>${items.length}${dot}</span></div>`;
  if (!items.length) return h + `<div class="memNote">${t('app.memory.noMemory')}</div></div>`;
  h += items.map((x) => {
    if (S.confirm === x.file) return `<div class="memConfirm"><div>${esc(t('app.memory.confirmDelete', { name: x.name }))}</div>
      <div class="btns"><button class="btn ok" data-mem-del="${esc(x.file)}" ${S.busy ? 'disabled' : ''}>${t('app.memory.delete')}</button><button class="btn no" data-mem-cancel="1">${t('app.memory.cancel')}</button></div></div>`;
    return `<div class="memRow mem" data-mem-open="${esc(x.path)}" title="${esc(x.description || x.name)}" role="button" tabindex="0">
      <span class="memIco">${ico('brain')}</span><span class="memT">${esc(x.description || x.name)}${fresh.has(x.file) ? '<span class="point fresh"></span>' : ''}</span>
      <span class="memU">${x.type ? esc(t(TYPE[x.type])) + ' · ' : ''}${ago(x.changed)}${x.inIndex ? '' : ' · ' + esc(t('app.memory.notInIndex'))}</span>
      <span class="memAct"><button type="button" class="memBtn" data-mem-promote="${esc(x.file)}" title="${esc(t('app.memory.promote'))}" aria-label="${esc(t('app.memory.promote'))}" ${S.busy ? 'disabled' : ''}>${ico('up')}</button><button type="button" class="memBtn" data-mem-ask="${esc(x.file)}" title="${esc(t('app.memory.delete'))}" aria-label="${esc(t('app.memory.delete'))}">${ico('trash')}</button></span></div>`;
  }).join('');
  return h + '</div>';
}

// handlers after the panel was drawn; base = floor folder for the preview, toast = panel toast
export function attachMemory(root, { place, pid, base, redraw, toast }) {
  const S = slot(place);
  root.querySelectorAll('[data-mem-open]').forEach((el) => {
    const open = (e) => { if (e.target.closest('.memBtn')) return; openPreview(el.dataset.memOpen, base); };
    el.onclick = open; el.onkeydown = (e) => { if (e.key === 'Enter') open(e); };
  });
  root.querySelectorAll('[data-mem-ask]').forEach((b) => (b.onclick = (e) => { e.stopPropagation(); S.confirm = b.dataset.memAsk; redraw(); }));
  root.querySelectorAll('[data-mem-cancel]').forEach((b) => (b.onclick = () => { S.confirm = null; redraw(); }));
  root.querySelectorAll('[data-mem-del]').forEach((b) => (b.onclick = () => act(S, 'delete', b.dataset.memDel, { pid, redraw, toast })));
  root.querySelectorAll('[data-mem-promote]').forEach((b) => (b.onclick = (e) => { e.stopPropagation(); act(S, 'promote', b.dataset.memPromote, { pid, redraw, toast }); }));
}

async function act(S, kind, file, { pid, redraw, toast }) {
  if (S.busy) return;
  S.busy = file; redraw();
  try {
    const r = await fetch(`/api/memory/${kind}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ floor: pid, file }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d.error) throw new Error(d.error || r.status);
    if (kind === 'delete') { S.confirm = null; FRESH.get(pid)?.delete(file); toast(t('app.memory.deleted')); }
    else { toast(t('app.memory.promoted')); await loadConv(d.conv); openConv(d.conv); }
  } catch (e) { toast(t('app.memory.failed', { error: e.message })); }
  finally { S.busy = null; redraw(); for (const x of Object.values(SLOTS)) if (x.pid === pid) load(x, pid); }
}
