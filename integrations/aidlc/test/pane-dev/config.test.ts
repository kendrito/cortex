// The dev harness side of the per-repo settings (MASTER-PLAN A.8b, owner request item 6) and the two
// requested action fixes (requests/A08a.md item 4: retry while loading; requests/A08c.md item 4: the plan
// overview). Fake timers: nothing waits for real time.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CONFIG_PRESETS, validatePaneInput, validateRepoConfig, validateSetupPlan } from '../../src/contract/index.js'
import type { AidlcSnapshot, RepoConfig, RepoConfigValues } from '../../src/contract/index.js'
import { configFacts, presetIdQuestions, presetValues, unavailablePresets } from '../../src/host/config.js'
import { PROFILE_GATES, PROFILE_REQ } from '../../src/snapshot/index.js'
import { overviewText } from '../../src/pane/components/full/focus.js'
import {
  CONFIG_LOAD_MS, CONFIG_SAVE_MS, createDevActions, DEV_MORE, DEV_PROFILE_GATES, DEV_STRICT_NEW_REPO, DevSource, devConfigValues, devPresetQuestions, devPresetValues,
  formatParams, parseParams, PLAN_OVERVIEW,
} from '../../src/pane/dev/index.js'
import { DESIGN_NO_SIGNOFF } from '../../src/pane/dev/scripts.js'
import { FakeTimers, problems } from './helpers.js'

function make(query: string) {
  const timers = new FakeTimers()
  const src = new DevSource({ params: parseParams(query), timers })
  const toasts: string[] = []
  const actions = createDevActions(src, { toast: t => { toasts.push(t) } })
  return { timers, src, actions, toasts }
}
async function load(m: ReturnType<typeof make>): Promise<RepoConfig> {
  const pending = m.actions.loadConfig(); m.timers.advance(CONFIG_LOAD_MS)
  const config = await pending
  assert.deepEqual(problems(validateRepoConfig(config)), [], 'the read validates')
  return config
}
async function save(m: ReturnType<typeof make>, config: RepoConfig, values: RepoConfigValues) {
  const pending = m.actions.saveConfig(config, values); m.timers.advance(CONFIG_SAVE_MS)
  return pending
}
const offGates = (m: ReturnType<typeof make>): string[] => m.src.get().snapshot!.config!.gates.filter(g => g.state === 'off').map(g => g.key)

test('settings fixture: the preset tables are the host and kit tables', () => {
  for (const preset of CONFIG_PRESETS) assert.deepEqual(devPresetValues(preset, DEV_MORE), presetValues(preset, DEV_MORE), preset)
  for (const profile of ['minimal', 'standard', 'full'] as const) assert.deepEqual(DEV_PROFILE_GATES[profile], PROFILE_GATES[profile], profile)
  assert.equal(unavailablePresets(null).strict, DEV_STRICT_NEW_REPO, "the host's words for Strict on a new repo")
})

test('settings fixture: the preset ID-format questions and the read-only ID formats are the host ones', async () => {
  // the scripted repo keeps both ID formats on auto, so the host reads it as a config with auto identifiers
  const host = (profile: string) => presetIdQuestions(configFacts(`profile = "${profile}"\n\n[identifiers]\nreq_id_format = "auto"\ntest_id_format = "auto"\n`))
  for (const profile of ['minimal', 'standard', 'full'] as const) assert.deepEqual(devPresetQuestions(profile), host(profile), profile)
  const cases: [string, 'minimal' | 'standard' | 'full'][] = [
    ['scn=finished&cfg=light', 'minimal'], ['scn=finished&cfg=balanced', 'standard'], ['scn=finished&cfg=strict', 'full'], ['scn=settings', 'minimal'],
    ['scn=general&at=27', 'standard'],   // no cfg: the scripted state
  ]
  for (const [q, profile] of cases) {
    const config = await load(make(q))
    assert.equal(config.values.profile, profile, q)
    assert.deepEqual(config.presetQuestions, host(profile), `${q}: the host questions`)
    const fixed = new Map(config.fixed.map(l => [l.label, l.value]))
    assert.equal(fixed.get('Requirement ID format'), PROFILE_REQ[profile], `${q}: the requirement ID format follows the profile`)
  }
  const light = await load(make('scn=finished&cfg=light'))
  assert.deepEqual(light.presetQuestions?.balanced, ['Change the test ID format to TEST-(UNIT|INT|E2E)-\\d{4}? Existing test tags will no longer match.'])
  assert.equal(light.presetQuestions?.light, undefined, 'the preset in use asks nothing')
  const strict = await load(make('scn=finished&cfg=strict'))
  assert.equal(new Map(strict.fixed.map(l => [l.label, l.value])).get('Requirement ID format'), 'REQ-CSCI-\\d{2}-\\d{3}', 'Strict: the full-profile format')
  assert.deepEqual((await load(make('scn=notinit'))).presetQuestions, {}, 'a repo not set up has none (the host newRepoConfig)')
})

