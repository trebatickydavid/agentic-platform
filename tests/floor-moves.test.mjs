// tests/floor-moves.test.mjs – a floor that got another id takes everything with it (floor-moves.js, agents.js moveFloors / adoptOrphans), floor ids are
// unique, and a broken world.json keeps the last valid settings and never turns off the push ban (build-world.js, agents.js pushBanned). Temporary folders.
import { register } from 'node:module';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const T = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'floors-'))), DATA = path.join(T, 'data'), W = path.join(T, 'world.json');
Object.assign(process.env, { HOME: T, USERPROFILE: T, AGENTIC_LANG: 'en', AGENTIC_WORKTREES_DIR: path.join(T, 'copies') });
register('./fake-sdk-hooks.mjs', import.meta.url);
const F = await import('./fake-sdk.mjs'), M = await import('../server/floor-moves.js'), B = await import('../server/build-world.js'), A = await import('../server/agents.js'), C = await import('../server/pending-cards.js'), U = await import('../server/wakeups.js'), G = await import('../server/control-center.js');
const dir = (...a) => { const p = path.join(T, ...a); fs.mkdirSync(p, { recursive: true }); fs.writeFileSync(path.join(p, 'a.txt'), 'a'); return p; };
const shop = dir('one', 'shop'), blog = dir('one', 'blog'), deep = dir('one', 'blog', 'inner'), secret = dir('one', 'secret'), other = dir('two', 'shop'), third = dir('three', 'shop');
const settings = { buildings: { one: { title: 'One', root: path.join(T, 'one'), archive: false }, two: { title: 'Two', root: path.join(T, 'two'), archive: false } }, floors: { [secret]: { hide: true } }, guards: { bannedPush: ['git.example.com'] } };
const write = (o) => fs.writeFileSync(W, typeof o === 'string' ? o : JSON.stringify(o)), build = (all = false) => B.buildWorld({ fileSettings: W, all }), ids = (w) => w.buildings.flatMap((b) => [...b.floors, ...b.archive]).map((p) => p.id).sort();
const warn = console.log, error = console.error; console.log = console.error = console.warn = () => {};

// ---------- ids are unique, also three of the same name in one building ----------
write({ ...settings, floors: { ...settings.floors, [other]: { building: 'one', title: 'Shop' }, [third]: { building: 'one', title: 'Shop' } } });
assert.deepEqual(ids(build()), ['one/Blog', 'one/Shop', 'one/Shop (One 2)', 'one/Shop (One)']);

// ---------- a new title of a floor: conversations, rules, cards and waits go with it, a running turn too ----------
write(settings); let world = build(); const all = (w) => w.buildings.flatMap((b) => [...b.floors, ...b.archive]), findFloor = (id) => all(world).find((p) => p.id === id) || null;
assert.deepEqual(ids(world), ['one/Blog', 'one/Shop', 'two/Shop (Two)']);
const k = (id, floor, o = {}) => ({ id, sid: null, cwd: shop, floor, agent: 'lead', title: id, parent: null, created: 1, changed: 1, status: 'done', count: 1, ...o });
fs.mkdirSync(path.join(DATA, 'messages'), { recursive: true }); const now = Date.now();
fs.writeFileSync(path.join(DATA, 'conversations.json'), JSON.stringify({ conversations: [k('k1', 'one/Shop'), k('k2', 'one/Blog', { cwd: blog }),
  k('k3', 'one/Old name', { cwd: deep }), k('k4', 'one/Old name', { cwd: null, parent: 'k3' }), k('k5', 'one/Secret', { cwd: secret }), k('k6', 'one/Gone', { cwd: path.join(T, 'elsewhere') }), k('k7', 'home/house', { cwd: blog }), k('k8', 'one/Mixed', { cwd: blog }), k('k9', 'one/Mixed', { cwd: other }), k('k10', 'one/Unplugged', { cwd: path.join(blog, 'disk') })] }));
