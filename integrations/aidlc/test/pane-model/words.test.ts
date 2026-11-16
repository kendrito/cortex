process.env.TZ = 'UTC'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AgentNode, GateKey, GateStatus, Task } from '../../src/contract/index.js'
import {
  AGENT_WORD, GATE_WORD, LOG, PHASES_ALL, agentState, buildLog, currentPhase, derive, gateWord, phasesFor, roleName, taskStatusWord,
} from '../../src/pane/model/index.js'
import type { PaneUi } from '../../src/pane/model/index.js'
import { AT, PANE_STATES, every, gates, generalSnapshot, paneInput, task, translationSnapshot } from '../fixtures/contract/snapshots.js'
import * as ref from './mockup-ref.js'

const KEYS: GateKey[] = ['intake', 'design', 'planning', 'implementation', 'validation', 'integration', 'deployment', 'audit']
const IDS = ['G-REQ', 'G-DES', 'G-PLN', 'G-IMP', 'G-VAL', 'G-MRG', 'G-DEP', 'G-AUD']
const word = (t: Task, retry: number | null = null) => taskStatusWord(t, { paused: false, pausedWord: undefined, retryAttempt: retry }).word

test('4.2 gate words, one per state, and "Retrying, attempt 2" for a gate checked again', () => {
  assert.deepEqual(GATE_WORD, {
    pending: 'Not yet', running: 'Checking', pass: 'Passed', warn: 'Passed with a warning', fail: 'Failed',
    waiting: 'Needs you', skip: 'Off in this profile', unknown: 'No result',
  })
  assert.equal(gateWord('running', 2), 'Retrying, attempt 2')
  assert.equal(gateWord('running', 1), 'Checking')
  assert.equal(gateWord('fail', 2), 'Failed')
})

test('4.3 task status words: every row of the table, in its colour', () => {
  const t = (o: Partial<Task>) => task(42, o)
  const cases: [string, Task, number | null, string, string][] = [
    ['up next', t({ status: 'pending', deps_complete: false }), null, 'Up next', 'idle'],
    ['ready', t({ status: 'pending', deps_complete: true }), null, 'Ready', 'idle'],
    ['in progress', t({ status: 'in_progress' }), null, 'In progress', 'run'],
    ['checking', t({ status: 'in_progress', gates: gates({ intake: 'pass', design: 'pass', planning: 'pass', implementation: 'running' }) }), null, 'Checking Implementation', 'run'],
    ['retrying', t({ status: 'in_progress', gates: gates({ implementation: 'running' }) }), 2, 'Retrying, attempt 2', 'run'],
    ['failed at', t({ status: 'in_progress', gates: gates({ intake: 'pass', implementation: 'fail' }) }), null, 'Failed at Implementation', 'bad'],
    ['waiting', t({ status: 'in_progress', blocking: { gate: 'design', message: 'Design approval', human_step: true } }), null, 'Waiting for you', 'wait'],
    ['waiting gate', t({ status: 'in_progress', gates: gates({ design: 'waiting' }) }), null, 'Waiting for you', 'wait'],
    ['in review', t({ status: 'review', gates: gates({ intake: 'pass', design: 'pass', planning: 'pass', implementation: 'pass' }) }), null, 'In review', 'run'],
    ['complete', t({ status: 'complete' }), null, 'Complete', 'ok'],
  ]
  for (const [name, task42, retry, w, tone] of cases) {
    const got = taskStatusWord(task42, { paused: false, pausedWord: undefined, retryAttempt: retry })
    assert.deepEqual(got, { word: w, tone }, name)
  }
  // A soft gate failing does not make "Failed at": only hard gates do.
  assert.equal(word(t({ status: 'in_progress', gates: gates({ validation: 'fail' }) })), 'In progress')
})

test('4.3 words equal the mockup statusWord over the same task (seeded mixes)', () => {
  let seed = 9
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
  const statuses: GateStatus[] = ['pending', 'pass', 'warn', 'fail', 'running', 'skip']
  for (let i = 0; i < 400; i++) {
    const st: Record<string, GateStatus> = {}
    KEYS.forEach(k => { st[k] = statuses[Math.floor(rnd() * statuses.length)]! })
    const status = (['pending', 'in_progress', 'review', 'complete'] as const)[Math.floor(rnd() * 4)]!
    const depsDone = rnd() < 0.5
    const retry = rnd() < 0.2 ? 2 : null
    // Mine: in review needs a passed implementation gate (9.6 r2); keep the comparison to rails that show it.
    if (status === 'review') st.implementation = 'pass'
    const mine = task(42, { status, deps_complete: depsDone, depends_on: [41], gates: gates(st as Partial<Record<GateKey, GateStatus>>) })
    const r = { paused: false, held: null, agents: retry ? [{ station: 42, gone: false, status: 'running', attempt: retry }] : [], tasks: [{ id: 41, status: depsDone ? 'complete' : 'pending' }] }
    const theirs = ref.statusWord(r, { id: 42, status, deps: [41], gates: Object.fromEntries(IDS.map((id, j) => [id, { status: st[KEYS[j]!] }])) })
    assert.deepEqual([word(mine, retry), taskStatusWord(mine, { paused: false, pausedWord: undefined, retryAttempt: retry }).tone], theirs, JSON.stringify({ st, status, depsDone, retry }))
  }
})

