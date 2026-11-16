// What the loop reads from a body: next ready task, failing gate, phase, the reminder text and its
// cap (D.2: at most 200 tokens, checked on a 40-task plan), approval fingerprints, the finish rule,
// and the guard rules (action paths, credentials file, the repo settings file).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { GATE_TABLE } from '../../src/contract/index.js'
import type { AidlcBody, Approval, GateKey, Task, TaskGate } from '../../src/contract/index.js'
import type { GuardCall, GuardPayload } from '../../src/host/internal.js'
import {
  DENY_ACTION, DENY_CONFIG, DENY_CREDENTIALS, loopGuardRule, spellings, targetsActionRoute,
} from '../../src/host/loop/guards.js'
import {
  approvalFingerprint, capReminder, currentPhase, failingGate, finishFailure, nextReadyTask, NO_NEXT_LINE, noNextReason, planClosed, planFinished, planToClose, REMINDER_TOKENS, reminderState,
  reminderText, tasksAllClosed, tokensOf, workOpen, doneNumbers, noteSettled, settledKey,
} from '../../src/host/loop/state.js'
import type { SettledGates } from '../../src/host/loop/state.js'
import { commandSummary } from '../../src/host/loop/ports.js'
import { doneCard } from '../../src/host/loop/cards.js'

const gate = (key: GateKey, status: TaskGate['status'] = 'pending', state: TaskGate['state'] = 'hard', top: string | null = null): TaskGate => ({
  key, id: GATE_TABLE.find(entry => entry.key === key)!.id, state, status, top: top === null ? null : { level: 'error', message: top, location: null },
  findingCount: top === null ? 0 : 1, source: 'check', as_of: '2026-11-14T10:00:00.000Z', attempt: 1, previous: [],
})

function task(id: number, status: Task['status'], depsComplete = true, gates: TaskGate[] = GATE_TABLE.map(entry => gate(entry.key))): Task {
  return {
    id, file: `aidlc/tasks/task-${String(id)}.md`, title: `Task title ${String(id)} ${'x'.repeat(150)}`, type: null, scope: null, priority: null, milestone: null,
    status, since: null, commit: null, requirements: [], design_refs: [`docs/design/hld/x.md#task-${String(id)}`], depends_on: [], deps_complete: depsComplete,
    subtasks: [], acceptance: { done: 0, total: 0 }, gates, blocking: null, reviews: [], handoff: null, tracker: { row: true, ticked: false }, module: null,
  }
}

function body(tasks: Task[], approvals: Approval[] = []): AidlcBody {
  return {
    v: 1, rev: 1, at: '2026-11-14T10:00:00.000Z',
    workspace: { root: 'C:/w', name: 'w', installed: true },
    kit: { ok: true, version: '0.2.0', source: 'bundled', python: '3.12', warning: null, as_of: null },
    config: null, now: null,
    plan: { file: 'aidlc/plans/p.md', title: 'P', status: 'active', progress: { complete: 0, members: tasks.length }, milestones: [], next_milestone: null },
    requirements: [], tasks, done_count: 0, approvals, campaign: null,
    health: {
      check: { result: 'never', as_of: null, head: null, failing_hard: [], gates: {} }, uncommitted: 0, tracker_drift: [],
      guards: { failOpen: 0, denied: 0, lastDenial: null }, stopHeld: null, errors: [], unavailable: {}, activity: { events: 0, agents: 0, tokens: 0 },
    },
  } as unknown as AidlcBody
}

/** The same body with its plan file closed (moved under plans/done and marked complete). */
const closedFile = (b: AidlcBody): AidlcBody => ({ ...b, plan: { ...b.plan!, file: 'aidlc/plans/done/p.md', status: 'complete (2026-11-14)' } })

const design = (taskId: number): Approval => ({ id: `design:${String(taskId)}`, nonce: 'n', kind: 'design', task: taskId, gate: 'design', run: null, node: null, question: null, options: [], command: null })

test('next ready task: the first pending task whose dependencies are complete, in plan order', () => {
  const b = body([task(1, 'complete'), task(2, 'pending', false), task(3, 'in_progress'), task(4, 'pending'), task(5, 'pending')])
  assert.equal(nextReadyTask(b)?.id, 4)
  assert.equal(nextReadyTask(body([task(1, 'pending', false)])), null)
})

