// Picture matrix of MASTER-PLAN C.2 (adapted from scratch/rev3/shots.js and the finals script): the
// same names for both targets, so out/mockup/<name>.png and out/harness/<name>.png are the picture pairs
// a reviewer compares. `--set=headline` renders only the six views the owner gets; `--set=fold` renders what
// sits below the fold (the docked column scrolled to its end, the bench, Parked docked and in the full-screen
// plan column), light and dark; `--set=chat` the mini chat pairs of FINAL-DESIGN 5.10 (requests/A21.md items 6
// and 24); `--set=settings` the per-repo settings layer (MASTER-PLAN A.8b, owner request item 6), harness only.
//   node shots.cjs --target=mockup|harness [--set=all|headline|states|widths|fold|interactions|chat|settings] [--name=<substring>] [--out=<dir>]
// A shot may scroll before the picture: `scrollTo` (selector of the element brought to the top of `box`) or
// `scrollEnd` (the box scrolled to its end); `box` defaults to the docked column `#r-scroll`. A missing
// element or box is a failed shot (a note), never a silent top-of-pane picture.
// Steps after the load: ['click', sel], ['fill', sel, text], ['press', sel, key], ['wait', ms],
// ['waitFor', sel, timeoutMs] (the state the picture needs, so both targets are shot in the same state; a
// timeout is a failed shot), ['eval', code] (run in the page with `S(css)` translating selectors). Selectors
// are the mockup's (translated for the harness) or Playwright role selectors (`role=button[name="..."]`).
// `only: 'harness'` marks a picture with no mockup counterpart (DEVIATIONS.md, settings line): the mockup run
// skips it. `freeze: true` takes the picture with CSS animations stopped (the streaming caret's 1 s blink).
// `facts: 'chat'` records the mini chat's state at the capture in the report (requests/A21.md item 24, p4-r4):
// the right column chat's classes and height, the list's scrollHeight / clientHeight / scrollTop, every list
// row as [classes, text length], the streaming caret, the field height, the jump chip, the run dot and the
// chevron's state, so a reviewer can tell text progress from a different row or class. `deviation: <row>` (or a list of rows) marks
// a pair whose difference is a DEVIATIONS.md row. Every shot with the full-screen map drawn records `map`
// (lib.cjs `mapOverflow`: scrolls, scrollHeight, clientHeight, over): a harness shot whose map scrolls while
// its layout does not is a failed shot (P8-r2-1); the mockup has that latent bug and only reports it.
// Exports (requests/A23.md item 4): `matrix()`; the pictures are taken only when this file is the main module.
// Report: `<out>/shots-<set>[-<name filter>].json` (for example shots-chat.json, shots-all-chat-squeezed.json),
// one file per set and filter so runs into the same out folder keep each other's reports; the name is printed.
// Pictures are scratch: delete the out folder when the review is done (disk is tight).
'use strict';
const path = require('node:path');
const fs = require('node:fs');
const { args, launch, open, pageTranslator, translate, writeJson, MATRIX, innerHScroll, mapOverflow, mapOverflowFails } = require('./lib.cjs');

// The mini chat at the capture (`facts: 'chat'`); class names without the harness prefix, so both targets read alike.
const chatState = target => `(() => { ${pageTranslator(target)} const g = s => document.querySelector(S(s)); const cls = e => e && typeof e.className === 'string' ? e.className.trim().split(/\\s+/).filter(Boolean).map(x => x.replace(/^aidlc-/, '')).join(' ') : null;
  const c = g('#r-chat'), b = g('#mc-b'), t = g('#mc-t'), j = g('#mc-jump'), u = g('#mc-unread'), m = g('#mc-min');
  return { rchat: cls(c), height: c ? Math.round(c.getBoundingClientRect().height) : null, list: b ? [b.scrollHeight, b.clientHeight, Math.round(b.scrollTop)] : null,
    rows: b ? [...b.children].map(r => [cls(r), r.textContent.length]) : null, caret: !!(b && b.querySelector(S('.caret'))),
    field: t ? Math.round(t.getBoundingClientRect().height) : null, jump: cls(j), unread: cls(u), expanded: m ? m.getAttribute('aria-expanded') : null }; })()`;