test('9.6 paused: a task keeps the word it had, in ink-2; "In review" never shows over a rail without implementation', () => {
  const t = task(43, { status: 'in_progress', gates: gates({ implementation: 'running' }) })
  assert.deepEqual(taskStatusWord(t, { paused: true, pausedWord: 'Retrying, attempt 2', retryAttempt: null }), { word: 'Retrying, attempt 2', tone: 'ink2' })
  assert.deepEqual(taskStatusWord(t, { paused: true, pausedWord: undefined, retryAttempt: null }), { word: 'Checking Implementation', tone: 'ink2' })
  assert.equal(word(task(43, { status: 'review', gates: gates({ intake: 'pass', design: 'pass', planning: 'pass' }) })), 'In progress')
})

test('9.6 paused during a check: "Checking <gate>" is kept only while that gate is still being checked (L1 w1)', () => {
  const paused = (t: Task, pausedWord: string | undefined, retryAttempt: number | null = null) => taskStatusWord(t, { paused: true, pausedWord, retryAttempt })
  // The check is still in flight: the word stays.
  assert.deepEqual(paused(task(1, { status: 'in_progress', gates: gates({ intake: 'pass', design: 'pass', planning: 'running' }) }), 'Checking Planning'), { word: 'Checking Planning', tone: 'ink2' })
  // The check ended while the run stays paused: the settled word, still in ink-2.
  assert.deepEqual(paused(task(1, { status: 'in_progress', gates: gates({ intake: 'pass', design: 'pass', planning: 'pass' }) }), 'Checking Planning'), { word: 'In progress', tone: 'ink2' })
  assert.deepEqual(paused(task(2, { status: 'pending', deps_complete: false, depends_on: [1], gates: gates({ intake: 'pass', design: 'pass', planning: 'pass' }) }), 'Checking Planning'), { word: 'Up next', tone: 'ink2' })
  assert.deepEqual(paused(task(2, { status: 'pending', deps_complete: true, gates: gates({ planning: 'pass' }) }), 'Checking Planning'), { word: 'Ready', tone: 'ink2' })
  // It ended in a failure, or a retry agent is on the task: the word says so, never "Checking".
  assert.equal(paused(task(1, { status: 'in_progress', gates: gates({ planning: 'fail' }) }), 'Checking Planning').word, 'Failed at Planning')
  assert.equal(paused(task(1, { status: 'in_progress', gates: gates({ planning: 'pass' }) }), 'Checking Planning', 2).word, 'Retrying, attempt 2')
  // Another gate is being checked now: the word names that gate, not the one that ended.
  assert.equal(paused(task(1, { status: 'in_progress', gates: gates({ planning: 'pass', implementation: 'running' }) }), 'Checking Planning').word, 'Checking Implementation')
  // Every other kept word stays as it was (r2).
  const settled = task(1, { status: 'in_progress', gates: gates({ planning: 'pass' }) })
  for (const w of ['In progress', 'Retrying, attempt 2', 'In review', 'Failed at Planning', 'Waiting for you']) assert.equal(paused(settled, w).word, w)
})

test('9.6 paused during a check, through derive: the row settles when the check ends and stays settled', () => {
  const snap = (planning: GateStatus, paused: boolean) => {
    const s = generalSnapshot()
    const i = s.tasks!.findIndex(t => t.id === 42)
    s.tasks![i] = { ...s.tasks![i]!, gates: gates({ intake: 'pass', design: 'pass', planning }) }
    if (paused) s.run = { ...s.run!, state: 'paused' }
    return s
  }
  const word42 = (v: ReturnType<typeof derive>['view']) => {
    const lane = v.lanes.find(l => l.key === 't:42')
    return lane && lane.kind === 'task' ? [lane.word, lane.tone] : null
  }
  const T = Date.parse(AT)
  // A planning re-check is in flight, then the pause lands.
  const first = derive(paneInput(snap('running', false)), {}, T)
  assert.deepEqual(word42(first.view), ['Checking Planning', 'run'])
  const second = derive(paneInput(snap('running', true)), {}, T + 1000, first.memo)
  assert.deepEqual(word42(second.view), ['Checking Planning', 'ink2'])
  // The check ends; the run is still paused, 13 minutes on.
  const third = derive(paneInput(snap('pass', true)), {}, T + 2000, second.memo)
  assert.deepEqual(word42(third.view), ['In progress', 'ink2'])
  const fourth = derive(paneInput(snap('pass', true)), {}, T + 780_000, third.memo)
  assert.deepEqual(word42(fourth.view), ['In progress', 'ink2'])
  assert.ok(!JSON.stringify(fourth.view.lanes).includes('Checking Planning'), 'no row, label or count still says Checking Planning')
  // Resumed: the live word, in its own colour.
  assert.deepEqual(word42(derive(paneInput(snap('pass', false)), {}, T + 781_000, fourth.memo).view), ['In progress', 'run'])
})

