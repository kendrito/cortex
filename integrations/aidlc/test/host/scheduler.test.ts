// The kit queue of one workspace (MASTER-PLAN A.3 Scheduler, D.2 "Kit calls").
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { GateKey } from '../../src/contract/index.js'
import { buildKitCall } from '../../src/kit/index.js'
import type { KitCall, KitOutcome } from '../../src/kit/index.js'
import { gatePrints, inputsPrint, WorkspaceHub } from '../../src/host/hub.js'
import {
  BACKSTOP_STATUS_INTERVAL_MS, campaignJunitDir, campaignJunitGlob, campaignResultsSpec, CHECK_MAX_WAIT_MS, CHECK_QUIET_MS, gateInputs, gatesTouched, KitScheduler, newestCheckAt, NOT_SET_UP_REASON,
  promptLogDir, RESULTS_SPEC_MAX, STATUS_MIN_INTERVAL_MS,
} from '../../src/host/scheduler.js'
import { watchTargets } from '../../src/host/watcher.js'
import type { WatchFn } from '../../src/host/watcher.js'
import { MemoryWorkspaceFs, resolveConfig } from '../../src/snapshot/index.js'
import type { WorkspaceFiles } from '../../src/snapshot/index.js'
import { CONFIG, generalCheckJson, rooted, ROOT } from '../fixtures/workspaces/general.js'
import { AT, failed, fakeRunner, flush, generalAnswer, manualClock, ok } from './helpers.js'

function setup(answer = generalAnswer) {
  const clock = manualClock()
  const runner = fakeRunner(answer)
  let changed = 0
  let print = 'head|1'
  const scheduler = new KitScheduler({
    root: 'C:/w', runner, clock, changed: () => { changed += 1 },
    fingerprint: async () => print,
  })
  return { clock, runner, scheduler, changed: () => changed, setPrint: (p: string) => { print = p } }
}

const kinds = (calls: { call: KitCall }[]): string[] => calls.map(c => c.call.kind === 'check' ? `check:${c.call.gate ?? 'all'}` : c.call.kind)

test('status and resume: one start per 2 s under churn, exactly one follow-up after a call in flight', async () => {
  const gate: { release: (() => void) | null } = { release: null }
  const s = setup((ws, call) => call.kind === 'status' ? new Promise<KitOutcome>(resolve => { gate.release = () => resolve(generalAnswer(ws, call) as KitOutcome) }) : generalAnswer(ws, call))
  const first = s.scheduler.refreshStatus()
  await flush()
  for (let i = 0; i < 20; i++) void s.scheduler.refreshStatus()
  assert.deepEqual(kinds(s.runner.calls), ['status', 'resume'])
  gate.release!()
  await first
  await flush()
  // The follow-up waits for the 2 s spacing.
  assert.deepEqual(kinds(s.runner.calls), ['status', 'resume'])
  s.clock.advance(STATUS_MIN_INTERVAL_MS)
  await flush()
  gate.release?.()
  await flush()
  assert.deepEqual(kinds(s.runner.calls), ['status', 'resume', 'status', 'resume'])
  assert.ok(s.scheduler.kit.status !== null && s.scheduler.kit.resume !== null)
  assert.ok(s.changed() >= 1)
  // Nothing else is scheduled once quiet.
  s.clock.advance(60_000)
  await flush()
  assert.equal(s.runner.calls.length, 4)
})

test('changed paths mark only their gates; the config or an unknown path marks every gate', () => {
  const inputs = gateInputs('aidlc', { requirements: 'docs/requirements', design: 'docs/design' })
  assert.deepEqual(gatesTouched(['aidlc/plans/plan-x.md'], inputs, 'aidlc/aidlc.config.toml'), ['planning', 'audit'])
  assert.deepEqual(gatesTouched(['docs/requirements/a.md'], inputs, 'aidlc/aidlc.config.toml'), ['intake', 'validation'])
  assert.deepEqual(gatesTouched(['aidlc/aidlc.config.toml'], inputs, 'aidlc/aidlc.config.toml').length, 8)
  assert.deepEqual(gatesTouched([null], inputs, 'aidlc/aidlc.config.toml').length, 8)
  assert.deepEqual(gatesTouched(['src/main.ts'], inputs, 'aidlc/aidlc.config.toml'), [])
})

test('checks run per touched gate after 5 s of quiet, one at a time, skipped when the fingerprint is unchanged', async () => {
  let running = 0
  let most = 0
  const s = setup(async (ws, call) => {
    running += 1
    most = Math.max(most, running)
    await new Promise(resolve => setImmediate(resolve))
    running -= 1
    return generalAnswer(ws, call)
  })
  s.scheduler.filesChanged(['aidlc/plans/plan-x.md'])
  s.clock.advance(CHECK_QUIET_MS - 1)
  await flush()
  assert.equal(s.runner.calls.length, 0)
  s.scheduler.filesChanged(['aidlc/plans/plan-x.md'])
  s.clock.advance(CHECK_QUIET_MS)
  await flush(20)
  assert.deepEqual(kinds(s.runner.calls), ['check:planning', 'check:audit'])
  assert.equal(most, 1)
  assert.ok(s.scheduler.kit.checks.planning !== undefined)
  // Same fingerprint: no new process.
  s.scheduler.filesChanged(['aidlc/plans/plan-x.md'])
  s.clock.advance(CHECK_QUIET_MS)
  await flush(20)
  assert.equal(s.runner.calls.length, 2)
  assert.equal(s.scheduler.counts.skippedByFingerprint, 2)
  // A new fingerprint: the gate runs again.
  s.setPrint('head|2')
  s.scheduler.filesChanged(['aidlc/plans/plan-x.md'])
  s.clock.advance(CHECK_QUIET_MS)
  await flush(20)
  assert.equal(s.runner.calls.length, 4)
})

test('a full check marks every gate running, then keeps every result', async () => {
  const s = setup()
  const done = s.scheduler.check()
  assert.equal(Object.keys(s.scheduler.inFlight()).length, 8)
  assert.equal(s.scheduler.checkState.running, true)
  await done
  assert.equal(s.scheduler.checkState.running, false)
  assert.equal(Object.keys(s.scheduler.inFlight()).length, 0)
  assert.equal(Object.keys(s.scheduler.kit.checks).length, 8)
})

test("a full check with a synchronous installed source still marks every gate running before it yields", async () => {
  const clock = manualClock()
  const runner = fakeRunner(generalAnswer)
  const scheduler = new KitScheduler({ root: 'C:/w', runner, clock, changed: () => undefined, fingerprint: async () => 'head|1', installed: () => true })
  const done = scheduler.check()
  assert.equal(Object.keys(scheduler.inFlight()).length, 8)
  assert.equal(scheduler.checkState.running, true)
  await done
  assert.equal(Object.keys(scheduler.inFlight()).length, 0)
  assert.equal(Object.keys(scheduler.kit.checks).length, 8)
  // An async source is still honoured (awaited), and a rejecting one counts as set up.
  const later = new KitScheduler({ root: 'C:/w', runner, clock, changed: () => undefined, fingerprint: async () => 'head|1', installed: async () => false })
  await later.check()
  assert.equal(later.counts.skippedNotSetUp, 1)
  assert.equal(later.counts.checks, 0)
  const rejecting = new KitScheduler({ root: 'C:/w', runner, clock, changed: () => undefined, fingerprint: async () => 'head|1', installed: () => Promise.reject(new Error('stat failed')) })
  await rejecting.check()
  assert.equal(rejecting.counts.skippedNotSetUp, 0)
  assert.equal(rejecting.counts.checks, 1)
})

test('a kit failure sets the state with the call and its timeout; a success clears it; Retry closes the circuit', async () => {
  const s = setup((ws, call) => call.kind === 'status' ? failed('status', 'kit-timeout', 'timed out after 30 s') : generalAnswer(ws, call))
  await s.scheduler.refreshStatus()
  assert.equal(s.scheduler.state.ok, false)
  assert.equal(s.scheduler.state.reason?.code, 'kit-timeout')
  assert.equal(s.scheduler.state.failedCall, 'aidlc status')
  assert.equal(s.scheduler.state.failedSeconds, 30)
  assert.ok(s.scheduler.kit.resume !== null, 'the other result is kept')
  s.runner.answer = generalAnswer
  await s.scheduler.retry()
  assert.equal(s.runner.retried, 1)
  assert.equal(s.scheduler.state.ok, true)
})

test('a cancelled or refused call is not a broken kit', async () => {
  const s = setup((_ws, call) => failed(call.kind, call.kind === 'status' ? 'cancelled' : 'kit-refused'))
  await s.scheduler.refreshStatus()
  assert.equal(s.scheduler.state.ok, true)
})

