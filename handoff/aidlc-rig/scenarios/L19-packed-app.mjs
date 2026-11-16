// L19 (MASTER-PLAN F.2, A.6 desktop packaging, A22): the packed desktop app with a throwaway home (the lane's) and
// the same model route: /aidlc on, the setup click, one turn that calls aidlc_status, the pane fetches a snapshot.
// Proves the packed app runs a real AIDLC turn with the bundled kit from app.asar.unpacked.
// The app: L19_APP=<path to the packed Cortex .exe>, else the newest win-unpacked build under cortex/apps/desktop
// (dist, release, out, and the package command's .desktop-build/targets/win-x64/unsigned-artifacts, requests/A22.md
// item 14). The app starts without AIDLC_KIT, and GET /api/aidlc/kit must name the bundled kit inside
// <folder of the executable>/resources/app.asar.unpacked (requests/A22.md item 18, the rule of A22's
// apps/desktop/scripts/aidlc-kit-unpack.mjs bundledKitFound).
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { MODEL_TRIGGER, apiGet, backToSession, composer, currentModelOf, dismissNotice, openPane, paneState, sessionId, sleep, until, visible } from '../lib/app.mjs'
import { connect, detach } from '../lib/browser.mjs'
import { activate, called, installedReply, openWorkspaceSession, prompt, resultsOk, said } from './common.mjs'

export const meta = {
  id: 'L19', title: 'Packed desktop app runs a real AIDLC turn',
  proves: 'the packed app runs a real AIDLC turn with the bundled kit from app.asar.unpacked',
  needs: ['A10', 'A11', 'A20', 'A22'], minutes: 15,
  manual: true,
  server: {},
}

/** The first model of the rendered profile as the model picker names it (config/cordis.patch.yml: "DeepSeek: DeepSeek V4.1 Flash 1017"). */
export const PROFILE_MODEL = /DeepSeek V4\.1 Flash 1017$/u
export const ROUTE_CHECK = 'the packed app uses the rendered model route (the model picker names the profile model)'
/**
 * Does the model picker of the packed app name the model of the profile the rig rendered for it? `label` is the
 * trigger's accessible name (null: no picker). A packed app that did not load profiles/desktop of the lane home has
 * no model or another one, and a prompt sent then would test nothing (or spend on another model). Pure.
 */
export function routeVerdict(label) {
  const current = currentModelOf(label)
  if (current && PROFILE_MODEL.test(current)) return { ok: true, detail: current }
  return { ok: false, detail: `${label === null ? 'no model picker in the app window' : `the picker names ${current ?? 'no model'}`}; expected the rendered profile model (DeepSeek V4.1 Flash 1017). The packed app did not load <lane home>/profiles/desktop/cordis.patch.yml: check CORTEX_HOME and the profile name of the packed build` }
}

/** Where the packed app's builds are looked for under cortex/apps/desktop. */
export const APP_ROOTS = ['dist', 'release', 'out', join('.desktop-build', 'targets', 'win-x64', 'unsigned-artifacts')]

/**
 * Did the packed host find the bundled kit? (pure; A22 aidlc-kit-unpack.mjs bundledKitFound): `answer` is the
 * GET /api/aidlc/kit answer { status, body }; the kit must be ok, from source "bundled", with its root inside
 * <folder of the executable>/resources/app.asar.unpacked. `retry`: asking again can help (no 200 yet, or not ok).
 */
export function bundledKit(answer, exe) {
  const b = answer?.body && typeof answer.body === 'object' ? answer.body : null
  if (answer?.status !== 200 || !b) return { ok: false, retry: true, detail: `HTTP ${answer?.status ?? 0}` }
  const expected = join(dirname(resolve(exe)), 'resources', 'app.asar.unpacked')
  const root = typeof b.root === 'string' && b.root ? b.root : null
  const inside = root !== null && !relative(expected, resolve(root)).startsWith('..') && !/^[a-z]:/iu.test(relative(expected, resolve(root)))
  const detail = `kit ok ${b.ok}, source ${b.source}, root ${root ?? 'none'}`
  if (b.source !== 'bundled') return { ok: false, retry: false, detail: `${detail}; the kit must be the bundled one` }
  if (root !== null && !inside) return { ok: false, retry: false, detail: `${detail}; the kit must be inside ${expected}` }
  if (b.ok !== true || root === null) return { ok: false, retry: true, detail }
  return { ok: true, retry: false, detail }
}

