// tests/crashes.test.mjs – server/crashes.js in a small process with its own data/: an unknown error saves the state, is written down and ends with code 1,
// the same one in a row is one row, a rejected promise does not stop anything, an end without a goodbye is noticed at the next start.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), T = fs.mkdtempSync(path.join(os.tmpdir(), 'crashes-'));
fs.mkdirSync(path.join(T, 'server')); fs.mkdirSync(path.join(T, 'data')); fs.writeFileSync(path.join(T, 'package.json'), '{"type":"module"}');
for (const f of ['crashes.js', 'store.js']) fs.copyFileSync(path.join(ROOT, 'server', f), path.join(T, 'server', f));
const run = (code, ...a) => { fs.writeFileSync(path.join(T, 'run.mjs'), `import { ended, onCrash, started } from './server/crashes.js'; import fs from 'node:fs';\n${code}`); return spawnSync(process.execPath, ['run.mjs', ...a], { cwd: T, encoding: 'utf8' }); };
const state = () => JSON.parse(fs.readFileSync(path.join(T, 'data', 'crashes.json'), 'utf8'));

// an error somewhere in a timer: saved, written down, code 1
const boom = "started({ port: 1 }); onCrash(() => { throw new Error('also the saving fails'); }); onCrash(() => fs.writeFileSync('data/saved', 'yes')); setTimeout(() => { missing.thing(); }, 5); setTimeout(() => {}, 5000);";
const r = run(boom); assert.equal(r.status, 1); assert.match(r.stderr, /missing is not defined/); assert.equal(fs.readFileSync(path.join(T, 'data', 'saved'), 'utf8'), 'yes');
assert.equal(state().total, 1); assert.deepEqual([state().crashes[0].kind, state().crashes[0].error, state().crashes[0].times], ['exception', 'missing is not defined', 1]); assert.match(state().crashes[0].where, /^run\.mjs:\d+$/); assert.equal(state().running, undefined);
// a loop of the same crash is one row with a count (65 times on one day and nobody knew)
run(boom); run(boom); assert.equal(state().total, 3); assert.equal(state().crashes.length, 1); assert.equal(state().crashes[0].times, 3);
// already while the server is loading
assert.equal(run("nothingHere.x; started({ port: 1 });").status, 1); assert.equal(state().crashes[0].error, 'nothingHere is not defined'); assert.equal(state().total, 4);
// a rejected promise: the server goes on, a count stays
const p = run("started({ port: 1 }); Promise.reject(new Error('lost')); setTimeout(() => { console.log('alive'); ended(); }, 50);"); assert.equal(p.status, 0); assert.match(p.stdout, /alive/); assert.equal(state().rejections.total, 1); assert.equal(state().total, 4); assert.equal(state().running, undefined);
// kill -9 or a power cut: the mark stays, the next start counts it
run("started({ port: 1 }); process.kill(process.pid, 'SIGKILL');"); if (process.platform !== 'win32') assert.ok(state().running); run('started({ port: 1 }); ended();'); assert.equal(state().total, 5); assert.equal(state().crashes[0].kind, 'killed'); assert.equal(state().running, undefined);
// the same problem again only gets a new time, it does not push the others out
run("started({ port: 1 }); const { problem } = await import('./server/crashes.js'); for (let i = 0; i < 60; i++) problem({ kind: 'copy', file: 'x' }); problem({ kind: 'damaged', file: 'y' }); problem({ kind: 'copy', file: 'x' }); ended();"); assert.deepEqual(state().problems.map((p) => p.file), ['x', 'y']);
// the self-test writes nothing
const before = JSON.stringify(state()); assert.equal(run('missing.thing();', '--selftest').status, 1); assert.equal(JSON.stringify(state()), before);
fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log('crashes: ok');
