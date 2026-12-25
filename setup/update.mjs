#!/usr/bin/env node
// Updates Agentic Platform to the latest released version. Downloads only the changes since your version (git); your setup
// (world.json, data/, the teams in your own folders) does not change, because it is not in the repository.
//   npm run update                 downloads, shows the news, updates and restarts the service
//   npm run update -- --verify     only tells whether there is a new version and what it brings (changes nothing)
//   npm run update -- --json       the same as --verify, output for a machine (the app, an AI)
// Versions are taken only from the official repository below, whatever `origin` points to.
// Steps: 1) no custom edits in the code, 2) git fetch of the released versions, 3) news from CHANGELOG.md, 4) git merge --ff-only,
// 5) npm install if the dependencies changed, 6) self-test server.js --selftest, 7) migrations setup/migrations/<version>.mjs and the self-test
// again (a failure in 5 to 7 rolls back the code and world.json), 8) restart of the launchd service, if installed.
// An update interrupted between 4 and 7 is finished by the next run (data/update.json).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SOURCE = process.env.AGENTIC_UPDATE_SOURCE || 'https://github.com/trebatickydavid/agentic-platform.git'; // the variable is only for tests (a local repository)
const REFS = 'refs/agentic/tags/'; // released versions of the official repository, apart from your own tags
const APP = process.env.AGENTIC_ROOT ? path.resolve(process.env.AGENTIC_ROOT) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'); // AGENTIC_ROOT: testing the update from outside
const STATE = path.join(APP, 'data', 'update.json'), WORLD = path.join(APP, 'world.json'), WORLD_BACKUP = path.join(APP, 'data', 'update-world.json');
const args = process.argv.slice(2);
const JSONV = args.includes('--json');
const ONLY_VIEW = JSONV || args.includes('--verify');
const SERVICE = 'local.agentic-platform';
const git = (...a) => execFileSync('git', a, { cwd: APP, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const quietGit = (...a) => { try { return git(...a); } catch { return null; } };
const listing = (t) => { if (!JSONV) console.log(t); };
const end = (t, data = {}) => { if (JSONV) console.log(JSON.stringify({ error: t, ...data })); else console.error(`✗ ${t}`); process.exit(1); };
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

const number = (v) => String(v || '').replace(/^v/, '').split(/[.-]/).slice(0, 3).map(n => parseInt(n, 10) || 0);
const compare = (a, b) => { const x = number(a), y = number(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; };

// ---------- 1) repository and custom edits ----------
if (!fs.existsSync(path.join(APP, '.git'))) end('The city was not installed with git clone, so it cannot be updated in parts. Install it following the README (git clone) and copy world.json into the new folder.');
const edits = git('status', '--porcelain', '--untracked-files=no');
if (edits && !ONLY_VIEW) end(`You have custom edits in the city's code, the update could overwrite them:\n${edits}\nSave them (git stash), update, then bring them back (git stash pop), or ask Claude in this folder to help you with it.`);

// ---------- 2) versions ----------
try { git('fetch', '--no-tags', '--prune', '--quiet', SOURCE, `+refs/tags/v*:${REFS}v*`); } catch (e) { end('Could not download the versions (network or access to the repository): ' + String(e.stderr || e.message).trim().split('\n')[0]); }
const tags = (quietGit('for-each-ref', '--format=%(refname)', REFS) || '').split('\n').filter(Boolean).map(r => r.slice(REFS.length)).filter(v => /^v\d+\.\d+\.\d+$/.test(v)).sort(compare);
if (!tags.length) end('There is no released version on the server yet.');
let latest = tags[tags.length - 1], my = 'v' + (readJson(path.join(APP, 'package.json'))?.version || '0.0.0');
const commitOf = (rev) => git('rev-parse', '--verify', `${rev}^{commit}`);
// interrupted update: the code is already the new one, but npm install, the migrations or the self-test did not finish
let left = readJson(STATE); if (left && (!left.from || left.to !== git('rev-parse', 'HEAD'))) left = null;
const upToDate = !left && spawnSync('git', ['merge-base', '--is-ancestor', commitOf(REFS + latest), 'HEAD'], { cwd: APP }).status === 0;
if (left) { my = left.my; latest = left.latest; }

// ---------- 3) news between my version and the latest one ----------
function news() {
  const text = quietGit('show', `${commitOf(REFS + latest)}:CHANGELOG.md`) || '';
  const parts = text.split(/^(?=## )/m).filter(c => c.startsWith('## '));
  return parts.filter(c => { const v = c.match(/^## v?(\d+\.\d+\.\d+)/); return v && compare(v[1], my) > 0 && compare(v[1], latest) <= 0; }).map(c => c.trim());
}
const list = upToDate ? [] : news();
if (JSONV) { console.log(JSON.stringify({ my, latest, newVersion: !upToDate, unfinished: !!left, customEdits: !!edits, news: list }, null, 2)); process.exit(0); }
if (upToDate) { listing(`✓ You have the latest version (${my}).`); process.exit(0); }
listing(left ? `The update from ${my} to ${latest} was interrupted${ONLY_VIEW ? '' : ', finishing it'}.\n` : `New version ${latest} (you have ${my}).\n\n${list.join('\n\n') || '(no description of the news)'}\n`);
if (ONLY_VIEW) { listing(left ? 'Finish it with: npm run update' : 'Update with: npm run update'); process.exit(0); }

// ---------- 4) download only the changes ----------
const original = left ? left.from : git('rev-parse', 'HEAD');
const clean = () => { for (const f of [STATE, WORLD_BACKUP]) fs.rmSync(f, { force: true }); };
if (!left) {
  const to = commitOf(REFS + latest);
  fs.mkdirSync(path.dirname(STATE), { recursive: true });
  if (fs.existsSync(WORLD)) fs.copyFileSync(WORLD, WORLD_BACKUP);
  fs.writeFileSync(STATE, JSON.stringify({ from: original, to, my, latest, time: new Date().toISOString() }, null, 1));
  try {
    if (quietGit('symbolic-ref', '--short', 'HEAD')) git('merge', '--ff-only', '--quiet', to);
    else git('checkout', '--quiet', to);
  } catch (e) { clean(); end(`The update cannot be done as a fast-forward (do you have your own commits?): ${String(e.stderr || e.message).trim()}\nNothing changed. Ask Claude in this folder: "merge the released version ${latest} into my copy".`); }
}
listing(`Downloaded: ${git('diff', '--name-only', original, 'HEAD').split('\n').filter(Boolean).length} changed files.`);

const deps = (rev) => { try { const p = JSON.parse(git('show', `${rev}:package.json`)); return JSON.stringify([p.dependencies, p.optionalDependencies, p.engines]); } catch { return rev; } };
const install = () => spawnSync('npm', ['install', '--no-audit', '--no-fund'], { cwd: APP, stdio: 'inherit', shell: process.platform === 'win32' }).status === 0; // npm is npm.cmd on Windows, that runs only through a shell
const needsInstall = !!left || deps(original) !== deps('HEAD');
const back = (reason) => {
  git('reset', '--keep', original);
  let kept = '';
  if (fs.existsSync(WORLD_BACKUP)) { // settings changed since the update began (by a migration, or by you after an interruption) are kept aside, not lost
    if (fs.existsSync(WORLD) && !fs.readFileSync(WORLD).equals(fs.readFileSync(WORLD_BACKUP))) { const f = `world-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`; fs.copyFileSync(WORLD, path.join(APP, 'data', f)); kept = `\nThe world.json from before the rollback is kept in data/${f}.`; }
    fs.copyFileSync(WORLD_BACKUP, WORLD);
  }
  if (needsInstall) install();
  clean();
  end(`${reason}\nThe city is rolled back to ${my}.${kept} Try again later or report it in the repository.`);
};

// ---------- 5) dependencies ----------
if (needsInstall) {
  listing('Installing the dependencies (npm install)…');
  if (!install()) back('npm install failed.');
}

// ---------- 6) self-test ----------
function selftest() {
  const sk = spawnSync(process.execPath, ['server.js', '--selftest'], { cwd: APP, encoding: 'utf8', timeout: 60000 });
  if (sk.status === 0) return;
  const r = (sk.stderr || sk.stdout || '').trim().split('\n');
  back(`The new version failed the server self-test: ${(r.find(l => /Error|chyba/i.test(l)) || r.pop() || '').trim().slice(0, 200)}`);
}
selftest();

// ---------- 7) settings migrations (e.g. a new key in world.json), oldest first ----------
const MIG = path.join(APP, 'setup', 'migrations');
const migrations = fs.existsSync(MIG) ? fs.readdirSync(MIG).filter(f => /^\d+\.\d+\.\d+\.mjs$/.test(f)).map(f => f.slice(0, -4))
  .filter(v => compare(v, my) > 0 && compare(v, latest) <= 0).sort(compare) : [];
for (const v of migrations) {
  listing(`Migration ${v}…`);
  try { const m = await import(pathToFileURL(path.join(MIG, `${v}.mjs`)).href); await m.default({ root: APP, home: os.homedir(), listing }); }
  catch (e) { back(`Migration ${v} failed: ${e.message}`); }
}
if (migrations.length) selftest();
clean();

// ---------- 8) restart ----------
const uid = process.getuid?.();
const hasService = !process.env.AGENTIC_UPDATE_SOURCE && process.platform === 'darwin' && uid != null && spawnSync('launchctl', ['print', `gui/${uid}/${SERVICE}`], { stdio: 'ignore' }).status === 0;
if (hasService) {
  spawnSync('launchctl', ['kickstart', '-k', `gui/${uid}/${SERVICE}`], { stdio: 'ignore' });
  listing(`✓ Updated to ${latest}, the service restarted. Reload the page in your browser.`);
} else listing(`✓ Updated to ${latest}. Restart the server (Ctrl+C and npm start again) and reload the page.`);
