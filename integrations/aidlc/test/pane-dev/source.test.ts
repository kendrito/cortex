import { test } from 'node:test'
import assert from 'node:assert/strict'
import { validatePaneInput, validateSetupPlan, validateTaskDetail, validateUnitEvidence, validateRequirementDetail } from '../../src/contract/index.js'
import { ACTIVITY_THROTTLE_MS, chipState, createDevActions, DEV_SESSION_ID, DevSource, parseParams, SECOND_SESSION } from '../../src/pane/dev/index.js'
import { FakeTimers, problems } from './helpers.js'

function make(query: string) {
  const timers = new FakeTimers()
  const src = new DevSource({ params: parseParams(query), timers })
  let notes = 0; src.subscribe(() => { notes++ })
  return { timers, src, notes: () => notes }
}

test('plays at the mockup delays: first step after 500 ms, then each step after its seconds / speed', () => {
  const { timers, src } = make('scn=general&speed=2')
  assert.equal(src.player.run!.step, 0)
  timers.advance(249); assert.equal(src.player.run!.step, 0)
  timers.advance(1); assert.equal(src.player.run!.step, 1)
  timers.advance(1.2 * 1000 / 2 - 1); assert.equal(src.player.run!.step, 1, 'step 2 waits for step 1 seconds (1.2 s) / speed')
  timers.advance(1); assert.equal(src.player.run!.step, 2)
  assert.deepEqual(problems(validatePaneInput(src.get())), [])
})

test('one notification per step, none per streaming tick; identity kept for untouched blocks', () => {
  const { timers, src, notes } = make('scn=general&at=20')
  const before = src.get(); const n0 = notes()
  timers.advance(1200)   // the boot resumes 1200 ms after a fast-forward
  assert.equal(src.player.run!.step, 21)
  assert.ok(notes() - n0 >= 1 && notes() - n0 <= 2, 'a step notifies once (plus at most one throttled activity refresh)')
  const after = src.get()
  assert.notEqual(after.snapshot, before.snapshot)
  assert.equal(after.snapshot!.requirements, before.snapshot!.requirements, 'requirements did not change: same object')
  assert.equal(after.snapshot!.config, before.snapshot!.config)
  const t46a = before.snapshot!.tasks!.find(t => t.id === 46); const t46b = after.snapshot!.tasks!.find(t => t.id === 46)
  assert.equal(t46a, t46b, 'an untouched task keeps its identity')
  // a streaming message ticks every 28 ms and only the chat hears it
  let chatNotes = 0; src.subscribeChat(() => { chatNotes++ })
  src.sendChat('Keep the v1 exporter for a week'); const n1 = notes()
  timers.advance(2200 + 28 * 20)
  assert.ok(chatNotes > 5, 'the chat streams'); assert.ok(notes() - n1 <= 3, 'the pane is not notified per streaming tick')
})

test('approval: holds at=10 without auto-approve; plays into it with a 7 s auto-approve; the person approves in 700 ms', async () => {
  const held = make('scn=general&at=10')
  assert.equal(held.src.player.waiting, true)
  assert.ok(!held.src.pending().includes('step') && !held.src.pending().includes('auto'), 'the boot holds at the approval: no step and no auto-approve timer')
  assert.equal(held.src.get().snapshot!.now!.kind, 'approval')

  const live = make('scn=general&at=9')
  live.timers.advance(1200)
  assert.equal(live.src.player.waiting, true); assert.ok(live.src.pending().includes('auto'))
  live.timers.advance(7000)
  assert.equal(live.src.player.waiting, false)
  assert.equal(live.src.player.run!.chat.at(-1)!.text, 'Thanks. Planning starts now.')

  const manual = make('scn=general&at=10')
  const actions = createDevActions(manual.src)
  const approval = manual.src.get().snapshot!.approvals[0]!
  const pending = actions.approve(approval)
  assert.equal(manual.src.inFlight, true)
  const again = await actions.approve(approval)
  assert.equal(again.ok, false, 'a double submit is refused')
  manual.timers.advance(700)
  const res = await pending
  assert.equal(res.ok, true); assert.ok(res.ok && res.rev >= manual.src.get().snapshot!.rev - 1)
  assert.equal(manual.src.player.waiting, false)
})