test('failing gate: the first open task with a failing gate that is not off, with its top finding', () => {
  const gates = GATE_TABLE.map(entry => gate(entry.key, entry.key === 'design' ? 'fail' : 'pass', entry.key === 'design' ? 'off' : 'hard'))
  const failing = GATE_TABLE.map(entry => gate(entry.key, entry.key === 'validation' ? 'fail' : 'pass', 'hard', entry.key === 'validation' ? 'test_cursor_resume failed' : null))
  const b = body([task(1, 'complete', true, failing), task(2, 'in_progress', true, gates), task(3, 'in_progress', true, failing)])
  const found = failingGate(b)
  assert.equal(found?.task.id, 3)
  assert.equal(found?.gate, 'validation')
  assert.equal(found?.finding, 'test_cursor_resume failed')
})

test('phase: approval while a human approval holds every open task; otherwise the earliest gate not passed', () => {
  const passed = (until: GateKey) => GATE_TABLE.map(entry => gate(entry.key, GATE_TABLE.findIndex(g => g.key === entry.key) < GATE_TABLE.findIndex(g => g.key === until) ? 'pass' : 'pending'))
  assert.equal(currentPhase(body([task(1, 'in_progress', true, passed('implementation'))])), 'implementation')
  assert.equal(currentPhase(body([task(42, 'in_progress', true, passed('planning'))], [design(42)])), 'approval')
  assert.equal(currentPhase(body([])), 'intake')
})

test('the state reminder names phase, next task and failing gate, and stays within 200 tokens on a 40-task plan', () => {
  const tasks: Task[] = []
  for (let i = 1; i <= 40; i++) {
    const gates = GATE_TABLE.map(entry => gate(entry.key, entry.key === 'implementation' ? 'fail' : 'pass', 'hard', entry.key === 'implementation' ? `finding ${'y'.repeat(600)}` : null))
    tasks.push(task(i, i < 20 ? 'in_progress' : 'pending', true, gates))
  }
  const b = body(tasks)
  const text = capReminder(reminderText(reminderState(b)))
  assert.match(text, /^Phase: Implementation\./u)
  assert.match(text, /Next ready task: Task 20,/u)
  assert.match(text, /Failing gate: Implementation on Task 1: finding/u)
  assert.ok(tokensOf(text) <= REMINDER_TOKENS, `${String(tokensOf(text))} tokens`)
  // The same triple gives the same text (the change test compares texts).
  assert.equal(capReminder(reminderText(reminderState(body(tasks)))), text)
  // The run state is not part of the text (a switch between running, held and waiting is no change).
  assert.doesNotMatch(text, /Run:/u)
  // A very long joined reminder (with other parts) is still capped.
  assert.ok(tokensOf(capReminder(`${text}\n${'z'.repeat(5000)}`)) <= REMINDER_TOKENS)
})

test('every task closed and the full check failing: the reminder names the hard gate the finish waits on', () => {
  const closed = closedFile(body([task(1, 'complete'), task(2, 'abandoned')]))
  assert.equal(finishFailure(closed), null)
  const failed = { ...closed, health: { ...closed.health, check: { ...closed.health.check, result: 'failed', failing_hard: ['validation'] } } } as AidlcBody
  assert.equal(finishFailure(failed), 'validation')
  const state = reminderState(failed)
  assert.deepEqual(state.failing, { task: null, gate: 'validation', finding: null })
  assert.match(reminderText(state), /Failing gate: Validation in the full check/u)
  // An open task with a failing gate comes first.
  assert.equal(finishFailure({ ...failed, tasks: [task(1, 'in_progress')] } as AidlcBody), null)
})

