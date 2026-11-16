import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CHAT_COPY, CHAT_WINDOW, chatView, Player } from '../../src/pane/dev/index.js'

const FIRST = "I'll run this as an AIDLC project: requirements first, then a design for you to approve, then a planned set of tasks with gates."
const READY = 'The design is ready. It is waiting for your approval in the AIDLC pane; nothing is built before that.'

test('the fixed strings are the mockup mini chat copy', () => {
  assert.equal(CHAT_COPY.placeholder, 'Message the orchestrator')
  assert.equal(CHAT_COPY.hint, "Goes to this session's main agent.")
  assert.equal(CHAT_COPY.jump, 'Jump to latest')
  assert.equal(CHAT_COPY.queued, 'Queued')
  assert.equal(CHAT_COPY.who, 'Orchestrator')
  assert.equal(CHAT_COPY.log, 'Conversation with the orchestrator')
  assert.equal(CHAT_COPY.collapse, 'Collapse the chat'); assert.equal(CHAT_COPY.expand, 'Expand the chat')
  assert.equal(CHAT_WINDOW, 8)
})

test('at the design approval: tool row, the two orchestrator lines, waiting for you', () => {
  const p = new Player(); p.start('general'); p.fastForward(10, true)
  const v = chatView(p)!
  assert.equal(v.status, 'waiting for you'); assert.equal(v.orb, 'waiting'); assert.equal(v.last, READY)
  assert.deepEqual(v.items.map(i => i.kind), ['tool', 'assistant', 'assistant'])
  assert.deepEqual(v.items[0], { kind: 'tool', key: 'tool:aidlc_status', name: 'aidlc_status', summary: '', status: 'ok' })
  assert.deepEqual(v.items.slice(1).map(i => i.kind === 'assistant' ? [i.text, i.old, i.streaming] : null), [[FIRST, true, false], [READY, false, false]])
  assert.equal(chatView(p, { approvalRow: true })!.items.at(-1)!.kind, 'approval', 'the optional A.7 approval row')
})

test('a new orchestrator line streams with a caret, then completes', () => {
  const p = new Player(); p.start('general')
  p.applyStep()
  let v = chatView(p)!; const last = v.items.at(-1)!
  assert.ok(last.kind === 'assistant' && last.streaming && last.text === '' && last.full === FIRST)
  let guard = 0; while (p.streamTick() && guard++ < 1000) { /* 28 ms ticks */ }
  v = chatView(p)!; const done = v.items.at(-1)!
  assert.ok(done.kind === 'assistant' && !done.streaming && done.text === FIRST)
  assert.equal(guard, Math.ceil(FIRST.length / 3) - 1, 'three characters per tick at speed 1')
})

test('a message sent while the orchestrator works is queued, then answered', () => {
  const p = new Player(); p.start('general'); p.fastForward(24)
  const sent = p.sendChat('Use UTC everywhere')!
  assert.equal(sent.queued, true); assert.equal(sent.delayMs, 2200)
  let you = chatView(p)!.items.find(i => i.kind === 'user')!
  assert.ok(you.kind === 'user' && you.queued && you.text === 'Use UTC everywhere')
  sent.deliver()
  you = chatView(p)!.items.find(i => i.kind === 'user')!
  assert.ok(you.kind === 'user' && !you.queued)
  const reply = chatView(p)!.items.at(-1)!
  assert.ok(reply.kind === 'assistant' && reply.full === 'Noted. I will apply that to the next task I dispatch and record it under Deviations in the task file.')
  const stop = p.sendChat('please pause')!; stop.deliver()
  const r2 = chatView(p)!.items.at(-1)!
  assert.ok(r2.kind === 'assistant' && r2.full === 'Pausing after the agents in flight finish. Nothing new will start until you say continue.')
  assert.equal(p.sendChat('   '), null, 'an empty message sends nothing')
})

test('the chat keeps the last eight messages; finished runs are idle; the question is answered from the chat', () => {
  const fin = new Player(); fin.start('finished')
  const v = chatView(fin)!
  assert.equal(v.status, 'idle'); assert.equal(v.orb, 'done')
  assert.ok(v.items.length <= CHAT_WINDOW + 1)
  assert.equal(v.last, 'All six tasks are closed and every hard gate passed. REQ-008 still needs a recorded test result; the export stays behind invoice_export_v2 until you turn it on.')
  const q = new Player(); q.start('question')
  assert.equal(chatView(q)!.status, 'waiting for you')
  const sent = q.sendChat('Yes, exempt them')!
  assert.equal(sent.queued, false); sent.deliver()
  assert.equal(chatView(q)!.last, 'Thanks. Task 44 will exempt internal service accounts and log their exports.')
  const pz = new Player(); pz.start('paused')
  assert.equal(chatView(pz)!.status, 'paused'); assert.equal(chatView(pz)!.orb, 'paused')
})

test("startUnread: only when asked, absent otherwise (requests/A21.md item 29)", () => {
  const p = new Player(); p.start('general'); p.fastForward(27, true)
  assert.equal('startUnread' in chatView(p)!, false, 'absent by default, so the view is the mockup shape')
  assert.equal('startUnread' in chatView(p, { startUnread: false })!, false)
  const v = chatView(p, { startUnread: true })!
  assert.equal(v.startUnread, true)
  const rest = { ...v }; delete rest.startUnread
  assert.deepEqual(rest, chatView(p), 'nothing else changes')
})
