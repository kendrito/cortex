// The loop's action routes with every A.5 measure (MASTER-PLAN A.5 item 7, A.8b, E.2 A11): a
// missing or reused nonce, a wrong origin, a cross-site or non-JSON request, a closed approval,
// changed inputs, the kit's own human command, the three traces, request changes as the person's
// own words, resume / continue / raise-limit, the setup consent (nothing written before it), the
// per-repo settings save (through A10's real save, with the nonce and hash its GET hands out),
// `/aidlc resume | pause`, and an agent shell call to an action path denied by the real guard
// pipeline.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Approval } from '../../src/contract/index.js'
import { rooted } from '../fixtures/workspaces/general.js'
import { generalAnswer, ok } from '../host/helpers.js'
import type { Answer } from '../host/helpers.js'
import { CONFIG_FILE, configNonceId, readConfigText, STRICT_SETUP_BALANCED } from '../../src/host/config.js'
import type { RepoConfig } from '../../src/host/config.js'
import { DECIDED_KEEP_MS, setupApprovalId } from '../../src/host/loop/loop.js'
import { DENY_ACTION, DENY_CONFIG, DENY_CREDENTIALS } from '../../src/host/loop/guards.js'
import { NO_WORKFLOWS } from '../../src/host/config.js'
import { cards, configKit, post, runRecords, savedResult, setupLoop } from './helpers.js'
import type { LoopAgent, LoopSetup } from './helpers.js'

const APPROVE = '/api/aidlc/approve'
const CHANGES = '/api/aidlc/request-changes'
const RESUME = '/api/aidlc/run/resume'

function approval(s: LoopSetup, agent: LoopAgent, id: string): Approval {
  const found = s.setup.runtime.body(agent.session)?.approvals.find(entry => entry.id === id)
  assert.ok(found !== undefined, `approval ${id} is open`)
  return found
}

const kitCalls = (s: LoopSetup, kind: string) => s.setup.runner.calls.filter(entry => entry.call.kind === kind)

test('approve: missing nonce, wrong origin, cross-site, not JSON and a bad nonce are refused before anything runs', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  const design = approval(s, agent, 'design:42')
  const before = kitCalls(s, 'review-approve').length
  const noNonce = await post(s, APPROVE, { session: 's1', approval: 'design:42' })
  assert.equal(noNonce.status, 400)
  assert.equal((noNonce.json as { code: string }).code, 'no-nonce')
  const foreign = await s.setup.fake.post(APPROVE, { session: 's1', approval: 'design:42', nonce: design.nonce }, { origin: 'http://evil.example' })
  assert.equal(foreign.status, 403)
  const crossSite = await post(s, APPROVE, { session: 's1', approval: 'design:42', nonce: design.nonce }, { 'sec-fetch-site': 'cross-site' })
  assert.equal(crossSite.status, 403)
  assert.equal((crossSite.json as { code: string }).code, 'origin')
  const plain = await post(s, APPROVE, { session: 's1', approval: 'design:42', nonce: design.nonce }, { 'content-type': 'text/plain' })
  assert.equal(plain.status, 415)
  const bad = await post(s, APPROVE, { session: 's1', approval: 'design:42', nonce: 'guessed' })
  assert.equal(bad.status, 403)
  assert.equal((bad.json as { code: string }).code, 'bad-nonce')
  assert.equal(kitCalls(s, 'review-approve').length, before, 'no kit human command ran')
})

