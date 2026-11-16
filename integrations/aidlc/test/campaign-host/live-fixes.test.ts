// The fixes of the first live runs (L5, L6, L7): the borderline call on the session model, "start
// campaign" after a mention, the design approval the campaign raises itself under every preset
// (gate, Now card, approve, request changes, the typed words), no write into the source or the
// target before the approval or by anyone but the engine while it translates, the plan stage that
// cannot leave the campaign without agents, a restart while the run waits for a person, and a unit
// loop that does not advance shown as a problem with its reason.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import type { AidlcBody, Approval, Task } from '../../src/contract/index.js'
import { bandOf, buildBorderlinePrompt, scoreIntent } from '../../src/detect/index.js'
import type { BorderlineRequest } from '../../src/detect/index.js'
import type { GuardCall, HostTool } from '../../src/host/internal.js'
import { HostRegistries } from '../../src/host/registries.js'
import { campaignApprovalHandler, campaignApprovalId } from '../../src/host/campaign/approval.js'
import { APPROVED_NOTE, CampaignRun, STALL_CARD_MS } from '../../src/host/campaign/engine.js'
import { DESIGN_GATE_MESSAGE, ENGINE_BLOCK, GATE_BLOCK } from '../../src/host/campaign/goal.js'
import {
  CAMPAIGN_STARTED_TEXT, CampaignHost, DESIGN_CHANGES_NOTE, DESIGN_PENDING_DENY, DESIGN_REVISED_NOTE, DESIGN_WAIT_TEXT, ENGINE_OWNED_DENY, ENGINE_OWNS_TEXT,
  PLAN_FALLBACK_TEXT, PLAN_TURNS_LIMIT, SOURCE_FROZEN_DENY,
} from '../../src/host/campaign/host.js'
import { CAMPAIGN_PRIORITY, STALLED_TITLE, STOP_TITLES } from '../../src/host/campaign/now.js'
import { nextStepOf } from '../../src/host/campaign/tools.js'
import { bareNote } from '../../src/host/campaign/marks.js'
import { TOOL_EXISTS, AT, ROOT, defaultResponder, detectFor, drain, inner, rig, runningCampaign, sessionEvents, settle, shopWorkspace, syntheticPlan, workspaceSummary, TEST_SIGN } from './helpers.js'
import type { Rig } from './helpers.js'

const versions = (req: { argv: readonly string[] }): { stdout: string } | Record<string, never> => (inner(req.argv).includes('--version') ? { stdout: '1.0.0' } : {})

function registries(r: Rig, host: CampaignHost = r.campaigns): HostRegistries {
  const regs = new HostRegistries(r.host.face, {
    mountRoute: () => () => undefined, registerProjection: () => Promise.reject(new Error('none')), toolsChanged: () => undefined,
    providersChanged: () => undefined, logger: { warn: () => undefined },
  })
  host.register(regs)
  return regs
}

function tool(regs: HostRegistries, name: string, agent: Parameters<HostTool['define']>[0]): { execute(input: unknown): Promise<string> } {
  return regs.tools.all.find(t => t.name === name)!.define(agent) as { execute(input: unknown): Promise<string> }
}

/** One message in the root session; `source` null leaves the source out (a message that does not say whose it is). */
const say = async (r: Rig, text: string, source: unknown = { kind: 'user' }): Promise<void> => {
  r.host.commit(r.root.id, { type: 'user/message', data: { ...source === null ? {} : { source }, content: [{ type: 'text', text }] } })
  await r.campaigns.idle()
}

const task = (id: number, title: string): Task => ({ id, title, reviews: [], design_refs: [] } as unknown as Task)
const body = (tasks: Task[], approvals: Approval[] = []): AidlcBody => ({ rev: 3, tasks, approvals } as unknown as AidlcBody)
const runNotes = (r: Rig): string[] => (r.host.records('plugin:aidlc/run') as { note: string | null }[]).map(x => bareNote(x.note) ?? '')
const lastRun = (r: Rig): { state: string; phase: string | null; note: string | null } => (r.host.records('plugin:aidlc/run') as { state: string; phase: string | null; note: string | null }[]).at(-1)!

const writeCall = (r: Rig, agentId: string, ...paths: string[]): GuardCall => ({
  name: 'write', arguments: {}, agent: r.host.agents.get(agentId) ?? r.host.makeAgent(agentId, { origin: 'subagent', parentSession: 's1' }),
  governing: r.root.session, cwd: ROOT, root: ROOT, payloads: [], text: '', writes: paths.map(p => join(ROOT, p)), reads: [],
}) as unknown as GuardCall

/** A second campaign host over the same fakes (a Cortex restart). */
function host2(r: Rig): CampaignHost {
  const host = new CampaignHost({ sign: TEST_SIGN, toolExists: TOOL_EXISTS,
    host: r.host.face, goals: r.goals, subagents: r.subagents, runner: r.kit.runner, files: r.files, now: () => r.clock.now += 1000,
    ladder: { treeSitter: null, typescript: null }, summarize: null, setTimer: fn => { fn(); return 0 }, events: sessionEvents(r.host),
  })
  r.host.listeners.length = 0
  r.host.listeners.push((session, event) => host.onEvent(session, event))
  return host
}

