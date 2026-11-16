// The agents package's model tools (MASTER-PLAN A.8, E.2 A12): aidlc_task, aidlc_task_write
// (create, status, tick, commit, close; each write followed by the planning check with its findings)
// and aidlc_handoff (adapter generic); who may write what; no tool can approve, attest or finalize;
// and the host commits for the task tool (fix L1-aw1): a confined session closes a task without a
// single shell git call.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { HANDOFF_ADAPTER } from '../../src/kit/index.js'
import { NOT_SET_UP_TEXT, coreTools } from '../../src/host/tools.js'
import { AGENT_TOOL_NAMES, WRITE_OPS, designReviseText, designWaitTaskText } from '../../src/host/agents/tools.js'
import type { ApprovalView } from '../../src/host/agents/tools.js'
import { WAIVER_HINT_TAIL } from '../../src/host/internal.js'
import { designWaitChildText, designWaitOthersText, designWaitText } from '../../src/host/loop/cards.js'
import { humanApprovals } from '../../src/host/loop/state.js'
import { cutHumanCommands } from '../../src/snapshot/index.js'
import { REVIEW_42_UNSEALED, ROOT, generalWorkspace } from '../fixtures/workspaces/general.js'
import { failed } from '../host/helpers.js'
import type { FakeAgent } from './helpers.js'
import { FakeGit, activeAgent, setupAgents, tagOf } from './helpers.js'

type Tool = { name: string; execute(input: unknown, exec?: unknown): Promise<string>; parameters: Record<string, { enum?: string[] }>; description: string }
const tool = (agent: FakeAgent, name: string): Tool => {
  const found = agent.tools.get(name) as unknown as Tool | undefined
  assert.ok(found !== undefined, `${agent.id} has ${name}`)
  return found
}
const run = async (agent: FakeAgent, name: string, input: unknown): Promise<Record<string, unknown>> => JSON.parse(await tool(agent, name).execute(input)) as Record<string, unknown>

test('the tools are attached to the AIDLC root and its children, and to nothing else', async () => {
  const s = await setupAgents()
  const root = await activeAgent(s.setup)
  const child = await s.child(root, 'c1')
  for (const name of AGENT_TOOL_NAMES) {
    assert.ok(root.tools.has(name), `root ${name}`)
    assert.ok(child.tools.has(name), `child ${name}`)
  }
  const plain = s.setup.fake.makeAgent('plain')
  await s.setup.runtime.agentCreated(plain, 'new')
  for (const name of AGENT_TOOL_NAMES) assert.equal(plain.tools.has(name), false)
})

test('aidlc_task: one task as JSON with its sub-tasks, acceptance items and the findings that concern it', async () => {
  const s = await setupAgents()
  const root = await activeAgent(s.setup)
  await s.setup.runtime.check(s.setup.runtime.rootOf(root.session))
  const task = await run(root, 'aidlc_task', { id: 42 })
  assert.equal(task.id, 42)
  assert.equal(task.file, 'aidlc/tasks/task-42-streaming-writer.md')
  assert.equal((task.task as { title: string }).title, 'Streaming writer for CSV and Parquet')
  assert.equal((task.acceptance as unknown[]).length, 3)
  assert.equal((task.subtasks as unknown[]).length, 3)
  assert.ok((task.findings as { message: string }[]).some(finding => /design is not approved/u.test(finding.message)))
  assert.doesNotMatch(JSON.stringify(task), /review (?:init|finalize|approve)/u)
  assert.match(task.waiting_for_person as string, /design of Task 42 waits for the person/u)
  await assert.rejects(tool(root, 'aidlc_task').execute({ id: 999 }), /There is no Task 999/u)
  await assert.rejects(tool(root, 'aidlc_task').execute({ id: 'x' }), /positive number/u)
})

