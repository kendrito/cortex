// The engine bound to the host: role agents through startActivation, drain at capacity, the ledger
// into the pane's block, restart fold, degradation paths and the network consent of B.4.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { CampaignDesign } from '../../src/campaign/index.js'
import { CampaignStore, PARK_OFFLINE, campaignPatch } from '../../src/campaign/index.js'
import { applyCampaignPatch, validateCampaign } from '../../src/contract/index.js'
import type { Campaign } from '../../src/contract/index.js'
import { CampaignRun, blockFileCount } from '../../src/host/campaign/engine.js'
import { ENGINE_BLOCK, TOOLCHAIN_BLOCK } from '../../src/host/campaign/goal.js'
import { DENIED_TOOLS, ROLE_TABLE, unitDirOf } from '../../src/host/campaign/roles.js'
import { AT, ROOT, defaultResponder, detectFor, drain, honestResponder, inner, rig, runningCampaign, settle, syntheticPlan, toolchainReport, writeCapture } from './helpers.js'

const honest = honestResponder

const cargoDesign = (choice: 'allow-listed' | 'offline-only', lock: string | null): CampaignDesign => ({
  network: { choice, registries: [], offlineFirst: lock !== null, lock, vendor: null, ecosystem: 'cargo' },
} as unknown as CampaignDesign)