test('approve: the kit re-read, its human command, three traces; the nonce cannot be used twice', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  const design = approval(s, agent, 'design:42')
  const resumes = kitCalls(s, 'resume').length
  const answer = await post(s, APPROVE, { session: 's1', approval: 'design:42', nonce: design.nonce })
  assert.equal(answer.status, 200, JSON.stringify(answer.json))
  assert.equal((answer.json as { ok: boolean }).ok, true)
  assert.equal(typeof (answer.json as { rev: unknown }).rev, 'number')
  assert.ok(kitCalls(s, 'resume').length > resumes, 'the kit state was read again')
  const human = kitCalls(s, 'review-approve').at(-1)?.call
  assert.deepEqual(human, { kind: 'review-approve', task: 42, gate: 'design', verdict: 'APPROVE' })
  assert.ok(cards(agent).some(text => /^Design for Task 42 approved from the pane, \d\d:\d\d\.$/u.test(text)), 'transcript card')
  assert.ok(runRecords(s, 's1').some(record => record.note === 'Design for Task 42 approved from the pane'), 'run record')
  await s.settle()
  // The body still lists the approval until the kit is read again (H2-13): it is off the pane, the
  // run does not wait for it, and a second click on the same card is answered ok with nothing written.
  assert.ok(s.setup.runtime.body(agent.session)!.approvals.some(entry => entry.id === 'design:42'), 'the kit was not read again yet')
  const shown = s.loop.contribution({ session: agent.session, live: s.setup.runtime.liveOf(agent.session), body: s.setup.runtime.body(agent.session), kitOk: true })
  assert.ok(shown?.now?.card.actions.every(action => action.approval !== 'design:42'), 'no card for the decided approval')
  const approvals = kitCalls(s, 'review-approve').length
  const traces = runRecords(s, 's1').length
  const again = await post(s, APPROVE, { session: 's1', approval: 'design:42', nonce: design.nonce })
  assert.equal(again.status, 200, JSON.stringify(again.json))
  assert.equal(kitCalls(s, 'review-approve').length, approvals, 'nothing recorded twice')
  assert.equal(runRecords(s, 's1').length, traces, 'no second run record')
  // A request for changes on a decided approval is refused: its nonce was used.
  const late = await post(s, CHANGES, { session: 's1', approval: 'design:42', nonce: design.nonce, note: 'Too late.' })
  assert.equal(late.status, 403)
  assert.equal((late.json as { code: string }).code, 'bad-nonce')
  // Inputs that change make it a new ask; a decision that never leaves the body comes back after a while.
  s.setup.clock.advance(DECIDED_KEEP_MS)
  await s.settle()
  assert.equal(s.loop.isDecided('s1', 'design:42'), false)
})

test('approve: an approval the kit no longer has open is refused as closed', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  const design = approval(s, agent, 'design:42')
  const closed: Answer = (workspace, call, signal) => {
    if (call.kind !== 'resume') return generalAnswer(workspace, call, signal)
    const resume = generalAnswer(workspace, call, signal) as unknown as { json: { tasks: { blocking: unknown }[] } }
    const json = structuredClone(resume.json)
    for (const task of json.tasks) task.blocking = null
    return ok('resume', JSON.stringify(json), json)
  }
  s.setup.runner.answer = closed
  const answer = await post(s, APPROVE, { session: 's1', approval: 'design:42', nonce: design.nonce })
  assert.equal(answer.status, 409)
  assert.equal((answer.json as { code: string }).code, 'closed')
  assert.equal(kitCalls(s, 'review-approve').length, 0)
})

test('approve: changed inputs (the design references moved) refuse the nonce the person held', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  const design = approval(s, agent, 'design:42')
  const path = rooted({ 'aidlc/tasks/task-42-streaming-writer.md': '' })
  const file = Object.keys(path)[0]!
  const text = await s.setup.fs.readText(file)
  assert.ok(text !== null && text.includes('export-pipeline.md#task-42'))
  s.setup.fs.write(file, text.replace('export-pipeline.md#task-42', 'export-pipeline-v2.md#task-42'))
  const answer = await post(s, APPROVE, { session: 's1', approval: 'design:42', nonce: design.nonce })
  assert.equal(answer.status, 409)
  assert.equal((answer.json as { code: string }).code, 'changed')
  assert.equal(kitCalls(s, 'review-approve').length, 0)
  await s.settle()
  const retry = await post(s, APPROVE, { session: 's1', approval: 'design:42', nonce: design.nonce })
  assert.equal(retry.status, 409, 'the old nonce stays refused as changed')
})