test('aidlc_task_write create: a task from the template for its scope, the next id, a tracker row, then the planning check', async () => {
  const s = await setupAgents()
  const root = await activeAgent(s.setup)
  const before = s.setup.runner.calls.length
  const out = await run(root, 'aidlc_task_write', {
    op: 'create', title: 'Add request tracing', type: 'Feature', priority: 'High', requirements: ['REQ-006'], design_refs: ['docs/design/hld/export-pipeline.md#tracing'],
    subtasks: [{ title: 'Trace middleware', files: ['src/api/trace.py'], criteria: ['Spans carry the account id'] }],
    files_create: [{ path: 'src/api/trace.py', purpose: 'middleware' }], depends_on: [44, 999], acceptance: ['Traces appear for every export'], verification: ['pytest tests/api -q'],
  })
  const task = out.task as { id: number; file: string }
  assert.equal(task.id, 48, 'one more than the highest task id on disk (47)')
  assert.equal(task.file, 'aidlc/tasks/task-48-add-request-tracing.md')
  assert.equal(out.tracker, 'added')
  const text = s.fs.text(`${ROOT}/${task.file}`)!
  assert.match(text, /^# Task 48: Add request tracing$/mu)
  assert.match(text, /## Status:\npending\n/u)
  assert.match(text, /## Priority:\nHigh\n/u)
  assert.match(text, /## Requirements\n- REQ-006\n/u)
  assert.match(text, /### Sub-Task 48\.1 — Trace middleware\n\n\*\*File\(s\):\*\* `src\/api\/trace\.py`\n\n\*\*Acceptance criteria:\*\*\n- \[ \] Spans carry the account id/u)
  assert.match(text, /## Dependencies\n- Task 44\n- Task 999\n/u)
  assert.match(text, /## Acceptance Criteria\n- \[ \] Traces appear for every export/u)
  assert.match(text, /```bash\npytest tests\/api -q\n```/u)
  assert.match(s.fs.text(`${ROOT}/aidlc/task-tracker.md`)!, /- \[ \] Task 48 — Add request tracing/u)
  // The planning gate ran through the core's lane after the write, and its result came back.
  const planning = out.planning as { ran: boolean; status: string; findings: unknown[] }
  assert.equal(planning.ran, true)
  assert.equal(planning.status, 'FAIL')
  assert.deepEqual(planning.findings, [], "the fixture's planning finding is about Task 42, not this one")
  const checks = s.setup.runner.calls.slice(before).filter(entry => entry.call.kind === 'check')
  assert.ok(checks.some(entry => (entry.call as { gate?: string }).gate === 'planning'))
  // A Trivial task uses the short template.
  const trivial = await run(root, 'aidlc_task_write', { op: 'create', title: 'Fix typo', scope: 'Trivial', files_modify: [{ path: 'README.md', change: 'typo' }] })
  const trivialText = s.fs.text(`${ROOT}/${(trivial.task as { file: string }).file}`)!
  assert.match(trivialText, /## Scope Classification\nTrivial\n/u)
  assert.doesNotMatch(trivialText, /## User Story/u)
  // Bad values are refused with the allowed list; nothing is written.
  await assert.rejects(tool(root, 'aidlc_task_write').execute({ op: 'create', title: 'x', priority: 'urgent' }), /priority must be one of: P0 Critical, High, Medium, Low/u)
  await assert.rejects(tool(root, 'aidlc_task_write').execute({ op: 'create' }), /needs a title/u)
  await assert.rejects(tool(root, 'aidlc_task_write').execute({ op: 'approve', id: 42 }), /op must be one of: create, status, tick, commit, close/u)
})

test('aidlc_task_write status, tick and close; the findings of the planning check for that task come back', async () => {
  const s = await setupAgents()
  const root = await activeAgent(s.setup)
  const path = `${ROOT}/aidlc/tasks/task-42-streaming-writer.md`
  const status = await run(root, 'aidlc_task_write', { op: 'status', id: 42, status: 'review' })
  assert.match(s.fs.text(path)!, /## Status:\r\nreview\r\n/u, 'CRLF and the byte order mark of a Windows-written file are kept')
  assert.equal(s.fs.text(path)!.charCodeAt(0), 0xfeff)
  const findings = (status.planning as { findings: { message: string }[] }).findings
  assert.ok(findings.some(finding => /task 42 is in_progress but its design is not approved/u.test(finding.message)))
  // L2-aw1: the model never gets the human-only commands, and is told in plain words to end its turn.
  assert.doesNotMatch(JSON.stringify(status), /review (?:init|finalize|approve)|aidlc\/cli/u)
  // Other tasks of the fixture are ready or in progress, so the model is sent on to them (R2-02).
  assert.match(status.waiting_for_person as string, /design of Task 42 waits for the person.*AIDLC pane.*Do not work on Task 42.*Go on with the other tasks/u)
  assert.equal(status.waiting_for_person, designWaitTaskText(42))
  assert.equal((status.planning as { designWait?: unknown }).designWait, undefined)
  // The cut is the shared one (src/snapshot/neutral.ts), so the pane, the reminder and the tools agree.
  const raw = 'task 1 is in_progress but its design is not approved (no sealed human design record) - a human approves it with: ! python aidlc/cli review init --human --task 1 --gate design, fill it in, then ! python aidlc/cli review finalize --task 1 --gate design'
  assert.ok(cutHumanCommands(raw).startsWith('task 1 is in_progress but its design is not approved (no sealed human design record)'))
  assert.doesNotMatch(cutHumanCommands(raw), /review (?:init|finalize)|python|aidlc\/cli/u)
  assert.equal(cutHumanCommands('task 3 has no acceptance criteria'), 'task 3 has no acceptance criteria')
  for (const finding of findings) assert.equal(finding.message, cutHumanCommands(finding.message), 'a returned finding is already cut')
  await assert.rejects(tool(root, 'aidlc_task_write').execute({ op: 'status', id: 42, status: 'complete' }), /Use op "close"/u)
  await assert.rejects(tool(root, 'aidlc_task_write').execute({ op: 'status', id: 44, status: 'abandoned' }), /needs a reason/u)
  // Tick by text within a section; a text that several sections share names the candidates.
  await assert.rejects(tool(root, 'aidlc_task_write').execute({ op: 'tick', id: 44, criterion: 'criterion 1' }), /Several checkboxes match/u)
  const tick = await run(root, 'aidlc_task_write', { op: 'tick', id: 44, criterion: 'criterion 1', section: 'Sub-Task 44.2' })
  assert.deepEqual(tick.criterion, { text: 'criterion 1', section: 'Sub-Task 44.2 — 429 response contract', done: true })
  const task44 = `${ROOT}/aidlc/tasks/task-44-rate-limit-export-api.md`
  assert.match(s.fs.text(task44)!, /### Sub-Task 44\.2 — 429 response contract\n\n\*\*File\(s\):\*\* `[^`]+`\n\n\*\*Acceptance criteria:\*\*\n- \[x\] criterion 1\n- \[ \] criterion 2/u)
  await run(root, 'aidlc_task_write', { op: 'tick', id: 44, criterion: 'criterion 1', section: 'Sub-Task 44.2', done: false })
  assert.match(s.fs.text(task44)!, /429 response contract\n\n\*\*File\(s\):\*\* `[^`]+`\n\n\*\*Acceptance criteria:\*\*\n- \[ \] criterion 1/u)
  await assert.rejects(tool(root, 'aidlc_task_write').execute({ op: 'tick', id: 44, criterion: 'criterion 1', section: 'Nowhere' }), /No checkbox in a section/u)
  // Close refuses open acceptance criteria, then completes, ticks the tracker and files the task.
  await assert.rejects(tool(root, 'aidlc_task_write').execute({ op: 'close', id: 44, commit: 'abc1234' }), /still has open acceptance criteria/u)
  for (const n of [1, 2, 3]) await run(root, 'aidlc_task_write', { op: 'tick', id: 44, criterion: `criterion ${String(n)}`, section: 'Acceptance Criteria' })
  await assert.rejects(tool(root, 'aidlc_task_write').execute({ op: 'close', id: 44, commit: 'not-a-sha' }), /hex sha/u)
  const closed = await run(root, 'aidlc_task_write', { op: 'close', id: 44, commit: 'ABC1234' })
  assert.equal((closed.task as { file: string }).file, 'aidlc/tasks/done/task-44-rate-limit-export-api.md')
  assert.equal(s.fs.text(`${ROOT}/aidlc/tasks/task-44-rate-limit-export-api.md`), undefined)
  assert.match(s.fs.text(`${ROOT}/aidlc/tasks/done/task-44-rate-limit-export-api.md`)!, /## Status:\ncomplete \(commit abc1234, \d{4}-\d{2}-\d{2}\)\n/u)
  assert.match(s.fs.text(`${ROOT}/aidlc/task-tracker.md`)!, /- \[x\] Task 44\b/u)
})

test("who may write: a child its own station's task; another task only when its role may write the tasks folder", async () => {
  const s = await setupAgents()
  const root = await activeAgent(s.setup)
  const reviewer = await s.delegate(root, 'rev', 'correctness-reviewer: Task 42 review')
  const planner = await s.delegate(root, 'pln', 'planner: Task 45 plan the audit log')
  const tester = await s.delegate(root, 'tst', 'test-author: Task 43 resume tests')
  await run(reviewer, 'aidlc_task_write', { op: 'status', id: 42, status: 'review' })
  await assert.rejects(tool(reviewer, 'aidlc_task_write').execute({ op: 'status', id: 44, status: 'in_progress' }), /Correctness reviewer agent changes no files/u)
  await assert.rejects(tool(tester, 'aidlc_task_write').execute({ op: 'create', title: 'More tests' }), /Test author agent may write only test files/u)
  const created = await run(planner, 'aidlc_task_write', { op: 'create', title: 'Retention job' })
  assert.equal((created.task as { id: number }).id, 48)
  // A tagged child that sets another task in progress moves its station there.
  const dev = await s.delegate(root, 'dev', 'python-developer: implement the next ready task')
  await run(dev, 'aidlc_task_write', { op: 'status', id: 47, status: 'in_progress' })
  assert.equal(tagOf(s, root.session, 'dev')?.station, 'task:47')
  // Nothing is written into a workspace that is not set up.
  const bare = await setupAgents({ files: { 'README.md': '# x\n' } })
  const agent = bare.setup.fake.makeAgent('b1')
  await bare.setup.runtime.agentCreated(agent, 'new')
  await bare.setup.runtime.activate(agent, true)
  // Unconditional (owner decision 3): the tool itself refuses, whether or not it is attached here.
  await assert.rejects(bare.agents.tools.writeTask(agent, { op: 'create', title: 'x' }), (error: Error) => error.message === NOT_SET_UP_TEXT, 'the one sentence of the core tools (R3-14)')
  assert.equal(bare.fs.writes.length, 0)
})

test('a workflow member that opens or writes a task through the tools is seated on it; the root never is (fix L9-aw1)', async () => {
  const s = await setupAgents()
  const root = await activeAgent(s.setup)
  const reader = await s.child(root, 'w3')
  const writer = await s.child(root, 'w4')
  await run(reader, 'aidlc_task', { id: 43 })
  assert.deepEqual([tagOf(s, root.session, 'w3')?.role, tagOf(s, root.session, 'w3')?.station], ['developer', 'task:43'])
  await run(writer, 'aidlc_task_write', { op: 'status', id: 44, status: 'in_progress' })
  assert.deepEqual([tagOf(s, root.session, 'w4')?.role, tagOf(s, root.session, 'w4')?.station], ['developer', 'task:44'])
  // Seated once: a second write of the same task adds no record.
  const tags = () => s.setup.fake.appended.filter(entry => entry.type === 'plugin:aidlc/agent').length
  const before = tags()
  await run(writer, 'aidlc_task_write', { op: 'tick', id: 44, criterion: 'criterion 1', section: 'Sub-Task 44.2' })
  assert.equal(tags(), before)
  // A task that does not exist seats nobody; neither does the root's own read.
  const lost = await s.child(root, 'w5')
  await assert.rejects(tool(lost, 'aidlc_task').execute({ id: 999 }), /There is no Task 999/u)
  assert.equal(tagOf(s, root.session, 'w5'), undefined)
  await run(root, 'aidlc_task', { id: 42 })
  assert.equal(tagOf(s, root.session, root.id), undefined)
})

test("aidlc_handoff writes the task's handoff with adapter generic, and tells the team who handed off", async () => {
  const s = await setupAgents()
  const root = await activeAgent(s.setup)
  const dev = await s.delegate(root, 'dev', 'python-developer: Task 42 writer')
  s.fs.files.set(`${ROOT}/src/export/writer.py`.toLowerCase(), 'x')
  const out = await run(dev, 'aidlc_handoff', {
    task: 42, files_created: ['src/export/writer.py', '../outside.txt', 'C:/abs/path.py'], files_modified: ['aidlc/tasks/task-42-streaming-writer.md'],
    commits: ['ABCDEF1', 'nope'], tests: [{ command: 'pytest tests/export -q', exit_code: 0, passed: 12 }, { command: '', exit_code: 0 }], caveats: ['Parquet path untested on Windows'],
  })
  assert.deepEqual(out, { ok: true, file: 'aidlc/agent-handoffs/task-42.json', replaced: false, task: 42, adapter: 'generic' })
  const record = JSON.parse(s.fs.text(`${ROOT}/aidlc/agent-handoffs/task-42.json`)!) as Record<string, unknown>
  assert.equal(HANDOFF_ADAPTER, 'generic')
  assert.deepEqual(Object.keys(record).sort(), ['agent', 'caveats', 'commits', 'completed_at', 'files_created', 'files_modified', 'rtm_delta', 'schema_version', 'started_at', 'task_file', 'task_id', 'tests_run'])
  assert.equal(record.schema_version, 1)
  assert.equal(record.task_id, 42)
  assert.equal(record.task_file, 'aidlc/tasks/task-42-streaming-writer.md')
  assert.deepEqual(record.agent, { name: 'Python developer', model: 'unknown', role: 'implementer (Cortex role: python-developer)', adapter: 'generic', session_id: 'dev' })
  assert.deepEqual(record.files_created, [{ path: 'src/export/writer.py' }], 'paths outside the workspace are dropped')
  assert.deepEqual(record.commits, ['abcdef1'])
  assert.deepEqual(record.tests_run, { commands: [{ command: 'pytest tests/export -q', passed: 12, failed: 0, skipped: 0, exit_code: 0 }] })
  assert.match(String(record.started_at), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u)
  assert.ok(String(record.completed_at) >= String(record.started_at))
  // The next agent at Task 42 carries the handoff.
  s.commit(dev.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  await s.delegate(root, 'rev', 'correctness-reviewer: Task 42 review')
  assert.equal(tagOf(s, root.session, 'rev')?.handoffFrom, 'dev')
  // A handoff needs a test command; a child writes only its own task's handoff.
  await assert.rejects(tool(root, 'aidlc_handoff').execute({ task: 42, tests: [] }), /at least one test command you ran, with its exit code[\s\S]*If your part ran no test \(planning, documents\), write no handoff and never invent a command: end with your report\./u)
  assert.doesNotMatch(tool(root, 'aidlc_handoff').description, /aidlc\/agent-handoffs/u, 'the lifecycle folder is not hard-coded')
  assert.match(tool(root, 'aidlc_handoff').description, /lifecycle folder.s agent-handoffs\/task-N\.json/u)
  const other = await s.delegate(root, 'o', 'python-developer: Task 43 resume')
  await assert.rejects(tool(other, 'aidlc_handoff').execute({ task: 42, tests: [{ command: 'x', exit_code: 0 }] }), /write the handoff of that task/u)
  const again = await run(root, 'aidlc_handoff', { task: 42, tests: [{ command: 'pytest', exit_code: 0 }] })
  assert.equal(again.replaced, true)
})

test('no tool can approve, attest, seal, finalize or answer: no such operation, and the only kit call is the gate check', async () => {
  const s = await setupAgents()
  const root = await activeAgent(s.setup)
  const banned = /approve|attest|seal|finali[sz]e|answer|sign.?off/iu
  for (const name of AGENT_TOOL_NAMES) {
    const definition = tool(root, name)
    for (const [key, schema] of Object.entries(definition.parameters)) {
      assert.doesNotMatch(key, banned, `${name}.${key}`)
      for (const value of schema.enum ?? []) assert.doesNotMatch(value, banned, `${name}.${key} = ${value}`)
    }
  }
  assert.deepEqual([...WRITE_OPS], ['create', 'status', 'tick', 'commit', 'close'])
  assert.deepEqual(tool(root, 'aidlc_task_write').parameters.status!.enum, ['pending', 'in_progress', 'review', 'abandoned'])
  // Exercise every operation and the handoff; record every kit call.
  const before = s.setup.runner.calls.length
  await run(root, 'aidlc_task', { id: 41 })
  await run(root, 'aidlc_task_write', { op: 'create', title: 'One more' })
  await run(root, 'aidlc_task_write', { op: 'status', id: 43, status: 'review' })
  for (const criterion of ['criterion 1', 'criterion 2', 'criterion 3']) {
    await run(root, 'aidlc_task_write', { op: 'tick', id: 43, criterion, section: 'Acceptance Criteria' })
  }
  await run(root, 'aidlc_handoff', { task: 43, tests: [{ command: 'pytest', exit_code: 0 }] })
  const closed = await run(root, 'aidlc_task_write', { op: 'close', id: 43, commit: 'abc1234' })
  assert.equal((closed.task as { file: string }).file, 'aidlc/tasks/done/task-43-resumable-backfill.md', 'close ran')
  const kinds = new Set(s.setup.runner.calls.slice(before).map(entry => entry.call.kind))
  for (const kind of kinds) assert.ok(['check', 'status', 'resume', 'log', 'version', 'review-status'].includes(kind), `kit call ${kind}`)
  for (const human of ['review-approve', 'run-approve', 'run-answer', 'init', 'upgrade']) assert.equal(kinds.has(human as never), false, human)
  // Nothing was written under the reviews folder.
  assert.equal(s.fs.writes.filter(path => /\/reviews\//u.test(path)).length, 0)
  // The core's read tools make read-only kit calls only.
  const calls: string[] = []
  const core = coreTools({
    isActive: () => true, governing: session => session, rootOf: () => ROOT, refresh: () => undefined,
    runKit: async (_root, call) => { calls.push(call.kind); return failed(call.kind, 'x') },
    runCheck: async (_root, call) => { calls.push(call.kind); return failed(call.kind, 'x') },
  })
  for (const entry of core) {
    const definition = entry.define(root) as { execute(input: unknown): Promise<string> }
    await definition.execute({}).catch(() => undefined)
  }
  assert.deepEqual(calls.sort(), ['check', 'resume', 'status'])
})

test('a design the person sent back: the tools say revise it, not end your turn (H2-03); a kit that is down gives no path and no retry (H6-3)', async () => {
  const files = { ...generalWorkspace(), 'aidlc/reviews/review-42-design.md': REVIEW_42_UNSEALED.replace('APPROVE', 'REQUEST_CHANGES') }
  const s = await setupAgents({ files })
  const root = await activeAgent(s.setup)
  const status = await run(root, 'aidlc_task_write', { op: 'status', id: 42, status: 'review' })
  assert.equal(status.waiting_for_person, designReviseText(42))
  assert.match(status.waiting_for_person as string, /person asked for changes to the design of Task 42\. Revise the design document as their note says and keep its Status Draft\..*end your turn; the person approves it in the AIDLC pane\./u)
  assert.doesNotMatch(status.waiting_for_person as string, /waits for the person/u)
  assert.doesNotMatch(JSON.stringify(status), /review (?:init|finalize|approve)|aidlc\/cli/u)
  const read = await run(root, 'aidlc_task', { id: 42 })
  assert.equal(read.waiting_for_person, designReviseText(42))
  // Without that record the same finding still says wait.
  const plain = await setupAgents()
  const other = await activeAgent(plain.setup)
  assert.equal((await run(other, 'aidlc_task_write', { op: 'status', id: 42, status: 'review' })).waiting_for_person, designWaitTaskText(42))
  // The kit is down: the write stands, the reason carries no kit text (paths, repair hints).
  plain.setup.runtime.check = async () => { throw new Error('No AIDLC kit at C:/Users/x/kit (set by kitPath). Reinstall Cortex.') }
  const down = await run(other, 'aidlc_task_write', { op: 'status', id: 42, status: 'review' })
  assert.deepEqual(down.planning, { ran: false, reason: 'The planning check did not run because the AIDLC kit is not available. Go on; do not retry it.' })
  assert.doesNotMatch(JSON.stringify(down), /kitPath|Reinstall|Users/u)
})

// ---- host commits (fix L1-aw1) --------------------------------------------------------------------

const TASK_44 = `${ROOT}/aidlc/tasks/task-44-rate-limit-export-api.md`
const DONE_44 = `${ROOT}/aidlc/tasks/done/task-44-rate-limit-export-api.md`
const tick44 = async (agent: FakeAgent): Promise<void> => {
  for (const n of [1, 2, 3]) await run(agent, 'aidlc_task_write', { op: 'tick', id: 44, criterion: `criterion ${String(n)}`, section: 'Acceptance Criteria' })
}

test('a confined session closes a task with no shell git: the host starts the branch, commits the work and records the commit', async () => {
  const git = new FakeGit()
  const s = await setupAgents({ git })
  const root = await activeAgent(s.setup)
  const write = tool(root, 'aidlc_task_write')
  // The model is told once, in the tool itself, that git is not its job.
  assert.match(write.description, /Do not run git init, add, commit, checkout or branch in a shell/u)
  assert.match(write.description, /a repository is created when the workspace has none/u)
  assert.match((write.parameters.commit as unknown as { description: string }).description, /leave out/u)
  // in_progress: the task branch and the kit's "start work" commit of the lifecycle folder only.
  const started = await run(root, 'aidlc_task_write', { op: 'status', id: 44, status: 'in_progress' })
  assert.equal(git.commits.length, 1)
  // The workspace as the core spells it (backslashes on Windows), which is the fixture root.
  assert.equal(git.commits[0]!.workspace, s.setup.runtime.rootOf(root.session))
  assert.equal(git.commits[0]!.workspace.replace(/\\/gu, '/'), ROOT)
  assert.equal(git.commits[0]!.session, root.session.id)
  assert.deepEqual(git.commits[0]!.request.paths, ['aidlc'])
  assert.equal(git.commits[0]!.request.subject, 'Task 44: start work')
  assert.equal(git.commits[0]!.request.branch?.task, 44)
  assert.match(git.commits[0]!.request.branch?.name ?? '', /^[fbhrd]\/task-44-rate-limit-export-api$/u)
  assert.equal((started.commit as { sha: string }).sha, '0001abcdef12')
  assert.equal((started.commit as { branch_started: string }).branch_started, git.commits[0]!.request.branch?.name)
  // commit: the work so far, everything in the workspace, no branch change.
  await assert.rejects(write.execute({ op: 'commit', id: 44 }), /needs a summary/u)
  const saved = await run(root, 'aidlc_task_write', { op: 'commit', id: 44, summary: 'add the\nlimiter' })
  assert.equal(git.commits[1]!.request.subject, 'Task 44: add the limiter')
  assert.deepEqual(git.commits[1]!.request.paths, [])
  assert.equal(git.commits[1]!.request.branch ?? null, null)
  assert.equal((saved.commit as { sha: string }).sha, '0002abcdef12')
  // close: no sha from the model; the host commits what is left and that commit is recorded.
  await tick44(root)
  const closed = await run(root, 'aidlc_task_write', { op: 'close', id: 44 })
  assert.equal((closed.task as { file: string; status: string }).status, 'complete')
  assert.equal((closed.commit as { sha: string }).sha, '0003abcdef12')
  assert.match(s.fs.text(DONE_44)!, /## Status:\ncomplete \(commit 0003abcdef12, \d{4}-\d{2}-\d{2}\)\n/u)
  assert.equal(s.fs.text(TASK_44), undefined)
  // The close-out commit carries the status line, the tracker row and the filed task.
  assert.deepEqual(closed.close_out, { sha: '0004abcdef12' })
  assert.match(git.subjects()[2]!, /^Task 44: \S/u)
  assert.deepEqual(git.commits[2]!.request.paths, [])
  assert.equal(git.subjects()[3], 'Task 44: close out')
  assert.deepEqual(git.commits[3]!.request.paths, ['aidlc'])
  assert.equal(git.commits.length, 4)
  for (const subject of git.subjects()) assert.match(subject, /^Task 44: /u)
  // A summary of the model becomes the subject of the closing commit.
  const otherGit = new FakeGit()
  const other = await setupAgents({ git: otherGit })
  const otherRoot = await activeAgent(other.setup)
  await tick44(otherRoot)
  await run(otherRoot, 'aidlc_task_write', { op: 'close', id: 44, summary: 'rate limit the export API' })
  assert.equal(otherGit.subjects()[0], 'Task 44: rate limit the export API')
})

test('close with nothing left to commit records the newest commit of the task; a task with no commit stays open', async () => {
  const git = new FakeGit()
  const s = await setupAgents({ git })
  const root = await activeAgent(s.setup)
  await tick44(root)
  const nothing = { ok: true as const, sha: null, branch: 'f/task-44-x', started: null, created: false, note: null }
  git.next.push(nothing)
  await assert.rejects(tool(root, 'aidlc_task_write').execute({ op: 'close', id: 44, commit: 'abc1234' }), /Task 44 has no commit yet[\s\S]*Do not run git/u)
  assert.deepEqual(git.lookups, [{ id: 44, sha: 'abc1234' }], 'a sha the model names is checked by the host, never taken as it is')
  assert.doesNotMatch(s.fs.text(TASK_44)!, /complete \(commit/u)
  assert.equal(s.fs.text(DONE_44), undefined)
  git.newest.set(44, 'feedc0ffee12')
  git.next.push(nothing)
  const closed = await run(root, 'aidlc_task_write', { op: 'close', id: 44 })
  assert.equal((closed.commit as { sha: string; nothing_to_commit: boolean }).sha, 'feedc0ffee12')
  assert.match(s.fs.text(DONE_44)!, /complete \(commit feedc0ffee12, /u)
})

test('git without a name and email: the person gets one card, the model is told to leave git alone, the task stays open', async () => {
  const git = new FakeGit()
  const s = await setupAgents({ git })
  const root = await activeAgent(s.setup)
  const identity = { ok: false as const, problem: 'identity' as const, message: 'git has no user.name and user.email, so nothing was committed.' }
  const cards = s.setup.runtime.counters.cards
  // in_progress still sets the status; the commit problem comes back in the result.
  git.next.push(identity)
  const started = await run(root, 'aidlc_task_write', { op: 'status', id: 44, status: 'in_progress' })
  assert.match(s.fs.text(TASK_44)!, /## Status:\nin_progress \(/u)
  assert.equal((started.commit as { ok: boolean }).ok, false)
  assert.match((started.commit as { reason: string }).reason, /Do not set them yourself and do not run git/u)
  assert.equal(s.setup.runtime.counters.cards - cards, 1)
  // close refuses and writes nothing; the person is not told twice.
  await tick44(root)
  git.next.push(identity)
  await assert.rejects(tool(root, 'aidlc_task_write').execute({ op: 'close', id: 44 }), /user\.name and user\.email/u)
  assert.equal(s.fs.text(DONE_44), undefined)
  assert.doesNotMatch(s.fs.text(TASK_44)!, /complete \(commit/u)
  assert.equal(s.setup.runtime.counters.cards - cards, 1)
  // Once the person set them, the same call closes the task.
  const closed = await run(root, 'aidlc_task_write', { op: 'close', id: 44 })
  assert.equal((closed.task as { status: string }).status, 'complete')
})

test('a repository the host may not touch: an unsafe one keeps the task open; one the sandbox cannot hold is committed by the shell of the model', async () => {
  const git = new FakeGit()
  const s = await setupAgents({ git })
  const root = await activeAgent(s.setup)
  await tick44(root)
  // A filter program in the repository config: refused, nothing written, no shell fallback offered.
  git.next.push({ ok: false, problem: 'unsafe', message: 'The git settings of this repository name programs git would start (filter.x.clean in .git/config).' })
  await assert.rejects(tool(root, 'aidlc_task_write').execute({ op: 'close', id: 44, commit: 'abc1234' }), /filter\.x\.clean[\s\S]*Do not run git init/u)
  assert.equal(s.fs.text(DONE_44), undefined)
  // The sandbox cannot hold the repository (agents can write .git there): the model is told to commit itself.
  const unprotected = { ok: false as const, problem: 'unprotected' as const, message: 'The host cannot commit here.' }
  git.next.push(unprotected)
  await assert.rejects(tool(root, 'aidlc_task_write').execute({ op: 'close', id: 44 }), /your own shell can commit[\s\S]*git commit -m "Task 44: <summary>"[\s\S]*commit set to that sha/u)
  assert.equal(s.fs.text(DONE_44), undefined)
  git.next.push(unprotected)
  const closed = await run(root, 'aidlc_task_write', { op: 'close', id: 44, commit: 'ABC1234' })
  assert.match(s.fs.text(DONE_44)!, /complete \(commit abc1234, /u)
  assert.equal(closed.close_out, undefined, 'no host commit where the host may not run git')
  // op commit fails loudly with the same instruction.
  git.next.push(unprotected)
  await assert.rejects(tool(root, 'aidlc_task_write').execute({ op: 'commit', id: 43, summary: 'x' }), /your own shell can commit/u)
})

test('a design that waits while other tasks can go on: no "end your turn now"; alone it ends the turn; an approval that is gone leaves no stale wait (R2-02, R2-15)', async () => {
  const s = await setupAgents()
  const root = await activeAgent(s.setup)
  const runtime = s.setup.runtime
  await runtime.check(runtime.rootOf(root.session))
  const body = runtime.body(root.session)!
  assert.ok((body.tasks ?? []).some(task => task.id !== 42 && (task.status === 'in_progress' || (task.status === 'pending' && task.deps_complete))), 'the fixture has another task that can go on')
  assert.ok((body.approvals ?? []).some(approval => approval.id === 'design:42'))
  // Task 42 waits for its design approval, another task is ready or in progress.
  const read = await run(root, 'aidlc_task', { id: 42 })
  assert.equal(read.waiting_for_person, designWaitTaskText(42))
  assert.doesNotMatch(read.waiting_for_person as string, /end your turn now/u)
  assert.ok((read.waiting_for_person as string).startsWith(`${designWaitOthersText(42)} `), 'the sentence of the loop for this state')
  assert.match(read.waiting_for_person as string, /Do not work on Task 42.*Go on with the other tasks that are ready or in progress\. If there is none, say in one sentence that the run waits for the approval and end your turn\.$/u)
  const written = await run(root, 'aidlc_task_write', { op: 'tick', id: 42, criterion: 'Parquet' }).catch(() => run(root, 'aidlc_task_write', { op: 'status', id: 42, status: 'in_progress' }))
  assert.equal(written.waiting_for_person, designWaitTaskText(42))
  // Nothing else can go on (the loop's own rule): the one sentence of the loop, which ends the turn.
  const realBody = runtime.body.bind(runtime)
  runtime.body = session => { const full = realBody(session); return full === null ? null : { ...full, tasks: (full.tasks ?? []).filter(task => task.id === 42) } }
  assert.equal((await run(root, 'aidlc_task', { id: 42 })).waiting_for_person, designWaitText(42))
  assert.match(designWaitText(42), /end your turn now/u)
  // The person approved a moment ago: the body lists no design approval for the task any more,
  // the cached planning finding is old. The read does not tell the model to wait (R2-15).
  runtime.body = session => { const full = realBody(session); return full === null ? null : { ...full, approvals: (full.approvals ?? []).filter(approval => approval.id !== 'design:42') } }
  const after = await run(root, 'aidlc_task', { id: 42 })
  assert.equal(after.waiting_for_person, undefined)
  assert.ok((after.findings as { message: string }[]).some(finding => /design is not approved/u.test(finding.message)), 'the finding itself is still shown until the next check')
  runtime.body = realBody
})

test('a child agent whose task waits for the design approval stops and reports; it is never told to go on with other tasks (R3-03)', async () => {
  const s = await setupAgents()
  const root = await activeAgent(s.setup)
  const runtime = s.setup.runtime
  await runtime.check(runtime.rootOf(root.session))
  const body = runtime.body(root.session)!
  assert.ok((body.tasks ?? []).some(task => task.id !== 42 && (task.status === 'in_progress' || (task.status === 'pending' && task.deps_complete))), 'another task can go on')
  const dev = await s.delegate(root, 'dev', 'python-developer: Task 42 add the CSV writer')
  assert.equal(tagOf(s, root.session, 'dev')?.station, 'task:42')
  const written = await run(dev, 'aidlc_task_write', { op: 'status', id: 42, status: 'in_progress' })
  assert.equal(written.waiting_for_person, designWaitChildText(42))
  assert.doesNotMatch(JSON.stringify(written), /Go on with/u)
  assert.match(written.waiting_for_person as string, /Stop work on Task 42/u)
  assert.match(written.waiting_for_person as string, /do not start another task/iu)
  const read = await run(dev, 'aidlc_task', { id: 42 })
  assert.equal(read.waiting_for_person, designWaitChildText(42))
  assert.doesNotMatch(JSON.stringify(read), /Go on with/u)
  // The orchestrator still gets its own text.
  assert.equal((await run(root, 'aidlc_task', { id: 42 })).waiting_for_person, designWaitTaskText(42))
  assert.match(tool(root, 'aidlc_task_write').description, /a child agent stops and reports/u)
  // The person sent the design back: only a planner is told to revise, any other child stops and reports.
  const files = { ...generalWorkspace(), 'aidlc/reviews/review-42-design.md': REVIEW_42_UNSEALED.replace('APPROVE', 'REQUEST_CHANGES') }
  const back = await setupAgents({ files })
  const lead = await activeAgent(back.setup)
  await back.setup.runtime.check(back.setup.runtime.rootOf(lead.session))
  const tester = await back.delegate(lead, 'tst', 'tester: Task 42 run the export suite')
  const planner = await back.delegate(lead, 'pln', 'planner: Task 42 revise the design')
  const told = (await run(tester, 'aidlc_task', { id: 42 })).waiting_for_person
  assert.equal(told, designWaitChildText(42))
  assert.doesNotMatch(told as string, /Revise/u)
  assert.equal((await run(planner, 'aidlc_task', { id: 42 })).waiting_for_person, designReviseText(42))
})

test('the task tools read the approvals the loop holds, not the raw body and review record (R3-04)', async () => {
  const files = { ...generalWorkspace(), 'aidlc/reviews/review-42-design.md': REVIEW_42_UNSEALED.replace('APPROVE', 'REQUEST_CHANGES') }
  let view: ApprovalView | null = null
  const s = await setupAgents({ files, approvalView: () => view })
  const root = await activeAgent(s.setup)
  const runtime = s.setup.runtime
  await runtime.check(runtime.rootOf(root.session))
  const design = (runtime.body(root.session)!.approvals ?? []).find(approval => approval.id === 'design:42')
  assert.ok(design !== undefined, 'the body lists the design approval of Task 42')
  // No view (no loop, no open run): the record decides, as before.
  assert.equal((await run(root, 'aidlc_task', { id: 42 })).waiting_for_person, designReviseText(42))
  // The record says REQUEST_CHANGES but the revision turn is over: the model is not told to revise again.
  view = { held: [design], revising: [] }
  const waiting = await run(root, 'aidlc_task', { id: 42 })
  assert.equal(waiting.waiting_for_person, designWaitTaskText(42))
  assert.doesNotMatch(JSON.stringify(waiting), /Revise/u)
  assert.doesNotMatch(JSON.stringify(await run(root, 'aidlc_task_write', { op: 'status', id: 42, status: 'review' })), /Revise/u)
  // While the design is being revised from the note: revise.
  view = { held: [], revising: ['design:42'] }
  assert.equal((await run(root, 'aidlc_task', { id: 42 })).waiting_for_person, designReviseText(42))
  // The person approved a moment ago: the approval is still in the body, the loop holds it no more.
  view = { held: [], revising: [] }
  assert.ok((runtime.body(root.session)!.approvals ?? []).some(approval => approval.id === 'design:42'))
  const decided = await run(root, 'aidlc_task', { id: 42 })
  assert.equal(decided.waiting_for_person, undefined)
  assert.ok((decided.findings as { message: string }[]).some(finding => /design is not approved/u.test(finding.message)), 'the finding is still shown until the next check')
  // Two approvals in the body, one of them decided: its task goes on, so the other does not end the turn.
  const realBody = runtime.body.bind(runtime)
  runtime.body = session => {
    const full = realBody(session)
    if (full === null) return null
    const other = (full.tasks ?? []).find(task => task.id !== 42)!
    return {
      ...full,
      tasks: [...(full.tasks ?? []).filter(task => task.id === 42), { ...other, status: 'in_progress' as const }],
      approvals: [design, { ...design, id: `design:${String(other.id)}`, task: other.id }],
    }
  }
  view = null
  assert.equal(humanApprovals(runtime.body(root.session)).length, 2)
  view = { held: [design], revising: [] }
  assert.equal((await run(root, 'aidlc_task', { id: 42 })).waiting_for_person, designWaitTaskText(42))
  // Both held: nothing else goes on, the turn ends.
  view = { held: humanApprovals(runtime.body(root.session)), revising: [] }
  assert.equal((await run(root, 'aidlc_task', { id: 42 })).waiting_for_person, designWaitText(42))
  // A link that throws is read as no view.
  runtime.body = realBody
  const broken = await setupAgents({ files, approvalView: () => { throw new Error('gone') } })
  const lead = await activeAgent(broken.setup)
  await broken.setup.runtime.check(broken.setup.runtime.rootOf(lead.session))
  assert.equal((await run(lead, 'aidlc_task', { id: 42 })).waiting_for_person, designReviseText(42))
})

test('no finding of the task tools hints at a waiver: the kit hint is cut and a person is named (R2-01)', async () => {
  // The cut is the core's (`cutWaiverHints`, src/host/internal.ts). Here: the planning finding of Task 42 with the kit hint in front.
  const s = await setupAgents()
  const root = await activeAgent(s.setup)
  const runtime = s.setup.runtime
  const realResults = runtime.kitResults.bind(runtime)
  runtime.kitResults = workspace => {
    const kit = realResults(workspace)
    const planning = kit.checks?.planning
    if (planning === undefined) return kit
    return { ...kit, checks: { ...kit.checks, planning: { ...planning, findings: planning.findings.map(finding => ({ ...finding, message: `no design reference cited, and no Design Waiver block; ${finding.message}` })) } } }
  }
  const status = await run(root, 'aidlc_task_write', { op: 'status', id: 42, status: 'review' })
  const written = (status.planning as { findings: { message: string }[] }).findings
  assert.ok(written.length > 0)
  assert.doesNotMatch(JSON.stringify(status), /Waiver/u)
  assert.ok(written.every(finding => finding.message.includes(`no design reference cited${WAIVER_HINT_TAIL}`)))
  const read = await run(root, 'aidlc_task', { id: 42 })
  assert.ok((read.findings as unknown[]).length > 0)
  assert.doesNotMatch(JSON.stringify(read), /Waiver/u)
  // The descriptions say what the field is for.
  assert.match(tool(root, 'aidlc_task').description, /When the result has waiting_for_person, do what it says\./u)
  assert.match(tool(root, 'aidlc_task_write').description, /waiting_for_person, do what it says/u)
})

test('without host git (no subprocess service) close still takes the sha from the model, and op commit says commits are not available', async () => {
  const s = await setupAgents()
  const root = await activeAgent(s.setup)
  const started = await run(root, 'aidlc_task_write', { op: 'status', id: 44, status: 'in_progress' })
  assert.equal(started.commit, undefined)
  // The guard denies shell git here too (no hold says the shell may commit), so the model is not sent to it (R2-12).
  await assert.rejects(tool(root, 'aidlc_task_write').execute({ op: 'commit', id: 44, summary: 'x' }), /^Error: Commits are not available in this installation\. Do not run git; go on with the work and say in your report that it is not committed\.$/u)
  await tick44(root)
  await assert.rejects(tool(root, 'aidlc_task_write').execute({ op: 'close', id: 44 }), /hex sha/u)
})
