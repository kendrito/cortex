// Per-frame jump probe on both axes (adapted from scratch/rev2/jump2.js and scratch/r3/jumpx.js).
// Samples every animation frame the docked column, the full-screen plan and right columns, the
// inspector, the chat and the map nodes; a move over 12 px between two frames is a jump. Map nodes that
// are entering (under 900 ms old) or re-seating are counted apart, as the review allows.
// Target: 0 raw jumps and 0 per-60-Hz-frame jumps.
//   node jump.cjs --target=mockup|harness [--secs=34] [--speed=2] [run ...]
// A run is "query|width|height|seconds"; without runs the review's four runs are used, plus the short full-screen
// window that forces the right column's squeeze (requests/A08a.md item 14: `scn=translation&mode=full` at 1440x700,
// expected 0 `r-chat` moves over 12 px).
// Exports (requests/A23.md item 4): `SEL`, `sampler(target)` (the page code), `defaultRuns(secs, speed)`; the probe
// runs only when this file is the main module.
'use strict';
const { args, launch, open, pageTranslator, writeJson } = require('./lib.cjs');

const SEL = '#r-scroll .lane-h, #r-scroll .agents > *, #r-scroll .cl-head, #r-nowbox, #r-det, #r-camp, #rs-facts, #rs-bench, #rs-park, #lane-orch, #r-scroll .urow, #r-right #r-now, #r-right .h-sec, #r-right .prow, #r-right .hist > div, #r-right .urow, #r-chat, #r-left .prow, #r-left .ms-h, #r-left .reqrow, #r-left section, #r-nodes > *';
const sampler = target => `(() => { ${pageTranslator(target)}
  const SELX = S(${JSON.stringify(SEL)}); const ROOTS = S('#r-left, #r-right, #r-nodes, #r-scroll'); const MN = S('.mn').slice(1);
  const prev = new Map(); const W = window; W.__j = []; W.__n = []; W.__frames = 0; W.__maxdt = 0; W.__ent = 0; W.__rs = 0; W.__grp = {}; let lastT = performance.now();
  const born = el => el.__born ?? (el.dataset.aidlcBorn ? +el.dataset.aidlcBorn : undefined);
  const reseat = el => el.__reseat ?? (el.dataset.aidlcReseat ? +el.dataset.aidlcReseat : undefined);
  const keyOf = el => { let k = el.id; if (!k) k = (el.dataset.key || el.dataset.flip || el.dataset.lane || el.dataset.open || el.dataset.aidlcId || ''); if (!k) k = (el.className || '') + '|' + (el.querySelector('*') ? el.textContent.trim().slice(0, 40) : el.textContent.trim().slice(0, 40)); const par = el.closest(ROOTS); return (par ? (par.id || par.dataset.aidlcId) : '') + '>' + el.tagName + ':' + k; };
  function f(now) { W.__frames++; const dt = now - lastT; lastT = now; if (dt > W.__maxdt) W.__maxdt = dt; const seen = new Set();
    document.querySelectorAll(SELX).forEach(el => { const r = el.getBoundingClientRect(); if (!r.width || !r.height) return; if (+getComputedStyle(el).opacity < 0.08) return; if (r.bottom < 0 || r.top > innerHeight) return;
      const k = keyOf(el); if (seen.has(k)) return; seen.add(k); const p = prev.get(k);
      if (p && el.classList.contains(MN)) { const b = born(el); if (b !== undefined && performance.now() - b < 900) { W.__ent += Math.hypot(r.top - p.t, r.left - p.l) > 12 ? 1 : 0; prev.set(k, { t: r.top, l: r.left }); return; }
        const rs = reseat(el); if (rs !== undefined && performance.now() - rs < 900) { W.__rs += Math.hypot(r.top - p.t, r.left - p.l) > 12 ? 1 : 0; prev.set(k, { t: r.top, l: r.left }); return; } }
      if (p) { const d = Math.hypot(r.top - p.t, r.left - p.l); const n = d * 16.67 / Math.max(dt, 4); const g = k.split('>')[0];
        if (d > 12) W.__j.push({ k, d: Math.round(d), dt: Math.round(dt) });
        if (n > 12 && d > 6) W.__n.push({ k, n: Math.round(n), d: Math.round(d), dt: Math.round(dt) });
        const G = W.__grp[g] || (W.__grp[g] = { maxd: 0, maxn: 0 }); if (d > G.maxd) G.maxd = Math.round(d * 10) / 10; if (d > 3 && n > G.maxn) G.maxn = Math.round(n * 10) / 10; }
      prev.set(k, { t: r.top, l: r.left }); });
    for (const k of [...prev.keys()]) if (!seen.has(k)) prev.delete(k);
    requestAnimationFrame(f); }
  requestAnimationFrame(f); })();`;

/** The default runs: the review's four, then the squeezed right column (1440x700, the mockup's speed). */
function defaultRuns(secs, speed) {
  return [
    [`scn=general&speed=${speed}`, 1440, 900, secs], [`scn=translation&speed=${speed}`, 1440, 900, secs],
    [`scn=general&speed=${speed}&mode=full`, 1440, 900, secs], [`scn=translation&speed=${speed}&mode=full`, 1440, 900, secs],
    ['scn=translation&mode=full', 1440, 700, secs],
  ];
}

(async () => {
  if (require.main !== module) return;
  const a = args(); const secs = +(a.secs || 34); const speed = a.speed || '2';
  const runs = a._.length ? a._.map(s => s.split('|')) : defaultRuns(secs, speed);
  const b = await launch(); const results = [];
  for (const [q, w, h, s] of runs) {
    const { ctx, page, errs, requests } = await open(b, a.target, q, { w: +w, h: +h });
    await page.evaluate(sampler(a.target)); await page.waitForTimeout(+s * 1000);
    const r = await page.evaluate(() => ({ frames: __frames, maxdt: Math.round(__maxdt), ent: __ent, rs: __rs, j: __j, n: __n, grp: __grp }));
    const res = { query: q, size: `${w}x${h}`, seconds: +s, fps: Math.round(r.frames / +s), maxdt: r.maxdt, raw: r.j.length, norm: r.n.length, enteringExempt: r.ent, reseatExempt: r.rs, errors: errs, requests, worstRaw: r.j.sort((x, y) => y.d - x.d).slice(0, 8), worstNorm: r.n.sort((x, y) => y.n - x.n).slice(0, 8), groups: r.grp };
    results.push(res);
    console.log(`${a.target} ${q} ${w}x${h}: fps=${res.fps} raw>12=${res.raw} per-frame>12=${res.norm} entering=${res.enteringExempt} reseat=${res.reseatExempt} errors=${errs.length} requests=${requests.length}`);
    await ctx.close();
  }
  await b.close();
  const file = writeJson(a.outDir, 'jump.json', results);
  // the review's bar (REVIEW-R3): docked 0 raw and 0 per frame; full screen 0 per 60 Hz frame
  const pass = results.every(r => r.norm === 0 && (/mode=full/u.test(r.query) || r.raw === 0) && r.errors.length === 0 && r.requests.length === 0);
  console.log(`jump: ${pass ? 'PASS' : 'FAIL'} (target: 0 moves over 12 px in a frame, entering map nodes excepted), details in ${file}`);
  process.exitCode = pass ? 0 : 1;
})();

module.exports = { SEL, sampler, defaultRuns };
