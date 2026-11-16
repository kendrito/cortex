// Mini chat sync checks of requests/A21.md item 22 (the two sync-r2 behaviours), in one page at 1440 px:
// 1. Leave and re-enter full screen (both targets). With a draft in the chat field and a tall Now card
//    (general at=10, the design approval), leave full screen and come back (Ctrl+Shift+F twice, the strip
//    control's shortcut in both targets). Every animation frame from the return until 800 ms after it records
//    the right column chat's height and its `min` class. Pass: when the chat was open before leaving, no frame
//    after the return draws it as the 46 px bar (`min`, or 50 px or less), and the draft is still in the field.
//    Every frame also records who drew the chat, so a bar frame can be attributed: `cls` (the chat element's
//    classes in the mockup's spelling: `mchat sheet` is the narrow full-screen sheet of Docked.tsx, plain
//    `mchat` the right column of FullShell.tsx), `rootW` (the pane root's clientWidth: the harness's `.root`,
//    the mockup's `#body`), `paneW` (the host's `#pane`), `fs` (the full-screen shell `.fs-main` is in the page)
//    and `layout` (the harness root's `data-layout`, the model's layout kind; null in the mockup). The result
//    line prints these facts for the first bar frame and the first frame after it, and `cause` names the
//    component the facts point to.
// 2. A refused slash command, then a session switch (harness only: the mockup never refuses a message and has
//    one session; DEVIATIONS row 60). Type "/help" in the chat field and press Enter: the refusal line
//    ("Commands go in the main chat", `[data-notice="command"]`) must show and the text stay. Then switch the
//    chat session with the harness's dev hook (`window.__aidlcDev.switchSession()`: `PaneInput.session` gets
//    the other id and title, one republish, the new session's own chat stream). Every animation frame from the
//    switch until 500 ms after it records whether the refusal line is in the page; frame 0 is the first frame
//    callback after the switch (registered after the switch, so it runs after any frame flush the switch asked
//    for). Pass: the refusal line is gone in frame 0 and in every later frame, and the field of the new session
//    does not hold "/help".
//   node chatsync.cjs --target=mockup|harness [--query=scn=general&at=10&speed=0.5&mode=full] [--w=1440] [--h=900]
// Exports: `sampleChat(target)`, `sampleNotice()` (the page code), `attribute(frame)` and `NOTICE`. Runs only as the main module.
'use strict';
const { args, launch, open, pageTranslator, writeJson } = require('./lib.cjs');

const sampleChat = target => `(() => { ${pageTranslator(target)} const W = window; W.__cs = []; const t0 = performance.now(); const MIN = S('.min').slice(1);
  const CHAT = S('#r-chat'), ROOT = S('.root'), FS = S('.fs-main');
  const cls = el => typeof el.className === 'string' ? el.className.trim().split(/\\s+/).filter(Boolean).map(x => x.replace(/^aidlc-/, '')).join(' ') : '';
  const f = () => { const c = document.querySelector(CHAT); const root = document.querySelector(ROOT) || document.querySelector('#body'); const pane = document.querySelector('#pane');
    const base = { t: Math.round(performance.now() - t0), rootW: root ? root.clientWidth : null, paneW: pane ? pane.clientWidth : null, fs: document.querySelector(FS) !== null, layout: root ? root.getAttribute('data-layout') : null };
    W.__cs.push(c ? { ...base, h: Math.round(c.getBoundingClientRect().height), min: c.classList.contains(MIN), cls: cls(c) } : { ...base, h: null, min: null, cls: null });
    if (performance.now() - t0 < 800) requestAnimationFrame(f); };
  requestAnimationFrame(f); })()`;