/** Plays a live scenario through `ms` of fake time; every published snapshot goes to `each`. */
function playLive(m: ReturnType<typeof make>, ms: number, each: (s: AidlcSnapshot) => void): void {
  const off = m.src.subscribe(() => { const s = m.src.get().snapshot; if (s !== null) each(s) })
  m.timers.advance(ms); off()
}
const designCards = (s: AidlcSnapshot): number => s.approvals.filter(a => a.kind === 'design').length

test('settings: with no design sign-off (design approval Off, as Light) only the general run design approval closes at once', () => {
  // a translation campaign asks for its design approval under every setting (A.8b exception, B.4 network consent)
  const cases: [string, boolean][] = [
    ['scn=general&cfg=light', false], ['scn=translation&cfg=light', true],
    ['scn=general&cfg=balanced', true], ['scn=translation&cfg=balanced', true],
    ['scn=general&cfg=custom', true], ['scn=general&cfg=strict', true], ['scn=general', true], ['scn=translation', true],
  ]
  for (const [q, signoff] of cases) {
    const m = make(q)
    let seen = 0; let waitingHuman = false; let past = false; let plain = false; let asked = false
    const early: readonly (string | null | undefined)[] = [null, undefined, 'intake', 'design', 'approval']
    playLive(m, 30000, s => {
      seen += designCards(s)
      if (s.run?.state === 'waiting_human') waitingHuman = true
      if (s.plan !== null || !early.includes(s.run?.phase)) past = true
      // the run keeps only its newest 60 log lines: look at them as they come
      const log = m.src.player.run?.log ?? []
      if (log.some(e => e.text === DESIGN_NO_SIGNOFF)) plain = true
      if (log.some(e => /approval requested|approved by you/u.test(e.text))) asked = true
    })
    if (!signoff) {
      assert.equal(seen, 0, `${q}: no design approval card`)
      assert.equal(waitingHuman, false, `${q}: the run never waits for a person`)
      assert.ok(plain, `${q}: the plain line`)
      assert.equal(asked, false, `${q}: no approval lines`)
      assert.ok(past, `${q}: the run goes on past the design`)
      const promised = (m.src.player.run?.chat ?? []).filter(c => c.text.includes('for you to approve'))
      assert.equal(promised.length, 0, `${q}: no chat message promises an approval that never comes`)
    } else {
      assert.ok(seen > 0, `${q}: the design approval card, as the mockup`)
      assert.ok(waitingHuman, `${q}: waiting for the person`)
      assert.ok(asked && !plain, `${q}: the approval lines, not the plain one`)
    }
  }
  // a boot past the approval step (at=) under Light holds nothing, and no replayed step shows the card
  const at = make('scn=general&at=27&cfg=light')
  assert.equal(at.src.player.waiting, false); assert.equal(designCards(at.src.get().snapshot!), 0)
  assert.ok(at.src.replay().frames.every(f => f.input.snapshot === null || designCards(f.input.snapshot) === 0))
})