test('role agents start through startActivation: spawn provider, caller delivery, persona, depth 1, an allow list of file tools (no agents, no shell), an output schema; tagged and drained', async () => {
  const holder: { run: CampaignRun | null } = { run: null }
  const r = rig({ respond: honest(holder) })
  // The parent has every denied tool but job_output, plus ordinary file tools.
  const present = new Set<string>([...DENIED_TOOLS.filter(name => name !== 'job_output'), 'read', 'write', 'campaign_build'])
  r.root.ctx.tools.get = (name: string) => (present.has(name) ? {} : undefined)
  const run = holder.run = await runningCampaign(r, syntheticPlan(2), 'py->go')
  await run.startUnits(r.root)
  await drain(run)
  assert.ok(run.allSettled())
  const specs = r.subagents.specs
  assert.ok(specs.length >= 2 * 3, 'test author, translator and reviewer per body unit')
  const expected = DENIED_TOOLS.filter(name => name !== 'job_output')
  const fileTools = ['read', 'read_image', 'glob', 'grep', 'write', 'edit', 'apply_patch']
  for (const name of ['bash', 'pwsh', 'terminal_open', 'terminal_send', 'terminal_signal', 'terminal_close', 'job_kill', 'subagent', 'workflow', 'spawn_teammate', 'team_task_create', 'send_message', 'ralph', 'create_worktree', 'working_directory', 'create_goal', 'update_goal']) {
    assert.ok(expected.includes(name as never), `${name} is denied`)
  }
  for (const name of ['agent_team', 'terminal_start', 'terminal', 'shell']) assert.ok(!(DENIED_TOOLS as readonly string[]).includes(name), `${name} is not a real tool name`)
  for (const spec of specs) {
    assert.equal(spec.provider, 'spawn')
    assert.equal(spec.delivery, 'caller')
    assert.equal(spec.request.parent, r.root)
    assert.equal(spec.request.maxDepth, 1)
    // R3-9: an allow list of the file tools that exist for the parent; nothing is left to a deny list.
    const filter = spec.request.toolFilter as { allow?: string[]; deny?: string[] }
    assert.equal(filter.deny, undefined)
    assert.ok(Array.isArray(filter.allow) && filter.allow.includes('read'), 'every role may read')
    assert.ok(filter.allow.every(name => fileTools.includes(name) && present.has(name)), `only file tools that exist: ${filter.allow.join(', ')}`)
    assert.ok(!filter.allow.some(name => (DENIED_TOOLS as readonly string[]).includes(name) || name.startsWith('mcp__') || name.startsWith('schedule_')), 'no spawning, shell, scope-leaving, goal, MCP or schedule tool')
    const writes = spec.label.startsWith('Translator') || spec.label.startsWith('Test author')
    assert.deepEqual(filter.allow, writes ? ['read', 'write'] : ['read'], spec.label)
    assert.ok(spec.request.outputSchema !== undefined)
    assert.ok(Object.values(ROLE_TABLE).some(role => role.persona === spec.request.persona))
    assert.ok(spec.request.prompt[0]!.text.includes('campaign_build and campaign_run'))
  }
  // The test author is told the harness contract inside the folders its write scope allows.
  const capture = specs.find(spec => spec.label === 'Test author: src/mod0::f0')!
  const captureText = capture.request.prompt[0]!.text
  const dir = unitDirOf('src/mod0::f0')
  assert.ok(captureText.includes(`${run.relDir}/golden/${dir}/cases.jsonl`), captureText)
  assert.ok(captureText.includes(`${run.relDir}/harness/${dir}/source.py`) && captureText.includes(`${run.relDir}/harness/${dir}/target.py`), captureText)
  assert.match(captureText, /prints exactly one JSON value per input/u)
  assert.match(captureText, /Neither harness may read cases\.jsonl or the golden folder/u)
  assert.match(captureText, /runs both harnesses itself and counts the cases/u)
  assert.match(captureText, /must load and run the unit from its own source \(src\/mod0\.js\) and name that file/u)
  // No verifier when nothing differs: the engine compared every output itself (S1-2).
  assert.deepEqual([...new Set(r.subagents.rolesStarted())].sort(), ['Idiom reviewer', 'Test author', 'Translator'])
  for (const id of ['src/mod0::f0', 'src/mod0::f1']) assert.deepEqual(run.evidence.get(id)!.golden, { matched: 2, total: 2 }, `${id}: matched and total measured by the engine`)
  // The engine ran each unit's source harness (capture), its target harness before the translation
  // when the target was untranslated (R2-2), and the target harness at equivalence, on inputs only.
  const harnessRuns = r.kit.spawner.requests.map(req => inner(req.argv)).filter(argv => argv.some(a => a.endsWith(`/harness/${dir}/source.py`) || a.endsWith(`/harness/${dir}/target.py`)))
  const sourceRuns = harnessRuns.filter(argv => argv.some(a => a.endsWith('/source.py')))
  const targetRuns = harnessRuns.filter(argv => argv.some(a => a.endsWith('/target.py')))
  assert.equal(sourceRuns.length, 1)
  // Exactly three for f0: the null check before its translation (R2-2), the check at equivalence,
  // and the re-run before verified (pass 5 R3-1): f1 shares the target file, takes it when f0 gives
  // it back for the review and writes its own translation there, so f0 is checked again on the file
  // as it is now. (The re-run on its own: adversarial3.test.ts, "pass 5 R3-1: a shared target file".)
  assert.equal(targetRuns.length, 3, `target runs: ${targetRuns.length}`)
  for (const argv of sourceRuns) assert.equal(argv.at(-1), `.cortex/aidlc/cache/harness/${dir}/source.inputs.jsonl`)
  for (const argv of targetRuns) assert.equal(argv.at(-1), `.cortex/aidlc/cache/harness/${dir}/target.inputs.jsonl`)
  const tags = r.host.records('plugin:aidlc/agent') as { op: string; agentId: string; tag?: { role: string; station: string; unit: string; glyph: string; attempt: number } }[]
  const tagged = tags.filter(t => t.op === 'tag')
  assert.equal(tagged.length, specs.length, 'every role agent is tagged at once')
  assert.ok(tagged.every(t => t.tag!.station === 'module:src/mod0' && t.tag!.unit.startsWith('src/mod0::') && t.tag!.attempt >= 1))
  assert.equal(tags.filter(t => t.op === 'end').length, specs.length)
  assert.equal(r.subagents.drained.length, specs.length, 'every finished child is drained')
  assert.equal(r.subagents.live, 0)
})

