// changes.js – Changes in the chat (2026-12-03), like the diff review in the Claude app: the "Changes" button in the conversation header
// opens a panel next to the chat (the same place as the file preview) with the changed files of the conversation folder and their diff.
// A click on a diff line adds a comment field; "Send comments to the agent" sends all comments as one ordinary message
// (file:line, the quoted line, the comment), so while a turn runs it waits in the queue like any other message.
// Server: GET /api/conv/changes and /api/conv/changes-diff (server/diff-review.js, read-only git, secret paths hidden).
// Scope: 'all' = everything uncommitted, 'conv' = since the conversation started (HEAD remembered at its first turn).
// Open state in state.js (changesView); diffs, open files and comments are local to this module and belong to one conversation.
import { changesView, filePreview, setState } from './state.js';
import { esc } from './utils.js';
import { t as T, tn as TN } from './i18n.js';
import { CONV_STORE, convChanges, convDiff, send as apiSend, isReal } from './api.js';
import { convState } from './conversations.js';
import { closePreview } from './file-view.js';
import { ico } from './icons.js';

const LIMIT = 400; // diff lines shown per file before "show more"
const ICO_CHANGES = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 2.5v6"/><path d="M1.5 5.5h6"/><path d="M8.5 12.5h6"/><path d="M10.5 2.5l-5 11" opacity=".55"/></svg>';
const ICO_CHEVRON = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6 4l4 4-4 4"/></svg>';

let el = null, toastC = () => {};
let S = fresh(null);
function fresh(id) { return { id, scope: 'all', data: null, error: '', loading: false, flow: 0, open: new Set(), diffs: new Map(), limit: new Map(), comments: new Map(), focus: null, sending: false }; }
const BTN = new Map(); // conversation id → { repo, n, when, loading } for the header button
const usable = (id) => id != null && !String(id).startsWith('s:') && isReal();

// ---------- header button ----------
export function changesButton(v) {
  if (!v || v.parent || !usable(v.id)) return '';
  const b = BTN.get(v.id);
  if (!b || (!b.loading && Date.now() - b.when > 20000)) checkButton(v.id);
  const on = changesView?.id === v.id;
  if (b && b.repo === false) return `<button class="convIco chBtn" disabled title="${esc(T('app.changes.noRepo'))}">${ICO_CHANGES}</button>`;
  const n = b?.n || 0;
  return `<button class="convIco chBtn ${on ? 'on' : ''}" data-changes="${esc(v.id)}" title="${esc(T('app.changes.title'))}${n ? ' · ' + esc(TN('app.changes.files', n)) : ''}">${ICO_CHANGES}${n ? `<span class="chN">${n}</span>` : ''}</button>`;
}
async function checkButton(id) {
  const old = BTN.get(id); BTN.set(id, { ...old, loading: true, when: Date.now() });
  try { const d = await convChanges(id, 'all'); BTN.set(id, { repo: d.repo, n: d.files?.length || 0, when: Date.now() }); }
  catch { BTN.set(id, { ...old, loading: false, when: Date.now() }); return; }
  const b = BTN.get(id);
  if (old?.repo !== b.repo || old?.n !== b.n) window.dispatchEvent(new Event('city:changes'));
}

// ---------- open / close ----------
export function openChanges(id) {
  if (!el || !usable(id)) return;
  if (filePreview) closePreview();
  if (S.id !== id) S = fresh(id);
  setState({ changesView: { id } });
  document.body.classList.add('chOpen', 'nsOpen');
  draw(); load();
}
export function closeChanges() {
  if (!changesView) return;
  setState({ changesView: null });
  document.body.classList.remove('chOpen'); if (!filePreview) document.body.classList.remove('nsOpen');
  window.dispatchEvent(new Event('city:changes'));
}
// the open conversation changed (conversations.js renderConv): the panel belongs to one conversation
export function changesFollow(openId) { if (changesView && String(changesView.id) !== String(openId)) closeChanges(); }

async function load() {
  const id = S.id, flow = ++S.flow; S.loading = true; draw();
  try {
    const d = await convChanges(id, S.scope);
    if (flow !== S.flow || S.id !== id) return;
    S.data = d; S.error = ''; S.loading = false;
    BTN.set(id, { repo: d.repo, n: S.scope === 'all' ? d.files.length : BTN.get(id)?.n || 0, when: Date.now() });
    const names = new Set(d.files.map((f) => f.file));
    for (const f of [...S.open]) if (!names.has(f)) S.open.delete(f);
    S.diffs.clear();
    for (const c of S.comments.values()) if (names.has(c.file)) S.open.add(c.file); // files with comments stay open
    await Promise.all([...S.open].map((f) => loadDiff(f, flow)));
    remap();
  } catch (e) { if (flow !== S.flow) return; S.error = e.message; S.loading = false; }
  if (flow === S.flow) { draw(); window.dispatchEvent(new Event('city:changes')); }
}
async function loadDiff(file, flow = S.flow) {
  try { const d = await convDiff(S.id, file, S.scope); if (flow === S.flow) S.diffs.set(file, { ...d, rows: d.binary ? [] : parse(d.diff) }); }
  catch (e) { if (flow === S.flow) S.diffs.set(file, { error: e.message, rows: [] }); }
}