test('acceptCheck keeps a check run elsewhere as the newest result; junk is refused and changes nothing', async () => {
  const s = setup((ws, call) => call.kind === 'check' ? failed('check', 'kit-exit', 'aidlc check exited 3') : generalAnswer(ws, call))
  await s.scheduler.check()
  assert.equal(s.scheduler.state.ok, false)
  assert.equal(s.scheduler.state.failedCall, 'aidlc check')
  const before = s.changed()
  for (const junk of [{ nonsense: true }, { gates: [] }, { gates: [{ gate: 'nope', status: 'PASS' }] }, null, 'x']) {
    assert.equal(s.scheduler.acceptCheck(junk), false, JSON.stringify(junk))
  }
  assert.equal(s.scheduler.state.ok, false, 'junk never clears a check failure')
  assert.equal(s.scheduler.state.asOf, null)
  assert.equal(Object.keys(s.scheduler.kit.checks).length, 0)
  assert.equal(s.changed(), before, 'no rebuild for junk')
  const json = (generalAnswer('C:/w', { kind: 'check' }) as { json: unknown }).json
  assert.equal(s.scheduler.acceptCheck(json), true)
  assert.equal((Object.keys(s.scheduler.kit.checks) as GateKey[]).length, 8)
  assert.equal(s.scheduler.state.ok, true, 'a real result clears the check failure')
})

test('one check at a time: quiet drain, a requested check and the tool check never overlap', async () => {
  let running = 0
  let most = 0
  const s = setup(async (ws, call) => {
    if (call.kind !== 'check') return generalAnswer(ws, call)
    running += 1
    most = Math.max(most, running)
    for (let i = 0; i < 3; i++) await new Promise(resolve => setImmediate(resolve))
    running -= 1
    return generalAnswer(ws, call)
  })
  s.scheduler.filesChanged(['aidlc/plans/plan-x.md'])
  s.clock.advance(CHECK_QUIET_MS)
  // The drain takes the prints first (R4-4); wait until its first gate is with the runner.
  for (let i = 0; i < 200 && running === 0; i++) await Promise.resolve()
  assert.equal(running, 1, 'the drain runs its first gate')
  // The drain has started its first gate; a request and the tool arrive at once.
  const requested = s.scheduler.check('implementation')
  const tool = s.scheduler.runExclusive({ kind: 'check', gate: 'design' })
  // The quiet timer fires again while the drain runs: still one drain, one lane.
  s.scheduler.filesChanged(['docs/design/hld/a.md'])
  s.clock.advance(CHECK_QUIET_MS)
  const outcome = await tool
  await requested
  await flush(40)
  assert.equal(outcome.ok, true)
  assert.equal(most, 1, 'the runner never ran two checks at once')
  // In lane order. The tool's result covers every gate, so the drain's next gate (audit) and the
  // design gate dirtied meanwhile need no process of their own.
  assert.deepEqual(kinds(s.runner.calls), ['check:planning', 'check:implementation', 'check:design'])
  assert.ok(s.scheduler.kit.checks.design !== undefined, 'the tool result feeds the pane')
  assert.deepEqual(s.scheduler.pendingChecks, [])
  assert.deepEqual(s.scheduler.inFlight(), {})
})

test('the tool check takes its turn after a full check and is cancelled with its signal', async () => {
  const order: string[] = []
  const s = setup(async (ws, call, signal) => {
    if (call.kind !== 'check') return generalAnswer(ws, call)
    order.push(`start:${call.gate ?? 'all'}`)
    await new Promise(resolve => setImmediate(resolve))
    if (signal?.aborted === true) return failed('check', 'cancelled')
    order.push(`end:${call.gate ?? 'all'}`)
    return generalAnswer(ws, call)
  })
  const full = s.scheduler.check()
  const controller = new AbortController()
  const tool = s.scheduler.runExclusive({ kind: 'check', gate: 'planning' }, controller.signal)
  controller.abort()
  await full
  const outcome = await tool
  assert.deepEqual(order, ['start:all', 'end:all', 'start:planning'])
  assert.equal(outcome.ok, false)
  assert.equal(s.scheduler.state.ok, true, 'a tool failure does not mark the kit broken')
})

test('dispose stops every timer', () => {
  const s = setup()
  s.scheduler.filesChanged([null])
  assert.equal(s.clock.pending(), 1)
  s.scheduler.dispose()
  assert.equal(s.clock.pending(), 0)
})

// ---- campaign JUnit files for the validation gate (requests A13 item 8, A11 item 4) ---------------

const checkCalls = (calls: { call: KitCall }[]): Extract<KitCall, { kind: 'check' }>[] => calls.flatMap(c => c.call.kind === 'check' ? [c.call] : [])

test('campaign results: the repo test results first, then each campaign JUnit glob once; null when none runs or a repo path is not plain', () => {
  const geo = '.cortex/aidlc/campaigns/camp-geo/junit/*.xml'
  assert.equal(campaignJunitGlob('camp-geo'), geo)
  assert.equal(campaignJunitDir('camp-geo'), '.cortex/aidlc/campaigns/camp-geo/junit')
  assert.equal(campaignJunitGlob('a b/c'), '.cortex/aidlc/campaigns/a%20b%2Fc/junit/*.xml', 'the folder name the campaign store uses')
  assert.equal(campaignResultsSpec('build/junit.xml', []), null, 'no campaign: the kit reads its own setting')
  assert.equal(campaignResultsSpec(undefined, ['camp-geo']), geo)
  assert.equal(campaignResultsSpec('', ['camp-geo']), geo)
  assert.equal(campaignResultsSpec(' build/junit.xml , reports/**/*.xml,', ['camp-b', 'camp-a', 'camp-b']),
    'build/junit.xml,reports/**/*.xml,.cortex/aidlc/campaigns/camp-a/junit/*.xml,.cortex/aidlc/campaigns/camp-b/junit/*.xml')
  assert.equal(campaignResultsSpec(['x.xml', 3, 'y.xml,z.xml'], ['c']), 'x.xml,y.xml,z.xml,.cortex/aidlc/campaigns/c/junit/*.xml')
  assert.equal(campaignResultsSpec([geo], ['camp-geo']), geo, 'a glob the repo already lists is not repeated')
  for (const bad of ['/srv/junit.xml', 'C:/out/junit.xml', 'c:junit.xml', '../out/junit.xml', 'out/../../junit.xml', '~/junit.xml', '\\\\share\\junit.xml', 'out/a\u0001.xml']) {
    assert.equal(campaignResultsSpec(bad, ['c']), null, `never less evidence than the kit reads itself: ${JSON.stringify(bad)}`)
  }
  assert.equal(campaignResultsSpec('x'.repeat(RESULTS_SPEC_MAX), ['c']), null, 'too long for the call layer')
  // Every value it gives is one the kit call layer passes as given.
  const spec = campaignResultsSpec('build/junit.xml', ['camp-geo', 'a b'])!
  assert.ok(buildKitCall({ kind: 'check', gate: 'validation', results: spec }).args.includes(`--results=${spec}`))
  assert.ok(buildKitCall({ kind: 'check', results: spec }).args.includes(`--results=${spec}`))
})

test('a validation or full check carries the campaign results; other gates, an explicit value, no campaign and a failing source do not', async () => {
  const clock = manualClock()
  const runner = fakeRunner()
  const spec = 'build/junit.xml,.cortex/aidlc/campaigns/c/junit/*.xml'
  let source: () => Promise<string | null> = async () => spec
  let print = 'head|1'
  const scheduler = new KitScheduler({ root: 'C:/w', runner, clock, changed: () => {}, fingerprint: async () => print, results: () => source() })
  await scheduler.check('validation')
  await scheduler.check('planning')
  await scheduler.check()
  await scheduler.runExclusive({ kind: 'check', gate: 'validation' })
  await scheduler.runExclusive({ kind: 'check' })
  await scheduler.runExclusive({ kind: 'check', gate: 'validation', results: 'mine.xml' })
  await scheduler.runExclusive({ kind: 'check', gate: 'design' })
  assert.deepEqual(checkCalls(runner.calls).map(c => [c.gate ?? 'all', c.results ?? null]), [
    ['validation', spec], ['planning', null], ['all', spec], ['validation', spec], ['all', spec], ['validation', 'mine.xml'], ['design', null],
  ])
  // The quiet drain: a changed validation input checks the gate with the results too. The change moves
  // the print, as it does in a real workspace.
  print = 'head|2'
  scheduler.filesChanged(['docs/requirements/REQ-001.md'])
  clock.advance(CHECK_QUIET_MS)
  await flush(20)
  assert.deepEqual(checkCalls(runner.calls).slice(7).map(c => [c.gate ?? 'all', c.results ?? null]), [['intake', null], ['validation', spec]])
  assert.equal(scheduler.counts.resultsPassed, 5)
  source = async () => null
  await scheduler.check('validation')
  source = async () => { throw new Error('config unreadable') }
  await scheduler.check('validation')
  assert.deepEqual(checkCalls(runner.calls).slice(-2).map(c => c.results ?? null), [null, null])
  assert.equal(scheduler.counts.resultsPassed, 5)
  assert.equal(scheduler.state.ok, true)
  scheduler.dispose()
})