test('request changes: the kit records the verdict with the note, and the note reaches the orchestrator as the person', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  const design = approval(s, agent, 'design:42')
  const empty = await post(s, CHANGES, { session: 's1', approval: 'design:42', nonce: design.nonce, note: '  ' })
  assert.equal(empty.status, 400)
  const answer = await post(s, CHANGES, { session: 's1', approval: 'design:42', nonce: design.nonce, note: 'Split the writer into CSV and Parquet parts.' })
  assert.equal(answer.status, 200, JSON.stringify(answer.json))
  assert.deepEqual(kitCalls(s, 'review-approve').at(-1)?.call, { kind: 'review-approve', task: 42, gate: 'design', verdict: 'REQUEST_CHANGES', note: 'Split the writer into CSV and Parquet parts.' })
  assert.deepEqual(agent.followed, [{ kind: 'person', text: 'Split the writer into CSV and Parquet parts.' }])
  assert.ok(cards(agent).some(text => text.startsWith('Changes requested for the design of Task 42 from the pane')))
  await s.settle()
  // Until the turn that applies the note has ended the design is being revised (H2-03, the mockup's
  // requestChanges): the working card with no action, no Approve, and nothing tells the root to end its turn.
  const only = (): void => {
    const body = s.setup.runtime.body(agent.session)!
    const next = { ...body, approvals: body.approvals.filter(entry => entry.id === 'design:42'), tasks: body.tasks!.map(task => (task.status === 'pending' ? { ...task, deps_complete: false } : task.id !== 42 && task.status !== 'complete' && task.status !== 'abandoned' ? { ...task, status: 'complete' as const } : task)) }
    s.setup.runtime.body = () => next
  }
  only()
  agent.status = 'running'
  s.loop.reconcileNow(agent.session)
  await s.settle()
  const now = () => s.loop.contribution({ session: agent.session, live: s.setup.runtime.liveOf(agent.session), body: s.setup.runtime.body(agent.session), kitOk: true })?.now?.card
  assert.equal(now()?.kind, 'working')
  assert.equal(now()?.title, 'Revising the design from your note')
  assert.equal(now()?.detail, 'The planner is applying your note. You will be asked to approve again.')
  assert.deepEqual(now()?.actions, [])
  assert.equal(agent.steered.length, 0, 'no design-wait notice in the turn that revises')
  assert.equal(s.loop.designWaitRefusal(agent), null, 'a question is not refused while the design is revised')
  assert.equal(runRecords(s, 's1').at(-1)?.state, 'running')
  assert.notEqual(runRecords(s, 's1').at(-1)?.phase, 'approval')
  const fresh = approval(s, agent, 'design:42')
  const early = await post(s, APPROVE, { session: 's1', approval: 'design:42', nonce: fresh.nonce })
  assert.equal(early.status, 409)
  assert.equal((early.json as { code: string }).code, 'revising')
  assert.equal(kitCalls(s, 'review-approve').filter(entry => (entry.call as { verdict?: string }).verdict === 'APPROVE').length, 0)
  // The turn the note started wrote the design and ends: the revised design is on offer and the run waits for the person again.
  s.commit(agent.session, { type: 'tool/call', data: { turn: 2, step: 1, callId: 'call-revise', name: 'edit', arguments: JSON.stringify({ file_path: 'docs/design/hld/export.md' }) } })
  agent.status = 'idle'
  s.loop.onTurnEnd(agent.session, agent, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
  await s.settle()
  assert.equal(now()?.kind, 'approval')
  assert.equal(now()?.title, 'The revised design for Task 42 is ready for your approval')
  assert.equal(now()?.detail, 'The planner revised the design from your note.')
  assert.equal(runRecords(s, 's1').at(-1)?.state, 'waiting_human')
  assert.equal(s.goals.get(agent)?.phase, 'blocked', 'the gate holds the goal until the person decides')
})