/** Let the old host's run go (its session is restarted): no more claims or writes from it. */
async function stopOld(r: Rig, run: CampaignRun): Promise<void> {
  run.detach()
  await run.flushed()
  r.campaigns.campaigns.delete('s1')
}

/** A campaign whose design is drafted and waits for the person (js->ts over the shop). */
async function designStage(r: Rig): Promise<CampaignRun> {
  await r.campaigns.startFromDetect(r.root, detectFor({ from: 'JavaScript', to: 'TypeScript' }), false)
  await r.campaigns.idle()
  const run = r.campaigns.campaigns.get('s1')!
  assert.equal(run.stage, 'design')
  assert.equal(run.approved, false)
  return run
}

/** Play the round driver and the turn ends until every unit settled. */
async function driveRounds(r: Rig, run: CampaignRun): Promise<void> {
  for (let i = 0; i < 400 && !run.allSettled(); i++) {
    await settle(3)
    r.goals.tick(r.root, () => r.host.commit(r.root.id, { type: 'user/message', data: { source: { kind: 'goal' }, content: [{ type: 'text', text: 'round' }] } }))
    r.campaigns.turnEnded(r.root.session, r.root)
  }
  await drain(run)
}

/** The shop with one source file: too small to count as a sizeable source, so a plain port request scores in the borderline band. */
function smallShop(): Record<string, string> {
  const files = shopWorkspace()
  delete files['src/cart.js']
  return files
}

/**
 * A request the product's own scorer puts in the borderline band (0.45 to 0.70) on the small shop
 * workspace: found among a few wordings, so the suite follows the scorer's weights.
 */
function borderlineText(): string {
  const summary = workspaceSummary(smallShop())
  const candidates = [
    'Port this package from JavaScript to TypeScript.',
    'Could we port the cart module from JavaScript to TypeScript?',
    'Move this code from JavaScript to TypeScript.',
    'Translate the src folder from JavaScript to TypeScript.',
    'Rewrite the math helpers from JavaScript in TypeScript.',
    'Convert this package from JavaScript to TypeScript. Its tests must keep passing unchanged.',
    'I would like the cart file moved from JavaScript to TypeScript.',
  ]
  const found = candidates.find(text => bandOf(scoreIntent(text, summary).points) === 'borderline')
  assert.ok(found !== undefined, `one of the wordings scores in the borderline band: ${candidates.map(text => `${String(scoreIntent(text, summary).points)}`).join(', ')}`)
  return found
}

const YES = JSON.stringify({ intent: 'translation', source: 'JavaScript', target: 'TypeScript', scope: 'project', confidence: 0.9 })
const NO = JSON.stringify({ intent: 'other', source: null, target: null, scope: 'unit', confidence: 0.9 })

// ---- L5 item 1, L7 item 1: the borderline call ---------------------------------------------------------------

test('L5, L7: a borderline campaign score makes one call on the session model; a yes enters the campaign', async () => {
  const text = borderlineText()
  const asked: BorderlineRequest[] = []
  const r = rig({ files: smallShop(), answer: versions, ask: async (_agent, request) => { asked.push(request); return YES } })
  await say(r, text)
  assert.equal(asked.length, 1, 'one call for the message')
  // Only the prompt and the language table go out.
  assert.deepEqual(asked[0], buildBorderlinePrompt(text, workspaceSummary(smallShop())))
  assert.deepEqual(Object.keys(asked[0]!).sort(), ['maxOutputTokens', 'schema', 'system', 'temperature', 'user'])
  assert.ok(asked[0]!.user.includes(JSON.stringify(text)))
  const run = r.campaigns.campaigns.get('s1')
  assert.ok(run !== undefined, 'the campaign was entered')
  assert.equal(r.host.records('plugin:aidlc/detect').length, 1)
  assert.equal(r.host.cards.filter(c => /start campaign/u.test(c.text)).length, 0, 'entered, not mentioned')
})

test('L5, L7: a no or a malformed answer to the borderline call mentions the campaign once and starts nothing', async () => {
  const text = borderlineText()
  for (const answer of [NO, 'Sure, that sounds like a translation to me.', null]) {
    let calls = 0
    const r = rig({ files: smallShop(), answer: versions, ask: async () => { calls++; return answer } })
    await say(r, text)
    assert.equal(calls, 1)
    assert.equal(r.campaigns.campaigns.size, 0, 'no campaign')
    assert.equal(r.host.records('plugin:aidlc/detect').length, 0)
    assert.equal(r.host.cards.filter(c => /Say "start campaign" if you want one/u.test(c.text)).length, 1, 'mentioned once')
    await say(r, text)
    assert.equal(r.host.cards.filter(c => /Say "start campaign" if you want one/u.test(c.text)).length, 1, 'never mentioned twice')
  }
})