test('hub: a session campaign adds its JUnit folder to the validation inputs and its files, after the repo test results, to a validation check', async () => {
  const fs = new MemoryWorkspaceFs(rooted({ 'aidlc/aidlc.config.toml': '\ufeff[paths]\ntest_results = "build/junit.xml"  # the repo tests\n' }))
  const runner = fakeRunner()
  const clock = manualClock()
  const hub = new WorkspaceHub(ROOT, { fs, runner, clock, watchFn: null, now: () => AT }, () => {})
  hub.sessions.add('s1')
  hub.sessions.add('s2')
  assert.ok(!hub.inputs().validation.some(path => path.startsWith('.cortex/')))
  await hub.scheduler.check('validation')
  assert.equal(checkCalls(runner.calls).at(-1)!.results, undefined, 'no campaign: the kit reads its own setting')

  hub.noteCampaign('s1', 'camp-geo')
  hub.noteCampaign('s2', 'camp-geo')
  assert.deepEqual(hub.campaignIds(), ['camp-geo'])
  assert.ok(hub.inputs().validation.includes('.cortex/aidlc/campaigns/camp-geo/junit'))
  for (const gate of ['intake', 'design', 'planning', 'implementation', 'integration', 'deployment', 'audit'] as const) {
    assert.ok(!hub.inputs()[gate].some(path => path.startsWith('.cortex/')), gate)
  }
  assert.deepEqual(gatesTouched(['.cortex/aidlc/campaigns/camp-geo/junit/geo-core.xml'], hub.inputs(), 'aidlc/aidlc.config.toml'), ['validation'])
  await hub.scheduler.check('validation')
  assert.equal(checkCalls(runner.calls).at(-1)!.results, 'build/junit.xml,.cortex/aidlc/campaigns/camp-geo/junit/*.xml')
  await hub.scheduler.check('planning')
  assert.equal(checkCalls(runner.calls).at(-1)!.results, undefined)

  // One session leaves: the other still runs the campaign. Then it stops (cancelled): no results.
  hub.leave('s1')
  assert.deepEqual([...hub.sessions], ['s2'])
  assert.deepEqual(hub.campaignIds(), ['camp-geo'])
  hub.noteCampaign('s2', null)
  assert.deepEqual(hub.campaignIds(), [])
  await hub.scheduler.check()
  assert.equal(checkCalls(runner.calls).at(-1)!.results, undefined)
  hub.dispose()
})

test("hub: a campaign that starts or stops re-checks a cached validation result on the next drain, even with no newer JUnit file", async () => {
  // The JUnit file is written first, so it is older than the validation inputs: it adds no newer mtime.
  const fs = new MemoryWorkspaceFs(rooted({
    '.cortex/aidlc/campaigns/camp-geo/junit/geo-core.xml': '<testsuites/>\n',
    'aidlc/aidlc.config.toml': '[paths]\ntest_results = "build/junit.xml"\n',
    'aidlc/tasks/task-1-x.md': '# Task 1\n',
  }))
  const runner = fakeRunner()
  const clock = manualClock()
  const hub = new WorkspaceHub(ROOT, { fs, runner, clock, watchFn: null, now: () => AT }, () => {})
  hub.sessions.add('s1')
  const validationChecks = (): (string | null)[] => checkCalls(runner.calls).filter(c => c.gate === 'validation').map(c => c.results ?? null)
  const drain = async (): Promise<void> => { hub.poke(); clock.advance(CHECK_QUIET_MS); await flush(80) }

  await drain()
  assert.deepEqual(validationChecks(), [null], 'first drain: every gate is checked, no campaign')
  assert.ok(hub.scheduler.kit.checks.validation !== undefined)
  const skipped = hub.scheduler.counts.skippedByFingerprint
  await drain()
  assert.deepEqual(validationChecks(), [null], 'nothing changed: the cached result stands')
  assert.ok(hub.scheduler.counts.skippedByFingerprint > skipped)

  const glob = 'build/junit.xml,.cortex/aidlc/campaigns/camp-geo/junit/*.xml'
  hub.noteCampaign('s1', 'camp-geo')
  await drain()
  assert.deepEqual(validationChecks(), [null, glob], 'the campaign started: re-checked with its JUnit files')
  await drain()
  assert.deepEqual(validationChecks(), [null, glob], 'same evidence: skipped')

  // A campaign whose JUnit folder is still empty changes the evidence too.
  hub.noteCampaign('s1', 'camp-new')
  await drain()
  assert.deepEqual(validationChecks(), [null, glob, 'build/junit.xml,.cortex/aidlc/campaigns/camp-new/junit/*.xml'])

  hub.noteCampaign('s1', null)
  await drain()
  assert.deepEqual(validationChecks(), [null, glob, 'build/junit.xml,.cortex/aidlc/campaigns/camp-new/junit/*.xml', null], 'cancelled: re-checked, no results')
  await drain()
  assert.equal(validationChecks().length, 4, 'and cached again')
  hub.dispose()
})

test("not set up: no status, resume or check reaches the kit (its config-not-found exit would open the circuit); setup brings them back", async () => {
  const clock = manualClock()
  const runner = fakeRunner()
  let installed = false
  let changed = 0
  const scheduler = new KitScheduler({
    root: 'C:/w', runner, clock, changed: () => { changed += 1 },
    fingerprint: async () => 'head|1',
    installed: () => installed,
  })
  // Every path that would call the kit: refreshes under churn, the quiet drain, a request, Retry, the tool.
  for (let round = 0; round < 3; round++) {
    void scheduler.refreshStatus()
    scheduler.filesChanged([null])
    clock.advance(STATUS_MIN_INTERVAL_MS + CHECK_QUIET_MS)
    await flush(20)
  }
  await scheduler.check()
  await scheduler.check('planning')
  const outcome = await scheduler.runExclusive({ kind: 'check', gate: 'validation' })
  assert.equal(outcome.ok, false)
  assert.equal(outcome.ok ? null : outcome.reason, NOT_SET_UP_REASON)
  assert.equal(outcome.ok ? true : outcome.counted, false, 'a skipped call is never counted on the circuit')
  clock.advance(STATUS_MIN_INTERVAL_MS)
  await scheduler.retry()
  await flush(20)
  assert.deepEqual(runner.calls, [], 'no kit process for a repo that is not set up')
  assert.ok(scheduler.counts.skippedNotSetUp >= 6)
  assert.equal(scheduler.state.ok, true, 'a repo not set up is not a kit problem')
  assert.deepEqual(scheduler.pendingChecks, [])
  assert.deepEqual(scheduler.inFlight(), {})
  assert.equal(scheduler.checkState.running, false)
  assert.equal(scheduler.kit.status, null)
  // Set up: the next refresh and drain call the kit again.
  installed = true
  const before = changed
  clock.advance(STATUS_MIN_INTERVAL_MS)
  await scheduler.refreshStatus()
  scheduler.filesChanged(['aidlc/plans/plan-x.md'])
  clock.advance(CHECK_QUIET_MS)
  await flush(20)
  assert.deepEqual(kinds(runner.calls), ['status', 'resume', 'check:planning', 'check:audit'])
  assert.ok(scheduler.kit.status !== null && scheduler.kit.checks.planning !== undefined)
  assert.ok(changed > before)
  scheduler.dispose()
})