function matrix() {
  const L = [];
  const add = (set, name, q, w = 1440, h = 900, extra = {}) => L.push({ set, name, q, w, h, ...extra });
  // the six headline views (finals: final-1 to final-6)
  add('headline', 'docked-light', 'scn=general&at=31&speed=0.5');
  add('headline', 'docked-dark', 'scn=general&at=31&speed=0.5&theme=dark', 1440, 900, { dark: true });
  add('headline', 'full-light', 'scn=general&at=31&speed=0.5&mode=full', 1920, 1080);
  add('headline', 'full-dark', 'scn=general&at=31&speed=0.5&mode=full&theme=dark', 1440, 900, { dark: true });
  add('headline', 'translation', 'scn=translation&at=30&speed=0.5&mode=full');
  add('headline', 'blocked-gate', 'scn=general&at=29&speed=0.5&open=43', 1440, 900, { scrollTo: '[data-lane="t:43"]' });
  // scenario steps and whole-pane states, docked 420 and full 1440x900
  for (const s of MATRIX.generalSteps) { add('states', `general-${s}-docked`, `scn=general&at=${s}&speed=0.5`); add('states', `general-${s}-full`, `scn=general&at=${s}&speed=0.5&mode=full`); }
  for (const s of MATRIX.translationSteps) { add('states', `translation-${s}-docked`, `scn=translation&at=${s}&speed=0.5`); add('states', `translation-${s}-full`, `scn=translation&at=${s}&speed=0.5&mode=full`); }
  for (const s of MATRIX.states) { add('states', `${s}-docked`, `scn=${s}`); add('states', `${s}-full`, `scn=${s}&mode=full`); }
  add('states', 'loading-failed-docked', 'scn=loading', 1440, 900, { wait: 4600 });
  add('states', 'approval-docked', 'scn=general&at=10&speed=0.5'); add('states', 'approval-full', 'scn=general&at=10&speed=0.5&mode=full');
  add('states', 'noroute-docked', 'scn=general&at=10&speed=0.5&noroute=1');
  add('states', 'tasks14-full', 'scn=general&at=27&speed=0.5&mode=full&tasks=14'); add('states', 'tasks14-1100', 'scn=general&at=27&speed=0.5&mode=full&tasks=14', 1100, 800);
  add('states', 'crowd20-full', 'scn=general&at=24&speed=0.5&mode=full&crowd=20');
  add('states', 'units1800-full', 'scn=translation&at=20&speed=0.5&mode=full&units=1800');
  add('states', 'timeline-full', 'scn=general&at=31&speed=0.5&mode=full&view=timeline');
  add('states', 'rm-full', 'scn=general&at=27&speed=0.5&mode=full&rm=1', 1440, 900, { rm: true });
  add('states', 'rm-docked', 'scn=general&at=27&speed=0.5&rm=1', 1440, 900, { rm: true });
  add('states', 'kit-full-dark', 'scn=kit&mode=full&theme=dark', 1440, 900, { dark: true });
  add('states', 'finished-docked-dark', 'scn=finished&theme=dark', 1440, 900, { dark: true });
  // a short full-screen window that squeezes the right column chat to its bar (requests/A08a.md item 14)
  // (the app pane is about 55 px taller at this window, so its picture keeps the chat open: DEVIATIONS.md row 90)
  add('states', 'chat-squeezed-1440x700', 'scn=translation&mode=full', 1440, 700, { deviation: 90 });
  add('states', 'chat-squeezed-1100x800', 'scn=translation&mode=full', 1100, 800);
  // a tool permission request waiting in the chat (requests/A11.md item 46): the host's own card in the question
  // card form; no mockup counterpart, harness only (DEVIATIONS.md row 97)
  add('states', 'permission-docked', 'scn=permission', 1440, 900, { only: 'harness', deviation: 97 });
  add('states', 'permission-full', 'scn=permission&mode=full', 1440, 900, { only: 'harness', deviation: 97 });
  // widths: every docked width in light and dark
  for (const pw of MATRIX.docked) {
    add('widths', `general-27-docked-${pw}`, `scn=general&at=27&speed=0.5&pw=${pw}`); add('widths', `translation-30-docked-${pw}`, `scn=translation&at=30&speed=0.5&pw=${pw}`);
    add('widths', `general-27-docked-${pw}-dark`, `scn=general&at=27&speed=0.5&pw=${pw}&theme=dark`, 1440, 900, { dark: true });
    add('widths', `translation-30-docked-${pw}-dark`, `scn=translation&at=30&speed=0.5&pw=${pw}&theme=dark`, 1440, 900, { dark: true });
  }
  for (const [w, h] of MATRIX.full) { add('widths', `general-27-full-${w}x${h}`, `scn=general&at=27&speed=0.5&mode=full`, w, h); add('widths', `translation-30-full-${w}x${h}`, `scn=translation&at=30&speed=0.5&mode=full`, w, h); }
  // below the fold: the docked column scrolled to its end per width (facts footer, Up next, Complete), the
  // Complete list with "Show all" (general 42 and finished), the bench (translation 30) and Parked (translation
  // 60) docked, and Parked in the full-screen plan column; light and dark
  for (const pw of MATRIX.docked) {
    add('fold', `general-27-docked-${pw}-bottom`, `scn=general&at=27&speed=0.5&pw=${pw}`, 1440, 900, { scrollEnd: true });
    add('fold', `translation-30-docked-${pw}-bottom`, `scn=translation&at=30&speed=0.5&pw=${pw}`, 1440, 900, { scrollEnd: true });
  }
  for (const [name, q] of [['general-42', 'scn=general&at=42&speed=0.5'], ['finished', 'scn=finished']]) {
    add('fold', `${name}-docked-bottom`, q, 1440, 900, { scrollEnd: true });
    add('fold', `${name}-docked-bottom-dark`, `${q}&theme=dark`, 1440, 900, { scrollEnd: true, dark: true });
  }
  for (const dark of [false, true]) {
    const d = dark ? '-dark' : ''; const t = dark ? '&theme=dark' : '';
    add('fold', `translation-30-docked-bench${d}`, `scn=translation&at=30&speed=0.5${t}`, 1440, 900, { scrollTo: '#rs-bench', dark });
    add('fold', `translation-60-docked-parked${d}`, `scn=translation&at=60&speed=0.5${t}`, 1440, 900, { scrollTo: '#rs-park', dark });
    add('fold', `translation-60-full-parked${d}`, `scn=translation&at=60&speed=0.5&mode=full${t}`, 1440, 900, { scrollTo: '[data-flip="L:park"]', box: '#r-left', dark });
  }
  // interactions (the mockup's own controls; the harness pane keeps data-act names)
  add('interactions', 'request-changes-docked', 'scn=general&at=10&speed=0.5', 1440, 900, { steps: [['click', '[data-act="changes"]'], ['fill', '#nc-ta', 'Add Status lines to every design document']] });
  add('interactions', 'request-changes-sent', 'scn=general&at=10&speed=0.5', 1440, 900, { steps: [['click', '[data-act="changes"]'], ['fill', '#nc-ta', 'Add Status lines'], ['click', '[data-act="sendnote"]'], ['wait', 900]] });
  add('interactions', 'campaign-stopped', 'scn=translation&at=4&speed=0.5', 1440, 900, { steps: [['click', '[data-act="stopask"]'], ['click', '[data-act="stopyes"]'], ['wait', 500]] });
  add('interactions', 'detect-why', 'scn=translation&at=4&speed=0.5', 1440, 900, { steps: [['click', '[data-act="why"]']] });
  add('interactions', 'chat-collapsed', 'scn=general&at=27&speed=0.5&mode=full', 1440, 900, { facts: 'chat', steps: [['click', '[data-act="chatmin"]'], ['wait', 900]] });
  add('interactions', 'chat-queued', 'scn=general&at=27&speed=0.5&mode=full', 1440, 900, { facts: 'chat', deviation: 80, steps: [['fill', '#mc-t', 'Keep the v1 exporter for a week'], ['press', '#mc-t', 'Enter'], ['wait', 300]] });
  add('interactions', 'layer-activity', 'scn=general&at=27&speed=0.5', 1440, 900, { steps: [['click', '[data-open="log"]'], ['wait', 400]] });
  // the mini chat elements of FINAL-DESIGN 5.10 no other pair covers (requests/A21.md items 6 and 24)
  const C = { facts: 'chat' };
  const TOP = ['eval', 'const b = document.querySelector(S("#mc-b")); b.scrollTop = 0; b.dispatchEvent(new Event("scroll"))'];
  add('chat', 'chat-sheet-open', 'scn=general&at=27&speed=0.5&mode=full', 390, 844, { ...C, steps: [['click', '[data-act="chatmin"]'], ['wait', 600]] });
  add('chat', 'chat-jump', 'scn=general&at=31&speed=0.5&mode=full', 1440, 900, { ...C, steps: [TOP, ['waitFor', '#mc-jump.on', 2000], ['wait', 300]] });
  add('chat', 'chat-rundot', 'scn=general&at=27&speed=0.5&mode=full', 1440, 900, { ...C, steps: [['click', '[data-act="chatmin"]'], ['waitFor', '#mc-unread.on', 20000], ['wait', 300]] });
  add('chat', 'chat-stream', 'scn=general&at=27&speed=0.5&mode=full', 1440, 900, { ...C, freeze: true, deviation: 80, steps: [['fill', '#mc-t', 'Keep the v1 exporter for a week'], ['press', '#mc-t', 'Enter'], ['waitFor', '#mc-b .caret', 8000]] });
  // the build keeps the list pinned at the newest message while the field grows, the mockup does not (DEVIATIONS 64);
  // with the list scrolled up first both keep its place, so `chat-grow-up` is the comparable pair
  add('chat', 'chat-grow', 'scn=general&at=27&speed=0.5&mode=full', 1440, 900, { ...C, deviation: [64, 80], steps: [['fill', '#mc-t', 'One\nTwo\nThree\nFour\nFive'], ['wait', 200]] });
  add('chat', 'chat-grow-up', 'scn=general&at=27&speed=0.5&mode=full', 1440, 900, { ...C, deviation: 80, steps: [TOP, ['wait', 100], ['fill', '#mc-t', 'One\nTwo\nThree\nFour\nFive'], ['wait', 200]] });
  add('chat', 'chat-grow-7', 'scn=general&at=27&speed=0.5&mode=full', 1440, 900, { ...C, deviation: [64, 80], steps: [['fill', '#mc-t', 'One\nTwo\nThree\nFour\nFive\nSix\nSeven'], ['wait', 200]] });
  // the top fade and the list pinned at the newest message while the list overflows (A21 p4-r4: green in p4-r3)
  add('chat', 'chat-overflow-27-1100', 'scn=general&at=27&speed=0.5&mode=full', 1100, 800, C);
  add('chat', 'chat-overflow-31', 'scn=general&at=31&speed=0.5&mode=full', 1440, 900, C);
  // the per-repo settings layer (A.8b): no mockup counterpart, harness only. Reached the person's way through
  // the pane's own controls (RepoSettings.tsx data-act names: the header gear `settings`, `settings-save`, the
  // setup card's `settings-change`; the layer `#r-settings`), a gate's radio group and the preset radios by
  // their names (requests/A23.md item 8)
  const H = { only: 'harness' };
  const LAYER = ['waitFor', '#r-settings', 3000];
  const OPEN = [['click', '[data-act="settings"]'], LAYER, ['wait', 400]];
  const CONFIRM = [...OPEN, ['click', '#r-settings >> role=radiogroup[name=/^Validation/] >> role=radio[name="Off"]'], ['click', '[data-act="settings-save"]'], ['wait', 400]];
  add('settings', 'settings-boot', 'scn=settings', 1440, 900, { ...H, steps: [LAYER, ['wait', 400]] });
  add('settings', 'settings-docked', 'scn=finished&cfg=custom', 1440, 900, { ...H, steps: OPEN });
  add('settings', 'settings-docked-dark', 'scn=finished&cfg=custom&theme=dark', 1440, 900, { ...H, dark: true, steps: OPEN });
  add('settings', 'settings-full', 'scn=finished&cfg=custom&mode=full', 1440, 900, { ...H, steps: OPEN });
  add('settings', 'settings-full-dark', 'scn=finished&cfg=custom&mode=full&theme=dark', 1440, 900, { ...H, dark: true, steps: OPEN });
  add('settings', 'settings-light', 'scn=finished&cfg=light', 1440, 900, { ...H, steps: OPEN });
  add('settings', 'settings-confirm', 'scn=finished&cfg=custom', 1440, 900, { ...H, steps: CONFIRM });
  add('settings', 'settings-confirm-full', 'scn=finished&cfg=custom&mode=full', 1440, 900, { ...H, steps: CONFIRM });
  // Light to Balanced moves the test ID format (presetQuestions, the host's words): Save stops at the confirm step
  const BALANCED = [...OPEN, ['click', '#r-settings >> role=radio[name=/^Balanced/]'], ['click', '[data-act="settings-save"]'], ['wait', 400]];
  add('settings', 'settings-confirm-preset', 'scn=finished&cfg=light', 1440, 900, { ...H, steps: BALANCED });
  add('settings', 'settings-saved', 'scn=finished&cfg=light', 1440, 900, { ...H, steps: [...BALANCED, ['click', '[data-act="settings-confirm"]'], ['wait', 1400]] });
  add('settings', 'settings-off-gates-docked', 'scn=general&at=31&speed=0.5&cfg=light', 1440, 900, H);
  add('settings', 'settings-off-gates-full', 'scn=general&at=31&speed=0.5&cfg=light&mode=full', 1440, 900, H);
  add('settings', 'settings-setup-card', 'scn=notinit', 1440, 900, H);
  add('settings', 'settings-setup-card-full', 'scn=notinit&mode=full', 1440, 900, H);
  add('settings', 'settings-setup-change', 'scn=notinit', 1440, 900, { ...H, steps: [['click', '[data-act="settings-change"]'], LAYER, ['wait', 400]] });
  return L;
}

