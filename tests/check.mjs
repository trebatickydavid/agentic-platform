// tests/check.mjs – automated app test without Claude: `npm run check [URL]`.
// Static code check + the app in headless Chromium (1440×900) + performance measurement. Read-only: every POST is blocked.
// Parts that do not depend on each other run at the same time (unit tests, syntax, three browser contexts), the measurement runs last and alone.
// AGENTIC_CHECK_JOBS=1 runs one child process at a time (a slow or busy computer).
// Requires a running server (default http://localhost:4747) and Chromium in ~/Library/Caches/ms-playwright.
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------- thresholds and time limits ----------
const MAX_CALLS = 1800;   // draw calls in the city (last value ~1,600)
const MAX_CPU_MS = 6;       // CPU ms per frame in the city (last value ~4 ms)
const STEP_MS = 12000;      // limit for one step in the app
const PERF_FRAMES = 60;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUTPUT = path.join(ROOT, 'tests', 'vystup');
const URL_APP = (process.argv[2] || 'http://localhost:4747').replace(/\/$/, '');
const start = Date.now();
const sec = () => ((Date.now() - start) / 1000).toFixed(1);
const CORES = availableParallelism(), JOBS = Number(process.env.AGENTIC_CHECK_JOBS) || Math.max(2, Math.min(5, Math.floor(CORES / 2)));

// one part of the report with its own rows (parts run at the same time, the report keeps their order)
function section() {
  const rows = [], write = (n, ok, note = '') => rows.push({ n, ok, note }); // { n, ok, note }
  const step = async (n, fn, limit = STEP_MS) => {
    let t;
    try {
      const v = await Promise.race([fn(), new Promise((_, rej) => (t = setTimeout(() => rej(new Error(`time limit ${limit / 1000} s`)), limit)))]);
      write(n, true, typeof v === 'string' ? v : '');
    } catch (e) { write(n, false, String(e.message || e).split('\n')[0].slice(0, 160)); } finally { clearTimeout(t); }
  };
  return { rows, write, step };
}
// child Node process without blocking the others → { status, stdout, stderr }
const node = (args, timeout = 60000) => new Promise((done) => {
  const p = spawn(process.execPath, args, { cwd: ROOT }); let stdout = '', stderr = '';
  p.stdout.setEncoding('utf8').on('data', (d) => (stdout += d)); p.stderr.setEncoding('utf8').on('data', (d) => (stderr += d));
  const t = setTimeout(() => { stderr += `\nError: time limit ${timeout / 1000} s`; p.kill('SIGKILL'); }, timeout);
  p.on('error', (e) => { clearTimeout(t); done({ status: 1, stdout, stderr: String(e.message) }); });
  p.on('close', (status) => { clearTimeout(t); done({ status, stdout, stderr }); });
});
// at most n at once, results in the order of the list
async function pool(list, fn, n = JOBS) {
  const out = new Array(list.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => { while (i < list.length) { const j = i++; out[j] = await fn(list[j], j); } }));
  return out;
}
// .js and .mjs files of a folder including subfolders (paths relative to the root); a missing folder = package without it
function scripts(dir, deep = true) {
  if (!existsSync(path.join(ROOT, dir))) return [];
  return readdirSync(path.join(ROOT, dir), { withFileTypes: true }).filter((e) => e.name !== 'node_modules').flatMap((e) => (e.isDirectory() ? (deep ? scripts(path.join(dir, e.name)) : []) : /\.m?js$/.test(e.name) ? [path.join(dir, e.name)] : [])).sort();
}

