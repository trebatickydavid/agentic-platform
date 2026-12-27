// Pending cards that survive a server restart (2026-12-01). PENDING and CARDS in agents.js live only in memory, so after a restart a card
// that waited before it could not be settled ("Card is no longer waiting"). Every unsettled card of the persisted types is kept here
// in data/pending-cards.json: { id: { type, conv, i, floor, when, tool?, enter?, key?, target?, targetAbs? } }. agents.js removes the record
// when the card is settled or cancelled in the running server; on process exit (saveAll) the records stay and after the restart decide /
// decideCard restore them (agents.js restoreCard). The Scribe's cards have their own record in data/scribe.json (scribe.js).
import path from 'node:path';
import { readJson, saveJson } from './store.js';

export const TYPES = new Set(['approve', 'hire', 'memory', 'questions']);
export const MAX_AGE = 7 * 864e5; // older cards are shown as no longer valid
let FILE = null, S = {};

export function init({ data, file } = {}) {
  FILE = file || (data ? path.join(data, 'pending-cards.json') : null); S = {};
  if (!FILE) return;
  S = readJson(FILE, {});
  let changed = false; // a record a month past expiry is no longer worth keeping (the card in the history stays "proposed" until clicked → expired)
  for (const [id, x] of Object.entries(S)) if (!x || typeof x !== 'object' || Date.now() - (x.when || 0) > MAX_AGE + 30 * 864e5) { delete S[id]; changed = true; }
  if (changed) save();
}
function save() {
  if (FILE) saveJson(FILE, S);
}
// JSON-safe copy of a tool input (strings longer than 200 kB are not kept: such a call is not worth repeating after a restart)
const plain = (v) => { try { const s = JSON.stringify(v ?? null); return s.length > 200e3 ? null : JSON.parse(s); } catch { return null; } };

export function track(id, rec) {
  if (!id || !TYPES.has(rec?.type)) return;
  S[id] = { ...rec, ...(rec.enter !== undefined ? { enter: plain(rec.enter) } : {}), when: rec.when || Date.now() };
  save();
}
export function untrack(id) { if (id && S[id]) { delete S[id]; save(); return true; } return false; }
export const get = (id) => (id && S[id] ? { id, ...S[id] } : null);
export const expired = (rec, now = Date.now()) => !rec || now - (rec.when || 0) > MAX_AGE;
export const all = () => Object.entries(S).map(([id, x]) => ({ id, ...x }));
// a floor got another id (agents.js moveFloors)
export function moveFloors(map) { let n = 0; for (const x of Object.values(S)) if (map.has(x.floor)) { x.floor = map.get(x.floor); n++; } if (n) save(); return n; }