test("not set up after an install: earlier results and this queue's call failures are dropped once, a fresh repo rebuilds nothing", async () => {
  const clock = manualClock()
  const runner = fakeRunner()
  let installed = true
  let changed = 0
  const scheduler = new KitScheduler({
    root: 'C:/w', runner, clock, changed: () => { changed += 1 },
    fingerprint: async () => 'head|1',
    installed: () => installed,
  })
  await scheduler.refreshStatus()
  await scheduler.check('planning')
  assert.ok(scheduler.kit.status !== null && scheduler.kit.resume !== null && scheduler.kit.checks.planning !== undefined)
  runner.answer = (_ws, call) => failed(call.kind, 'kit-exit', 'config not found')
  clock.advance(STATUS_MIN_INTERVAL_MS)
  await scheduler.refreshStatus()
  assert.equal(scheduler.state.ok, false)
  assert.match(scheduler.state.failedCall ?? '', /^aidlc (status|resume)$/u)
  // The aidlc folder was removed: nothing is called, the old results and the failure go.
  installed = false
  const calls = runner.calls.length
  clock.advance(STATUS_MIN_INTERVAL_MS)
  const before = changed
  await scheduler.refreshStatus()
  assert.equal(runner.calls.length, calls)
  assert.equal(scheduler.state.ok, true)
  assert.equal(scheduler.kit.status, null)
  assert.equal(scheduler.kit.resume, null)
  assert.deepEqual(scheduler.kit.checks, {})
  assert.equal(changed, before + 1, 'the bodies are told once')
  clock.advance(STATUS_MIN_INTERVAL_MS)
  await scheduler.refreshStatus()
  await scheduler.check('planning')
  assert.equal(runner.calls.length, calls)
  // check() always tells the bodies its lane turn ended; the skipped status refresh adds nothing.
  assert.equal(changed, before + 2)
  // A source that throws counts as set up (the kit is asked, as before this rule).
  const throwing = new KitScheduler({ root: 'C:/w', runner: fakeRunner(), clock, changed: () => undefined, fingerprint: async () => 'h|1', installed: () => { throw new Error('stat failed') } })
  await throwing.refreshStatus()
  assert.equal(throwing.counts.status, 1)
  scheduler.dispose()
  throwing.dispose()
})

test('hub: the kit queue asks the installed source with its own root', async () => {
  const asked: string[] = []
  const runner = fakeRunner()
  const hub = new WorkspaceHub(ROOT, {
    fs: new MemoryWorkspaceFs(rooted({})), runner, clock: manualClock(), watchFn: null, now: () => AT,
    installed: root => { asked.push(root); return false },
  }, () => undefined)
  hub.poke()
  await flush(20)
  assert.ok(asked.length >= 1 && asked.every(root => root === ROOT))
  assert.deepEqual(runner.calls, [])
  hub.dispose()
})

// ---- adversarial round 1: stale marks, backstop spacing, tier-2 refresh, prompt log, fingerprints ---

test('a check whose output cannot be read keeps its gate stale and marks the kit; a failed check stays stale; a readable answer clears both', async () => {
  const s = setup()
  s.scheduler.filesChanged(['aidlc/plans/plan-x.md'])
  s.clock.advance(CHECK_QUIET_MS)
  await flush(20)
  const old = s.scheduler.kit.checks.planning
  assert.ok(old !== undefined)
  assert.equal(s.scheduler.checkState.stale, false)
  // The plan changed and the kit answers, but with output that is not a check result.
  s.setPrint('head|2')
  s.runner.answer = (ws, call) => call.kind === 'check' ? ok('check', 'Traceback (most recent call last)', { nonsense: true }) : generalAnswer(ws, call)
  s.scheduler.filesChanged(['aidlc/plans/plan-x.md'])
  s.clock.advance(CHECK_QUIET_MS)
  await flush(20)
  assert.equal(s.scheduler.kit.checks.planning, old, 'the old result stays, with its own time')
  assert.deepEqual([...s.scheduler.pendingChecks].sort(), ['audit', 'planning'])
  assert.equal(s.scheduler.checkState.stale, true, 'shown stale, never as current')
  assert.equal(s.scheduler.state.ok, false)
  assert.equal(s.scheduler.state.reason?.code, 'kit-output')
  assert.match(s.scheduler.state.failedCall ?? '', /^aidlc check --gate (planning|audit)$/u)
  // A failed call keeps the gate stale too (the failure is on the kit state as before).
  s.runner.answer = (ws, call) => call.kind === 'check' ? failed('check', 'kit-exit', 'aidlc check exited 3') : generalAnswer(ws, call)
  s.scheduler.filesChanged(['aidlc/plans/plan-x.md'])
  s.clock.advance(CHECK_QUIET_MS)
  await flush(20)
  assert.deepEqual([...s.scheduler.pendingChecks].sort(), ['audit', 'planning'])
  assert.equal(s.scheduler.state.reason?.code, 'kit-exit')
  // The kit works again: with the same evidence the gates are still asked (their prints were forgotten).
  s.runner.answer = generalAnswer
  const calls = s.runner.calls.length
  s.scheduler.filesChanged(['aidlc/plans/plan-x.md'])
  s.clock.advance(CHECK_QUIET_MS)
  await flush(20)
  assert.equal(s.runner.calls.length, calls + 2)
  assert.deepEqual(s.scheduler.pendingChecks, [])
  assert.equal(s.scheduler.checkState.stale, false)
  assert.equal(s.scheduler.state.ok, true)
  assert.notEqual(s.scheduler.kit.checks.planning, old)
})

test('a full check whose output cannot be read leaves the gates that were waiting stale', async () => {
  const s = setup((ws, call) => call.kind === 'check' ? ok('check', '', undefined) : generalAnswer(ws, call))
  s.scheduler.filesChanged(['aidlc/plans/plan-x.md'])
  await s.scheduler.check()
  assert.deepEqual([...s.scheduler.pendingChecks].sort(), ['audit', 'planning'])
  assert.equal(s.scheduler.state.reason?.code, 'kit-output')
  assert.equal(s.scheduler.state.failedCall, 'aidlc check')
  s.scheduler.dispose()
})

test('a check answer with no known gate is unreadable: {} and {gates: []} keep the gate stale, mark the kit and set no print', async () => {
  for (const junk of [{}, { gates: [] }, { gates: [{ gate: 'nope', status: 'PASS' }] }]) {
    const s = setup()
    s.scheduler.filesChanged(['aidlc/plans/plan-x.md'])
    s.clock.advance(CHECK_QUIET_MS)
    await flush(20)
    const old = s.scheduler.kit.checks.planning
    assert.ok(old !== undefined)
    s.setPrint('head|2')
    s.runner.answer = (ws, call) => call.kind === 'check' ? ok('check', JSON.stringify(junk), junk) : generalAnswer(ws, call)
    s.scheduler.filesChanged(['aidlc/plans/plan-x.md'])
    s.clock.advance(CHECK_QUIET_MS)
    await flush(20)
    const label = JSON.stringify(junk)
    assert.equal(s.scheduler.kit.checks.planning, old, `${label}: the old result stays`)
    assert.deepEqual([...s.scheduler.pendingChecks].sort(), ['audit', 'planning'], `${label}: still waiting`)
    assert.equal(s.scheduler.checkState.stale, true, `${label}: shown stale`)
    assert.equal(s.scheduler.state.reason?.code, 'kit-output', `${label}: the kit is marked`)
    // Same evidence, the kit answers again: the gates are asked, not skipped by their print.
    s.runner.answer = generalAnswer
    const calls = s.runner.calls.length
    s.scheduler.filesChanged(['aidlc/plans/plan-x.md'])
    s.clock.advance(CHECK_QUIET_MS)
    await flush(20)
    assert.equal(s.runner.calls.length, calls + 2, `${label}: no skip by print`)
    assert.equal(s.scheduler.counts.skippedByFingerprint, 0)
    assert.equal(s.scheduler.checkState.stale, false)
    assert.equal(s.scheduler.state.ok, true)
    s.scheduler.dispose()
  }
})

test('a one-gate check whose answer names only another gate keeps that gate stale and sets no print for it', async () => {
  // Each one-gate check answers with its own gate only (the general answer names all eight).
  const oneGate: typeof generalAnswer = (ws, call) => {
    if (call.kind !== 'check' || call.gate === undefined) return generalAnswer(ws, call)
    const all = generalCheckJson() as { gates: { gate: string }[] }
    const json = { ...all, gates: all.gates.filter(g => g.gate === call.gate) }
    return ok('check', JSON.stringify(json), json, 1)
  }
  const s = setup(oneGate)
  s.scheduler.filesChanged(['aidlc/plans/plan-x.md'])
  s.clock.advance(CHECK_QUIET_MS)
  await flush(20)
  const oldPlanning = s.scheduler.kit.checks.planning
  assert.ok(oldPlanning !== undefined)
  s.setPrint('head|2')
  const design = { schema_version: 1, profile: 'standard', result: 'passed', gates: [{ gate: 'design', state: 'soft', status: 'PASS', findings: [] }] }
  s.runner.answer = (ws, call) => call.kind === 'check' && call.gate === 'planning' ? ok('check', JSON.stringify(design), design) : oneGate(ws, call)
  s.scheduler.filesChanged(['aidlc/plans/plan-x.md'])
  s.clock.advance(CHECK_QUIET_MS)
  await flush(20)
  assert.equal(s.scheduler.kit.checks.planning, oldPlanning, 'planning keeps its old result')
  assert.equal(s.scheduler.kit.checks.design?.status, 'PASS', 'the gate it did judge is kept')
  assert.deepEqual([...s.scheduler.pendingChecks], ['planning'], 'audit was judged; planning still waits')
  assert.equal(s.scheduler.checkState.stale, true)
  // The same print again: planning is asked (no print was set), audit is skipped by its print.
  s.runner.answer = oneGate
  const calls = s.runner.calls.length
  s.scheduler.filesChanged(['aidlc/plans/plan-x.md'])
  s.clock.advance(CHECK_QUIET_MS)
  await flush(20)
  assert.deepEqual(kinds(s.runner.calls.slice(calls)), ['check:planning'])
  assert.equal(s.scheduler.counts.skippedByFingerprint, 1)
  assert.equal(s.scheduler.checkState.stale, false)
  assert.notEqual(s.scheduler.kit.checks.planning, oldPlanning)
  s.scheduler.dispose()
})