// ---------- 1. static checks ----------
async function staticParts({ write }) {
  const tmp = mkdtempSync(path.join(tmpdir(), 'mesto-check-'));
  const syntax = async (title, files) => {
    const wrong = (await pool(files, async (f) => {
      const k = path.join(tmp, f.replace(/[\\/]/g, '-') + '.mjs'); copyFileSync(path.join(ROOT, f), k);
      const r = await node(['--check', k]);
      return r.status === 0 ? null : `${f}: ${r.stderr.split('\n').find((l) => /Error/.test(l)) || 'syntax error'}`;
    })).filter(Boolean);
    write(`${title} (${files.length} files)`, !wrong.length, wrong.join('; ').slice(0, 300));
  };
  await syntax('Syntax: app', scripts('public/app'));
  if (existsSync(path.join(ROOT, 'public', 'mobile'))) await syntax('Syntax: mobile', scripts('public/mobile'));
  await syntax('Syntax: server', [...scripts('.', false), ...scripts('server')]);
  await syntax('Syntax: tests and tools', ['tests', 'scripts', 'setup', 'product'].flatMap((d) => scripts(d)));
  rmSync(tmp, { recursive: true, force: true });
  const r = await node(['server.js', '--selftest'], 30000);
  write('server.js --selftest', r.status === 0, r.status === 0 ? '' : `code ${r.status}: ${((r.stderr || r.stdout || '').trim().split('\n').pop() || '').slice(0, 140)}`);
  // unit tests of the modules' server parts (no Claude, no network, temp dirs); a missing file = package without that module, the test is skipped
  const TESTS = [['Task office', 'task-office'], ['Sandbox (Learn)', 'sandbox'], ['Today', 'today'], ['Mail', 'mail'], ['Mail v2 (pass)', 'mail-pass'], ['Library', 'library'], ['Garden', 'garden'], ['Playground', 'playground'], ['Home prompts from brain skills', 'home-skills'], ['Context guard (hook)', 'context-guard'], ['Session status (waiting-sessions mod)', 'session-status'], ['Postman', 'postman'], ['Mac sleep', 'sleep'], ['Escalation (phone push)', 'escalation'], ['Scheduler (gate)', 'scheduler'], ['Mobile gateway', 'gateway'], ['Agentic Notch (pairing, session, presence)', 'notch'], ['City lock (without Touch ID)', 'lock'], ['Server over HTTP (own copy, free port)', 'http'], ['Event streams', 'streams'], ['State on the disk (store)', 'store'], ['Daily backup and restore', 'backup'], ['Crashes of the server', 'crashes'], ['Life of a turn (fake SDK)', 'turns'], ['Copies for a batch in one repository', 'copies'], ['Moved floors, broken world.json, push ban', 'floor-moves'], ['wake_when (real process)', 'wakeups'], ['Dictation (Whisper process)', 'dictation'], ['Workflow history', 'workflow-runs'], ['Safe defaults (Ask, Chronicler off)', 'defaults'], ['Update (setup/update.mjs)', 'update'], ['Agent guards (secrets, Always allow)', 'guards'], ['Brain (activity, orphans)', 'brain'], ['Scribe and Chronicler', 'scribe'], ['Cards after a restart', 'pending-cards'], ['Quick replies', 'quick-replies'], ['Models (SDK list)', 'models'], ['Data migration', 'migrate'], ['Platform', 'platform'], ['GitHub traffic archive', 'github-traffic'], ['Instructions & memory (paths, delete)', 'memory'], ['@file menu (suggestions)', 'file-suggest'], ['Rewind (file checkpoints)', 'rewind'], ['Changes in the chat (diff review)', 'diff-review'], ['Own copy of a parallel conversation (worktree)', 'worktrees'], ['Run at a bash block (run-command)', 'run-command'], ['Live dictation', 'live-dictation'], ['Claude app sessions (app-bridge)', 'app-bridge'], ['Chronicler: Claude app sessions', 'chronicler-app'],
    // EN/SK texts are mandatory: same keys and placeholders in both languages (a missing translation stops the check)
    ['Translation (server)', 'translation'], ['Translation (app)', 'translation-app'], ['Translation (Home)', 'translation-home'], ['Translation (Home app)', 'translation-home-app'], ['Translation (Mail)', 'translation-mail'], ['Translation (mobile)', 'translation-mobile']];
  const present = TESTS.filter(([, file]) => existsSync(path.join(ROOT, 'tests', `${file}.test.mjs`)));
  const results = await pool(present, ([, file]) => node([`tests/${file}.test.mjs`])); // every test has its own temp folder and port
  present.forEach(([title], i) => { const t = results[i]; write(`${title}: unit test`, t.status === 0, t.status === 0 ? '' : ((t.stderr || t.stdout || '').trim().split('\n').find((l) => /Error|assert/i.test(l)) || 'failed').slice(0, 160)); });
  const listed = new Set(TESTS.map(([, file]) => file)), forgotten = scripts('tests', false).map((f) => path.basename(f)).filter((f) => f.endsWith('.test.mjs') && !listed.has(f.slice(0, -9)));
  write('Every test file is in the list', !forgotten.length, forgotten.join(', '));
  // public package (only in the private repository): trial bake of the working copy, warning only (WARN), does not fail the check
  if (existsSync(path.join(ROOT, 'product', 'bake.mjs'))) {
    const z = await node(['product/bake.mjs', '--selftest', '--workroom']);
    const output = ((z.stdout || '') + (z.stderr || '')).split('\n');
    const what = output.filter((l) => /^\s{2}\S.*(imports|syntax|@osobne)|^\s*✗|leak|findings|forbidden file/i.test(l)).map((l) => l.trim()).slice(0, 3).join('; ');
    write('Product: trial bake (guard, imports)', z.status === 0 ? true : 'warning', z.status === 0 ? '' : `${what || 'failed'} (detailed: node product/bake.mjs --selftest --workroom)`.slice(0, 220));
  }
}

