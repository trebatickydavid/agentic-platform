// worktree.js – own working copy of a conversation (2026-12-04). When another conversation runs in the same git repository, the server gives this
// one a git worktree (server/worktrees.js, branch agentic/<id>). The bar under the conversation header shows it with Merge and Discard.
// Merge keeps the copy (the session continues in it); Discard asks with its own card and the next message starts a new session in the original folder.
// Server: GET /api/conv/worktree, POST /api/conv/worktree-merge and /api/conv/worktree-discard.
import { esc } from './utils.js';
import { t as T, tn as TN } from './i18n.js';
import { convWorktree, convWorktreeAction } from './api.js';
import { ico } from './icons.js';

const ST = new Map(); // conversation id → { data, when, loading, confirm, busy, error }
let toastW = () => {};
const changed = () => window.dispatchEvent(new Event('city:worktree'));

function load(id) {
  const s = ST.get(id) || {}; ST.set(id, { ...s, loading: true, when: Date.now() });
  convWorktree(id).then((d) => ST.set(id, { ...ST.get(id), data: d.worktree, loading: false, when: Date.now() })).catch(() => ST.set(id, { ...ST.get(id), loading: false, when: Date.now() })).finally(changed);
}

export function worktreeBar(v) {
  if (!v?.worktree || v.parent) return '';
  const s = ST.get(v.id);
  if (!s || (!s.loading && Date.now() - s.when > 20000 && !s.busy)) load(v.id);
  const d = s?.data, label = `${T('app.worktree.label')} · ${T('app.worktree.branch', { branch: esc(v.worktree.branch) })}`;
  const live = ['running', 'pending'].includes(v.status), gone = d && d.exists === false;
  const detail = !d ? '' : gone ? T('app.worktree.gone') : [d.dirty ? TN('app.worktree.dirty', d.dirty) : '', d.ahead ? TN('app.worktree.ahead', d.ahead) : ''].filter(Boolean).join(' · ');
  const ask = s?.confirm
    ? `<span class="wtAsk">${esc(T('app.worktree.discardAsk'))}</span><button type="button" class="btn ok" data-wtgo="discard:${esc(v.id)}" ${s.busy ? 'disabled' : ''}>${T('app.worktree.discard')}</button><button type="button" class="btn no" data-wtgo="cancel:${esc(v.id)}">${T('app.conv.cancel')}</button>`
    : `<button type="button" class="btn ok" data-wtgo="merge:${esc(v.id)}" ${live || s?.busy || gone || (d && !d.dirty && !d.ahead) ? 'disabled' : ''} title="${esc(T('app.worktree.mergeTitle', { base: v.worktree.baseBranch || 'HEAD' }))}">${T('app.worktree.merge')}</button><button type="button" class="btn no" data-wtgo="ask:${esc(v.id)}" ${live || s?.busy ? 'disabled' : ''}>${T('app.worktree.discard')}</button>`;
  return `<div class="convWt"><span class="wtLabel" title="${esc(d?.path || '')}">${ico('branch')}<span>${label}</span></span>${detail ? `<span class="wtDetail">${esc(detail)}</span>` : ''}<span class="wtBtns">${ask}</span>${s?.error ? `<div class="wtError">${esc(s.error)}</div>` : ''}</div>`;
}

async function act(what, id) {
  const s = ST.get(id) || {};
  if (what === 'ask') { ST.set(id, { ...s, confirm: true, error: '' }); return changed(); }
  if (what === 'cancel') { ST.set(id, { ...s, confirm: false }); return changed(); }
  ST.set(id, { ...s, busy: true, error: '' }); changed();
  try {
    const r = await convWorktreeAction(what, id);
    ST.set(id, { ...ST.get(id), busy: false, confirm: false, error: '', data: what === 'merge' ? r.worktree : null, when: 0 });
    toastW(T(what === 'merge' ? (r.merged ? 'app.worktree.merged' : 'app.worktree.nothing') : 'app.worktree.discarded'));
  } catch (e) { ST.set(id, { ...ST.get(id), busy: false, error: e.message }); }
  changed();
}

export function initWorktree(toast) {
  toastW = toast || toastW;
  document.addEventListener('pointerdown', (e) => {
    const b = e.target.closest?.('[data-wtgo]'); if (!b || b.disabled) return;
    const i = b.dataset.wtgo.indexOf(':'); act(b.dataset.wtgo.slice(0, i), b.dataset.wtgo.slice(i + 1));
  });
}