test('request changes inserts the revision and asks again', () => {
  const { timers, src } = make('scn=general&at=10')
  const res = src.requestChanges('Add Status lines')
  assert.equal(res.ok, true)
  assert.equal(src.player.run!.chat.at(-1)!.text, 'Add Status lines')
  timers.advance(700 + 1200 + 1500 + 1000 + 10)
  assert.equal(src.player.waiting, true)
  assert.equal(src.get().snapshot!.now!.title, 'The revised design is ready for your approval')
})

test('the demo loops 9 s after the last step; stop campaign halts with no timer left', () => {
  const { timers, src } = make('scn=general&at=200&speed=4')
  assert.equal(src.player.atEnd, true)
  timers.advance(1200 / 4)
  assert.ok(src.pending().includes('loop'))
  timers.advance(9000 / 4)
  assert.equal(src.player.run!.step, 0, 'a fresh run')

  const t = make('scn=translation&at=20')
  const res = t.src.stopCampaign()
  assert.equal(res.ok, true)
  assert.deepEqual(t.src.pending(), [])
  t.timers.advance(60_000)
  assert.equal(t.src.get().snapshot!.campaign!.stage, 'cancelled')
})

test('a queued chat message still gets its reply after Stop campaign, but never lands in a new run', () => {
  const NOTED = 'Noted. I will apply that'
  const t = make('scn=translation&at=20')
  const sent = t.src.sendChat('Use UTC')
  assert.deepEqual(sent, { queued: true }, 'the orchestrator is working: the message is queued')
  const res = t.src.stopCampaign(); assert.equal(res.ok, true)
  t.timers.advance(2200)
  t.timers.advance(28 * 60)   // the reply streams in
  const chat = t.src.player.run!.chat
  const mine = chat.find(m => m.who === 'you' && m.text === 'Use UTC')
  assert.ok(mine !== undefined); assert.equal(mine.queued, false, 'no longer queued after the stop')
  assert.ok(chat.some(m => m.who === 'orch' && m.text.startsWith(NOTED)), 'the orchestrator reply arrives')
  const item = t.src.getChat()!.items.find(i => i.kind === 'user' && i.text === 'Use UTC')
  assert.ok(item !== undefined && item.kind === 'user' && !item.queued, 'the chat view shows it delivered')
  assert.equal(t.src.get().snapshot!.campaign!.stage, 'cancelled')
  for (const slot of ['step', 'auto', 'loop', 'approve']) assert.ok(!t.src.pending().includes(slot), `no ${slot} timer after the stop`)

  const n = make('scn=translation&at=20')
  assert.deepEqual(n.src.sendChat('Use UTC'), { queued: true })
  n.src.start('translation')
  n.timers.advance(2200 + 28 * 60)
  const fresh = n.src.player.run!.chat
  assert.ok(!fresh.some(m => m.text === 'Use UTC'), 'the old message is not in the new run')
  assert.ok(!fresh.some(m => m.who === 'orch' && m.text.startsWith(NOTED)), 'the old reply is not delivered into the new run')
})

test('activity text changes at most once per 250 ms per agent', () => {
  // speed 0.5: the boot resumes after 2.4 s with step 6 (the planner starts) and step 7 is 2.2 s later, so only the direct changes below touch its text
  const { timers, src, notes } = make('scn=general&at=5&speed=0.5')
  timers.advance(1200 / 0.5)
  assert.equal(src.player.run!.step, 6)
  const p1 = () => src.get().tree!.children.find(c => c.id === 'p1')?.activity?.text
  const refresh = () => { (src as unknown as { refresh(): void }).refresh() }
  assert.equal(p1(), 'Drafting HLD: streaming export pipeline')
  const a = src.player.run!.agents.find(x => x.id === 'p1')!
  timers.advance(ACTIVITY_THROTTLE_MS + 50)   // more than 250 ms since the last shown change
  a.activity = 'first'; refresh()
  assert.equal(p1(), 'first', 'outside the window a change shows at once')
  timers.advance(10); a.activity = 'second'; refresh()
  assert.equal(p1(), 'first', 'inside the window the change is held')
  assert.ok(src.pending().includes('shown'), 'one timer for the end of the window')
  const n0 = notes()
  timers.advance(ACTIVITY_THROTTLE_MS)
  assert.equal(p1(), 'second', 'the held text shows when the window ends')
  assert.equal(notes(), n0 + 1, 'exactly one notification for it')
})

