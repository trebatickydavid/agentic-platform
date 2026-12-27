#!/usr/bin/env node
// Restores the City's state (conversations, messages, permissions, settings of the schedulers) from a daily backup made by server/backup.js.
//   npm run restore                    lists what can be restored
//   npm run restore -- <YYYY-MM-DD>    puts that day back
// Refuses while the server runs: it holds the state in memory and would write it over the restored files. The state from before the restore is kept
// in data/backups/before-restore-<time>/ and can be restored the same way.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { backups, restore, serverRunning } from '../server/backup.js';
import { loadSetting } from '../server/build-world.js';
import { t } from '../server/i18n.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url))), DATA = path.join(ROOT, 'data');
loadSetting(path.join(ROOT, 'world.json')); // the language of the texts
const say = (x) => console.log(x), fail = (x) => { console.error(x); process.exit(1); };
const name = process.argv.slice(2).find((x) => !x.startsWith('-')), list = backups(DATA);
const rows = () => (list.length ? [t('server.restore.list'), ...list.map((b) => t('server.restore.row', { name: b.name, files: b.files })), t('server.restore.usage', { name: list[0].name })].join('\n') : t('server.restore.none'));
if (!name) { say(rows()); process.exit(0); }
if (!list.some((b) => b.name === name)) fail(`${t('server.restore.unknown', { name })}\n${rows()}`);

// macOS: the launchd service of this very folder. A loaded one starts the server again at any moment, also when it is just between two attempts of a crash loop
const agents = path.join(os.homedir(), 'Library', 'LaunchAgents'), uid = process.getuid?.(); let plist = null;
if (process.platform === 'darwin') try { plist = fs.readdirSync(agents).find((f) => /(?:^|\.)(?:mesto-agentov|agentic-platform)\.plist$/.test(f) && fs.readFileSync(path.join(agents, f), 'utf8').includes(ROOT + '/')); } catch {}
const loaded = plist && spawnSync('launchctl', ['print', `gui/${uid}/${plist.slice(0, -6)}`], { stdio: 'ignore' }).status === 0;
const where = await serverRunning(DATA, Number(process.env.PORT || 4747)) || (loaded ? `launchd ${plist.slice(0, -6)}` : null);
if (where) {
  fail(`${t('server.restore.running', { where })}\n${plist ? t('server.restore.stopService', { stop: `launchctl bootout gui/${uid}/${plist.slice(0, -6)}`, start: `launchctl bootstrap gui/${uid} ${path.join(agents, plist)}` }) : t('server.restore.stopHand')}`);
}
try {
  const r = restore({ data: DATA, name });
  say(t('server.restore.done', { files: r.files, name, aside: r.aside }));
  if (r.skipped.length) say(t('server.restore.skipped', { list: r.skipped.join(', ') }));
} catch (e) { fail(e.code === 'DAMAGED' ? t('server.restore.damaged', { name }) : e.message); }