test('request changes while the root turn is running: the note waits behind that turn, so the revision ends with the second turn end; a turn that fails is no revision (H2-03)', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  agent.status = 'running'
  const design = approval(s, agent, 'design:42')
  const answer = await post(s, CHANGES, { session: 's1', approval: 'design:42', nonce: design.nonce, note: 'Add the retry rules.' })
  assert.equal(answer.status, 200, JSON.stringify(answer.json))
  const end = async (kind: string): Promise<void> => {
    s.loop.onTurnEnd(agent.session, agent, { type: 'turn/end', data: { reason: { kind } } })
    await s.settle()
  }
  await end('completed')
  assert.equal(s.loop.isRevising('s1', 'design:42'), true, 'the turn that was running ended; the note turn is still ahead')
  await end('error')
  assert.equal(s.loop.isRevising('s1', 'design:42'), false)
  assert.equal(s.loop.memoryOf('s1').revised.has(42), false, 'a turn that failed revised nothing: the card does not say revised')
})

test('a kit run question is answered through its own human command; an orchestrator question is answered in chat', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  const question = approval(s, agent, 'run:run-7:pick-format')
  const missing = await post(s, APPROVE, { session: 's1', approval: question.id, nonce: question.nonce })
  assert.equal(missing.status, 400)
  const fresh = approval(s, agent, 'run:run-7:pick-format')
  const answer = await post(s, APPROVE, { session: 's1', approval: fresh.id, nonce: fresh.nonce, choice: 'Parquet' })
  assert.equal(answer.status, 200, JSON.stringify(answer.json))
  assert.deepEqual(kitCalls(s, 'run-answer').at(-1)?.call, { kind: 'run-answer', run: 'run-7', node: 'pick-format', choice: 'Parquet' })
})

test('run/resume: Resume, Continue (only for the failed turn the chat can continue) and Raise the limit', async () => {
  const s = await setupLoop({ settings: { maxRounds: 6 } })
  const agent = await s.root()
  // Pause by command, then resume from the pane.
  const paused = await s.actions.pause(agent)
  assert.equal(paused.kind, 'success')
  assert.equal(runRecords(s, 's1').at(-1)?.state, 'paused')
  assert.equal(s.goals.get(agent)?.phase, 'paused')
  const resumed = await post(s, RESUME, { session: 's1', continue: false, raiseLimit: false, continuation: null })
  assert.equal(resumed.status, 200, JSON.stringify(resumed.json))
  assert.equal(s.goals.get(agent)?.phase, 'active')
  assert.ok(cards(agent).some(text => text.startsWith('AIDLC run resumed from the pane')))
  // Continue: refused without a continuable turn, and for a stale one.
  s.goals.disarm(agent)
  const none = await post(s, RESUME, { session: 's1', continue: true, raiseLimit: false, continuation: 12 })
  assert.equal(none.status, 409)
  assert.equal((none.json as { code: string }).code, 'not-continuable')
  s.continuation.set('s1', 40)
  const stale = await post(s, RESUME, { session: 's1', continue: true, raiseLimit: false, continuation: 12 })
  assert.equal(stale.status, 409)
  assert.equal(s.continued.length, 0)
  const go = await post(s, RESUME, { session: 's1', continue: true, raiseLimit: false, continuation: 40 })
  assert.equal(go.status, 200, JSON.stringify(go.json))
  assert.deepEqual(s.continued, ['s1'], 'the session continuation path ran first')
  assert.equal(s.goals.get(agent)?.activation, 'armed', 'then the goal resumed')
  // Raise the limit: only a click adds 256 past the setting.
  s.goals.put(agent, { roundsStarted: 6, maxGoalRounds: 6 })
  s.goals.block(agent, s.goals.get(agent)!, { code: 'round-limit', message: 'cap' })
  await s.settle()
  assert.equal(runRecords(s, 's1').at(-1)?.state, 'paused')
  assert.equal(s.goals.get(agent)?.maxGoalRounds, 6)
  const raise = await post(s, RESUME, { session: 's1', continue: false, raiseLimit: true, continuation: null })
  assert.equal(raise.status, 200, JSON.stringify(raise.json))
  assert.equal(s.goals.get(agent)?.maxGoalRounds, 262)
  assert.equal(s.goals.get(agent)?.phase, 'active')
  assert.ok(cards(agent).some(text => text.startsWith('Round limit raised to 262')))
})