test('drain at capacity: never more live role agents than campaignWorkers, and never more than 8', async () => {
  const holder: { run: CampaignRun | null } = { run: null }
  const r = rig({ respond: honest(holder), settings: { campaignWorkers: 3 } })
  const run = holder.run = await runningCampaign(r, syntheticPlan(20), 'py->go')
  await run.startUnits(r.root)
  await drain(run, 2000)
  assert.ok(run.allSettled())
  assert.ok(r.subagents.maxLive <= 3, `at most 3 live, saw ${r.subagents.maxLive}`)
  const r8 = rig({ settings: { campaignWorkers: 8 } })
  const run8 = await runningCampaign(r8, syntheticPlan(30))
  await run8.startUnits(r8.root)
  await drain(run8, 3000)
  assert.ok(r8.subagents.maxLive <= 8)
})

test('the engine compares the target harness output itself: a wrong value fails the unit, the verifier only explains it', async () => {
  // The target harness prints 4 instead of 3 for the first case: the translated code differs.
  const r = rig({ toolchain: { target: (_dir, cases) => cases.map((c, i) => (i === 0 ? 4 : c.expected)) } })
  const run = await runningCampaign(r, syntheticPlan(1), 'py->go')
  await run.startUnits(r.root)
  await drain(run)
  const unit = 'src/mod0::f0'
  assert.equal(run.stateOf(unit), 'parked', 'not equivalent after its attempts')
  assert.match(run.fold!.units.get(unit)!.note ?? '', /Not equivalent: input \[1,2\], expected 3, got 4/u)
  const evidence = run.evidence.get(unit)!
  assert.deepEqual(evidence.golden, { matched: 1, total: 2 }, 'matched and total are what the engine counted')
  // The verifier ran after each measured difference, for the translator only; its words are not evidence.
  const diagnoses = r.subagents.specs.filter(spec => spec.label === 'Equivalence verifier: src/mod0::f0')
  assert.ok(diagnoses.length >= 1)
  assert.match(diagnoses[0]!.request.prompt[0]!.text, /input \[1,2\], expected 3, got 4/u)
  assert.ok(!JSON.stringify(evidence).includes('one element early'), 'the explanation never enters the evidence')
  const retry = r.subagents.specs.filter(spec => spec.label === 'Translator: src/mod0::f0').at(-1)!
  assert.match(retry.request.prompt[0]!.text, /one element early/u, 'the translator gets the explanation')
})

test('a missing target harness fails the check; nothing the models report raises the evidence', async () => {
  const r = rig()
  r.subagents.onStart = spec => writeCapture(r.files, spec, { target: false })
  const run = await runningCampaign(r, syntheticPlan(1), 'py->go')
  await run.startUnits(r.root)
  await drain(run)
  const unit = 'src/mod0::f0'
  assert.equal(run.stateOf(unit), 'parked')
  assert.match(run.fold!.units.get(unit)!.note ?? '', /target harness/u)
  assert.equal(run.evidence.get(unit)?.golden.matched ?? 0, 0)
})

// L6-aw1: the campaign line read "143 lines in 9 files, 6 units": the lines of the 6 units beside the
// 9 files of the detection. Lines and files are counted over the same set, the planned body units.
test('the campaign block counts its files over the units its lines are summed over', async () => {
  const plan = syntheticPlan(3, 2)
  assert.equal(blockFileCount(null, 9), 9, 'no plan yet: the inventory or detection count')
  assert.equal(blockFileCount({ ...plan, units: plan.units.filter(u => u.kind === 'skeleton') }, 9), 9, 'no body unit yet: the same')
  assert.equal(blockFileCount(plan, 9), 2, 'two modules of one file each, whatever the detection scanned')
  const shared = { ...plan, units: plan.units.map(u => (u.kind === 'body' ? { ...u, files: ['src/a.js', 'src/b.js'] } : { ...u, files: ['src/only-skeleton.js'] })) }
  assert.equal(blockFileCount(shared, 9), 2, 'a file is counted once and a skeleton adds none')
  // The running campaign's plan has 3 files while the detection (helpers detectFor) scanned 2, so the
  // block can only read 3 from the planned units.
  const wide = syntheticPlan(2, 3)
  const r = rig()
  const run = await runningCampaign(r, wide)
  assert.equal(run.record.detection?.files, 2, 'the detection count differs from the plan')
  const block = run.campaignBlock()!
  assert.equal(block.files, 3, 'the files of the planned units, although the detection says 2')
  assert.equal(block.loc.total, 60, 'the lines of the same six units')
  assert.equal(validateCampaign(block).ok, true)
})

