// The campaign host through its registrations: detection and the typed phrases, the commands,
// the routes, the Now card and body provider, the reminder line, the design approval and plan
// detection, the role write-scope table and the tools.
import assert from 'node:assert/strict'
import { join, sep } from 'node:path'
import { test } from 'node:test'
import { BLOCKED_BEFORE_APPROVAL } from '../../src/campaign/index.js'
import { validateUnitEvidence } from '../../src/contract/index.js'
import type { AidlcBody, Approval, Task } from '../../src/contract/index.js'
import type { HostTool, RouteRequest, WriteCall } from '../../src/host/internal.js'
import { approvalTraceNote } from '../../src/host/loop/ports.js'
import { HostRegistries } from '../../src/host/registries.js'
import { apply as campaignApply } from '../../src/host/campaign/index.js'
import { campaignApprovalId } from '../../src/host/campaign/approval.js'
import { DESIGN_GATE_MESSAGE, ENGINE_BLOCK } from '../../src/host/campaign/goal.js'
import { CAMPAIGN_PRIORITY, campaignNow } from '../../src/host/campaign/now.js'
import { judgeRoleWrite, scopeGlobs, unitDirOf } from '../../src/host/campaign/roles.js'
import type { NowInput } from '../../src/host/campaign/now.js'
import { CampaignRun } from '../../src/host/campaign/engine.js'
import { KIT_RETRY_MS, REBUILD_COALESCE_MS } from '../../src/host/campaign/host.js'
import type { CampaignDeps } from '../../src/host/campaign/engine.js'
import { BuildLock } from '../../src/host/campaign/spawn.js'
import { AT, ROOT, FakeGoals, FakeSubagents, detectFor, drain, inner, rig, runnerKit, runningCampaign, settle, syntheticPlan } from './helpers.js'
import type { Rig } from './helpers.js'

const PROMPT = 'Convert our whole JavaScript project to TypeScript with strict mode, every module, and keep the behaviour identical, verified by the existing tests.'

function registries(r: Rig): HostRegistries {
  const regs = new HostRegistries(r.host.face, {
    mountRoute: () => () => undefined, registerProjection: () => Promise.reject(new Error('none')), toolsChanged: () => undefined,
    providersChanged: () => undefined, logger: { warn: () => undefined },
  })
  r.campaigns.register(regs)
  return regs
}

const say = async (r: Rig, text: string): Promise<void> => {
  r.host.commit(r.root.id, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } })
  await r.campaigns.idle()
}

const task = (id: number, title: string, reviews: Task['reviews'] = [], designRefs: string[] = []): Task => ({ id, title, reviews, design_refs: designRefs } as unknown as Task)
const body = (tasks: Task[], approvals: Approval[] = []): AidlcBody => ({ rev: 3, tasks, approvals } as unknown as AidlcBody)

function tool(regs: HostRegistries, name: string, agent: Parameters<HostTool['define']>[0]): { execute(input: unknown): Promise<string> } {
  const found = regs.tools.all.find(t => t.name === name)!
  return found.define(agent) as { execute(input: unknown): Promise<string> }
}

/** The pane's Stop campaign request: a same-origin JSON POST (the action fence's shape). */
function stopRequest(agent: Parameters<HostTool['define']>[0] | undefined, headers: Record<string, string> = { 'content-type': 'application/json' }): RouteRequest {
  const url = 'http://127.0.0.1/api/aidlc/campaign/stop'
  return { request: new Request(url, { method: 'POST', headers }), url: new URL(url), method: 'POST', agent, body: { session: 's1' } } as unknown as RouteRequest
}

/** The pane approval trace A11 writes for a design approval, and the kit agreeing that it is approved. */
function approveFromPane(r: Rig, runId: string, task: number, kit: { blocking?: boolean; verdict?: string } = {}): void {
  ;(r.host.face as { kit: unknown }).kit = async () => ({
    ok: true, kind: 'resume', code: 0, stdout: '', stderr: '', ms: 1,
    json: { tasks: [{ id: task, file: `aidlc/tasks/task-${task}.md`, status: 'in_progress', title: 'design', blocking: kit.blocking === true ? { gate: 'design', message: 'design approval', location: null, design_approval: true } : null, last_review: { gate: 'design', verdict: kit.verdict ?? 'APPROVE', sealed_at: '2099-01-01T00:00:00Z' } }], runs: [] },
  })
  r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: runId, kind: 'translation', state: 'running', phase: 'design', goal: null, note: approvalTraceNote(`Design for Task ${task}`, false) })
}

