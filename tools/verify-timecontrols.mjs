/* PhysiX Academy - time controls verification: Play / Pause / Step / Reset.
 *
 * These tests exist because the failure modes are subtle and invisible in a
 * screenshot. A duplicated rAF loop still looks perfect; it just makes the
 * simulation run twice as fast. A Step that double-integrates still looks
 * plausible. Only the numbers catch them.
 *
 * The simulations now run on the Workstation transport (js/sim-ui.js:
 * .ws-transport with play/pause, step, reset and speed controls). The old
 * .sim-time bar from js/sim-controls.js is no longer rendered by any sim, so
 * the browser half of this file drives the Workstation instead. The probe
 * substitute is the graph engine's own data - series expose their last sample
 * (x = simulation time) and sampleCount() - which is a claim about the
 * simulation's output, not a DOM shadow.
 *
 * Run:  node tools/verify-timecontrols.mjs [baseUrl]
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/* Playwright is resolved the same way the existing suites resolve it: local
   node_modules first, then the global install. Same fallback, same reason. */
function loadPlaywright() {
  try {
    return createRequire(import.meta.url)('playwright');
  } catch {
    return createRequire(path.join(process.env.APPDATA + '\\npm\\node_modules', 'noop.js'))(
      'playwright'
    );
  }
}
const { chromium } = loadPlaywright();

const BASE = process.argv[2] || 'http://localhost:4173';
const results = [];
const ok = (n, c, extra) => results.push({ n, pass: !!c, extra });

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errors = [];
/* Vercel injects two analytics scripts that 404 outside Vercel. They are not part
   of this codebase and failing on them would make the suite unrunnable locally,
   so they are filtered rather than reported. */
const benign = (t) => /_vercel\/(insights|speed-insights)/.test(t);
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => {
  if (m.type() !== 'error') return;
  /* The console text for a failed request is the generic
     "Failed to load resource: ... 404" with no URL in it, so the URL has to come
     from the message location - filtering on the text alone does not work. */
  const url = (m.location() && m.location().url) || '';
  if (!benign(url) && !benign(m.text())) errors.push(`${m.text()} <${url}>`);
});