test('a backstop starts status at most once per 30 s; a change still goes at the 2 s spacing', async () => {
  assert.equal(BACKSTOP_STATUS_INTERVAL_MS, 30_000, 'two starts a minute: 4 kit processes, 2 left for the prompt log (D.2)')
  const s = setup()
  const statuses = (): number => s.runner.calls.filter(c => c.call.kind === 'status').length
  await s.scheduler.refreshStatus(BACKSTOP_STATUS_INTERVAL_MS)
  assert.equal(statuses(), 1)
  for (let i = 0; i < 14; i++) { s.clock.advance(2_000); void s.scheduler.refreshStatus(BACKSTOP_STATUS_INTERVAL_MS); await flush() }
  assert.equal(statuses(), 1, '14 backstops inside 30 s start nothing')
  s.clock.advance(2_000)
  await flush()
  assert.equal(statuses(), 2, 'one trailing start at the 30 s mark keeps resume fresh')
  // A backstop arms the 30 s timer; a real change brings it forward to the 2 s spacing.
  void s.scheduler.refreshStatus(BACKSTOP_STATUS_INTERVAL_MS)
  s.clock.advance(500)
  void s.scheduler.refreshStatus()
  s.clock.advance(1_500)
  await flush()
  assert.equal(statuses(), 3)
  assert.equal(s.clock.pending(), 0, 'the start covered the backstop timer')
  s.scheduler.dispose()
})

test('the prompt log touches no gate; its folder is left out of the gate prints', async () => {
  const inputs = gateInputs('aidlc', {})
  const ignored = [promptLogDir('aidlc')]
  assert.equal(promptLogDir('aidlc/'), 'aidlc/prompt')
  assert.deepEqual(gatesTouched(['aidlc/prompt/sessions/s1.md', 'aidlc/prompt/responses/0001.md'], inputs, 'aidlc/aidlc.config.toml', ignored), [])
  assert.deepEqual(gatesTouched(['aidlc/prompt'], inputs, 'aidlc/aidlc.config.toml', ignored), [])
  assert.deepEqual(gatesTouched(['aidlc/prompt-notes.md'], inputs, 'aidlc/aidlc.config.toml', ignored), ['audit'], 'only the folder itself')
  assert.deepEqual(gatesTouched(['aidlc/prompt/x.md', 'aidlc/plans/p.md'], inputs, 'aidlc/aidlc.config.toml', ignored), ['planning', 'audit'])
  const fs = new MemoryWorkspaceFs(rooted({ 'aidlc/tasks/task-1-x.md': '# Task 1\n' }))
  const before = await inputsPrint(ROOT, ['aidlc'], fs, ignored)
  fs.write(`${ROOT}/aidlc/prompt/responses/0001.md`, 'a prompt\n')
  assert.deepEqual(await inputsPrint(ROOT, ['aidlc'], fs, ignored), before)
  assert.notDeepEqual(await inputsPrint(ROOT, ['aidlc'], fs), before)
})

test('the gate print sees a deleted or a renamed input (a rename keeps the mtime)', async () => {
  const fs = new MemoryWorkspaceFs(rooted({ 'aidlc/tasks/task-1-x.md': '# Task 1\n', 'aidlc/tasks/task-2-y.md': '# Task 2\n', 'aidlc/plans/plan-a.md': '# Plan\n' }))
  const runner = fakeRunner()
  const clock = manualClock()
  const hub = new WorkspaceHub(ROOT, { fs, runner, clock, watchFn: null, now: () => AT }, () => undefined)
  hub.sessions.add('s1')
  const planning = (): number => runner.calls.filter(c => c.call.kind === 'check' && c.call.gate === 'planning').length
  const drain = async (): Promise<void> => { hub.poke(); clock.advance(CHECK_QUIET_MS); await flush(80) }
  await drain()
  assert.equal(planning(), 1)
  await drain()
  assert.equal(planning(), 1, 'nothing changed: skipped')
  // The newest file stays, so the newest mtime is the same: the count changes.
  const first = await inputsPrint(ROOT, ['aidlc/tasks'], fs)
  fs.remove(`${ROOT}/aidlc/tasks/task-1-x.md`)
  const removed = await inputsPrint(ROOT, ['aidlc/tasks'], fs)
  assert.equal(removed.newest, first.newest)
  assert.equal(removed.count, first.count - 1)
  await drain()
  assert.equal(planning(), 2, 'a deleted input is checked again')
  // A rename that keeps the time and the size: same newest mtime and count, another hash.
  const moved = await fs.stat(`${ROOT}/aidlc/tasks/task-2-y.md`)
  fs.remove(`${ROOT}/aidlc/tasks/task-2-y.md`)
  fs.write(`${ROOT}/aidlc/tasks/done/task-2-y.md`, '# Task 2\n', moved!.mtimeMs)
  const renamed = await inputsPrint(ROOT, ['aidlc/tasks'], fs)
  assert.equal(renamed.newest, removed.newest)
  assert.equal(renamed.count, removed.count)
  assert.notEqual(renamed.hash, removed.hash)
  await drain()
  assert.equal(planning(), 3, 'a renamed input is checked again')
  await drain()
  assert.equal(planning(), 3)
  hub.dispose()
})

/** A hub with a fake watcher armed on the default targets; its listeners by folder, the bursts it re-read. */
function watchedHub() {
  const fs = new MemoryWorkspaceFs(rooted({ 'aidlc/aidlc.config.toml': '[paths]\n', 'aidlc/tasks/task-4-x.md': '# Task 4\n' }))
  const runner = fakeRunner()
  const clock = manualClock()
  const listeners = new Map<string, (event: string, file: string | null) => void>()
  const watchFn: WatchFn = (path, _options, listener) => { listeners.set(path.replace(/\/+$/u, ''), listener); return { close() { /* nothing */ } } }
  const reread: (readonly string[])[] = []
  const hub = new WorkspaceHub(ROOT, { fs, runner, clock, watchFn, now: () => AT }, (_hub, paths) => { if (paths !== null) reread.push(paths) })
  hub.sessions.add('s1')
  hub.watcher!.arm(watchTargets('aidlc', {}))
  const listen = (folder: string) => listeners.get(`${ROOT}/${folder}`)!
  const statuses = (): number => runner.calls.filter(c => c.call.kind === 'status').length
  return { fs, runner, clock, hub, listen, reread, statuses }
}

test('tier 2: campaign ledger appends and the prompt log spawn no status and re-read nothing; a JUnit file still dirties validation', async () => {
  const w = watchedHub()
  assert.equal(w.hub.watcher!.reliable, true)
  for (let i = 0; i < 100; i++) {
    w.listen('.cortex/aidlc/campaigns')('change', 'camp-1/units.jsonl')
    w.clock.advance(600)
    await flush()
  }
  w.listen('aidlc')('change', 'prompt/responses/0001.md')
  w.clock.advance(CHECK_QUIET_MS + 1_000)
  await flush(40)
  assert.equal(w.statuses(), 0, '100 ledger appends over 60 s: no kit status')
  assert.deepEqual(w.reread, [], 'and no workspace re-read')
  assert.equal(w.runner.calls.length, 0, 'nothing touched a gate')
  // A campaign JUnit file is validation evidence: the gate is checked, still without a status call.
  w.hub.noteCampaign('s1', 'camp-1')
  w.listen('.cortex/aidlc/campaigns')('change', 'camp-1/junit/geo.xml')
  w.clock.advance(300 + CHECK_QUIET_MS)
  await flush(40)
  assert.deepEqual(w.runner.calls.map(c => c.call.kind === 'check' ? `check:${c.call.gate ?? 'all'}` : c.call.kind), ['check:validation'])
  w.hub.dispose()
})