test('a hidden host gets one notification on return, not one per change', () => {
  const { timers, src, notes } = make('scn=general&at=20&speed=4')
  src.setHost({ visible: false }); const n0 = notes()
  timers.advance(5000)
  assert.equal(notes(), n0, 'nothing while hidden'); assert.equal(src.holding, true)
  src.setHost({ visible: true })
  assert.equal(notes(), n0 + 1)
})

test('the source folds: t1 leaves the tree exactly when the fold timer fires (the mock sets gone), and stays counted', () => {
  const { timers, src } = make('scn=general&at=24')
  const t1 = () => src.get().tree!.children.find(c => c.id === 't1')
  const t1Live = () => src.get().snapshot!.team.live.some(t => t.agentId === 't1')
  assert.equal(t1()?.status, 'completed', 't1 finished on step 24 and lingers'); assert.equal(t1Live(), true)
  assert.ok(src.pending().includes('fold'))
  // the mockup folds 6 s / speed of wall time after the finish, whatever the run clock does (the boot pause included)
  timers.advance(6000)
  assert.notEqual(src.player.run!.agents.find(a => a.id === 't1')!.gone, true)
  assert.equal(t1()?.status, 'completed', 'still lingering 1 ms before the fold')
  timers.advance(1)
  const a = src.player.run!.agents.find(x => x.id === 't1')!
  assert.equal(a.gone, true); assert.equal(a.counted, true, 'the mockup counts it on Task 42')
  assert.equal(t1(), undefined, 'out of the tree at the fold: the pane (non-finite linger) folds it now')
  assert.equal(t1Live(), false, 'no longer a live tag')
  const seg = src.get().snapshot!.team.history.filter(h => h.agentId === 't1').at(-1)!
  assert.deepEqual([seg.station, seg.outcome], ['task:42', 'done'], 'its newest segment stays, so the pane counts it in "1 done"')
  assert.deepEqual(problems(validatePaneInput(src.get())), [])
})

test('the actions stub answers every lazy route with contract-valid payloads', async () => {
  const g = make('scn=general&at=31'); const actions = createDevActions(g.src)
  assert.deepEqual(problems(validateTaskDetail(await actions.fetchTask(43))), [])
  assert.deepEqual(problems(validateTaskDetail(await actions.fetchTask(999))), [])
  assert.deepEqual(problems(validateRequirementDetail(await actions.fetchRequirement('REQ-001'))), [])
  const preview = await actions.setup(true)
  assert.deepEqual(problems(validateSetupPlan(preview)), [])
  assert.ok('count' in preview && preview.count === 248, 'aidlc/ 231 files, docs/ 17 files')
  assert.match(await actions.fetchDoc('docs/design/hld/export-pipeline.md'), /export-pipeline\.md/u)
  const t = make('scn=translation&at=30'); const ta = createDevActions(t.src)
  const unit = t.src.get().snapshot!.campaign!.active[0]!
  assert.deepEqual(problems(validateUnitEvidence(await ta.fetchUnit(unit.id))), [])
  const stopped = await ta.stopCampaign(); assert.equal(stopped.ok, true)
  const resumed = make('scn=paused'); const ra = createDevActions(resumed.src)
  await ra.resumeRun(); assert.equal(resumed.src.player.scenario, 'general')
})