// ---------- 2. the app in the browser ----------
// staticDone: the measurement waits until the unit tests are finished, so they do not distort it
async function app(parts, staticDone) {
  const { write } = parts.start;
  try { const r = await fetch(URL_APP + '/', { signal: AbortSignal.timeout(4000) }); if (!r.ok) throw new Error('HTTP ' + r.status); }
  catch (e) { write('Server running', false, `${URL_APP} not responding (${e.message}). Start it: npm start`); return; }
  write('Server running', true, URL_APP);

  let browser;
  try { browser = await chromium.launch({ headless: true, args: ['--use-angle=metal', '--enable-gpu-rasterization', '--ignore-gpu-blocklist'] }); }
  catch (e) { write('Chromium', false, 'failed to start: ' + String(e.message).split('\n')[0] + ' (try: npx playwright-core install chromium)'); return; }
  // city lock (lock.js): test key from data/test-key, the server accepts it only for GET
  let keySelftest = ''; try { keySelftest = readFileSync(process.env.AGENTIC_TEST_KEY_FILE || path.join(ROOT, 'data', 'test-key'), 'utf8').trim(); } catch {} // AGENTIC_TEST_KEY_FILE: key from another directory (git worktree)
  const allPosts = [], allErrors = [];

  // one browser context = a new visitor with its own localStorage; original: the Original city instead of Layers
  async function visitor({ step }, original = false) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1.5 });
    const errors = [], error = (text) => { errors.push(text); allErrors.push(text); };
    const absent = (u) => { try { const p = new URL(u).pathname.replace(/^\/preview/, ''); return /^\/app\/[\w-]+\.js$/.test(p) && !existsSync(path.join(ROOT, 'public', p)); } catch { return false; } }; // the package without a module: the demo asks for its file and gets 404
    await ctx.addInitScript((v) => { try { localStorage.setItem('agentic-original-city', v); } catch {} }, original ? '1' : '0');
    // read-only: every POST (also PUT/DELETE/PATCH) is dropped and recorded
    await ctx.route('**/*', (route) => { const m = route.request().method(); if (m !== 'GET' && m !== 'HEAD' && !(m === 'POST' && new URL(route.request().url()).pathname === '/api/presence')) { // /api/presence = heartbeat "the City is on screen" (presence.js), writes nothing to disk
    allPosts.push(`${m} ${new URL(route.request().url()).pathname}`); return route.abort(); } return keySelftest && route.request().url().startsWith(new URL(URL_APP).origin + '/') ? route.continue({ headers: { ...route.request().headers(), 'x-city-key': keySelftest } }) : route.continue(); });
    const page = await ctx.newPage();
    page.on('console', (m) => { if (m.type() === 'error' && !/favicon/i.test(m.text() + (m.location()?.url || '')) && !absent(m.location()?.url)) error(m.text().slice(0, 140)); });
    page.on('pageerror', (e) => error('exception: ' + String(e.message).slice(0, 140)));
    page.on('response', (r) => { if (r.status() >= 400 && !/favicon/i.test(r.url()) && !absent(r.url())) error(`HTTP ${r.status()} ${new URL(r.url()).pathname}`); });

    const view = () => page.evaluate(() => document.body?.dataset.view);
    const pending = (fn, arg) => page.waitForFunction(fn, arg, { timeout: STEP_MS - 1500 });
    // the app really draws; a new visitor with another language than the server reloads once by itself (i18n.js initLanguage)
    const drawn = () => pending(() => document.body?.dataset.view === 'city' && !sessionStorage.getItem('city-language-reload') && window.__perf?.info().render.calls > 0);

    // 2026-11-21 (code audit): both cities before the Original city is split into a separate package. A round = city, floor, Home interior and back.
    // Scenes are called through the app modules (as above), the scene kind is verified by state.js: Layers have active.layers === true.
    const scene = () => page.evaluate(async () => { const { active } = await import(new URL('app/state.js', document.baseURI).href); return { kind: active?.kind, layers: !!active?.layers }; });
    const hasHome = () => page.evaluate(async () => !!(await import(new URL('app/modules.js', document.baseURI).href)).M.home); // Home module loaded (modules.js)
    const backToCity = async () => { for (let i = 0; i < 3 && (await view()) !== 'city'; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(900); } await pending(() => document.body?.dataset.view === 'city'); };
    const roundCity = async (file) => {
      await page.goto(URL_APP + '/?perf&time=13:00', { waitUntil: 'load' });
      await drawn();
      await page.waitForTimeout(1200);
      let s = await scene();
      if (s.kind !== 'city' || s.layers === original) throw new Error(`city: expected ${original ? 'Original' : 'Layers'}, got ${JSON.stringify(s)}`);
      await page.screenshot({ path: path.join(OUTPUT, `${file}-mesto.png`) });
      await page.evaluate(async () => { const { WORLD } = await import(new URL('app/world.js', document.baseURI).href); const { enterFloor } = await import(new URL('app/navigation.js', document.baseURI).href); enterFloor([...WORLD.floors.keys()][0]); });
      await pending(() => document.body?.dataset.view === 'floor');
      await page.waitForTimeout(1000);
      s = await scene();
      if (s.kind !== 'floor' || s.layers === original) throw new Error(`floor: ${JSON.stringify(s)}`);
      await backToCity();
      if (!(await hasHome())) return 'city and floor and back (Home module is off, interior skipped)';
      await page.evaluate(async () => { const { enterInterior } = await import(new URL('app/navigation.js', document.baseURI).href); await enterInterior('house'); });
      await pending(() => document.body?.dataset.view === 'floor');
      await page.waitForTimeout(1000);
      s = await scene();
      if (s.kind !== 'interior' || s.layers === original) throw new Error(`Home interior: ${JSON.stringify(s)}`);
      await page.screenshot({ path: path.join(OUTPUT, `${file}-domov.png`) });
      await backToCity();
      return 'city, floor, Home interior (My house) and back';
    };
    // Core without modules (?withoutModules): the modules.js loader turns them all off even if the server sends them enabled. The app must run without the Home district, its button,
    // the Scheduled tasks settings and without console errors; the #domov:… address returns it to the city. Verified in Layers and in the Original city.
    const roundWithoutModules = async () => {
      const ago = errors.length, called = new Set(), watch = (r) => { const m = new URL(r.url()).pathname.match(/\/api\/(today|home|tower|mail|sorting|tasks|library|garden|playground)(\/|$)/); if (m) called.add(m[1]); };
      page.on('request', watch); // without modules the app must not call module URLs (the server would return 404)
      await page.goto(URL_APP + '/?withoutModules&perf&time=13:00#home:house', { waitUntil: 'load' }); // a different parameter so the page really reloads (a difference only in #hash does not reload it)
      await drawn();
      await page.waitForTimeout(1500);
      const st = await page.evaluate(async () => {
        const { M } = await import(new URL('app/modules.js', document.baseURI).href), { HOME_BUILDINGS } = await import(new URL('app/demo-data.js', document.baseURI).href);
        const { active } = await import(new URL('app/state.js', document.baseURI).href);
        const tl = document.querySelector('#district button[data-r="home"]');
        return { home: !!M.home, mail: !!M.mail, buildings: HOME_BUILDINGS.length, button: !!tl && !tl.hidden, kind: active?.kind, layers: !!active?.layers };
      });
      if (st.home || st.mail || st.buildings || st.button) throw new Error(`modules are not off: ${JSON.stringify(st)}`);
      if (st.kind !== 'city' || st.layers === original) throw new Error(`scene: ${JSON.stringify(st)}`);
      await page.screenshot({ path: path.join(OUTPUT, `bez-modulov-${original ? 'original' : 'layers'}.png`) });
      await page.evaluate(async () => { const { WORLD } = await import(new URL('app/world.js', document.baseURI).href); const { enterFloor } = await import(new URL('app/navigation.js', document.baseURI).href); enterFloor([...WORLD.floors.keys()][0]); });
      await pending(() => document.body?.dataset.view === 'floor');
      await page.waitForTimeout(800);
      await backToCity();
      await page.click('#district button[data-r="work"]'); await page.waitForTimeout(600);
      await page.click('#district button[data-r="city"]'); await page.waitForTimeout(400);
      await page.keyboard.press('Meta+,'); await pending(() => document.getElementById('nsWindow')?.classList.contains('on'));
      const category = await page.evaluate(() => [...document.querySelectorAll('#nsWindow [data-nskat]')].map((b) => b.dataset.nskat));
      if (category.includes('scheduled')) throw new Error('Settings show Scheduled tasks without the Home module');
      await page.keyboard.press('Escape'); await page.waitForTimeout(300);
      await page.click('#workroomBtn'); await pending(() => document.body?.classList.contains('workroom')); await page.waitForTimeout(1200);
      const house = await page.evaluate(() => !!document.querySelector('.pr-bld.home, [data-pa="module"]'));
      if (house) throw new Error('Workroom shows Home without the module');
      for (let i = 0; i < 3 && (await page.evaluate(() => document.body?.classList.contains('workroom'))); i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(700); } // Esc = back to the city
      await pending(() => !document.body?.classList.contains('workroom'));
      page.off('request', watch);
      if (called.size) throw new Error(`appka bez modulov volala: ${[...called].join(', ')}`);
      if (errors.length > ago) throw new Error(`${errors.length - ago}× ${errors[ago]}`);
      return 'city, floor, Work, Settings and Workroom without Home, no module API calls';
    };
    // A new user without a Brain (world.json without `brain`) and with a single project: only their building stands in the city, no sample Brain with invented notes
    const roundWithoutBrain = async () => {
      const ago = errors.length, own = (u) => u.pathname.endsWith('/api/world');
      await page.route(own, async (route) => {
        const r = await route.fetch({ headers: { ...route.request().headers(), ...(keySelftest ? { 'x-city-key': keySelftest } : {}) } }), d = await r.json();
        const b = d.buildings.find((x) => x.floors.length);
        await route.fulfill({ response: r, json: { ...d, brain: null, controlCenter: null, home: [], modules: { home: false, mail: false, mobile: false }, buildings: [{ ...b, floors: b.floors.slice(0, 1) }] } });
      });
      await page.goto(URL_APP + '/?perf&time=13:00&noBrain', { waitUntil: 'load' });
      await drawn();
      await page.waitForTimeout(1500);
      const st = await page.evaluate(async () => {
        const imp = (f) => import(new URL(`app/${f}.js`, document.baseURI).href), { WORLD } = await imp('world'), { SOURCE } = await imp('source');
        return { mode: SOURCE.mode, brain: SOURCE.brain, floors: WORLD.floors.size, floor: WORLD.floors.has('Second Brain'), card: getComputedStyle(document.getElementById('brainCard')).display, label: [...document.querySelectorAll('.vrLabel, .brainTag')].some((e) => /\b657\b|^Brain$|^Mozog$/.test(e.textContent.trim()) && e.offsetParent) };
      });
      if (st.mode !== 'isReal' || st.brain || st.floors !== 1 || st.floor || st.card !== 'none' || st.label) throw new Error(`Brain is still there: ${JSON.stringify(st)}`);
      await page.keyboard.press('g'); await page.waitForTimeout(300); // the key of the Brain does nothing
      await page.screenshot({ path: path.join(OUTPUT, `bez-mozgu-${original ? 'original' : 'layers'}.png`) });
      await page.evaluate(async () => { const { WORLD } = await import(new URL('app/world.js', document.baseURI).href); const { enterFloor } = await import(new URL('app/navigation.js', document.baseURI).href); enterFloor([...WORLD.floors.keys()][0]); });
      await pending(() => document.body?.dataset.view === 'floor'); await page.waitForTimeout(1000);
      await page.screenshot({ path: path.join(OUTPUT, `bez-mozgu-${original ? 'original' : 'layers'}-poschodie.png`) });
      await backToCity();
      await page.unroute(own);
      if (errors.length > ago) throw new Error(`${errors.length - ago}× ${errors[ago]}`);
      return 'one building, no Brain in the city, on the floor and in the Overview';
    };
    return { ctx, page, step, errors, view, pending, drawn, roundCity, roundWithoutModules, roundWithoutBrain, basic: async () => {
    await step('App loads without console errors', async () => {
      await page.goto(URL_APP + '/?perf&time=13:00', { waitUntil: 'load' });
      await drawn();
      await page.waitForTimeout(1500);
      if (errors.length) throw new Error(`${errors.length}× ${errors[0]}`);
    });
    const mode = await page.evaluate(() => document.getElementById('mode')?.textContent?.trim() || '?').catch(() => '?');

    await step('City view (first render)', async () => {
      await page.screenshot({ path: path.join(OUTPUT, 'mesto.png') });
      return `mode: ${mode}`;
    });

    await step('Work view', async () => {
      await page.click('#district button[data-r="work"]');
      await pending(() => document.querySelector('#district button[data-r="work"]').classList.contains('on'));
      await page.waitForTimeout(800);
      if ((await view()) !== 'city') throw new Error('view is not the city');
    });

    await step('Enter a floor and back (Esc)', async () => {
      await page.click('#district button[data-r="city"]');
      await page.waitForTimeout(500);
      // ES modules have a single instance, an import from the browser returns the same functions as the app (a click on a 3D building cannot be hit reliably in headless)
      await page.evaluate(async () => { const { WORLD } = await import(new URL('app/world.js', document.baseURI).href); const { enterFloor } = await import(new URL('app/navigation.js', document.baseURI).href); enterFloor([...WORLD.floors.keys()][0]); });
      await pending(() => document.body?.dataset.view === 'floor');
      await page.waitForTimeout(1200);
      await page.screenshot({ path: path.join(OUTPUT, 'poschodie.png') });
      // Esc may first close the thread/agent selection, hence up to 3 presses
      for (let i = 0; i < 3 && (await view()) !== 'city'; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(900); }
      await pending(() => document.body?.dataset.view === 'city');
    }, 20000);

    await step('City overview (panel)', async () => {
      await page.click('#district button[data-r="city"]');
      await pending(() => /Prehľad|Overview/.test(document.getElementById('content')?.textContent || ''));
    });

    await step('Switch demo / real and back', async () => {
      const was = await page.evaluate(() => document.getElementById('mode').textContent.trim());
      await page.evaluate(() => document.getElementById('mode').click()); /* 2026-11-20: the button is in the Settings window, not in the ⋯ menu */ await page.waitForTimeout(1500);
      await pending(() => document.body?.dataset.view === 'city');
      const po = await page.evaluate(() => document.getElementById('mode').textContent.trim());
      await page.evaluate(() => document.getElementById('mode').click()); /* 2026-11-20: the button is in the Settings window, not in the ⋯ menu */ await page.waitForTimeout(1500);
      await pending(() => document.body?.dataset.view === 'city');
      return `${was} → ${po} → ${was}`;
    }, 20000);
    }, performance: () => step(`Performance (city, ${PERF_FRAMES} frames)`, async () => { // a fresh page so nothing from the clicking interferes (fixed time 13:00)
      await page.goto(URL_APP + '/?perf&time=13:00', { waitUntil: 'load' });
      await drawn();
      await page.waitForTimeout(2500);
      const test = (n) => page.evaluate((k) => window.__perf.test(k, true), n);
      await test(10); // shader warm-up
      let best = null;
      for (let i = 0; i < 3; i++) { const t = await test(PERF_FRAMES); if (!best || t.cpuMs < best.cpuMs) best = t; }
      const t = best, wrong = [];
      if (t.calls > MAX_CALLS) wrong.push(`calls ${t.calls} > ${MAX_CALLS}`);
      if (t.cpuMs > MAX_CPU_MS) wrong.push(`CPU ${t.cpuMs} ms > ${MAX_CPU_MS} ms`);
      const sum = `calls ${t.calls}, CPU ${t.cpuMs} ms, triangles ${Math.round(t.triangles / 1000)}k, geometries ${t.geometries}, textures ${t.textures}`;
      if (wrong.length) throw new Error(wrong.join(', ') + ` (${sum})`);
      return sum;
    }, 45000) };
  }

  try {
    const groups = [
      async () => { const v = await visitor(parts.basic); await v.basic(); await v.ctx.close(); },
      async () => { const v = await visitor(parts.layers); await v.step('Layers: round with Home interior', () => v.roundCity('layers'), 30000); await v.step('Core without modules: Layers', v.roundWithoutModules, 30000); await v.step('Without a Brain: Layers', v.roundWithoutBrain, 30000); await v.ctx.close(); },
      async () => { const v = await visitor(parts.original, true); await v.step('Original city: round with Home interior', () => v.roundCity('original'), 40000); await v.step('Core without modules: Original city', v.roundWithoutModules, 30000); await v.step('Without a Brain: Original city', v.roundWithoutBrain, 30000); await v.ctx.close(); },
    ];
    if (CORES >= 8 && JOBS > 1) await Promise.all(groups.map((g) => g())); else for (const g of groups) await g();
    await staticDone;
    const v = await visitor(parts.end); await v.performance(); await v.ctx.close();
    parts.end.write('Read-only: no POST / writes to the server', allPosts.length === 0, allPosts.length ? `blocked: ${[...new Set(allPosts)].join(', ')}` : '');
    parts.end.write('Console and network without errors during the whole test', allErrors.length === 0, allErrors.length ? `${allErrors.length}×: ${[...new Set(allErrors)].slice(0, 3).join(' | ')}` : '');
  } finally { await browser.close(); }
}

