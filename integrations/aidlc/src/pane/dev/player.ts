/**
 * The mockup's script engine without its timers (MASTER-PLAN C.4: "pure step functions, seeded, no
 * timers of their own"): starting a scenario, applying one step, fast-forwarding, the approval,
 * request-changes, question, stop and chat paths, and the interpolated clock. `source.ts` drives a
 * Player with real (or injected) timers at the mockup's delays; tests drive it directly.
 *
 * Wall time: the mockup folds finished agents by wall clock (`wallNow() = performance.now() + wallOff`)
 * and its fast-forward adds `d * 1000 / speed` to `wallOff` per step. The Player keeps the same two
 * parts: `setNow(ms)` gives the real clock, `wallOff` grows during fast-forwards.
 */

import {
  act, ag, checkWord, DEFAULT_OPTIONS, finish, lastStamp, logE, newestResult, newRun, now, orch, say, SIM, START, statusWord, task, tickModel, working,
} from './mock.js'
import type { MockRun, Options } from './mock.js'
import { DESIGN_NO_SIGNOFF, enduranceTick, generalScript, requestChangesSteps, translationScript } from './scripts.js'
import type { EnduranceTail, Script } from './scripts.js'

export const SCENARIOS = ['general', 'translation', 'finished', 'paused', 'held', 'question', 'stale', 'kit', 'loading', 'off', 'notinit'] as const
export type ScenarioName = (typeof SCENARIOS)[number]
export const isScenario = (name: string): name is ScenarioName => (SCENARIOS as readonly string[]).includes(name)
/** Scenarios that play a script live (the others are a fixed state). */
export const LIVE_SCENARIOS: readonly ScenarioName[] = ['general', 'translation']

export interface StepOutcome { d: number; wait: boolean }

export class Player {
  readonly opts: Options
  scenario: ScenarioName = 'general'
  run: MockRun | null = null
  script: Script = []
  idx = 0
  /** A human gate is open and the script is held until approve or request changes. */
  waiting = false
  /** Loading scenario: no snapshot yet; `loadFailed` after the mockup's 4 s. */
  loading = false
  loadFailed = false
  /** Stopped by the person (campaign stop): the script does not play on and the demo does not loop. */
  halted = false
  /** The D.1 endurance tail of the current run (dev only), or null: see `enduranceStep`. */
  tail: EnduranceTail | null = null
  /**
   * Called after every step a fast-forward plays (and once more while an approval it closes at once is
   * still open), so the source can hand the pane each step it would have seen live (`DevSource.replay`).
   * Null outside a recording; live play never calls it.
   */
  onFrame: (() => void) | null = null
  /**
   * The repo's settings ask for the person's design approval of the general run (`config.ts designSignoff`; the source
   * sets it from the saved settings). False (design approval Off and no Design sign-off, as Light): the general script
   * closes its design approval step at once, with no approval card, no wait and a plain log line. A translation campaign
   * always asks for its design approval, whatever this says (A.8b exception, B.4 network consent). Read by each step,
   * so a save takes effect from the next one.
   */
  designSignoff = true
  private nowMs = 0
  private wallOff = 0
  private holdApproval = false

  constructor(opts: Partial<Options> = {}) { this.opts = { ...DEFAULT_OPTIONS, ...opts } }

  /** The real clock in ms (performance.now() in the browser, a fake in tests). */
  setNow(ms: number): void { this.nowMs = ms; if (this.run !== null) this.run.wall = ms + this.wallOff }
  get wall(): number { return this.nowMs + this.wallOff }

  /** Wall time passed with no step (the mockup's 1 Hz clock): only the folding rules run. */
  tick(nowMs: number): void { this.setNow(nowMs); if (this.run !== null) tickModel(this.run) }

  get atEnd(): boolean { return this.run === null || this.idx >= this.script.length }
  /** Delay before the next step at speed 1, in script seconds. */
  get nextD(): number { return this.script[this.idx]?.[0] ?? 1 }