test('4.4 agent states map from the live tree (and pause while the run is paused)', () => {
  const node = (status: AgentNode['status'], endedAt: number | null = null) => ({ status, endedAt })
  assert.equal(agentState(node('provisioning'), false), 'provisioning')
  assert.equal(agentState(node('running'), false), 'running')
  assert.equal(agentState(node('waiting'), false), 'waiting')
  assert.equal(agentState(node('completed', 1), false), 'done')
  assert.equal(agentState(node('failed', 1), false), 'failed')
  assert.equal(agentState(node('interrupted'), false), 'paused')
  assert.equal(agentState(node('idle', 5), false), 'done')
  assert.equal(agentState(node('running'), true), 'paused')
  assert.deepEqual(AGENT_WORD, { provisioning: 'Starting', running: 'working', done: 'finished', failed: 'failed', waiting: 'waiting', paused: 'Paused' })
  assert.equal(roleName('python-developer'), 'Python developer')
  assert.equal(roleName('rust-porter'), 'Rust porter')
  assert.equal(roleName('x', 'Display wins'), 'Display wins')
})

test('4.1 phases: the Approval diamond exists only when the workspace requires it; "Deploy" only in the track', () => {
  const snap = generalSnapshot()
  assert.equal(phasesFor(snap).length, 9)
  snap.config!.design_approval = 'off'
  assert.equal(phasesFor(snap).length, 8)
  assert.equal(phasesFor(null).length, 8)
  assert.equal(PHASES_ALL.find(p => p.key === 'deployment')!.name, 'Deploy')
  assert.equal(PHASES_ALL.find(p => p.key === 'deployment')!.full, 'Deploy readiness')
})

test('5.3 phase rule: host phase first, else the earliest gate not passed on an open task', () => {
  const snap = generalSnapshot()
  const P = phasesFor(snap)
  assert.equal(P[currentPhase(snap, P)]!.key, 'implementation')
  snap.run = null
  // Tasks 41 (validation running), 42, 43 in flight; 44-46 pending with implementation pending: earliest not passed is implementation.
  assert.equal(P[currentPhase(snap, P)]!.key, 'implementation')
  snap.tasks = snap.tasks!.map(t => ({ ...t, status: 'complete' as const }))
  snap.health.check.gates = { intake: 'PASS', design: 'PASS', planning: 'PASS', implementation: 'PASS', validation: 'WARN' }
  assert.equal(P[currentPhase(snap, P)]!.key, 'integration')
  const appr = PANE_STATES.approval()
  appr.run = null
  assert.equal(P[currentPhase(appr, P)]!.key, 'approval', 'an open design approval with no task in flight')
  const held = generalSnapshot()
  held.run = null
  held.tasks = [task(41, { status: 'in_progress', gates: gates({ intake: 'pass', design: 'pass' }), blocking: { gate: 'planning', message: '', human_step: true } }), task(42, { status: 'in_progress', gates: gates({ intake: 'pass', design: 'pass', planning: 'pass', implementation: 'pass' }) })]
  assert.equal(P[currentPhase(held, P)]!.key, 'validation', 'a task held for a person does not hold the phase back')
})