test('settings: saving settings with no design sign-off while the approval is open closes it', () => {
  let at = 1
  while (at < 40 && !make(`scn=general&at=${String(at)}`).src.player.waiting) at++
  // a Balanced save keeps it open: design approval by status still needs the person
  const b = make(`scn=general&at=${String(at)}`)
  assert.equal(b.src.player.waiting, true, 'held at the design approval')
  assert.equal(b.src.writeConfig(b.src.readConfig(), devConfigValues('balanced')).ok, true)
  assert.equal(b.src.player.waiting, true, 'Balanced: still waiting')
  assert.equal(designCards(b.src.get().snapshot!), 1, 'Balanced: one design card')
  assert.equal(b.src.player.run!.log.some(e => e.text === DESIGN_NO_SIGNOFF), false, 'Balanced: no plain line')
  const m = make(`scn=general&at=${String(at)}`)
  assert.equal(m.src.player.waiting, true, 'held at the design approval')
  assert.equal(designCards(m.src.get().snapshot!), 1)
  const config = m.src.readConfig()
  assert.equal(m.src.writeConfig(config, devConfigValues('light')).ok, true)
  const s = m.src.get().snapshot!
  assert.equal(designCards(s), 0); assert.notEqual(s.run?.state, 'waiting_human')
  assert.equal(m.src.player.run!.log[0]!.text, DESIGN_NO_SIGNOFF)
  m.timers.advance(5000)
  assert.notEqual(m.src.get().snapshot!.plan, null, 'the run goes on to the plan')
})

test('settings: a Light save while the campaign design approval is open keeps it open', () => {
  let at = 1
  while (at < 40 && !make(`scn=translation&at=${String(at)}`).src.player.waiting) at++
  const m = make(`scn=translation&at=${String(at)}`)
  assert.equal(m.src.player.waiting, true, 'held at the campaign design approval')
  assert.equal(designCards(m.src.get().snapshot!), 1)
  assert.equal(m.src.writeConfig(m.src.readConfig(), devConfigValues('light')).ok, true)
  assert.equal(m.src.player.designSignoff, false, 'the saved settings need no general sign-off')
  assert.equal(m.src.player.waiting, true, 'Light: the campaign still waits')
  assert.equal(designCards(m.src.get().snapshot!), 1, 'Light: one design card')
  assert.equal(m.src.get().snapshot!.run?.state, 'waiting_human')
  assert.equal(m.src.player.run!.log.some(e => e.text === DESIGN_NO_SIGNOFF), false, 'Light: no plain line')
  m.timers.advance(5000)
  assert.equal(m.src.player.waiting, true, 'still waiting after time passes')
  assert.equal(designCards(m.src.get().snapshot!), 1, 'still one design card')
  // Request changes under Light: the revised campaign approval opens and waits too
  assert.equal(m.src.requestChanges('Add the overflow rules').ok, true)
  m.timers.advance(700 + 1200 + 1500 + 1000 + 10)
  assert.equal(m.src.player.waiting, true, 'the revised campaign approval waits')
  assert.equal(m.src.player.run!.approval?.title, 'The revised design is ready for your approval')
  assert.equal(designCards(m.src.get().snapshot!), 1, 'the revised design card')
  assert.equal(m.src.player.run!.log.some(e => e.text === DESIGN_NO_SIGNOFF), false, 'revised: no plain line')
})

test('settings: URL parameters (scn=settings, cfg, layer) and their round trip', () => {
  const s = parseParams('scn=settings')
  assert.deepEqual([s.scenario, s.cfg, s.layer], ['finished', 'custom', 'settings'], 'the settings scenario: the finished run, Custom settings, layer open')
  assert.deepEqual(parseParams(formatParams(s)), s)
  assert.deepEqual([parseParams('scn=settings&cfg=light').cfg, parseParams('scn=settings&layer=none').layer], ['light', null])
  assert.deepEqual([parseParams('cfg=balanced').cfg, parseParams('cfg=balanced').layer], ['balanced', null])
  assert.equal(parseParams('cfg=heavy').cfg, null)
  assert.equal(parseParams('layer=settings&scn=general').layer, 'settings')
  assert.equal(parseParams('').cfg, null)
})