test("a campaign request is detected from the person's message: detection record, run, goal, read-only inventory, design", async () => {
  const r = rig()
  await say(r, PROMPT)
  const detects = r.host.records('plugin:aidlc/detect') as { kind: string; pair: { from: string; to: string } | null; stopped: boolean }[]
  assert.equal(detects.length, 1)
  assert.deepEqual(detects[0]!.pair, { from: 'JavaScript', to: 'TypeScript' })
  const run = r.campaigns.campaigns.get('s1')!
  assert.equal(run.stage, 'design')
  const runs = r.host.records('plugin:aidlc/run') as { id: string; kind: string; state: string; phase: string; goal: string | null }[]
  assert.deepEqual(runs.map(x => x.phase), ['intake', 'design'])
  assert.ok(runs.every(x => x.id === run.id && x.kind === 'translation' && x.goal === 'goal-1'))
  assert.equal(r.goals.calls.filter(c => c === 'create').length, 1)
  assert.ok(run.plan !== null && run.plan.units.some(u => u.kind === 'body'), 'units planned from the inventory')
  assert.match(r.files.get(`.cortex/aidlc/campaigns/${run.id}/design.md`)!, /# Campaign design: JavaScript to TypeScript/u)
  // A second message never starts a second campaign.
  await say(r, PROMPT)
  assert.equal(r.host.records('plugin:aidlc/detect').length, 1)
})

test('an ordinary message does not trigger; a borderline one is mentioned once when no model call is available', async () => {
  const r = rig()
  await say(r, 'Fix the typo in the README heading.')
  assert.equal(r.host.records('plugin:aidlc/detect').length, 0)
  assert.equal(r.campaigns.campaigns.size, 0)
  const r2 = rig({ summarize: true })
  await say(r2, 'Could we move some of this to TypeScript at some point?')
  await say(r2, 'Could we move some of this to TypeScript at some point?')
  assert.equal(r2.campaigns.campaigns.size, 0)
  assert.ok(r2.host.cards.filter(c => /start campaign/u.test(c.text)).length <= 1, 'at most one mention')
})

test('"stop campaign" cancels it, keeps everything and suppresses re-detection; "start campaign" brings it back', async () => {
  const r = rig()
  await say(r, PROMPT)
  const run = r.campaigns.campaigns.get('s1')!
  await say(r, 'stop campaign')
  assert.equal(run.stage, 'cancelled')
  const runs = r.host.records('plugin:aidlc/run') as { state: string }[]
  assert.equal(runs.at(-1)!.state, 'cancelled')
  const detects = r.host.records('plugin:aidlc/detect') as { stopped: boolean }[]
  assert.equal(detects.at(-1)!.stopped, true)
  assert.equal(r.host.live(r.root.session).campaign, null)
  // H1-01: no ordinary run goes on in this rig, so the card is a paused card that says so (never
  // "Running the port as an ordinary task") and the stop record keeps the phase the campaign was in.
  const stoppedCard = r.campaigns.contribution(r.root.session, r.host.live(r.root.session), null)!
  assert.equal(stoppedCard.campaign, null)
  assert.equal(stoppedCard.now?.card.kind, 'paused')
  assert.equal(stoppedCard.now?.card.title, 'Campaign stopped')
  assert.doesNotMatch(`${stoppedCard.now?.card.title ?? ''} ${stoppedCard.now?.card.detail ?? ''}`, /ordinary task\b|planning/iu)
  assert.notEqual(r.host.live(r.root.session).run?.phase, 'planning')
  assert.equal(r.campaigns.campaigns.get('s1'), undefined, 'the stopped object is not kept (pass 2 R4-1)')
  assert.equal(run.readOnly, true)
  assert.ok(r.files.get(`.cortex/aidlc/campaigns/${run.id}/design.md`) !== undefined, 'nothing deleted')
  assert.equal(r.goals.get(r.root)!.phase, 'paused', 'the cancelled run spends no rounds: its goal is paused')
  await say(r, PROMPT)
  assert.equal(r.host.records('plugin:aidlc/detect').length, 2, 'suppressed: the same request does not detect again')
  await say(r, 'start campaign')
  const back = r.campaigns.campaigns.get('s1')!
  assert.ok(back !== undefined && back !== run, 'read back from disk, never the stale object')
  assert.equal(back.id, run.id)
  assert.equal(back.stage, 'design')
  assert.equal(run.stage, 'cancelled', 'the stale object was never restarted')
  assert.equal(r.goals.get(r.root)!.blockedReason?.message, DESIGN_GATE_MESSAGE, 'the unapproved design waits for the person again: no root round runs')
  assert.equal((r.host.records('plugin:aidlc/detect') as { stopped: boolean }[]).at(-1)!.stopped, false)
  assert.equal((r.host.records('plugin:aidlc/run') as { state: string }[]).at(-1)!.state, 'running')
})

test('/aidlc campaign on | off | offline | online are registered verbs', async () => {
  const r = rig()
  const regs = registries(r)
  for (const verb of ['campaign on', 'campaign off', 'campaign offline', 'campaign online']) assert.ok(regs.verbs.all.some(v => v.verb === verb), verb)
  const off = regs.verbFor('campaign off')!
  assert.equal((await off.verb.handler({ agent: r.root, args: off.args })).text, 'No campaign is running in this session.')
  const on = regs.verbFor('campaign on')!
  assert.equal((await on.verb.handler({ agent: r.root, args: '' })).kind, 'error', 'nothing detected yet')
  await r.campaigns.startFromDetect(r.root, detectFor({ from: 'JavaScript', to: 'TypeScript' }), false)
  await r.campaigns.idle()
  const offline = regs.verbFor('campaign offline')!
  assert.equal((await offline.verb.handler({ agent: r.root, args: '' })).kind, 'success')
  const run = r.campaigns.campaigns.get('s1')!
  assert.equal(run.record.design.network, 'offline-only')
  assert.match(r.files.get(`.cortex/aidlc/campaigns/${run.id}/design.md`)!, /Choice: \*\*offline only\*\*/u)
  assert.equal((await off.verb.handler({ agent: r.root, args: '' })).kind, 'success')
  assert.equal(run.stage, 'cancelled')
  const child = r.host.makeAgent('c1', { origin: 'subagent', parentSession: 's1' })
  assert.equal((await on.verb.handler({ agent: child, args: '' })).kind, 'error', 'not from an agent session')
})

test('routes: POST campaign/stop returns ok and the rev; GET campaign/unit returns contract-valid evidence', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(2))
  r.host.bodies.set('s1', body([]))
  const unit = await r.campaigns.unitRoute({ request: new Request('http://x'), url: new URL('http://127.0.0.1/api/aidlc/campaign/unit?session=s1&id=src/mod0::f0'), method: 'GET', agent: r.root, body: {} }).json() as unknown
  assert.equal(validateUnitEvidence(unit).ok, true, JSON.stringify(unit))
  const missing = r.campaigns.unitRoute({ request: new Request('http://x'), url: new URL('http://127.0.0.1/api/aidlc/campaign/unit?session=s1&id=nope'), method: 'GET', agent: r.root, body: {} })
  assert.equal(missing.status, 404)
  const noSession = await r.campaigns.stopRoute(stopRequest(undefined))
  assert.equal(noSession.status, 404)
  // The shared action fence (P1-5): a JSON body only, and never a cross-site request.
  const form = await r.campaigns.stopRoute(stopRequest(r.root, { 'content-type': 'application/x-www-form-urlencoded' }))
  assert.equal(form.status, 415)
  const crossSite = await r.campaigns.stopRoute(stopRequest(r.root, { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' }))
  assert.equal(crossSite.status, 403)
  assert.notEqual(run.stage, 'cancelled', 'a refused request stops nothing')
  const stopped = await r.campaigns.stopRoute(stopRequest(r.root))
  assert.equal(stopped.status, 200)
  assert.deepEqual(await stopped.json(), { ok: true, rev: 3 })
  assert.equal(run.stage, 'cancelled')
  const regs = registries(rig())
  assert.deepEqual(regs.routes.all.map(e => `${e.method} ${e.path}`).sort(), ['GET /api/aidlc/campaign/unit', 'POST /api/aidlc/campaign/stop'])
})

test('GET campaign/unit takes a decimal wafer index too (cells without an id); an id always wins', async () => {
  const r = rig()
  await runningCampaign(r, syntheticPlan(2, 2))
  const get = (query: string): Response => r.campaigns.unitRoute({ request: new Request('http://x'), url: new URL(`http://127.0.0.1/api/aidlc/campaign/unit?session=s1&${query}`), method: 'GET', agent: r.root, body: {} })
  // Wafer order: module by module, plan order inside; skeletons are not cells.
  const expected = ['src/mod0::f0', 'src/mod0::f1', 'src/mod1::f0', 'src/mod1::f1']
  for (const [i, id] of expected.entries()) {
    const byIndex = get(`id=${i}`)
    assert.equal(byIndex.status, 200, `index ${i}`)
    const json = await byIndex.json() as { id: string }
    assert.equal(validateUnitEvidence(json).ok, true, JSON.stringify(json))
    assert.equal(json.id, id)
    assert.equal((await get(`index=${i}`).json() as { id: string }).id, id, `index= ${i}`)
  }
  assert.equal((await get('id=src/mod1::f1').json() as { id: string }).id, 'src/mod1::f1')
  for (const bad of ['id=4', 'id=-1', 'id=01', 'id=1e0', 'id=%201', 'id=', 'index=4', 'index=x', 'index=']) assert.equal(get(bad).status, 404, bad)
  const none = r.campaigns.unitRoute({ request: new Request('http://x'), url: new URL('http://127.0.0.1/api/aidlc/campaign/unit?session=s1&id=0'), method: 'GET', agent: undefined, body: {} })
  assert.equal(none.status, 404)
})

test('counters.extra.ledgerWriters: open campaigns per workspace, the maximum; a stop drops it', async () => {
  const r = rig()
  registries(r)
  assert.equal(r.host.face.counters.extra.ledgerWriters, 0, 'served from registration on')
  const run = await runningCampaign(r, syntheticPlan(2))
  assert.equal(r.campaigns.countLedgerWriters(), 1)
  assert.equal(r.host.face.counters.extra.ledgerWriters, 1)
  // A second open campaign on the same workspace is a second writer (L14 asserts at most one).
  r.campaigns.campaigns.set('s2', run)
  assert.equal(r.campaigns.countLedgerWriters(), 2)
  r.campaigns.campaigns.delete('s2')
  // An open campaign of another session on a DIFFERENT workspace: the maximum per workspace, not the sum.
  const elsewhere = openRunAt(r, 's2', join(ROOT, '..', 'other-shop'))
  assert.notEqual(elsewhere.stage, 'cancelled')
  assert.notEqual(elsewhere.stage, 'done')
  r.campaigns.campaigns.set('s2', elsewhere)
  assert.equal(r.campaigns.countLedgerWriters(), 1, "one writer per workspace: the maximum over workspaces, not the sum")
  // The same workspace in another spelling (trailing separator, a "." segment) is the same workspace
  // under the shared hub.ts key on every platform: two writers there.
  r.campaigns.campaigns.set('s3', openRunAt(r, 's3', `${ROOT}${sep}.${sep}`))
  assert.equal(r.campaigns.countLedgerWriters(), 2, "another spelling of the first workspace counts as that workspace")
  r.campaigns.campaigns.delete('s3')
  r.campaigns.campaigns.set('s3', openRunAt(r, 's3', `${ROOT}/`))
  assert.equal(r.campaigns.countLedgerWriters(), 2, "a trailing slash names the same workspace")
  r.campaigns.campaigns.delete('s3')
  r.campaigns.campaigns.delete('s2')
  assert.equal(r.campaigns.countLedgerWriters(), 1)
  r.host.bodies.set('s1', body([]))
  const stopped = await r.campaigns.stopRoute(stopRequest(r.root))
  assert.equal(stopped.status, 200)
  assert.equal(run.stage, 'cancelled')
  assert.equal(r.host.face.counters.extra.ledgerWriters, 0, 'counted again on the coalesced rebuild')
})

/** A fresh (open, not yet running) campaign for another session on the given workspace folder. */
function openRunAt(r: Rig, sessionId: string, workspace: string): CampaignRun {
  const deps: CampaignDeps = {
    host: r.host.face, goal: r.campaigns.goalOf(r.root.id), subagents: r.subagents, runner: r.kit.runner, lock: new BuildLock(), files: r.files,
    now: () => r.clock.now += 1000, toolExists: () => false, changed: () => undefined, logger: r.host.face.logger,
  }
  return CampaignRun.fresh({ id: sessionId, header: { id: sessionId } }, workspace, detectFor({ from: 'JavaScript', to: 'TypeScript' }), 1, deps)!
}

test('the design approval is a sealed human design review after the draft; the module tasks start the unit loop', async () => {
  const r = rig({ answer: req => (inner(req.argv).includes('--version') ? { stdout: '1.0.0' } : {}) })
  await r.campaigns.startFromDetect(r.root, detectFor({ from: 'JavaScript', to: 'TypeScript' }), false)
  await r.campaigns.idle()
  const run = r.campaigns.campaigns.get('s1')!
  assert.equal(run.stage, 'design')
  const drafted = run.hostFields.designDraftedAt!
  const file = run.record.design.file!
  const refs = [file, 'docs/architecture/ADR-021-error-mapping.md', 'docs/design/lld/shop-layout.md#Modules', 'aidlc/translation/shop/mapping.md']
  const approval: Approval = { id: 'design:1', nonce: '', kind: 'design', task: 1, gate: 'design', run: null, node: null, question: null, options: [], command: null }
  // The open kit design approval of the campaign's design task gets the campaign's wording, above the loop's card.
  const card = r.campaigns.contribution(r.root.session, r.host.live(r.root.session), body([task(1, 'Design the shop port', [], refs)], [approval]))!.now!
  assert.equal(card.priority, CAMPAIGN_PRIORITY.approval)
  assert.equal(card.card.title, 'The campaign design is ready for your approval')
  assert.equal(card.card.actions[0]!.approval, 'design:1')
  assert.deepEqual(card.card.refs.map(x => x.path), [file, 'docs/architecture/ADR-021-error-mapping.md', 'docs/design/lld/shop-layout.md'], "the design file, then the task's other design references, three at most")
  // An agent-mode or older review does not count.
  await r.campaigns.bodyChanged(r.root.session, body([task(1, 'Design the shop port', [{ gate: 'design', state: 'approve', verdict: 'APPROVE', sealed_at: '2000-01-01T00:00:00.000Z', mode: 'human' }, { gate: 'design', state: 'approve', verdict: 'APPROVE', sealed_at: '2099-01-01T00:00:00.000Z', mode: 'headless' }], refs)]))
  assert.equal(run.approved, false)
  // The sealed time is compared as a time, not as text (an offset form sorts differently).
  const sealedMs = Date.parse(drafted) + 60_000
  const sealed = new Date(sealedMs).toISOString().replace('Z', '+00:00')
  const approvedBody = body([task(1, 'Design the shop port', [{ gate: 'design', state: 'approve', verdict: 'APPROVE', sealed_at: sealed, mode: 'human' }], refs)])
  // A sealed human record in the task file alone approves nothing: the pane never approved it (P1-3).
  await r.campaigns.bodyChanged(r.root.session, approvedBody)
  assert.equal(run.approved, false)
  // The pane approval trace, with the kit (read fresh) agreeing that the design approval is satisfied.
  r.host.bodies.set('s1', approvedBody)
  approveFromPane(r, run.id, 1)
  await r.campaigns.idle()
  assert.equal(run.approved, true)
  assert.equal((r.host.records('plugin:aidlc/run') as { phase: string }[]).at(-1)!.phase, 'planning')
  // The plan: one task per module, titled as campaign_status says.
  const titles = run.plan!.modules.map(m => `Translate ${m.name} from JavaScript to TypeScript`)
  const tasks = titles.map((title, i) => task(10 + i, title))
  const mapped = r.campaigns.taskModules(run, body(tasks))
  assert.equal(mapped.size, run.plan!.modules.length)
  await r.campaigns.bodyChanged(r.root.session, body(tasks))
  assert.equal(run.stage, 'running')
  assert.equal(r.goals.get(r.root)!.blockedReason?.code, ENGINE_BLOCK)
  // The shop has several modules: the first one to finish asks for a decision round, and the engine
  // claims nothing until that round's prompt is admitted. Drive the rounds while the units drain.
  for (let i = 0; i < 400 && !run.allSettled(); i++) {
    await settle(3)
    r.goals.tick(r.root, () => r.host.commit(r.root.id, { type: 'user/message', data: { source: { kind: 'goal' }, content: [{ type: 'text', text: 'round' }] } }))
    r.campaigns.turnEnded(r.root.session, r.root)
  }
  await drain(run)
  const states = run.plan!.units.map(u => `${u.id}=${run.stateOf(u.id)}`)
  assert.ok(run.allSettled(), `every unit settled: ${states.join(', ')}`)
  assert.ok(r.campaigns.goalOf('s1').decisions >= 1, 'a finished module asked for a decision round')
})

test('the reminder carries the campaign stage line; the Now card agrees with the block', async () => {
  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(3))
  await run.startUnits(r.root)
  const line = r.campaigns.reminder(r.root.session)!
  assert.match(line, /^Campaign \(JavaScript to TypeScript\): \d+ of 3 units verified, \d+ in flight, 0 parked; the engine runs the units\. Do not translate, edit or build them yourself\. If the person wrote, answer them; then end your turn\.$/u)
  const c = r.campaigns.contribution(r.root.session, r.host.live(r.root.session), null)!
  assert.equal(c.now?.card.kind, 'working')
  const block = c.campaign!
  assert.match(c.now!.card.detail, new RegExp(`${block.active.length} in flight`, 'u'))
  assert.equal(c.now!.card.title, 'Translating units, leaves first')
  await drain(run)
})

test('the campaign role write-scope table: each role writes only its scope; nobody writes the source or outside the workspace', async () => {
  const r = rig()
  const run: CampaignRun = await runningCampaign(r, syntheticPlan(1), 'cpp->rust')
  const regs = registries(r)
  const unit = 'src/mod0::f0'
  const worker = (agentId: string, role: Parameters<typeof run.workers.set>[1]['role']) => {
    run.workers.set(agentId, { agentId, role, unit, module: 'src/mod0', startedAt: 0, runs: [] })
    return r.host.makeAgent(agentId, { origin: 'subagent', parentSession: 's1' })
  }
  const write = async (agentId: string, role: string | null, ...paths: string[]): Promise<string | undefined> => {
    const agent = r.host.agents.get(agentId) ?? r.host.makeAgent(agentId, { origin: 'subagent', parentSession: 's1' })
    const call = { name: 'write', arguments: {}, agent, governing: r.root.session, cwd: ROOT, root: ROOT, payloads: [], text: '', writes: paths.map(p => join(ROOT, p)), reads: [], role } as unknown as WriteCall
    return (await regs.judgeWrite(call)).verdict?.deny
  }
  worker('t1', 'campaign-translator')
  worker('a1', 'campaign-test-author')
  worker('v1', 'campaign-verifier')
  worker('i1', 'campaign-integrator')
  const target = run.targetsOf(run.unit(unit)!)[0]!
  const dir = run.relDir
  assert.equal(await write('t1', 'campaign-translator', target), undefined, 'the translator writes its target file')
  assert.match(await write('t1', 'campaign-translator', `${dir}/golden/${unitDirOf('src/mod0::f0')}/case1.json`) ?? '', /may write only/u)
  assert.match(await write('t1', 'campaign-translator', 'src/mod0.js') ?? '', /may write only/u)
  assert.match(await write('t1', 'campaign-translator', '../elsewhere/x.rs') ?? '', /inside the workspace/u)
  assert.equal(await write('a1', 'campaign-test-author', `${dir}/golden/${unitDirOf('src/mod0::f0')}/case1.json`), undefined)
  assert.match(await write('a1', 'campaign-test-author', `${dir}/golden/${unitDirOf('src/mod0::f1')}/case1.json`) ?? '', /may write only/u, "not another unit's golden files")
  assert.match(await write('a1', 'campaign-test-author', target) ?? '', /may write only/u)
  assert.equal(await write('v1', 'campaign-verifier', `${dir}/notes.txt`), `A campaign equivalence verifier changes no files; ${dir}/notes.txt was refused.`)
  assert.equal(await write('i1', 'campaign-integrator', 'rust/src/lib.rs'), undefined)
  assert.match(await write('i1', 'campaign-integrator', 'src/mod0.js') ?? '', /may write only/u)
  assert.equal(await write('x9', null, 'src/mod0.js'), undefined, 'not a campaign role: no rule here')
  assert.match(await write('x8', 'campaign-translator', target) ?? '', /no running campaign/u, 'a campaign role tag without a live worker writes nothing')
  assert.deepEqual(regs.scopesFor('campaign-translator', { agent: r.host.agents.get('t1') } as unknown as WriteCall), [target])
})

test("tools: campaign_build is refused before approval and runs confined with the caller's policy after it", async () => {
  const r = rig()
  const regs = registries(r)
  assert.deepEqual(regs.tools.all.map(t => t.name).sort(), ['campaign_build', 'campaign_run', 'campaign_status', 'campaign_unit'])
  const params = (name: string): Record<string, { required?: boolean }> => (regs.tools.all.find(t => t.name === name)!.define(r.root) as unknown as { parameters: Record<string, { required?: boolean }> }).parameters
  await r.campaigns.startFromDetect(r.root, detectFor({ from: 'JavaScript', to: 'TypeScript' }), false)
  await r.campaigns.idle()
  await assert.rejects(tool(regs, 'campaign_build', r.root).execute({}), new RegExp(BLOCKED_BEFORE_APPROVAL, 'u'))
  await assert.rejects(tool(regs, 'campaign_run', r.root).execute({ command: 'test' }), new RegExp(BLOCKED_BEFORE_APPROVAL, 'u'))
  const status = JSON.parse(await tool(regs, 'campaign_status', r.root).execute({})) as { stage: string; designApproved: boolean; modules: { task: string }[] }
  assert.equal(status.stage, 'design')
  assert.equal(status.designApproved, false)
  assert.ok(status.modules.every(m => m.task.startsWith('Translate ')))
  assert.equal(params('campaign_unit').action!.required, true)
  assert.equal(params('campaign_run').command!.required, true)

  const r2 = rig()
  const regs2 = registries(r2)
  const run = await runningCampaign(r2, syntheticPlan(1))
  run.record = { ...run.record, stage: 'running' }
  run.workers.set('c7', { agentId: 'c7', role: 'campaign-translator', unit: 'src/mod0::f0', module: 'src/mod0', startedAt: 0, runs: [] })
  const child = r2.host.makeAgent('c7', { origin: 'subagent', parentSession: 's1' })
  const out = JSON.parse(await tool(regs2, 'campaign_build', child).execute({})) as { ok: boolean; network: string }
  assert.equal(out.ok, true)
  assert.equal(out.network, 'fetch', 'no lock recorded in this synthetic design: the first build may fetch (approved, allow-listed)')
  assert.equal(r2.kit.confined.at(-1)!.policy.sessionId, 'c7', "the calling child's policy")
  r2.kit.modes.set('c7', 'danger-full-access')
  const confinedBefore = r2.kit.confined.length
  await tool(regs2, 'campaign_build', child).execute({})
  assert.equal(r2.kit.confined.length, confinedBefore, 'danger-full-access: not confined')
  await assert.rejects(tool(regs2, 'campaign_run', child).execute({ command: 'harness', file: 'src/mod0.js' }), /harness folder|harness\//u)
  const ran = JSON.parse(await tool(regs2, 'campaign_run', child).execute({ command: 'harness', file: `${run.relDir}/harness/${unitDirOf('src/mod0::f0')}/check.mjs`, args: ['1'] })) as { ok: boolean }
  assert.equal(ran.ok, true)
  const harness = r2.kit.spawner.requests.at(-1)!
  assert.deepEqual(inner(harness.argv).slice(1), [`${run.relDir}/harness/${unitDirOf('src/mod0::f0')}/check.mjs`, '1'])
  // The run is noted with the agent and the command (only the verifier's own harness runs count).
  const noted = run.harnessRuns.get('src/mod0::f0')!.at(-1)!
  assert.deepEqual({ agentId: noted.agentId, command: noted.command, ok: noted.ok }, { agentId: 'c7', command: 'harness', ok: true })
  // A role agent naming another unit is refused, as campaign_unit refuses it.
  const before = r2.kit.spawner.requests.length
  await assert.rejects(tool(regs2, 'campaign_run', child).execute({ command: 'harness', unit: 'src/mod0::(skeleton)', file: `${run.relDir}/harness/x/check.mjs` }), /only its own unit/u)
  await assert.rejects(tool(regs2, 'campaign_build', child).execute({ unit: 'src/mod0::(skeleton)' }), /only its own unit/u)
  assert.equal(r2.kit.spawner.requests.length, before, 'nothing ran')
  assert.equal(run.harnessRuns.get('src/mod0::(skeleton)'), undefined)
  // A role agent runs only its own unit's harness folder: another unit's folder, the old lossy
  // folder name and the bare harness root are refused, nothing is spawned and nothing is noted.
  const notedBefore = run.harnessRuns.get('src/mod0::f0')!.length
  for (const file of [`${run.relDir}/harness/${unitDirOf('src/mod0::(skeleton)')}/check.mjs`, `${run.relDir}/harness/src_mod0__f0/check.mjs`, `${run.relDir}/harness/src_mod0_f0/check.mjs`, `${run.relDir}/harness/check.mjs`]) {
    await assert.rejects(tool(regs2, 'campaign_run', child).execute({ command: 'harness', file, args: ['1'] }), /A role agent runs only its own unit.s harness folder/u, file)
  }
  assert.equal(r2.kit.spawner.requests.length, before, 'no harness of another unit ran')
  assert.equal(run.harnessRuns.get('src/mod0::f0')!.length, notedBefore, 'nothing noted for the role agent')
  // The orchestrator is not bound to one unit folder.
  const rootRan = JSON.parse(await tool(regs2, 'campaign_run', r2.root).execute({ command: 'harness', file: `${run.relDir}/harness/${unitDirOf('src/mod0::(skeleton)')}/check.mjs` })) as { ok: boolean }
  assert.equal(rootRan.ok, true)
  assert.equal(r2.kit.spawner.requests.length, before + 1, 'the orchestrator ran another unit folder harness')
  const afterRoot = r2.kit.spawner.requests.length
  // An interrupted call runs nothing and records nothing after the cancel.
  const cancelled = new AbortController()
  cancelled.abort()
  const whole = run.hostFields.lastWholeBuild
  const build = regs2.tools.all.find(t => t.name === 'campaign_build')!.define(r2.root) as unknown as { execute(input: unknown, exec: { signal: AbortSignal }): Promise<string> }
  await assert.rejects(build.execute({}, { signal: cancelled.signal }), /cancelled/u)
  assert.deepEqual(run.hostFields.lastWholeBuild, whole, 'no whole-build note after the cancel')
  assert.equal(r2.kit.spawner.requests.length, afterRoot, 'the cancelled build never spawned')
})

test('unit folders never collide: ids the old lossy name mapped alike get different folders and test-author scopes', () => {
  const groups = [
    ['src/a::operator+', 'src/a::operator-', 'src/a::operator=='],
    ['src/a_b::f', 'src/a/b::f'],
    ['src/A::f', 'src/a::f'],
  ]
  const context = (unit: string) => ({ workspace: ROOT, campaignDir: '.cortex/aidlc/campaigns/camp-1', targetRoot: 'rust', sourceRoots: ['src'], sourceFiles: [], unitTargets: [], allTargets: [], unit, inPlace: false })
  for (const ids of groups) {
    const dirs = ids.map(unitDirOf)
    assert.equal(new Set(dirs).size, ids.length, `distinct folders for ${ids.join(', ')}: ${dirs.join(', ')}`)
    assert.equal(new Set(dirs.map(d => d.toLowerCase())).size, ids.length, 'distinct on a case-folding file system too')
    for (const dir of dirs) assert.match(dir, /^[A-Za-z0-9._-]+-[0-9a-f]{8}$/u, 'file-name safe, readable part plus a short hash')
    const scopes = ids.map(id => scopeGlobs('campaign-test-author', context(id)))
    assert.deepEqual(scopes[0], [`.cortex/aidlc/campaigns/camp-1/golden/${dirs[0]!}/**`, `.cortex/aidlc/campaigns/camp-1/harness/${dirs[0]!}/**`])
    for (let i = 1; i < ids.length; i++) {
      assert.notDeepEqual(scopes[i], scopes[0])
      assert.ok(!scopes[0]!.some(glob => scopes[i]!.includes(glob)), 'no shared folder between two test authors')
      // The first author may not write the other unit's golden pairs, and writes its own.
      const other = join(ROOT, '.cortex/aidlc/campaigns/camp-1/golden', dirs[i]!, 'case1.json')
      assert.match(judgeRoleWrite('campaign-test-author', context(ids[0]!), [other])?.deny ?? '', /may write only/u, `${ids[0]} may not write ${dirs[i]}`)
      assert.equal(judgeRoleWrite('campaign-test-author', context(ids[0]!), [join(ROOT, '.cortex/aidlc/campaigns/camp-1/golden', dirs[0]!, 'case1.json')]), undefined)
    }
  }
  assert.equal(unitDirOf('src/a::operator+'), unitDirOf('src/a::operator+'), 'stable for one id')
  assert.ok(unitDirOf(`src/${'x'.repeat(300)}::f`).length <= 69, 'a long id gives a short folder name')
})

test('tools: campaign_unit claims, parks and reports integration only after a passing whole build', async () => {
  const r = rig()
  const regs = registries(r)
  const run = await runningCampaign(r, syntheticPlan(2))
  const unitTool = tool(regs, 'campaign_unit', r.root)
  const brief = JSON.parse(await unitTool.execute({ action: 'claim', unit: 'src/mod0::f0' })) as { targets: string[]; readOnly: boolean }
  assert.deepEqual(brief.targets, ['src/mod0.ts'])
  assert.equal(brief.readOnly, true)
  run.record = { ...run.record, stage: 'running' }
  // L6: while the engine translates the units the orchestrator does not claim one.
  await assert.rejects(unitTool.execute({ action: 'claim', unit: 'src/mod0::f0' }), /engine translates the units with its own agents/u)
  await assert.rejects(unitTool.execute({ action: 'park', unit: 'src/mod0::f1' }), /reason/u)
  assert.match(await unitTool.execute({ action: 'park', unit: 'src/mod0::f1', note: 'Needs a person: the function reads a global configuration.' }), /^Parked/u)
  assert.equal(run.stateOf('src/mod0::f1'), 'parked')
  await run.recordEvent({ ts: AT, unit: 'src/mod0::f0', from: 'queued', to: 'captured', actor: 'engine', attempt: 0, note: null, evidenceRef: null })
  for (const [from, to] of [['captured', 'translating'], ['translating', 'compiling'], ['compiling', 'equivalence'], ['equivalence', 'reviewing'], ['reviewing', 'verified']] as const) {
    await run.recordEvent({ ts: AT, unit: 'src/mod0::f0', from, to, actor: 'engine', attempt: 1, note: null, evidenceRef: null })
  }
  // The orchestrator integrates in the integrating stage (the engine of this run never started;
  // left in "running", the suite baseline record of campaign_run would nudge it into claiming).
  run.record = { ...run.record, stage: 'integrating' }
  await assert.rejects(unitTool.execute({ action: 'report', outcome: 'integrated', module: 'src/mod0' }), /whole build/u)
  const built = JSON.parse(await tool(regs, 'campaign_build', r.root).execute({})) as { ok: boolean }
  assert.equal(built.ok, true)
  // S3-2: a passing build alone does not integrate; the carried tests must pass after it.
  await assert.rejects(unitTool.execute({ action: 'report', outcome: 'integrated', module: 'src/mod0' }), /carried tests/u)
  const tested = JSON.parse(await tool(regs, 'campaign_run', r.root).execute({ command: 'test' })) as { ok: boolean; tests: { passed: number } }
  assert.equal(tested.ok, true)
  assert.equal(tested.tests.passed, 2)
  assert.match(await unitTool.execute({ action: 'report', outcome: 'integrated', module: 'src/mod0' }), /^1 unit integrated/u)
  assert.equal(run.stateOf('src/mod0::f0'), 'integrated')
  const other = r.host.makeAgent('c2', { origin: 'subagent', parentSession: 's1' })
  await assert.rejects(tool(regs, 'campaign_unit', other).execute({ action: 'park', unit: 'src/mod0::f0', note: 'x' }), /Only the orchestrator/u)
})

test('a detection written by someone else starts the campaign once', async () => {
  const r = rig()
  r.host.face.append(r.root.session, 'plugin:aidlc/detect', detectFor({ from: 'JavaScript', to: 'TypeScript' }))
  await r.campaigns.idle()
  r.host.face.append(r.root.session, 'plugin:aidlc/detect', { ...detectFor({ from: 'JavaScript', to: 'TypeScript' }), at: '2026-11-13T12:05:00.000Z' })
  await r.campaigns.idle()
  assert.equal(r.campaigns.campaigns.size, 1)
  assert.equal((r.host.records('plugin:aidlc/run') as { phase: string }[]).filter(x => x.phase === 'intake').length, 1)
})

test('the entry registers nothing without the campaign services, and everything with them, and subscribes session events and agent disposal', async () => {
  const r = rig()
  const regs = new HostRegistries(r.host.face, { mountRoute: () => () => undefined, registerProjection: () => Promise.reject(new Error('none')), toolsChanged: () => undefined, providersChanged: () => undefined, logger: { warn: () => undefined } })
  campaignApply({}, regs)
  assert.equal(regs.routes.all.length + regs.tools.all.length + regs.verbs.all.length + regs.nowProviders.all.length + regs.writeScopes.all.length + regs.guardRules.all.length, 0)
  const listeners: string[] = []
  const kit = runnerKit()
  campaignApply({
    goals: new FakeGoals(), subagents: new FakeSubagents(), sandbox: { confine: async (argv: string[]) => ({ argv }) }, sandboxPolicy: { resolve: () => ({ mode: 'workspace-write', workspaceRoot: ROOT }) },
    subprocess: { spawn: () => { throw new Error('unused') } },
    effect: (fn: () => () => void) => fn(), on: (name: string) => { listeners.push(name) },
  }, regs)
  void kit
  assert.equal(regs.routes.all.length, 2)
  assert.equal(regs.tools.all.length, 4)
  assert.equal(regs.verbs.all.length, 4)
  assert.equal(regs.nowProviders.all.length, 1)
  assert.equal(regs.writeScopes.all.length, 1)
  assert.equal(regs.guardRules.all.length, 1)
  assert.equal(regs.reminders.all.length, 1)
  assert.deepEqual(listeners, ['session/event', 'agent/disposed'])
  await settle(2)
})

test("another task's design approval never approves the campaign; only the campaign design task's does", async () => {
  const r = rig({ answer: req => (inner(req.argv).includes('--version') ? { stdout: '1.0.0' } : {}) })
  await r.campaigns.startFromDetect(r.root, detectFor({ from: 'JavaScript', to: 'TypeScript' }), false)
  await r.campaigns.idle()
  const run = r.campaigns.campaigns.get('s1')!
  const file = run.record.design.file!
  const sealed = new Date(Date.parse(run.hostFields.designDraftedAt!) + 60_000).toISOString()
  const approve = [{ gate: 'design' as const, state: 'approve' as const, verdict: 'APPROVE', sealed_at: sealed, mode: 'human' as const }]
  const other: Approval = { id: 'design:7', nonce: '', kind: 'design', task: 7, gate: 'design', run: null, node: null, question: null, options: [], command: null }
  // Task 7 is an unrelated feature; task 8 is the campaign design (it names the design file).
  const tasks = [task(7, 'Add a coupon field to checkout', approve, ['docs/design/coupons.md']), task(8, 'Write the campaign design', [], [file])]
  const shown = r.campaigns.contribution(r.root.session, r.host.live(r.root.session), body(tasks, [other]))!
  const card = shown.now!
  assert.equal(card.card.title, 'The campaign design is ready for your approval')
  assert.equal(card.card.actions[0]!.approval, campaignApprovalId(run.id), 'the own approval of the campaign, never the one of the unrelated task')
  assert.deepEqual((shown.approvals ?? []).map(a => a.id), [campaignApprovalId(run.id)])
  await r.campaigns.bodyChanged(r.root.session, body(tasks, [other]))
  assert.equal(run.approved, false, "another task's approval does not open builds or downloads")
  await assert.rejects(r.campaigns.campaigns.get('s1')!.startUnits(r.root).then(problem => { if (problem !== null) throw new Error(problem) }), /before the campaign design is approved/u)
  // A pane approval of task 7 does not approve the campaign either.
  r.host.bodies.set('s1', body(tasks, [other]))
  approveFromPane(r, run.id, 7)
  await r.campaigns.idle()
  assert.equal(run.approved, false)
  // Found by its title when no task names the design file (approved from the pane, confirmed by the kit).
  const byTitle = [task(7, 'Add a coupon field to checkout', approve), task(9, 'Campaign design: JavaScript to TypeScript', approve)]
  r.host.bodies.set('s1', body(byTitle))
  approveFromPane(r, run.id, 9)
  await r.campaigns.idle()
  assert.equal(run.approved, true)
})

test('L6: the campaign design approval card keeps the time the ask was opened; a revised design gets a new time', async () => {
  const r = rig({ answer: req => (inner(req.argv).includes('--version') ? { stdout: '1.0.0' } : {}) })
  await r.campaigns.startFromDetect(r.root, detectFor({ from: 'JavaScript', to: 'TypeScript' }), false)
  await r.campaigns.idle()
  const run = r.campaigns.campaigns.get('s1')!
  const drafted = run.hostFields.designDraftedAt!
  const shown = (): { key: string; at: string; approval: string | undefined } => {
    const now = r.campaigns.contribution(r.root.session, r.host.live(r.root.session), null)!.now!
    assert.equal(now.priority, CAMPAIGN_PRIORITY.approval)
    return { key: now.card.key, at: now.card.at, approval: now.card.actions[0]?.approval }
  }
  const first = shown()
  assert.equal(first.approval, campaignApprovalId(run.id), 'the own approval of the campaign is the card shown')
  assert.equal(first.at, drafted, 'the time the design was drafted')
  r.clock.now += 11 * 60_000
  const second = shown()
  assert.equal(second.at, first.at, 'a rebuild eleven minutes later does not move the time')
  assert.equal(second.key, first.key)
  // A revised design is a new ask.
  await run.noteDesignRevised()
  const revised = run.hostFields.designDraftedAt!
  assert.notEqual(revised, drafted)
  const third = shown()
  assert.equal(third.at, revised, 'the time of the revision')
  r.clock.now += 60_000
  assert.equal(shown().at, revised)
})

test('P1-3: a hand-written sealed design record never opens builds or downloads; the kit must agree with the pane trace', async () => {
  const r = rig({ answer: req => (inner(req.argv).includes('--version') ? { stdout: '1.0.0' } : {}) })
  const regs = registries(r)
  await r.campaigns.startFromDetect(r.root, detectFor({ from: 'JavaScript', to: 'TypeScript' }), false)
  await r.campaigns.idle()
  const run = r.campaigns.campaigns.get('s1')!
  const sealed = new Date(Date.parse(run.hostFields.designDraftedAt!) + 60_000).toISOString()
  const forged = body([task(3, 'Campaign design: JavaScript to TypeScript', [{ gate: 'design', state: 'approve', verdict: 'APPROVE', sealed_at: sealed, mode: 'human' }], [run.record.design.file!])])
  r.host.bodies.set('s1', forged)
  let kitCalls = 0
  ;(r.host.face as { kit: unknown }).kit = async () => { kitCalls++; return { ok: true, json: { tasks: [{ id: 3, blocking: null, last_review: { gate: 'design', verdict: 'APPROVE', sealed_at: sealed } }], runs: [] } } }
  // The forged record, even with the kit agreeing: no pane trace, no approval, no kit call needed.
  await r.campaigns.bodyChanged(r.root.session, forged)
  assert.equal(run.approved, false)
  assert.equal(kitCalls, 0)
  const before = r.kit.spawner.requests.length
  await assert.rejects(tool(regs, 'campaign_build', r.root).execute({}), new RegExp(BLOCKED_BEFORE_APPROVAL, 'u'))
  assert.equal(r.kit.spawner.requests.length, before, 'no build and no fetch ran')
  // A trace for the task, but the kit (its seal check) still waits for the design approval.
  approveFromPane(r, run.id, 3, { blocking: true })
  await r.campaigns.idle()
  assert.equal(run.approved, false, 'the kit did not confirm it')
  // A trace "sent back with changes" is not an approval.
  r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: run.id, kind: 'translation', state: 'running', phase: 'design', goal: null, note: approvalTraceNote('Design for Task 3', true) })
  await r.campaigns.idle()
  assert.equal(run.approved, false)
  // The pane trace and the kit agreeing: approved.
  approveFromPane(r, run.id, 3)
  await r.campaigns.idle()
  assert.equal(run.approved, true)
})