  /** Mockup `startScenario`, without rendering. */
  start(name: ScenarioName): void {
    this.scenario = name; this.waiting = false; this.loading = false; this.loadFailed = false; this.halted = false; this.wallOff = 0; this.holdApproval = false; this.tail = null
    const live = name === 'general' || name === 'translation'
    if (live) { this.begin(name); return }
    if (name === 'finished') { this.begin('general'); this.fastForward(this.script.length); return }
    if (name === 'kit' || name === 'paused' || name === 'held' || name === 'stale' || name === 'question') {
      this.begin('general'); const run = this.run!
      // (r3) the question lands while reviewers are on 42 and 43 and the audit log is being written, so the card's
      // "other tasks keep running" is true and no task claims a check nobody is running (spec 5.4, 11.11)
      if (name === 'question') this.ffUntil(() => { const a = ag(run, 'r3'); return a !== undefined && a.status === 'running' })
      else this.fastForward(name === 'held' ? 38 : 33)
      if (name === 'kit') { // (r2) "as of" is the newest result shown anywhere, and the kit stopped after it
        const asOf = newestResult(run); run.check = { result: checkWord(run), at: asOf }; run.clock = Math.max(run.clock, asOf) + 6 * 60000
        run.kitDown = { since: run.clock, asOf }; run.orch.activity = 'Waiting for the AIDLC kit'
        run.tasks.forEach(t => { Object.values(t.gates).forEach(g => { if (g.status === 'running') g.status = 'unknown' }) })
      }
      // (r3) paused: every task keeps the word it had ("Retrying, attempt 2" stays), without the pulse and in ink-2 (9.6)
      if (name === 'paused') {
        run.tasks.forEach(t => { t.pausedWord = statusWord(run, t)[0] }); run.paused = { at: run.clock, error: 'The run loop stopped after the session restarted.' }
        run.orch.status = 'paused'; run.orch.activity = 'Paused'; run.agents.forEach(a => { if (a.status === 'running') a.status = 'paused' })
      }
      if (name === 'held') { // (r2) the turn ended: no agent is live, and nobody is reviewing Task 43
        run.held = { task: 43 }; const t43 = task(run, 43)
        if (t43 !== undefined) { t43.review = null; t43.status = 'review'; Object.values(t43.gates).forEach(g => { if (g.status === 'running') g.status = 'pending' }); t43.gates['G-MRG'] = { status: 'pending', at: run.clock, previous: [] } }
        // (r3) tasks keep their own status: "In review" only where the rail shows the gates a review needs (9.6)
        run.agents.forEach(a => { if (a.gone !== true) { if (a.status === 'running') finish(run, a.id); a.gone = true } })
        run.tasks.forEach(t => { Object.values(t.gates).forEach(g => { if (g.status === 'running') g.status = 'pending' }) })
        run.orch.status = 'waiting'; run.orch.activity = 'Held open: Task 43 has no review record'
      }
      if (name === 'stale') run.check = { result: 'stale', at: run.check.at ?? run.clock }
      if (name === 'question' && this.opts.permission) {
        // dev only (requests/A11.md item 46): the developer on Task 44 asks to run a command and waits in the chat;
        // the card is the host's own (`host/loop/cards.ts` permissionCard, built in to-contract.ts)
        const a = ag(run, 'd4')!; a.status = 'waiting'; act(run, 'd4', 'Waiting to run pwsh: ./scripts/load-test-export.ps1')
        run.permission = { session: 'd4', who: 'The Python developer agent', tool: 'pwsh', summary: './scripts/load-test-export.ps1' }
        run.question = { title: `${run.permission.who} asks to run ${run.permission.tool}: ${run.permission.summary}`, detail: '' }
        return
      }
      if (name === 'question') {
        const a = ag(run, 'd4')!; a.status = 'waiting'; act(run, 'd4', 'Waiting for your answer on service accounts')
        const others = working(run).length
        run.question = { title: 'Should internal service accounts share the 10 per minute export limit?', detail: `Task 44 needs this before rate limiting can be finished. REQ-006 says "per account" and does not mention service accounts.${others > 0 ? ' Other tasks keep running.' : ''}` }
        run.orch.status = 'waiting'; run.orch.activity = 'Waiting for your answer'
      }
      return
    }
    if (name === 'loading') { this.run = newRun('general', this.opts); this.run.wall = this.wall; this.script = []; this.idx = 0; this.loading = true; return }
    this.run = null; this.script = []; this.idx = 0
  }

  private begin(kind: 'general' | 'translation'): void {
    this.run = newRun(kind, this.opts); this.run.wall = this.wall
    this.script = kind === 'general' ? generalScript(this.run) : translationScript(this.run); this.idx = 0
  }