// after a refresh the rows move: each comment finds its line again by side and text (nearest line number); not found = kept apart
function remap() {
  const out = new Map();
  for (const c of S.comments.values()) {
    const rows = S.diffs.get(c.file)?.rows || [];
    let best = -1, dist = Infinity;
    rows.forEach((r, i) => { if (r.t === 'h' || (r.t === 'd') !== c.old || r.text !== c.quote) return; const l = c.old ? r.o : r.n, dd = Math.abs(l - c.line); if (dd < dist) { dist = dd; best = i; } });
    if (best >= 0) { const r = rows[best]; out.set(key(c.file, best), { ...c, i: best, line: c.old ? r.o : r.n, lost: false }); }
    else out.set(key(c.file, 'x' + c.i + ':' + c.line), { ...c, lost: true });
  }
  S.comments = out;
}
// unified diff → rows with old/new line numbers; 'h' = hunk header
function parse(diff) {
  const out = []; let o = 0, n = 0;
  for (const r of String(diff || '').split('\n')) {
    const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(r);
    if (m) { o = +m[1]; n = +m[2]; out.push({ t: 'h', text: m[3].trim() }); continue; }
    if (r[0] === '+') out.push({ t: 'a', n: n++, text: r.slice(1) });
    else if (r[0] === '-') out.push({ t: 'd', o: o++, text: r.slice(1) });
    else if (r[0] === ' ') out.push({ t: 'c', o: o++, n: n++, text: r.slice(1) });
  }
  return out;
}