test('the ledger drives the campaign block: identity kept while nothing changes, a minimal patch when it does', async () => {
  const holder: { run: CampaignRun | null } = { run: null }
  const r = rig({ respond: honest(holder) })
  const run = holder.run = await runningCampaign(r, syntheticPlan(4))
  const first = run.campaignBlock()!
  assert.equal(run.campaignBlock(), first, 'no change: same object')
  assert.equal(first.units, 'qqqq')
  await run.startUnits(r.root)
  await drain(run)
  const last = run.campaignBlock()!
  assert.notEqual(last, first)
  assert.equal(last.totals.verified + last.totals.integrated, 4)
  const patch = campaignPatch(first, last)!
  assert.deepEqual(applyCampaignPatch(first, patch), last)
  const contribution = r.campaigns.contribution(r.root.session, r.host.live(r.root.session), null)!
  assert.equal(contribution.campaign, run.campaignBlock())
  const ledger = r.files.get(`.cortex/aidlc/campaigns/${run.id}/units.jsonl`)!
  assert.equal(ledger.trim().split('\n').length, run.fold!.applied)
  assert.ok(r.files.get(`.cortex/aidlc/campaigns/${run.id}/summary.json`) !== undefined)
  assert.ok([...r.files.files.keys()].some(k => k.includes(`/campaigns/${run.id}/junit/`) && k.endsWith('.xml')), "the module's JUnit file")
})

test('restart fold: a torn line is skipped, units in flight return to their durable state, evidence is read back', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(2))
  const s = 'src/mod0::(skeleton)'
  await run.recordEvent({ ts: AT, unit: s, from: 'queued', to: 'captured', actor: 'engine', attempt: 0, note: null, evidenceRef: null })
  await run.store.writeEvidence(s, { v: 1, unit: s, name: s, module: 'src/mod0', compileRounds: 2 })
  await run.recordEvent({ ts: AT, unit: s, from: 'captured', to: 'translating', actor: 'child-1', attempt: 1, note: null, evidenceRef: CampaignStore.evidenceRef(s) })
  const path = r.files.rel(`.cortex/aidlc/campaigns/${run.id}/units.jsonl`)
  r.files.files.set(path, `${r.files.files.get(path)}{"ts":"2026-11-1`)
  const loaded = (await CampaignRun.load(r.root.session, ROOT, run.id, {
    host: r.host.face, goal: r.campaigns.goalOf('s1'), subagents: r.subagents, runner: r.kit.runner, lock: r.campaigns.lock, files: r.files,
    now: () => Date.parse(AT), changed: () => undefined, logger: r.host.face.logger,
  }))!
  assert.equal(loaded.fold!.skipped, 1, 'the torn line')
  assert.equal(loaded.stateOf(s), 'captured', 'back to its durable state')
  assert.match(r.files.get(`.cortex/aidlc/campaigns/${run.id}/units.jsonl`)!, /Returned after a restart/u)
  assert.equal(loaded.record.design.approved, true)
  assert.equal(loaded.evidence.get(s)?.compileRounds, 2, 'evidence read back')
})

