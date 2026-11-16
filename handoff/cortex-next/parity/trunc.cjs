// Truncation and overlap probe (adapted from scratch/rev3/trunc.js): 280 renders over 8 layouts. Every
// element with text that is clipped (scrollWidth over clientWidth with overflow hidden or clip) or that
// sticks out of the pane is listed, and map labels that overlap a label of another node are counted.
// Three ellipsis cases are allowed by the design (REVIEW-R3): activity lines, collapsed lane titles and
// the collapsed chat bar. Target: 0 other clipped elements, 0 elements outside the pane, 0 overlaps.
//   node trunc.cjs --target=mockup|harness [--quick] [--all-cases]
// Element names use the mockup's spelling in both targets (an id, or the tag and its classes with the
// harness prefix `aidlc-` taken off), so the two reports can be compared line by line; an allowed element
// also carries the rule it matched (`swap`, `who`, `mc-last`).
// `--all-cases` (requests/A21.md item 24) also writes `trunc-cases.json`: every finding as a row
// { kind, rule, name, query, w, h }, and for every case the chat facts { chat, min, height, last, sw, cw,
// expanded } (the right column chat drawn, its `min` class, its height, the `#mc-last` text, its scrollWidth
// and clientWidth, `#mc-min` aria-expanded). `trunc-diff.cjs` compares the two targets' files case by case.
// Harness-only cases (the per-repo settings of MASTER-PLAN A.8b, which the mockup does not have):
// `scn=settings` (the settings layer open, Custom), `scn=notinit` (the setup card with its preset line) and
// `scn=notinit&layer=settings` (the layer for a repo not set up), docked at pw 380, 420 and 520 at 1440x900
// and full screen at 1440x900, 1100x800 and 390x844 (`harnessCases`). They run only for `--target=harness`,
// wait for the settings read, and are counted in a separate "harness-only" line (`harnessOnly` in trunc.json,
// `harnessOnlyRows` in trunc-cases.json), so the 280 mockup renders, their totals and the trunc-diff
// comparison stay as they were; a clipped preset description, gate label or footer there fails the run.
// Each harness-only case first checks the element it is for (`harnessTarget`): a case with the settings
// layer (`scn=settings`, `layer=settings`) needs `#r-settings` visible, the plain `scn=notinit` case needs the
// setup card's preset line `#setup-preset` in the page. When it is missing after 2 s the case counts an error
// named "layer not open" or "preset line missing" with its query, so the harness-only line FAILs instead of
// passing on a page without the layer; the line prints how many cases were really checked.
// Map line (adversarial pass 8 round 2, P8-r2-1): in every render with the full-screen map drawn, `#r-map` must
// not scroll while the map layout does not (`lib.cjs` `mapOverflow`: scrollHeight <= clientHeight unless the
// inner box `#r-mapin` is taller than the map). Counted apart (`map` in trunc.json: drawn, layoutScrolls,
// overflow, examples) and printed as its own "trunc map" line, so the totals and trunc-diff are unchanged. The
// harness FAILs on any overflow, and on a full run with no map drawn at all; the mockup has the same latent bug
// (its empty `.tip` after `.map-in`), so a mockup run reports it without failing.
// Overlap at rest (A09 parity round 7, failure 1): the main read is 450 ms after load as before (clipped, outside,
// allowed), but map-label overlap is counted only from a second read taken when the map is at rest: no map node
// moved or changed opacity for two frames in a row and no finite animation or transition runs inside `#r-nodes`
// (`mapRest`, at most 4 s). A read 450 ms after load fell into the entering window on both targets (mockup 32 in
// crowd=20, harness 28 to 46 in translation at=20 full). A case whose map never rests in 4 s is read anyway and
// counted in `rest.unrested` of trunc.json with its query (it does not fail the run by itself); `rest.waited` is
// the number of renders with map nodes, `rest.maxMs` the longest wait.
// Exports (requests/A23.md item 4): `check(target)`, `chatFacts(target)` and `mapRest(target, maxMs)` (the page code), `cases(quick)`,
// `harnessCases(quick)`, `harnessTarget(query)`; the probe runs only when this file is the main module.
'use strict';
const { args, launch, open, pageTranslator, writeJson, mapOverflow, mapOverflowFails } = require('./lib.cjs');