test('L3-av1: with no task at all the reminder says so and names the next step, never that pending tasks wait', () => {
  const empty = body([])
  assert.equal(noNextReason(empty), 'none')
  const state = reminderState(empty)
  assert.equal(state.phase, 'intake')
  assert.equal(state.next, null)
  assert.equal(state.noNext, 'none')
  const text = capReminder(reminderText(state))
  assert.match(text, /^Phase: Intake\./u)
  assert.match(text, /Tasks: none yet\. Next step: write the requirements and the plan, then create its tasks with aidlc_task_write\./u)
  assert.doesNotMatch(text, /waits on another/u)
  assert.doesNotMatch(text, /Next ready task/u)
  assert.ok(tokensOf(text) <= REMINDER_TOKENS)
  // No plan file yet (a fresh Intake body): the same line.
  assert.match(reminderText(reminderState({ ...empty, plan: null })), /Tasks: none yet\. Next step: write the requirements and the plan/u)
})

test('L3-av1: "every pending task waits on another" only when pending tasks exist and every one is blocked', () => {
  const blocked = body([task(1, 'complete'), task(2, 'pending', false), task(3, 'pending', false)])
  assert.equal(noNextReason(blocked), 'blocked')
  const text = reminderText(reminderState(blocked))
  assert.match(text, /Next ready task: none \(every pending task waits on another\)\./u)
  assert.doesNotMatch(text, /Tasks: none yet/u)
  // Blocked pending tasks next to one in progress: still true, still said.
  assert.equal(noNextReason(body([task(1, 'in_progress'), task(2, 'pending', false)])), 'blocked')
  // A ready task: no reason, the task is named.
  const ready = body([task(1, 'pending', false), task(2, 'pending')])
  assert.equal(noNextReason(ready), null)
  assert.equal(reminderState(ready).noNext, null)
  assert.match(reminderText(reminderState(ready)), /Next ready task: Task 2,/u)
})

test('L3-av1: no pending task, every task closed, or an unreadable task list each say what is true', () => {
  const working = body([task(1, 'complete'), task(2, 'in_progress'), task(3, 'review')])
  assert.equal(noNextReason(working), 'working')
  assert.match(reminderText(reminderState(working)), /Next ready task: none \(no task is pending; carry on with the tasks in progress\)\./u)
  const closed = closedFile(body([task(1, 'complete'), task(2, 'abandoned')]))
  assert.equal(noNextReason(closed), 'closed')
  assert.match(reminderText(reminderState(closed)), /Next ready task: none \(every task is closed\)\./u)
  const unknown = { ...body([]), tasks: null } as AidlcBody
  assert.equal(noNextReason(unknown), 'unknown')
  assert.equal(noNextReason(null), 'unknown')
  assert.match(reminderText(reminderState(unknown)), /Next ready task: not known \(the task list could not be read\)\./u)
  const unavailable = body([task(2, 'pending', false)])
  assert.equal(noNextReason({ ...unavailable, health: { ...unavailable.health, unavailable: { tasks: { code: 'x', message: 'y' } } } } as AidlcBody), 'unknown')
  for (const b of [working, closed, unknown]) assert.doesNotMatch(reminderText(reminderState(b)), /waits on another|Tasks: none yet/u)
  // Each reason is its own reminder state, so a move between them is a change (injected once).
  const keys = new Set([body([]), body([task(2, 'pending', false)]), working, closed, unknown].map(b => JSON.stringify(reminderState(b))))
  assert.equal(keys.size, 5)
  for (const line of Object.values(NO_NEXT_LINE)) assert.ok(tokensOf(line) <= 40, line)
})

test('an approval fingerprint changes with its task inputs, not with its nonce', () => {
  const b = body([task(42, 'in_progress')], [design(42)])
  const base = approvalFingerprint(design(42), b)
  assert.equal(approvalFingerprint({ ...design(42), nonce: 'other' }, b), base)
  const changed = body([{ ...task(42, 'in_progress'), design_refs: ['docs/design/hld/y.md'] }], [design(42)])
  assert.notEqual(approvalFingerprint(design(42), changed), base)
})