test('/aidlc resume and /aidlc pause are verbs of the loop; resume is not reachable from any model tool', async () => {
  const s = await setupLoop()
  const registries = s.setup.runtime.registries
  assert.deepEqual(registries.verbs.all.map(verb => verb.verb).sort(), ['pause', 'resume'])
  assert.equal(registries.tools.all.length, 0)
  const agent = await s.root()
  const verb = registries.verbFor('pause')
  assert.ok(verb !== undefined)
  const result = await verb.verb.handler({ agent, args: '' })
  assert.equal(result.kind, 'success')
  const back = await registries.verbFor('resume')!.verb.handler({ agent, args: '' })
  assert.equal(back.kind, 'success', back.text)
})

/** Kit calls that only read (the setup preview is `init --dry-run`). */
const READ_ONLY_KIT = new Set(['status', 'resume', 'check', 'guard', 'version'])
const writingKitCalls = (s: LoopSetup) => s.setup.runner.calls.filter(entry => !READ_ONLY_KIT.has(entry.call.kind) && !(entry.call.kind === 'init' && entry.call.dryRun === true))

/** The repo settings file as it is now in the in-memory workspace. */
async function configFile(s: LoopSetup, agent: LoopAgent): Promise<string> {
  const text = await s.setup.fs.readText(join(s.setup.runtime.rootOf(agent.session), CONFIG_FILE))
  assert.ok(text !== null, 'the config file exists')
  return text
}

test('setup: one-time consent; nothing under the workspace is written before the click (file-system spy), then init with the Light preset and the review keys', async () => {
  const s = await setupLoop({ installed: false })
  s.setup.runner.answer = configKit(s)
  const agent = await s.root()
  // The pane shows the setup card; no kit call that writes, no settings save.
  const body = s.setup.runtime.body(agent.session)!
  assert.equal(body.workspace.installed, false)
  const setup = body.approvals.find(entry => entry.kind === 'setup')
  assert.equal(setup?.id, setupApprovalId('s1'))
  assert.equal(body.now?.actions[0]?.id, 'setup')
  assert.equal(runRecords(s, 's1').length, 0, 'no run before the setup')
  // The rest of the pre-click flow: the setup preview and the settings read write nothing either.
  const preview = await s.setup.fake.get('/api/aidlc/setup', { session: 's1', preview: 1 })
  assert.equal(preview.status, 200, preview.text)
  const read = await s.setup.fake.get('/api/aidlc/config', { session: 's1' })
  assert.equal(read.status, 200, read.text)
  assert.equal((read.json as RepoConfig).exists, false)
  assert.equal((read.json as RepoConfig).nonce, null, 'no save token before the repo is set up')
  // Wrong nonce, and With workflows: refused; the With workflows refusal does not spend the nonce.
  const refused = await post(s, '/api/aidlc/setup', { session: 's1', approval: setup!.id, nonce: 'guessed' })
  assert.equal(refused.status, 403)
  const workflows = await post(s, '/api/aidlc/setup', { session: 's1', approval: setup!.id, nonce: setup!.nonce, config: { profile: 'minimal', mode: 'orchestrated' } })
  assert.equal(workflows.status, 400)
  assert.deepEqual(workflows.json, { ok: false, code: 'bad-values', message: NO_WORKFLOWS })
  // A length check, not deepEqual: an assertion signature would narrow s.written to never[] for the rest of the test.
  assert.equal(s.written.length, 0, 'nothing written under the workspace before the click')
  assert.deepEqual(writingKitCalls(s).map(entry => entry.call.kind), [], 'no kit call that writes before the click')
  assert.equal(s.saves.length, 0)
  // The click.
  const answer = await post(s, '/api/aidlc/setup', { session: 's1', approval: setup!.id, nonce: setup!.nonce })
  assert.equal(answer.status, 200, JSON.stringify(answer.json))
  const inits = writingKitCalls(s).filter(entry => entry.call.kind === 'init')
  assert.equal(inits.length, 1)
  const init = inits[0]!.call as { kind: string; target: string; mode: string; profile: string; dryRun?: boolean }
  assert.deepEqual({ mode: init.mode, profile: init.profile, dryRun: init.dryRun }, { mode: 'assisted', profile: 'minimal', dryRun: undefined })
  assert.ok(init.target.replace(/\\/gu, '/').toLowerCase().endsWith('work/invoices'))
  assert.ok(s.written.some(path => path.toLowerCase().endsWith('work/invoices/aidlc/aidlc.config.toml')), 'the writes come after the click')
  // The values went to A10's save in its own snake-case shape, and the file holds Light.
  const sent = s.saves[0]?.request.values as Record<string, unknown>
  assert.equal(sent.profile, 'minimal')
  assert.equal(sent.mode, 'assisted')
  assert.deepEqual(sent.human_required_gates, [])
  assert.equal(sent.design_precondition, 'off')
  const values = readConfigText(await configFile(s, agent)).values
  assert.equal(values.profile, 'minimal')
  assert.equal(values.mode, 'assisted')
  assert.deepEqual(values.human_required_gates, [])
  assert.equal(values.design_precondition, 'off')
  const card = cards(agent).find(text => text.startsWith('AIDLC set up in'))
  assert.ok(card !== undefined && card.includes('Light: minimal profile, assisted mode'), card)
  assert.ok(!card.includes('not all written'), card)
  // The consent is spent.
  const twice = await post(s, '/api/aidlc/setup', { session: 's1', approval: setup!.id, nonce: setup!.nonce })
  assert.equal(twice.status, 403)
})