const check = target => `(() => { ${pageTranslator(target)} const out = []; const pane = document.querySelector('#pane');
  const RULES = [['swap', S('.act .swap, .act.swap, .swap')], ['who', S('.l1 .who, .l1 > .who')], ['mc-last', S('#mc-last')]];
  const rule = el => { for (const [k, s] of RULES) if (el.matches(s)) return k; return ''; };
  const cls = el => typeof el.className === 'string' ? el.className.trim().split(/\\s+/).filter(Boolean).map(x => x.replace(/^aidlc-/, '')) : [];
  const label = el => { const id = el.id || el.getAttribute('data-aidlc-id'); return id ? '#' + id : el.tagName.toLowerCase() + '.' + cls(el).join('.'); };
  const plabel = el => { const p = el.parentElement; return p ? (cls(p).join(' ') || p.id || p.getAttribute('data-aidlc-id') || '') : ''; };
  pane.querySelectorAll('*').forEach(el => { if (!el.childNodes.length) return; const hasText = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()); if (!hasText && !el.matches(S('.nm, .l2, .lbl'))) return; const r = el.getBoundingClientRect(); if (!r.width || !r.height) return; const cs = getComputedStyle(el); if (cs.visibility === 'hidden' || el.closest(S('.sr'))) return;
    const clipX = el.scrollWidth > el.clientWidth + 1 && /hidden|clip/.test(cs.overflowX); const clipY = el.scrollHeight > el.clientHeight + 1 && /hidden|clip/.test(cs.overflowY);
    const name = label(el) + (clipY && !clipX ? '[Y]' : '') + ' <' + plabel(el) + '>';
    if (clipX || clipY) { const k = rule(el); out.push({ kind: k ? 'allowed' : 'clipped', rule: k, name, text: el.textContent.trim().replace(/\\s+/g, ' ').slice(0, 70) }); }
    const P = pane.getBoundingClientRect(); if (r.right > P.right + 1 || r.left < P.left - 1) out.push({ kind: 'outside', rule: '', name, text: el.textContent.trim().slice(0, 50) }); });
  const nodes = S('#r-nodes > *'); const labs = [...document.querySelectorAll(S('#r-nodes .lbl, #r-nodes .who, #r-nodes .act'))].filter(e => e.getBoundingClientRect().width && +getComputedStyle(e.closest(nodes) || e).opacity > 0.1).map(e => ({ e, r: e.getBoundingClientRect(), n: e.closest(nodes) }));
  for (let i = 0; i < labs.length; i++) for (let j = i + 1; j < labs.length; j++) { const a = labs[i], b = labs[j]; if (a.n === b.n) continue; const ix = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left), iy = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top); if (ix > 2 && iy > 2) out.push({ kind: 'overlap', rule: '', name: 'map label', text: a.e.textContent.trim().slice(0, 30) + ' / ' + b.e.textContent.trim().slice(0, 30) }); }
  return out; })()`;

