// L9 pure helpers: the agentActivity fold from turn records (with a forked child's inherited prefix), the children
// verdict, the agent-wait window, the admission and steerReleases verdicts of requests/A12.md item 2, and the person-message and
// "taken at once" readings of requests/A21.md item 11 step 1.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ADMIT_GRACE_MS, RELEASE_SLACK_MS, ROW_LAG_MS, activityAt, admittedVerdict, agentWaitBetween, childrenVerdict, inheritedFrom, isAgentWait, personMessage, releaseDue, releaseVerdict, steerReleaseVerdict, takenAtOnce, textOnly } from '../scenarios/L09-fullscreen-chat.mjs'

const start = (seq, time) => ({ type: 'turn/start', seq, time, data: {} })
const end = (seq, time, kind) => ({ type: 'turn/end', seq, time, data: { reason: { kind } } })

test('activityAt folds turn records like the host projection', () => {
  assert.equal(activityAt(null), null)
  assert.equal(activityAt([]), 'idle')
  const recs = [start(1, 100), end(2, 200, 'completed'), start(3, 300)]
  assert.equal(activityAt(recs, 50), 'idle')
  assert.equal(activityAt(recs, 150), 'running')
  assert.equal(activityAt(recs, 250), 'completed')
  assert.equal(activityAt(recs, 350), 'running')
  assert.equal(activityAt(recs), 'running')
  // seq order wins over the array order
  assert.equal(activityAt([start(3, 300), end(2, 200, 'completed'), start(1, 100)]), 'running')
  assert.equal(activityAt([start(1, 100), end(2, 200, 'aborted')]), 'interrupted')
  assert.equal(activityAt([start(1, 100), end(2, 200, 'interrupted')]), 'interrupted')
  for (const kind of ['error', 'max-tokens', 'blocked', 'something-new']) assert.equal(activityAt([start(1, 100), end(2, 200, kind)]), 'failed', kind)
  // a forked end changes nothing
  assert.equal(activityAt([start(1, 100), end(2, 200, 'forked')]), 'running')
})

test('activityAt skips a forked child inherited prefix up to its end-seed', () => {
  const seed = (seq, time) => ({ type: 'session/end-seed', seq, time, data: { inherited: true } })
  // the parent open turn/start (seq 3) was copied before the cut (seq 5): the child has not started its own turn
  const child = [start(0, 10), end(1, 20, 'completed'), start(3, 40), seed(5, 40)]
  assert.equal(inheritedFrom(child), 5)
  assert.equal(activityAt(child), 'idle')
  assert.equal(activityAt(child, 45), 'idle')
  // the synthetic forked closer after the cut folds as on the host (no change), then the child turn runs
  const own = child.concat([end(6, 40, 'forked'), start(7, 50)])
  assert.equal(activityAt(own, 45), 'idle')
  assert.equal(activityAt(own, 55), 'running')
  // an ancestor marker inside the copied prefix: the last inherited marker is the cut
  const grand = [seed(2, 5), start(3, 40), seed(4, 40), start(6, 60)]
  assert.equal(inheritedFrom(grand), 4)
  assert.equal(activityAt(grand, 50), 'idle')
  assert.equal(activityAt(grand, 70), 'running')
  // a marker without inherited true is not a cut; a session that was not forked starts at 0
  assert.equal(inheritedFrom([{ type: 'session/end-seed', seq: 9, data: {} }]), 0)
  assert.equal(inheritedFrom([start(0, 1)]), 0)
})

