// ▶ Run at a ```bash block (2026-12-06): the command runs on the server (server/run-command.js), the output streams live into a box under the block.
// Binding box ↔ block: key = conversation id + message index + block order, so the box survives renderConv() and, via GET /api/run, a reload.
// State lives only here (a map of runs by key); the chat HTML is rebuilt freely and attachRuns() puts the boxes back.
import { t as T } from './i18n.js';
import { esc } from './utils.js';
import { ico } from './icons.js';

const MAX_OUT = 200 * 1024, SEND_MAX = 4096;
const byKey = new Map(), keyOf = new Map(), hidden = new Set(); // key → run, run id → key, boxes closed by ×
let loaded = null; // GET /api/run once after the page loads (restores boxes after a reload)

async function api(url, body) {
  const r = await fetch(url, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || String(r.status));
  return j;
}
function loadOnce(root) {
  if (loaded) return;
  loaded = api('/api/run').then((d) => {
    for (const r of d.runs || []) if (r.key && !byKey.has(r.key)) { byKey.set(r.key, { ...r }); keyOf.set(r.id, r.key); }
    if (root?.isConnected) attachRuns(root);
  }).catch(() => { /* locked or an older server: no restore */ });
}

const statusText = (r) => (r.status === 'running' ? T('app.conv.runRunning') : r.status === 'done' ? T('app.conv.runDone', { code: r.code ?? 0 })
  : r.status === 'stopped' ? T('app.conv.runStopped') : T('app.conv.runError', { code: r.code ?? '?' }));
function headHtml(r) {
  const running = r.status === 'running';
  return `<span class="runDot ${esc(r.status)}"></span><span class="runSt">${esc(statusText(r))}</span><span class="runBtns">`
    + (running ? `<button type="button" class="runBtn" data-runstop="${esc(r.id)}" title="${T('app.conv.runStopTitle')}">${ico('stop')} ${T('app.conv.runStop')}</button>` : '')
    + `<button type="button" class="runBtn" data-runcopy title="${T('app.conv.runCopyTitle')}">${ico('document')} ${T('app.conv.runCopy')}</button>`
    + `<button type="button" class="runBtn" data-runsend title="${T('app.conv.runSendTitle')}">${ico('chat')} ${T('app.conv.runSend')}</button>`
    + (running ? '' : `<button type="button" class="runBtn x" data-runclose title="${T('app.conv.runClose')}">${ico('x')}</button>`) + '</span>';
}
function box(key, r) {
  const el = document.createElement('div');
  el.className = 'runBox'; el.dataset.runbox = key;
  el.innerHTML = `<div class="runH">${headHtml(r)}</div><pre class="runOut"></pre>`;
  const out = el.querySelector('.runOut');
  out.textContent = (r.cut ? '…\n' : '') + (r.out || '');
  requestAnimationFrame(() => { out.scrollTop = out.scrollHeight; });
  return el;
}

// after a render of the chat (or of one bubble): keys for the blocks and boxes from the state
export function attachRuns(root, convId) {
  if (!root?.querySelectorAll) return;
  const msgs = root.matches?.('.msg[data-i]') ? [root] : root.querySelectorAll('.msg[data-i]');
  for (const m of msgs) {
    m.querySelectorAll('.mdCode[data-runcmd]').forEach((b, n) => {
      const key = convId != null ? `${convId}:${m.dataset.i}:${n}` : '';
      b.dataset.runkey = key;
      const r = key && byKey.get(key), next = b.nextElementSibling;
      if (next?.classList.contains('runBox')) next.remove();
      if (r && !hidden.has(key)) b.after(box(key, r));
    });
  }
  loadOnce(root);
}

// SSE `run` (api.js): a chunk of output or a status change
export function onEventRun(e) {
  const key = e.key || keyOf.get(e.id); if (!key) return;
  let r = byKey.get(key);
  if (!r || r.id !== e.id) { if (!e.status) return; r = { id: e.id, key, command: e.command || '', out: '', status: 'running' }; byKey.set(key, r); keyOf.set(e.id, key); }
  const el = document.querySelector(`.runBox[data-runbox="${CSS.escape(key)}"]`);
  if (e.chunk) {
    r.out += e.chunk; if (r.out.length > MAX_OUT) { r.out = r.out.slice(-MAX_OUT); r.cut = true; }
    const out = el?.querySelector('.runOut');
    if (out) { const bottom = out.scrollHeight - out.scrollTop - out.clientHeight < 12; out.append(e.chunk); if (bottom) out.scrollTop = out.scrollHeight; }
  }
  if (e.status) {
    Object.assign(r, { status: e.status, ...(e.code !== undefined && { code: e.code }), ...(e.end && { end: e.end }) });
    const h = el?.querySelector('.runH'); if (h) h.innerHTML = headHtml(r);
  }
}

const fence = (s) => '`'.repeat(Math.max(3, ...[...s.matchAll(/`+/g)].map((m) => m[0].length + 1)));
// message for the agent: the command, the exit code and the end of the output (at most 4 kB)
function sendText(r) {
  let out = (r.out || '').trimEnd(); const cut = out.length > SEND_MAX || r.cut;
  if (out.length > SEND_MAX) out = out.slice(-SEND_MAX);
  const f = fence(out), st = r.status === 'running' ? T('app.conv.runSendRunning') : `exit ${r.code ?? '?'}`;
  return T('app.conv.runSendText', { command: r.command, status: st }) + (cut ? ' ' + T('app.conv.runSendCut') : '') + `\n\n${f}\n${out || T('app.conv.runNoOutput')}\n${f}`;
}

// clicks from the chat (conversations.js action): ▶ Run, Stop, Copy output, Send to agent, ×
// ctx = { path, toast, copy, send }
export async function runAction(d, t, ctx) {
  const key = t.closest('.mdCode')?.dataset.runkey || t.closest('.runBox')?.dataset.runbox || '';
  if (d.run !== undefined) {
    const command = t.closest('.mdCode')?.dataset.runcmd || '';
    if (!command) return true;
    const k = key || `x:${Date.now()}`; hidden.delete(k);
    t.disabled = true;
    try {
      const r = await api('/api/run/start', { command, path: ctx.path, key: k });
      byKey.set(k, { ...r }); keyOf.set(r.id, k);
      const b = t.closest('.mdCode'); if (b) { b.dataset.runkey = k; if (b.nextElementSibling?.classList.contains('runBox')) b.nextElementSibling.remove(); b.after(box(k, byKey.get(k))); }
    } catch (err) { ctx.toast(T('app.conv.runFailed', { error: err.message })); }
    finally { t.disabled = false; }
    return true;
  }
  const r = byKey.get(key);
  if (d.runstop !== undefined) { try { await api('/api/run/stop', { id: d.runstop }); } catch (err) { ctx.toast(err.message); } return true; }
  if (d.runcopy !== undefined) { ctx.toast(r && await ctx.copy(r.out || '') ? T('app.conv.runCopied') : T('app.conv.copyFailed')); return true; }
  if (d.runsend !== undefined) { if (r) { try { await ctx.send(sendText(r)); } catch (err) { ctx.toast(err.message); } } return true; }
  if (d.runclose !== undefined) { hidden.add(key); t.closest('.runBox')?.remove(); return true; }
  return false;
}
export const RUN_SELECTOR = '[data-run],[data-runstop],[data-runcopy],[data-runsend],[data-runclose]';
