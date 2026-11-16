// The pass/fail probes of MASTER-PLAN C.2 item 3 and D.1 that need no picture:
//   page errors 0, horizontal scroll 0, network requests 0 (allowlist, harness mode), banned words 0,
//   with reduced motion document.getAnimations() 0, DOM size (docked under 1,500 nodes, full screen under
//   3,000 at crowd=20 and tasks=14), no animation-frame callbacks while idle, and a hidden tab that does
//   no frame or layout work.
//   node checks.cjs --target=mockup|harness
'use strict';
const { args, launch, open, writeJson, MATRIX, innerHScroll } = require('./lib.cjs');

// Text that must never show (maker and model names, placeholder words, empty counts); the same list as
// the review rounds' finals script.
const BANNED = ['Build', 'Translate ', 'Claude', '0 of 0', 'Anthropic', 'DeepSeek'];

// The banned words that `text` holds as whole text, the rule of aidlc-rig/lib/probes.mjs `bannedHits` (requests/A23.md
// item 42), so the harness check and the rig check agree: a word that ends in a digit does not count where the number
// runs on (a digit, or a point or comma and a digit, follows), and one that starts with a digit does not count where a
// number runs into it ("0 of 0" is banned; "0 of 0.6k lines", "0 of 05" and "10 of 0" are other figures; "0 of 0." at
// the end of a sentence still counts). Words without a digit at an end match anywhere, as before.
function bannedHits(text, words) {
  const digit = c => c >= '0' && c <= '9';
  const point = c => c === '.' || c === ',';
  return words.filter(w => {
    for (let i = text.indexOf(w); i >= 0; i = text.indexOf(w, i + 1)) {
      const a1 = text[i + w.length] ?? '', a2 = text[i + w.length + 1] ?? '';
      const b1 = text[i - 1] ?? '', b2 = text[i - 2] ?? '';
      const runsOn = digit(w[w.length - 1]) && (digit(a1) || (point(a1) && digit(a2)));
      const runsIn = digit(w[0]) && (digit(b1) || (point(b1) && digit(b2)));
      if (!runsOn && !runsIn) return true;
    }
    return false;
  });
}

// Counts requestAnimationFrame callbacks and lets the probe fake a hidden tab (document.hidden).
const INIT = `(() => { let n = 0; const raf = window.requestAnimationFrame.bind(window); window.requestAnimationFrame = cb => raf(t => { n++; cb(t); });
  window.__rafCount = () => n; let hidden = false;
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => hidden ? 'hidden' : 'visible' });
  window.__setHidden = h => { hidden = h; document.dispatchEvent(new Event('visibilitychange')); }; })();`;

module.exports = { bannedHits, BANNED };

