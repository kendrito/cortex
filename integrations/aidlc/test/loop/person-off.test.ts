// A person's `/aidlc off` sticks (MASTER-PLAN A.8 "undone by /aidlc off"; live L2-av1 fix item 1):
// auto-start never promotes a root session whose newest switch is the person's off, whether the
// off came after an auto or manual start or before the first message: the runtime records the
// person's off as an activation record `{on:false, by:'user'}`. The settled `/aidlc off` command pair
// is a fallback for logs written by older builds, whose off before any start wrote no record. The
// switch is folded live and rebuilt from the stored log on resume and fork; `/aidlc on` later still works.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bandOf, scoreGeneral } from '../../src/detect/index.js'
import { AutoStart, foldSwitch, personSwitchedOff } from '../../src/host/loop/detect.js'
import type { SwitchFold } from '../../src/host/loop/detect.js'
import { personTurnedOff } from '../../src/host/loop/loop.js'
import { generalResumeJson } from '../fixtures/workspaces/general.js'
import { generalAnswer, ok } from '../host/helpers.js'
import type { Answer, FakeSession } from '../host/helpers.js'
import { asLoopAgent, cards, setupLoop } from './helpers.js'
import type { LoopAgent, LoopSetup } from './helpers.js'

const STRONG = 'Build a CSV export feature with a backend API, database migrations and tests, step by step.'
const BORDERLINE = 'Build the export feature from the requirements'
const ENTER = '{"intent":"feature","source":null,"target":null,"scope":"module","confidence":0.9}'

/** The general workspace without open approvals or kit run questions. */
function quietResume(): unknown {
  const resume = structuredClone(generalResumeJson()) as { runs: unknown[]; next: { human: string[] }; tasks: { blocking: unknown }[] }
  resume.runs = []
  resume.next.human = []
  for (const task of resume.tasks) task.blocking = null
  return resume
}
const quiet: Answer = (workspace, call, signal) => (call.kind === 'resume' ? ok('resume', JSON.stringify(quietResume()), quietResume()) : generalAnswer(workspace, call, signal))

let commandSeq = 0

/** `/aidlc on|off` as the command registry runs it: `command/run`, the handler, `command/done`. */
async function aidlc(s: LoopSetup, agent: LoopAgent, word: 'on' | 'off'): Promise<{ kind: string; text: string }> {
  commandSeq += 1
  const commandId = `cmd-${String(commandSeq)}`
  s.commit(agent.session as FakeSession, { type: 'command/run', data: { commandId, name: 'aidlc', args: ` ${word}`, source: { kind: 'user' } } })
  const result = await s.setup.runtime.activate(agent, word === 'on')
  s.commit(agent.session as FakeSession, { type: 'command/done', data: { commandId, kind: result.kind, text: result.text } })
  await s.settle()
  return result
}

async function say(s: LoopSetup, agent: LoopAgent, text: string): Promise<void> {
  s.commit(agent.session as FakeSession, { type: 'user/message', data: { content: [{ type: 'text', text }], source: { kind: 'user' } } })
  await s.settle()
}

const activations = (s: LoopSetup, id: string) =>
  s.setup.fake.appended.filter(entry => entry.session === id && entry.type === 'plugin:aidlc/activate').map(entry => entry.data as { on: boolean; by: string })

const autoPromotions = (s: LoopSetup, id: string) => activations(s, id).filter(record => record.on && record.by === 'auto').length

async function fresh(s: LoopSetup, id: string, source = 'startup'): Promise<LoopAgent> {
  const agent = asLoopAgent(s.setup.fake.makeAgent(id))
  await s.setup.runtime.agentCreated(agent, source)
  await s.settle()
  return agent
}

test('fixtures: the strong request promotes and the borderline one asks', () => {
  assert.equal(bandOf(scoreGeneral(STRONG, null, { openTasks: 0 }).points), 'enter')
  assert.equal(bandOf(scoreGeneral(BORDERLINE, null, { openTasks: 0 }).points), 'borderline')
})