test('tier 2: 30 turn-end backstops over 60 s run status at most 3 times; a task file change still refreshes within 2.3 s', async () => {
  const w = watchedHub()
  for (let i = 0; i < 30; i++) {
    w.hub.poke('s1')
    w.clock.advance(1_950)
    await flush()
  }
  assert.ok(w.statuses() <= 3, `${String(w.statuses())} status runs`)
  assert.ok(w.statuses() >= 2, 'resume stays fresh: a start every 30 s')
  // The others of the workspace re-read once per backstop; the caller re-reads itself.
  assert.equal(w.reread.length, 30)
  // A real change: the watcher reports it and status runs at the 2 s spacing.
  w.clock.advance(25_000)
  await flush()
  w.hub.poke('s1')
  await flush()
  const before = w.statuses()
  w.fs.write(`${ROOT}/aidlc/tasks/task-4-x.md`, '# Task 4\n\n## Status:\nin_progress\n')
  w.listen('aidlc')('change', 'tasks/task-4-x.md')
  w.clock.advance(2_300)
  await flush()
  assert.equal(w.statuses(), before + 1)
  w.hub.dispose()
})

test('without a reliable watcher a backstop keeps the 2 s spacing', async () => {
  const runner = fakeRunner()
  const clock = manualClock()
  const hub = new WorkspaceHub(ROOT, { fs: new MemoryWorkspaceFs(rooted({})), runner, clock, watchFn: null, now: () => AT }, () => undefined)
  hub.sessions.add('s1')
  for (let i = 0; i < 10; i++) { hub.poke(); clock.advance(2_000); await flush() }
  assert.ok(runner.calls.filter(c => c.call.kind === 'status').length >= 9)
  hub.dispose()
})

test('newest check time: the newest gate result, null without any', () => {
  assert.equal(newestCheckAt(undefined), null)
  assert.equal(newestCheckAt({}), null)
  const result = (at: string) => ({ status: 'PASS' as const, state: 'hard' as const, findings: [], at, head: null, error: null })
  assert.equal(newestCheckAt({ planning: result('2026-11-13T14:05:00.000Z'), audit: result('2026-11-13T14:07:00.000Z'), design: result('2026-11-13T14:01:00.000Z') }), '2026-11-13T14:07:00.000Z')
})

/**
 * A hub whose watch function behaves like `fs.watch` over the folders that exist: a missing folder
 * throws ENOENT. The workspace has `aidlc/` and `docs/requirements/`, but no `docs/design/hld/`
 * (named by `[paths].design_hld`) and no `.cortex/aidlc/campaigns/` (no campaign ever ran): a
 * general workspace as it really is (defects/pass-7-r2.md N1).
 */
function realShapedHub(existing = new Set(['aidlc', 'docs/requirements'])) {
  const fs = new MemoryWorkspaceFs(rooted({ 'aidlc/aidlc.config.toml': CONFIG, 'aidlc/tasks/task-4-x.md': '# Task 4\n', 'docs/requirements/a.md': '# A\n' }))
  const runner = fakeRunner()
  const clock = manualClock()
  const opened: string[] = []
  const closed: string[] = []
  const listeners = new Map<string, (event: string, file: string | null) => void>()
  const watchFn: WatchFn = (path, _options, listener) => {
    const rel = path.slice(ROOT.length + 1)
    if (rel !== '' && !existing.has(rel)) throw Object.assign(new Error(`ENOENT: no such file or directory, watch "${path}"`), { code: 'ENOENT' })
    opened.push(rel)
    listeners.set(rel, listener)
    return { close() { closed.push(rel) } }
  }
  const hub = new WorkspaceHub(ROOT, { fs, runner, clock, watchFn, now: () => AT }, () => undefined)
  hub.sessions.add('s1')
  const files = { root: ROOT, installed: true, aidlcRoot: 'aidlc', config: resolveConfig(CONFIG) } as unknown as WorkspaceFiles
  hub.noteFiles(files)
  const statuses = (): number => runner.calls.filter(c => c.call.kind === 'status').length
  return { fs, runner, clock, hub, files, existing, opened, closed, listeners, statuses }
}

test('N1: a real-shaped workspace (no campaign ledger folder, a missing [paths] folder) keeps the 30 s backstop pace and its watches', async () => {
  const w = realShapedHub()
  assert.equal(w.hub.watcher!.reliable, true)
  // docs/verification: the default RTM waivers folder is a watch target (requests/A05.md item 5).
  assert.deepEqual(w.hub.watcher!.missingFolders, ['.cortex/aidlc/campaigns', 'docs/design/hld', 'docs/verification'])
  // 30 turn ends over 60 s: each pokes the hub and refreshes the body (which re-arms the watcher).
  for (let i = 0; i < 30; i++) {
    w.hub.poke('s1')
    w.hub.noteFiles(w.files)
    w.clock.advance(1_950)
    await flush()
  }
  assert.ok(w.statuses() <= 3, `${String(w.statuses())} status runs`)
  assert.ok(w.statuses() >= 2, 'resume stays fresh: a start every 30 s')
  assert.deepEqual([...w.opened].sort(), ['', 'aidlc', 'docs/requirements'], 'each existing folder opened once')
  assert.deepEqual(w.closed, [], 'no watch closed and reopened')
  // The campaign ledger folder appears: the next refresh arms it, without touching the others.
  w.existing.add('.cortex/aidlc/campaigns')
  w.hub.noteFiles(w.files)
  assert.deepEqual([...w.opened].sort(), ['', '.cortex/aidlc/campaigns', 'aidlc', 'docs/requirements'])
  assert.deepEqual(w.closed, [])
  // A real change still refreshes status at the 2 s spacing.
  w.clock.advance(25_000)
  await flush()
  w.hub.poke('s1')
  await flush()
  const before = w.statuses()
  w.listeners.get('aidlc')!('change', 'tasks/task-4-x.md')
  w.clock.advance(2_300)
  await flush()
  assert.equal(w.statuses(), before + 1)
  w.hub.dispose()
  assert.deepEqual([...w.closed].sort(), ['', '.cortex/aidlc/campaigns', 'aidlc', 'docs/requirements'])
})

test('N1: with the AIDLC folder itself missing the backstop keeps the 2 s spacing', async () => {
  const w = realShapedHub(new Set())
  assert.equal(w.hub.watcher!.reliable, false)
  for (let i = 0; i < 10; i++) { w.hub.poke('s1'); w.clock.advance(2_000); await flush() }
  assert.ok(w.statuses() >= 9, `${String(w.statuses())} status runs`)
  w.hub.dispose()
})

// ---- P3R2-3: full checks are coalesced -----------------------------------------------------------

test('P3R2-3: full checks join a queued one, and a running one unless a gate input changed since it started', async () => {
  const held: (() => void)[] = []
  const s = setup((ws, call) => call.kind === 'check'
    ? new Promise<KitOutcome>(resolve => { held.push(() => resolve(generalAnswer(ws, call) as KitOutcome)) })
    : generalAnswer(ws, call))
  const fulls = (): number => s.runner.calls.filter(c => c.call.kind === 'check' && c.call.gate === undefined).length
  // Two sessions on one root close the same task: the second request joins the running check.
  const first = s.scheduler.check()
  await flush()
  const second = s.scheduler.check()
  assert.equal(second, first)
  assert.equal(fulls(), 1)
  // A gate input changes while it runs; three more requests give one more check, which all three share.
  s.scheduler.filesChanged(['aidlc/tasks/task-1-x.md'])
  const more = [s.scheduler.check(), s.scheduler.check(), s.scheduler.check()]
  assert.equal(new Set(more).size, 1)
  assert.equal(fulls(), 1, 'queued behind the running one')
  held.shift()!()
  await first
  await flush()
  assert.equal(fulls(), 2)
  // While the second runs and nothing changed, the finish joins it.
  const finish = s.scheduler.check()
  assert.equal(finish, more[0])
  held.shift()!()
  await Promise.all([...more, finish])
  assert.equal(fulls(), 2, 'five requests, two kit calls')
  assert.equal(s.scheduler.checkState.running, false)
  // Once done, a new request runs a new check.
  const next = s.scheduler.check()
  await flush()
  assert.equal(fulls(), 3)
  held.shift()!()
  await next
  // A gate check is never folded into a full one.
  const gate = s.scheduler.check('planning')
  await flush()
  held.shift()!()
  await gate
  assert.equal(s.runner.calls.filter(c => c.call.kind === 'check' && c.call.gate === 'planning').length, 1)
})