test('degradation: a missing target toolchain stops after the plan with a problem card and an aidlc-toolchain hold', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(2), 'cpp->rust')
  run.record = { ...run.record, toolchain: toolchainReport({ ok: false, target: false, missing: [{ name: 'cargo', purpose: 'builds the Rust target', hint: 'Install Rust with rustup.', role: 'target' }] }) }
  const problem = await run.startUnits(r.root)
  assert.match(problem ?? '', /cargo/u)
  assert.equal(r.goals.get(r.root)!.blockedReason?.code, TOOLCHAIN_BLOCK)
  assert.equal(r.subagents.specs.length, 0, 'no translation without a compiler')
  const c = r.campaigns.contribution(r.root.session, r.host.live(r.root.session), null)!
  assert.equal(c.now?.card.kind, 'problem')
  assert.equal(c.now?.card.title, 'cargo was not found')
  assert.deepEqual(c.now?.card.actions.map(a => a.id), ['resume'])
})

test('degradation: no source toolchain means no capture by execution; units end at static, never stronger', async () => {
  const holder: { run: CampaignRun | null } = { run: null }
  const r = rig({ respond: honest(holder) })
  const run = holder.run = await runningCampaign(r, syntheticPlan(2), 'py->go')
  run.record = { ...run.record, toolchain: { ...run.record.toolchain!, source: false } }
  await run.startUnits(r.root)
  await drain(run)
  assert.ok(!r.subagents.rolesStarted().includes('Test author'))
  const block = run.campaignBlock()!
  assert.equal(block.evidence.golden.total, 0)
  for (const id of ['src/mod0::f0', 'src/mod0::f1']) assert.equal(run.evidence.get(id)!.golden.total, 0)
})

test('degradation: an index tier below its bar stops the campaign at the inventory with the reason', async () => {
  const r = rig({ files: { 'src/geo.cpp': 'int area(int w, int h) {\n  return w * h;\n}\n', 'src/geo.h': 'int area(int w, int h);\n' } })
  await r.campaigns.startFromDetect(r.root, detectFor({ from: 'C++', to: 'Rust' }), false)
  await r.campaigns.idle()
  const run = r.campaigns.campaigns.get('s1')!
  assert.equal(run.stage, 'inventory')
  assert.equal(run.hostFields.stop?.code, 'tier')
  assert.equal(r.goals.get(r.root)!.blockedReason?.code, TOOLCHAIN_BLOCK)
  const runs = r.host.records('plugin:aidlc/run') as { state: string }[]
  assert.equal(runs.at(-1)!.state, 'paused')
  const c = r.campaigns.contribution(r.root.session, r.host.live(r.root.session), null)!
  assert.equal(c.now?.card.title, 'The campaign stopped at the inventory')
})