test('childrenVerdict: ok, interrupted, ended on their own, not exercised, unreadable', () => {
  const kid = (agentId, atSend, atAdmit) => ({ agentId, display: 'Python developer', atSend, atAdmit })
  assert.equal(childrenVerdict([kid('a', 'running', 'running'), kid('b', 'running', 'running')]).verdict, 'ok')
  const one = childrenVerdict([kid('a', 'running', 'running'), kid('b', 'running', 'completed')])
  assert.equal(one.verdict, 'ok')
  assert.match(one.detail, /1 of 2 children still running/u)
  assert.match(one.detail, /ended on their own: Python developer b=completed/u)
  const cut = childrenVerdict([kid('a', 'running', 'running'), kid('b', 'running', 'interrupted')])
  assert.equal(cut.verdict, 'fail')
  assert.match(cut.detail, /interrupted Python developer b/u)
  assert.equal(childrenVerdict([kid('a', 'running', 'completed'), kid('b', 'running', 'failed')]).verdict, 'pending')
  assert.equal(childrenVerdict([kid('a', 'running', 'running'), kid('b', 'completed', 'completed')]).verdict, 'pending')
  assert.equal(childrenVerdict([kid('a', 'running', 'running'), kid('b', null, null)]).verdict, 'pending')
  assert.equal(childrenVerdict([]).verdict, 'pending')
  assert.equal(childrenVerdict(undefined).verdict, 'pending')
})

test('releaseVerdict: one release per message', () => {
  assert.equal(releaseVerdict(0, 1).verdict, 'ok')
  assert.equal(releaseVerdict(4, 5, 0).verdict, 'ok')
  assert.equal(releaseVerdict(0, 0).verdict, 'fail')
  assert.equal(releaseVerdict(3, 5, 0).verdict, 'fail')
  assert.equal(releaseVerdict(3, 5, 1).verdict, 'ok')
  assert.equal(releaseVerdict(3, 6, 1).verdict, 'fail')
  assert.equal(releaseVerdict(null, 1).verdict, 'pending')
  assert.equal(releaseVerdict(0, null).verdict, 'pending')
})

const call = (time, name, args, callId) => ({ type: 'tool/call', time, data: { name, arguments: args, callId } })
const result = (time, callId) => ({ type: 'tool/result', time, data: { message: { toolCallId: callId } } })

test('isAgentWait follows the host rule', () => {
  assert.equal(isAgentWait('job_output', { wait: true }), true)
  assert.equal(isAgentWait('job_output', '{"wait":true,"id":"j1"}'), true)
  assert.equal(isAgentWait('job_output', { wait: false }), false)
  assert.equal(isAgentWait('job_output', {}), false)
  assert.equal(isAgentWait('workflow', { run_in_background: true }), false)
  assert.equal(isAgentWait('workflow', '{}'), true)
  assert.equal(isAgentWait('wait_agent', null), true)
  assert.equal(isAgentWait('read', { wait: true }), false)
})

test('agentWaitBetween: open, closed, no wait, background workflow, wait_agent', () => {
  assert.equal(agentWaitBetween(null, [], 0, 1), null)
  assert.equal(agentWaitBetween([], null, 0, 1), null)
  // an open job_output wait (no result yet) covers any later window
  const open = agentWaitBetween([call(100, 'job_output', '{"wait":true}', 'c1')], [], 500, 600)
  assert.equal(open.name, 'job_output')
  assert.equal(open.end, Infinity)
  // a wait closed by its own result before the send is not in the window; one closed inside it is
  assert.equal(agentWaitBetween([call(100, 'job_output', { wait: true }, 'c1')], [result(200, 'c1')], 300, 400), false)
  const inside = agentWaitBetween([call(100, 'job_output', { wait: true }, 'c1')], [result(350, 'c1')], 300, 400)
  assert.equal(inside.end, 350)
  // a wait that starts before the admission counts; one that starts after it does not
  assert.equal(agentWaitBetween([call(380, 'job_output', { wait: true }, 'c1')], [], 300, 400).start, 380)
  assert.equal(agentWaitBetween([call(450, 'job_output', { wait: true }, 'c1')], [], 300, 400), false)
  // a result of another call does not close it; a turn/end after the call does
  assert.equal(agentWaitBetween([call(100, 'job_output', { wait: true }, 'c1')], [result(200, 'c2')], 300, 400).end, Infinity)
  assert.equal(agentWaitBetween([call(100, 'job_output', { wait: true }, 'c1')], [], 300, 400, [{ type: 'turn/end', time: 250 }]), false)
  // job_output without wait, and a background workflow, are no agent waits
  assert.equal(agentWaitBetween([call(100, 'job_output', '{"id":"j1"}', 'c1')], [], 300, 400), false)
  assert.equal(agentWaitBetween([call(100, 'workflow', { run_in_background: true }, 'c1')], [], 300, 400), false)
  // a foreground workflow and wait_agent are
  assert.equal(agentWaitBetween([call(100, 'workflow', { script: 'x' }, 'c1')], [], 300, 400).name, 'workflow')
  assert.equal(agentWaitBetween([call(100, 'wait_agent', '{}', 'c1')], [result(320, 'c1')], 300, 400).name, 'wait_agent')
  // "open now": from = to
  assert.equal(agentWaitBetween([call(100, 'wait_agent', {}, 'c1')], [result(320, 'c1')], 330, 330), false)
  assert.equal(agentWaitBetween([call(100, 'wait_agent', {}, 'c1')], [], 330, 330).callId, 'c1')
})

