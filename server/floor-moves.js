// floor-moves.js – which floor a conversation belongs to after the world has changed (2026-12-26). The id of a floor is made of its title
// ("projects/Shop"), so a new title, another building or a second floor of the same name gives it another id and everything stored under the old one
// (conversations, "Always" rules, cards, waits) would be cut off. Pure functions, no state; agents.js applies the result. Test: tests/floor-moves.test.mjs.
const nfc = (x) => String(x || '').normalize('NFC');
const under = (p, dir) => p === dir || p.startsWith(dir + '/');
const floorsOf = (w) => (w?.buildings || []).flatMap((b) => [...b.floors, ...b.archive]);

// world before and after a rebuild → Map(old id → new floor) for floors that stand on the same folder under another id
export function floorMoves(before, after) {
  const now = new Map(floorsOf(after).map((p) => [nfc(p.path), p])), out = new Map();
  for (const p of floorsOf(before)) { const x = now.get(nfc(p.path)); if (x && x.id !== p.id) out.set(p.id, x); }
  return out;
}

// Conversations of floors that no longer exist → where they belong by the folder they run in. world = buildWorld({ all: true }), exists(id) also
// knows virtual floors. Only a certain match: the folder is there (folder(dir)), the deepest floor that contains it, and just one such. A folder that is
// missing now (a disk that is not connected) would be given to the floor above it for good. A conversation of a hidden floor stays
// (it comes back with it), tasks of employees go with their lead. → { conversations: Map(id → floor), floors: Map(old id → floor) }
export function adoptions(conversations, world, exists, folder = () => true) {
  const hidden = (world?.hidden || []).map((p) => ({ ...p, id: `${p.key}/${p.n}`, hidden: true, paths: [p.path, p.codePath].filter(Boolean) }));
  const known = new Set(hidden.map((p) => p.id)), places = [...floorsOf(world), ...hidden].flatMap((p) => (p.paths || [p.path]).map((x) => ({ p, dir: nfc(x) })));
  const orphan = (k) => !known.has(k.floor) && !/^(?:home|brain|control-center)(?:\/|$)/.test(k.floor) && !exists(k.floor);
  const byId = new Map(conversations.map((k) => [k.id, k])), found = new Map();
  for (const k of conversations) {
    if (k.parent || !orphan(k)) continue;
    const cwd = nfc(k.worktree?.from || k.cwd); if (!cwd || !folder(cwd)) continue;
    const fit = places.filter((x) => under(cwd, x.dir)).sort((a, b) => b.dir.length - a.dir.length), best = fit[0]; if (!best || best.p.hidden) continue;
    if (fit.some((x) => x.dir.length === best.dir.length && x.p.id !== best.p.id)) continue; // two floors on one folder
    found.set(k.id, best.p);
  }
  for (const k of conversations) { if (!k.parent || !orphan(k)) continue; let r = k; for (let i = 0; r?.parent && i < 9; i++) r = byId.get(r.parent); if (r && found.has(r.id) && r.floor === k.floor) found.set(k.id, found.get(r.id)); }
  // rules and cards have no folder: they follow only when all conversations of the old floor went to one place
  const floors = new Map(), mixed = new Set();
  for (const k of conversations) if (orphan(k)) { const p = found.get(k.id), was = floors.get(k.floor); if (!p || (was && was.id !== p.id)) mixed.add(k.floor); else floors.set(k.floor, p); }
  for (const id of mixed) floors.delete(id);
  return { conversations: found, floors };
}