test('an approval in flight is settled when the run changes: a scenario switch or Stop campaign', async () => {
  const g = make('scn=general&at=10'); const ga = createDevActions(g.src)
  const pending = ga.approve(g.src.get().snapshot!.approvals[0]!)
  assert.equal(g.src.inFlight, true)
  g.timers.advance(300); g.src.start('translation')
  const res = await pending
  assert.equal(res.ok, false); assert.ok(!res.ok && res.code === 'cancelled')
  assert.equal(g.src.inFlight, false)
  assert.ok(!g.src.pending().includes('approve'))
  g.timers.advance(1000)
  assert.equal(g.src.player.scenario, 'translation'); assert.equal(g.src.player.run!.step, 1, 'only the new run plays')

  const t = make('scn=translation&at=8'); const ta = createDevActions(t.src)
  assert.equal(t.src.player.waiting, true)
  const p2 = ta.approve(t.src.get().snapshot!.approvals[0]!)
  t.timers.advance(200)
  const stopped = await ta.stopCampaign(); assert.equal(stopped.ok, true)
  const r2 = await p2
  assert.equal(r2.ok, false); assert.ok(!r2.ok && r2.code === 'cancelled')
  assert.equal(t.src.inFlight, false, 'not stuck in flight after the stop')
  assert.ok(!t.src.pending().includes('approve') && !t.src.pending().includes('step'))
  t.timers.advance(5000)
  assert.ok(!t.src.player.run!.chat.some(m => m.text === 'Thanks. Planning starts now.'), 'the cancelled approval never lands')
  assert.equal(t.src.get().snapshot!.campaign!.stage, 'cancelled')
})

test('retry the kit and set up resolve when the scenario changes during their delay, and do not restart general', async () => {
  const k = make('scn=kit'); const ka = createDevActions(k.src)
  const retry = ka.retryKit()
  k.timers.advance(500); k.src.start('translation')
  const rr = await retry
  assert.equal(rr.ok, false)
  assert.equal(k.src.player.scenario, 'translation')
  k.timers.advance(2000); assert.equal(k.src.player.scenario, 'translation', 'the retry did not start general')

  const n = make('scn=notinit'); const na = createDevActions(n.src)
  const setup = na.setup(false)
  n.timers.advance(300); n.src.start('translation')
  const sr = await setup
  assert.ok('ok' in sr && !sr.ok)
  assert.equal(n.src.player.scenario, 'translation')

  const k2 = make('scn=kit'); const k2a = createDevActions(k2.src)
  const retry2 = k2a.retryKit()
  k2.timers.advance(1200)
  assert.equal((await retry2).ok, true); assert.equal(k2.src.player.scenario, 'general', 'left alone, the retry starts the run again')
})

test('request changes is refused while an approval is being sent; the approval then lands once', async () => {
  const { timers, src } = make('scn=general&at=10'); const actions = createDevActions(src)
  const approval = src.get().snapshot!.approvals[0]!
  const pending = actions.approve(approval)
  const rc = await actions.requestChanges(approval, 'Add Status lines')
  assert.equal(rc.ok, false); assert.ok(!rc.ok && rc.code === 'in-flight')
  assert.equal(src.player.waiting, true, 'the gate stays open until the approval lands')
  timers.advance(700)
  const res = await pending
  assert.equal(res.ok, true); assert.equal(src.player.waiting, false)
  assert.ok(!src.player.run!.chat.some(m => m.text === 'Add Status lines'), 'no revision was inserted')
  assert.equal(src.player.run!.chat.at(-1)!.text, 'Thanks. Planning starts now.')

  // the gate closed by another path while the approval was in flight: the approval reports it and schedules nothing
  const other = make('scn=general&at=10')
  const p2 = other.src.approve()
  other.src.player.waiting = false
  other.timers.advance(700)
  const r2 = await p2
  assert.equal(r2.ok, false); assert.ok(!other.src.pending().includes('step'))
})

test('loading: the failed load notifies once after 4 s and the dock chip says Kit problem', () => {
  const { timers, src, notes } = make('scn=loading')
  assert.deepEqual(chipState(src.player), ['run', 'Starting'])
  const n0 = notes()
  timers.advance(3999); assert.equal(notes(), n0)
  timers.advance(1)
  assert.equal(notes(), n0 + 1, 'exactly one notification')
  assert.deepEqual(chipState(src.player), ['bad', 'Kit problem'])
  assert.equal(src.get().snapshot, null)
  assert.deepEqual(problems(validatePaneInput(src.get())), [])
})