  /** Mockup `applyStep`. */
  applyStep(): StepOutcome {
    const run = this.run!; const step = this.script[this.idx++]!; const [d, fn] = step
    run.step++; run.clock += Math.round(d * SIM); run.lastStepWall = this.nowMs; run.nextD = this.script[this.idx]?.[0] ?? 1
    if (run.instant) this.wallOff += d * 1000 / this.opts.speed
    run.wall = this.wall
    for (const a of run.agents) if (a.status === 'running') a.tokens += 900 + ((a.id.charCodeAt(0) * 31 + run.step * 17) % 1900)
    tickModel(run)
    run.designSignoff = this.designSignoff
    const res = fn(run)
    // a general run's design approval under settings that need no sign-off (a revision asked for before the save): it
    // closes at once; a translation campaign's approval always waits (A.8b exception, B.4 network consent)
    if (res === 'wait' && run.kind !== 'translation' && !run.designSignoff && run.approval !== null) { this.waiting = true; this.passDesign(); return { d, wait: false } }
    if (res === 'wait') {
      // a fast-forward closes the approval within its step: the pane first sees it open, as it would live
      if (run.instant && !this.holdApproval) { this.onFrame?.(); this.approveCore() } else { this.waiting = true; return { wait: true, d } }
    }
    if (res === 'skip-rest') { while (this.idx < this.script.length && this.script[this.idx]![0] === 0.8) this.idx++ }
    return { d, wait: false }
  }

  /**
   * D.1 endurance (dev only, `endurance=1`): one tick of the tail that keeps the same general run working
   * for the whole probe in place of its final step and the demo loop (`scripts.ts enduranceTick`). Time
   * moves as in `applyStep` (`d` script seconds); returns the agent ids the tick dropped from the run.
   */
  enduranceStep(d: number, target: number): string[] {
    const run = this.run; if (run === null) return []
    if (this.tail === null) { this.tail = { tick: 0, seq: 0 }; orch(run, 'running', 'Running test shards') }
    run.step++; run.clock += Math.round(d * SIM); run.lastStepWall = this.nowMs; run.nextD = d; run.wall = this.wall
    for (const a of run.agents) if (a.status === 'running') a.tokens += 900 + ((a.id.charCodeAt(0) * 31 + run.step * 17) % 1900)
    tickModel(run)
    return enduranceTick(run, this.tail, target)
  }

  /** Mockup `fastForward(n, hold)`: run n steps at once; `hold` stops on an approval that lands on step n. */
  fastForward(n: number, hold = false): void {
    const run = this.run; if (run === null) return
    run.instant = true; this.holdApproval = hold
    while (this.idx < Math.min(n, this.script.length)) {
      const r = this.applyStep(); this.onFrame?.()
      // an approval that lands before step n closes at once; the frame after it is the one a live pane sees with
      // the approval closed within its step (the non-hold path takes the same pair of frames in `applyStep`)
      if (r.wait) { if (hold && this.idx >= n) { this.waiting = true; break } this.approveCore(); this.onFrame?.() }
    }
    run.instant = false; this.holdApproval = false
    run.chat.forEach(m => { m.shown = m.text.length }); tickModel(run)
  }

  /** Mockup `ffUntil(pred)`. */
  ffUntil(pred: () => boolean): void {
    const run = this.run; if (run === null) return
    run.instant = true
    while (this.idx < this.script.length && !pred()) { const r = this.applyStep(); this.onFrame?.(); if (r.wait) this.approveCore() }
    run.instant = false; run.chat.forEach(m => { m.shown = m.text.length }); tickModel(run)
  }

  /** Mockup `approveCore`: the gate closes, the script may continue. */
  approveCore(): void { const run = this.run; if (run === null) return; run.approval = null; run.approved = true; this.waiting = false; logE(run, 'Design approved by you', 'you') }
  /**
   * Settings saved while the general run's design approval is open no longer ask for a sign-off: the approval closes
   * at once, with the plain line the general script logs when no sign-off is needed. False when nothing was waiting,
   * and always false for a translation campaign, whose design approval stays open under every setting (A.8b
   * exception, B.4 network consent).
   */
  passDesign(): boolean {
    const run = this.run; if (!this.waiting || run === null || run.approval === null || run.kind === 'translation') return false
    run.approval = null; run.approved = true; this.waiting = false
    orch(run, 'running', 'Starting the plan'); logE(run, DESIGN_NO_SIGNOFF, 'gate')
    return true
  }

  /** Approval from the pane or the auto-approve timer: the orchestrator thanks you (mockup `approve`). */
  approve(): boolean {
    if (!this.waiting || this.run === null) return false
    this.approveCore(); say(this.run, 'Thanks. Planning starts now.'); return true
  }

  /** Mockup `requestChanges(note)`: the planner revises and asks again. */
  requestChanges(note: string): boolean {
    const run = this.run; if (!this.waiting || run === null) return false
    this.waiting = false; run.approval = null
    const text = note.trim() !== '' ? note.trim() : 'Please add Status lines to every design document.'
    run.chat.push({ who: 'you', text, shown: text.length, at: run.clock })
    this.script.splice(this.idx, 0, ...requestChangesSteps(run.kind === 'translation'))
    return true
  }