test('off after a start, then a plan-like message: no promotion, no borderline call, no mention', async () => {
  const s = await setupLoop({ answer: quiet, ask: () => ENTER })
  const agent = await s.root('s1')
  assert.equal(s.setup.runtime.isActive(agent.session), true)
  const off = await aidlc(s, agent, 'off')
  assert.equal(off.kind, 'success')
  assert.equal(s.setup.runtime.isActive(agent.session), false)
  assert.deepEqual(activations(s, 's1').at(-1), { on: false, by: 'user', reason: null })
  await say(s, agent, STRONG)
  await say(s, agent, BORDERLINE)
  await say(s, agent, STRONG)
  assert.equal(s.setup.runtime.isActive(agent.session), false)
  assert.equal(autoPromotions(s, 's1'), 0)
  assert.equal(s.asked.length, 0, 'no borderline call on the session model')
  assert.equal(s.loop.autoStart.borderlineCalls, 0)
  assert.equal(cards(agent).filter(text => text.includes('/aidlc on')).length, 0, 'no mention either')
})

test('off after an auto start: the next message is not scored again (the L2 loop)', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await fresh(s, 's2')
  await say(s, agent, STRONG)
  assert.equal(autoPromotions(s, 's2'), 1, 'fixture: the first request promotes')
  assert.equal(s.setup.runtime.isActive(agent.session), true)
  await aidlc(s, agent, 'off')
  assert.equal(s.setup.runtime.isActive(agent.session), false)
  await say(s, agent, STRONG)
  assert.equal(autoPromotions(s, 's2'), 1, 'no second promotion')
  assert.equal(s.setup.runtime.isActive(agent.session), false)
})

test('off before the first message: the off is recorded and the plan request is not promoted', async () => {
  // A fresh session: its switch is known from its live events, no log read.
  const s = await setupLoop({ answer: quiet })
  const agent = await fresh(s, 's3')
  const off = await aidlc(s, agent, 'off')
  assert.equal(off.kind, 'success')
  assert.equal(off.text, 'AIDLC off for this session.')
  assert.deepEqual(activations(s, 's3'), [{ on: false, by: 'user', reason: null }])
  // A repeat in the same host start answers "already off" and writes nothing more.
  const again = await aidlc(s, agent, 'off')
  assert.equal(again.kind, 'success')
  assert.match(again.text, /already off/u)
  assert.equal(activations(s, 's3').length, 1, 'still one activation record')
  await say(s, agent, STRONG)
  await say(s, agent, 'Continue with the next part.')
  assert.equal(s.setup.runtime.isActive(agent.session), false)
  assert.equal(autoPromotions(s, 's3'), 0)
  assert.equal(s.logReads.filter(id => id === 's3').length, 0)
  // The campaign host asks the same fold (requests/A11.md item 15).
  assert.equal(await personTurnedOff(s.loop.deps.host, agent.session), true)
  // A session of unknown history (here: created as "new") reads its log once, then folds live.
  const t = await setupLoop({ answer: quiet })
  const other = await fresh(t, 's4', 'new')
  await aidlc(t, other, 'off')
  await say(t, other, STRONG)
  await say(t, other, STRONG)
  assert.equal(t.setup.runtime.isActive(other.session), false)
  assert.equal(autoPromotions(t, 's4'), 0)
  assert.equal(t.logReads.filter(id => id === 's4').length, 1, 'one log read per session')
})

test('an off without a record (a log from an older build) still sticks, live and after a resume', async () => {
  // The command pair alone, as older builds left it: no runtime.activate, no activation record.
  const s = await setupLoop({ answer: quiet })
  const agent = await fresh(s, 's10')
  s.commit(agent.session as FakeSession, { type: 'command/run', data: { commandId: 'old-1', name: 'aidlc', args: ' off', source: { kind: 'user' } } })
  s.commit(agent.session as FakeSession, { type: 'command/done', data: { commandId: 'old-1', kind: 'success', text: 'AIDLC is already off for this session.' } })
  await s.settle()
  assert.equal(activations(s, 's10').length, 0, 'fixture: no activation record')
  await say(s, agent, STRONG)
  assert.equal(s.setup.runtime.isActive(agent.session), false)
  assert.equal(autoPromotions(s, 's10'), 0)
  assert.equal(s.logReads.filter(id => id === 's10').length, 0, 'folded live, no log read')
  // The agent goes and the session is resumed: the switch is rebuilt from the stored command pair.
  s.loop.onAgentDisposed(agent)
  assert.equal(s.loop.autoStart.personOffNow('s10'), false, 'fixture: nothing kept in memory')
  const resumed = asLoopAgent(s.setup.fake.makeAgent('s10'))
  ;(resumed as unknown as { session: unknown }).session = agent.session
  await s.setup.runtime.agentCreated(resumed, 'resume')
  await s.settle()
  await say(s, resumed, STRONG)
  await say(s, resumed, STRONG)
  assert.equal(s.setup.runtime.isActive(resumed.session), false)
  assert.equal(autoPromotions(s, 's10'), 0)
  assert.equal(activations(s, 's10').length, 0)
  assert.equal(s.logReads.filter(id => id === 's10').length, 1, 'the log is read once')
})