test('the plan is finished only when every task is closed, one is complete and the plan file is closed', () => {
  assert.equal(planFinished(closedFile(body([task(1, 'complete'), task(2, 'abandoned')]))), true)
  assert.equal(planFinished(closedFile(body([task(1, 'complete'), task(2, 'review')]))), false)
  assert.equal(planFinished(closedFile(body([task(1, 'abandoned')]))), false)
  assert.equal(planFinished(closedFile(body([]))), false)
  // L1-av1: every task closed while the plan file is still active is not finished (the orchestrator
  // closes the plan last; the kit audit warns "the plan is still active").
  const active = body([task(1, 'complete'), task(2, 'complete')])
  assert.equal(tasksAllClosed(active), true)
  assert.equal(planFinished(active), false)
  assert.equal(planToClose(active), 'aidlc/plans/p.md')
  assert.equal(planToClose(closedFile(active)), null)
  assert.equal(planToClose(body([task(1, 'complete'), task(2, 'review')])), null, 'open tasks first')
})

test('a plan file is closed when it is under plans/done or its Status is complete or abandoned', () => {
  const plan = body([]).plan!
  assert.equal(planClosed(plan), false)
  assert.equal(planClosed({ ...plan, file: 'aidlc/plans/done/p.md' }), true)
  assert.equal(planClosed({ ...plan, file: 'aidlc\\plans\\done\\p.md' }), true, 'Windows separators')
  assert.equal(planClosed({ ...plan, status: 'complete (2026-11-14)' }), true)
  assert.equal(planClosed({ ...plan, status: 'Abandoned' }), true)
  assert.equal(planClosed({ ...plan, status: 'draft' }), false)
  assert.equal(planClosed({ ...plan, file: 'aidlc/plans/plan-done-later.md' }), false)
  assert.equal(planClosed(null), false)
})

test('open work: an open task or a plan file not closed; an unknown task list is not open work', () => {
  assert.equal(workOpen(closedFile(body([task(1, 'complete')]))), false)
  assert.equal(workOpen(closedFile(body([task(1, 'complete'), task(3, 'pending')]))), true, 'a task created after the finish')
  assert.equal(workOpen(body([task(1, 'complete')])), true, 'the plan file is still active')
  assert.equal(workOpen({ ...body([]), plan: null }), false, 'L1-av1 body after the plan closed: plan null, tasks []')
  assert.equal(workOpen({ ...closedFile(body([])), tasks: null }), false)
  const unavailable = closedFile(body([task(3, 'pending')]))
  assert.equal(workOpen({ ...unavailable, health: { ...unavailable.health, unavailable: { tasks: { code: 'x', message: 'y' } } } } as AidlcBody), false)
})

test('every task closed but the plan file active: the reminder says to close the plan, once its triple changes', () => {
  const active = body([task(1, 'complete'), task(2, 'abandoned')])
  const state = reminderState(active)
  assert.deepEqual(state.close, { file: 'aidlc/plans/p.md', done: 'aidlc/plans/done/' })
  const text = capReminder(reminderText(state))
  assert.match(text, /Every task is closed\. Close the plan: move aidlc\/plans\/p\.md to aidlc\/plans\/done\/ and set its Status to complete/u)
  assert.ok(tokensOf(text) <= REMINDER_TOKENS)
  assert.equal(reminderState(closedFile(active)).close, null)
  assert.doesNotMatch(reminderText(reminderState(closedFile(active))), /Close the plan/u)
})

// ---- guard rules ------------------------------------------------------------------------------

function call(over: Partial<GuardCall> & { name: string; arguments: unknown }): GuardCall {
  const shell = over.name === 'bash' || over.name === 'pwsh'
  const command = shell ? String((over.arguments as { command?: unknown }).command ?? '') : ''
  const payloads: GuardPayload[] = shell ? [{ tool_name: over.name === 'pwsh' ? 'PowerShell' : 'Bash', tool_input: { command } }] : []
  return {
    agent: { id: 'a', session: { id: 's', header: {} }, ctx: {}, inject() {}, steer() {} }, governing: { id: 's', header: {} }, cwd: 'C:/w', root: 'C:/w',
    payloads, text: command, writes: [], reads: [], ...over,
  }
}