test('5.3 track pips: passed before, current, checking, waiting diamond, warn, fail, off and the finished track', () => {
  const pips = (snap: ReturnType<typeof generalSnapshot>) => derive(paneInput(snap), {}, Date.parse(AT)).view.track.pips.map(p => p.state)
  const snap = generalSnapshot()
  assert.deepEqual(pips(snap), ['pass', 'warn', 'pass', 'pass', 'cur', 'pending', 'pending', 'pending', 'pending'])
  // A check with a task gate in flight is the task's check: the pip stays cur (mockup phaseState).
  snap.health.check.result = 'running'
  assert.equal(pips(snap)[4], 'cur')
  const proj = generalSnapshot()
  proj.health.check.result = 'running'
  for (const t of proj.tasks!) for (const g of t.gates) if (g.status === 'running') g.status = 'pending'
  assert.equal(pips(proj)[4], 'checking')
  snap.health.check.result = 'passed'
  snap.health.check.gates.implementation = 'FAIL'
  assert.equal(pips(snap)[4], 'fail')
  const appr = PANE_STATES.approval()
  assert.deepEqual(pips(appr).slice(0, 4), ['pass', 'warn', 'waiting', 'pending'])
  const fin = PANE_STATES.finished()
  fin.health.check.gates = { intake: 'PASS', design: 'WARN', planning: 'PASS', implementation: 'PASS', validation: 'PASS', integration: 'PASS', deployment: 'SKIP', audit: 'PASS' }
  assert.deepEqual(pips(fin), ['pass', 'warn', 'pass', 'pass', 'pass', 'pass', 'pass', 'off', 'pass'])
  // A finished run never draws a gate without a result as passed (N2): it keeps the pending look.
  fin.health.check.gates = { design: 'WARN', deployment: 'SKIP' }
  assert.deepEqual(pips(fin), ['pending', 'warn', 'pass', 'pending', 'pending', 'pending', 'pending', 'off', 'pending'])
  const t = derive(paneInput(generalSnapshot()), {}, Date.parse(AT)).view.track
  assert.equal(t.pips.filter(p => p.isNow).length, 1)
  assert.equal(t.pips[2]!.aria, 'Design approval: passed')
  assert.equal(t.pips[4]!.aria, 'G-IMP Implementation, hard gate, in progress')
  assert.equal(t.pips[7]!.label, 'G-DEP')
  assert.equal(t.pips[2]!.label, 'You')
})

test('5.1 tab chip: one case per row of the table', () => {
  const chip = (snap: ReturnType<typeof generalSnapshot> | null, ui: Partial<PaneUi> = {}) => derive(paneInput(snap), ui, Date.parse(AT)).view.chip
  assert.deepEqual(chip(PANE_STATES.off()), { dot: null, text: '', aria: 'AIDLC' })
  assert.deepEqual(chip(PANE_STATES.notSetUp()), { dot: null, text: '', aria: 'AIDLC' })
  const before = generalSnapshot()
  before.tasks = []
  before.run!.phase = 'planning'
  assert.deepEqual(chip(before), { dot: 'run', text: 'Planning', aria: 'AIDLC, Planning' })
  const running = generalSnapshot()
  running.tasks = running.tasks!.map((t, i) => (i < 2 ? { ...t, status: 'complete' as const } : t))
  assert.equal(chip(running).text, '2/6')
  assert.equal(chip(translationSnapshot()).text, '92/214')
  assert.deepEqual(chip(PANE_STATES.approval()), { dot: 'wait', text: 'Needs you', aria: 'AIDLC, Needs you' })
  assert.equal(chip(PANE_STATES.question()).text, 'Needs you')
  assert.equal(chip(PANE_STATES.held()).text, 'Needs you')
  assert.deepEqual(chip(PANE_STATES.kitProblem()), { dot: 'bad', text: 'Kit problem', aria: 'AIDLC, Kit problem' })
  assert.deepEqual(chip(PANE_STATES.paused()), { dot: 'idle', text: 'Paused', aria: 'AIDLC, Paused' })
  assert.deepEqual(chip(PANE_STATES.finished()), { dot: 'ok', text: 'Done', aria: 'AIDLC, Done' })
  assert.deepEqual(chip(null, { loadingSince: Date.parse(AT) }), { dot: 'run', text: 'Starting', aria: 'AIDLC, Starting' })
  assert.equal(chip(null, { loadingSince: Date.parse(AT) - 5000 }).text, 'Kit problem')
})

test('the honest close line (mockup completeTask r4): "every gate" only when all eight passed', () => {
  assert.equal(LOG.taskClosed(41, true, true), 'Task 41 closed with every gate passed')
  assert.equal(LOG.taskClosed(42, false, true), 'Task 42 closed, every hard gate passed')
  assert.equal(LOG.taskClosed(43, false, false), 'Task 43 closed')
  const s = generalSnapshot()
  s.tasks![0] = { ...s.tasks![0]!, status: 'complete', gates: gates(every('pass')) }
  s.tasks![1] = { ...s.tasks![1]!, status: 'complete', gates: gates({ ...every('pass'), design: 'warn' }) }
  s.tasks![2] = { ...s.tasks![2]!, status: 'complete', gates: gates({ ...every('pass'), deployment: 'skip' }) }
  const text = (id: number) => buildLog(s, []).find(e => e.key === `task:${String(id)}`)?.text
  assert.equal(text(41), 'Task 41 closed with every gate passed')
  assert.equal(text(42), 'Task 42 closed, every hard gate passed', 'a warning is not "every gate passed"')
  assert.equal(text(43), 'Task 43 closed, every hard gate passed', 'a gate off in this profile is not "every gate passed"')
})