test('steerReleaseVerdict grades the counter only when a wait was open', () => {
  const wait = { name: 'job_output', callId: 'c1', start: 100, end: Infinity }
  assert.equal(steerReleaseVerdict({ wait, rootAtSend: 'running', before: 2, after: 3 }).verdict, 'ok')
  assert.equal(steerReleaseVerdict({ wait, rootAtSend: 'running', before: 2, after: 2 }).verdict, 'fail')
  assert.equal(steerReleaseVerdict({ wait, rootAtSend: 'running', before: null, after: 2 }).verdict, 'pending')
  const idle = steerReleaseVerdict({ wait: false, rootAtSend: 'completed', before: 2, after: 2 })
  assert.equal(idle.verdict, 'pending')
  assert.match(idle.detail, /root idle at the send/u)
  const noWait = steerReleaseVerdict({ wait: false, rootAtSend: 'running', before: 2, after: 2 })
  assert.equal(noWait.verdict, 'pending')
  assert.match(noWait.detail, /never entered an agent wait/u)
  assert.equal(steerReleaseVerdict({ wait: null, rootAtSend: null, before: 2, after: 3 }).verdict, 'pending')
})

test('admittedVerdict grades the admission only when a wait was open', () => {
  const wait = { name: 'job_output', callId: 'c1', start: 100, end: Infinity }
  const ok = admittedVerdict({ wait, admitted: true, kidsDrawn: 2, secs: 12, rootAtSend: 'running' })
  assert.equal(ok.verdict, 'ok')
  assert.match(ok.detail, /12 s, 2 children drawn running; job_output wait open/u)
  assert.equal(admittedVerdict({ wait, admitted: true, kidsDrawn: 1, secs: 3 }).verdict, 'ok')
  // a wait open and the message not taken: the host should have released it at once
  const stuck = admittedVerdict({ wait, admitted: false, rootAtSend: 'running' })
  assert.equal(stuck.verdict, 'fail')
  assert.match(stuck.detail, /job_output wait open/u)
  // a wait open, taken, but no child still drawn running
  assert.equal(admittedVerdict({ wait, admitted: true, kidsDrawn: 0, secs: 3 }).verdict, 'fail')
  // no wait and not taken: the message waits for the turn end
  const late = admittedVerdict({ wait: false, admitted: false, rootAtSend: 'running' })
  assert.equal(late.verdict, 'pending')
  assert.match(late.detail, /never entered an agent wait within 180 s/u)
  // no wait and taken after the children ended on their own
  const ended = admittedVerdict({ wait: false, admitted: true, kidsDrawn: 0, secs: 200, rootAtSend: 'running' })
  assert.equal(ended.verdict, 'pending')
  assert.match(ended.detail, /never entered an agent wait before taking the message/u)
  const idle = admittedVerdict({ wait: false, admitted: true, kidsDrawn: 0, secs: 2, rootAtSend: 'completed' })
  assert.equal(idle.verdict, 'pending')
  assert.match(idle.detail, /root idle at the send/u)
  // unreadable root log
  assert.equal(admittedVerdict({ wait: null, admitted: false }).verdict, 'pending')
  assert.equal(admittedVerdict({ wait: null, admitted: true, kidsDrawn: 2, secs: 3 }).verdict, 'pending')
  assert.equal(admittedVerdict({ admitted: true, kidsDrawn: 2 }).verdict, 'pending')
})