// ---- L5 item 2: "start campaign" after a mention --------------------------------------------------------------

test('L5: "start campaign" after a mention card starts the campaign the card was about', async () => {
  const text = borderlineText()
  const r = rig({ files: smallShop(), answer: versions })
  await say(r, text)
  assert.equal(r.campaigns.campaigns.size, 0)
  assert.equal(r.host.cards.filter(c => /Say "start campaign" if you want one/u.test(c.text)).length, 1)
  await say(r, 'start campaign')
  const run = r.campaigns.campaigns.get('s1')
  assert.ok(run !== undefined, 'the mentioned campaign started')
  assert.deepEqual(run.record.pair, { from: 'JavaScript', to: 'TypeScript' })
  const detects = r.host.records('plugin:aidlc/detect') as { stopped: boolean; kind: string }[]
  assert.equal(detects.length, 1)
  assert.equal(detects[0]!.stopped, false)
  assert.ok(!r.host.cards.some(c => c.text.startsWith('No campaign was detected')))
  assert.equal(run.stage, 'design')
})

// ---- L5 items 3 and 4: the campaign's own design approval ------------------------------------------------------

test('L5: with no kit design approval (the Light preset) the campaign raises its own: human gate, approval card, approve', async () => {
  const r = rig({ answer: versions })
  registries(r)
  const run = await designStage(r)
  const id = campaignApprovalId(run.id)
  // The drafted design blocks the goal with the human gate: no root round runs before the approval.
  assert.equal(r.goals.get(r.root)!.phase, 'blocked')
  assert.equal(r.goals.get(r.root)!.blockedReason?.code, GATE_BLOCK)
  assert.equal(r.goals.get(r.root)!.blockedReason?.message, DESIGN_GATE_MESSAGE)
  assert.equal(r.goals.tick(r.root), false, 'no root round')
  assert.ok(r.host.rebuilds.includes('s1'), 'the body was rebuilt with the approval')
  // No kit task and no kit approval, as under design_precondition "off".
  const shown = r.campaigns.contribution(r.root.session, r.host.live(r.root.session), body([]))!
  assert.deepEqual((shown.approvals ?? []).map(a => [a.id, a.kind, a.gate, a.task, a.run]), [[id, 'design', 'design', null, run.id]])
  assert.equal(shown.now!.priority, CAMPAIGN_PRIORITY.approval)
  assert.equal(shown.now!.card.kind, 'approval')
  assert.equal(shown.now!.card.title, 'The campaign design is ready for your approval')
  assert.deepEqual(shown.now!.card.actions.map(a => [a.id, a.approval]), [['approve', id], ['request-changes', id]])
  assert.deepEqual(shown.now!.card.refs.map(ref => ref.path), [run.record.design.file])
  // The approve route's seam: only a campaign approval id has a handler.
  assert.equal(campaignApprovalHandler(r.host.face, { id: 'design:7' }), null)
  const handler = campaignApprovalHandler(r.host.face, { id })!
  const child = r.host.makeAgent('c1', { origin: 'subagent', parentSession: 's1' })
  assert.equal((await handler(child, id, { changes: false, note: '', by: 'pane' })).ok, false, 'never from an agent session')
  assert.equal((await handler(r.root, campaignApprovalId('camp-other'), { changes: false, note: '', by: 'pane' })).ok, false, 'another id approves nothing')
  assert.equal(run.approved, false)
  assert.deepEqual(await handler(r.root, id, { changes: false, note: '', by: 'pane' }), { ok: true })
  assert.equal(run.approved, true)
  assert.equal(lastRun(r).phase, 'planning')
  assert.ok((lastRun(r).note ?? '').startsWith(`${APPROVED_NOTE} (terms `), 'the approval record carries the terms')
  assert.ok(r.host.cards.some(c => c.text.startsWith('Campaign design approved from the pane')))
  assert.equal(r.goals.get(r.root)!.phase, 'active', 'the plan stage belongs to the orchestrator')
  const after = r.campaigns.contribution(r.root.session, r.host.live(r.root.session), body([]))!
  assert.equal(after.approvals, undefined)
  assert.equal(after.now!.card.title, 'Planning the units, leaves first')
  const again = await handler(r.root, id, { changes: false, note: '', by: 'pane' })
  assert.ok(!again.ok && again.code === 'closed', 'a second click finds it closed')
  // The approval reads back from the session records after a restart.
  await stopOld(r, run)
  const h = host2(r)
  await h.agentCreated(r.root)
  await h.idle()
  assert.equal(h.campaigns.get('s1')!.approved, true)
  h.campaigns.get('s1')!.detach()
})