test('settings: every state reads as a valid RepoConfig with the expected preset and changed keys', async () => {
  const cases: [string, RepoConfig['preset'], string[]][] = [
    ['scn=finished&cfg=light', 'light', []], ['scn=finished&cfg=balanced', 'balanced', []], ['scn=finished&cfg=strict', 'strict', []],
    ['scn=settings', 'custom', ['gates.validation', 'human_required_gates']],
    // no cfg: the scripted runs own settings (standard gates, design approval by record, the scripts mode)
    ['scn=general&at=27', 'custom', ['mode', 'design_precondition']],
  ]
  for (const [q, preset, differs] of cases) {
    const config = await load(make(q))
    assert.equal(config.exists, true, q); assert.equal(config.preset, preset, q); assert.deepEqual(config.differs, differs, q)
    assert.ok(config.nonce !== null && config.hash !== null, `${q}: a set-up repo can be saved`)
    assert.equal(config.path, 'aidlc/aidlc.config.toml')
    assert.ok(config.fixed.length > 0, `${q}: read-only lines`)
  }
  const n = await load(make('scn=notinit'))
  assert.equal(n.exists, false); assert.equal(n.preset, 'light', 'a new repo preselects Light'); assert.equal(n.values.mode, 'assisted')
  assert.deepEqual(n.values.human_required_gates, []); assert.equal(n.nonce, null); assert.equal(n.hash, null)
  assert.equal(n.unavailable?.strict, DEV_STRICT_NEW_REPO)
  assert.deepEqual(n.defaults, { label: 'Default for new repos', profile: 'minimal', mode: 'assisted', preset: 'light' })
})

test('settings: the snapshot follows saved settings, and keeps the mockup gates without them', () => {
  const plain = make('scn=general&at=31')
  assert.equal(plain.src.get().snapshot!.config!.profile, 'standard'); assert.deepEqual(offGates(plain), [])
  const light = make('scn=general&at=31&cfg=light')
  const snap = light.src.get().snapshot!
  assert.deepEqual(problems(validatePaneInput(light.src.get())), [])
  assert.equal(snap.config!.profile, 'minimal'); assert.equal(snap.config!.design_approval, 'off')
  assert.deepEqual(offGates(light), ['intake', 'design', 'validation', 'integration', 'deployment'], 'Light: five gates off')
  for (const t of snap.tasks!) {
    for (const g of t.gates) if (g.state === 'off') { assert.equal(g.status, 'skip'); assert.equal(g.top, null); assert.equal(g.findingCount, 0) }
  }
  for (const key of ['intake', 'design', 'validation', 'integration', 'deployment'] as const) assert.equal(snap.health.check.gates[key] ?? 'SKIP', 'SKIP', key)
  assert.ok(snap.health.check.failing_hard.length === 0, 'no gate blocks under Light')
})

/** The first general step at which Task 43's Implementation gate stands as asked (no saved settings). */
function firstAt(pred: (status: string, previous: number) => boolean): number {
  for (let at = 1; at <= 40; at++) {
    const t = make(`scn=general&at=${String(at)}`).src.player.run?.tasks.find(x => x.id === 43)
    const g = t?.gates['G-IMP']
    if (g !== undefined && pred(g.status, (g.previous ?? []).length)) return at
  }
  throw new Error('no such step in the general script')
}

test('settings: under Light a failed Implementation gate reads as a warning, and the check does not fail (host rule)', () => {
  const at = firstAt(status => status === 'fail')
  const plain = make(`scn=general&at=${String(at)}`).src.get().snapshot!
  const g0 = plain.tasks!.find(t => t.id === 43)!.gates.find(g => g.key === 'implementation')!
  assert.equal(g0.status, 'fail', 'without saved settings: the mockup status')
  assert.equal(plain.health.check.result, 'failed', 'without saved settings: the mockup check')
  const m = make(`scn=general&at=${String(at)}&cfg=light`)
  const snap = m.src.get().snapshot!
  assert.deepEqual(problems(validatePaneInput(m.src.get())), [])
  const g = snap.tasks!.find(t => t.id === 43)!.gates.find(x => x.key === 'implementation')!
  assert.equal(g.state, 'soft'); assert.equal(g.status, 'warn', 'a soft gate with errors is a warning')
  assert.equal(g.top?.level, 'error', 'the finding keeps its level, as the host keeps it')
  assert.ok(!Object.values(snap.health.check.gates).includes('FAIL'), 'no FAIL in the check table')
  assert.deepEqual(snap.health.check.failing_hard, [])
  assert.notEqual(snap.health.check.result, 'failed', 'only a hard gate fails the check')
  assert.equal(snap.tasks!.find(t => t.id === 43)!.blocking, null, 'a warning blocks nothing')
})