test('rule 1: agent shell or tool calls to an action path are denied, however they are spelled', () => {
  const denied = [
    "curl -X POST http://127.0.0.1:3090/api/aidlc/approve -d '{}'",
    'curl http://localhost:3090/api%2Faidlc%2Frun%2Fresume',
    `curl "http://127.0.0.1:3090/api/"'aidlc/approve'`,
    'Invoke-WebRequest -Method Post -Uri http://127.0.0.1:3090/api/aidlc/config',
    'u=/api/aidlc/kit/retry; curl -X POST "$u"',
    'curl http://127.0.0.1:3090/api/aidlc/setup',
    `node -e "fetch('/api/' + 'aidlc/request-changes')"`,
  ]
  for (const command of denied) {
    assert.deepEqual(loopGuardRule(call({ name: 'bash', arguments: { command } })), { deny: DENY_ACTION }, command)
  }
  assert.deepEqual(loopGuardRule(call({ name: 'web_fetch', arguments: { url: 'http://127.0.0.1:3090/api/aidlc/approve' } })), { deny: DENY_ACTION })
  assert.equal(targetsActionRoute('api\\aidlc\\approve'), true)
  assert.ok(spellings('A%252Fb').some(value => value.includes('a/b')))
  // Ordinary work is not touched.
  assert.equal(loopGuardRule(call({ name: 'bash', arguments: { command: 'npm test -- --grep approve' } })), undefined)
  assert.equal(loopGuardRule(call({ name: 'bash', arguments: { command: 'cat aidlc/aidlc.config.toml' } })), undefined)
})

test('rule 1 and 2 never read what a file tool writes: a README naming an action route, a .gitignore line for the credentials file', () => {
  const readme = 'C:/w/docs/pane.md'
  assert.equal(loopGuardRule(call({ name: 'write', arguments: { file_path: readme, content: 'The pane posts to /api/aidlc/approve and /api/aidlc/run/resume.' }, writes: [readme] })), undefined)
  assert.equal(loopGuardRule(call({ name: 'edit', arguments: { file_path: readme, old_string: 'x', new_string: 'curl http://127.0.0.1:3090/api/aidlc/approve' }, writes: [readme] })), undefined)
  const ignore = 'C:/w/.gitignore'
  assert.equal(loopGuardRule(call({ name: 'write', arguments: { file_path: ignore, content: 'node_modules/\n.credentials.yaml\n' }, writes: [ignore] })), undefined)
  assert.equal(loopGuardRule(call({ name: 'edit', arguments: { file_path: ignore, old_string: 'dist/', new_string: 'dist/\n.credentials.yml' }, writes: [ignore] })), undefined)
  // A path argument still counts.
  assert.deepEqual(loopGuardRule(call({ name: 'grep', arguments: { pattern: 'secret', path: 'C:/Users/me/.cortex/.credentials.yaml' } })), { deny: DENY_CREDENTIALS })
})

test('rule 2 needs the leading dot: a project credentials file is ordinary work', () => {
  for (const command of ['cat config/credentials.yml.enc', 'bin/rails credentials:edit --environment production', 'ls config/credentials.yml', 'grep -r mycredentials.yaml src']) {
    assert.equal(loopGuardRule(call({ name: 'bash', arguments: { command } })), undefined, command)
  }
  const rails = 'C:/w/config/credentials.yml.enc'
  assert.equal(loopGuardRule(call({ name: 'read', arguments: { file_path: rails }, reads: [rails] })), undefined)
  for (const command of ['cat .credentials.yaml', 'cat ~/.cortex/.credentials.yml', 'type C:\\Users\\me\\.cortex\\.credentials.yaml']) {
    assert.deepEqual(loopGuardRule(call({ name: 'bash', arguments: { command } })), { deny: DENY_CREDENTIALS }, command)
  }
})

test('rule 2: reading or writing the credentials file is denied (path or text)', () => {
  assert.deepEqual(loopGuardRule(call({ name: 'read', arguments: { path: 'C:/Users/me/.cortex/.credentials.yaml' }, reads: ['C:/Users/me/.cortex/.credentials.yaml'] })), { deny: DENY_CREDENTIALS })
  assert.deepEqual(loopGuardRule(call({ name: 'bash', arguments: { command: 'cat "$CORTEX_HOME/.credentials.yaml"' } })), { deny: DENY_CREDENTIALS })
  assert.deepEqual(loopGuardRule(call({ name: 'pwsh', arguments: { command: 'Get-Content $env:CORTEX_HOME\\.cred""entials.yaml' } })), { deny: DENY_CREDENTIALS })
})