test('L5: the design gate and the approval come back after a restart; an offline-only choice is kept with the approval', async () => {
  const r = rig({ answer: versions })
  const run = await designStage(r)
  await stopOld(r, run)
  // The goal came back active (the restart hit no block): the gate is put up again.
  const g = r.goals.goals.get('s1')!
  g.phase = 'active'; g.activation = 'disarmed'; delete g.blockedReason
  const h = host2(r)
  await h.agentCreated(r.root)
  await h.idle()
  const loaded = h.campaigns.get('s1')!
  assert.equal(r.goals.get(r.root)!.blockedReason?.message, DESIGN_GATE_MESSAGE)
  const id = campaignApprovalId(loaded.id)
  assert.deepEqual((h.contribution(r.root.session, r.host.live(r.root.session), body([]))!.approvals ?? []).map(a => a.id), [id])
  assert.deepEqual(await h.designDecision(r.root, id, { changes: false, note: '', choice: 'offline only', by: 'pane' }), { ok: true })
  assert.equal(loaded.approved, true)
  assert.equal(loaded.record.design.network, 'offline-only')
  assert.match(lastRun(r).note ?? '', /"network":"offline-only"/u)
  loaded.detach()
})

test('L5: request changes sends the note to the orchestrator, shows no approval while it revises, and asks again when its turn ends', async () => {
  const sent: { kind: string; text: string }[] = []
  const r = rig({ answer: versions, message: (kind, text) => { sent.push({ kind, text }); return { kind, text } } })
  const followed: unknown[] = []
  ;(r.root as unknown as { followup: (message: unknown) => void }).followup = message => { followed.push(message) }
  const run = await designStage(r)
  const id = campaignApprovalId(run.id)
  const blank = await r.campaigns.designDecision(r.root, id, { changes: true, note: '   ', by: 'pane' })
  assert.ok(!blank.ok && blank.code === 'no-note')
  const drafted = run.hostFields.designDraftedAt!
  assert.deepEqual(await r.campaigns.designDecision(r.root, id, { changes: true, note: 'Keep the cart totals as integers.', by: 'pane' }), { ok: true })
  assert.deepEqual(sent, [{ kind: 'person', text: 'Keep the cart totals as integers.' }])
  assert.equal(followed.length, 1, 'the note is a follow-up message of the person')
  assert.equal(run.approved, false)
  assert.equal(r.goals.get(r.root)!.phase, 'active', 'the orchestrator revises the design')
  assert.ok(runNotes(r).includes(DESIGN_CHANGES_NOTE))
  const revising = r.campaigns.contribution(r.root.session, r.host.live(r.root.session), body([]))!
  assert.equal(revising.approvals, undefined, 'nothing to approve while the design is revised')
  assert.equal(revising.now!.card.title, 'Designing the translation')
  assert.match(r.campaigns.reminder(r.root.session)!, /the person asked for changes to the design\. Revise .*design\.md only/u)
  const closed = await r.campaigns.designDecision(r.root, id, { changes: false, note: '', by: 'pane' })
  assert.ok(!closed.ok && closed.code === 'closed', 'no approval while it is revised')
  // The revision turn ends: the design is newer and waits for the person again.
  r.campaigns.turnEnded(r.root.session, r.root)
  await r.campaigns.idle()
  assert.ok(Date.parse(run.hostFields.designDraftedAt!) > Date.parse(drafted))
  assert.ok(runNotes(r).includes(DESIGN_REVISED_NOTE))
  assert.equal(r.goals.get(r.root)!.blockedReason?.message, DESIGN_GATE_MESSAGE)
  assert.deepEqual((r.campaigns.contribution(r.root.session, r.host.live(r.root.session), body([]))!.approvals ?? []).map(a => a.id), [id])
  assert.deepEqual(await r.campaigns.designDecision(r.root, id, { changes: false, note: '', by: 'pane' }), { ok: true })
  assert.equal(run.approved, true)
})

test('L5: the typed words approve the open design only as a message of the person', async () => {
  const r = rig({ answer: versions })
  const run = await designStage(r)
  // A message that does not say it is the person's approves nothing.
  await say(r, 'approve design', null)
  assert.equal(run.approved, false)
  await say(r, 'Please approve the design when you can, thanks.')
  assert.equal(run.approved, false, 'only the exact words')
  await say(r, 'Approve the design.')
  assert.equal(run.approved, true)
  assert.ok(r.host.cards.some(c => c.text.startsWith('Campaign design approved in chat')))
  assert.equal(lastRun(r).phase, 'planning')
})