test('P3R2-3: Retry never answers with a full check that started before it', async () => {
  const held: (() => void)[] = []
  const s = setup((ws, call) => call.kind === 'check'
    ? new Promise<KitOutcome>(resolve => { held.push(() => resolve(generalAnswer(ws, call) as KitOutcome)) })
    : generalAnswer(ws, call))
  const fulls = (): number => s.runner.calls.filter(c => c.call.kind === 'check' && c.call.gate === undefined).length
  const running = s.scheduler.check()
  await flush()
  const retry = s.scheduler.retry()
  await flush()
  held.shift()!()
  await running
  await flush()
  assert.equal(fulls(), 2, 'the retry runs its own check')
  held.shift()!()
  await retry
  assert.equal(s.runner.retried, 1)
})

test('N5: a burst that touches no gate and a backstop leave the pending quiet timer alone', async () => {
  const s = setup()
  const checks = (): string[] => kinds(s.runner.calls).filter(kind => kind.startsWith('check'))
  const ledger = ['.cortex/aidlc/campaigns/camp-1/units.jsonl']
  // The plan changes at 0 s; the campaign ledger is written every 2 s and a turn ends every 2 s.
  s.scheduler.filesChanged(['aidlc/plans/plan-x.md'])
  for (let i = 0; i < 2; i++) {
    s.clock.advance(2_000)
    s.scheduler.filesChanged(ledger)
    await flush()
  }
  assert.deepEqual(checks(), [], 'still inside the 5 s quiet of its own change')
  s.clock.advance(1_000)
  await flush(20)
  assert.deepEqual(checks(), ['check:planning', 'check:audit'], 'checked 5 s after its own change')
  // Ledger writes alone, for a minute: nothing is dirty, nothing runs, no timer is left.
  for (let i = 0; i < 30; i++) { s.clock.advance(2_000); s.scheduler.filesChanged(ledger); await flush() }
  assert.equal(checks().length, 2)
  assert.equal(s.clock.pending(), 0)
  // A backstop marks every gate; backstops and ledger writes every 2 s after it move nothing:
  // the drain runs 5 s after the first one (every gate is asked once: the other six have no result yet).
  s.scheduler.filesChanged([null], true)
  for (let i = 0; i < 2; i++) { s.clock.advance(2_000); s.scheduler.filesChanged([null], true); s.scheduler.filesChanged(ledger); await flush() }
  assert.equal(checks().length, 2)
  s.clock.advance(1_000)
  await flush(40)
  assert.equal(checks().length, 2 + 6, 'the two fresh gates are skipped by their print')
  assert.equal(s.scheduler.counts.skippedByFingerprint, 2)
  // Backstops every 2 s for a minute with nothing changed: a drain every 5 s or so, no kit call.
  for (let i = 0; i < 30; i++) { s.clock.advance(2_000); s.scheduler.filesChanged([null], true); await flush(12) }
  s.clock.advance(CHECK_QUIET_MS)
  await flush(20)
  assert.equal(checks().length, 8, 'unchanged prints: no check')
  assert.deepEqual(s.scheduler.pendingChecks, [])
  s.scheduler.dispose()
})

test('N5: gate inputs that keep changing are checked after at most 30 s; a gate left stale is asked again at the slow pace', async () => {
  const s = setup()
  const planning = (): number => kinds(s.runner.calls).filter(kind => kind === 'check:planning').length
  // The plan is rewritten every 2 s: each write restarts the 5 s quiet, up to the cap.
  let n = 0
  for (let t = 0; t < CHECK_MAX_WAIT_MS; t += 2_000) {
    s.setPrint(`head|${String(++n)}`)
    s.scheduler.filesChanged(['aidlc/plans/plan-x.md'])
    assert.equal(planning(), 0, `${String(t)} ms`)
    s.clock.advance(2_000)
    await flush(20)
  }
  assert.equal(planning(), 1, 'checked at the 30 s cap, without a 5 s lull')
  // The next change waits for its own 5 s again.
  s.setPrint('head|next')
  s.scheduler.filesChanged(['aidlc/plans/plan-x.md'])
  s.clock.advance(CHECK_QUIET_MS - 1)
  await flush(20)
  assert.equal(planning(), 1)
  s.clock.advance(1)
  await flush(20)
  assert.equal(planning(), 2)
  // The kit fails: the gates stay stale with no timer. Ledger writes ask again, but only every 30 s.
  s.runner.answer = (ws, call) => call.kind === 'check' ? failed('check', 'kit-exit', 'aidlc check exited 3') : generalAnswer(ws, call)
  s.setPrint('head|broken')
  s.scheduler.filesChanged(['aidlc/plans/plan-x.md'])
  s.clock.advance(CHECK_QUIET_MS)
  await flush(20)
  assert.equal(planning(), 3)
  assert.deepEqual([...s.scheduler.pendingChecks].sort(), ['audit', 'planning'])
  assert.equal(s.clock.pending(), 0)
  for (let i = 0; i < 14; i++) { s.scheduler.filesChanged(['.cortex/aidlc/campaigns/camp-1/units.jsonl']); s.clock.advance(2_000); await flush(12) }
  assert.equal(planning(), 3, '28 s of ledger writes: not asked again yet')
  s.clock.advance(2_000)
  await flush(20)
  assert.equal(planning(), 4, 'asked again 30 s after the first ledger write')
  s.scheduler.dispose()
})

test('N5: hub: a task change during ledger writes and turn ends every 2 s is checked about 5 s later', async () => {
  const w = watchedHub()
  const checks = (): number => w.runner.calls.filter(c => c.call.kind === 'check').length
  w.listen('aidlc')('change', 'tasks/task-4-x.md')
  for (let i = 0; i < 3; i++) {
    w.clock.advance(2_000)
    w.listen('.cortex/aidlc/campaigns')('change', 'camp-1/units.jsonl')
    w.hub.poke('s1')
    await flush(40)
  }
  await flush(80)
  assert.ok(checks() > 0, 'the gates of the task file were checked within 6 s')
  assert.equal(w.hub.kitInputBursts, 1 + checks(), 'one burst reached the kit inputs (the ledger writes did not), plus each check the queue started')
  w.hub.dispose()
})

test('N5: a backstop pulls a quiet timer due more than 5 s away in to 5 s; one due sooner is left alone', async () => {
  const s = setup((ws, call) => call.kind === 'check' ? failed('check', 'kit-exit', 'aidlc check exited 3') : generalAnswer(ws, call))
  const planning = (): number => kinds(s.runner.calls).filter(kind => kind === 'check:planning').length
  // The kit fails: planning and audit stay stale with no timer.
  s.scheduler.filesChanged(['aidlc/plans/plan-x.md'])
  s.clock.advance(CHECK_QUIET_MS)
  await flush(20)
  assert.equal(planning(), 1)
  assert.deepEqual([...s.scheduler.pendingChecks].sort(), ['audit', 'planning'])
  assert.equal(s.clock.pending(), 0)
  s.runner.answer = generalAnswer
  // One ledger burst arms the 30 s timer; a backstop 2 s later (a commit only it can see) pulls it in.
  s.scheduler.filesChanged(['.cortex/aidlc/campaigns/camp-1/units.jsonl'])
  assert.equal(s.clock.pending(), 1)
  s.clock.advance(2_000)
  s.setPrint('head2|1')
  s.scheduler.filesChanged([null], true)
  assert.equal(s.clock.pending(), 1, 'still one timer')
  // A second backstop 2 s after the first finds it due within 5 s and leaves it.
  s.clock.advance(2_000)
  s.scheduler.filesChanged([null], true)
  s.clock.advance(CHECK_QUIET_MS - 2_000 - 1)
  await flush(40)
  assert.equal(planning(), 1, 'not before 5 s after the first backstop')
  s.clock.advance(1)
  await flush(80)
  assert.equal(planning(), 2, 'checked 5 s after the backstop, not 30 s after the ledger burst')
  assert.deepEqual(s.scheduler.pendingChecks, [])
  assert.equal(s.clock.pending(), 0, 'the 30 s timer is gone')
  s.scheduler.dispose()
})

test('N4: hub: a campaign JUnit burst moves the marker when its validation check starts', async () => {
  const w = watchedHub()
  w.hub.noteCampaign('s1', 'camp-1')
  w.listen('.cortex/aidlc/campaigns')('change', 'camp-1/units.jsonl')
  w.clock.advance(300 + CHECK_QUIET_MS)
  await flush(40)
  assert.equal(w.hub.kitInputBursts, 0, 'a ledger append is no kit input and touches no gate')
  w.listen('.cortex/aidlc/campaigns')('change', 'camp-1/junit/geo.xml')
  w.clock.advance(300)
  await flush(20)
  assert.equal(w.hub.kitInputBursts, 0, 'quiet for status: the burst itself does not count')
  w.clock.advance(CHECK_QUIET_MS)
  await flush(40)
  assert.deepEqual(kinds(w.runner.calls), ['check:validation'])
  assert.equal(w.hub.kitInputBursts, 1, 'the check the queue started moved the marker')
  assert.equal(w.statuses(), 0)
  w.hub.dispose()
})