test('a failed /aidlc off does not suppress, and /aidlc on later still works', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await fresh(s, 's5')
  await aidlc(s, agent, 'off')
  assert.equal(s.loop.autoStart.personOffNow('s5'), true)
  const on = await aidlc(s, agent, 'on')
  assert.equal(on.kind, 'success', on.text)
  assert.equal(s.setup.runtime.isActive(agent.session), true)
  assert.deepEqual(activations(s, 's5').at(-1), { on: true, by: 'user', reason: null })
  assert.equal(s.loop.autoStart.personOffNow('s5'), false)
  // Off again, then on again: each switch is the person's newest word.
  await aidlc(s, agent, 'off')
  await say(s, agent, STRONG)
  assert.equal(s.setup.runtime.isActive(agent.session), false)
  await aidlc(s, agent, 'on')
  assert.equal(s.setup.runtime.isActive(agent.session), true)
  assert.equal(autoPromotions(s, 's5'), 0)
  // A command that settles with an error leaves the switch where it was.
  const t = await setupLoop({ answer: quiet })
  const other = await fresh(t, 's6')
  t.commit(other.session as FakeSession, { type: 'command/run', data: { commandId: 'bad-1', name: 'aidlc', args: 'off', source: { kind: 'user' } } })
  t.commit(other.session as FakeSession, { type: 'command/done', data: { commandId: 'bad-1', kind: 'error', text: 'refused' } })
  await t.settle()
  assert.equal(t.loop.autoStart.personOffNow('s6'), false)
  await say(t, other, STRONG)
  assert.equal(autoPromotions(t, 's6'), 1, 'auto-start still works without an off')
})

test('resume: the off is rebuilt from the stored log after the agent went away', async () => {
  const s = await setupLoop({ answer: quiet })
  const agent = await s.root('s7')
  await aidlc(s, agent, 'off')
  // The agent goes (a restart or a closed tab): the loop forgets the session.
  s.loop.onAgentDisposed(agent)
  assert.equal(s.loop.autoStart.personOffNow('s7'), false, 'fixture: nothing kept in memory')
  const again = asLoopAgent(s.setup.fake.makeAgent('s7'))
  ;(again as unknown as { session: unknown }).session = agent.session
  await s.setup.runtime.agentCreated(again, 'resume')
  await s.settle()
  const before = s.logReads.length
  await say(s, again, STRONG)
  await say(s, again, STRONG)
  assert.equal(s.setup.runtime.isActive(again.session), false)
  assert.equal(autoPromotions(s, 's7'), 0)
  assert.equal(s.logReads.length - before, 1, 'the log is read once')
})

test('fork: a fork of a session the person switched off stays off (its log carries the parent history)', async () => {
  const s = await setupLoop({ answer: quiet })
  const parent = await fresh(s, 's8')
  await aidlc(s, parent, 'off')
  const fork = asLoopAgent(s.setup.fake.makeAgent('s9'))
  const forkSession = fork.session as FakeSession
  ;(forkSession.header as { isSeeded?: boolean }).isSeeded = true
  forkSession.events.push(...structuredClone((parent.session as FakeSession).events))
  forkSession.seq = forkSession.events.length
  // Even with a "startup" source, a seeded session is read from its log.
  await s.setup.runtime.agentCreated(fork, 'startup')
  await s.settle()
  await say(s, fork, STRONG)
  assert.equal(s.setup.runtime.isActive(fork.session), false)
  assert.equal(autoPromotions(s, 's9'), 0)
  assert.equal(s.logReads.filter(id => id === 's9').length, 1)
  // The parent itself was never promoted either.
  await say(s, parent, STRONG)
  assert.equal(autoPromotions(s, 's8'), 0)
})

