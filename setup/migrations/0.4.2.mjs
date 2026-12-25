// 0.4.2: the project moved to another GitHub account in December 2026. GitHub redirects the old address only until somebody takes the old account name,
// so a clone whose `origin` still points there could one day download foreign code. Rewrites only that address, forks and other remotes stay as they are.
// Safe to run more than once. (From 0.4.2 on, npm run update downloads from the official address whatever `origin` says.)
import { execFileSync } from 'node:child_process';

export default async function ({ root, listing }) {
  const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  let url; try { url = git('remote', 'get-url', 'origin'); } catch { return; } // no origin
  const now = url.replace(/(github\.com[:/])DejviDes\/agentic-platform(\.git)?$/i, '$1trebatickydavid/agentic-platform.git');
  if (now === url) return;
  git('remote', 'set-url', 'origin', now);
  listing(`The repository address (origin) is now ${now}.`);
}