test('endurance (D.1 long run): one run object for the whole probe; new agent ids keep coming, about 400 live, 2,000 events, bounded timers and state', () => {
  const { timers, src } = make('scn=general&endurance=1&speed=60&crowd=400&tasks=14&mode=full')
  assert.equal(src.player.opts.speed, 60); assert.equal(src.player.opts.crowd, 400)
  const run = src.player.run!
  const shown = (src as unknown as { shown: Map<string, unknown> }).shown
  let maxTimers = 0; let checkedPeak = false; let looped = false
  const check = (label: string): void => {
    assert.equal(src.player.run, run, `${label}: the same run object (no demo loop restart)`)
    assert.equal(run.finished, false, `${label}: the run never ends while the tail plays`)
    maxTimers = Math.max(maxTimers, timers.size)
    if (src.pending().includes('loop')) looped = true
    assert.ok(src.stats.liveAgents <= 400 + 20, `${label}: live agents stay bounded (${String(src.stats.liveAgents)})`)
    if (src.player.tail !== null) {
      assert.ok(run.agents.length <= 400 + 40, `${label}: folded agents are dropped from the run (${String(run.agents.length)})`)
      assert.ok(run.segs.length <= run.agents.length + 10 && run.links.length <= run.agents.length + 10, `${label}: segments and links go with their agents`)
    }
    assert.ok(shown.size <= run.agents.length, `${label}: the activity throttle keeps no entry for a dropped agent (${String(shown.size)})`)
    assert.ok(run.log.length <= 60, `${label}: the log keeps the newest 60 events, as the mockup does`)
    if (!checkedPeak && src.stats.liveAgents >= 400) {
      checkedPeak = true
      const input = src.get()
      assert.deepEqual(problems(validatePaneInput(input)), [], 'the input at 400 live agents validates (team caps applied)')
      assert.ok(input.tree!.children.length >= 400, 'every live agent is in the tree')
    }
  }
  let guard = 0
  while ((src.stats.events < 2000 || src.stats.distinctAgents < 2000) && guard++ < 200) { timers.advance(500); check(`t=${String(timers.t)}`) }
  assert.ok(guard < 200, `2,000 events and 2,000 distinct agents reached (${String(src.stats.events)}, ${String(src.stats.distinctAgents)})`)
  assert.ok(src.player.tail !== null && src.stats.tailTicks > 100, 'the script played once, then the tail took over')
  assert.ok(src.player.idx === src.player.script.length - 1, 'the final step (run complete) is held while the tail plays')
  // the middle: the live ids now must all be replaced by newer ones a little later
  const midSeq = src.player.tail!.seq
  const midIds = new Set(run.agents.filter(a => a.gone !== true).map(a => a.id))
  for (let i = 0; i < 12; i++) { timers.advance(500); check(`after t=${String(timers.t)}`) }
  assert.ok(src.player.tail!.seq > midSeq + 50, 'agent ids keep growing')
  assert.ok(run.agents.every(a => !midIds.has(a.id)), 'every agent live at the middle has finished and been dropped; none of its ids came back')
  assert.equal(new Set(run.agents.map(a => a.id)).size, run.agents.length, 'ids are never reused')
  assert.ok(src.stats.liveAgents >= 360, `about 400 live (${String(src.stats.liveAgents)})`)
  assert.equal(src.stats.runs, 1, 'one run for the whole probe')
  assert.ok(run.logSeq >= 2000 && run.agentSeq >= 2000, `the events and agents are this run's (${String(run.logSeq)}, ${String(run.agentSeq)})`)
  assert.ok(checkedPeak && src.stats.peakAgents >= 400, `400 agents at the peak (${String(src.stats.peakAgents)})`)
  assert.ok(src.stats.scriptSeconds > 400, 'script time counts the tail')
  assert.equal(looped, false, 'no demo loop is ever scheduled')
  assert.ok(maxTimers <= 9, `at most one timer per slot, nothing piles up (${String(maxTimers)})`)
  assert.deepEqual(problems(validatePaneInput(src.get())), [])
  src.dispose(); assert.deepEqual(src.pending(), []); assert.equal(timers.size, 0, 'nothing pending after dispose')
})