test('network: no build tool call before the design approval; inventory and design only probe versions', async () => {
  const r = rig({ answer: req => (inner(req.argv).includes('--version') ? { stdout: '1.0.0' } : {}) })
  await r.campaigns.startFromDetect(r.root, detectFor({ from: 'JavaScript', to: 'TypeScript' }), false)
  await r.campaigns.idle()
  const run = r.campaigns.campaigns.get('s1')!
  assert.equal(run.stage, 'design')
  assert.equal(run.approved, false)
  const ran = r.kit.spawner.requests.map(req => inner(req.argv))
  assert.ok(ran.length > 0)
  assert.ok(ran.every(argv => argv.includes('--version')), `only version probes: ${JSON.stringify(ran)}`)
  assert.match(await run.startUnits(r.root) ?? '', /before the campaign design is approved/u)
  assert.equal(r.subagents.specs.length, 0)
  // Before approval nothing outside the campaign folder was written.
  const outside = r.files.writes.filter(path => !path.replace(/\\/gu, '/').includes(`/.cortex/aidlc/campaigns/${run.id}/`))
  assert.deepEqual(outside, [])
  const design = r.files.get(`.cortex/aidlc/campaigns/${run.id}/design.md`)!
  assert.match(design, /## Network/u)
  assert.match(design, /registry\.npmjs\.org/u)
})

test('network: offline flags when a lock file exists', async () => {
  const holder: { run: CampaignRun | null } = { run: null }
  const r = rig({ respond: honest(holder) })
  const run = holder.run = await runningCampaign(r, syntheticPlan(1), 'cpp->rust')
  run.design = cargoDesign('allow-listed', 'rust/Cargo.lock')
  await run.startUnits(r.root)
  await drain(run)
  const builds = r.kit.spawner.requests.filter(req => inner(req.argv).some(a => a === 'check' || a === 'build'))
  assert.ok(builds.length > 0)
  for (const req of builds) {
    assert.ok(inner(req.argv).includes('--frozen'), inner(req.argv).join(' '))
    assert.equal(req.env.CARGO_NET_OFFLINE, 'true')
    assert.ok(req.env.CARGO_HOME !== undefined && req.env.CARGO_HOME.replace(/\\/gu, '/').includes('/.cortex/aidlc/cache/'), 'cargo cache inside the workspace')
  }
  assert.ok(r.files.get('.cortex/aidlc/cache/.gitignore') !== undefined, 'the cache folder is ignored before the first build')
  assert.ok(run.evidence.get('src/mod0::f0')!.network.length === 0, 'no fetch recorded: nothing was fetched')
})

test('network: under offline only a missing package parks the unit and nothing is fetched', async () => {
  const holder: { run: CampaignRun | null } = { run: null }
  const r = rig({ respond: honest(holder), answer: req => (inner(req.argv).includes('check') || inner(req.argv).includes('build') ? { code: 101, stderr: 'error: no matching package named `serde` found' } : {}) })
  const run = holder.run = await runningCampaign(r, syntheticPlan(1), 'cpp->rust', { design: { approved: true, approvedAt: AT, network: 'offline-only', file: null } })
  run.design = cargoDesign('offline-only', 'rust/Cargo.lock')
  await run.startUnits(r.root)
  await drain(run)
  assert.equal(run.stateOf('src/mod0::(skeleton)'), 'parked')
  assert.equal(run.fold!.units.get('src/mod0::(skeleton)')!.note, PARK_OFFLINE)
  const fetched = r.kit.spawner.requests.filter(req => !inner(req.argv).includes('--frozen') && !inner(req.argv).includes('--offline') && inner(req.argv).some(a => a === 'check' || a === 'build'))
  assert.deepEqual(fetched, [], 'no fetch-mode build ran')
})

test('network: every fetch is recorded in the unit evidence', async () => {
  const holder: { run: CampaignRun | null } = { run: null }
  const r = rig({ respond: honest(holder) })
  const run = holder.run = await runningCampaign(r, syntheticPlan(1), 'cpp->rust')
  run.design = cargoDesign('allow-listed', null)
  await run.startUnits(r.root)
  await drain(run)
  const ev = run.evidence.get('src/mod0::(skeleton)')!
  assert.ok(ev.network.length >= 1)
  assert.equal(ev.network[0]!.registry, 'index.crates.io')
  assert.match(ev.network[0]!.command, /^cargo /u)
  assert.ok(!/\.exe/u.test(ev.network[0]!.command))
})

test('the skeleton unit writes the adapter stubs inside the target root, after approval only', async () => {
  const holder: { run: CampaignRun | null } = { run: null }
  const r = rig({ respond: honest(holder) })
  const run = holder.run = await runningCampaign(r, syntheticPlan(1), 'cpp->rust')
  await run.startUnits(r.root)
  await drain(run)
  await settle(20)
  const stubs = [...r.files.files.keys()].filter(k => k.includes('/rust/'))
  assert.ok(stubs.some(k => k.endsWith('.rs')), JSON.stringify(stubs))
  assert.notEqual(r.goals.get(r.root)!.blockedReason?.code, ENGINE_BLOCK, "after every unit settled the goal is the orchestrator's again")
  assert.equal(run.stage, 'integrating')
})

test('the campaign block validates against the contract', async () => {
  const holder: { run: CampaignRun | null } = { run: null }
  const r = rig({ respond: honest(holder) })
  const run = holder.run = await runningCampaign(r, syntheticPlan(3))
  await run.startUnits(r.root)
  await settle(5)
  const block: Campaign = run.campaignBlock()!
  const result = validateCampaign(block)
  assert.equal(result.ok, true, JSON.stringify(result))
  await drain(run)
})

test("a test author that reports cases without writing them gives no golden total: the capture fails, the unit parks, never verified", async () => {
  const r = rig({ respond: (spec, n) => (spec.label.startsWith('Test author') ? { stopReason: 'completed', output: [], structured: { pairs: 5, files: [] } } : defaultResponder(spec, n)) })
  r.subagents.onStart = null
  const run = await runningCampaign(r, syntheticPlan(1), 'py->go')
  await run.startUnits(r.root)
  await drain(run, 2000)
  const unit = 'src/mod0::f0'
  assert.equal(run.stateOf(unit), 'parked')
  assert.match(run.fold!.units.get(unit)!.note ?? '', /wrote no golden case/u)
  assert.equal(run.evidence.get(unit)?.golden.total ?? 0, 0, 'the reported 5 never counts')
  assert.equal(r.subagents.specs.filter(spec => spec.label.startsWith('Translator: src/mod0::f0')).length, 0, 'nothing is translated without a capture')
})

test('golden cases whose expected values are not what the source prints fail the capture', async () => {
  const r = rig({ toolchain: { source: (_dir, cases) => cases.map(c => (typeof c.expected === 'number' ? c.expected + 1 : c.expected)) } })
  const run = await runningCampaign(r, syntheticPlan(1), 'py->go')
  await run.startUnits(r.root)
  await drain(run, 2000)
  assert.equal(run.stateOf('src/mod0::f0'), 'parked')
  assert.match(run.fold!.units.get('src/mod0::f0')!.note ?? '', /do not hold what the source produces/u)
})

test('parallel units of one module never translate or build the same target file at once; capture stays parallel', async () => {
  const holder: { run: CampaignRun | null } = { run: null }
  const live = new Map<string, number>()
  let maxTranslators = 0
  let maxAuthors = 0
  const base = honest(holder)
  const r = rig({
    settings: { campaignWorkers: 4 },
    respond: async (spec, n) => {
      const role = spec.label.split(':')[0]!
      live.set(role, (live.get(role) ?? 0) + 1)
      maxTranslators = Math.max(maxTranslators, live.get('Translator') ?? 0)
      maxAuthors = Math.max(maxAuthors, live.get('Test author') ?? 0)
      await settle(3)
      live.set(role, (live.get(role) ?? 1) - 1)
      return base(spec, n)
    },
  })
  // cpp->rust: every unit of a module maps to the one target file of the module.
  const run = holder.run = await runningCampaign(r, syntheticPlan(4), 'cpp->rust')
  const targets = new Set(syntheticPlan(4).units.map(u => run.targetsOf(u).join(',')))
  assert.equal(targets.size, 1, 'one target file for the module')
  await run.startUnits(r.root)
  await drain(run, 3000)
  assert.ok(run.allSettled())
  assert.equal(maxTranslators, 1, 'one translator of the module at a time')
  assert.ok(maxAuthors >= 2, `captures ran in parallel (${maxAuthors})`)
  // The ledger: never two units of the module translating or compiling at the same time.
  const events = r.files.get(`.cortex/aidlc/campaigns/${run.id}/units.jsonl`)!.trim().split('\n').map(line => JSON.parse(line) as { unit: string; to: string })
  const inSection = new Set<string>()
  let most = 0
  for (const event of events) {
    if (event.to === 'translating' || event.to === 'compiling') inSection.add(event.unit)
    else inSection.delete(event.unit)
    most = Math.max(most, inSection.size)
  }
  assert.equal(most, 1, 'translate and compile/repair are held per target file')
})

test('notes survive a restart: the first note after it keeps the earlier ones', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(1))
  await run.addNote('src/mod0::f0', 'first')
  const deps = { host: r.host.face, goal: r.campaigns.goalOf('s1'), subagents: r.subagents, runner: r.kit.runner, lock: r.campaigns.lock, files: r.files, now: () => Date.parse(AT), changed: () => undefined, logger: r.host.face.logger }
  const loaded = (await CampaignRun.load(r.root.session, ROOT, run.id, deps))!
  assert.deepEqual(loaded.notes.get('src/mod0::f0')?.map(n => n.note), ['first'])
  await loaded.addNote('src/mod0::f0', 'second')
  const saved = JSON.parse(r.files.get(`.cortex/aidlc/campaigns/${run.id}/notes.json`)!) as Record<string, { note: string }[]>
  assert.deepEqual(saved['src/mod0::f0']!.map(n => n.note), ['first', 'second'])
})