test('personSwitchedOff: the newest switch decides; only the person off counts', () => {
  const act = (on: boolean, by: string, ignorable = true) => ({ type: 'plugin:aidlc/activate', data: { on, by, reason: null }, ignorable })
  const run = (commandId: string, args: string, name = 'aidlc') => ({ type: 'command/run', data: { commandId, name, args, source: { kind: 'user' } } })
  const done = (commandId: string, kind = 'success') => ({ type: 'command/done', data: { commandId, kind, text: '' } })
  assert.equal(personSwitchedOff([]), false)
  assert.equal(personSwitchedOff([act(true, 'auto'), act(false, 'user')]), true)
  assert.equal(personSwitchedOff([act(false, 'user'), act(true, 'user')]), false)
  assert.equal(personSwitchedOff([act(false, 'user'), act(true, 'auto')]), false)
  assert.equal(personSwitchedOff([act(false, 'auto')]), false, 'an off not made by the person')
  assert.equal(personSwitchedOff([act(false, 'user', false)]), false, 'a record that is not ignorable is not a record')
  assert.equal(personSwitchedOff([{ type: 'plugin:aidlc/activate', data: { on: 'no', by: 'user' }, ignorable: true }]), false)
  assert.equal(personSwitchedOff([run('c1', ' off'), done('c1')]), true, 'already off: the command alone')
  assert.equal(personSwitchedOff([run('c1', ' OFF '), done('c1')]), true)
  assert.equal(personSwitchedOff([run('c1', 'off'), done('c1', 'error')]), false)
  assert.equal(personSwitchedOff([run('c1', 'off')]), false, 'not settled yet')
  assert.equal(personSwitchedOff([run('c1', 'off'), done('c2')]), false, 'another command settled')
  assert.equal(personSwitchedOff([run('c1', 'status'), done('c1')]), false)
  assert.equal(personSwitchedOff([run('c1', 'off', 'goal'), done('c1')]), false)
  assert.equal(personSwitchedOff([run('c1', 'off'), done('c1'), run('c2', 'on'), done('c2')]), false)
  assert.equal(personSwitchedOff([run(7 as unknown as string, 'off'), done(7 as unknown as string)]), true, 'numeric ids pair as text')
  assert.equal(personSwitchedOff([null, 3, 'x', { type: 'user/message' }]), false)
  // The pairing list stays bounded.
  const state: SwitchFold = { off: false, pending: new Map() }
  for (let i = 0; i < 100; i++) foldSwitch(state, run(`c${String(i)}`, 'off'))
  assert.ok(state.pending.size <= 16)
  assert.equal(foldSwitch(state, done('c99')), true)
  assert.equal(state.off, true)
})

test('events committed while the log is read are folded on top of it', async () => {
  const pending: { resolve: (events: readonly unknown[] | null) => void }[] = []
  const start = new AutoStart({
    host: null as never, ask: null, summarize: null, now: () => 0,
    events: () => new Promise(resolve => { pending.push({ resolve }) }),
  })
  const session = { id: 'r1', header: { id: 'r1' } }
  // The log holds an older off; the person turns AIDLC on while it is being read.
  const first = start.personOff(session)
  assert.equal(start.personOff(session), first, 'one read at a time')
  start.observe('r1', { type: 'plugin:aidlc/activate', data: { on: true, by: 'user', reason: null }, ignorable: true })
  pending.shift()!.resolve([{ type: 'plugin:aidlc/activate', data: { on: false, by: 'user', reason: null }, ignorable: true }])
  assert.equal(await first, false)
  // Known from then on: no second read.
  assert.equal(await start.personOff(session), false)
  assert.equal(pending.length, 0)
  // An `/aidlc off` that settles during the read, whether or not the log already has it.
  for (const logHasIt of [false, true]) {
    const id = `r${logHasIt ? '3' : '2'}`
    const other = { id, header: { id } }
    const reading = start.personOff(other)
    const runEvent = { type: 'command/run', data: { commandId: 'k1', name: 'aidlc', args: 'off', source: { kind: 'user' } } }
    const doneEvent = { type: 'command/done', data: { commandId: 'k1', kind: 'success', text: 'AIDLC is already off for this session.' } }
    start.observe(id, runEvent)
    start.observe(id, doneEvent)
    pending.shift()!.resolve(logHasIt ? [runEvent, doneEvent] : [])
    assert.equal(await reading, true, `log has it: ${String(logHasIt)}`)
  }
  // An unreadable log keeps the live value and is not read again.
  const lost = { id: 'r4', header: { id: 'r4' } }
  const reading = start.personOff(lost)
  pending.shift()!.resolve(null)
  assert.equal(await reading, false)
  assert.equal(await start.personOff(lost), false)
  assert.equal(pending.length, 0)
  // Dropped with its agent: read again next time.
  start.drop('r1')
  const reread = start.personOff(session)
  assert.equal(pending.length, 1)
  pending.shift()!.resolve([{ type: 'plugin:aidlc/activate', data: { on: false, by: 'user', reason: null }, ignorable: true }])
  assert.equal(await reread, true)
})