test("admittedVerdict does not fail a wait that opened late in the 180 s poll", () => {
  const sent = 1000000
  const deadline = sent + 180000
  const lateWait = { name: 'job_output', callId: 'c2', start: deadline - 10000, end: Infinity }
  const late = admittedVerdict({ wait: lateWait, admitted: false, rootAtSend: 'running', deadline, grace: ADMIT_GRACE_MS, sentAt: sent })
  assert.equal(late.verdict, 'pending')
  assert.match(late.detail, /entered its job_output wait only 10 s before the 180 s bound/u)
  // the grace edge: a wait exactly grace before the deadline is graded, one ms later is not
  const edge = { ...lateWait, start: deadline - ADMIT_GRACE_MS }
  assert.equal(admittedVerdict({ wait: edge, admitted: false, deadline, sentAt: sent }).verdict, 'fail')
  assert.equal(admittedVerdict({ wait: { ...edge, start: edge.start + 1 }, admitted: false, deadline, sentAt: sent }).verdict, 'pending')
  // a wait open earlier (here already at the send) with the message never reaching the root: the host did not release
  const early = { name: 'job_output', callId: 'c1', start: sent - 5000, end: Infinity }
  const stuck = admittedVerdict({ wait: early, admitted: false, rootAtSend: 'running', deadline, sentAt: sent })
  assert.equal(stuck.verdict, 'fail')
  assert.match(stuck.detail, /still queued/u)
  assert.equal(admittedVerdict({ wait: early, admitted: false, deadline, sentAt: sent, reachedAt: false }).verdict, 'fail')
  // released at once (the user/message is in the root log) but the model request had not landed: pending
  const released = admittedVerdict({ wait: early, admitted: false, deadline, sentAt: sent, reachedAt: sent + 300 })
  assert.equal(released.verdict, 'pending')
  assert.match(released.detail, /released: the message reached the root 0\.3 s after the release was due/u)
  // a wait opened after the send: the release is due at the wait start
  const mid = { ...early, start: sent + 40000 }
  assert.equal(admittedVerdict({ wait: mid, admitted: false, deadline, sentAt: sent, reachedAt: sent + 41000 }).verdict, 'pending')
  // reached long after the release was due: the host held it
  const held = admittedVerdict({ wait: mid, admitted: false, deadline, sentAt: sent, reachedAt: sent + 100000 })
  assert.equal(held.verdict, 'fail')
  assert.match(held.detail, /reached the root only 60 s after the release was due/u)
  // the message record unreadable while the wait was readable: pending
  assert.equal(admittedVerdict({ wait: early, admitted: false, deadline, sentAt: sent, reachedAt: null }).verdict, 'pending')
  // without a deadline the old rule holds (any wait open and not admitted fails)
  assert.equal(admittedVerdict({ wait: lateWait, admitted: false }).verdict, 'fail')
})