function findApp(cortex) {
  if (process.env.L19_APP) return existsSync(process.env.L19_APP) ? process.env.L19_APP : null
  const roots = APP_ROOTS.map(d => join(cortex, 'apps', 'desktop', d)).filter(existsSync)
  const found = []
  const walk = (d, depth) => { if (depth < 0) return; for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p, depth - 1); else if (/\.exe$/iu.test(e.name) && /win-unpacked/iu.test(d) && !/uninstall|elevate|crashpad/iu.test(e.name)) found.push(p) } }
  for (const r of roots) walk(r, 4)
  return found.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0] ?? null
}

export async function run(r) {
  const exe = findApp(r.cfg.cortex)
  if (!exe) { r.pending('packed app', `no packed app found under ${join(r.cfg.cortex, 'apps', 'desktop')}: build it there with "pnpm run package:win:x64:dir --unsigned", or set L19_APP to the full path of the packed app's .exe`, { on: 'env' }); return }
  r.note(`app: ${exe}`)
  const kit = join(exe, '..', 'resources', 'app.asar.unpacked')
  r.check('the kit ships as real files under app.asar.unpacked', existsSync(kit) && readdirSync(kit, { recursive: true }).map(String).some(f => /@cortex[\\/]aidlc[\\/]kit[\\/]aidlc[\\/]cli[\\/]__main__\.py$/u.test(f)), kit, { on: 'product' })
  r.startServer({ fresh: true, wipe: true, renderOnly: true, profileName: 'desktop' })
  const app = spawn(exe, [`--remote-debugging-port=${r.cfg.cdp}`, `--user-data-dir=${r.cfg.profile}`], {
    // never AIDLC_KIT: the packed host must find its bundled kit by itself; never ELECTRON_RUN_AS_NODE (the app would
    // start as plain Node). CORTEX_DESKTOP_SKIP_PROTOCOL_CLIENT: a test start does not register the cortex:// link
    // handler on this machine. RIG_MODEL_*: the model route for the profile's replay-compat plugin (start.ps1 sets
    // the same two for a lane server).
    env: (({ AIDLC_KIT: _kit, ELECTRON_RUN_AS_NODE: _node, ...rest }) => ({
      ...rest, CORTEX_HOME: r.cfg.home, CORTEX_DESKTOP_SKIP_PROTOCOL_CLIENT: '1',
      RIG_MODEL_ID: r.cfg.model.id, RIG_MODEL_ENDPOINT: `${r.cfg.model.baseURL.replace(/\/+$/u, '')}/chat/completions`,
    }))(process.env), detached: false, stdio: 'ignore',
  })
  try {
    const up = await until(async () => { const x = await fetch(`http://127.0.0.1:${r.cfg.cdp}/json/version`); return x.ok }, { timeout: 90000, every: 1000 })
    r.check('the packed app starts with remote debugging on the lane port', !!up, `CDP ${r.cfg.cdp}`, { on: 'product' })
    if (!up) return
    const c = await connect(r.cfg)
    r.browser = c.browser
    // the lane's console collector on the app's CDP port: without it the run-end console check has nothing to read
    // (it is then recorded as pending, lib/scenario.mjs watchConsole)
    if (!(await r.watchConsole())) r.note(`console: ${r.consoleUnwatched}`)
    r.page = await until(async () => { for (const p of c.ctx.pages()) if (await p.locator('[data-composer-input], [aria-label^="Describe what you want"]').count()) return p; return null }, { timeout: 90000, every: 1000 })
    if (!r.page) { r.check('the app window shows a composer', false, '', { on: 'product' }); return }
    await composer(r.page).waitFor({ timeout: 30000 }); await dismissNotice(r.page)
    // where the packed host found its kit, before any session (a cold first Python start may need a second ask)
    let kitAns = null; let kv = null
    await until(async () => { kitAns = await apiGet(r.page, '/api/aidlc/kit').catch(e => ({ status: 0, body: null, error: e.message })); kv = bundledKit(kitAns, exe); return kv.ok || !kv.retry ? true : null }, { timeout: 60000, every: 5000 })
    r.check('the packed host uses the bundled kit from app.asar.unpacked (GET /api/aidlc/kit, no AIDLC_KIT)', !!kv?.ok, kv?.detail ?? 'no answer', { on: 'product' })
    await openWorkspaceSession(r, 'l19-desktop')
    // before any prompt: the app must run on the model route the rig rendered into profiles/desktop
    let route = routeVerdict(null)
    await until(async () => { const t = visible(r.page, MODEL_TRIGGER); route = routeVerdict((await t.count()) ? await t.getAttribute('aria-label').catch(() => null) : null); return route.ok ? true : null }, { timeout: 30000, every: 1000 })
    r.check(ROUTE_CHECK, route.ok, route.detail, { on: 'env' })
    if (!route.ok) { await r.shot('00-wrong-model-route').catch(() => {}); return }
    await activate(r, { apply: true })
    const sid = await sessionId(r.page); const s0 = Date.now()
    const t = await prompt(r, 'Call the aidlc_status tool once, then answer in one short sentence: is the AIDLC lifecycle installed and what is its current phase?', { timeout: 300000 })
    r.check('the AIDLC turn finishes in the packed app', t >= 0, '', { on: 'model' })
    // from the session log (the lane home is the app's CORTEX_HOME): the tool call and the model's own answer
    await called(r, 'one real AIDLC turn called aidlc_status', /^aidlc_status$/u, { since: s0, sid })
    await resultsOk(r, 'the aidlc_status result is not an error', /^aidlc_status$/u, { since: s0, sid })
    await said(r, 'the model answered from the tool (installed)', installedReply, { since: s0, sid })
    const snap = await r.snapshot(-1, sid).catch(e => ({ status: 0, error: e.message }))
    r.check(`the pane's snapshot route answers in the desktop shell`, snap.status === 200, `status ${snap.status}${snap.error ? ' ' + snap.error : ''}`, { on: 'product' })
    // the pane itself fetches it: reload the window (a first paint fetches the full body), bring the session back and
    // open the pane with the response watched; then the pane must draw the run
    const fetched = r.page.waitForResponse(x => /\/api\/aidlc\/snapshot\?/u.test(x.url()) && x.status() === 200, { timeout: 90000 }).then(() => true, () => false)
    await r.page.reload({ waitUntil: 'domcontentloaded' })
    r.check('the session comes back after a reload of the app window', await backToSession(r.page, sid), sid, { on: 'product' })
    const how = await openPane(r.page).catch(e => `failed: ${String(e?.message ?? e).split('\n')[0]}`)
    r.note(`desktop pane via ${how}`)
    const drawn = await until(async () => { const s = await paneState(r.page); return s.present && s.screen === 'pane' ? s : null }, { timeout: 30000, every: 500 })
    const seen = await fetched
    r.check('the pane fetches a snapshot and draws the run in the packed app (screen=pane)', !!drawn && seen, drawn ? `snapshot response seen: ${seen}` : `last: ${JSON.stringify(await paneState(r.page)).slice(0, 200)}`, { on: 'product' })
    await r.shot('01-desktop-pane')
  } finally {
    if (r.browser) await detach(r.browser); r.browser = null; r.page = null
    spawnSync('taskkill', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' })
    await sleep(1500)
  }
}