// ---------- output ----------
mkdirSync(OUTPUT, { recursive: true });
const code = section(), parts = { start: section(), basic: section(), layers: section(), original: section(), end: section() };
const unexpected = (s) => (e) => s.write('Unexpected test error', false, String(e.stack || e).split('\n').slice(0, 2).join(' '));
const staticDone = staticParts(code).catch(unexpected(code));
await Promise.all([staticDone, app(parts, staticDone).catch(unexpected(parts.end))]);
const rows = [code, ...Object.values(parts)].flatMap((s) => s.rows);
const width = Math.max(...rows.map((r) => r.n.length));
console.log(`\nAgentic Platform: automated test (${URL_APP})\n${'─'.repeat(width + 12)}`);
for (const r of rows) console.log(`${r.ok === 'warning' ? 'WARN  ' : r.ok ? 'OK    ' : 'FAIL  '} ${r.n.padEnd(width)}${r.note ? '  ' + r.note : ''}`);
const wrong = rows.filter((r) => !r.ok).length; // 'warning' is a warning, not a failure
console.log(`${'─'.repeat(width + 12)}\n${wrong ? `FAIL: ${wrong} of ${rows.length} checks failed` : `OK: ${rows.length} checks passed`} · ${sec()} s · screenshot: tests/vystup/mesto.png\n`);
process.exit(wrong ? 1 : 0);