test('a stop mid-unit cancels the role agents and builds: one end record per agent, nothing recorded after it', async () => {
  const r = rig()
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const signals: AbortSignal[] = []
  r.subagents.respond = async spec => {
    signals.push(spec.signal)
    if (spec.label.startsWith('Translator')) await gate
    return defaultResponder(spec, 0)
  }
  const run = await runningCampaign(r, syntheticPlan(2))
  await run.startUnits(r.root)
  await settle(20)
  const translating = [...run.workers.values()].filter(w => w.role === 'campaign-translator')
  assert.ok(translating.length > 0, 'a translator is in flight')
  await run.stop()
  assert.ok(signals.every(signal => signal.aborted), 'the role agents got the cancel')
  release()
  await drain(run)
  await settle(10)
  const ends = (r.host.records('plugin:aidlc/agent') as { op: string; agentId: string }[]).filter(x => x.op === 'end')
  for (const worker of translating) assert.equal(ends.filter(e => e.agentId === worker.agentId).length, 1, `one end record for ${worker.agentId}`)
  const drained = r.subagents.drained.filter(id => translating.some(w => w.agentId === id))
  assert.equal(drained.length, translating.length, 'drained once')
  const builds = r.kit.spawner.requests.filter(req => inner(req.argv).includes('tsc'))
  assert.equal(builds.length, 0, 'no build after the stop')
})