test('L5: nothing is written into the source or the target before the approval; only the engine writes the target while it translates', async () => {
  const r = rig({ answer: versions })
  const run = await designStage(r)
  const unit = run.plan!.units.find(u => u.kind === 'body')!
  const source = unit.files[0]!
  const target = run.targetsOf(unit)[0]!
  assert.equal(r.campaigns.guard(writeCall(r, 's1', source))?.deny, DESIGN_PENDING_DENY)
  assert.equal(r.campaigns.guard(writeCall(r, 's1', target))?.deny, DESIGN_PENDING_DENY)
  assert.equal(r.campaigns.guard(writeCall(r, 'g1', target))?.deny, DESIGN_PENDING_DENY, 'a helper agent of the orchestrator too')
  assert.equal(r.campaigns.guard(writeCall(r, 's1', `${run.relDir}/design.md`)), undefined, 'the design draft may be revised')
  assert.equal(r.campaigns.guard(writeCall(r, 's1', 'aidlc/tasks/task-1.md')), undefined, 'plan files are not code')
  assert.equal(r.campaigns.guard(writeCall(r, 's1', 'README.md')), undefined)
  run.detach()

  // A target folder of its own (C++ to Rust): everything under it, and the plan's source files.
  const r2 = rig()
  const rust = await runningCampaign(r2, syntheticPlan(1), 'cpp->rust')
  rust.record = { ...rust.record, design: { ...rust.record.design, approved: false, approvedAt: null } }
  assert.equal(r2.campaigns.guard(writeCall(r2, 's1', 'rust/Cargo.toml'))?.deny, DESIGN_PENDING_DENY)
  assert.equal(r2.campaigns.guard(writeCall(r2, 's1', 'rust/src/lib.rs'))?.deny, DESIGN_PENDING_DENY)
  assert.equal(r2.campaigns.guard(writeCall(r2, 's1', 'src/mod0.js'))?.deny, DESIGN_PENDING_DENY, 'a source file of the plan')
  assert.equal(r2.campaigns.guard(writeCall(r2, 's1', 'docs/notes.md')), undefined)
  // Approved, plan stage and unit loop: the target is written by the engine's role agents only.
  rust.record = { ...rust.record, design: { ...rust.record.design, approved: true, approvedAt: AT } }
  assert.equal(r2.campaigns.guard(writeCall(r2, 's1', 'rust/Cargo.toml'))?.deny, ENGINE_OWNED_DENY)
  assert.equal(r2.campaigns.guard(writeCall(r2, 's1', 'src/mod0.js'))?.deny, SOURCE_FROZEN_DENY, 'pass 5 R4-6: the source stays as approved')
  rust.record = { ...rust.record, stage: 'running' }
  assert.equal(r2.campaigns.guard(writeCall(r2, 's1', 'rust/src/mod0.rs'))?.deny, ENGINE_OWNED_DENY)
  rust.workers.set('a1', { agentId: 'a1', role: 'campaign-translator', unit: 'src/mod0::f0', module: 'src/mod0', startedAt: 0, runs: [] })
  assert.equal(r2.campaigns.guard(writeCall(r2, 'a1', 'rust/src/mod0.rs')), undefined, 'a role agent is judged by its role scope')
  rust.pause()
  assert.equal(r2.campaigns.guard(writeCall(r2, 's1', 'rust/src/mod0.rs')), undefined, 'a paused campaign leaves the files to the person')
  rust.record = { ...rust.record, stage: 'integrating' }
  assert.equal(r2.campaigns.guard(writeCall(r2, 's1', 'rust/src/mod0.rs')), undefined, 'integration belongs to the orchestrator')
})

test('L5, L6: campaign_status and the reminder say what the orchestrator does and what it does not', async () => {
  const r = rig({ answer: versions })
  const regs = registries(r)
  const run = await designStage(r)
  const status = async (): Promise<{ next: string; designApproved: boolean }> => JSON.parse(await tool(regs, 'campaign_status', r.root).execute({})) as { next: string; designApproved: boolean }
  // L5: during the inventory nothing is planned yet for the guard to deny, so the words carry the rule.
  const drafted = run.record
  run.record = { ...drafted, stage: 'inventory' }
  assert.equal(nextStepOf(run), 'The engine is indexing the source and drafts the design. Do not port, write or build any code yourself; end your turn.')
  assert.match(r.campaigns.reminder(r.root.session)!, /the engine is indexing the source and drafts the design\. Do not port, write or build any code yourself; end your turn\.$/u)
  run.record = drafted
  assert.match((await status()).next, /waits for the person.*You cannot approve it\. Do not translate, write or build any code yourself; end your turn\./u)
  assert.match(r.campaigns.reminder(r.root.session)!, /the design is drafted \(.*design\.md\) and waits for the person.*Do not translate, write or build any code yourself; end your turn\./u)
  assert.deepEqual(await r.campaigns.designDecision(r.root, campaignApprovalId(run.id), { changes: false, note: '', by: 'pane' }), { ok: true })
  assert.match((await status()).next, /Write one task per module.*do not translate, edit or build code yourself/u)
  assert.match(r.campaigns.reminder(r.root.session)!, /design approved\. Write one task per module.*Do not translate, edit or build code yourself\./u)
  run.record = { ...run.record, stage: 'running' }
  assert.match((await status()).next, /The engine translates the units with its own agents\. Do nothing unless a decision is asked/u)
  run.detach()
})