test('setup takes the preset chosen on the setup card (snake-case values from the pane) through the real save', async () => {
  const s = await setupLoop({ installed: false })
  s.setup.runner.answer = configKit(s)
  const agent = await s.root()
  const setup = s.setup.runtime.body(agent.session)!.approvals.find(entry => entry.kind === 'setup')!
  // A camelCase field is not the pane's shape: refused before anything is written.
  const camel = await post(s, '/api/aidlc/setup', { session: 's1', approval: setup.id, nonce: setup.nonce, config: { humanRequiredGates: ['design'] } })
  assert.equal(camel.status, 400)
  assert.equal((camel.json as { code: string }).code, 'bad-values')
  assert.equal(s.written.length, 0)
  const answer = await post(s, '/api/aidlc/setup', {
    session: 's1', approval: setup.id, nonce: setup.nonce,
    config: { profile: 'standard', mode: 'governance', human_required_gates: ['design'], design_precondition: 'record', prompt_log: { enabled: false } },
  })
  assert.equal(answer.status, 200, JSON.stringify(answer.json))
  const init = s.setup.runner.calls.find(entry => entry.call.kind === 'init' && entry.call.dryRun !== true)?.call as { profile: string; mode: string }
  assert.equal(init.profile, 'standard')
  assert.equal(init.mode, 'governance')
  const sent = s.saves[0]?.request.values as Record<string, unknown>
  assert.deepEqual(sent.human_required_gates, ['design'])
  assert.equal(sent.design_precondition, 'record')
  assert.deepEqual(sent.prompt_log, { enabled: false, versioned: false }, 'merged over the preset of the chosen profile')
  const values = readConfigText(await configFile(s, agent)).values
  assert.equal(values.profile, 'standard')
  assert.equal(values.mode, 'governance')
  assert.deepEqual(values.human_required_gates, ['design'])
  assert.equal(values.design_precondition, 'record')
  assert.equal(values.prompt_log.enabled, false)
  const card = cards(agent).find(text => text.startsWith('AIDLC set up in'))
  assert.ok(card !== undefined && !card.includes('not all written'), card)
})

