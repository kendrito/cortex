// Shared helpers of the parity probes (MASTER-PLAN C.2 item 3). Run with Node 22 from any folder:
//   node <this folder>/<probe>.cjs --target=mockup|harness [--out=<dir>] [probe options]
// Targets: `mockup` is design/final/mockup.html; `harness` is the built stand-alone harness
// (integrations/aidlc/.cache/dev/index.html, built by `node scripts/build-dev.mjs`). Both run from file://
// in headless Edge through the web app's playwright, scrollbars shown as in the rig (see `launch`); nothing
// here reaches the network.
'use strict';
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');

const WORK = path.resolve(__dirname, '..', '..');
const CORTEX = path.join(WORK, 'cortex');
const PLAYWRIGHT = process.env.AIDLC_PLAYWRIGHT || path.join(CORTEX, 'apps', 'web', 'node_modules', 'playwright');
const FILES = {
  mockup: path.join(WORK, 'cortex-next', 'design', 'final', 'mockup.html'),
  harness: path.join(CORTEX, 'integrations', 'aidlc', '.cache', 'dev', 'index.html'),
  // the same harness with the profiling React DOM (`node scripts/build-dev.mjs --profiling`): burst.cjs only
  'harness-prof': path.join(CORTEX, 'integrations', 'aidlc', '.cache', 'dev-prof', 'index.html'),
};

function args() {
  const out = { _: [] };
  for (const a of process.argv.slice(2)) { const m = /^--([^=]+)(?:=(.*))?$/u.exec(a); if (m) out[m[1]] = m[2] === undefined ? true : m[2]; else out._.push(a); }
  out.target = out.target || 'mockup';
  if (!FILES[out.target]) { console.error(`unknown --target=${out.target} (mockup or harness)`); process.exit(2); }
  if (!fs.existsSync(FILES[out.target])) { console.error(`${FILES[out.target]} is missing${out.target === 'harness' ? ': run node scripts/build-dev.mjs in integrations/aidlc first' : out.target === 'harness-prof' ? ': run node scripts/build-dev.mjs --profiling in integrations/aidlc first' : ''}`); process.exit(2); }
  out.outDir = path.resolve(out.out || path.join(__dirname, 'out', out.target));
  return out;
}

// The pane in the harness keeps the mockup's markup with prefixed names (requests/A04.md): every class
// `x` of the mockup is `aidlc-x`, every id `x` is `[data-aidlc-id="x"]`; data-* attributes are the same.
// The host chrome of the harness (frame, conversation, strip, demo) keeps the mockup's own names, except the
// names the pane uses too (requests/A08a.md item 3): the pane's Back and Close buttons, screen-reader text,
// muted text, toast and live region are `aidlc-iconbtn`, `aidlc-sr`, `aidlc-muted`, `[data-aidlc-id="toast"]`
// and `[data-aidlc-id="live"]`, so `.iconbtn`, `.sr`, `.muted`, `#toast` and `#live` translate to the pane's
// names; the harness chrome uses `h-iconbtn`, `h-sr`, `h-muted` and `#h-toast` for its own (dev/index.html).
const HOST_IDS = new Set(['frame', 'convo', 'pane', 'body', 'h-toast', 'tabChip', 'tabDot', 'tabLive', 'fsBtn', 'rmBtn', 'cv-in', 'main-comp', 'offchip']);
const HOST_CLASSES = new Set(['frame', 'convo', 'pane', 'pane-body', 'strip', 'tab', 'tdot', 'h-iconbtn', 'demo', 'grp', 'c-head', 'c-body', 'c-col', 'c-comp', 'msg-you', 'msg-ai', 'toolrow', 'sys-card', 'chip', 'h-sr', 'h-muted', 'h-toast']);
function translate(target, css) {
  if (target !== 'harness') return css;
  return css.split(/("[^"]*"|'[^']*')/u).map((part, i) => i % 2 === 1 ? part : part
    .replace(/#([A-Za-z_][\w-]*)/gu, (m, id) => HOST_IDS.has(id) ? m : `[data-aidlc-id="${id}"]`)
    .replace(/\.([A-Za-z_][\w-]*)/gu, (m, cls) => HOST_CLASSES.has(cls) ? m : `.aidlc-${cls}`)).join('');
}
/** In-page helper source: `S(css)` translates a selector the same way inside the page. */
function pageTranslator(target) {
  return `const __T = ${JSON.stringify(target)}; const __HI = new Set(${JSON.stringify([...HOST_IDS])}); const __HC = new Set(${JSON.stringify([...HOST_CLASSES])});
    const S = css => __T !== 'harness' ? css : css.split(/("[^"]*"|'[^']*')/).map((p,i)=> i%2 ? p : p.replace(/#([A-Za-z_][\\w-]*)/g,(m,id)=>__HI.has(id)?m:'[data-aidlc-id="'+id+'"]').replace(/\\.([A-Za-z_][\\w-]*)/g,(m,c)=>__HC.has(c)?m:'.aidlc-'+c)).join('');`;
}

let allow = null;
async function networkCheck() {
  if (allow) return allow;
  const built = path.join(CORTEX, 'integrations', 'aidlc', '.cache', 'dev', 'probe-network.mjs');
  if (fs.existsSync(built)) { const mod = await import(pathToFileURL(built).href); allow = mod.checkRequest; }
  else allow = (url) => ({ ok: /^(file|data|blob|about):/u.test(url), reason: 'fallback rule: file and inline only' });
  return allow;
}

// Scrollbars are SHOWN, for both targets, as in the live rig (aidlc-rig/lib/browser.mjs starts plain Edge
// with --headless=new, which draws them). Playwright's headless default adds --hide-scrollbars, so a vertical
// scrollbar took no width here and a gutter-caused wrap (docked "Checking Implementation" dropping under its
// rail in the app) never showed in a parity picture. `--hide-scrollbars` on a probe's command line restores
// the old setting, for comparison only; `SCROLLBARS` says which one a run used.
const SCROLLBARS = process.argv.includes('--hide-scrollbars') ? 'hidden' : 'shown';
async function launch() {
  const { chromium } = require(PLAYWRIGHT);
  return chromium.launch({ channel: 'msedge', headless: true, ...(SCROLLBARS === 'shown' ? { ignoreDefaultArgs: ['--hide-scrollbars'] } : {}) });
}

/** Opens the target with the mockup's URL parameters. Collects page errors and requests the allowlist refuses. */
async function open(browser, target, query, opts = {}) {
  const check = await networkCheck();
  const w = opts.w || 1440, h = opts.h || 900;
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: opts.scale || 1, reducedMotion: opts.rm ? 'reduce' : 'no-preference', colorScheme: opts.dark ? 'dark' : 'light' });
  if (opts.init) await ctx.addInitScript(opts.init);
  const page = await ctx.newPage(); const errs = []; const requests = [];
  const url = pathToFileURL(FILES[target]).href + (query ? '?' + query : '');
  page.on('pageerror', e => errs.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
  page.on('request', r => { const v = check(r.url(), url, 'harness'); if (!v.ok) requests.push(`${r.url()} (${v.reason})`); });
  await page.goto(url);
  return { ctx, page, errs, requests, url };
}

