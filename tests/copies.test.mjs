// tests/copies.test.mjs – who gets an own copy of the repository (agents.js ownCopyIfNeeded), with a fake SDK and throwaway repositories: a batch from the
// Dispatcher in one folder (each its own copy and branch), two folders of one repository (no copy), the Brain (never), a reminder of unmerged work.
import { register } from 'node:module';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const T = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'copies-'))), DATA = path.join(T, 'data'), COPIES = path.join(T, 'copies'), mono = path.join(T, 'mono'), brain = path.join(T, 'brain');
Object.assign(process.env, { HOME: T, USERPROFILE: T, AGENTIC_LANG: 'en', AGENTIC_WORKTREES_DIR: COPIES, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' });
fs.mkdirSync(DATA); const git = (cwd, ...a) => execFileSync('git', a, { cwd }).toString().trim();
for (const [repo, dirs] of [[mono, ['shop', 'blog']], [brain, ['one', 'two']]]) { for (const d of dirs) { fs.mkdirSync(path.join(repo, d), { recursive: true }); fs.writeFileSync(path.join(repo, d, 'a.txt'), 'a\n'); } git(repo, 'init', '-q', '-b', 'main'); git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'start'); }
const world = path.join(T, 'world.json'); fs.writeFileSync(world, JSON.stringify({ brain: { title: 'Brain', path: brain } }));
register('./fake-sdk-hooks.mjs', import.meta.url);
const F = await import('./fake-sdk.mjs'), A = await import('../server/agents.js'), D = await import('../server/dispatch.js');
const floor = (id, dir) => ({ id, n: id, path: dir, paths: [dir] }), floors = Object.fromEntries([floor('p/shop', path.join(mono, 'shop')), floor('p/blog', path.join(mono, 'blog')), floor('p/all', mono), floor('b/one', path.join(brain, 'one')), floor('b/two', path.join(brain, 'two'))].map((p) => [p.id, p]));
const findFloor = (id) => floors[id] || null; A.setAgents({ withoutModels: true, data: DATA, worldJson: world, findFloor, emit: () => {}, limits: () => {} });
const conv = async (id) => (await A.conversationDetail(id)).conv, turn = (text) => F.until(text, () => F.turns.find((t) => t.texts()[0]?.includes(text))), branches = () => git(mono, 'branch', '--list', 'agentic/*').split('\n').filter(Boolean).length;
const finish = async (id, text) => { (await turn(text)).init().say('Done.').result(); await F.until('the end of ' + text, async () => !['running', 'pending'].includes((await conv(id)).status)); };

// a batch: three tasks on one floor and one on another, started at the same moment
const tasks = ['A', 'B', 'C'].map((x) => ({ id: x, floor: 'p/shop', agent: 'lead', message: `task ${x}`, status: 'pending' })).concat({ id: 'E', floor: 'p/blog', agent: 'lead', message: 'task E', status: 'pending' });
await D.decideTask({ id: 'k', card: 'u', action: 'start' }, { sendMessage: A.sendMessage, findFloor, taskCard: () => ({ tasks, save: () => {} }) });
assert.deepEqual(tasks.map((u) => [u.status, u.error]), tasks.map(() => ['running', '']));
const shop = await Promise.all(tasks.slice(0, 3).map((u) => conv(u.conv))), dirs = await Promise.all(['A', 'B', 'C'].map(async (x) => (await turn('task ' + x)).options.cwd));
assert.equal(new Set(dirs).size, 3, 'three agents, three folders'); assert.equal(shop.filter((k) => k.worktree).length, 2, 'the first one works in the original folder'); assert.equal(new Set(shop.map((k) => k.worktree?.branch)).size, 3); assert.equal(branches(), 2);
assert.equal((await conv(tasks[3].conv)).worktree, null, 'another folder of the same repository: no clash, no copy'); assert.equal((await turn('task E')).options.cwd, floors['p/blog'].path);
// the whole repository overlaps with everything in it
const all = await A.sendMessage({ floor: 'p/all', text: 'whole repository' }); assert.ok((await conv(all.id)).worktree); assert.equal(branches(), 3);

// the Brain is never copied, not even the same folder twice
const one = await A.sendMessage({ floor: 'b/one', text: 'note 1' }), same = await A.sendMessage({ floor: 'b/one', text: 'note 2' }), two = await A.sendMessage({ floor: 'b/two', text: 'note 3' });
for (const k of [one, same, two]) assert.equal((await conv(k.id)).worktree, null); assert.ok((await turn('note 2')).options.cwd.startsWith(brain)); assert.equal(git(brain, 'worktree', 'list').split('\n').length, 1);

// unmerged work in a copy: the thread says so after the turn and the conversation waits for the user; the same state is not repeated
const copy = shop.find((k) => k.worktree), letter = tasks.find((u) => u.conv === copy.id).message, said = async () => (await A.conversationDetail(copy.id)).messages.filter((s) => s.type === 'info' && /Unmerged work/.test(s.text)).length;
fs.writeFileSync(path.join(await turn(letter).then((t) => t.options.cwd), 'new.txt'), 'n\n'); await finish(copy.id, letter);
await F.until('the reminder', async () => (await said()) === 1); assert.equal((await conv(copy.id)).status, 'reply');
await A.sendMessage({ id: copy.id, text: 'and again' }); await finish(copy.id, 'and again'); await new Promise((r) => setTimeout(r, 200)); assert.equal(await said(), 1);
await A.convWorktreeMerge({ id: copy.id }); assert.ok(fs.existsSync(path.join(mono, 'shop', 'new.txt')), 'merged into the original folder');
// a clean copy says nothing
const clean = shop.filter((k) => k.worktree)[1], text = tasks.find((u) => u.conv === clean.id).message; await finish(clean.id, text); await new Promise((r) => setTimeout(r, 200)); assert.equal((await conv(clean.id)).status, 'done');

fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log('copies: ok');
process.exit(0);