test('rule 3: agent writes to aidlc/aidlc.config.toml are denied (edit tools, apply_patch, shell); reads are not', () => {
  const file = 'C:/w/aidlc/aidlc.config.toml'
  assert.deepEqual(loopGuardRule(call({ name: 'edit', arguments: { file_path: file }, writes: [file] })), { deny: DENY_CONFIG })
  assert.deepEqual(loopGuardRule(call({ name: 'apply_patch', arguments: { input: '*** Begin Patch' }, writes: ['C:\\w\\aidlc\\aidlc.config.toml'] })), { deny: DENY_CONFIG })
  for (const command of [
    "sed -i 's/hard/off/' aidlc/aidlc.config.toml",
    'echo "validation = \\"off\\"" >> aidlc/aidlc.config.toml',
    `python -c "open('aidlc/aidlc.config.toml', 'w').write('')"`,
    'git checkout -- aidlc/aidlc.config.toml',
  ]) {
    assert.deepEqual(loopGuardRule(call({ name: 'bash', arguments: { command } })), { deny: DENY_CONFIG }, command)
  }
  assert.deepEqual(loopGuardRule(call({ name: 'pwsh', arguments: { command: 'Set-Content aidlc/aidlc.config.toml -Value x' } })), { deny: DENY_CONFIG })
  assert.equal(loopGuardRule(call({ name: 'bash', arguments: { command: 'grep gates aidlc/aidlc.config.toml' } })), undefined)
  // A redirect of something else is a read, not a write.
  for (const command of [
    'cat aidlc/aidlc.config.toml 2>/dev/null',
    'cat aidlc/aidlc.config.toml 2>&1 | head -20',
    'grep -n gates aidlc/aidlc.config.toml > notes.txt',
    'echo done > out.log\ncat aidlc/aidlc.config.toml',
  ]) {
    assert.equal(loopGuardRule(call({ name: 'bash', arguments: { command } })), undefined, command)
  }
  assert.equal(loopGuardRule(call({ name: 'pwsh', arguments: { command: 'Get-Content aidlc/aidlc.config.toml 2>$null' } })), undefined)
  // A redirect into the file is a write, however it is spelled.
  for (const command of ['echo x > aidlc/aidlc.config.toml', 'echo x 1>>"aidlc/aidlc.config.toml"', 'printf x >| aidlc/aidlc.config.to"ml"']) {
    assert.deepEqual(loopGuardRule(call({ name: 'bash', arguments: { command } })), { deny: DENY_CONFIG }, command)
  }
  assert.equal(loopGuardRule(call({ name: 'edit', arguments: { file_path: 'C:/w/src/config.toml' }, writes: ['C:/w/src/config.toml'] })), undefined)
})

// ---- the done card's numbers (L1-av1 fix list item 2) ------------------------------------------------

const req = (id: string, covered: 'passed' | 'failed' | 'static' | 'not_run' | 'unknown') => ({ id, title: id, file: 'docs/requirements/R.md', tasks: [], covered })
const gatesWith = (validation: 'hard' | 'soft' | 'off') => GATE_TABLE.map(entry => ({ key: entry.key, id: entry.id, label: entry.label, state: entry.key === 'validation' ? validation : 'soft' as const }))
const withCheck = (b: AidlcBody, gates: AidlcBody['health']['check']['gates']): AidlcBody =>
  ({ ...b, health: { ...b.health, check: { result: 'passed', as_of: b.at, head: null, failing_hard: [], gates } } }) as AidlcBody
const doneOf = (b: AidlcBody, closedInRun: ReadonlySet<number> = new Set()) => doneCard({
  key: 'done:r', at: b.at, numbers: doneNumbers(b, closedInRun), agents: 0, retried: 0, elapsedMs: 300_000, endedAt: Date.parse(b.at), laterFailing: null,
})