test('endurance off: the general scenario still plays its final step and loops as the mockup does', () => {
  const { timers, src } = make('scn=general&speed=4')
  const first = src.player.run
  let guard = 0
  while (src.player.run === first && guard++ < 200) timers.advance(500)
  assert.notEqual(src.player.run, first, 'the demo loop started a new run')
  assert.equal(src.player.tail, null); assert.equal(src.stats.tailTicks, 0); assert.equal(src.stats.runs, 2)
  src.dispose()
})

test('replay: an at= boot keeps every fast-forwarded step as a frame, oldest first; live play and a live start add none', () => {
  const { timers, src, notes } = make('scn=general&at=27&speed=0.5')
  const rp = src.replay()
  assert.ok(rp.frames.length >= 27, 'one frame per step, plus one for an approval closed within its step')
  let prev: (typeof rp.frames)[number] | null = null; let sawApproval = false
  for (const f of rp.frames) {
    assert.deepEqual(problems(validatePaneInput(f.input)), [])
    const snap = f.input.snapshot!
    assert.ok(Date.parse(snap.at) <= f.clock, 'the frame clock is never behind its snapshot')
    if (prev !== null) {
      assert.ok(f.clock >= prev.clock, 'frames are oldest first')
      if (f.input !== prev.input) assert.ok(snap.rev > prev.input.snapshot!.rev, 'a changed frame has the next revision')
    }
    if (snap.now?.kind === 'approval' && snap.approvals.some(a => a.kind === 'design')) sawApproval = true
    prev = f
  }
  assert.ok(sawApproval, 'the design approval the fast-forward closed at once is seen open in a frame')
  const cur = src.get()
  assert.ok(cur === prev!.input || cur.snapshot!.rev > prev!.input.snapshot!.rev, 'the current input comes after the frames')
  assert.equal(Date.parse(cur.snapshot!.at), Date.parse(prev!.input.snapshot!.at), 'the newest frame is the boot step')
  // live play adds no frame and keeps the batch
  timers.advance(5000)
  assert.ok(src.player.run!.step > 27); assert.equal(src.replay(), rp)
  // a prepared scenario fast-forwards: a new batch, one notification for all of it
  const n0 = notes()
  src.start('finished')
  assert.equal(notes() - n0, 1, 'one notification for the whole fast-forward, none per frame')
  const fin = src.replay()
  assert.ok(fin.id > rp.id); assert.ok(fin.frames.length >= 42, 'every step of the general script')
  assert.notEqual(fin.frames[0]!.input.snapshot!.run!.state, 'finished'); assert.equal(src.get().snapshot!.run!.state, 'finished')
  // a live start has an empty batch with a new id, so a pane never derives an old batch again
  src.start('general')
  assert.ok(src.replay().id > fin.id); assert.equal(src.replay().frames.length, 0)
  src.dispose(); assert.equal(src.replay().frames.length, 0)
})

test("replay: an at= boot past the approval keeps the approval closed within its step as its own frame", () => {
  // general-12: the approval lands on step 10, before step 12, so the hold path closes it at once
  const { src } = make('scn=general&at=12&speed=0.5')
  const frames = src.replay().frames
  const open = (i: number): boolean => { const s = frames[i]!.input.snapshot!; return s.now?.kind === 'approval' && s.approvals.some(a => a.kind === 'design') }
  let k = -1
  for (let i = 0; i < frames.length; i++) if (open(i)) k = i
  assert.ok(k >= 0, 'a frame shows the design approval open')
  assert.ok(k + 1 < frames.length, 'a frame follows the open approval')
  const closed = frames[k + 1]!.input.snapshot!
  assert.ok(!open(k + 1), 'the next frame has the approval closed')
  assert.equal(closed.run!.phase, frames[k]!.input.snapshot!.run!.phase, 'closed within its step: the phase has not moved on yet')
  assert.ok(k + 2 < frames.length, 'the next step follows')
  assert.notEqual(frames[k + 2]!.input.snapshot!.run!.phase, closed.run!.phase, 'the step after it moves the phase past the approval')
  src.dispose()
})

