// L8 (MASTER-PLAN F.2, D.1): rapid updates in the app. The scripted source (devScenarios) plays translation at speed
// 8 (endurance=1 lifts the mockup's speed clamp of 4; it changes nothing else for translation) and general at speed 4,
// docked and full screen. Probes at target under load, the final state is not dropped, long tasks recorded.
//
// What L8 proves and where the rest is proven (L8-av1):
// - "L2's busiest window": probed inside L2 itself, while two or more agents are live (L02-long-run.mjs
//   `busiestWindow`: movement, long tasks and the C.2 probes), since only L2 has that window.
// - "Commit times within D.1": React commit times cannot be read in the built app (no Profiler in a production
//   bundle). They are measured in the harness by A09 (reports/A09-p3.md: p95 1.5 ms docked and 1.8 ms full screen at
//   the 400-agent speed-60 run, against the D.1 budget); L8 cites that measurement in a note and records, in the app,
//   what can be measured there: long tasks, frame rate and the longest frame gap of each run.
// - D.2 "Body fetch" (asserted in L2 and L8): on the scripted source the pane must fetch NO body at all, so the
//   host's fetch counters must not move during a run; L8 reads them before and after each run. The median patch
//   size and answer time are asserted in L2, where patches flow.
// - The final picture is taken once the pane has come to rest (common.mjs nowWhole), and a Now card whose text is
//   cut off fails its own check: the first run's picture cut "Nothing needed from you." in half.
// - The jump thresholds are NOT loosened: the 92 to 138 px snaps of L8-av1 are real movement.
// - A machine shared with other lanes distorts the frame figures (fps 93 and a 3.3 s gap with no long task while
//   three lanes ran): the run notes the load it saw, and a frame gap over 1 s with no long task is reported as a
//   pending "re-run on a quiet machine", never as a pass.
import { composer, openPane, paneState, scenarioUrl, sessionId, setFullscreen, sleep, until } from '../lib/app.mjs'
import { PANE } from '../lib/probes.mjs'
import { devHaltFn, devSourceFn, jumpProbe, longTasks, needPaneClient, nowWhole, probeNow } from './common.mjs'

export const meta = {
  id: 'L8', defaultOn: 'product', title: 'Rapid updates on the scripted source',
  proves: 'probes at target under load, no dropped final state, long tasks and frame gaps recorded, no body fetch on the scripted source',
  needs: ['A04', 'A20'], minutes: 12,
  // noModel: the scripted source only, no model request, so the start does not ask for the model key (start.ps1 -NoModel)
  server: { devScenarios: true, noModel: true },
}

const RUNS = [
  { name: 'translation', params: { speed: 8, endurance: true }, full: false },
  { name: 'translation', params: { speed: 8, endurance: true, mode: 'full' }, full: true },
  { name: 'general', params: { speed: 4 }, full: false },
  { name: 'general', params: { speed: 4, mode: 'full' }, full: true },
]

/** Where D.1's commit times are measured (cited, not re-measured in the built app). */
export const COMMIT_TIMES = 'commit times within D.1: measured in the harness with the React Profiler (A09, reports/A09-p3.md: p95 1.5 ms docked, 1.8 ms full screen at the 400-agent speed-60 run); the built app has no Profiler, so L8 records long tasks, frame rate and frame gaps instead'

/** The longest gap between two frames that still counts as an undisturbed run (ms). */
export const QUIET_GAP_MS = 1000

/**
 * The machine-load verdict of one run from its jump sample (pure, unit-tested): a frame gap over QUIET_GAP_MS with
 * no long task in the page means the browser was not given the CPU (other lanes), so the frame figures of this run
 * say nothing about the pane. @returns {{ quiet: boolean, why: string }}
 */
export function quietRun(sample, lt) {
  const gap = Number(sample?.maxdt ?? 0)   // lib/probes.mjs jumpStopFn: the longest time between two frames
  if (gap > QUIET_GAP_MS && (lt?.over50 ?? 0) === 0) return { quiet: false, why: `a ${Math.round(gap)} ms frame gap with no long task in the page: the machine was busy elsewhere` }
  return { quiet: true, why: `longest frame gap ${Math.round(gap)} ms, ${lt?.count ?? 0} long task(s)` }
}

/**
 * The stat labels of each scenario's Done card (final mockup nowCard, kind done): the at-rest check asks for all four,
 * so a card cut mid-fold or caught in the next lap of the demo loop cannot pass on its title alone.
 */
export const DONE_STATS = {
  translation: ['lines verified', 'differential cases', 'unsafe blocks', 'parked, bridged'],
  general: ['tasks closed', 'requirements covered', 'agents used', 'elapsed'],
}
/** The Done stat labels missing from a Now card text. Pure. */
export const missingStats = (scenario, text) => (DONE_STATS[scenario] ?? []).filter(l => !String(text ?? '').includes(l))