test('L5, L6: with the design approved and module tasks missing, the units start after the plan turns; with the tasks there they start at once', async () => {
  const r = rig({ answer: versions })
  const run = await designStage(r)
  r.host.bodies.set('s1', body([]))
  assert.deepEqual(await r.campaigns.designDecision(r.root, campaignApprovalId(run.id), { changes: false, note: '', by: 'pane' }), { ok: true })
  assert.equal(run.stage, 'design')
  for (let turn = 1; turn < PLAN_TURNS_LIMIT; turn++) {
    r.campaigns.turnEnded(r.root.session, r.root)
    await r.campaigns.idle()
    assert.equal(run.stage, 'design', 'not yet: the orchestrator may still write the tasks')
  }
  assert.equal(r.subagents.specs.length, 0)
  r.campaigns.turnEnded(r.root.session, r.root)
  await r.campaigns.idle()
  assert.equal(run.stage, 'running', 'the campaign is not left without agents')
  assert.ok(r.host.cards.some(c => c.text === PLAN_FALLBACK_TEXT))
  assert.equal(r.goals.get(r.root)!.blockedReason?.code, ENGINE_BLOCK)
  assert.equal(lastRun(r).phase, 'implementation')
  await driveRounds(r, run)
  assert.ok(run.allSettled())
  assert.ok(r.subagents.specs.length > 0, 'role agents ran')

  // Module tasks already written when the design is approved: the units start with the approval.
  const r2 = rig({ answer: versions })
  const run2 = await designStage(r2)
  r2.host.bodies.set('s1', body(run2.plan!.modules.map((m, i) => task(10 + i, `Translate ${m.name} from JavaScript to TypeScript`))))
  assert.deepEqual(await r2.campaigns.designDecision(r2.root, campaignApprovalId(run2.id), { changes: false, note: '', by: 'pane' }), { ok: true })
  assert.equal(run2.stage, 'running')
  assert.ok(!r2.host.cards.some(c => c.text === PLAN_FALLBACK_TEXT))
  await driveRounds(r2, run2)
  assert.ok(run2.allSettled())
})

// ---- L6 item 2: the root while the engine owns the work ------------------------------------------------------------

test('L5, L6: a root turn still running is told when the design waits for the person and when the engine takes the units', async () => {
  const sent: { kind: string; text: string }[] = []
  const r = rig({ answer: versions, message: (kind, text) => { sent.push({ kind, text }); return { kind, text } } })
  ;(r.root as unknown as { status: string }).status = 'running'
  const run = await designStage(r)
  // L5: the turn of the request itself is told at the start (it is no goal round and nothing is planned yet), then at the draft.
  assert.deepEqual(sent, [{ kind: 'notice', text: CAMPAIGN_STARTED_TEXT }, { kind: 'notice', text: DESIGN_WAIT_TEXT }])
  assert.match(CAMPAIGN_STARTED_TEXT, /Do not port, write or build any code yourself\..*end your turn\.$/u)
  assert.equal(r.root.injected, 2, 'both steered into the running turn')
  r.host.bodies.set('s1', body(run.plan!.modules.map((m, i) => task(10 + i, `Translate ${m.name} from JavaScript to TypeScript`))))
  assert.deepEqual(await r.campaigns.designDecision(r.root, campaignApprovalId(run.id), { changes: false, note: '', by: 'pane' }), { ok: true })
  await r.campaigns.idle()
  assert.equal(run.stage, 'running')
  assert.deepEqual(sent.at(-1), { kind: 'notice', text: ENGINE_OWNS_TEXT })
  // An idle root gets no notice.
  const quiet: string[] = []
  const r2 = rig({ answer: versions, message: (_kind, text) => { quiet.push(text); return {} } })
  await designStage(r2)
  assert.deepEqual(quiet, [])
  r2.campaigns.campaigns.get('s1')!.detach()
  await driveRounds(r, run)
})

// ---- L6 item 1: a restart while the run waits for a person ------------------------------------------------------------

test('L6: a restart while the run waits for a person does not leave the engine idle: units go on with no goal resume', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(4))
  r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: run.id, kind: 'translation', state: 'running', phase: 'implementation', goal: r.goals.get(r.root)!.id, note: null })
  r.subagents.respond = spec => (spec.label.startsWith('Translator') ? new Promise<never>(() => undefined) : defaultResponder(spec, 0))
  await run.startUnits(r.root)
  await settle(20)
  // The loop marks the run as waiting for the person (the design approval of one module task), then the server stops.
  r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: run.id, kind: 'translation', state: 'waiting_human', phase: 'approval', goal: r.goals.get(r.root)!.id, note: null })
  await stopOld(r, run)
  r.subagents.respond = defaultResponder
  const translators = r.subagents.specs.filter(s => s.label.startsWith('Translator')).length
  const calls = r.goals.calls.length
  const h = host2(r)
  await h.agentCreated(r.root)
  await h.idle()
  const loaded = h.campaigns.get('s1')!
  assert.equal(loaded.isClaiming, true, 'the engine claims again although the run waits for a person')
  assert.ok(!r.goals.calls.slice(calls).includes('resume'), 'no goal resume on the restart path')
  assert.equal(r.goals.get(r.root)!.blockedReason?.code, ENGINE_BLOCK)
  await drain(loaded, 3000)
  assert.ok(r.subagents.specs.filter(s => s.label.startsWith('Translator')).length > translators, 'a translator started after the restart')
  const ledger = r.files.get(`.cortex/aidlc/campaigns/${run.id}/units.jsonl`) ?? ''
  assert.match(ledger, /Returned after a restart/u)
  assert.match(ledger, /translating/u)
  assert.match(ledger, /verified/u)
  assert.ok(loaded.allSettled(), 'every unit settled')
})