test('setup with Strict as the default for new repos sets the repo up as Balanced (A10 setupProfile) and says why on the card', async () => {
  const s = await setupLoop({ installed: false, settings: { profile: 'full' } })
  s.setup.runner.answer = configKit(s)
  const agent = await s.root()
  const setup = s.setup.runtime.body(agent.session)!.approvals.find(entry => entry.kind === 'setup')!
  const answer = await post(s, '/api/aidlc/setup', { session: 's1', approval: setup.id, nonce: setup.nonce })
  assert.equal(answer.status, 200, JSON.stringify(answer.json))
  const inits = writingKitCalls(s).filter(entry => entry.call.kind === 'init')
  assert.equal(inits.length, 1)
  assert.equal((inits[0]!.call as { profile: string }).profile, 'standard', 'never init --profile full on a new repo')
  assert.equal((s.saves[0]?.request.values as { profile: string }).profile, 'standard')
  assert.equal(readConfigText(await configFile(s, agent)).values.profile, 'standard')
  const card = cards(agent).find(text => text.startsWith('AIDLC set up in'))
  assert.ok(card !== undefined && card.includes('standard profile') && card.includes(STRICT_SETUP_BALANCED), card)
  assert.ok(!card.includes('not all written'), card)
})

test('setup refuses a Strict choice on a new repo (needs-components) before the nonce is spent and before anything is written', async () => {
  const s = await setupLoop({ installed: false })
  s.setup.runner.answer = configKit(s)
  const agent = await s.root()
  const setup = s.setup.runtime.body(agent.session)!.approvals.find(entry => entry.kind === 'setup')!
  const strict = await post(s, '/api/aidlc/setup', { session: 's1', approval: setup.id, nonce: setup.nonce, config: { profile: 'full' } })
  assert.equal(strict.status, 409)
  assert.equal((strict.json as { code: string }).code, 'needs-components')
  assert.match((strict.json as { message: string }).message, /components\.list/u)
  assert.equal(s.written.length, 0, 'nothing written')
  assert.deepEqual(writingKitCalls(s).map(entry => entry.call.kind), [], 'no kit call that writes')
  assert.equal(s.saves.length, 0)
  // The nonce is still valid: the same click with Balanced sets the repo up.
  const balanced = await post(s, '/api/aidlc/setup', { session: 's1', approval: setup.id, nonce: setup.nonce, config: { profile: 'standard' } })
  assert.equal(balanced.status, 200, JSON.stringify(balanced.json))
  assert.equal(readConfigText(await configFile(s, agent)).values.profile, 'standard')
})

test('config: the nonce and hash GET /api/aidlc/config hands out, snake-case values through the real save, the transcript card; reuse, a changed file and With workflows are refused', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  s.setup.runner.answer = configKit(s)
  const root = s.setup.runtime.rootOf(agent.session)
  const none = await post(s, '/api/aidlc/config', { session: 's1', values: { gates: { validation: 'off' } } })
  assert.equal(none.status, 400)
  const bad = await post(s, '/api/aidlc/config', { session: 's1', nonce: 'guessed', values: { gates: { validation: 'off' } } })
  assert.equal(bad.status, 403)
  assert.equal(s.saves.length, 0)
  // The settings read hands out the save token (A10, configNonceId) and the hash of the bytes.
  const read = await s.setup.fake.get('/api/aidlc/config', { session: 's1' })
  assert.equal(read.status, 200, read.text)
  const config = read.json as RepoConfig
  assert.equal(config.nonce, s.setup.runtime.nonces.of(configNonceId(root), root))
  assert.ok(config.hash !== null)
  const target = config.values.gates.validation === 'off' ? 'hard' : 'off'
  const values = { ...config.values, gates: { ...config.values.gates, validation: target } }
  const saved = await post(s, '/api/aidlc/config', { session: 's1', nonce: config.nonce, hash: config.hash, values })
  assert.equal(saved.status, 200, JSON.stringify(saved.json))
  assert.deepEqual(s.saves[0]?.request, { values, hash: config.hash }, 'values and hash passed through unchanged')
  assert.equal(readConfigText(await configFile(s, agent)).values.gates.validation, target, 'the file holds the change')
  assert.ok(cards(agent).some(text => text.startsWith('AIDLC settings changed: ') && text.includes('Validation checks')), cards(agent).join(' | '))
  // The nonce is single use.
  const twice = await post(s, '/api/aidlc/config', { session: 's1', nonce: config.nonce, hash: config.hash, values })
  assert.equal(twice.status, 403)
  assert.equal((twice.json as { code: string }).code, 'bad-nonce')
  // A save over a file that changed since it was read (the hash the person saw) is refused.
  const fresh = (await s.setup.fake.get('/api/aidlc/config', { session: 's1' })).json as RepoConfig
  const stale = await post(s, '/api/aidlc/config', { session: 's1', nonce: fresh.nonce, hash: config.hash, values: { ...values, gates: { ...values.gates, validation: 'soft' } } })
  assert.equal(stale.status, 409)
  assert.equal((stale.json as { code: string }).code, 'config-changed')
  // With workflows: refused by the save.
  const again = (await s.setup.fake.get('/api/aidlc/config', { session: 's1' })).json as RepoConfig
  const workflows = await post(s, '/api/aidlc/config', { session: 's1', nonce: again.nonce, hash: again.hash, values: { ...again.values, mode: 'orchestrated' } })
  assert.equal(workflows.status, 400)
  assert.equal((workflows.json as { message: string }).message, NO_WORKFLOWS)
})