// Resolves when the map is at rest: two frames in a row in which no map node moved (left, top, width, height to
// half a pixel) or changed opacity, and no finite animation or transition is running or pending inside the
// node layer (endless ones, such as a pulse, are ignored). { nodes, rested, ms }; nodes 0 means no map drawn.
const mapRest = (target, maxMs = 4000) => `(() => { ${pageTranslator(target)} const sel = S('#r-nodes > *'); const box = document.querySelector(S('#r-nodes'));
  const snap = () => [...document.querySelectorAll(sel)].map(e => { const r = e.getBoundingClientRect(); return [Math.round(r.left * 2), Math.round(r.top * 2), Math.round(r.width * 2), Math.round(r.height * 2), (+getComputedStyle(e).opacity).toFixed(2)].join(','); }).join('|');
  const busy = () => !!box && typeof document.getAnimations === 'function' && document.getAnimations().some(a => { const t = a.effect && a.effect.target; if (!t || !box.contains(t)) return false; const end = a.effect.getComputedTiming().endTime; return Number.isFinite(+end) && (a.playState === 'running' || a.pending); });
  if (!document.querySelector(sel)) return Promise.resolve({ nodes: 0, rested: true, ms: 0 });
  return new Promise(done => { const t0 = performance.now(); let last = snap(), same = 0;
    const tick = () => { const now = snap(); same = now === last && !busy() ? same + 1 : 0; last = now; const ms = Math.round(performance.now() - t0);
      if (same >= 2) return done({ nodes: document.querySelectorAll(sel).length, rested: true, ms }); if (ms >= ${+maxMs}) return done({ nodes: document.querySelectorAll(sel).length, rested: false, ms }); requestAnimationFrame(tick); };
    requestAnimationFrame(tick); }); })()`;

// The right column chat as the probe found it (A21 item 24): squeezed or collapsed (`min`), the bar text and
// whether it is clipped, and the chevron's state. Null fields when the chat is not drawn (docked).
const chatFacts = target => `(() => { ${pageTranslator(target)} const c = document.querySelector(S('#r-chat')); const l = document.querySelector(S('#mc-last')); const m = document.querySelector(S('#mc-min'));
  return { chat: !!c, min: c ? c.classList.contains(S('.min').slice(1)) : null, height: c ? Math.round(c.getBoundingClientRect().height) : null,
    last: l ? l.textContent.trim().replace(/\\s+/g, ' ').slice(0, 120) : null, sw: l ? l.scrollWidth : null, cw: l ? l.clientWidth : null, expanded: m ? m.getAttribute('aria-expanded') : null }; })()`;

/** The cases: every layout with the general and translation steps, the whole-pane states and the special runs. */
function cases(quick) {
  const gen = [3, 6, 10, 12, 16, 19, 21, 24, 27, 29, 31, 34, 38, 42], tr = [2, 4, 8, 9, 11, 13, 20, 35, 60, 75];
  const layouts = [['docked', 1440, 900, 380], ['docked', 1440, 900, 420], ['docked', 1440, 900, 520], ['full', 1440, 900], ['full', 1100, 800], ['full', 1920, 1080], ['full', 390, 844], ['full', 768, 900]];
  const out = [];
  for (const L of (quick ? layouts.slice(0, 2) : layouts)) {
    for (const s of gen) out.push([`scn=general&at=${s}`, L]); for (const s of tr) out.push([`scn=translation&at=${s}`, L]);
    for (const s of ['finished', 'kit', 'held', 'question', 'paused', 'stale']) out.push([`scn=${s}`, L]);
    out.push(['scn=general&at=27&tasks=14', L], ['scn=general&at=10&noroute=1', L], ['scn=general&at=29&open=43', L], ['scn=translation&at=20&units=1800', L], ['scn=general&at=24&crowd=20', L]);
  }
  return out;
}

/** Harness-only cases: the settings layer and the setup card's preset line (no mockup counterpart). */
function harnessCases(quick) {
  const layouts = [['docked', 1440, 900, 380], ['docked', 1440, 900, 420], ['docked', 1440, 900, 520], ['full', 1440, 900], ['full', 1100, 800], ['full', 390, 844]];
  const out = [];
  for (const L of (quick ? [layouts[0], layouts[3]] : layouts)) for (const q of ['scn=settings', 'scn=notinit', 'scn=notinit&layer=settings']) out.push([q, L]);
  return out;
}