test('L6: a running record while the engine claims nothing makes it claim again', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(2))
  r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: run.id, kind: 'translation', state: 'running', phase: 'implementation', goal: null, note: null })
  await run.startUnits(r.root)
  // The state the live run was left in: running stage, nothing stopped or paused, no new claims.
  ;(run as unknown as { claiming: boolean }).claiming = false
  await drain(run)
  assert.equal(run.isClaiming, false)
  assert.equal(run.allSettled(), false, 'units are left')
  const started = r.subagents.specs.length
  // The loop writes a running record (a design approval of one task was made from the pane).
  r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: run.id, kind: 'translation', state: 'running', phase: null, goal: null, note: null })
  await r.campaigns.idle()
  assert.equal(run.isClaiming, true)
  await drain(run, 3000)
  assert.ok(r.subagents.specs.length > started, 'role agents started again')
  assert.ok(run.allSettled())
})

// ---- L6 items 1 and 4: a unit loop that does not advance ------------------------------------------------------------

test('L6: units left, no agent and nothing for minutes is a problem card with the reason and a log line; Check again goes on', async () => {
  const r = rig()
  const timers: (() => void)[] = []
  const manual = (fn: () => void): (() => void) => { timers.push(fn); return () => { const at = timers.indexOf(fn); if (at >= 0) timers.splice(at, 1) } }
  const run = await runningCampaign(r, syntheticPlan(2), 'js->ts', {}, { timer: manual })
  r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: run.id, kind: 'translation', state: 'running', phase: 'implementation', goal: null, note: null })
  await run.startUnits(r.root)
  // The engine stops claiming with units left and tells nobody (as after the restart of the live run).
  ;(run as unknown as { claiming: boolean }).claiming = false
  await drain(run)
  assert.equal(run.allSettled(), false, 'units are left')
  assert.equal(run.stallReason(), null, 'not yet')
  const working = r.campaigns.contribution(r.root.session, r.host.live(r.root.session), null)!.now!
  assert.equal(working.card.kind, 'working')
  r.clock.now += STALL_CARD_MS + 1000
  for (const fire of [...timers]) fire()
  assert.equal(run.stallReason(), 'The engine is not claiming units.')
  assert.ok(r.host.warnings.some(w => w.includes(run.id) && /no unit advanced and no role agent ran for 5 minutes with \d+ units left: The engine is not claiming units\./u.test(w)), 'the host log names the stall')
  assert.equal(r.host.warnings.filter(w => w.includes('no unit advanced')).length, 1, 'once')
  const card = r.campaigns.contribution(r.root.session, r.host.live(r.root.session), null)!.now!
  assert.equal(card.priority, CAMPAIGN_PRIORITY.problem)
  assert.equal(card.card.kind, 'problem')
  assert.equal(card.card.title, STALLED_TITLE)
  assert.match(card.card.detail, /No unit advanced and no agent ran for several minutes\. The engine is not claiming units\./u)
  assert.deepEqual(card.card.actions.map(a => [a.id, a.label]), [['resume', 'Check again']])
  // "Check again" is the resume route of the loop: a running record of the run.
  r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: run.id, kind: 'translation', state: 'running', phase: 'implementation', goal: null, note: null })
  await r.campaigns.idle()
  assert.equal(run.isClaiming, true)
  assert.equal(run.stallReason(), null)
  await drain(run, 3000)
  assert.ok(run.allSettled(), 'the units went on')
  const done = r.campaigns.contribution(r.root.session, r.host.live(r.root.session), null)!.now!
  assert.notEqual(done.card.title, STALLED_TITLE)
})

// ---- r4-r2: the resume route writes waiting_human while an approval is open; one start of the units at a time ----------

/** The record the loop's resume route writes while a kit approval or a question is open (Check again, Retry, Resume). */
const goesOnWaiting = async (r: Rig, run: CampaignRun): Promise<void> => {
  r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: run.id, kind: run.runKind(), state: 'waiting_human', phase: 'approval', goal: null, note: null })
  await r.campaigns.idle()
}