// Which component drew a bar frame, from the frame's facts (fix 2 of q-w6-r3): the narrow sheet of Docked.tsx
// at a root already wider than the narrow layout (560 px) means the pane drew mode=full with a stale width.
const attribute = f => {
  if (!f) return null;
  const sheet = /(^| )sheet( |$)/u.test(f.cls || '');
  if (sheet && !f.fs && f.rootW !== null && f.rootW >= 560) return `Docked.tsx narrow full-screen sheet (sheetMin, the 46 px bar) drawn while the pane root is already ${f.rootW} px wide (layout ${f.layout}): the pane rendered mode=full with the stale docked paneWidth before the new width was measured (Pane.tsx width/mode, A08a)`;
  if (sheet && !f.fs) return `Docked.tsx narrow full-screen sheet at a ${f.rootW} px root (a narrow full screen: sheetMin decides)`;
  if (!sheet && f.fs) return `FullShell.tsx right column drawn collapsed (minFirst from chatState.chatMin; A08a FullShell.tsx or the A21 chat state)`;
  return `unattributed (cls ${f.cls}, fs ${f.fs}, rootW ${f.rootW})`;
};

// Check 2 (harness): switch the session, then sample the refusal line per animation frame for 500 ms.
const NOTICE = '[data-notice="command"]';
const sampleNotice = () => `(() => { const W = window; W.__ns = []; const t0 = performance.now();
  const id = W.__aidlcDev && typeof W.__aidlcDev.switchSession === 'function' ? W.__aidlcDev.switchSession() : null;
  const f = () => { W.__ns.push({ t: Math.round(performance.now() - t0), notice: document.querySelector(${JSON.stringify(NOTICE)}) !== null });
    if (performance.now() - t0 < 500) requestAnimationFrame(f); };
  requestAnimationFrame(f); return id; })()`;