/** The element a harness-only case is for: the settings layer, or the setup card's preset line. */
function harnessTarget(q) {
  if (/(^|&)scn=settings(&|$)/u.test(q) || /(^|&)layer=settings(&|$)/u.test(q)) return { sel: '#r-settings', visible: true, missing: 'layer not open' };
  if (/(^|&)scn=notinit(&|$)/u.test(q)) return { sel: '#setup-preset', visible: false, missing: 'preset line missing' };
  return null;
}

(async () => {
  if (require.main !== module) return;
  const a = args(); const all = !!a['all-cases'];
  const b = await launch();
  const zero = () => ({ renders: 0, allowed: 0, clipped: 0, outside: 0, overlap: 0, errors: 0, requests: 0 });
  const totals = zero(), extra = zero(); const agg = {}, extraAgg = {};
  const rows = [], chats = [], extraRows = [], extraErrors = []; let checked = 0;
  // the full-screen map against its layout (P8-r2-1, lib.cjs mapOverflow): cases with the map drawn, those whose
  // layout scrolls, and the cases where the map scrolls although its layout does not
  const map = { drawn: 0, layoutScrolls: 0, overflow: 0, examples: [] };
  // map-label overlap is read at rest (mapRest): renders that waited, those that never rested in 4 s, longest wait
  const rest = { waited: 0, unrested: 0, maxMs: 0, examples: [] };
  const list = cases(!!a.quick).map(c => [...c, false]);
  if (a.target === 'harness') list.push(...harnessCases(!!a.quick).map(c => [...c, true]));
  for (const [q, [mode, w, h, pw], only] of list) {
    const query = `${q}&mode=${mode}${pw ? '&pw=' + pw : ''}&speed=0.5`;
    const T = only ? extra : totals, G = only ? extraAgg : agg;
    // the harness-only cases wait for the settings read (200 ms in the dev source) and the layer's entrance
    const { ctx, page, errs, requests } = await open(b, a.target, query, { w, h }); await page.waitForTimeout(450);
    if (only) {
      // the element the case is for must be there (the settings read takes 200 ms, the layer's entrance follows)
      const want = harnessTarget(q); const sel = want ? await page.evaluate(`(() => { ${pageTranslator(a.target)} return S(${JSON.stringify(want ? want.sel : '')}); })()`) : null;
      let there = false;
      if (want) try { await page.waitForSelector(sel, { state: want.visible ? 'visible' : 'attached', timeout: 2000 }); there = true; } catch { there = false; }
      if (there) checked++; else errs.push(`${want ? want.missing : 'no element named for this case'}: ${sel || '(none)'} not ${want && want.visible ? 'visible' : 'in the page'}`);
      await page.waitForTimeout(650);
    }
    // everything but overlap from the read at 450 ms (as before); overlap from a second read with the map at rest
    const first = await page.evaluate(check(a.target)); let found = first;
    const mr = await page.evaluate(mapRest(a.target)).catch(() => null);
    if (mr && mr.nodes > 0) { rest.waited++; rest.maxMs = Math.max(rest.maxMs, mr.ms); if (!mr.rested) { rest.unrested++; if (rest.examples.length < 12) rest.examples.push(`${query} ${w}x${h}`); }
      const second = await page.evaluate(check(a.target)); found = [...first.filter(f => f.kind !== 'overlap'), ...second.filter(f => f.kind === 'overlap')]; }
    T.renders++; T.errors += errs.length; T.requests += requests.length;
    if (all && !only) { chats.push({ query, w, h, ...(await page.evaluate(chatFacts(a.target))) }); for (const f of found) rows.push({ kind: f.kind, rule: f.rule, name: f.name, query, w, h }); }
    if (all && only) for (const f of found) extraRows.push({ kind: f.kind, rule: f.rule, name: f.name, text: f.text, query, w, h });
    if (only) for (const e of [...errs, ...requests.map(r => 'request ' + r)]) if (extraErrors.length < 24) extraErrors.push(`${e} {${query} ${w}x${h}}`);
    for (const f of found) { T[f.kind]++; const k = f.kind + ' ' + f.name; const A = G[k] || (G[k] = { count: 0, examples: [] }); A.count++; if (A.examples.length < 3) A.examples.push(`${f.text} {${query} ${w}x${h}}`); }
    const mo = await page.evaluate(mapOverflow(a.target)).catch(e => ({ error: String(e) }));
    if (mo && mo.error) { if (map.examples.length < 12) map.examples.push(`probe error ${mo.error} {${query} ${w}x${h}}`); map.overflow++; }
    else if (mo) { map.drawn++; if (mo.scrolls) map.layoutScrolls++; if (mo.over > 0) { map.overflow++; if (map.examples.length < 12) map.examples.push(`#r-map scrollHeight ${mo.scrollHeight} > clientHeight ${mo.clientHeight} (+${mo.over} px) {${query} ${w}x${h}}`); } }
    await ctx.close();
  }
  await b.close();
  const sorted = Object.entries(agg).sort((x, y) => y[1].count - x[1].count);
  const sortedExtra = Object.entries(extraAgg).sort((x, y) => y[1].count - x[1].count);
  for (const [k, v] of sorted) console.log(`${v.count}  ${k}\n      ${v.examples.join('\n      ')}`);
  for (const [k, v] of sortedExtra) console.log(`harness-only ${v.count}  ${k}\n      ${v.examples.join('\n      ')}`);
  for (const e of extraErrors) console.log(`harness-only error: ${e}`);
  const ran = extra.renders > 0;
  const mapFails = mapOverflowFails(a.target) && map.overflow > 0;
  for (const e of map.examples) console.log(`map: ${e}`);
  const file = writeJson(a.outDir, 'trunc.json', ran ? { totals, cases: sorted, harnessOnly: { totals: extra, checked, cases: sortedExtra, errors: extraErrors }, map, rest } : { totals, cases: sorted, map, rest });
  if (all) console.log(`every case: ${writeJson(a.outDir, 'trunc-cases.json', ran ? { target: a.target, rows, chats, harnessOnlyRows: extraRows } : { target: a.target, rows, chats })}`);
  const ok = t => t.clipped === 0 && t.outside === 0 && t.overlap === 0 && t.errors === 0 && t.requests === 0;
  console.log(`trunc: ${JSON.stringify(totals)} ${ok(totals) ? 'PASS' : 'FAIL'} (allowed ellipsis: activity lines, collapsed lane titles, collapsed chat bar), details in ${file}`);
  console.log(`trunc overlap read at rest (no map node moved for two frames): ${rest.waited} renders with map nodes, longest wait ${rest.maxMs} ms, ${rest.unrested} never at rest in 4 s${rest.unrested ? ' (read anyway): ' + rest.examples.join('; ') : ''}`);
  if (ran) console.log(`trunc harness-only (settings layer and setup card preset line, ${extra.renders} renders, ${checked} of ${extra.renders} cases really checked: the element the case is for was there): ${JSON.stringify(extra)} ${ok(extra) && checked === extra.renders ? 'PASS' : 'FAIL'}`);
  // the map line: harness FAIL on any overflow; the mockup has the latent bug (P8-r2-1), reported only
  const mapVerdict = map.overflow === 0 ? 'PASS' : mapFails ? 'FAIL' : 'REPORTED (mockup latent bug P8-r2-1, not counted)';
  console.log(`trunc map (#r-map scrollHeight <= clientHeight while the layout does not scroll; ${map.drawn} renders with the map drawn, ${map.layoutScrolls} of them with a scrolling layout): ${map.overflow} overflowing ${mapVerdict}${map.drawn === 0 ? ' (no full-screen map was drawn: nothing checked)' : ''}`);
  process.exitCode = ok(totals) && ok(extra) && checked === extra.renders && !mapFails && (map.drawn > 0 || !!a.quick) ? 0 : 1;
})();

module.exports = { check, chatFacts, mapRest, cases, harnessCases, harnessTarget };