test('writes of one run are serialized: concurrent saves never overlap, the newest summary lands last, a failed save is logged', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(3))
  let open = 0
  let most = 0
  const fs = r.files.fs
  const rename = fs.rename.bind(fs)
  fs.rename = async (from, to) => { open++; most = Math.max(most, open); await settle(1); try { await rename(from, to) } finally { open-- } }
  const parks = syntheticPlan(3).units.filter(u => u.kind === 'body').map(u => run.park(u.id, 'Needs a person.', 'orchestrator'))
  await Promise.all([...parks, run.addNote('src/mod0::f0', 'a note'), run.noteWholeBuild(true)])
  await run.flushed()
  assert.ok(most <= 1, `at most one rename at a time, saw ${most}`)
  const summary: unknown = JSON.parse(r.files.get(`.cortex/aidlc/campaigns/${run.id}/summary.json`)!)
  assert.match(JSON.stringify(summary), /"parked":3/u, 'the newest summary counts every parked unit')
  // A busy file: the write is retried; a write that keeps failing is logged, never thrown at a unit.
  let fails = 0
  fs.rename = async (from, to) => { if (fails++ < 2) throw Object.assign(new Error('busy'), { code: 'EPERM' }); await rename(from, to) }
  await run.addNote('src/mod0::f1', 'retried')
  assert.match(r.files.get(`.cortex/aidlc/campaigns/${run.id}/notes.json`)!, /retried/u)
  fs.rename = async () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }) }
  const warnings = r.host.warnings.length
  ;(run as unknown as { saveLater(): void }).saveLater()
  await run.flushed()
  await settle(20)
  assert.ok(r.host.warnings.length > warnings, 'the failed fire-and-forget save was logged')
  fs.rename = rename
})