test('replay: the held, paused, kit and question scenarios replay the steps they were prepared from; frames are valid', () => {
  for (const scn of ['held', 'paused', 'kit', 'stale', 'question'] as const) {
    const { src } = make(`scn=${scn}`)
    const rp = src.replay()
    assert.ok(rp.frames.length >= 10, `${scn}: frames`)
    for (const f of rp.frames) assert.deepEqual(problems(validatePaneInput(f.input)), [], scn)
    assert.ok(rp.frames.every(f => f.input.snapshot!.run!.state === 'running' || f.input.snapshot!.run!.state === 'waiting_human'), `${scn}: the frames are the live steps before the state`)
    src.dispose()
  }
})

test('switchSession: the other session id and title, republished once, with its own chat stream (requests/A21.md item 22 check 2)', () => {
  const { src, notes } = make('scn=general&at=27')
  let chats = 0; src.subscribeChat(() => { chats++ })
  const before = src.get(); const firstChat = src.getChat()!
  const n0 = notes()
  const s2 = src.switchSession()
  assert.equal(notes() - n0, 1, 'one notification for the switch'); assert.equal(chats, 1, 'one chat notification')
  const after = src.get()
  assert.deepEqual([s2.id, s2.title, s2.running], [SECOND_SESSION.id, SECOND_SESSION.title, false])
  assert.equal(after.session.id, SECOND_SESSION.id); assert.notEqual(after.session.title, before.session.title)
  assert.equal(after.snapshot!.session.id, SECOND_SESSION.id, 'the snapshot belongs to the new session')
  assert.equal(after.tree!.id, SECOND_SESSION.id, 'the tree root is the new session')
  assert.ok(after.tree!.children.every(c => c.parentId === SECOND_SESSION.id))
  assert.deepEqual(problems(validatePaneInput(after)), [])
  const own = src.getChat()!
  assert.notEqual(own, firstChat); assert.deepEqual(own.items, [], 'a new stream: nothing of the run conversation')
  const runChat = src.player.run!.chat.length
  assert.deepEqual(src.sendChat('  hello there  '), { queued: false })
  assert.equal(src.player.run!.chat.length, runChat, 'the run conversation is untouched')
  assert.deepEqual(src.getChat()!.items.map(i => i.kind === 'user' ? i.text : i.kind), ['hello there'])
  assert.equal(src.sendChat('   '), null)
  const back = src.switchSession()
  assert.equal(back.id, DEV_SESSION_ID); assert.equal(src.get().snapshot!.session.id, DEV_SESSION_ID)
  assert.deepEqual(src.getChat(), firstChat, 'the first session shows its own stream again')
})

test("startUnread: only the views of a live scenario booted with a positive at= (requests/A21.md item 29)", () => {
  for (const q of ['scn=general&at=27', 'scn=translation&at=30', 'scn=general&at=27&mode=full']) {
    const { timers, src } = make(q)
    const v0 = src.getChat()!
    assert.equal(v0.startUnread, true, `${q}: the replayed run carries the start dot`)
    timers.advance(1)
    assert.equal(src.getChat(), v0, `${q}: the same view object while nothing changed`)
    timers.advance(1200 + 6000)
    assert.equal(src.getChat()!.startUnread, true, `${q}: the later views of that run keep it`)
    const kept = src.getChat()!
    src.switchSession()
    assert.equal('startUnread' in src.getChat()!, false, `${q}: never on the second session`)
    src.switchSession()
    assert.deepEqual(src.getChat(), kept, `${q}: back in the first session, the run still carries it`)
    src.start('general')
    assert.equal('startUnread' in src.getChat()!, false, `${q}: a dev-bar switch drops it`)
    timers.advance(3000)
    assert.equal('startUnread' in src.getChat()!, false, `${q}: and the new run never gets it`)
    src.dispose()
  }
  for (const q of ['scn=general', 'scn=translation', 'scn=general&at=0', 'scn=finished', 'scn=kit', 'scn=paused', 'scn=held', 'scn=stale', 'scn=question', 'scn=finished&at=10', 'scn=held&at=10']) {
    const { timers, src } = make(q)
    const first = src.getChat()
    assert.ok(first === null || !('startUnread' in first), `${q}: no start dot at boot`)
    timers.advance(4000)
    const later = src.getChat()
    assert.ok(later === null || !('startUnread' in later), `${q}: nor later`)
    src.dispose()
  }
})