test("admittedVerdict fails a taken message whose mini chat row still says Queued, before the grace and reachedAt rules", () => {
  const sent = 1000000
  const deadline = sent + 180000
  const takenAt = sent + 30000
  const iso = new Date(takenAt).toISOString()
  // a wait that opened in the grace window would be pending without the row check
  const lateWait = { name: 'job_output', callId: 'c2', start: deadline - 10000, end: Infinity }
  const inGrace = admittedVerdict({ wait: lateWait, admitted: false, rootAtSend: 'running', deadline, grace: ADMIT_GRACE_MS, sentAt: sent, takenAt, rowQueued: true })
  assert.equal(inGrace.verdict, 'fail')
  assert.equal(inGrace.detail, `the root took the message (model request at ${iso}) but its mini chat row still shows Queued`)
  // released in time (reachedAt within the slack) would be pending without the row check
  const early = { name: 'job_output', callId: 'c1', start: sent - 5000, end: Infinity }
  const reached = admittedVerdict({ wait: early, admitted: false, deadline, sentAt: sent, reachedAt: sent + 300, takenAt, rowQueued: true })
  assert.equal(reached.verdict, 'fail')
  assert.match(reached.detail, /still shows Queued/u)
  // the row not drawn at all is the same fault, named as such
  const missing = admittedVerdict({ wait: early, admitted: false, deadline, sentAt: sent, reachedAt: sent + 300, takenAt, rowQueued: true, rowDrawn: false })
  assert.equal(missing.verdict, 'fail')
  assert.match(missing.detail, /mini chat row is not drawn/u)
  // no wait open at all: still a pane fault once the root took it
  assert.equal(admittedVerdict({ wait: false, admitted: false, rootAtSend: 'running', takenAt, rowQueued: true }).verdict, 'fail')
  // without takenAt the grace and reachedAt rules apply as before
  assert.equal(admittedVerdict({ wait: lateWait, admitted: false, deadline, sentAt: sent, rowQueued: true }).verdict, 'pending')
  assert.equal(admittedVerdict({ wait: early, admitted: false, deadline, sentAt: sent, reachedAt: sent + 300, takenAt: false, rowQueued: true }).verdict, 'pending')
})

test("admittedVerdict: taken with the row clear is pending only at the 180 s bound and released in time", () => {
  const sent = 1000000
  const deadline = sent + 180000
  const takenAt = deadline - 1000
  // a taken message always has reachedAt = its user/message time (the same record consumed() read)
  const early = { name: 'job_output', callId: 'c1', start: sent - 5000, end: Infinity }
  // (a) wait open from before the send, released at once, taken in the poll's last second, row clear: pending
  const clear = admittedVerdict({ wait: early, admitted: false, deadline, sentAt: sent, reachedAt: sent + 300, takenAt, rowQueued: false })
  assert.equal(clear.verdict, 'pending')
  assert.match(clear.detail, /^taken at the 180 s bound: model request at /u)
  assert.match(clear.detail, /job_output wait open from/u)
  // (b) same wait, the message reached the root 170 s after the send: the host held it, even though it was taken
  const held = admittedVerdict({ wait: early, admitted: false, deadline, sentAt: sent, reachedAt: sent + 170000, takenAt, rowQueued: false })
  assert.equal(held.verdict, 'fail')
  assert.match(held.detail, /^taken but held: the message reached the root only 170 s after the release was due/u)
  // the release slack edge: exactly RELEASE_SLACK_MS after the due moment is in time, 1 ms later is held
  assert.equal(admittedVerdict({ wait: early, admitted: false, deadline, sentAt: sent, reachedAt: sent + RELEASE_SLACK_MS, takenAt, rowQueued: false }).verdict, 'pending')
  assert.equal(admittedVerdict({ wait: early, admitted: false, deadline, sentAt: sent, reachedAt: sent + RELEASE_SLACK_MS + 1, takenAt, rowQueued: false }).verdict, 'fail')
  // a wait opened in the grace window: the grace rule does not apply once taken; due at the wait start
  const lateWait = { name: 'job_output', callId: 'c2', start: deadline - 20000, end: Infinity }
  assert.equal(admittedVerdict({ wait: lateWait, admitted: false, deadline, sentAt: sent, reachedAt: lateWait.start + 200, takenAt, rowQueued: false }).verdict, 'pending')
  // (c) taken 30 s after the send, row clear only after the poll ended: the row stayed Queued after the take
  const lag = admittedVerdict({ wait: early, admitted: false, deadline, sentAt: sent, reachedAt: sent + 300, takenAt: sent + 30000, rowQueued: false })
  assert.equal(lag.verdict, 'fail')
  assert.equal(lag.detail, `the root took the message at ${new Date(sent + 30000).toISOString()}, 150 s before the 180 s poll ended, but its mini chat row still showed Queued until the poll ended`)
  // (d) the row lag edge: a take exactly ROW_LAG_MS before the poll end (and 1 ms later) is pending, 1 ms earlier fails
  const edge = deadline - ROW_LAG_MS
  for (const at of [edge, edge + 1]) {
    assert.equal(admittedVerdict({ wait: early, admitted: false, deadline, sentAt: sent, reachedAt: sent + 300, takenAt: at, rowQueued: false }).verdict, 'pending', `${at - deadline}`)
  }
  assert.equal(admittedVerdict({ wait: early, admitted: false, deadline, sentAt: sent, reachedAt: sent + 300, takenAt: edge - 1, rowQueued: false }).verdict, 'fail')
  // (e) no wait open, taken at the bound, row clear: pending (nothing to release); taken early with no wait: row lag
  const noWait = admittedVerdict({ wait: false, admitted: false, deadline, sentAt: sent, reachedAt: takenAt - 500, takenAt, rowQueued: false })
  assert.equal(noWait.verdict, 'pending')
  assert.match(noWait.detail, /^taken at the 180 s bound/u)
  assert.equal(admittedVerdict({ wait: false, admitted: false, deadline, sentAt: sent, reachedAt: sent + 29000, takenAt: sent + 30000, rowQueued: false }).verdict, 'fail')
  // an unreadable wait log with a take at the bound stays pending
  assert.equal(admittedVerdict({ wait: null, admitted: false, deadline, sentAt: sent, reachedAt: takenAt - 500, takenAt, rowQueued: false }).verdict, 'pending')
  // (f) taken but the row could not be read: pending with that reason
  const unread = admittedVerdict({ wait: early, admitted: false, deadline, sentAt: sent, reachedAt: sent + 300, takenAt, rowQueued: null })
  assert.equal(unread.verdict, 'pending')
  assert.match(unread.detail, /row could not be read/u)
})