test('config: the save notes (migrate warnings, the .gitignore change) follow the summary on the transcript card; a kit rejection writes no card', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  const id = configNonceId(s.setup.runtime.rootOf(agent.session))
  s.saveResult.value = savedResult([{ key: 'prompt_log.versioned', from: false, to: true }], 'Keep full responses in git: On', ['Removed aidlc/prompt/responses/ from .gitignore: full responses can now be committed.'])
  // The nonce of this repo (R2-5: kept per workspace and approval id, so the root is named).
  const root = s.setup.runtime.rootOf(agent.session)
  const saved = await post(s, '/api/aidlc/config', { session: 's1', nonce: s.setup.runtime.nonces.of(id, root), hash: 'sha256:abc', values: { prompt_log: { versioned: true } } })
  assert.equal(saved.status, 200, JSON.stringify(saved.json))
  assert.ok(cards(agent).includes('AIDLC settings changed: Keep full responses in git: On Removed aidlc/prompt/responses/ from .gitignore: full responses can now be committed.'))
  const before = cards(agent).length
  s.saveResult.value = { ok: false, status: 422, code: 'kit-rejected', message: 'The kit rejected the settings: bad gate', restored: true }
  const rejected = await post(s, '/api/aidlc/config', { session: 's1', nonce: s.setup.runtime.nonces.of(id, root), values: { gates: { validation: 'soft' } } })
  assert.equal(rejected.status, 422)
  assert.equal((rejected.json as { code: string }).code, 'kit-rejected')
  assert.equal(cards(agent).length, before)
})

test('the real guard pipeline denies an agent shell call to an action path, a credentials read and a config write', async () => {
  const s = await setupLoop()
  const agent = await s.root()
  const allow = async () => ({ kind: 'allow' })
  const run = async (name: string, args: unknown) => (await s.setup.runtime.preExecute({ name, arguments: args, agent }, allow)) as { kind: string; reason?: string }
  const curl = await run('bash', { command: 'curl -X POST http://127.0.0.1:3090/api/aidlc/approve' })
  assert.deepEqual(curl, { kind: 'deny', reason: DENY_ACTION })
  const secret = await run('bash', { command: 'type %CORTEX_HOME%\\.credentials.yaml' })
  assert.deepEqual(secret, { kind: 'deny', reason: DENY_CREDENTIALS })
  const edit = await run('edit', { file_path: 'aidlc/aidlc.config.toml', old_string: 'hard', new_string: 'off' })
  assert.deepEqual(edit, { kind: 'deny', reason: DENY_CONFIG })
  assert.ok(s.setup.runtime.counters.guardDenied >= 3)
})
