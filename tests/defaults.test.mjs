// tests/defaults.test.mjs – what a new user gets without any settings: Ask mode and the nightly Chronicler off (also when an older version had
// turned it on by itself). Run: node tests/defaults.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromeAllowed, floorDefaults } from '../server/agents.js';
import * as C from '../server/chronicler-night.js';

assert.equal(floorDefaults({ id: 'x', n: 'X', path: '/srv/x' }).mode, 'default', 'the default permission mode is Ask');

// the user's Chrome with their logins: off in the package (the line that turns it on in the author's City is cut out by the bake)
assert.equal(chromeAllowed({ chrome: true }), true); assert.equal(chromeAllowed({ chrome: false }), false);

const folder = (files = {}) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'defaults-')); for (const [f, x] of Object.entries(files)) fs.writeFileSync(path.join(d, f), JSON.stringify(x)); return d; };
const start = (data) => { C.setChronicler({ data, emit: () => {}, findFloor: () => null, sendMessage: async () => { throw new Error('nothing may run in this test'); } }); return C.chroniclerState(); };
const fresh = start(folder()); assert.equal(fresh.enabled, false, 'a new installation');
const old = folder({ 'chronicler-plan.json': { tasks: { [fresh.task]: { enabled: true, day: null, runs: [] } } } });
assert.equal(start(old).enabled, false, 'turned on by 0.4.1 without asking');
assert.equal(C.toggle(undefined, true).enabled, true); assert.equal(start(old).enabled, true, 'turned on by the user: stays on after a restart');
assert.equal(C.toggle(undefined, false).enabled, false);
console.log('defaults: ok');
process.exit(0);