test('settings: a gate that failed and was then turned off keeps its attempt and previous entries (host nextAttempt)', () => {
  const at = firstAt((_status, previous) => previous > 0)
  const before = make(`scn=general&at=${String(at)}`).src.get().snapshot!.tasks!.find(t => t.id === 43)!.gates.find(g => g.key === 'implementation')!
  assert.ok(before.previous.length > 0 && before.attempt >= 2, 'the mockup history: a failed attempt, then a retry')
  const m = make(`scn=general&at=${String(at)}&cfg=light`)
  // read and save without letting the run clock move (the step stays the one measured above)
  const config = m.src.readConfig()
  const res = m.src.writeConfig(config, { ...config.values, gates: { ...config.values.gates, implementation: 'off' } })
  assert.equal(res.ok, true)
  const snap = m.src.get().snapshot!
  assert.deepEqual(problems(validatePaneInput(m.src.get())), [])
  const g = snap.tasks!.find(t => t.id === 43)!.gates.find(x => x.key === 'implementation')!
  assert.deepEqual([g.state, g.status, g.top, g.findingCount], ['off', 'skip', null, 0])
  assert.equal(g.attempt, before.attempt, 'the attempt is kept')
  assert.deepEqual(g.previous, before.previous, 'the failed attempt stays in previous')
  assert.equal(snap.health.check.gates.implementation ?? 'SKIP', 'SKIP')
})

test('settings: a save applies the values, republishes once, and spends the read', async () => {
  const m = make('scn=settings')
  const config = await load(m)
  const values: RepoConfigValues = { ...config.values, gates: { ...config.values.gates, validation: 'off' }, human_required_gates: [] }
  let notes = 0; const off = m.src.subscribe(() => { notes++ })
  const res = m.src.writeConfig(config, values)
  off()
  assert.equal(res.ok, true); assert.ok(res.ok && res.rev === m.src.get().snapshot!.rev, 'answers the rev of the snapshot that shows it')
  assert.equal(notes, 1, 'one notification for the save')
  assert.ok(offGates(m).includes('validation'))
  const again = await load(m)
  assert.equal(again.preset, 'light', 'the saved values are Light again'); assert.notEqual(again.hash, config.hash, 'the file changed')
  const reused = await save(m, config, values)
  assert.ok(!reused.ok && reused.code === 'bad-nonce', 'a read is spent by one save')
  // an older read with the newest nonce: the file changed under it
  const fresh = await load(m)
  const stale = await save(m, { ...fresh, hash: config.hash }, values)
  assert.ok(!stale.ok && stale.code === 'config-changed')
  const r2 = await load(m)
  const noNonce = await save(m, { ...r2, nonce: null }, values)
  assert.ok(!noNonce.ok && noNonce.code === 'no-nonce')
  const r3 = await load(m)
  const bad = await save(m, r3, { ...values, profile: 'heavy' } as unknown as RepoConfigValues)
  assert.ok(!bad.ok && bad.code === 'bad-values')
  const r4 = await load(m)
  const wf = await save(m, r4, { ...values, mode: 'orchestrated' })
  assert.ok(!wf.ok && wf.code === 'bad-values' && wf.message === 'With workflows is not available in Cortex yet.')
  // the action path end to end: read, wait, save, wait
  const r5 = await load(m)
  const viaAction = await save(m, r5, devConfigValues('balanced'))
  assert.equal(viaAction.ok, true); assert.equal(m.src.get().snapshot!.config!.profile, 'standard')
  assert.equal((await load(m)).preset, 'balanced')
})