test('takenAtOnce reads the admission, not a later model request', () => {
  assert.match(takenAtOnce({ before: 0, after: 1, admittedAt: undefined, since: 0, readAt: 3000 }), /released at an agent wait/u)
  assert.match(takenAtOnce({ before: 0, after: 0, admittedAt: 2500, since: 0, readAt: 3000 }), /admitted to the root 2\.5 s/u)
  assert.ok(takenAtOnce({ before: 0, after: 0, admittedAt: 4900, since: 0, readAt: 3000 }))
  assert.equal(takenAtOnce({ before: 0, after: 0, admittedAt: 9000, since: 0, readAt: 3000 }), false)
  assert.equal(takenAtOnce({ before: 0, after: 0, admittedAt: undefined, since: 0, readAt: 3000 }), false)
  assert.equal(takenAtOnce({ before: null, after: 0, admittedAt: null, since: 0, readAt: 3000 }), null)
  assert.equal(takenAtOnce({ before: 0, after: 0, admittedAt: null, since: 0, readAt: 3000 }), false)
})

test('personMessage and textOnly read the root log', () => {
  const user = (time, kind, content) => ({ type: 'user/message', time, data: { content, source: { kind } } })
  const users = [
    user(10, 'user', [{ type: 'text', text: 'Exempt service accounts' }]),
    user(20, 'runtime-context', [{ type: 'text', text: 'Exempt service accounts in a reminder' }]),
    user(30, 'user', [{ type: 'text', text: 'Exempt service accounts' }, { type: 'file', name: 'a.txt' }]),
  ]
  assert.equal(personMessage(null, 'x'), null)
  assert.equal(personMessage(users, 'missing'), false)
  assert.equal(personMessage(users, 'Exempt service accounts').time, 10)
  assert.equal(personMessage(users, 'Exempt service accounts', 15).time, 30)
  assert.equal(personMessage(users, 'in a reminder'), false)
  assert.equal(textOnly(users[0]), true)
  assert.equal(textOnly(users[2]), false)
  assert.equal(textOnly({ data: { content: [] } }), false)
})

// review A23-q-w6-r6 items 1 and 2: the admitted path judges a held release too, and every held rule takes the
// release as due at the step boundary of the wait (steer.ts admits at the next step boundary)
const stepCall = (time, name, args, callId, turn, step) => ({ type: 'tool/call', time, data: { turn, step, name, arguments: args, callId } })

