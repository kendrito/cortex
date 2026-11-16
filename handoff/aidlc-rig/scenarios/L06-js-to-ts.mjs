// L6 (MASTER-PLAN F.2, B.4a, B.6): translation JavaScript to TypeScript of a small real package with tests and a lock
// file (fixtures/js-units). The full verified loop live: capture, translate, compile and repair, equivalence by the
// unchanged test suite, review, integration; one unit is forced to park (fixtures/js-units/src/signature.js depends
// on its own source text); finish card; offline build by default; no root round and no root tokens while the engine
// owns the loop; the server is restarted once mid-unit and units resume without a goal resume.
//
// Hand-off review 3 round 2 (handoff-3-r2.md, test plan items 1 and 2):
// - the fixture's test script runs the suite in ONE process (lib/installed.mjs SUITE_SCRIPT): plain `node --test`
//   starts a piped child per test file, which the Windows sandbox refuses, so no unit could ever be verified (N1);
// - the run must verify at least one unit (units.jsonl), and the campaign's units.jsonl, summary and evidence folder
//   are copied into the run's evidence folder whatever the outcome (keepCampaign);
// - the restart is made while the unit forced to park (signature) is being translated and its TypeScript twin is on
//   disk (restartMoment); once that unit is parked after the restart, `src/signature.ts` must be gone (N4).
//
// The workspace is an INSTALLED project (S2-7): the js->ts adapter type-checks with the project's own compiler
// through `npm exec --offline --no -- tsc -p tsconfig.json` and never downloads one, and with `node_modules` present
// it runs no install at all (adapters/js-ts.ts). So L6 lays `fixtures/js-units-ts-ready` (tsconfig.json, the
// `typescript` devDependency and its lock entry) over the fixture and copies Cortex's own installed TypeScript into
// `node_modules` with npm-style bin links (lib/installed.mjs; local copy, no network). Before the long run the
// product's own probe (`npm exec --offline --no -- tsc --version`) must answer the seeded version. "Offline build" is
// proven from the product's own evidence: no campaign recorded a dependency fetch (`campaign.json` host.network and
// every unit's `evidence/<unit>.json` .network) and nothing an install touches (node_modules entries, bin links,
// package versions and mtimes, the lock hash) changed.
//
// Equivalence (S1-1): the original `src/<name>.js` stays beside its `.ts` ON PURPOSE (adapters/js-ts.ts); the
// unchanged suite must pass against JavaScript emitted FROM the TypeScript. L6 checks that itself on the finished
// tree (lib/installed.mjs shadowSuite: a temp shadow tree, the translated files emitted with the workspace compiler,
// the suite run there) and, separately, whether the PRODUCT ran its own shadow tree during the campaign
// (`.cortex/aidlc/cache/js-ts`, watched while it runs, since the product deletes it after each run). That second
// check stays red until A13's equivalence step calls `adapter.testPlan` (requests/A23.md 32). The parked unit
// (`signature`) must stay JavaScript: no TypeScript twin left beside it (requests/A23.md 34).
//
// From the live run L6-av1:
// - the request scores 0.80 on the fixture (measured offline with scoreIntent: pair, the whole package, identical
//   behaviour), over the 0.70 enter line, and is sent without waiting for the turn to end;
// - detection is read from the session log's `plugin:aidlc/detect` record (the pane's screen is the setup card then,
//   so a wait on pane text failed while the campaign ran underneath);
// - the workspace gets a git repository with a local identity before the session exists (common.mjs gitIdentity):
//   the kit seeds the tech-lead from it at setup and refuses to record an approval without one;
// - the repo is set up with the default Light preset (the owner's default must work: the campaign raises its own
//   design approval, A13); a run that stays paused after the setup until "Resume" is clicked fails its own check and
//   is then resumed, so the rest can still be judged;
// - every wait after the first approval clicks further design approval cards (one per module task under a sign-off);
// - the 90 s "no root tokens" window starts only when the goal is blocked AND the root turn has ended (the root's
//   last turn ran on for about 100 s after "Translating units" showed); an open root turn is reported on its own;
// - the copied compiler is removed at the end only when the campaign is over (finished or stopped short); while a
//   campaign may still be alive on the lane it is left for the next fresh start (-WipeWorkspaces);
// - after a restart the pane is reopened with retries (common.mjs showPaneWhenReady);
// - D.2 (adv 7-r2): kit calls per minute while the engine owns the loop, and the median patch size and answer time.
import { cpSync, existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { backToSession, sessionId, sleep, stopButton, until, visible } from '../lib/app.mjs'
import {
  PARK_EXPECTED, TS_READY_OVERLAY, campaignHosts, equivalenceVerdict, installedFingerprint, keepCampaign, ledgerFacts, lockedVersion, newestCampaign, offlineVerdict, parkedTwins, provenVerdict,
  readLedger, restartMoment, seedInstalled, shadowRunVerdict, shadowSuite, stoppedShort, translationFacts, tsReady, watchShadowTree,
} from '../lib/installed.mjs'
import {
  aidlcRecords, approveUntil, bodyFetchVerdicts, click, gitIdentity, goesOnAfterSetup, kitRateVerdict, kitSample, needPaneClient, nowIs, openWorkspaceSession, probeNow, promptNoWait, recordVerdicts,
  setUp, showPaneWhenReady, waitPane,
} from './common.mjs'

export const meta = {
  id: 'L6', title: 'Translation JavaScript to TypeScript, restart mid-unit',
  proves: 'full verified loop, parked unit, finish card, offline build, zero root tokens while the engine owns the loop, resume after restart without a goal resume',
  needs: ['A07', 'A10', 'A11', 'A12', 'A13', 'A20'], minutes: 100,
  server: {},
}

/** How long the restart waits for the unit forced to park to be in translation with its twin on disk. */
export const PARK_FLIGHT_WAIT_MS = 20 * 60000
/** How long after the first parked unit the unit forced to park may take to reach `parked` in the ledger. */
export const PARK_LEDGER_WAIT_MS = 60 * 60000
/** The check that the unproven twin of the parked unit is removed (handoff-3-r2 N4). */
export const TWIN_GONE = 'after the restart, the parked unit left no TypeScript twin at its park (src/signature.ts removed)'

/**
 * Keeps the campaign's ledger and evidence with the run (test plan item 1) and judges whether any unit went through
 * the whole loop. Runs whatever ended the campaign part; nothing is recorded when no campaign folder exists.
 */
function keepAndJudge(r, ws) {
  const dir = newestCampaign(ws)
  if (!dir) { r.note('no campaign folder in the workspace: nothing to keep'); return }
  const to = join(r.shotsDir, 'campaign')
  const kept = keepCampaign(dir, to)
  if (kept.length) { r.files.push(to); r.note(`campaign files kept for the judges: ${to} (${kept.join(', ')})`) }
  const v = provenVerdict(ledgerFacts(readLedger(ws)))
  r.check('at least one unit went through the whole verified loop (units.jsonl: verified or integrated)', v.ok, v.detail, { on: 'model' })
}

const usage = (r, sid) => { const pc = sid ? r.projcache(sid) : null; return pc?.tokenUsage ?? pc?.projections?.tokenUsage ?? null }
const goalText = async r => { const g = visible(r.page, '[data-goal-bar]'); return (await g.count()) ? (await g.innerText()).replace(/\s+/gu, ' ') : '' }

/** Removes the copied compiler (24 MB; C: runs nearly full). The next -WipeWorkspaces start removes what is left. */
const dropModules = ws => { try { rmSync(join(ws, 'node_modules'), { recursive: true, force: true }) } catch { /* left for the wipe */ } }

/**
 * Lays the TypeScript-ready overlay over the copied fixture and installs TypeScript from Cortex's own tree. A failure
 * part way (overlay, seed, lock read) removes the partial node_modules before it is rethrown.
 */
function prepareInstalled(r, seen) {
  return ws => {
    seen(ws)
    try {
      cpSync(r.fixture(TS_READY_OVERLAY), ws, { recursive: true })
      const seeded = seedInstalled(ws, r.cfg.cortex, 'typescript')
      const pinned = lockedVersion(readFileSync(join(ws, 'package-lock.json'), 'utf8'), 'typescript')
      r.note(`workspace git identity: ${gitIdentity(ws)}`)
      r.note(`installed typescript ${seeded.version} (bins ${seeded.bins.join(', ')}) from the Cortex tree; the lock pins ${pinned ?? 'nothing'}`)
      if (pinned !== seeded.version) r.note(`the fixture lock pins typescript ${pinned} but Cortex has ${seeded.version}: update fixtures/${TS_READY_OVERLAY} (no install runs either way)`)
    } catch (e) { dropModules(ws); throw e }
  }
}

export const REQUEST = 'Convert this package from JavaScript to TypeScript. Its tests must keep passing unchanged.'

/** Does a `plugin:aidlc/detect` record name a JavaScript to TypeScript translation that was not stopped? Pure. */
export function detectsJsToTs(rec) {
  const d = rec?.data?.detect ?? rec?.data ?? {}
  return d.kind === 'translation' && d.pair?.from === 'JavaScript' && d.pair?.to === 'TypeScript' && d.stopped !== true
}

export async function run(r) {
  if (!(await needPaneClient(r))) return
  // the seeded folder is known from prepare on. The copied compiler is removed here only when no campaign can still
  // be using it: before one started (prepare or the new session threw) or once it is over (`state.over`). A campaign
  // that may still be alive keeps its compiler; the lane's next fresh start wipes the workspaces folder.
  let seeded = null
  const state = { started: false, over: false }
  try {
    const ws = await openWorkspaceSession(r, 'l6-units', r.fixture('js-units'), { prepare: prepareInstalled(r, d => { seeded = d }) })
    await translate(r, ws, state)
  } finally {
    if (seeded && (!state.started || state.over)) dropModules(seeded)
    else if (seeded) r.note('the copied compiler is left in the workspace: the campaign may still be running on the lane (the next fresh start removes it)')
  }
}

async function translate(r, ws, state) {
  // the toolchain is ready offline BEFORE the long run (a missing compiler would stop the campaign at its probe)
  const ready = tsReady(ws)
  if (!r.check('the workspace toolchain is ready offline (npm exec finds the seeded tsc, the untranslated tree type-checks)', ready.ok, ready.detail, { on: 'env' })) return
  const installed0 = installedFingerprint(ws)
  // the product deletes its shadow tree after every run, so it is watched while the campaign runs (event driven)
  const shadow = watchShadowTree(ws)
  try { await campaign(r, ws, installed0, shadow, state) } finally {
    shadow.close()
    try { keepAndJudge(r, ws) } catch (e) { r.note(`campaign files not kept: ${String(e?.message ?? e).split('\n')[0]}`) }
  }
}

async function campaign(r, ws, installed0, shadow, state) {
  // a campaign that stops short (toolchain, tier, agents) ends every long wait at once and fails the run
  const short = () => stoppedShort(campaignHosts(ws))
  const stopped = () => {
    const s = short()
    if (s) { state.over = true; r.check('the campaign did not stop short', false, `${s.id}: ${s.stop.code}: ${String(s.stop.message ?? '').slice(0, 300)}`, { on: 'model' }) }
    return !!s
  }
  const t0 = Date.now()
  state.started = true
  await promptNoWait(r, REQUEST)
  await showPaneWhenReady(r)
  // detection: the session log's detect record (the pane's screen is the setup card at this point)
  const det = await until(async () => { const recs = await aidlcRecords(r, 'detect', { since: t0 }); return recs?.some(detectsJsToTs) ? recs : null }, { timeout: 120000, every: 2000 })
  const DETECT = 'detection: JavaScript to TypeScript campaign detected (detect record in the session log)'
  if (det === null && (await aidlcRecords(r, 'detect', { since: t0 })) === null) r.pending(DETECT, 'the session log could not be read (sessionlog.py)', { on: 'script' })
  else r.check(DETECT, !!det, det ? 'translation JavaScript to TypeScript' : 'no detect record within 120 s of the request', { on: 'product' })
  // a new workspace: the setup card is expected; setUp reads the SETTLED screen and stops the run on anything else
  if (!(await setUp(r))) return
  await goesOnAfterSetup(r)
  if (await waitPane(r, 'campaign design approval (under the default Light setup)', s => nowIs('approval')(s) || !!short(), { on: 'product', timeout: 1500000, every: 5000 })) {
    if (stopped()) return
    await click(r, 'Approve design')
  }
  await showPaneWhenReady(r, { full: true })
  // from here every wait also clicks the design approvals that come per module task (approveUntil)
  const { state: inflight } = await approveUntil(r, 'units in flight', s => /Translating units/iu.test(s.text) || !!short(), { on: 'model', timeout: 1800000, every: 5000 })
  if (stopped()) return
  await r.shot('01-units-in-flight')
  await probeNow(r, 'units in flight', { full: true, since: t0 })
  const sid = await sessionId(r.page)
  // D.2 "Kit calls": one reading a minute while the engine owns the loop: the host's own kit calls of the last minute,
  // the kit input change count (a steady minute is one where it did not move) and the total (kitRateVerdict)
  const kit = []; let most = null; let hostMost = null; let done = null
  const sampler = setInterval(() => {
    r.health(sid).then(h => { if (!h) return; kit.push(kitSample((x, n) => r.counter(x, n), h, Date.now())); most = r.counter(h, 'kitSpawnsPerMinMax') ?? most; hostMost = r.counter(h, 'kitHostPerMinMax') ?? hostMost }, () => {})
  }, 60000)
  try {
    // the engine owns the loop once the goal is blocked and the root's own turn has ended: the window starts there
    const owned = await until(async () => (/blocked|waiting/iu.test(await goalText(r)) && (await stopButton(r.page).count()) === 0 ? true : null), { timeout: 300000, every: 2000 })
    r.check('the root turn ends once the engine owns the loop (goal blocked and no open root turn within 5 min of "Translating units")', owned === true, owned ? `goal bar: "${await goalText(r)}"` : `goal bar: "${await goalText(r)}"; root turn ${(await stopButton(r.page).count()) ? 'still open' : 'closed'}`, { on: 'product' })
    // no root round and no root tokens while the engine owns the loop (root session log; pending when unreadable)
    if (owned) {
      const w0 = Date.now(); const u0 = usage(r, sid); await sleep(90000); const u1 = usage(r, sid)
      await r.checkNoRootTokens('no root tokens while engine-owned units run (90 s, from the goal blocked with no open root turn)', { from: w0, to: Date.now(), sid, usageBefore: u0, usageAfter: u1 })
    } else r.check('no root tokens while engine-owned units run (90 s, from the goal blocked with no open root turn)', false, 'not exercised: the root turn never ended while units were in flight', { on: 'product' })
    r.note(`goal bar while the engine owns the loop: "${await goalText(r)}"`)
    r.check('the goal is blocked while the engine owns the loop', /blocked|waiting/iu.test(await goalText(r)), await goalText(r), { on: 'product' })
    // restart mid-unit: while the unit forced to park is being translated and its twin is on disk (N4); when that
    // moment has passed or does not come in time the restart is still made, and the twin check below says so
    let cut = false
    if (inflight) {
      const moment = () => restartMoment(ledgerFacts(readLedger(ws)), parkedTwins(ws))
      const w0 = Date.now()
      // a moment that has passed or does not come in time is "not exercised" (pending), never a failure of the product
      const gaveUp = () => (moment() === 'late' ? 'that unit was already parked before the restart could be made'
        : Date.now() - w0 >= PARK_FLIGHT_WAIT_MS ? `that unit did not reach translation within ${PARK_FLIGHT_WAIT_MS / 60000} min` : null)
      const m = await approveUntil(r, 'the unit forced to park (signature) is in translation with its TypeScript twin on disk (the restart is made now)',
        () => moment() === 'now' || !!short(), { on: 'model', timeout: PARK_FLIGHT_WAIT_MS + 60000, every: 5000, stopWhen: gaveUp })
      if (stopped()) return
      cut = !!m.state && moment() === 'now'
      r.note(`restart: ${cut ? 'made while the park unit is in translation' : 'made although the park unit is not in translation'}; ledger ${JSON.stringify(ledgerFacts(readLedger(ws)).park)}, twins ${JSON.stringify(parkedTwins(ws))}`)
      await r.restartServer()
      r.check('the session is back in the foreground after the restart', await backToSession(r.page, sid), sid, { on: 'product' })
      await showPaneWhenReady(r, { full: true, timeout: 180000 })
      const g = await goalText(r)
      await approveUntil(r, 'units resume after the restart', s => /Translating units|units verified/iu.test(s.text) || !!short(), { on: 'product', timeout: 600000, every: 5000 })
      if (stopped()) return
      r.check('no goal resume after the restart (goal stays blocked)', !/active/iu.test(g) || /blocked/iu.test(g), g, { on: 'product' })
      await r.shot('02-after-restart')
    }
    const { state: parked } = await approveUntil(r, 'one unit parked (signature depends on its own source)', s => /parked/iu.test(s.text) || !!short(), { on: 'model', timeout: 3 * 3600000, every: 20000 })
    if (stopped()) return
    if (parked) await r.shot('03-parked')
    // N4: once the unit forced to park rests in `parked`, its unproven TypeScript twin must be gone
    const parkRests = () => { const p = ledgerFacts(readLedger(ws)).park; return p.length > 0 && p.every(x => x.state === 'parked') }
    if (parked && !parkRests()) await approveUntil(r, 'the unit forced to park (signature) is parked in units.jsonl', () => parkRests() || !!short(), { on: 'model', timeout: PARK_LEDGER_WAIT_MS, every: 10000 })
    if (stopped()) return
    if (parkRests()) {
      const twins = parkedTwins(ws)
      if (cut) r.check(TWIN_GONE, twins.length === 0, twins.length ? `left beside the JavaScript after the park: ${twins.join(', ')} (the twin was written before the restart)` : `${PARK_EXPECTED.map(b => `src/${b}.ts`).join(', ')} is gone`, { on: 'product' })
      else if (twins.length) r.check(TWIN_GONE, false, `left beside the JavaScript after the park: ${twins.join(', ')} (the restart was not made during that unit's translation)`, { on: 'product' })
      else r.pending(TWIN_GONE, 'not exercised: no twin is left, but the restart was not made while that unit was in translation, so the removal after a restart is not proven', { on: 'model' })
    }
    ;({ state: done } = await approveUntil(r, 'campaign finish card', s => s.now?.kind === 'done' || !!short(), { on: 'model', timeout: 3 * 3600000, every: 30000 }))
    if (stopped()) return
  } finally { clearInterval(sampler) }
  if (done) state.over = true
  await r.shot('04-finished')
  // D.2 budgets the host measures (adv 7-r2): kit calls per minute in steady state, patch size and answer time
  recordVerdicts(r, kitRateVerdict(kit, { most, hostMost }), 'campaign')
  const hEnd = await r.health(sid)
  if (hEnd) recordVerdicts(r, bodyFetchVerdicts((h, n) => r.counter(h, n), hEnd, { patches: r.counter(hEnd, 'fetchPatch') }), 'campaign')
  else for (const n of ['median patch under 4 KB', 'fetch answered from memory in under 5 ms']) r.pending(`campaign: ${n}`, 'GET /api/aidlc/state gave no counters at the end', { on: 'product' })
  const off = offlineVerdict(installed0, installedFingerprint(ws), campaignHosts(ws, { evidence: true }))
  const offName = 'offline build by default: no dependency fetch recorded (campaign or unit evidence), node_modules and lock untouched'
  if (off.verdict === 'pending') r.pending(offName, off.detail, { on: 'script' })
  else r.check(offName, off.verdict === 'ok', off.detail, { on: 'model' })
  r.check('translated sources exist', existsSync(join(ws, 'src', 'slug.ts')) || existsSync(join(ws, 'src', 'index.ts')), '', { on: 'model' })
  // equivalence by the UNCHANGED suite (S1-1): tests byte-identical to the fixture and at least one translation; the
  // original .js stays beside its .ts by design, so the suite is run against JavaScript emitted from the TypeScript
  const facts = translationFacts(ws, r.fixture('js-units'))
  r.note(`translation facts: ${JSON.stringify(facts)}`)
  const eq = equivalenceVerdict(facts)
  r.check('the carried suite is unchanged and at least one source was translated', eq.ok, eq.detail, { on: 'model' })
  // the js->ts bridge is "Stays JavaScript": a parked unit leaves no TypeScript twin (requests/A23.md 34, A13 park)
  const kept = PARK_EXPECTED.map(b => `src/${b}.js`).join(', ')
  r.check('the parked unit stays JavaScript (no TypeScript twin left)', facts.parkedTwins.length === 0,
    facts.parkedTwins.length ? `left beside the JavaScript: ${facts.parkedTwins.join(', ')} (requests/A23.md 34, A13)` : `${kept} has no TypeScript twin`, { on: 'model' })
  const rig = shadowSuite(ws)
  r.check('the unchanged suite passes against JavaScript emitted from the translations (rig shadow tree, offline)', rig.ok, rig.detail, { on: 'model' })
  r.note(`product shadow runs: ${JSON.stringify(shadow.facts())}`)
  // a parked twin is not a translation: it has its own check above, so the product is not asked to have emitted it
  const product = shadowRunVerdict(shadow.facts(), rig.translated.filter(f => !facts.parkedTwins.includes(f)), shadow.error())
  const productName = 'the product proved equivalence in its own shadow tree (adapter.testPlan, every translation emitted there)'
  if (product.verdict === 'pending') r.pending(productName, product.detail, { on: 'script' })
  else r.check(productName, product.verdict === 'ok', product.detail, { on: 'product' })
  if (done) await probeNow(r, 'campaign finished', { full: true, since: t0 })
}
