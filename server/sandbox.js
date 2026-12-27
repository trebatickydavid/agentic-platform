// sandbox.js – the Sandbox floor for Learn lessons (2026-12-03).
// A real folder ~/Agentic Platform/<Sandbox|Cvičisko> (name by the app language) with a few sample files (a short README, a script with a small
// bug and a TODO), a git repository with one commit, so the Changes panel shows what the agent changed. Created only on request (Settings › Learn
// or the live lesson), reset = the folder is deleted and created again (only when it carries the marker file, nothing else is ever deleted).
// build-world.js adds an existing sandbox as a floor of the first building (or world.json `sandbox.building`), lowest in the tower, never archived;
// agents.js gives it a cheap preset (Haiku, low effort, Ask mode) and no notes target. AGENTIC_SANDBOX_ROOT overrides the parent folder (tests).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { language } from './i18n.js';

const MARK = '.agentic-sandbox';
const NAMES = { en: 'Sandbox', sk: 'Cvičisko' };
export const SANDBOX_PRESET = { model: 'claude-haiku-5-5', effort: 'low', mode: 'default' };

const root = () => process.env.AGENTIC_SANDBOX_ROOT || path.join(os.homedir(), 'Agentic Platform');
const lang = () => (language() === 'sk' ? 'sk' : 'en');
// an existing sandbox in either language wins (switching the language does not create a second one)
export function sandboxPath() {
  const r = root();
  for (const l of [lang(), ...Object.keys(NAMES)]) { const p = path.join(r, NAMES[l]).normalize('NFC'); if (fs.existsSync(path.join(p, MARK))) return p; }
  return path.join(r, NAMES[lang()]).normalize('NFC');
}
export const isSandbox = (p) => !!p && fs.existsSync(path.join(p, MARK)) && path.dirname(p) === root();

const FILES = {
  en: {
    'README.md': `# Sandbox\n\nA safe folder for trying Agentic Platform. Nothing here matters: you can reset it any time\n(Settings › Learn › Reset the Sandbox).\n\n## What is here\n\n- \`greet.js\` – a tiny script with a bug and a TODO\n- \`shopping.md\` – a short list\n`,
    'greet.js': `// greet.js – prints a greeting\n// TODO: greet by the time of day (morning, afternoon, evening)\n\nfunction greet(name) {\n  return 'Hello, ' + nmae + '!';\n}\n\nconsole.log(greet('Alex'));\n`,
    'shopping.md': `# Shopping\n\n- milk\n- bread\n- apples\n- butter\n`,
    'CLAUDE.md': `# Sandbox (a Learn lesson)\n\nThis folder is a practice floor of Agentic Platform. Answer briefly (at most 3 sentences), do not propose a team,\nnotes or rules, do not delegate and change files only in this folder.\n`,
  },
  sk: {
    'README.md': `# Cvičisko\n\nBezpečný priečinok na skúšanie Agentic Platform. Nič tu nie je dôležité, kedykoľvek ho vrátiš do pôvodného stavu\n(Nastavenia › Učenie › Vrátiť Cvičisko).\n\n## Čo tu je\n\n- \`pozdrav.js\` – malý skript s chybou a TODO\n- \`nakup.md\` – krátky zoznam\n`,
    'pozdrav.js': `// pozdrav.js – vypíše pozdrav\n// TODO: pozdrav podľa času dňa (ráno, poobede, večer)\n\nfunction pozdrav(meno) {\n  return 'Ahoj, ' + mneo + '!';\n}\n\nconsole.log(pozdrav('Alex'));\n`,
    'nakup.md': `# Nákup\n\n- mlieko\n- chlieb\n- jablká\n- maslo\n`,
    'CLAUDE.md': `# Cvičisko (lekcia Učenia)\n\nTento priečinok je cvičné poschodie Agentic Platform. Odpovedaj stručne (najviac 3 vety), nenavrhuj tím,\npoznámky ani pravidlá, nedeleguj a súbory meň iba v tomto priečinku.\n`,
  },
};

function git(cwd, args) { return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], timeout: 10000 }).toString().trim(); }
function initGit(p) {
  try {
    git(p, ['init', '-q']);
    let who = [];
    try { git(p, ['config', 'user.name']); } catch { who = ['-c', 'user.name=Agentic Platform', '-c', 'user.email=sandbox@localhost']; } // without a git identity the commit would fail
    git(p, ['add', '-A']);
    git(p, [...who, 'commit', '-q', '-m', 'Sandbox: starting point']);
    return true;
  } catch { return false; } // without git the sandbox still works, only the Changes panel stays empty
}

export function status() {
  const p = sandboxPath(), exists = fs.existsSync(path.join(p, MARK));
  return { exists, path: p, name: path.basename(p), lang: lang(), git: exists && fs.existsSync(path.join(p, '.git')), preset: SANDBOX_PRESET };
}
export function create() {
  const p = sandboxPath();
  if (fs.existsSync(path.join(p, MARK))) return status();
  if (fs.existsSync(p) && fs.readdirSync(p).length) throw Object.assign(new Error(`${p} exists and is not a sandbox`), { code: 409 }); // a user's own folder of that name is never touched
  fs.mkdirSync(p, { recursive: true });
  const files = FILES[lang()];
  for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(p, f), text);
  fs.writeFileSync(path.join(p, MARK), 'Agentic Platform sandbox (Learn). Reset deletes this folder and creates it again.\n');
  initGit(p);
  return status();
}
export function reset() {
  const p = sandboxPath();
  if (fs.existsSync(p)) {
    if (!isSandbox(p)) throw Object.assign(new Error(`${p} is not a sandbox`), { code: 409 });
    fs.rmSync(p, { recursive: true, force: true });
  }
  return create();
}
export function remove() {
  const p = sandboxPath();
  if (isSandbox(p)) fs.rmSync(p, { recursive: true, force: true });
  return status();
}
export function action(d) {
  const a = d?.action;
  if (a === 'create') return create();
  if (a === 'reset') return reset();
  if (a === 'remove') return remove();
  throw Object.assign(new Error('unknown action'), { code: 400 });
}