test('agentWaitBetween: stepEnd is the last other tool of the wait step to return', () => {
  const wait = stepCall(100, 'job_output', { wait: true }, 'w1', 3, 2)
  const bash = stepCall(101, 'bash', { command: 'sleep 40' }, 'b1', 3, 2)
  const read = stepCall(102, 'read', { path: 'a' }, 'r1', 3, 2)
  const later = stepCall(500, 'bash', { command: 'ls' }, 'b2', 3, 3)
  const w = agentWaitBetween([wait, bash, read, later], [result(150, 'r1'), result(40100, 'b1'), result(600, 'b2')], 200, 300)
  assert.equal(w.callId, 'w1'); assert.equal(w.stepEnd, 40100)
  // one of the step calls has no result yet: Infinity
  assert.equal(agentWaitBetween([wait, bash, read], [result(150, 'r1')], 200, 300).stepEnd, Infinity)
  // the wait alone in its step, or a call without turn/step: null
  assert.equal(agentWaitBetween([wait, later], [result(600, 'b2')], 200, 300).stepEnd, null)
  assert.equal(agentWaitBetween([call(100, 'job_output', { wait: true }, 'c1')], [], 200, 300).stepEnd, null)
  // the result of the wait itself never counts as the step end
  assert.equal(agentWaitBetween([wait, read], [result(150, 'r1'), result(90000, 'w1')], 200, 300).stepEnd, 150)
})

test('releaseDue: the send, the wait start or the step end, whichever is latest', () => {
  assert.equal(releaseDue({ start: 100 }, 50), 100)
  assert.equal(releaseDue({ start: 100 }, 400), 400)
  assert.equal(releaseDue({ start: 100 }, null), 100)
  assert.equal(releaseDue({ start: 100, stepEnd: 900 }, 400), 900)
  assert.equal(releaseDue({ start: 100, stepEnd: 50 }, 400), 400)
  assert.equal(releaseDue({ start: 100, stepEnd: null }, 400), 400)
  assert.equal(releaseDue({ start: 100, stepEnd: Infinity }, 400), Infinity)
})

test('admittedVerdict, admitted with a wait open: a held admission fails before the children rule', () => {
  const sent = 1000000
  const open = { name: 'wait_agent', callId: 'c1', start: sent - 5000, end: Infinity, stepEnd: null }
  // released or counted, but admitted 100 s late while a child still runs: held
  const held = admittedVerdict({ wait: open, admitted: true, kidsDrawn: 2, secs: 101, rootAtSend: 'running', sentAt: sent, reachedAt: sent + 100000 })
  assert.equal(held.verdict, 'fail')
  assert.match(held.detail, /^held: the message reached the root only 100 s after the release was due; 101 s, 2 children drawn running; wait_agent wait open from /u)
  // within the slack: ok
  assert.equal(admittedVerdict({ wait: open, admitted: true, kidsDrawn: 2, secs: 2, sentAt: sent, reachedAt: sent + 300 }).verdict, 'ok')
  // the slack edge: exactly RELEASE_SLACK_MS is in time, 1 ms later is held
  assert.equal(admittedVerdict({ wait: open, admitted: true, kidsDrawn: 2, secs: 6, sentAt: sent, reachedAt: sent + RELEASE_SLACK_MS }).verdict, 'ok')
  assert.equal(admittedVerdict({ wait: open, admitted: true, kidsDrawn: 2, secs: 6, sentAt: sent, reachedAt: sent + RELEASE_SLACK_MS + 1 }).verdict, 'fail')
  // a wait opened after the send: due at its start
  const mid = { ...open, start: sent + 40000 }
  assert.equal(admittedVerdict({ wait: mid, admitted: true, kidsDrawn: 1, secs: 41, sentAt: sent, reachedAt: sent + 40200 }).verdict, 'ok')
  assert.equal(admittedVerdict({ wait: mid, admitted: true, kidsDrawn: 1, secs: 60, sentAt: sent, reachedAt: sent + 60000 }).verdict, 'fail')
  // held wins over the children rule; without sentAt/reachedAt the old rule holds
  assert.match(admittedVerdict({ wait: open, admitted: true, kidsDrawn: 0, secs: 101, sentAt: sent, reachedAt: sent + 100000 }).detail, /^held:/u)
  assert.equal(admittedVerdict({ wait: open, admitted: true, kidsDrawn: 2, secs: 101 }).verdict, 'ok')
})