test('done numbers: tasks closed counts every task of the run, not only the shown list', () => {
  // L1-av1: after the plan closed the body listed no task (tasks [], done_count 3) while three were closed in the run.
  const after = { ...closedFile(body([])), plan: null, done_count: 3 } as AidlcBody
  assert.equal(doneNumbers(after, new Set([1, 2, 3])).tasksClosed, 3)
  // The body and the ids seen in the run together, each task once.
  assert.equal(doneNumbers(closedFile(body([task(1, 'complete'), task(4, 'complete'), task(5, 'abandoned')])), new Set([1, 2])).tasksClosed, 3)
  assert.equal(doneOf(after, new Set([1, 2, 3])).stats.find(stat => stat.label === 'tasks closed')?.value, '3')
})

test('done numbers: requirements covered counts passing tests only; static is named, never counted twice', () => {
  const b = withCheck({ ...closedFile(body([task(1, 'complete')])), config: { profile: 'standard', mode: 'assisted', design_approval: 'off' as const, gates: gatesWith('hard') },
    requirements: [req('REQ-001', 'passed'), req('REQ-002', 'static'), req('REQ-003', 'unknown'), req('REQ-004', 'failed')] } as AidlcBody,
  { planning: 'PASS', implementation: 'PASS', validation: 'PASS', audit: 'PASS' })
  const n = doneNumbers(b)
  assert.equal(n.validation, 'on')
  assert.equal(n.reqsCovered, 1, 'static coverage is not a passing test')
  assert.deepEqual(n.staticOnly, ['REQ-002'])
  assert.equal(n.reqsUnknown, 1)
  assert.equal(n.reqsTotal, 4)
  const card = doneOf(b)
  assert.equal(card.stats.find(stat => stat.label === 'requirements covered')?.value, '1 of 4')
  // 4 total, 1 passed, 1 static, 1 unknown: exactly one has no passing test (static subtracted once).
  assert.match(card.detail, /REQ-002 has static coverage only\. 1 requirement has no passing test\. 1 requirement has no test result\./u)
})

test('done numbers: Validation off (Light) or skipped says "not checked", never "0 of N"', () => {
  const light = withCheck({ ...closedFile(body([task(1, 'complete')])), config: { profile: 'minimal', mode: 'assisted', design_approval: 'off' as const, gates: gatesWith('off') },
    requirements: [req('REQ-001', 'unknown')] } as AidlcBody,
  { intake: 'SKIP', design: 'SKIP', planning: 'PASS', implementation: 'PASS', validation: 'SKIP', integration: 'SKIP', deployment: 'SKIP', audit: 'PASS' })
  const n = doneNumbers(light)
  assert.equal(n.validation, 'off')
  assert.equal(n.reqsCovered, 0)
  assert.equal(n.reqsUnknown, 1)
  const card = doneOf(light)
  assert.ok(!JSON.stringify(card.stats).includes('0 of 1'), JSON.stringify(card.stats))
  assert.deepEqual(card.stats.map(stat => stat.label), ['tasks closed', 'requirements, Validation off', 'agents used', 'elapsed'], 'four stats (FINAL-DESIGN 5.4)')
  assert.equal(card.stats[1]!.value, 'not checked')
  assert.match(card.detail, /Validation is off in this profile, so 1 requirement has no test result\./u)
  assert.doesNotMatch(card.detail, /no passing test/u)
  // A stale passing result does not count while Validation is off.
  assert.equal(doneNumbers({ ...light, requirements: [req('REQ-001', 'passed')] } as AidlcBody).reqsCovered, 0)
  // Validation on in the profile but skipped by the full check.
  const skipped = withCheck({ ...light, config: { ...light.config!, gates: gatesWith('soft') } } as AidlcBody, { planning: 'PASS', implementation: 'PASS', validation: 'SKIP', audit: 'PASS' })
  assert.equal(doneNumbers(skipped).validation, 'skipped')
  const second = doneOf(skipped).stats[1]!
  assert.deepEqual(second, { label: 'requirements, Validation skipped', value: 'not checked' })
  // No requirement at all: nothing to say about them.
  assert.ok(!doneOf({ ...light, requirements: [] } as AidlcBody).stats.some(stat => stat.label.startsWith('requirements')))
})

// ---- L1-aw1: the phase holds still while a gate is checked again ------------------------------------------