fs.writeFileSync(path.join(DATA, 'permissions.json'), JSON.stringify({ 'one/Shop': ['Edit', 'Bash:ls'], 'one/Old name': ['Write'], 'one/Mixed': ['Edit'] }));
fs.writeFileSync(path.join(DATA, 'messages', 'k1.json'), JSON.stringify([{ i: 0, type: 'approve', id: 'p1', tool: 'Write', what: 'x', where: 'y', content: 'z' }]));
fs.writeFileSync(path.join(DATA, 'pending-cards.json'), JSON.stringify({ p1: { type: 'approve', conv: 'k1', i: 0, floor: 'one/Shop', tool: 'Write', enter: {}, when: now } }));
fs.writeFileSync(path.join(DATA, 'wakeups.json'), JSON.stringify([{ id: 'w', conv: 'k1', floor: 'one/Shop', file: path.join(T, 'never'), process: '', message: 'm', deadline: now + 9e6 }]));
A.setAgents({ withoutModels: true, data: DATA, worldJson: W, findFloor, emit: () => {}, limits: () => {} });
const live = await A.sendMessage({ floor: 'one/Shop', text: 'long work' }); await F.until('the turn', () => F.turns[0]); F.turns[0].init();
write({ ...settings, floors: { ...settings.floors, [shop]: { title: 'E-shop' }, [blog]: { building: 'two' } } }); const before = world; world = build();
const moves = M.floorMoves(before, world); assert.deepEqual([...moves].map(([a, p]) => [a, p.id]), [['one/Blog', 'two/Blog'], ['one/Shop', 'one/E-shop'], ['two/Shop (Two)', 'two/Shop']], 'also the floor whose name got free');
A.moveFloors(moves); const floorOf = async (id) => (await A.conversationDetail(id)).conv.floor;
assert.equal(await floorOf('k1'), 'one/E-shop'); assert.equal(await floorOf('k2'), 'two/Blog'); assert.equal(await floorOf(live.id), 'one/E-shop'); assert.equal((await A.floorConversations('one/E-shop')).conversations.length, 2);
assert.deepEqual(A.rules('one/E-shop'), ['Edit', 'Bash:ls']); assert.deepEqual(A.rules('one/Shop'), []); assert.deepEqual(JSON.parse(fs.readFileSync(path.join(DATA, 'permissions.json'), 'utf8'))['one/E-shop'], ['Edit', 'Bash:ls']);
assert.equal(C.get('p1').floor, 'one/E-shop'); assert.equal(JSON.parse(fs.readFileSync(path.join(DATA, 'wakeups.json'), 'utf8'))[0].floor, 'one/E-shop'); assert.equal(U.pending(), 1);
assert.deepEqual(await F.turns[0].ask('Edit', { file_path: 'a.txt', old_string: 'a', new_string: 'b' }, 't1'), { behavior: 'allow', updatedInput: { file_path: 'a.txt', old_string: 'a', new_string: 'b' } }, 'the rule applies in the running turn as well');
await A.sendMessage({ id: 'k1', text: 'goes on' }); await F.until('a new turn', () => F.turns.find((t) => t.texts()[0]?.includes('goes on'))); // before: "The floor no longer exists"
assert.equal(M.floorMoves(world, build()).size, 0);

// ---------- orphans at start: by the folder, only when it is certain, repeatable ----------
const n = A.adoptOrphans(build(true)); assert.equal(n, 4);
assert.equal(await floorOf('k3'), 'two/Blog', 'the deepest floor that contains the folder'); assert.equal(await floorOf('k4'), 'two/Blog', 'the task of an employee with its lead'); assert.deepEqual(A.rules('two/Blog'), ['Write']);
assert.equal(await floorOf('k5'), 'one/Secret', 'a hidden floor keeps its conversations'); assert.equal(await floorOf('k6'), 'one/Gone', 'an unknown folder'); assert.equal(await floorOf('k10'), 'one/Unplugged', 'its folder is not there now, it may come back'); assert.equal(await floorOf('k7'), 'home/house', 'a floor of a module that is off');
assert.equal(await floorOf('k8'), 'two/Blog'); assert.equal(await floorOf('k9'), 'two/Shop'); assert.deepEqual(A.rules('one/Mixed'), ['Edit'], 'rules of a floor whose conversations went apart stay where they were');
assert.equal(A.adoptOrphans(build(true)), 0);
const two = { buildings: [{ floors: [{ id: 'a/X', path: shop, paths: [shop] }, { id: 'b/X', path: shop, paths: [shop] }], archive: [] }] }; assert.equal(M.adoptions([k('q', 'x/Y')], two, () => false).conversations.size, 0, 'two floors on one folder: nobody guesses');