test('held rules wait for the step boundary: a long parallel bash in the wait step moves the release', () => {
  const sent = 1000000
  const deadline = sent + 180000
  const stepped = { name: 'job_output', callId: 'w1', start: sent - 5000, end: Infinity, stepEnd: sent + 40000 }
  // admitted: reached 41 s after the send (1 s after the bash returned) is not held; 50 s is
  assert.equal(admittedVerdict({ wait: stepped, admitted: true, kidsDrawn: 2, secs: 42, sentAt: sent, reachedAt: sent + 41000 }).verdict, 'ok')
  const held = admittedVerdict({ wait: stepped, admitted: true, kidsDrawn: 2, secs: 51, sentAt: sent, reachedAt: sent + 50000 })
  assert.equal(held.verdict, 'fail')
  assert.match(held.detail, /only 10 s after the release was due/u)
  assert.match(held.detail, /its step.s other tools done at /u)
  // not admitted, reached but no model request: 41 s is released in time, 50 s is held
  assert.equal(admittedVerdict({ wait: stepped, admitted: false, deadline, sentAt: sent, reachedAt: sent + 41000 }).verdict, 'pending')
  assert.equal(admittedVerdict({ wait: stepped, admitted: false, deadline, sentAt: sent, reachedAt: sent + 50000 }).verdict, 'fail')
  // taken with the row clear at the bound: same rule
  const takenAt = deadline - 1000
  assert.equal(admittedVerdict({ wait: stepped, admitted: false, deadline, sentAt: sent, reachedAt: sent + 41000, takenAt, rowQueued: false }).verdict, 'pending')
  assert.match(admittedVerdict({ wait: stepped, admitted: false, deadline, sentAt: sent, reachedAt: sent + 50000, takenAt, rowQueued: false }).detail, /^taken but held/u)
  // a step end late in the poll gets the same grace as a late wait start
  const lateStep = { ...stepped, stepEnd: deadline - 10000 }
  const graced = admittedVerdict({ wait: lateStep, admitted: false, deadline, sentAt: sent })
  assert.equal(graced.verdict, 'pending')
  assert.match(graced.detail, /^the step of the root.s job_output wait ended only 10 s before the 180 s bound/u)
})

test('held rules are pending, never failed, while the wait step still runs another tool', () => {
  const sent = 1000000
  const deadline = sent + 180000
  const running = { name: 'job_output', callId: 'w1', start: sent - 5000, end: Infinity, stepEnd: Infinity }
  const a = admittedVerdict({ wait: running, admitted: true, kidsDrawn: 2, secs: 100, sentAt: sent, reachedAt: sent + 100000 })
  assert.equal(a.verdict, 'pending'); assert.match(a.detail, /still running other tools/u)
  // the children rule still fails on its own
  assert.equal(admittedVerdict({ wait: running, admitted: true, kidsDrawn: 0, secs: 100, sentAt: sent, reachedAt: sent + 100000 }).verdict, 'fail')
  for (const reachedAt of [undefined, false, sent + 100000]) {
    const v = admittedVerdict({ wait: running, admitted: false, deadline, sentAt: sent, reachedAt })
    assert.equal(v.verdict, 'pending', String(reachedAt)); assert.match(v.detail, /still running other tools/u)
  }
  // taken with the row clear at the bound: no held fail, pending at the bound
  assert.equal(admittedVerdict({ wait: running, admitted: false, deadline, sentAt: sent, reachedAt: sent + 100000, takenAt: deadline - 1000, rowQueued: false }).verdict, 'pending')
})
