// L11 (MASTER-PLAN C.2 step 2): in-app parity. The whole C.2 matrix of cortex-next/parity/shots.cjs (headline,
// states, widths, fold, interactions, chat and settings; lib/matrix.mjs requires shots.cjs's own matrix())
// inside Cortex with the scripted source (devScenarios), so the dock strip, theme tokens, full screen and the real
// mount are included. Each shot does what shots.cjs does: same size, same wait, the same scroll (scrollTo /
// scrollEnd inside the pane) and the same steps (click, fill, press, wait, waitFor, eval; selectors may be
// Playwright role selectors), docked at the shot's width or 420 px (the mockup harness's panel) when it names none,
// reduced motion emulated for rm shots, CSS animations stopped for `freeze` shots, the mini chat facts recorded for
// `facts: 'chat'` shots (shots.cjs chatState, scoped to the pane) and `deviation` carried to pairs.json.
// <run>/app/<name>.png pairs with <name>.1-mockup.png of the newest parity/round-N folder (lib/matrix.mjs
// counterpartFile; L11_PARITY_ROUND names another) for the reviewer (pairs.json lists both); an `only: 'harness'`
// shot (the per-repo settings layer, no mockup counterpart, DEVIATIONS.md) pairs with <name>.2-harness.png instead,
// since the app shows the same pane code with the same cfg/layer parameters (params.ts). A missing counterpart fails
// "every app picture has its counterpart picture". The pointer is moved off the pane before every capture (a card
// that collapsed under the last click must not be drawn with a hover fill). The probes of C.2 item 3 run on every picture; rm shots also assert 0 pane animations.
// PARITY_SET=headline (or a comma list of sets) narrows the run; PARITY_NAME=<substring> picks shots by name.
// The same scenario moment in both pictures (adv 8-r3 P8-r3-2). shots.cjs opens the mockup and takes the picture
// `wait` ms after the scenario booted (the mockup boots while the page loads). In the app the scenario boots when the
// scripted pane's code (client.dev.js) arrives, and the rig then still had to open the pane and set full screen or
// the panel width, so the app picture was seconds later in the scenario than its mockup picture. Now the rig holds
// that one request back (`devChunkGate`, page.route): the pane tab is opened and laid out with its body still empty,
// then the request is let through, and `wait` runs from the moment the pane root shows. A shot whose request could
// not be held is listed and fails "every picture starts its wait at the scenario boot" (script). L11_HOLD=0 turns
// the hold off (the old timing; the check then fails, so such a run cannot be signed off by mistake).
// What one shot leaves behind is cleared before the next: the pane remembers the mini chat collapse and the Map or
// Timeline view per session in sessionStorage, and all shots share one tab, where shots.cjs opens a new context per
// picture (the five chat shots that could not fill #mc-t in the first run followed a shot that had collapsed the
// chat: a rig defect, not the pane). The per-repo settings layer of a settings shot is closed before the host
// Settings dialog is opened for a theme switch.
// Sign-off (C.2 step 2, F.5 item 3): reviewers record their verdict per pair in SIGNOFF_FILE, bound to the sha256 of
// the app picture they looked at (each run writes signoff-template.json with every pair's hash). The run is PASS only
// when every pair of this run is approved for exactly the picture it produced; a rejected picture FAILS; a picture
// nobody signed (new, or changed since its sign-off) keeps the check pending (signoffVerdict).
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { RIG_ROOT } from '../lib/lane.mjs'
import { SEL, composer, openPane, scenarioUrl, setFullscreen, setPanelWidth, setTheme, sleep, until } from '../lib/app.mjs'
import { chatFactsExpr, counterpartFile, evalStepExpr, inApp, selectShots } from '../lib/matrix.mjs'
import { PANE, T, animationsArgs, animationsFn } from '../lib/probes.mjs'
import { jumpProbe, needPaneClient, probeNow } from './common.mjs'

export const meta = {
  id: 'L11', defaultOn: 'product', title: 'In-app parity with the mockup',
  proves: 'the pane equals the mockup (picture pairs for the reviewer, probes at target in the app)',
  needs: ['A04', 'A08a', 'A08b', 'A08c', 'A08d', 'A20', 'A21'], minutes: 60,
  quick: true,
  // noModel: the scripted source only, no model request, so the start does not ask for the model key (start.ps1 -NoModel)
  server: { devScenarios: true, noModel: true },
}

/** The reviewers' sign-off of L11's picture pairs (L11_SIGNOFF names another file). */
export const signoffFile = (env = process.env) => env.L11_SIGNOFF || join(RIG_ROOT, 'signoff', 'L11.json')