test('N4: hub: a new git HEAD re-checks every gate on the next backstop and moves the marker; a backstop with nothing changed does not', async () => {
  const w = watchedHub()
  const checks = (): number => w.runner.calls.filter(c => c.call.kind === 'check').length
  const drain = async (): Promise<void> => { w.hub.poke(); w.clock.advance(CHECK_QUIET_MS); await flush(80) }
  await drain()
  const first = checks()
  assert.equal(first, 8, 'every gate checked once and printed')
  assert.equal(w.hub.kitInputBursts, first, 'each first check moved the marker; no watcher burst')
  // Nothing changed: the prints stand, no check, the marker stays (also after the 30 s status pace).
  await drain()
  w.clock.advance(BACKSTOP_STATUS_INTERVAL_MS)
  await drain()
  assert.equal(checks(), first)
  assert.equal(w.hub.kitInputBursts, first, 'a backstop with nothing changed is steady')
  // A commit: HEAD is not watched, so only the backstop sees it.
  w.fs.write(`${ROOT}/.git/HEAD`, '4f2a9c0d1e')
  await drain()
  assert.equal(checks(), first * 2, 'every gate checked again')
  assert.equal(w.hub.kitInputBursts, first * 2, 'and the marker moved with each check')
  // An accepted tool result keeps the print taken before it (R4-3): nothing changed, so the next
  // drain asks nothing and the marker stays.
  const outcome = await w.hub.scheduler.runExclusive({ kind: 'check', gate: 'planning' })
  assert.equal(outcome.ok, true)
  assert.equal(w.hub.kitInputBursts, first * 2, 'the tool check itself does not move the marker')
  const before = checks()
  await drain()
  assert.equal(checks(), before, 'the gate of the tool result is not asked again')
  assert.equal(w.hub.kitInputBursts, first * 2)
  // The same after a full check (R4-3).
  await w.hub.scheduler.check()
  const afterFull = checks()
  const marker = w.hub.kitInputBursts
  await drain()
  assert.equal(checks(), afterFull, 'no gate is checked again after a full check with nothing changed')
  assert.equal(w.hub.kitInputBursts, marker)
  w.hub.dispose()
})

test('R4-2: backstops with nothing changed never make the gate check stale; a HEAD change is checked 5 s later', async () => {
  const w = watchedHub()
  const scheduler = w.hub.scheduler
  const checks = (): number => w.runner.calls.filter(c => c.call.kind === 'check').length
  w.hub.poke()
  w.clock.advance(CHECK_QUIET_MS)
  await flush(80)
  const first = checks()
  assert.equal(first, 8)
  // 30 backstops over 60 s: never stale, nothing pending, no check.
  for (let i = 0; i < 30; i++) {
    w.hub.poke()
    assert.equal(scheduler.checkState.stale, false, `backstop ${String(i)} leaves the check current`)
    assert.deepEqual(scheduler.pendingChecks, [])
    w.clock.advance(2_000)
    await flush(20)
  }
  w.clock.advance(CHECK_QUIET_MS)
  await flush(80)
  assert.equal(checks(), first, 'no check with every print unchanged')
  // A HEAD change only a backstop sees is checked 5 s later, with no stale step in between.
  w.fs.write(`${ROOT}/.git/HEAD`, '5e1d2c3b4a')
  w.hub.poke()
  assert.equal(scheduler.checkState.stale, false)
  w.clock.advance(CHECK_QUIET_MS)
  await flush(80)
  assert.ok(checks() > first, 'the new HEAD was checked')
  // A task file burst is a real change: stale until its check.
  w.hub.filesChanged(['aidlc/tasks/task-4-x.md'])
  assert.equal(scheduler.checkState.stale, true)
  w.clock.advance(CHECK_QUIET_MS)
  await flush(80)
  assert.equal(scheduler.checkState.stale, false)
  w.hub.dispose()
})

test('R4-4: one drain over every gate reads each input file once and git HEAD once', async () => {
  const fs = new MemoryWorkspaceFs(rooted({
    'aidlc/aidlc.config.toml': CONFIG,
    ...Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`aidlc/tasks/task-${String(i + 1)}-t.md`, `# Task ${String(i + 1)}\n`])),
    'aidlc/plans/plan-a.md': '# Plan\n', 'aidlc/reviews/r1.json': '{}', 'docs/requirements/REQ.md': '# R\n', 'docs/design/HLD.md': '# D\n',
    '.git/HEAD': 'ref: refs/heads/main\n', '.git/refs/heads/main': '0123456789abcdef\n',
  }))
  const stats = new Map<string, number>()
  const texts = new Map<string, number>()
  const counting = {
    readDir: (path: string) => fs.readDir(path),
    stat: (path: string) => { stats.set(path, (stats.get(path) ?? 0) + 1); return fs.stat(path) },
    readText: (path: string) => { texts.set(path, (texts.get(path) ?? 0) + 1); return fs.readText(path) },
  }
  const inputs = gateInputs('aidlc', { requirements: 'docs/requirements', design: 'docs/design' })
  const gates: GateKey[] = ['intake', 'design', 'planning', 'implementation', 'validation', 'integration', 'deployment', 'audit']
  const prints = await gatePrints(ROOT, gates, inputs, counting, [])
  assert.equal(prints.size, 8)
  assert.ok(stats.size > 40, 'the walk reached the task files')
  assert.ok([...stats.values()].every(n => n === 1), 'every path is stat-ed at most once per drain')
  assert.equal([...texts.entries()].filter(([path]) => path.endsWith('/.git/HEAD')).map(([, n]) => n).reduce((a, b) => a + b, 0), 1, 'HEAD read once')
  // The shared prints equal the prints of each gate alone.
  for (const gate of gates) assert.equal(prints.get(gate), (await gatePrints(ROOT, [gate], inputs, fs, [])).get(gate))
})

test('restore: gate results kept over a restart keep their time, are not stale, and are not checked again while unchanged', async () => {
  // Each one-gate check answers with its own gate only: the probe drain checks the gates that have
  // no result, and an answer naming all eight would overwrite the restored planning result.
  const oneGate: typeof generalAnswer = (ws, call) => {
    if (call.kind !== 'check' || call.gate === undefined) return generalAnswer(ws, call)
    const all = generalCheckJson() as { gates: { gate: string }[] }
    const json = { ...all, gates: all.gates.filter(g => g.gate === call.gate) }
    return ok('check', JSON.stringify(json), json, 1)
  }
  const s = setup(oneGate)
  const at = '2026-11-15T06:27:00.000Z'
  const taken = s.scheduler.restore({ planning: { status: 'PASS', state: 'hard', findings: [], at, head: 'head', error: null } }, { planning: 'head|1' })
  assert.equal(taken, true)
  assert.equal(newestCheckAt(s.scheduler.kit.checks), at)
  assert.equal(s.scheduler.checkState.stale, false, 'a kept result is not shown as out of date')
  s.clock.advance(CHECK_QUIET_MS)
  await flush(40)
  assert.ok(!s.runner.calls.some(c => c.call.kind === 'check' && c.call.gate === 'planning'), 'the unchanged gate is not asked again')
  assert.deepEqual(s.scheduler.printsInHand().planning, 'head|1')
  // A result in hand is never replaced by a kept one.
  assert.equal(s.scheduler.restore({ planning: { status: 'FAIL', state: 'hard', findings: [], at: AT, head: null, error: null } }, {}), false)
  assert.equal(s.scheduler.kit.checks.planning?.status, 'PASS')
  s.scheduler.dispose()
})

test('N4: the queue reports each kit call it starts by itself; the tool check is not one', async () => {
  const clock = manualClock()
  const runner = fakeRunner()
  const host: string[] = []
  const scheduler = new KitScheduler({ root: 'C:/w', runner, clock, changed: () => undefined, fingerprint: async () => 'head|1', hostCall: kind => { host.push(kind) } })
  await scheduler.refreshStatus()
  assert.deepEqual([...host].sort(), ['resume', 'status'])
  scheduler.filesChanged(['aidlc/plans/plan-x.md'])
  clock.advance(CHECK_QUIET_MS)
  await flush(20)
  assert.deepEqual(host.filter(kind => kind === 'check').length, 2)
  await scheduler.check()
  assert.equal(host.length, 5)
  const outcome = await scheduler.runExclusive({ kind: 'check', gate: 'planning' })
  assert.equal(outcome.ok, true)
  assert.equal(host.length, 5, 'a check the model asked for is not host-initiated')
  assert.equal(runner.calls.length, 6)
  scheduler.dispose()
})