test('L6: Check again on the stall card works while an approval is open (the record says waiting_human)', async () => {
  const r = rig()
  const timers: (() => void)[] = []
  const manual = (fn: () => void): (() => void) => { timers.push(fn); return () => { const at = timers.indexOf(fn); if (at >= 0) timers.splice(at, 1) } }
  const run = await runningCampaign(r, syntheticPlan(2), 'js->ts', {}, { timer: manual })
  r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: run.id, kind: 'translation', state: 'running', phase: 'implementation', goal: null, note: null })
  await run.startUnits(r.root)
  ;(run as unknown as { claiming: boolean }).claiming = false
  await drain(run)
  assert.equal(run.allSettled(), false, 'units are left')
  r.clock.now += STALL_CARD_MS + 1000
  for (const fire of [...timers]) fire()
  assert.equal(r.campaigns.contribution(r.root.session, r.host.live(r.root.session), null)!.now!.card.title, STALLED_TITLE)
  await goesOnWaiting(r, run)
  assert.equal(run.isClaiming, true, 'the engine claims again')
  assert.equal(run.stallReason(), null)
  await drain(run, 3000)
  assert.ok(run.allSettled(), 'the units went on')
})

test('L6: the Resume of a paused campaign works while an approval is open (the record says waiting_human)', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(4))
  await run.startUnits(r.root)
  r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: run.id, kind: 'translation', state: 'paused', phase: 'implementation', goal: r.goals.get(r.root)!.id, note: null })
  await r.campaigns.idle()
  assert.equal(run.isPaused, true)
  await drain(run)
  assert.equal(run.isClaiming, false)
  await goesOnWaiting(r, run)
  assert.equal(run.isPaused, false, 'the engine resumed')
  assert.equal(run.isClaiming, true)
  assert.equal(r.goals.get(r.root)!.blockedReason?.code, ENGINE_BLOCK, 'the goal is held by the engine again')
  await drain(run, 3000)
  assert.ok(run.allSettled() || run.stage === 'integrating')
})

test('L6: Check again on a baseline stop works while an approval is open (the record says waiting_human)', async () => {
  let broken = true
  const r = rig({
    files: { ...shopWorkspace(), 'src/mod0.js': 'export function f0() {\n  return 1\n}\n' },
    toolchain: { tests: () => (broken ? { code: 1, stderr: 'ERROR: runner could not start the token\n' } : null) },
  })
  const run = await runningCampaign(r, syntheticPlan(1), 'refactor:in-place')
  await run.startUnits(r.root)
  for (let i = 0; i < 400 && run.hostFields.stop?.code !== 'baseline'; i++) await settle(2)
  assert.equal(run.hostFields.stop?.code, 'baseline')
  assert.equal(r.campaigns.contribution(r.root.session, r.host.live(r.root.session), null)!.now!.card.title, STOP_TITLES.baseline)
  broken = false
  await goesOnWaiting(r, run)
  assert.equal(run.hostFields.stop, null, 'the baseline was measured again')
  await drain(run, 3000)
  assert.ok(run.allSettled())
})

test('the units are started once: a body change and a turn end while the install still runs start nothing twice', async () => {
  const sent: string[] = []
  // A lock file and no installed packages: the start of the units runs "npm ci".
  const files = Object.fromEntries(Object.entries(shopWorkspace()).filter(([path]) => !path.startsWith('node_modules/')))
  const r = rig({ files, answer: versions, message: (_kind, text) => { sent.push(text); return {} } })
  const run = await designStage(r)
  ;(r.root as unknown as { status: string }).status = 'running'
  const tasks = body(run.plan!.modules.map((m, i) => task(10 + i, `Translate ${m.name} from JavaScript to TypeScript`)))
  r.host.bodies.set('s1', tasks)
  // The install is held open.
  let installs = 0
  let release: () => void = () => undefined
  const gate = new Promise<void>(resolve => { release = resolve })
  const spawn = r.kit.spawner.run.bind(r.kit.spawner)
  r.kit.spawner.run = async req => {
    if (inner(req.argv).includes('ci')) { installs++; await gate }
    return spawn(req)
  }
  let starts = 0
  const start = run.startUnits.bind(run)
  run.startUnits = agent => { starts++; return start(agent) }
  const approved = r.campaigns.designDecision(r.root, campaignApprovalId(run.id), { changes: false, note: '', by: 'pane' })
  for (let i = 0; i < 400 && installs === 0; i++) await settle(2)
  assert.equal(installs, 1, 'the install runs')
  assert.equal(run.stage, 'design', 'the stage is not running yet')
  // Everything that can start the units arrives meanwhile.
  const again = [r.campaigns.bodyChanged(r.root.session, tasks), r.campaigns.bodyChanged(r.root.session, tasks)]
  r.campaigns.turnEnded(r.root.session, r.root)
  await settle(20)
  release()
  assert.deepEqual(await approved, { ok: true })
  await Promise.all(again)
  await r.campaigns.idle()
  assert.equal(run.stage, 'running')
  assert.equal(starts, 1, 'one start of the units')
  assert.equal(installs, 1, 'one install')
  assert.equal(runNotes(r).filter(n => n === 'The engine translates the units').length, 1, 'one run record')
  assert.equal(sent.filter(text => text === ENGINE_OWNS_TEXT).length, 1, 'one notice')
  run.detach()
})