/**
 * Judges this run's pairs against the sign-off `{ "<shot name>": { "verdict": "approved"|"rejected", "app": "<sha256
 * of the app picture>", "by", "note" } }`. A verdict counts only for the exact picture it names (`hashes[name]`). Pure.
 * @returns {{ verdict: 'ok'|'fail'|'pending', detail: string, approved: number, rejected: string[], unsigned: string[] }}
 */
export function signoffVerdict(names, hashes, signoff) {
  const book = signoff && typeof signoff === 'object' ? signoff : {}
  const rejected = []; const unsigned = []; let approved = 0
  for (const n of names) {
    const s = book[n]
    if (!s || s.app !== hashes[n]) unsigned.push(n)
    else if (s.verdict === 'approved') approved++
    else if (s.verdict === 'rejected') rejected.push(n)
    else unsigned.push(n)
  }
  const detail = `${approved} of ${names.length} approved, ${rejected.length} rejected, ${unsigned.length} not signed for this picture`
  if (names.length === 0) return { verdict: 'pending', detail: 'no picture pair in this run', approved, rejected, unsigned }
  if (rejected.length) return { verdict: 'fail', detail: `${detail}: rejected ${rejected.slice(0, 8).join(', ')}`, approved, rejected, unsigned }
  if (unsigned.length) return { verdict: 'pending', detail: `${detail}: ${unsigned.slice(0, 8).join(', ')}${unsigned.length > 8 ? ', ...' : ''}`, approved, rejected, unsigned }
  return { verdict: 'ok', detail, approved, rejected, unsigned }
}

/** sessionStorage key prefixes of what the pane remembers per session (src/pane/chat/state.ts STORE_KEY, components/full/focus.ts viewKey). */
export const PANE_UI_KEYS = ['aidlc-chat-min:', 'aidlc-view:']
/** In the page: forgets what the pane remembers of earlier shots. @returns the number of keys removed. */
function forgetPaneUiFn(prefixes) {
  let n = 0
  try { for (const k of Object.keys(sessionStorage)) if (prefixes.some(p => k.startsWith(p))) { sessionStorage.removeItem(k); n++ } } catch { /* no storage: nothing is remembered */ }
  return n
}

/** Is this the request for the scripted pane's code (integrations/aidlc src/client/index.ts DEV_CHUNK)? Pure. */
export function isDevChunk(url) {
  try { return new URL(String(url)).pathname.endsWith('/client.dev.js') } catch { return false }
}

/**
 * Holds requests for the scripted pane's code while armed, so the scenario cannot boot before the rig says so.
 * `handler(route)` is the page.route handler; `arm()` before a navigation; `asked` counts the requests held since;
 * `release()` lets them through and disarms (later requests pass at once). No browser needed: unit-tested.
 */
export function devChunkGate() {
  let armed = false; let asked = 0; let waiting = []
  return {
    arm() { armed = true; asked = 0 },
    get asked() { return asked },
    get armed() { return armed },
    release() { armed = false; const w = waiting; waiting = []; for (const go of w) go(); return w.length },
    async handler(route) {
      if (armed) { asked++; await new Promise(go => { waiting.push(go) }) }
      try { await route.continue() } catch { /* the page moved on while the request was held */ }
    },
  }
}

/** Closes a layer the pane still has open (the per-repo settings layer of a settings shot). @returns true when none is left. */
async function closePaneLayers(page) {
  const open = page.locator(PANE).first().getByRole('dialog').filter({ visible: true })
  for (let i = 0; i < 3 && await open.count(); i++) {
    await open.first().locator('button, [tabindex]').first().focus({ timeout: 1000 }).catch(() => {})
    await page.keyboard.press('Escape'); await sleep(300)
  }
  return (await open.count()) === 0
}

/** shots.cjs's scroll step, inside the foreground pane. @returns '' or the reason the shot would be a silent top-of-pane picture. */
function scrollFn([root, sel, sc]) {
  const pane = document.querySelector(root); if (!pane) return 'pane missing'
  const box = pane.querySelector(sc); if (!box) return `scroll box ${sc} is missing`
  if (sel === null) { box.scrollTop = box.scrollHeight; return '' }
  const el = pane.querySelector(sel); if (!el || el.getBoundingClientRect().height === 0) return `scroll target ${sel} is missing or empty`
  if (!box.contains(el)) return `scroll target ${sel} is not inside the scroll box ${sc}`
  if (box.scrollHeight <= box.clientHeight && el.getBoundingClientRect().top >= box.getBoundingClientRect().bottom) return `scroll box ${sc} cannot scroll, and ${sel} sits below its visible bottom`
  box.scrollTop = el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - 8
  if (el.getBoundingClientRect().top >= box.getBoundingClientRect().bottom) return `scroll target ${sel} is still below the visible bottom of ${sc} after scrolling`
  return ''
}