(async () => {
  if (require.main !== module) return;
  const a = args(); const query = typeof a.query === 'string' ? a.query : 'scn=general&at=10&speed=0.5&mode=full';
  const w = +(a.w || 1440), h = +(a.h || 900); const DRAFT = 'Keep the v1 exporter for a week';
  const b = await launch();
  const { ctx, page, errs, requests } = await open(b, a.target, query, { w, h });
  const notes = [];
  await page.waitForTimeout(1300);
  const T = (await page.evaluate(`(() => { ${pageTranslator(a.target)} return [S('#r-chat'), S('#mc-t'), S('.min').slice(1)]; })()`));
  const before = await page.evaluate(([c, m]) => { const e = document.querySelector(c); return e ? { h: Math.round(e.getBoundingClientRect().height), min: e.classList.contains(m) } : null; }, [T[0], T[2]]);
  try { await page.fill(T[1], DRAFT, { timeout: 2000 }); } catch (e) { notes.push(`fill: ${String(e.message || e).split('\n')[0]}`); }
  // the mockup's field keeps its keys (its keydown handler returns for #mc-t), so the shortcut is pressed from the page
  await page.evaluate(() => { if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur(); });
  await page.keyboard.press('Control+Shift+F'); await page.waitForTimeout(600);
  await page.evaluate(sampleChat(a.target)); await page.keyboard.press('Control+Shift+F'); await page.waitForTimeout(900);
  const frames = await page.evaluate(() => window.__cs || []);
  const draft = await page.evaluate(sel => { const e = document.querySelector(sel); return e ? e.value : null; }, T[1]);

  const problems = [];
  const wasOpen = before !== null && !before.min && before.h > 50;
  const drawn = frames.filter(f => f.h !== null);
  const bar = drawn.filter(f => f.min || f.h <= 50);
  if (before === null) problems.push('check 1: no right column chat before leaving full screen');
  if (drawn.length === 0) problems.push('check 1: no right column chat after coming back');
  const firstBar = bar.length ? bar[0] : null;
  const afterBar = firstBar ? drawn.find(f => f.t > firstBar.t) || null : null;
  const cause = attribute(firstBar);
  const facts = f => f ? `${f.t} ms ${f.h} px cls "${f.cls}" rootW ${f.rootW} paneW ${f.paneW} fs-main ${f.fs ? 'yes' : 'no'} layout ${f.layout}` : 'none';
  if (wasOpen && bar.length) problems.push(`check 1: the chat was open before leaving and is drawn as the bar in ${bar.length} of ${drawn.length} frames after coming back (first bar frame: ${facts(firstBar)}; next frame: ${facts(afterBar)}; cause: ${cause})`);
  if (draft !== DRAFT) problems.push(`check 1: the draft is ${JSON.stringify(draft)} after coming back`);

  // check 2 (harness only)
  let check2 = { skipped: 'the mockup never refuses a message and has one session (DEVIATIONS row 60)' };
  if (a.target === 'harness') {
    const c2 = [];
    let shown = null, kept = null, sessionBefore = null, sessionAfter = null, ns = [], fieldAfter = null;
    try {
      sessionBefore = await page.evaluate(() => window.__aidlcDev && window.__aidlcDev.source ? window.__aidlcDev.source.get().session.id : null);
      await page.fill(T[1], '', { timeout: 2000 });
      await page.focus(T[1]); await page.keyboard.type('/help'); await page.keyboard.press('Enter');
      await page.waitForTimeout(300);
      shown = await page.evaluate(sel => document.querySelector(sel) !== null, NOTICE);
      kept = await page.evaluate(sel => { const e = document.querySelector(sel); return e ? e.value : null; }, T[1]);
      sessionAfter = await page.evaluate(sampleNotice());
      await page.waitForTimeout(700);
      ns = await page.evaluate(() => window.__ns || []);
      fieldAfter = await page.evaluate(sel => { const e = document.querySelector(sel); return e ? e.value : null; }, T[1]);
    } catch (e) { c2.push(`interaction: ${String(e.message || e).split('\n')[0]}`); }
    if (shown !== true) c2.push('the refusal line did not show after "/help" and Enter');
    if (kept !== '/help') c2.push(`the field holds ${JSON.stringify(kept)} after the refusal (the text should stay)`);
    if (sessionAfter === null) c2.push('no session switch hook (window.__aidlcDev.switchSession)');
    else if (sessionAfter === sessionBefore) c2.push(`the session id did not change (${sessionBefore})`);
    if (ns.length === 0) c2.push('no frame sampled after the switch');
    const withNotice = ns.filter(f => f.notice);
    if (ns.length && ns[0].notice) c2.push(`the refusal line is still in the first frame after the switch (${ns[0].t} ms)`);
    else if (withNotice.length) c2.push(`the refusal line came back in ${withNotice.length} of ${ns.length} frames (first at ${withNotice[0].t} ms)`);
    if (fieldAfter === '/help') c2.push('the new session field holds the old session text');
    check2 = { sessionBefore, sessionAfter, shown, kept, frames: ns.length, framesWithNotice: withNotice.length, first: ns.slice(0, 6), fieldAfter, problems: c2 };
    problems.push(...c2.map(p => 'check 2: ' + p));
  }

  await ctx.close(); await b.close();
  problems.push(...errs, ...requests.map(r => 'request ' + r), ...notes);
  const result = { target: a.target, query, size: `${w}x${h}`, check1: { before, wasOpen, frames: drawn.length, barFrames: bar.length, firstBar, afterBar, cause, first: drawn.slice(0, 6), all: frames, draft }, check2, problems };
  const file = writeJson(a.outDir, 'chatsync.json', result);
  const c2line = check2.skipped ? `check 2 skipped (${check2.skipped})` : `check 2: refusal ${check2.shown ? 'shown' : 'NOT shown'}, session ${check2.sessionBefore} -> ${check2.sessionAfter}, ${check2.frames} frames after the switch, ${check2.framesWithNotice} with the refusal line`;
  console.log(`chatsync ${a.target} ${query} ${w}x${h}: check 1: before ${JSON.stringify(before)}, ${drawn.length} frames after the return, ${bar.length} as the bar${firstBar ? ` (first bar frame: ${facts(firstBar)}; cause: ${cause})` : ''}; draft ${draft === DRAFT ? 'kept' : 'lost'}; ${c2line}; ${problems.length ? 'FAIL ' + problems.join('; ') : 'PASS'}; details in ${file}`);
  process.exitCode = problems.length ? 1 : 0;
})();

module.exports = { sampleChat, sampleNotice, attribute, NOTICE };