  /** Mockup `answerQuestion(text)`; returns the reply the orchestrator sends 500 ms later, or null. */
  answerQuestion(text: string): string | null {
    const run = this.run; if (run === null || run.question === undefined || run.question === null) return null
    run.question = null; run.chat.push({ who: 'you', text, shown: text.length, at: run.clock })
    if (run.permission !== undefined && run.permission !== null) {
      // dev only: the harness host lets the chat settle the permission request (the app answers it in the main chat)
      run.permission = null
      const d = ag(run, 'd4'); if (d !== undefined && d.status === 'waiting') { d.status = 'running'; act(run, 'd4', 'Running the export load test') }
      return 'Thanks. The developer runs the load test for Task 44 now.'
    }
    const a = ag(run, 'd4'); if (a !== undefined && a.status === 'waiting') { a.status = 'running'; act(run, 'd4', 'Adding an exemption list for service accounts') }
    run.orch.status = 'running'; run.orch.activity = '3 agents working'
    now(run, 'Applying your answer to Task 44', 'Service accounts get their own rule. The developer is adding it to the rate limiter and its tests.')
    return 'Thanks. Task 44 will exempt internal service accounts and log their exports.'
  }

  /** Mockup `doStop`: the campaign stops, nothing is deleted, the port continues as ordinary tasks. */
  stopCampaign(): boolean {
    const run = this.run; if (run === null || run.kind !== 'translation' || run.stopped) return false
    this.waiting = false; run.stopped = true; run.detectOn = false; run.approval = null
    run.agents.forEach(a => { if (a.gone !== true) { if (a.status === 'running') finish(run, a.id, 'Stopped with the campaign'); a.gone = true } })
    orch(run, 'running', 'Planning the port as ordinary tasks'); logE(run, 'Campaign stopped by you', 'you')
    this.halted = true   // the mockup clears its timers: nothing more plays, and the demo does not loop
    return true
  }

  /**
   * Mockup `sendChat`: a message from the mini chat. While the orchestrator works it is queued; the reply
   * arrives after `delayMs` (the caller schedules `deliver`). A message while a question is open answers it.
   */
  sendChat(text: string): { queued: boolean; delayMs: number; deliver: () => void } | null {
    const run = this.run; const v = text.trim(); if (run === null || v === '') return null
    if (run.question !== undefined && run.question !== null) {
      const reply = this.answerQuestion(v)
      return { queued: false, delayMs: 500, deliver: () => { if (reply !== null && this.run === run) say(run, reply) } }
    }
    const busy = run.orch.status !== 'done' && run.approval === null && run.held === undefined && run.paused === undefined
    const m = { who: 'you' as const, text: v, shown: v.length, at: run.clock, queued: busy }
    run.chat.push(m)
    const reply = /pause|stop/iu.test(v) ? 'Pausing after the agents in flight finish. Nothing new will start until you say continue.' : 'Noted. I will apply that to the next task I dispatch and record it under Deviations in the task file.'
    return { queued: busy, delayMs: busy ? 2200 / this.opts.speed : 600, deliver: () => { if (this.run !== run) return; m.queued = false; say(run, reply) } }
  }

  /** One streaming tick (the mockup's 28 ms interval): the oldest unfinished message gains ceil(3 x speed) characters. */
  streamTick(): boolean {
    const run = this.run; if (run === null) return false
    const m = run.chat.find(c => c.shown < c.text.length); if (m === undefined) return false
    m.shown = Math.min(m.text.length, m.shown + Math.ceil(3 * this.opts.speed))
    return run.chat.some(c => c.shown < c.text.length)
  }
  get streaming(): boolean { return this.run !== null && this.run.chat.some(c => c.shown < c.text.length) }

  /**
   * Mockup `liveClock()`: the simulated clock, interpolated between steps while something runs. Never
   * below the newest event of the step (`lastStamp`: the events of one step are 1 ms apart after its
   * clock), so no elapsed time the pane shows goes negative and the snapshot is never newer than the clock.
   */
  liveClock(): number {
    const run = this.run; if (run === null) return START
    const floor = lastStamp(run)
    if (run.finished || this.waiting || run.paused !== undefined || run.kitDown !== undefined || run.held !== undefined || run.lastStepWall === null) return Math.max(run.clock, floor)
    const el = (this.nowMs - run.lastStepWall) * this.opts.speed / 1000
    return Math.max(floor, run.clock + Math.min(el, run.nextD || 1) * SIM)
  }
}