function writeJson(outDir, name, data) {
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, name);
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
  return file;
}

/** The scenario matrix of MASTER-PLAN C.2 and the review rounds. */
const MATRIX = {
  generalSteps: [3, 10, 12, 24, 27, 29, 31],
  translationSteps: [8, 9, 20, 30, 35, 60],
  states: ['held', 'paused', 'stale', 'kit', 'question', 'finished', 'loading', 'off', 'notinit'],
  docked: [380, 420, 520],
  full: [[1100, 800], [1440, 900], [1920, 1080], [768, 900], [390, 844]],
};

// Sideways scroll inside the page (run in the page with page.evaluate): every element that clips its
// overflow (overflow-x hidden or clip) yet sits scrolled sideways (scrollLeft not 0). The page-level probe
// (documentElement.scrollWidth) cannot see this: a script or a scrollIntoView can still scroll such a
// container, which shifts and clips its whole content (A09-p3 campaign-stopped: the pane moved 24 px left).
// Scrollers meant to scroll sideways (overflow-x auto or scroll) are not reported. Returns short labels.
function innerHScroll() {
  const out = [];
  for (const el of document.querySelectorAll('body *')) {
    if (el.scrollLeft === 0 || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') continue;   // a text field scrolls to its caret
    const ox = getComputedStyle(el).overflowX;
    if (ox !== 'hidden' && ox !== 'clip') continue;
    const id = el.id || el.getAttribute('data-aidlc-id') || '';
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
    out.push(`${el.tagName.toLowerCase()}${id ? '#' + id : ''}${cls ? '.' + cls : ''} scrollLeft=${Math.round(el.scrollLeft)}`);
    if (out.length >= 5) break;
  }
  return out;
}

// The full-screen map must not scroll while its layout does not (adversarial pass 8 round 2, P8-r2-1): the map
// layout scrolls only when its stations need more than the box (`model/layout.ts` `scrolls`: then the inner box
// `#r-mapin` is taller than `#r-map`); otherwise `#r-map` scrollHeight must stay within its clientHeight (1 px
// rounding allowed). A hidden tooltip left at its static place under the inner box once pushed the map 20 px past
// its box, a full-height scrollbar in the app that hidden-scrollbar pictures never showed. In-page source for
// page.evaluate; null when the map is not drawn (docked, timeline view, zero height). `over` is the overflow in px
// (0 when it fits or when the layout scrolls). The mockup has the same latent bug (`mockup.html` `.tip` after
// `.map-in`, no top/left), so its runs report it without failing (`mapOverflowFails`).
const mapOverflow = target => `(() => { ${pageTranslator(target)} const m = document.querySelector(S('#r-map')), i = document.querySelector(S('#r-mapin'));
  if (!m || !i || m.hidden || !m.clientHeight || !m.getClientRects().length) return null;
  const scrolls = i.getBoundingClientRect().height > m.clientHeight + 1;
  const d = m.scrollHeight - m.clientHeight; const over = scrolls || d <= 1 ? 0 : d;
  return { scrolls, scrollHeight: m.scrollHeight, clientHeight: m.clientHeight, over }; })()`;
/** Whether a map overflow fails the run: the harness yes; the mockup no (its latent bug, reported only). */
const mapOverflowFails = target => target !== 'mockup';

module.exports = { args, translate, pageTranslator, launch, open, writeJson, MATRIX, FILES, WORK, innerHScroll, SCROLLBARS, mapOverflow, mapOverflowFails };