/** How long a step waits for its element; the mini chat's (#mc-*) gets longer under load (L11-aw1: five chat fills timed out at 2 s under 94 % CPU). */
export const STEP_MS = 2000
export const MC_STEP_MS = 8000
export const stepTimeout = sel => (/#mc-/u.test(String(sel ?? '')) ? MC_STEP_MS : STEP_MS)

/** shots.cjs's steps, inside the foreground pane (waitFor waits for a visible element, as page.waitForSelector). @returns the notes of failed steps. */
async function steps(r, list) {
  const notes = []
  const pane = r.page.locator(PANE).first()
  for (const [kind, sel, value] of list ?? []) {
    try {
      if (kind === 'click') await pane.locator(T(sel)).first().click({ timeout: stepTimeout(sel) })
      else if (kind === 'fill') await pane.locator(T(sel)).first().fill(value, { timeout: stepTimeout(sel) })
      else if (kind === 'press') await pane.locator(T(sel)).first().press(value, { timeout: stepTimeout(sel) })
      else if (kind === 'wait') await sleep(sel ?? value)
      else if (kind === 'waitFor') await pane.locator(T(sel)).first().waitFor({ state: 'visible', timeout: value || 5000 })
      else if (kind === 'eval') await r.page.evaluate(evalStepExpr(PANE, sel))
      else notes.push(`unknown step ${kind}`)
    } catch (e) { notes.push(`${kind} ${sel}: ${String(e.message || e).split('\n')[0]}`) }
  }
  return notes
}

/**
 * The quick form (`run.mjs L11 --quick`, a few minutes, fits the fix lane): five shots in this order, one per thing
 * that went wrong in the first full run. A full-screen picture at a scripted step (the scenario moment), a shot that
 * collapses the mini chat followed by one that types into it (nothing carried over), and a settings shot that leaves
 * the pane layer open followed by a dark shot (the theme switch behind a layer). No sign-off is asked of a quick run.
 */
export const QUICK_SHOTS = ['general-27-full-1440x900', 'chat-collapsed', 'chat-queued', 'settings-docked', 'docked-dark']
/** The shots of one run, in order: the quick form's five, or the matrix narrowed by PARITY_SET / PARITY_NAME. Pure. */
export function shotList(quick, env = process.env) {
  if (!quick) return selectShots(env.PARITY_SET ?? 'all', env.PARITY_NAME)
  const all = selectShots('all')
  return QUICK_SHOTS.map(n => all.find(s => s.name === n)).filter(Boolean)
}

/**
 * Shots whose app right column must be the mockup's height to show the same state (L11-aw1): the app has no demo
 * strip or outer card, so at the same viewport its right column is about 67 px taller and the mini chat is not
 * squeezed. The value is the mockup's [data-aidlc-id=r-right] height at the shot's size; the rig resizes the
 * viewport height until the app column matches, then checks the chat is squeezed to its bar.
 */
export const COLUMN_HEIGHT = { 'chat-squeezed-1440x700': 515 }
/** The new viewport height that makes a right column of `got` px measure `want` px (pure). */
export const fitHeight = (h, got, want) => Math.max(400, Math.round(h - (got - want)))
/** In the page: the right column height and the mini chat bar facts (height, the collapse button's state). */
function squeezeFn([root, right, chat, btn]) {
  const pane = document.querySelector(root); if (!pane) return null
  const col = pane.querySelector(right); const mc = pane.querySelector(chat); const b = pane.querySelector(btn)
  return { column: col ? col.clientHeight : null, chat: mc ? Math.round(mc.getBoundingClientRect().height) : null, expanded: b ? b.getAttribute('aria-expanded') : null }
}
/** The squeezed chat (pure): a 46 px bar (within 2 px) and its chevron saying "expand" (aria-expanded false). */
export const squeezedChat = f => !!f && typeof f.chat === 'number' && Math.abs(f.chat - 46) <= 2 && f.expanded === 'false'

export const HOLD_CHECK = 'every picture starts its wait at the scenario boot (the scripted pane code is held until the pane is laid out)'

export async function run(r) {
  if (!(await needPaneClient(r))) return
  const dir = join(r.shotsDir, 'app'); mkdirSync(dir, { recursive: true })
  const pairs = []; let theme = 'light'; let rmOn = false
  const list = shotList(r.quick)
  r.note(r.quick ? `quick form: ${list.length} of ${QUICK_SHOTS.length} shots (${list.map(s => s.name).join(', ')})` : `${list.length} shots (sets ${process.env.PARITY_SET ?? 'all'})`)
  if (r.quick && list.length < QUICK_SHOTS.length) r.check('the quick form finds its shots in parity/shots.cjs', false, `missing: ${QUICK_SHOTS.filter(n => !list.some(s => s.name === n)).join(', ')}`, { on: 'script' })
  // the scripted pane's code is held back per shot until the pane is open and laid out (see the header)
  const gate = devChunkGate(); const unheld = []
  const isChunk = u => isDevChunk(u.href)
  const routed = process.env.L11_HOLD === '0' ? false
    : await r.page.route(isChunk, route => gate.handler(route)).then(() => true, e => { r.note(`request interception unavailable: ${e.message}`); return false })
  const pane = r.page.locator(SEL.pane).filter({ visible: true }).first()
  const body = r.page.locator(SEL.devBody).first()
  // "open" while the code is held: the request was made (the pane body is mounted), or the pane shows after all
  const shown = ms => until(async () => gate.asked > 0 || await pane.isVisible().catch(() => false), { timeout: Math.max(ms, 1), every: 50 }).then(v => !!v)
  for (const shot of list) {
    const a = inApp(shot)
    if ((a.dark ? 'dark' : 'light') !== theme) {
      // a layer of the shot before (the per-repo settings layer) would sit under the host Settings dialog
      if (!(await closePaneLayers(r.page))) { await r.page.goto(scenarioUrl(r.page.url(), 'general', {}), { waitUntil: 'domcontentloaded' }); await composer(r.page).waitFor({ timeout: 60000 }) }
      theme = await setTheme(r.page, a.dark ? 'dark' : 'light')
    }
    if (a.rm !== rmOn) { await r.page.emulateMedia({ reducedMotion: a.rm ? 'reduce' : 'no-preference' }); rmOn = a.rm }
    await r.page.setViewportSize({ width: shot.w, height: shot.h })
    await r.page.evaluate(forgetPaneUiFn, PANE_UI_KEYS).catch(() => 0)
    if (routed) gate.arm()
    await r.page.goto(scenarioUrl(r.page.url(), a.scn, a.params), { waitUntil: 'domcontentloaded' })
    await composer(r.page).waitFor({ timeout: 60000 })
    await openPane(r.page, routed ? { shown } : {})
    const held = routed && gate.asked > 0 && !(await pane.isVisible().catch(() => false))
    if (a.full) await setFullscreen(r.page, true)
    else {
      await setFullscreen(r.page, false)
      const got = await setPanelWidth(r.page, a.pw)
      if (Math.abs(got - a.pw) > 2) r.check(`${shot.name}: docked panel at ${a.pw} px`, false, `${got} px`)
    }
    if (routed) gate.release()
    if (held) {
      // the scenario boots now, in the finished layout: the wait runs from the moment the pane root shows
      const up = await pane.waitFor({ state: 'visible', timeout: 15000 }).then(() => true, () => false)
      if (!up) r.check(`${shot.name}: the scripted pane shows within 15 s of its code arriving`, false, `pane body ${(await body.count()) ? 'mounted' : 'not mounted'}`)
    } else unheld.push(shot.name)
    await sleep(shot.wait ?? 1300)
    const notes = []
    if (shot.scrollTo || shot.scrollEnd) {
      const miss = await r.page.evaluate(scrollFn, [PANE, shot.scrollTo ? T(shot.scrollTo) : null, T(shot.box ?? '#r-scroll')]).catch(e => String(e))
      if (miss) notes.push(miss)
    }
    notes.push(...await steps(r, shot.steps))
    await sleep(350)
    if (COLUMN_HEIGHT[shot.name]) {
      // the same right column as the mockup's, so the pair compares the same squeezed state
      const args = [PANE, T('#r-right'), '[role="region"][aria-label="Mini chat"]', T('#mc-min')]
      let f = await r.page.evaluate(squeezeFn, args).catch(() => null); let h = shot.h
      for (let i = 0; i < 3 && f?.column && Math.abs(f.column - COLUMN_HEIGHT[shot.name]) > 2; i++) {
        h = fitHeight(h, f.column, COLUMN_HEIGHT[shot.name])
        await r.page.setViewportSize({ width: shot.w, height: h }); await sleep(800)
        f = await r.page.evaluate(squeezeFn, args).catch(() => null)
      }
      notes.push(...(f?.column && Math.abs(f.column - COLUMN_HEIGHT[shot.name]) <= 2 ? [] : [`right column ${f?.column ?? '?'} px, the mockup's is ${COLUMN_HEIGHT[shot.name]} px`]))
      r.check(`${shot.name}: the mini chat is squeezed to its bar (46 px, chevron up) at the mockup's column height (viewport ${shot.w}x${h})`, squeezedChat(f), JSON.stringify(f))
    }
    // the pointer off the pane: a card that collapsed under the last click keeps no hover fill in the picture
    await r.page.mouse.move(0, 0)
    const file = join(dir, `${shot.name}.png`)
    const facts = shot.facts === 'chat' ? await r.page.evaluate(chatFactsExpr(PANE)).catch(e => ({ error: String(e) })) : undefined
    await r.page.screenshot(shot.freeze ? { path: file, animations: 'disabled' } : { path: file })
    const { against, file: mock, looked } = counterpartFile(shot)
    pairs.push({ name: shot.name, set: shot.set, app: file, against, mockup: mock, looked, notes,
      ...(facts ? { facts } : {}), ...(shot.deviation ? { deviation: shot.deviation } : {}) })
    if (shot.scrollTo || shot.scrollEnd || shot.steps) r.check(`${shot.name}: scroll and interaction steps done`, notes.length === 0, notes.join(' | '))
    await probeNow(r, shot.name, { full: a.full, network: 'scripted' })
    if (a.rm) {
      const max = await r.page.evaluate(animationsFn, animationsArgs(3000))
      r.check(`${shot.name}: reduced motion, 0 pane animations`, max === 0, `${max} at most`)
    }
    if (shot.set === 'headline' && a.scn === 'general' && !a.rm) await jumpProbe(r, `${shot.name}-motion`, 8000, { full: a.full })
    if (a.full) await setFullscreen(r.page, false)
  }
  if (rmOn) await r.page.emulateMedia({ reducedMotion: 'no-preference' })
  if (theme !== 'light') { await closePaneLayers(r.page); await setTheme(r.page, 'light') }
  if (routed) { gate.release(); await r.page.unroute(isChunk).catch(() => {}) }
  r.save('pairs.json', pairs)
  // a picture whose scenario was already playing while the rig laid the pane out is later in the scenario than its
  // mockup picture: such a pair shows two states, not two renderings, and cannot be signed off
  r.check(HOLD_CHECK, unheld.length === 0, unheld.length ? `${unheld.length} of ${pairs.length} not held${routed ? '' : ' (L11_HOLD=0 or no request interception)'}: ${unheld.slice(0, 8).join(', ')}${unheld.length > 8 ? ', ...' : ''}` : `${pairs.length} pictures`, { on: 'script' })
  const missing = pairs.filter(p => !p.mockup)
  r.check('every app picture has its counterpart picture (newest parity round)', missing.length === 0, missing.length ? `${missing.length} of ${pairs.length} missing, first looked for: ${missing[0].looked ?? 'no parity/round-N folder'}` : `${pairs.length} pairs`, { on: 'script' })
  const harnessOnly = pairs.filter(p => p.against === 'harness').length
  r.note(`${pairs.length} app pictures (${harnessOnly} paired with the harness: no mockup counterpart); ${missing.length} without their counterpart picture (render them with: node cortex-next/parity/shots.cjs --target=mockup, and --target=harness --set=settings)`)
  // reviewer sign-off, bound to each app picture's hash
  const hashes = Object.fromEntries(pairs.map(p => [p.name, createHash('sha256').update(readFileSync(p.app)).digest('hex')]))
  r.save('signoff-template.json', Object.fromEntries(pairs.map(p => [p.name, { verdict: null, app: hashes[p.name], against: p.against, by: null, note: null }])))
  if (r.quick) { r.note('quick form: no reviewer sign-off asked (the full run binds it to the picture hashes)'); return }
  const file = signoffFile()
  let book = null
  try { book = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null } catch (e) { r.note(`sign-off file ${file} unreadable: ${e.message}`) }
  const v = signoffVerdict(pairs.map(p => p.name), hashes, book)
  const name = 'reviewer sign-off on every picture pair (bound to the picture hash)'
  if (v.verdict === 'pending') r.pending(name, `${v.detail}; pairs in ${join(r.shotsDir, 'pairs.json')}, template in ${join(r.shotsDir, 'signoff-template.json')}, sign-off file ${file}`)
  else r.check(name, v.verdict === 'ok', v.detail)
}