test('settings: a save is refused for a repo not set up, and cancelled by a scenario switch', async () => {
  const n = make('scn=notinit')
  const config = await load(n)
  const res = await save(n, config, config.values)
  assert.ok(!res.ok && res.code === 'not-set-up')
  const g = make('scn=settings')
  const c = await load(g)
  const pending = g.actions.saveConfig(c, devConfigValues('balanced'))
  g.timers.advance(100); g.src.start('general')
  const r = await pending
  assert.ok(!r.ok && r.code === 'cancelled'); assert.equal(g.src.savedConfig!.profile, 'minimal', 'nothing was saved')
})

test('settings: setup takes the choice held on the setup card; without one it is the mockup setup', async () => {
  const n = make('scn=notinit')
  const choice = devPresetValues('light')
  const plan = await n.actions.setup(true, choice)
  assert.deepEqual(problems(validateSetupPlan(plan)), [])
  assert.ok('profile' in plan && plan.profile === 'minimal' && plan.mode === 'assisted')
  const done = n.actions.setup(false, choice); n.timers.advance(1000)
  const res = await done
  assert.ok('ok' in res && res.ok)
  assert.equal(n.src.player.scenario, 'general'); assert.equal(n.src.get().snapshot!.config!.profile, 'minimal')
  const o = make('scn=notinit')
  const plain = o.actions.setup(false); o.timers.advance(1000); await plain
  assert.equal(o.src.get().snapshot!.config!.profile, 'standard', 'the scripted settings, as the mockup')
  const wf = await make('scn=notinit').actions.setup(false, { ...choice, mode: 'orchestrated' })
  assert.ok('ok' in wf && !wf.ok && wf.code === 'bad-values')
  // the Light choice: the new run needs no design sign-off
  let cards = 0
  playLive(n, 30000, s => { cards += designCards(s) })
  assert.equal(cards, 0, 'set up with Light: no design approval card')
  // Strict is refused for a new repo before anything is written, in the preview and on consent (host needs-components)
  const st = make('scn=notinit')
  for (const preview of [true, false]) {
    const res = await st.actions.setup(preview, devPresetValues('strict'))
    assert.ok('ok' in res && !res.ok && res.code === 'needs-components' && res.message === DEV_STRICT_NEW_REPO, `preview ${String(preview)}`)
  }
  st.timers.advance(2000)
  assert.equal(st.src.player.scenario, 'notinit', 'nothing was set up')
})

test("retry on \"The plan could not be read\" restarts loading, then the run 1.2 s later, without a toast (mockup retryload)", async () => {
  const m = make('scn=loading')
  m.timers.advance(4000); assert.equal(m.src.player.loadFailed, true)
  const retry = m.actions.retryKit()
  assert.equal(m.src.player.loading, true); assert.equal(m.src.player.loadFailed, false, 'loading again')
  m.timers.advance(1199); assert.equal(m.src.player.scenario, 'loading')
  m.timers.advance(1)
  assert.equal((await retry).ok, true); assert.equal(m.src.player.scenario, 'general')
  assert.deepEqual(m.toasts, [], 'retryload shows no toast')
  const k = make('scn=loading')
  const r2 = k.actions.retryKit(); k.timers.advance(600); k.src.start('translation')
  assert.equal((await r2).ok, false); k.timers.advance(2000); assert.equal(k.src.player.scenario, 'translation', 'a switch wins')
  const kit = make('scn=kit'); const r3 = kit.actions.retryKit(); kit.timers.advance(1200); await r3
  assert.deepEqual(kit.toasts, ['Retrying the kit'], 'the kit card still toasts')
})

test('the plan file carries the mockup "Why this order" paragraph under its overview', async () => {
  const m = make('scn=general&at=27')
  const file = m.src.get().snapshot!.plan!.file
  const md = await m.actions.fetchDoc(file)
  assert.match(md, /^## Overview$/mu)
  assert.equal(overviewText(md), PLAN_OVERVIEW)
  assert.equal(PLAN_OVERVIEW, 'The schema comes first because the writer and the audit log both read it. The backfill job and rate limiting have no dependencies, so they run beside it. The rollout task waits for everything it switches on.')
  assert.match(await m.actions.fetchDoc('docs/design/hld/export-pipeline.md'), /Stand-in text/u, 'other files keep the stand-in')
})