// the probes run only when this file is the main module (require it to reuse bannedHits)
if (require.main === module) (async () => {
  const a = args(); const b = await launch(); const rows = []; let fail = 0;
  const row = (name, ok, detail) => { rows.push({ name, ok, detail }); if (!ok) fail++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ': ' + detail : ''}`); };

  // 1. errors, horizontal scroll, network and banned words over the matrix (docked 420 and full 1440x900)
  const queries = [...MATRIX.generalSteps.map(s => `scn=general&at=${s}`), ...MATRIX.translationSteps.map(s => `scn=translation&at=${s}`), ...MATRIX.states.map(s => `scn=${s}`),
    'scn=general&at=27&tasks=14', 'scn=general&at=24&crowd=20', 'scn=translation&at=20&units=1800', 'scn=general&at=10&noroute=1'];
  for (const q of queries) for (const [mode, w, h] of [['docked', 1440, 900], ['full', 1440, 900], ['full', 390, 844]]) {
    const query = `${q}&speed=0.5${mode === 'full' ? '&mode=full' : ''}`;
    const { ctx, page, errs, requests } = await open(b, a.target, query, { w, h }); await page.waitForTimeout(600);
    const pg = await page.evaluate(() => ({ hs: document.documentElement.scrollWidth > innerWidth + 1, text: document.body.innerText }));
    const r = { hs: pg.hs, bad: bannedHits(pg.text, BANNED) };
    const inner = await page.evaluate(innerHScroll);
    row(`${query} ${w}x${h}`, errs.length === 0 && requests.length === 0 && !r.hs && inner.length === 0 && r.bad.length === 0, [errs.length ? `errors ${errs.join(' | ')}` : '', requests.length ? `requests ${requests.join(' | ')}` : '', r.hs ? 'horizontal scroll' : '', inner.length ? `scrolled sideways inside: ${inner.join(', ')}` : '', r.bad.length ? `banned ${r.bad.join(', ')}` : ''].filter(Boolean).join('; '));
    await ctx.close();
  }

  // 2. reduced motion: no running animation at all (mockup rmcheck.js), 9 s at speed 4
  for (const [q, label] of [['scn=general&speed=4&rm=1', 'docked'], ['scn=general&speed=4&rm=1&mode=full', 'full'], ['scn=translation&speed=4&rm=1', 'translation docked']]) {
    const { ctx, page, errs } = await open(b, a.target, q, { rm: true });
    await page.evaluate(() => { window.__maxA = 0; setInterval(() => { window.__maxA = Math.max(window.__maxA, document.getAnimations().length); }, 50); });
    await page.waitForTimeout(9000);
    const maxA = await page.evaluate(() => window.__maxA);
    row(`reduced motion ${label}`, maxA === 0 && errs.length === 0, `max document.getAnimations() ${maxA}`); await ctx.close();
  }

  // 3. DOM size at crowd=20, tasks=14 (D.1)
  for (const [mode, limit] of [['docked', 1500], ['full', 3000]]) {
    const { ctx, page } = await open(b, a.target, `scn=general&at=24&crowd=20&tasks=14&speed=0.5${mode === 'full' ? '&mode=full' : ''}`);
    await page.waitForTimeout(800);
    const n = await page.evaluate(() => document.querySelector('#body').querySelectorAll('*').length);
    row(`DOM size ${mode}`, n < limit, `${n} nodes in the pane body (limit ${limit})`); await ctx.close();
  }

  // 4. idle: a finished run has nothing to animate, so no frame callbacks over 3 s (D.1 "per-frame loops: none")
  for (const mode of ['docked', 'full']) {
    const { ctx, page } = await open(b, a.target, `scn=finished${mode === 'full' ? '&mode=full' : ''}`, { init: INIT });
    await page.waitForTimeout(1500); const n0 = await page.evaluate(() => window.__rafCount()); await page.waitForTimeout(3000); const n1 = await page.evaluate(() => window.__rafCount());
    row(`idle frame callbacks ${mode}`, n1 - n0 === 0, `${n1 - n0} callbacks in 3 s`); await ctx.close();
  }

  // 5. hidden tab: no frame callbacks and no DOM changes while hidden; one render on return (D.1)
  {
    const { ctx, page } = await open(b, a.target, 'scn=general&speed=4', { init: INIT });
    await page.waitForTimeout(1500);
    await page.evaluate(() => { window.__mut = 0; new MutationObserver(l => { window.__mut += l.length; }).observe(document.querySelector('#body'), { subtree: true, childList: true, characterData: true, attributes: true }); window.__setHidden(true); });
    await page.waitForTimeout(300); const r0 = await page.evaluate(() => ({ raf: window.__rafCount(), mut: window.__mut }));
    await page.waitForTimeout(3000); const r1 = await page.evaluate(() => ({ raf: window.__rafCount(), mut: window.__mut }));
    await page.evaluate(() => window.__setHidden(false)); await page.waitForTimeout(600); const r2 = await page.evaluate(() => window.__mut);
    // the mockup's demo timers keep rendering while hidden, so on the mockup this row is information only
    const quiet = r1.raf - r0.raf === 0 && r1.mut - r0.mut === 0;
    row(`hidden tab${a.target === 'mockup' ? ' (information only on the mockup)' : ''}`, quiet || a.target === 'mockup', `while hidden: ${r1.raf - r0.raf} frame callbacks, ${r1.mut - r0.mut} DOM changes; on return ${r2 - r1.mut} changes`);
    await ctx.close();
  }

  await b.close();
  const file = writeJson(a.outDir, 'checks.json', rows);
  console.log(`checks: ${fail === 0 ? 'PASS' : `FAIL (${fail})`} of ${rows.length}, details in ${file}`);
  process.exitCode = fail === 0 ? 0 : 1;
})();