const fetches = (r, h) => (h ? { full: r.counter(h, 'fetchFull'), patch: r.counter(h, 'fetchPatch'), empty: r.counter(h, 'fetchEmpty') } : null)

export async function run(r) {
  if (!(await needPaneClient(r))) return
  r.note(COMMIT_TIMES)
  // the host counters are read through a session id; the scripted page keeps the session the app opened
  const sid = await sessionId(r.page)
  for (const run of RUNS) {
    const label = `${run.name}-${run.full ? 'full' : 'docked'}`
    // h0 is read through the page (GET /api/aidlc/state), so the scripted network window starts after it: the rig's
    // own counter read is not a request of the pane (L8-aw1: 1 refused in every run)
    const h0 = sid ? await r.health(sid) : null
    const t0 = Date.now()
    await r.page.goto(scenarioUrl(r.page.url(), run.name, run.params), { waitUntil: 'domcontentloaded' })
    await composer(r.page).waitFor({ timeout: 60000 })
    await openPane(r.page)
    if (run.full) await setFullscreen(r.page, true)
    // the dev source the pane plays from (kept on the page for the jump sampler's run count and for the halt below)
    const found = await r.page.evaluate(devSourceFn, PANE).catch(() => null)
    await r.page.evaluate(longTasks.start)
    const sample = await jumpProbe(r, label, 25000, { full: run.full })
    const lt = await r.page.evaluate(longTasks.read)
    r.save(`longtasks-${label}.json`, lt)
    r.note(`${label}: ${lt.count} long tasks, max ${lt.max} ms; fps ${sample?.fps ?? '?'}`)
    const load = quietRun(sample, lt)
    if (!load.quiet) r.pending(`${label}: probes at target under load, on a quiet machine`, `${load.why}; re-run L8 with no other lane running before judging the frame figures`, { on: 'env' })
    // the demo loop restarts the scenario 9 s / speed after its last step (pane/dev/source.ts; 1.1 s at speed 8), so
    // the source is halted the moment Done is first seen, before the at-rest wait and the picture (L8-aw1: the final
    // translation pictures showed the next lap)
    let halt = null
    const done = await until(async () => {
      const s = await paneState(r.page)
      if (!(s.now?.kind === 'done' || /Every unit is verified or parked|All eight gates passed|Every hard gate passed/u.test(s.text))) return null
      halt = found ? await r.page.evaluate(devHaltFn, PANE).catch(e => ({ halted: false, error: String(e?.message ?? e).slice(0, 120) })) : null
      return s
    }, { timeout: 240000, every: 200 })
    r.check(`${label}: the final state is shown (not dropped)`, !!done, done?.now?.text?.slice(0, 100), { on: 'product' })
    if (done) {
      const REST = `${label} final`
      if (!halt?.halted) {
        // without a halt the loop moves the pane on within about a second: an at-rest verdict would judge the next lap
        r.pending(`${REST}: the Now card is whole (nothing of it cut off once the pane is at rest)`, `the scripted source could not be halted at Done (${found ? halt?.error ?? 'no halt' : 'no dev source found: neither window.__aidlcDev nor the Pane source prop'}); the picture is taken at the first Done`, { on: 'script' })
        await r.shot(`final-${label}`, { pane: true })
      } else {
        r.note(`${label}: scripted source halted at Done via ${found} (runs ${halt.runs ?? '?'}, timers left ${JSON.stringify(halt.pending)})`)
        // the picture only once the pane is at rest, and the Now card must be whole in it, its four stat labels included
        const rest = await nowWhole(r, REST)
        const text = (await paneState(r.page)).now?.text ?? ''
        const miss = missingStats(run.name, text)
        r.check(`${REST}: the Done card shows its four stats at rest`, rest.kind === 'done' && miss.length === 0, miss.length ? `missing ${miss.join(', ')}; card: ${text.slice(0, 160)}` : `kind=${rest.kind}`, { on: 'product' })
        await r.shot(`final-${label}`, { pane: true })
      }
    }
    await probeNow(r, label, { full: run.full, network: 'scripted', since: t0 })
    // D.2 "Body fetch" on the scripted source: the pane fetches no body, so the host's fetch counters stand still
    const h1 = sid ? await r.health(sid) : null
    const FETCH = `${label}: the scripted pane fetches no body (host fetchFull, fetchPatch and fetchEmpty unchanged over the run)`
    const a = fetches(r, h0), b = fetches(r, h1)
    if (!a || !b || Object.values(a).some(v => v === null) || Object.values(b).some(v => v === null)) r.pending(FETCH, sid ? 'GET /api/aidlc/state gave no fetch counters' : 'no foreground session id to read the host counters through')
    else r.check(FETCH, a.full === b.full && a.patch === b.patch && a.empty === b.empty, { before: a, after: b }, { on: 'product' })
    if (run.full) await setFullscreen(r.page, false)
    await sleep(300)
  }
}