// ---------- drawing ----------
const key = (file, i) => file + '\n' + i;
const count = () => [...S.comments.values()].filter((c) => c.text.trim()).length;
const statusText = (s) => ({ 'nový': T('app.changes.stNew'), 'zmazaný': T('app.changes.stDeleted'), 'pridaný': T('app.changes.stAdded'), 'premenovaný': T('app.changes.stRenamed') }[s] || '');
function draw() {
  if (!el || !changesView) return;
  const d = S.data, files = d?.files || [];
  const plus = files.reduce((a, f) => a + (f.plus || 0), 0), minus = files.reduce((a, f) => a + (f.minus || 0), 0);
  el.querySelector('.nsRel').textContent = d?.repo === false ? '' : files.length ? `${TN('app.changes.files', files.length)} · +${plus} −${minus}` : '';
  const seg = el.querySelector('.chScope');
  seg.hidden = !d?.repo;
  seg.querySelectorAll('[data-chscope]').forEach((b) => {
    b.classList.toggle('on', S.scope === b.dataset.chscope);
    if (b.dataset.chscope === 'conv') { b.disabled = !d?.since; b.title = d?.since ? T('app.changes.scopeConvTitle') : T('app.changes.scopeConvNone'); }
  });
  drawBar();
  const body = el.querySelector('.nsBody'), top = body.scrollTop;
  body.innerHTML = bodyHtml();
  body.scrollTop = top;
  if (S.focus) { const ta = body.querySelector(`.chC[data-chk="${CSS.escape(S.focus)}"] textarea`); S.focus = null; if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); } }
}
function drawBar() {
  const n = count(), bar = el.querySelector('.chBar');
  bar.hidden = n === 0;
  bar.querySelector('.chCount').textContent = TN('app.changes.comments', n);
  const b = bar.querySelector('[data-chsend]'); b.disabled = S.sending;
  b.textContent = S.sending ? T('app.changes.sending') : T('app.changes.send');
}
function bodyHtml() {
  if (S.error) return `<div class="nsError">${esc(S.error)}</div>`;
  const d = S.data;
  if (!d) return `<div class="nsNote"><b>${T('app.changes.loading')}</b></div>`;
  if (!d.repo) return `<div class="nsNote">${T('app.changes.noRepo')}</div>`;
  if (!d.files.length) return `<div class="nsNote">${S.scope === 'conv' ? T('app.changes.cleanConv') : T('app.changes.clean')}</div>`;
  return d.files.map(fileHtml).join('');
}
function fileHtml(f) {
  const open = S.open.has(f.file), bin = f.plus == null;
  const slash = f.file.lastIndexOf('/'), name = f.file.slice(slash + 1), dir = slash > 0 ? f.file.slice(0, slash + 1) : '';
  const st = statusText(f.status);
  const nc = [...S.comments.values()].filter((c) => c.file === f.file && c.text.trim()).length;
  const head = `<div class="chFile ${open ? 'open' : ''} ${bin ? 'bin' : ''}" ${bin ? '' : `data-chf="${esc(f.file)}"`} title="${esc(f.file)}">${bin ? '<span class="chChev"></span>' : `<span class="chChev">${ICO_CHEVRON}</span>`}<span class="chName"><b>${esc(name)}</b>${dir ? `<span class="chDir">${esc(dir)}</span>` : ''}</span>${nc ? `<span class="chNc">${TN('app.changes.comments', nc)}</span>` : ''}<span class="chPm">${st ? `<em>${esc(st)}</em> ` : ''}${bin ? `<em>${T('app.changes.binary')}</em>` : `<em class="p">+${f.plus}</em> <em class="m">−${f.minus}</em>`}</span></div>`;
  if (!open || bin) return head;
  const x = S.diffs.get(f.file);
  if (!x) return head + `<div class="chDiff"><div class="nsNote"><b>${T('app.changes.loading')}</b></div></div>`;
  if (x.error) return head + `<div class="chDiff"><div class="nsError">${esc(x.error)}</div></div>`;
  if (x.binary) return head + `<div class="chDiff"><div class="nsNote">${T('app.changes.binary')}</div></div>`;
  const lim = S.limit.get(f.file) || LIMIT, rows = x.rows, shown = rows.slice(0, lim);
  let h = '';
  shown.forEach((r, i) => {
    if (r.t === 'h') { h += `<div class="chL h"><span class="chLn"></span><span class="chLn"></span><span class="chT">${r.text ? esc(r.text) : '⋯'}</span></div>`; return; }
    const c = S.comments.get(key(f.file, i));
    h += `<div class="chL ${r.t}${c ? ' has' : ''}" data-chl="${i}" title="${esc(T('app.changes.lineTitle'))}"><span class="chLn">${r.o ?? ''}</span><span class="chLn">${r.n ?? ''}</span><span class="chT">${r.t === 'a' ? '+' : r.t === 'd' ? '−' : ' '}${esc(r.text)}</span></div>`;
    if (c) h += `<div class="chC" data-chk="${esc(key(f.file, i))}"><textarea rows="2" placeholder="${esc(T('app.changes.placeholder'))}">${esc(c.text)}</textarea><button type="button" class="nsBtn nsIco" data-chdel="1" title="${esc(T('app.changes.remove'))}">${ico('x')}</button></div>`;
  });
  for (const [k, c] of S.comments) if (c.lost && c.file === f.file) h += `<div class="chL lost"><span class="chLn"></span><span class="chLn">${c.line}</span><span class="chT">${esc(T('app.changes.lost'))} ${esc(c.quote)}</span></div><div class="chC" data-chk="${esc(k)}"><textarea rows="2">${esc(c.text)}</textarea><button type="button" class="nsBtn nsIco" data-chdel="1" title="${esc(T('app.changes.remove'))}">${ico('x')}</button></div>`;
  if (rows.length > lim) h += `<button type="button" class="chMore" data-chmore="${esc(f.file)}">${T('app.changes.more', { n: Math.min(LIMIT, rows.length - lim), all: rows.length - lim })}</button>`;
  if (x.cut) h += `<div class="nsNote">${T('app.changes.cut')}</div>`;
  return head + `<div class="chDiff" data-chfile="${esc(f.file)}">${h}</div>`;
}

// ---------- comments ----------
function addComment(file, i) {
  const r = S.diffs.get(file)?.rows?.[i]; if (!r || r.t === 'h') return;
  const k = key(file, i);
  if (!S.comments.has(k)) S.comments.set(k, { file, i, line: r.t === 'd' ? r.o : r.n, old: r.t === 'd', quote: r.text, text: '' });
  S.focus = k; draw();
}
// one message: a short intro, then per comment `file:line`, the quoted line and the comment (in diff order)
export function commentsMessage(list, intro, removedRef) {
  return intro + '\n\n' + list.map((c) => `${c.old ? '`' + c.file + '` ' + removedRef(c) : '`' + c.file + ':' + c.line + '`'}\n> ${c.quote.trim() ? c.quote : ' '}\n${c.text.trim()}`).join('\n\n');
}
async function sendComments() {
  const files = (S.data?.files || []).map((f) => f.file);
  const list = [...S.comments.values()].filter((c) => c.text.trim()).sort((a, b) => files.indexOf(a.file) - files.indexOf(b.file) || a.i - b.i);
  if (!list.length || S.sending) return;
  const text = commentsMessage(list, T('app.changes.intro'), (c) => T('app.changes.removedRef', { n: c.line }));
  S.sending = true; drawBar();
  try {
    await apiSend({ id: S.id, text });
    S.comments.clear(); toastC(TN('app.changes.sent', list.length));
  } catch (e) { toastC(T('app.changes.sendFailed', { error: e.message })); }
  S.sending = false; draw();
}