test('P1-3: a kit failure while confirming the design approval is asked again, never remembered as a refusal', async () => {
  const r = rig({ answer: req => (inner(req.argv).includes('--version') ? { stdout: '1.0.0' } : {}) })
  registries(r)
  await r.campaigns.startFromDetect(r.root, detectFor({ from: 'JavaScript', to: 'TypeScript' }), false)
  await r.campaigns.idle()
  const run = r.campaigns.campaigns.get('s1')!
  const sealed = new Date(Date.parse(run.hostFields.designDraftedAt!) + 60_000).toISOString()
  r.host.bodies.set('s1', body([task(3, 'Campaign design: JavaScript to TypeScript', [{ gate: 'design', state: 'approve', verdict: 'APPROVE', sealed_at: sealed, mode: 'human' }], [run.record.design.file!])]))
  // The retry timer: record its delays, fire at once (the coalesced rebuild timer is 50 ms).
  const delays: number[] = []
  ;(r.campaigns as unknown as { deps: { setTimer: (fn: () => void, ms: number) => unknown } }).deps.setTimer = (fn, ms) => { delays.push(ms); fn(); return 0 }
  const agreeing = { ok: true, kind: 'resume', code: 0, stdout: '', stderr: '', ms: 1, json: { tasks: [{ id: 3, file: 'aidlc/tasks/task-3.md', status: 'in_progress', title: 'design', blocking: null, last_review: { gate: 'design', verdict: 'APPROVE', sealed_at: sealed } }], runs: [] } }
  let kitCalls = 0
  // First call: the kit times out. Second call: it agrees.
  ;(r.host.face as { kit: unknown }).kit = async () => {
    kitCalls++
    if (kitCalls === 1) throw new Error('the kit timed out')
    return agreeing
  }
  r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: run.id, kind: 'translation', state: 'running', phase: 'design', goal: null, note: approvalTraceNote('Design for Task 3', false) })
  for (let i = 0; i < 5; i++) await r.campaigns.idle()
  assert.equal(kitCalls, 2, 'asked again after the failure')
  // The host timer serves the coalesced rebuild (REBUILD_COALESCE_MS) and the kit retries only.
  assert.deepEqual(delays.filter(ms => ms !== REBUILD_COALESCE_MS), [KIT_RETRY_MS[0]], 'one retry, after the first backoff')
  assert.equal(run.approved, true, 'approved without a new pane trace')
  const traces = (r.host.records('plugin:aidlc/run') as { note: string | null }[]).filter(x => x.note === approvalTraceNote('Design for Task 3', false))
  assert.equal(traces.length, 1)

  // A kit that keeps failing (ok false): a bounded number of retries, no refusal remembered, so the
  // next body change asks again and a now agreeing kit approves.
  const r2 = rig({ answer: req => (inner(req.argv).includes('--version') ? { stdout: '1.0.0' } : {}) })
  registries(r2)
  await r2.campaigns.startFromDetect(r2.root, detectFor({ from: 'JavaScript', to: 'TypeScript' }), false)
  await r2.campaigns.idle()
  const run2 = r2.campaigns.campaigns.get('s1')!
  const sealed2 = new Date(Date.parse(run2.hostFields.designDraftedAt!) + 60_000).toISOString()
  const approvedBody = body([task(3, 'Campaign design: JavaScript to TypeScript', [{ gate: 'design', state: 'approve', verdict: 'APPROVE', sealed_at: sealed2, mode: 'human' }], [run2.record.design.file!])])
  r2.host.bodies.set('s1', approvedBody)
  const delays2: number[] = []
  ;(r2.campaigns as unknown as { deps: { setTimer: (fn: () => void, ms: number) => unknown } }).deps.setTimer = (fn, ms) => { delays2.push(ms); fn(); return 0 }
  let failing = 0
  ;(r2.host.face as { kit: unknown }).kit = async () => { failing++; return { ok: false, kind: 'resume', code: 1, stdout: '', stderr: 'broken', ms: 1, json: null } }
  r2.host.face.append(r2.root.session, 'plugin:aidlc/run', { id: run2.id, kind: 'translation', state: 'running', phase: 'design', goal: null, note: approvalTraceNote('Design for Task 3', false) })
  for (let i = 0; i < 8; i++) await r2.campaigns.idle()
  assert.equal(failing, 1 + KIT_RETRY_MS.length, 'the first check and its bounded retries')
  assert.deepEqual(delays2.filter(ms => ms !== REBUILD_COALESCE_MS), [...KIT_RETRY_MS], 'the retries wait 5 s, 30 s and 2 min, in order, and no fourth timer is set')
  assert.deepEqual([...KIT_RETRY_MS], [5_000, 30_000, 120_000])
  assert.equal(run2.approved, false)
  ;(r2.host.face as { kit: unknown }).kit = async () => ({ ...agreeing, json: { ...agreeing.json, tasks: [{ ...agreeing.json.tasks[0]!, last_review: { gate: 'design', verdict: 'APPROVE', sealed_at: sealed2 } }] } })
  await r2.campaigns.bodyChanged(r2.root.session, approvedBody)
  assert.equal(run2.approved, true, 'the failures were never remembered as a refusal')
})

test('Now card copy follows the mockup: planner wording while a planner is live, a differential check for golden-harness adapters', () => {
  const base: NowInput = {
    id: 'camp-1', stage: 'design', pair: { from: 'C++', to: 'Rust' }, approved: false, designFile: '.cortex/aidlc/campaigns/camp-1/design.md', unsafeBudget: 8, policy: 'exact',
    stop: null, missingTools: [], counts: { verified: 0, total: 0, inFlight: 0, parked: 0, working: 0 }, block: null, approval: null, refs: [],
    harness: 'golden', plannerLive: true, decision: null, runFinished: false, paused: false, at: AT,
  }
  assert.equal(campaignNow(base)!.card.detail, 'The planner is writing the mapping rules, the module layout and the unsafe budget.')
  assert.match(campaignNow({ ...base, plannerLive: false })!.card.detail, /Nothing in your source changes until you approve the design/u)
  assert.equal(campaignNow({ ...base, stage: 'integrating' })!.card.detail, 'The integrator removes the forwarding stubs and runs a whole-program differential check.')
  assert.equal(campaignNow({ ...base, stage: 'integrating', harness: 'test-suite' })!.card.detail, 'The integrator removes the forwarding stubs and runs a whole-program check.')
})