/* ---------- pure helpers, read straight from the source ---------- */
const src = (await import('node:fs')).readFileSync('js/sim-controls.js', 'utf8');
const pure = {
  fixedDt: /const FIXED_DT = 1 \/ 60;/.test(src),
  maxSub: /MAX_SUBSTEPS_PER_FRAME = 10/.test(src),
  hidden: /document\.hidden/.test(src),
  windowExport: /window\.PhysixTimeControls/.test(src),
  clearsAcc: /acc = 0/.test(src),
  noNewLoopInPlay: !/function play\(\)\s*\{\s*requestAnimationFrame/.test(src)
};
ok('module: FIXED_DT is exactly 1/60 s', pure.fixedDt);
ok('module: sub-steps per frame are capped', pure.maxSub);
ok('module: preserves the hidden-tab guard', pure.hidden);
ok('module: exposes window.PhysixTimeControls', pure.windowExport);
ok('module: pause/resume clears the accumulator', pure.clearsAcc);
ok('module: Play does NOT start a new rAF loop', pure.noNewLoopInPlay);

/* ---------- helper: open a simulation on the Workstation ---------- */
/* Declared graph-widget counts per sim (each descriptor in the sim's
   `graphs: [...]` spec becomes one .pgraph with its own canvas). */
const SIMS = [
  { id: 'projectile', graphs: 2 },
  { id: 'shm', graphs: 2 },
  { id: 'kin1d', graphs: 1 }
];

async function openSim(hash) {
  await page.goto(`${BASE}/#/${hash}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.ws-transport', { timeout: 20000 });
  await page.waitForTimeout(600);
  return page.evaluate(() => {
    const bar = document.querySelector('.ws-transport');
    const play = bar.querySelector('.ws-tplay');
    const step = [...bar.querySelectorAll('button')].find((b) =>
      /^Step/.test(b.getAttribute('aria-label') || '')
    );
    const reset = [...bar.querySelectorAll('button')].find(
      (b) => (b.getAttribute('aria-label') || '') === 'Reset'
    );
    return {
      barCount: document.querySelectorAll('.ws-transport').length,
      playAria: play.getAttribute('aria-label'),
      stepAria: step && step.getAttribute('aria-label'),
      resetAria: reset && reset.getAttribute('aria-label'),
      speed: !!bar.querySelector('select.ws-speed')
    };
  });
}

/* Probe substitute: the simulation's own time (last graph sample x) and the
   graph's own sample count, summed over every graph on the page. No graph yet
   reads as t = 0 with 0 samples. */
const probe = () =>
  page.evaluate(() => {
    const gs = (window.PhysixGraph && window.PhysixGraph.graphs.all) || [];
    const times = [];
    let samples = 0;
    for (const g of gs) {
      samples += g.sampleCount();
      for (const s of g.series) if (s.last && typeof s.last.x === 'number') times.push(s.last.x);
    }
    return { t: times.length ? Math.max(...times) : 0, samples, graphs: gs.length };
  });

/* ---------------- Projectile Motion ---------------- */
{
  const h = await openSim('sims/projectile');
  ok('projectile: transport bar present', h.barCount === 1, `count=${h.barCount}`);
  ok(
    'projectile: Play/Pause toggle reads "Pause" while running',
    h.playAria === 'Pause',
    h.playAria
  );
  ok('projectile: Step control present', /^Step/.test(h.stepAria || ''), h.stepAria);
  ok('projectile: Reset control present', h.resetAria === 'Reset', h.resetAria);
  ok('projectile: speed selector present', h.speed);

  /* pause freezes time and sampling */
  await page.click('.ws-tplay');
  const p1 = await probe();
  await page.waitForTimeout(500);
  const p2 = await probe();
  ok(
    'projectile: pause freezes time',
    p1.t === p2.t,
    `t ${p1.t?.toFixed(3)} -> ${p2.t?.toFixed(3)}`
  );
  ok(
    'projectile: pause stops graph sampling',
    p1.samples === p2.samples,
    `${p1.samples} -> ${p2.samples}`
  );
  const pausedAria = await page.getAttribute('.ws-tplay', 'aria-label');
  ok('projectile: paused state announced', pausedAria === 'Play', pausedAria);

  /* step advances exactly one fixed sub-step */
  const b = await probe();
  await page.click('.ws-transport button[aria-label^="Step"]');
  const a = await probe();
  ok(
    'projectile: step advances one sub-step',
    Math.abs(a.t - b.t - 1 / 60) < 1e-6,
    `dt=${(a.t - b.t).toFixed(6)}`
  );
  ok('projectile: step adds samples', a.samples > b.samples, `${b.samples} -> ${a.samples}`);

  /* resume: time grows again */
  await page.click('.ws-tplay');
  const r1 = await probe();
  await page.waitForTimeout(500);
  const r2 = await probe();
  ok(
    'projectile: resume continues time',
    r2.t > r1.t,
    `t ${r1.t?.toFixed(3)} -> ${r2.t?.toFixed(3)}`
  );

  /* reset: time back to zero and graphs cleared. reset() deliberately
     resumes playback, so a few frames may land between the click and this
     read - assert "cleared", not "exactly zero". */
  await page.click('.ws-transport button[aria-label="Reset"]');
  const z = await probe();
  ok('projectile: reset restores t = 0', z.t < 0.1, `t=${z.t?.toFixed(3)}`);
  ok('projectile: reset clears the graphs', z.samples < 10, `samples=${z.samples}`);
}

/* ---------------- SHM + Kinematics 1D ---------------- */
for (const sim of SIMS.slice(1)) {
  const h = await openSim(`sims/${sim.id}`);
  ok(`${sim.id}: transport bar present`, h.barCount === 1, `count=${h.barCount}`);
  await page.click('.ws-tplay');
  const s1 = await probe();
  await page.waitForTimeout(500);
  const s2 = await probe();
  ok(`${sim.id}: pause freezes time`, s1 && s2 && s1.t === s2.t, `t ${s1?.t} -> ${s2?.t}`);
  ok(
    `${sim.id}: pause stops graph sampling`,
    s1 && s2 && s1.samples === s2.samples,
    `${s1?.samples} -> ${s2?.samples}`
  );
  const b = await probe();
  await page.click('.ws-transport button[aria-label^="Step"]');
  const a = await probe();
  ok(
    `${sim.id}: step advances one sub-step`,
    Math.abs(a.t - b.t - 1 / 60) < 1e-6,
    `dt=${(a.t - b.t).toFixed(6)}`
  );
  await page.click('.ws-transport button[aria-label="Reset"]');
  const r = await probe();
  ok(`${sim.id}: reset restores t = 0`, r.t < 0.1, `t=${r.t?.toFixed(3)}`);
}

/* ---------------- lifecycle: unmount / remount ---------------- */
{
  await openSim('sims/projectile');
  await page.waitForTimeout(600);
  const first = await page.evaluate(() => ({
    simCanvas: document.querySelectorAll('.sim-canvas-wrap canvas').length,
    graphs: document.querySelectorAll('.pgraph').length
  }));
  await page.goto(`${BASE}/#/formulas`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(600);
  const gone = await page.evaluate(() => ({
    simCanvas: document.querySelectorAll('.sim-canvas-wrap canvas').length,
    bars: document.querySelectorAll('.ws-transport').length,
    graphs: document.querySelectorAll('.pgraph').length
  }));
  ok(
    'lifecycle: no canvas left behind after navigating away',
    gone.simCanvas === 0,
    `canvases=${gone.simCanvas}`
  );
  ok('lifecycle: no transport bar left behind', gone.bars === 0, `bars=${gone.bars}`);
  ok('lifecycle: no graph left behind', gone.graphs === 0, `graphs=${gone.graphs}`);

  await openSim('sims/projectile');
  await page.waitForTimeout(800);
  const second = await page.evaluate(() => ({
    simCanvas: document.querySelectorAll('.sim-canvas-wrap canvas').length,
    bars: document.querySelectorAll('.ws-transport').length,
    graphs: document.querySelectorAll('.pgraph').length
  }));
  ok(
    'lifecycle: remount recreates the same simulation canvas count',
    second.simCanvas === first.simCanvas,
    `canvases=${second.simCanvas} (first mount ${first.simCanvas})`
  );
  ok(
    'lifecycle: remount creates exactly ONE transport bar',
    second.bars === 1,
    `bars=${second.bars}`
  );
  ok(
    'lifecycle: remount recreates the declared graphs',
    second.graphs === 2 && second.graphs === first.graphs,
    `graphs=${second.graphs} (first mount ${first.graphs})`
  );

  /* If a stale loop survived, the sim would run at double rate after remount. */
  const a = await probe();
  await page.waitForTimeout(1000);
  const b = await probe();
  const adv = b.t - a.t;
  ok(
    'lifecycle: remount has ONE loop (no duplicate rate)',
    adv > 0.6 && adv < 1.5,
    `1s wall -> ${adv.toFixed(3)}s sim`
  );
}

/* ---------------- 390px mobile ---------------- */
{
  const m = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true
  });
  await m.goto(`${BASE}/#/sims/projectile`, { waitUntil: 'domcontentloaded' });
  await m.waitForSelector('.ws-transport', { timeout: 20000 });
  await m.waitForTimeout(600);
  const r = await m.evaluate(() => {
    const doc = document.documentElement;
    const bar = document.querySelector('.ws-transport');
    const small = [...bar.querySelectorAll('button')]
      .filter((b) => {
        const r = b.getBoundingClientRect();
        /* WCAG 2.5.8 (AA) target minimum is 24x24 CSS px. */
        return r.height < 24 || r.width < 24;
      })
      .map(
        (b) =>
          (b.getAttribute('aria-label') || b.textContent.trim()) +
          ` ${Math.round(b.getBoundingClientRect().width)}x${Math.round(b.getBoundingClientRect().height)}`
      );
    return { overflowX: doc.scrollWidth - doc.clientWidth, small };
  });
  ok('mobile 390px: no horizontal overflow', r.overflowX <= 0, `overflow=${r.overflowX}px`);
  ok(
    'mobile 390px: transport buttons are usable touch targets',
    r.small.length === 0,
    r.small.join(', ') || 'all ok'
  );
  await m.close();
}

ok('no uncaught page errors', errors.length === 0, errors.slice(0, 2).join(' | '));

await browser.close();

const pass = results.filter((r) => r.pass).length;
for (const r of results) {
  if (!r.pass) console.log(`  FAIL  ${r.n}${r.extra ? '  [' + r.extra + ']' : ''}`);
}
console.log(`\ntime controls  ${pass}/${results.length} ok`);
process.exit(pass === results.length ? 0 : 1);