// ---------- a broken world.json ----------
const repo = path.join(T, 'repo'); fs.mkdirSync(repo); const git = (...a) => execFileSync('git', a, { cwd: repo, stdio: 'ignore' }); git('init', '-q', '-b', 'main'); git('remote', 'add', 'origin', 'https://git.free.example/x.git');
assert.equal(A.pushBanned('git push', repo), false); assert.equal(A.pushBanned('git push https://git.example.com/x.git', repo), true);
const good = ids(build()); write('{ "buildings": { "one": , }'); const w2 = build(); assert.deepEqual(ids(w2), good, 'the last valid settings stay'); assert.ok(w2.settingsError, 'and the app can say so');
assert.equal(A.pushBanned('git push https://git.example.com/x.git', repo), true); assert.equal(A.pushBanned('git push', repo), false); assert.equal(M.floorMoves(world, w2).size, 0);
fs.rmSync(W); assert.deepEqual(ids(build()), good, 'also when the file disappears');
// after a restart with the broken file: the copy on the disk; without it every push is banned, also from the app
const W2 = path.join(T, 'world2.json'), kept = path.join(DATA, 'world-last.json'); fs.writeFileSync(W2, JSON.stringify(settings)); B.keepWorld(kept); B.loadSetting(W2); assert.deepEqual(JSON.parse(fs.readFileSync(kept, 'utf8')), settings);
const W3 = path.join(T, 'world3.json'); fs.writeFileSync(W3, '{'); assert.deepEqual(B.pushGuard(W3), { hosts: ['git.example.com'], all: false }); B.keepWorld(null);
const W4 = path.join(T, 'world4.json'); fs.writeFileSync(W4, '{'); assert.deepEqual(B.pushGuard(W4), { hosts: [], all: true }); fs.writeFileSync(W4, '{"guards":{"bannedPush":{"a":1}}}'); assert.equal(B.pushGuard(W4).all, true); fs.writeFileSync(W4, '{"guards":{"bannedPush":"git.example.com"}}'); assert.deepEqual(B.pushGuard(W4), { hosts: ['git.example.com'], all: false });
assert.deepEqual(B.pushGuard(path.join(T, 'never.json')), { hosts: [], all: false }, 'a new installation has no ban');
const W5 = path.join(T, 'world5.json'); fs.writeFileSync(W5, '{'); A.setAgents({ withoutModels: true, data: DATA, worldJson: W5, findFloor, emit: () => {}, limits: () => {} }); assert.equal(A.pushBanned('git push', repo), true); assert.equal(A.pushBanned('git status', repo), false);
fs.writeFileSync(path.join(repo, 'a'), '1'); git('add', '-A'); git('-c', 'user.name=t', '-c', 'user.email=t@x', 'commit', '-q', '-m', 'a'); G.setPushBan(() => B.pushGuard(W5)); git('config', 'branch.main.remote', '.'); git('config', 'branch.main.merge', 'refs/heads/base'); git('branch', 'base'); fs.writeFileSync(path.join(repo, 'a'), '2'); git('-c', 'user.name=t', '-c', 'user.email=t@x', 'commit', '-qam', 'b');
await assert.rejects(() => G.pushControlCenter(repo), (e) => e.code === 403 && /world\.json/.test(e.message));

console.log = warn; console.error = error; fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log('floor-moves: ok');
process.exit(0);