(async () => {
  if (require.main !== module) return;
  const a = args(); const set = a.set || 'all'; const out = path.join(a.outDir, 'shots'); fs.mkdirSync(out, { recursive: true });
  const listed = matrix().filter(s => (set === 'all' || s.set === set) && (typeof a.name !== 'string' || s.name.includes(a.name)));
  const list = listed.filter(s => !s.only || s.only === a.target);
  if (list.length < listed.length) console.log(`${listed.length - list.length} pictures have no ${a.target} counterpart and are skipped (only: ${[...new Set(listed.filter(s => !list.includes(s)).map(s => s.only))].join(', ')})`);
  const b = await launch(); const report = [];
  for (const s of list) {
    const { ctx, page, errs, requests } = await open(b, a.target, s.q, { w: s.w, h: s.h, dark: s.dark, rm: s.rm });
    const notes = [];
    await page.waitForTimeout(s.wait || 1300);
    if (s.scrollTo || s.scrollEnd) {
      const miss = await page.evaluate(([sel, sc]) => {
        const box = document.querySelector(sc); if (!box) return `scroll box ${sc} is missing`;
        if (sel === null) { box.scrollTop = box.scrollHeight; return ''; }
        const el = document.querySelector(sel); if (!el || el.getBoundingClientRect().height === 0) return `scroll target ${sel} is missing or empty`;
        // the target must be drawn inside the scroll box, and the box must be able to bring it into view:
        // otherwise setting scrollTop does nothing and the shot would be a silent top-of-pane picture
        if (!box.contains(el)) return `scroll target ${sel} is not inside the scroll box ${sc}`;
        if (box.scrollHeight <= box.clientHeight && el.getBoundingClientRect().top >= box.getBoundingClientRect().bottom) return `scroll box ${sc} cannot scroll, and ${sel} sits below its visible bottom`;
        box.scrollTop = el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - 8;
        if (el.getBoundingClientRect().top >= box.getBoundingClientRect().bottom) return `scroll target ${sel} is still below the visible bottom of ${sc} after scrolling`;
        return '';
      }, [s.scrollTo ? translate(a.target, s.scrollTo) : null, translate(a.target, s.box || '#r-scroll')]).catch(e => String(e));
      if (miss) notes.push(miss);
    }
    for (const [kind, sel, value] of s.steps || []) {
      try {
        if (kind === 'click') await page.click(translate(a.target, sel), { timeout: 2000 });
        else if (kind === 'fill') await page.fill(translate(a.target, sel), value, { timeout: 2000 });
        else if (kind === 'press') await page.press(translate(a.target, sel), value, { timeout: 2000 });
        else if (kind === 'wait') await page.waitForTimeout(sel ?? value);
        else if (kind === 'waitFor') await page.waitForSelector(translate(a.target, sel), { timeout: value || 5000 });
        else if (kind === 'eval') await page.evaluate(`(() => { ${pageTranslator(a.target)} ${sel} })()`);
        else notes.push(`unknown step ${kind}`);
      } catch (e) { notes.push(`${kind} ${sel}: ${String(e.message || e).split('\n')[0]}`); }
    }
    await page.waitForTimeout(350);
    const facts = s.facts === 'chat' ? await page.evaluate(chatState(a.target)).catch(e => ({ error: String(e) })) : undefined;
    const file = path.join(out, `${s.name}.png`); await page.screenshot(s.freeze ? { path: file, animations: 'disabled' } : { path: file });
    const hs = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
    // a clipping container scrolled sideways (after the shot's own clicks) shifts the pane's content: a failure too
    const inner = await page.evaluate(innerHScroll);
    // the full-screen map must not scroll while its layout does not (P8-r2-1, lib.cjs mapOverflow); null when no map
    const map = await page.evaluate(mapOverflow(a.target)).catch(e => ({ error: String(e), over: 1 }));
    report.push({ name: s.name, query: s.q, size: `${s.w}x${s.h}`, errors: errs, requests, hscroll: hs, innerHScroll: inner, notes, ...(map ? { map } : {}), ...(facts ? { facts } : {}), ...(s.deviation ? { deviation: s.deviation } : {}) });
    console.log(`${s.name}: errors=${errs.length} requests=${requests.length} hscroll=${hs}${inner.length ? ' innerHScroll=' + inner.join(', ') : ''}${map && map.over > 0 ? ` mapOverflow=${map.error || `+${map.over}px (scrollHeight ${map.scrollHeight}, clientHeight ${map.clientHeight})`}${mapOverflowFails(a.target) ? '' : ' (mockup latent bug P8-r2-1, not counted)'}` : ''}${notes.length ? ' notes=' + notes.join(' | ') : ''}`);
    await ctx.close();
  }
  await b.close();
  // one report per run: shots-<set>[-<name filter>].json, so a later --name run never overwrites the --set=chat facts
  const tag = typeof a.name === 'string' ? '-' + a.name.replace(/[^A-Za-z0-9_-]+/gu, '_') : '';
  const file = writeJson(a.outDir, `shots-${set}${tag}.json`, report);
  const mapBad = r => !!(r.map && r.map.over > 0 && mapOverflowFails(a.target));
  const bad = report.filter(r => r.errors.length || r.requests.length || r.hscroll || r.innerHScroll.length || r.notes.length || mapBad(r));
  console.log(`shots: ${report.length} pictures in ${out}; ${bad.length} with errors, requests, horizontal scroll (page or inside), a map that scrolls past a layout that does not, or a failed interaction; report ${file}`);
  process.exitCode = bad.length === 0 ? 0 : 1;
})();

module.exports = { matrix, chatState };