// ---------- init ----------
export function initChanges(toast) {
  toastC = toast || toastC;
  if (el) return;
  el = document.createElement('aside'); el.id = 'changesPanel'; el.className = 'box';
  el.innerHTML = `<div class="nsH"><div class="nsWhom"><b class="nsName">${esc(T('app.changes.title'))}</b><span class="nsRel mono"></span></div>
    <span class="nsBtns"><span class="chScope" hidden><button type="button" class="nsBtn" data-chscope="all">${esc(T('app.changes.scopeAll'))}</button><button type="button" class="nsBtn" data-chscope="conv">${esc(T('app.changes.scopeConv'))}</button></span><button type="button" class="nsBtn nsIco" data-chx="refresh" title="${esc(T('app.changes.refresh'))}">${ico('refresh')}</button><button type="button" class="nsBtn nsIco" data-chx="close" title="${esc(T('app.changes.close'))}">${ico('x')}</button></span></div>
    <div class="chBar" hidden><span class="chCount"></span><button type="button" class="btn ok" data-chsend="1"></button></div>
    <div class="nsBody"></div>`;
  document.body.appendChild(el);
  el.addEventListener('click', async (e) => {
    const x = e.target.closest('[data-chx],[data-chscope],[data-chf],[data-chl],[data-chmore],[data-chdel],[data-chsend]'); if (!x) return;
    const ds = x.dataset;
    if (ds.chx === 'close') return closeChanges();
    if (ds.chx === 'refresh') return load();
    if (ds.chscope) { if (x.disabled || S.scope === ds.chscope) return; S.scope = ds.chscope; S.open.clear(); S.comments.clear(); S.data = null; return load(); }
    if (ds.chsend) return sendComments();
    if (ds.chmore) { S.limit.set(ds.chmore, (S.limit.get(ds.chmore) || LIMIT) + LIMIT); return draw(); }
    if (ds.chdel) { S.comments.delete(x.closest('.chC').dataset.chk); return draw(); }
    if (ds.chf != null) {
      const f = ds.chf;
      if (S.open.has(f)) { S.open.delete(f); return draw(); }
      S.open.add(f); draw();
      if (!S.diffs.has(f)) { await loadDiff(f); draw(); }
      return;
    }
    if (ds.chl != null) { if (window.getSelection()?.toString()) return; addComment(x.closest('[data-chfile]').dataset.chfile, +ds.chl); }
  });
  el.addEventListener('input', (e) => {
    const ta = e.target.closest('.chC textarea'); if (!ta) return;
    const c = S.comments.get(ta.closest('.chC').dataset.chk); if (c) c.text = ta.value;
    drawBar();
  });
  el.addEventListener('focusout', (e) => { // an empty comment disappears when the field loses focus
    const ta = e.target.closest?.('.chC textarea'); if (!ta) return;
    const k = ta.closest('.chC').dataset.chk;
    setTimeout(() => { if (!S.comments.get(k)?.text.trim() && document.activeElement?.closest?.('.chC')?.dataset.chk !== k) { S.comments.delete(k); draw(); } }, 150);
  });
  el.addEventListener('keydown', (e) => {
    if (e.target.closest?.('.chC textarea') && e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); sendComments(); }
  });
  document.addEventListener('click', (e) => { const b = e.target.closest('[data-changes]'); if (!b) return; const id = b.dataset.changes; if (changesView?.id === id) closeChanges(); else openChanges(id); });
  document.addEventListener('keydown', (e) => { // Esc closes the panel (before focus mode), not while typing a comment with text
    if (e.key !== 'Escape' || !changesView || e.isComposing) return;
    const ta = e.target.closest?.('.chC textarea'); if (ta && ta.value.trim()) return;
    e.preventDefault(); e.stopImmediatePropagation(); closeChanges();
  }, true);
  // the agent wrote a file: the list (and the button count) refresh shortly after
  let sseT = 0;
  CONV_STORE.listen.add((type) => {
    if (type !== 'file') return;
    for (const b of BTN.values()) b.when = 0;
    clearTimeout(sseT); sseT = setTimeout(() => { if (changesView) { if (!S.comments.size) load(); } else if (convState.open != null && BTN.has(convState.open)) checkButton(convState.open); }, 600);
  });
  window.addEventListener('focus', () => { if (changesView && !S.loading && !S.comments.size) load(); });
}
