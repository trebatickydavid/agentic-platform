// tests/lock.test.mjs – the City lock without Touch ID: when it is on and off (`lock` in world.json, Command Line Tools), keys, and the
// source of the unlock helper (it must be in the package and compile; on macOS with the tools it is really checked). Run: node tests/lock.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), SRC = path.join(ROOT, 'lock', 'unlock.swift');
const realPlatform = process.platform;
process.env.AGENTIC_PLATFORM = 'darwin'; // platform.js: behave like a Mac on every system
const L = await import('../server/lock.js');
const warn = console.warn; console.warn = () => {};

const folders = [], folder = ({ source = true, helper = false } = {}) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'lock-test-')); folders.push(d);
  fs.mkdirSync(path.join(d, 'data')); fs.mkdirSync(path.join(d, 'lock'));
  if (source) fs.writeFileSync(path.join(d, 'lock', 'unlock.swift'), '// source');
  if (helper) fs.writeFileSync(path.join(d, 'data', 'unlock'), '');
  return d;
};
const yes = () => true, no = () => false, url = new URL('http://localhost/api/state');
const request = (method, key) => ({ method, headers: key ? { 'x-city-key': key } : {} });

// a new user on a Mac must never be locked out for good
assert.equal(L.initLock(folder(), { tools: no }), 'withoutTools', 'auto without the Command Line Tools = off');
assert.equal(L.LOCK_DISABLED, true);
assert.equal(L.verifyKey(request('POST'), url), true, 'a lock that is off lets everything through');
assert.equal((await L.unlock()).ok, true);
assert.equal(L.initLock(folder({ source: false }), { tools: yes }), 'withoutTools', 'auto without the helper source = off');
assert.equal(L.initLock(folder({ source: false, helper: true }), { tools: no }), '', 'a compiled helper is enough');
assert.equal(L.initLock(folder(), { tools: yes, mode: false }), 'off', 'lock: false');
assert.equal(L.initLock(folder(), { tools: no, mode: true }), '', 'lock: true stays locked even without the tools');
assert.equal(L.LOCK_DISABLED, false);

// lock on: nothing without a key, the test key only reads
const dir = folder();
assert.equal(L.initLock(dir, { tools: yes }), '');
assert.equal(L.verifyKey(request('GET'), url), false);
assert.equal(L.verifyKey(request('GET', 'made-up'), url), false);
const testKey = fs.readFileSync(path.join(dir, 'data', 'test-key'), 'utf8').trim();
assert.equal(L.verifyKey(request('GET', testKey), url), true);
assert.equal(L.verifyKey(request('POST', testKey), url), false, 'the test key must not approve anything');
if (realPlatform !== 'win32') assert.equal(fs.statSync(path.join(dir, 'data', 'test-key')).mode & 0o777, 0o600);
// the whole unlock with a stand-in helper: success gives a key that also approves, locking cancels it, a cancelled window gives nothing
if (realPlatform !== 'win32') {
  const with_ = (code) => { const d = folder(); fs.writeFileSync(path.join(d, 'data', 'unlock'), `#!/bin/sh\n${code}\n`, { mode: 0o755 }); assert.equal(L.initLock(d), ''); return L.unlock(); };
  const r = await with_('exit 0'); assert.equal(r.ok, true); assert.equal(L.verifyKey(request('POST', r.key), url), true);
  L.lock(request('POST', r.key), url); assert.equal(L.verifyKey(request('GET', r.key), url), false);
  assert.equal((await with_('exit 1')).ok, false); assert.equal((await with_('exit 2')).ok, false);
}
console.warn = warn; for (const d of folders) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });

// the helper source: without it nobody on a Mac could unlock the City (0.2.0 to 0.4.1)
assert.ok(fs.existsSync(SRC), 'lock/unlock.swift is missing in the package');
if (realPlatform === 'darwin' && spawnSync('xcode-select', ['-p']).status === 0) {
  const r = spawnSync('swiftc', ['-typecheck', SRC], { encoding: 'utf8', timeout: 120000 });
  assert.equal(r.status, 0, 'lock/unlock.swift does not compile: ' + r.stderr);
}
console.log('lock: ok');
process.exit(0);