test('a gate checked again counts as what it last settled as: the phase does not step back for a check in flight (L1-aw1)', () => {
  const statuses = (planning: TaskGate['status']) => GATE_TABLE.map(entry => gate(entry.key, entry.key === 'planning' ? planning : entry.key === 'intake' || entry.key === 'design' ? 'pass' : 'pending'))
  const settledBody = body([task(1, 'in_progress', true, statuses('pass'))])
  const recheck = body([task(1, 'in_progress', true, statuses('running'))])
  assert.equal(currentPhase(settledBody), 'implementation')
  // With no memory the old reading stands (the gate reads running, so the phase is planning).
  assert.equal(currentPhase(recheck), 'planning')
  const settled: SettledGates = new Map()
  noteSettled(settled, settledBody)
  assert.equal(settled.get(settledKey(1, 'planning')), 'pass')
  // The body under the check adds nothing to the memory for the running gate, and the phase stays.
  noteSettled(settled, recheck)
  assert.equal(settled.get(settledKey(1, 'planning')), 'pass')
  assert.equal(currentPhase(recheck, { settled, floor: null }), 'implementation')
  assert.equal(reminderState(recheck, { settled, floor: null }).phase, 'implementation')
  assert.equal(JSON.stringify(reminderState(recheck, { settled, floor: null })), JSON.stringify(reminderState(settledBody, { settled, floor: null })), 'the reminder key does not change for the check')
  // A warn counts as passed too; a gate that last failed is still not passed while it runs again.
  settled.set(settledKey(1, 'planning'), 'warn')
  assert.equal(currentPhase(recheck, { settled, floor: null }), 'implementation')
  settled.set(settledKey(1, 'planning'), 'fail')
  assert.equal(currentPhase(recheck, { settled, floor: 'implementation' }), 'planning')
  settled.set(settledKey(1, 'planning'), 'pending')
  assert.equal(currentPhase(recheck, { settled, floor: 'implementation' }), 'planning', 'a gate worked for the first time is the phase')
  // Nothing in memory (after a restart): a running gate before the phase of the run record never moves it back.
  const empty: SettledGates = new Map()
  assert.equal(currentPhase(recheck, { settled: empty, floor: 'implementation' }), 'implementation')
  assert.equal(currentPhase(recheck, { settled: empty, floor: 'planning' }), 'planning')
  assert.equal(currentPhase(recheck, { settled: empty, floor: null }), 'planning')
  // A gate that settles as failed moves the phase back at once, memory or not.
  const failedBody = body([task(1, 'in_progress', true, statuses('fail'))])
  noteSettled(settled, failedBody)
  assert.equal(currentPhase(failedBody, { settled, floor: 'implementation' }), 'planning')
})

test('the settled gates of tasks that left the body are dropped (L1-aw1)', () => {
  const settled: SettledGates = new Map()
  noteSettled(settled, body([task(1, 'in_progress'), task(2, 'in_progress')]))
  assert.equal(settled.size, 2 * GATE_TABLE.length)
  noteSettled(settled, body([task(2, 'in_progress')]))
  assert.equal(settled.size, GATE_TABLE.length)
  assert.equal(settled.has(settledKey(1, 'planning')), false)
  // A body with no readable task list changes nothing.
  noteSettled(settled, null)
  assert.equal(settled.size, GATE_TABLE.length)
})

test('the command line of a permission card: the first line of the command or path, never the whole arguments (L1-aw1)', () => {
  assert.equal(commandSummary(JSON.stringify({ command: './repair-acl.ps1 -Fix\nWrite-Host done' })), './repair-acl.ps1 -Fix')
  assert.equal(commandSummary({ command: ['git', 'commit', '-m', 'x'] }), 'git commit -m x')
  assert.equal(commandSummary(JSON.stringify({ file_path: 'src/app.ts', content: 'x'.repeat(5000) })), 'src/app.ts')
  assert.equal(commandSummary(JSON.stringify({ questions: [] })), null)
  assert.equal(commandSummary('not json'), null)
  // Arguments cut before their end: the command is still read from the text.
  assert.equal(commandSummary('{"command": "npm test", "timeout": 12'), 'npm test')
  assert.equal(commandSummary(JSON.stringify({ command: 'x'.repeat(400) }))!.length <= 90, true)
  assert.equal(commandSummary(undefined), null)
})
