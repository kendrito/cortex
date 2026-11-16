/**
 * The scripted fake event source (MASTER-PLAN C.4): a `PaneSource` that plays a scenario of the mockup
 * at its speed, with the mockup's own delays (first step after 500 ms, each step after its seconds,
 * auto-approve after 7 s, the demo loop 9 s after the last step, all divided by the speed), plus the
 * dev `PaneActions` stub. Used by the stand-alone harness and by the in-app dev bundle.
 *
 * Budgets it keeps (D.1): one notification per change (a step, an action, a fold), never per frame;
 * activity text changes at most once per 250 ms per agent (A.5 item 4, the mockup's `shownAct`); no
 * interval clock: finished agents fold on a one-shot timer at their deadline, and the chat streams on a
 * 28 ms timer only while a message is streaming; while the host is hidden notifications are held and one
 * is sent on return; untouched blocks keep their object identity (`share`).
 *
 * The scripted repo's per-repo settings (A.8b) live here too (`config.ts`): `readConfig` answers the
 * settings layer with a single-use nonce, `writeConfig` applies a save with the host route's refusals
 * (missing or used nonce, changed file, invalid values, a repo not set up), and a saved set changes the
 * snapshot's config block and task gates in the next notification.
 */

import { GATE_TABLE, validateRepoConfigValues } from '../../contract/index.js'
import type {
  ActionResult, AidlcSnapshot, Approval, PaneActions, PaneInput, PaneSource, RepoConfig, RepoConfigValues, RequirementDetail, SetupPlan, TaskDetail, UnitEvidence,
} from '../../contract/index.js'
import { MODE_NAME } from '../model/copy.js'
import { chatView, sessionChatView } from './chat-fixture.js'
import { cloneValues, designSignoff, DEV_STRICT_NEW_REPO, devConfigValues, devRepoConfig, newRepoValues } from './config.js'
import type { ChatFixtureOptions, MiniChatView } from './chat-fixture.js'
import { GATES, lastStamp, lingerMs, MODEL, START } from './mock.js'
import type { MockAgent, MockRun } from './mock.js'
import type { DevParams } from './params.js'
import { LIVE_SCENARIOS, Player } from './player.js'
import type { ScenarioName } from './player.js'
import { ENDURANCE_TICK_S, UNSAFE } from './scripts.js'
import { share } from './share.js'
import { DEV_SESSION_ID, iso, toSnapshot, toTask, toTree } from './to-contract.js'

export interface Timers {
  now(): number
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}
export const browserTimers: Timers = {
  now: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: handle => { clearTimeout(handle as ReturnType<typeof setTimeout>) },
}

export interface DevSourceOptions {
  params: DevParams
  timers?: Timers
  host?: Partial<PaneInput['host']>
  chat?: ChatFixtureOptions
  /** The demo loop restarts the scenario through this (the harness fades the pane out and in, as the mockup does). */
  loopHook?: (restart: () => void) => void
}

/** Activity text changes at most this often per agent (ms). */
export const ACTIVITY_THROTTLE_MS = 250
/** The mockup's chat streaming tick (ms). */
const STREAM_TICK_MS = 28

/**
 * Load counters for the D.1 endurance probe (`cortex-next/parity/endurance.cjs` reads them as
 * `window.__aidlcDev.source.stats`): runs started (a new run object; the demo loop counts each restart),
 * scripted steps and endurance ticks applied, script seconds played (step seconds, not the waits), activity
 * events emitted (the mockup's log keeps only the newest 60), distinct agents spawned (a new id; summed over
 * runs), endurance tail ticks, and the live agents now and at the peak. Plain counters updated in
 * `refresh()` and `step()`: no allocation, no timer, nothing per frame.
 */
export interface DevStats {
  runs: number; steps: number; scriptSeconds: number; events: number; distinctAgents: number; tailTicks: number; liveAgents: number; peakAgents: number
}

type Slot = 'step' | 'auto' | 'loop' | 'load' | 'fold' | 'shown' | 'stream' | 'approve' | 'later'

/** One step a fast-forward played, as the pane would have seen it live, with the pane clock at that step. */
export interface DevFrame { readonly input: PaneInput; readonly clock: number }
/**
 * The steps the newest start or boot fast-forwarded, oldest first (requests/A04.md item 14): `at=` boots,
 * and the whole-pane scenarios the mockup prepares by fast-forwarding (finished, held, paused, kit, stale,
 * question). The current input (`get()`) is the state after them. `id` grows with every start, so a pane
 * derives each batch once: in order, carrying its model memory, before it derives the current input; that
 * way the activity list keeps the lines only a step in between proves (a gate's "checking" line, the design
 * approval request and "Design approved by you", a parked unit, the start lines of agents a held turn
 * stopped), as the mockup's event log does. A live start has an empty batch.
 */
export interface DevReplay { readonly id: number; readonly frames: readonly DevFrame[] }

/** The harness's second chat session (`DevSource.switchSession`). */
export const SECOND_SESSION = { id: `${DEV_SESSION_ID}-2`, title: 'Notes on the export rollout' } as const

/** The refusal of a newly chosen mode the host does not run yet, worded from the pane's mode name as the host does. */
const NO_WORKFLOWS = `${MODE_NAME.orchestrated} is not available in Cortex yet.`

export class DevSource implements PaneSource {
  readonly player: Player
  readonly params: DevParams
  private readonly timers: Timers
  private readonly chatOpts: ChatFixtureOptions
  private readonly loopHook: ((restart: () => void) => void) | undefined
  private host: PaneInput['host']
  private input: PaneInput
  private chatCache: MiniChatView | null = null
  private rev = 0
  private listeners = new Set<() => void>()
  private chatListeners = new Set<() => void>()
  private handles = new Map<Slot, unknown>()
  /** Pending chat deliveries (sendChat reply timers): they survive Stop campaign, as in the mockup. */
  private extra = new Set<unknown>()
  /** Pending `delay()` promises by timer handle: settled by `clearAll()` so no caller waits forever. */
  private delays = new Map<unknown, () => void>()
  /** The person's approval waiting for its 700 ms timer: settled (cancelled) by `clearAll()`. */
  private approveSettle: ((res: ActionResult) => void) | null = null
  private runEpoch = 0
  private replayState: DevReplay = { id: 0, frames: [] }
  /** The newest replay frame: the next `refresh()` shares the current input with it (and dates it after it). */
  private shareBase: PaneInput | null = null
  /** Load counters (endurance probe). */
  readonly stats: DevStats = { runs: 0, steps: 0, scriptSeconds: 0, events: 0, distinctAgents: 0, tailTicks: 0, liveAgents: 0, peakAgents: 0 }
  private statRun: MockRun | null = null
  private statSeq = 0
  private statAgents = 0
  private shown = new Map<string, { text: string; at: number }>()
  private held = false
  private chatHeld = false
  private disposed = false
  /** The repo's saved settings (`cfg=` or a save); null: the scripted runs' own, and the snapshot keeps the mockup's gates. */
  private repoValues: RepoConfigValues | null
  /** The one save token handed out by the newest `readConfig` (single use, as the host's). */
  private configNonce: string | null = null
  private configSeq = 0
  /** Grows with every save: the file digest a read carries (a save over an older read is `config-changed`). */
  private configRev = 0
  /**
   * The run the `at=` boot of a live scenario replayed (requests/A21.md item 29): its chat views carry
   * `startUnread`. Any start (a dev-bar switch, a restart, a setup) makes a new run object, which drops it.
   */
  private startUnreadRun: MockRun | null = null
  /** 0: the scripted run's session; 1: the harness's second session (`switchSession`). */
  private sessionNo = 0
  /** What the person typed in the second session (its own chat stream). */
  private sessionTyped: string[] = []
  /** An approval is being sent (the mockup's 700 ms "Approving"). */
  inFlight = false
  /** Grows every time the scenario's timers are cleared (a start, a stop, the boot): an awaited action checks it is still current. */
  get epoch(): number { return this.runEpoch }

  constructor(opts: DevSourceOptions) {
    this.params = opts.params
    this.timers = opts.timers ?? browserTimers
    this.chatOpts = opts.chat ?? {}
    this.loopHook = opts.loopHook
    this.host = { fullscreen: opts.params.mode === 'full', visible: true, reducedMotion: opts.params.reducedMotion, ...opts.host }
    this.player = new Player({ tasksPad: opts.params.tasks, crowd: opts.params.crowd, units: opts.params.units, speed: opts.params.speed, noRoute: opts.params.noRoute, permission: opts.params.permission })
    this.repoValues = opts.params.cfg === null ? null : devConfigValues(opts.params.cfg)
    this.player.designSignoff = designSignoff(this.repoValues)
    this.input = { snapshot: null, tree: null, session: this.session(), host: this.host }
    this.boot()
  }

  /* ---------------------------------------------------------------- PaneSource */

  get(): PaneInput { return this.input }
  subscribe(onChange: () => void): () => void { this.listeners.add(onChange); return () => { this.listeners.delete(onChange) } }

  /** The mini chat fixture (full screen only in the pane). */
  getChat(): MiniChatView | null { return this.chatCache }
  subscribeChat(onChange: () => void): () => void { this.chatListeners.add(onChange); return () => { this.chatListeners.delete(onChange) } }

  /** The simulated clock in ms (mockup `liveClock`): elapsed times and "hh:mm" read from it, not from Date.now(). */
  clock(): number { this.player.setNow(this.timers.now()); return this.player.liveClock() }

  setHost(next: Partial<PaneInput['host']>): void {
    const host = { ...this.host, ...next }
    if (host.fullscreen === this.host.fullscreen && host.visible === this.host.visible && host.reducedMotion === this.host.reducedMotion) return
    this.host = host; this.input = { ...this.input, host }
    this.notify()
    if (this.chatHeld && host.visible) this.notifyChat()
    if (host.visible) this.scheduleStream()
  }

  dispose(): void { this.disposed = true; this.clearAll(); this.listeners.clear(); this.chatListeners.clear(); this.replayState = { id: this.replayState.id + 1, frames: [] }; this.shareBase = null }

  /** The steps the newest start or boot fast-forwarded (see `DevReplay`); the harness passes it as `dev.replay`. */
  replay(): DevReplay { return this.replayState }

  /* ---------------------------------------------------------------- scenario control */

  private boot(): void {
    const p = this.params
    this.start(p.scenario, false)
    if (p.at > 0 && this.player.run !== null && this.player.script.length > 0 && LIVE_SCENARIOS.includes(p.scenario)) {
      this.clearAll(); this.player.setNow(this.timers.now())
      this.record(() => { this.player.fastForward(p.at, true) }); this.flushShown()
      this.startUnreadRun = this.player.run
      if (this.player.run!.approval === null) this.later('step', 1200, () => { this.step() })
      // else: held at the approval with no auto-approve timer, as the mockup's boot does
    }
    this.refresh()
  }

  /** Mockup `startScenario(name)`: a clean start of a scenario. */
  start(name: ScenarioName, emit = true): void {
    this.clearAll()
    this.player.setNow(this.timers.now()); this.record(() => { this.player.start(name) }); this.flushShown()
    if (name === 'general' || name === 'translation') this.later('step', 500, () => { this.step() })
    // the input stays the same (no snapshot yet), so the failed load is announced once here: the dock chip turns to "Kit problem"
    if (name === 'loading') this.at('load', 4000, () => { if (this.player.loading) { this.player.loadFailed = true; this.notify(); this.refresh() } })
    if (emit) this.refresh()
  }

  /** Mockup `step()`: one scripted step, or the demo loop after the last one (the endurance tail with `endurance=1`). */
  step(): void {
    const p = this.player; if (p.run === null || p.halted || this.disposed) return
    if (this.enduring()) { this.tailStep(); return }
    if (p.atEnd) {
      this.later('loop', 9000, () => { const go = () => { this.start(this.player.scenario) }; if (this.loopHook !== undefined) this.loopHook(go); else go() })
      return
    }
    p.setNow(this.timers.now())
    const r = p.applyStep(); this.stats.steps++; this.stats.scriptSeconds += r.d
    this.refresh()
    if (r.wait) { this.later('auto', 7000, () => { this.autoApprove() }); return }
    this.later('step', r.d * 1000, () => { this.step() })
  }

  /**
   * D.1 endurance (`endurance=1`, general): the run is played once up to its final step (the audit pass that
   * ends it), then the tail keeps the same run object working for as long as the probe runs, on the one-shot
   * 'step' slot every `ENDURANCE_TICK_S` script seconds (no interval, no demo loop). Other scenarios loop as usual.
   */
  private enduring(): boolean {
    const p = this.player
    return this.params.endurance && p.scenario === 'general' && p.run !== null && !p.run.finished && (p.tail !== null || p.idx >= p.script.length - 1)
  }

  private tailStep(): void {
    const p = this.player; p.setNow(this.timers.now())
    const target = p.opts.crowd > 0 ? p.opts.crowd : 40
    for (const id of p.enduranceStep(ENDURANCE_TICK_S, target)) this.shown.delete(id)
    this.stats.steps++; this.stats.tailTicks++; this.stats.scriptSeconds += ENDURANCE_TICK_S
    this.refresh()
    this.later('step', ENDURANCE_TICK_S * 1000, () => { this.step() })
  }

  private autoApprove(): void {
    if (!this.player.waiting || this.inFlight) return
    this.player.approve(); this.refresh(); this.later('step', 900, () => { this.step() })
  }

  /**
   * The person's approval: 700 ms "Approving", then the gate closes (mockup `approve(false)`). A scenario
   * switch, the demo loop or Stop campaign inside the window settles it as cancelled (`clearAll`).
   */
  approve(): Promise<ActionResult> {
    if (this.inFlight) return Promise.resolve(this.fail('in-flight', 'The approval is already being sent.'))
    if (!this.player.waiting) return Promise.resolve(this.fail('not-waiting', 'Nothing is waiting for approval.'))
    this.cancel('auto'); this.inFlight = true; this.refresh()
    return new Promise(resolve => {
      this.approveSettle = resolve
      this.at('approve', 700, () => {
        this.approveSettle = null; this.inFlight = false
        const done = this.player.approve(); this.refresh()
        if (!done) { resolve(this.fail('not-waiting', 'Nothing is waiting for approval.')); return }
        this.later('step', 700, () => { this.step() })
        resolve({ ok: true, rev: this.rev })
      })
    })
  }

  /** Mockup `requestChanges(note)`. Refused while an approval is being sent (the mockup disables the buttons while "Approving"). */
  requestChanges(note: string): ActionResult {
    if (this.inFlight) return this.fail('in-flight', 'The approval is already being sent.')
    if (!this.player.requestChanges(note)) return this.fail('not-waiting', 'Nothing is waiting for approval.')
    this.cancel('auto'); this.refresh(); this.later('step', 700, () => { this.step() })
    return { ok: true, rev: this.rev }
  }

  /** Mockup `doStop`. */
  stopCampaign(): ActionResult {
    if (!this.player.stopCampaign()) return this.fail('no-campaign', 'No campaign is running.')
    // the mockup's doStop clears only the scenario timers: a chat reply already due (sendChat's own timer) still arrives
    this.clearAll(true); this.refresh(); return { ok: true, rev: this.rev }
  }

  /** A message from the mini chat (or the main composer while a question is open). */
  sendChat(text: string): { queued: boolean } | null {
    if (this.sessionNo !== 0) { // the second session: its own stream, no run to answer in it
      const v = text.trim(); if (v === '' || this.player.run === null) return null
      this.sessionTyped.push(v); this.refresh(); return { queued: false }
    }
    const sent = this.player.sendChat(text); if (sent === null) return null
    this.refresh()
    const h = this.timers.setTimeout(() => { this.extra.delete(h); sent.deliver(); this.refresh() }, sent.delayMs); this.extra.add(h)
    return { queued: sent.queued }
  }

  /* ---------------------------------------------------------------- per-repo settings (A.8b) */

  /** True while the scenario is a workspace without AIDLC files (the setup card). */
  get notSetUp(): boolean { return this.player.scenario === 'notinit' }

  /**
   * `GET /api/aidlc/config`: the saved settings (or the scripted runs' own) with a fresh single-use nonce;
   * a repo not set up answers what setup would write (Light) with no nonce and no hash.
   */
  readConfig(): RepoConfig {
    const asOf = iso(this.player.run?.clock ?? START)
    if (this.notSetUp) return devRepoConfig(newRepoValues(), { exists: false, nonce: null, hash: null, asOf })
    this.configNonce = `dev-config-${String(++this.configSeq)}`
    return devRepoConfig(this.savedValues(), { exists: true, nonce: this.configNonce, hash: this.configHash(), asOf })
  }

  /** The settings a read shows: the saved set, else the scripted runs' own. */
  savedValues(): RepoConfigValues { return cloneValues(this.repoValues ?? devConfigValues('scripted', this.player.run?.mode)) }

  /** The saved set the snapshot follows (null: the mockup's gates). */
  get savedConfig(): RepoConfigValues | null { return this.repoValues }

  private configHash(): string { return `dev-config-hash-${String(this.configRev)}` }

  /**
   * `POST /api/aidlc/config` with the host route's checks in its order: not set up, nonce missing or not the
   * newest one (spent either way), file changed since the read, invalid values, With workflows newly chosen.
   * A save stores the values and republishes the snapshot (config block and task gates follow them).
   */
  writeConfig(config: RepoConfig, values: RepoConfigValues): ActionResult {
    if (this.notSetUp) return this.fail('not-set-up', 'This repo is not set up yet. The settings are saved when you set it up.')
    if (config.nonce === null || config.nonce === '') return this.fail('no-nonce', 'The settings token is missing. Open the settings again.')
    if (config.nonce !== this.configNonce) return this.fail('bad-nonce', 'These settings were already saved or are out of date. Open them again.')
    this.configNonce = null
    if (config.hash !== this.configHash()) return this.fail('config-changed', 'The settings file changed since it was read. Open the settings again.')
    const checked = validateRepoConfigValues(values)
    if (!checked.ok) return this.fail('bad-values', `The settings are not valid: ${checked.problems[0] ?? 'unknown problem'}`)
    if (values.mode === 'orchestrated' && this.savedValues().mode !== 'orchestrated') return this.fail('bad-values', NO_WORKFLOWS)
    this.repoValues = cloneValues(values); this.configRev++
    this.player.designSignoff = designSignoff(this.repoValues)
    // a general run's design approval open when the save drops the sign-off closes at once (unless the person's approval
    // is being sent); a translation campaign's approval stays open (passDesign answers false: A.8b exception, B.4)
    if (!this.player.designSignoff && !this.inFlight && this.player.passDesign()) { this.cancel('auto'); this.later('step', 900, () => { this.step() }) }
    this.refresh()
    return { ok: true, rev: this.rev }
  }

  /** Setup with the choice held on the setup card: the new repo starts with these settings. */
  adoptSetupChoice(values: RepoConfigValues): void { this.repoValues = cloneValues(values); this.configRev++; this.player.designSignoff = designSignoff(this.repoValues) }

  /** Mockup demo-strip speed buttons. */
  setSpeed(speed: number): void { this.player.opts.speed = speed; if (this.player.run !== null) this.player.run.opts.speed = speed }

  /* ---------------------------------------------------------------- publishing */

  /** The id of the chat session the pane is in (`DEV_SESSION_ID`, or the second session's). */
  get sessionId(): string { return this.sessionNo === 0 ? DEV_SESSION_ID : SECOND_SESSION.id }

  /**
   * Dev only (requests/A21.md item 22 check 2): switches the pane to the other of two chat sessions, as the
   * host does when the person opens another chat. `PaneInput.session` gets the other id and title, the
   * snapshot and the tree are re-keyed to it, the mini chat shows that session's own stream (the scripted
   * conversation, or what was typed in the second session), and the input is republished once. The run
   * itself plays on. Returns the new session.
   */
  switchSession(): PaneInput['session'] {
    this.sessionNo = this.sessionNo === 0 ? 1 : 0
    this.refresh()
    return this.input.session
  }

  private session(): PaneInput['session'] {
    const r = this.player.run
    if (this.sessionNo !== 0) return { id: SECOND_SESSION.id, title: SECOND_SESSION.title, running: false, modelLabel: MODEL }
    return { id: DEV_SESSION_ID, title: r !== null ? r.title : 'Export job timeouts', running: r !== null && !r.finished && r.orch.status === 'running', modelLabel: MODEL }
  }

  /** Rebuilds the pane input and the chat after a change; one notification each. */
  private refresh(): void {
    if (this.disposed) return
    const p = this.player; p.setNow(this.timers.now())
    this.count()
    this.refreshShown()
    const prev = this.input
    const base = this.shareBase ?? prev; this.shareBase = null
    const next = this.compose(base, (a: MockAgent): string => this.shown.get(a.id)?.text ?? a.activity)
    if (next !== prev) { this.input = next; this.notify() }
    this.refreshChat()
    this.scheduleFold(); this.scheduleStream()
  }

  /**
   * The input for the player's current state, sharing every untouched part with `prev` (D.1 identity); `prev`
   * itself when nothing changed. A changed snapshot gets the next revision.
   */
  private compose(prev: PaneInput, text?: (a: MockAgent) => string): PaneInput {
    const p = this.player
    const fresh = toSnapshot(p, this.rev, { unverified: this.params.unverified, activityText: text, config: this.repoValues, sessionId: this.sessionId })
    let snapshot: AidlcSnapshot | null = fresh === null ? null : share(prev.snapshot ?? undefined, fresh)
    if (snapshot !== null && snapshot !== prev.snapshot) { this.rev++; snapshot = { ...snapshot, rev: this.rev } }
    const tree = share(prev.tree ?? undefined, toTree(p, { activityText: text, sessionId: this.sessionId }))
    const session = share(prev.session, this.session())
    if (snapshot === prev.snapshot && tree === prev.tree && session === prev.session) return prev
    return { snapshot, tree, session, host: this.host }
  }

  /**
   * Plays `play` (a start or a fast-forward) and keeps the input after every step it fast-forwards as the new
   * replay batch (`DevReplay`); nobody is notified per step. Frames carry the newest activity text (the 250 ms
   * throttle is for live play) and the pane clock of their step.
   */
  private record(play: () => void): void {
    const frames: DevFrame[] = []; let prev = this.input; const p = this.player
    p.onFrame = () => {
      const r = p.run; if (r === null) return
      prev = this.compose(prev)
      frames.push({ input: prev, clock: Math.max(r.clock, lastStamp(r)) })
    }
    try { play() } finally { p.onFrame = null }
    this.replayState = { id: this.replayState.id + 1, frames }
    this.shareBase = frames.at(-1)?.input ?? null
  }

  /** Folds the run's event counter and live agents into `stats` (a new run object is a new run). */
  private count(): void {
    const r = this.player.run; const st = this.stats
    if (r === null) { st.liveAgents = 0; return }
    if (r !== this.statRun) { this.statRun = r; this.statSeq = 0; this.statAgents = 0; st.runs++ }
    if (r.logSeq > this.statSeq) { st.events += r.logSeq - this.statSeq; this.statSeq = r.logSeq }
    if (r.agentSeq > this.statAgents) { st.distinctAgents += r.agentSeq - this.statAgents; this.statAgents = r.agentSeq }
    let n = 0; for (const a of r.agents) if (a.gone !== true) n++
    st.liveAgents = n; if (n > st.peakAgents) st.peakAgents = n
  }

  /** The chat alone changed (a streaming tick): only chat listeners hear it. */
  private refreshChat(): void {
    const unread = this.startUnreadRun !== null && this.player.run === this.startUnreadRun
    const view = this.sessionNo !== 0 ? sessionChatView(this.player, this.sessionTyped)
      : chatView(this.player, unread ? { ...this.chatOpts, startUnread: true } : this.chatOpts)
    const chat = share(this.chatCache ?? undefined, view)
    if (chat !== this.chatCache) { this.chatCache = chat; this.notifyChat() }
  }

  private notifyChat(): void {
    if (!this.host.visible) { this.chatHeld = true; return }
    this.chatHeld = false
    for (const fn of [...this.chatListeners]) fn()
  }

  /**
   * A promise that settles after `ms` on this source's timers (used by the actions stub), or early when
   * the scenario's timers are cleared; the caller compares `epoch` to see whether its run is still current.
   */
  delay(ms: number): Promise<void> {
    return new Promise(resolve => {
      const h = this.timers.setTimeout(() => { this.delays.delete(h); resolve() }, ms)
      this.delays.set(h, resolve)
    })
  }

  private notify(): void {
    if (!this.host.visible) { this.held = true; return }
    this.held = false
    for (const fn of [...this.listeners]) fn()
  }

  /** True while a notification is held for a hidden host (tests). */
  get holding(): boolean { return this.held }

  /* ---------------------------------------------------------------- throttles and one-shot timers */

  private flushShown(): void { this.shown.clear(); const now = this.timers.now(); for (const a of this.player.run?.agents ?? []) this.shown.set(a.id, { text: a.activity, at: now - ACTIVITY_THROTTLE_MS }) }

  private refreshShown(): void {
    const now = this.timers.now(); let due = Infinity
    for (const a of this.player.run?.agents ?? []) {
      if (a.gone === true) { this.shown.delete(a.id); continue }   // folded: its throttle entry goes too (no map keyed by agent id grows)
      const s = this.shown.get(a.id)
      if (s === undefined) { this.shown.set(a.id, { text: a.activity, at: now }); continue }
      if (s.text === a.activity) continue
      if (now - s.at >= ACTIVITY_THROTTLE_MS) this.shown.set(a.id, { text: a.activity, at: now })
      else due = Math.min(due, s.at + ACTIVITY_THROTTLE_MS)
    }
    if (due < Infinity && !this.handles.has('shown')) this.at('shown', Math.max(1, due - now), () => { this.refresh() })
  }

  /** Finished agents fold after the linger (the mockup's 1 Hz `tickModel`), on one timer at the next deadline. */
  private scheduleFold(): void {
    const r = this.player.run; this.cancel('fold'); if (r === null) return
    let due = Infinity; const w = this.player.wall
    for (const a of r.agents) {
      if (a.gone === true || a.doneWall === null) continue
      if (a.status === 'done') due = Math.min(due, a.doneWall + lingerMs(r) - w)
      if (a.status === 'failed') due = Math.min(due, a.doneWall + 60000 / r.opts.speed - w)
    }
    if (due < Infinity) this.at('fold', Math.max(1, due + 1), () => { this.player.tick(this.timers.now()); this.refresh() })
  }

  private scheduleStream(): void {
    if (!this.player.streaming || this.handles.has('stream') || !this.host.visible) return
    this.at('stream', STREAM_TICK_MS, () => { this.player.streamTick(); this.refreshChat(); this.scheduleStream() })
  }

  /** A timer whose delay is in script time (divided by the speed). */
  private later(slot: Slot, ms: number, fn: () => void): void { this.at(slot, ms / this.player.opts.speed, fn) }
  /** A timer in real time; one per slot. */
  private at(slot: Slot, ms: number, fn: () => void): void {
    this.cancel(slot)
    this.handles.set(slot, this.timers.setTimeout(() => { this.handles.delete(slot); if (!this.disposed) fn() }, ms))
  }
  private cancel(slot: Slot): void { const h = this.handles.get(slot); if (h !== undefined) { this.timers.clearTimeout(h); this.handles.delete(slot) } }
  /**
   * Clears every scenario timer and settles what was waiting on one: an approval in flight is cancelled, delays resolve.
   * `keepChat` (Stop campaign) leaves the pending chat deliveries in place, as the mockup's `clearTimers` does; a start,
   * the boot and dispose clear them too (a delivery also checks it still belongs to the current run).
   */
  private clearAll(keepChat = false): void {
    this.runEpoch++
    for (const h of this.handles.values()) this.timers.clearTimeout(h)
    this.handles.clear()
    if (!keepChat) { for (const h of this.extra) this.timers.clearTimeout(h); this.extra.clear() }
    const settle = this.approveSettle; this.approveSettle = null; this.inFlight = false
    if (settle !== null) settle(this.fail('cancelled', 'The run changed before the approval was recorded.'))
    const waiting = [...this.delays]; this.delays.clear()
    for (const [h, resolve] of waiting) { this.timers.clearTimeout(h); resolve() }
  }
  /** Pending timer slots (tests). */
  pending(): string[] { return [...this.handles.keys()].sort() }

  private fail(code: string, message: string): ActionResult { return { ok: false, code, message } }
}

/* ---------------------------------------------------------------- the dev PaneActions stub */

export interface DevActionHooks {
  /** Short confirmations the mockup shows as a toast ("Design approved", "Sent to the planner", ...). */
  toast?: (text: string) => void
  /** "Answer in chat": focus the mini chat (full screen) or the main composer (docked). */
  focusChat?: () => void
  openAgent?: (agentId: string) => void
}

const ok = (src: DevSource): ActionResult => ({ ok: true, rev: src.get().snapshot?.rev ?? 0 })

/** The setup preview the mockup names ("aidlc/ 231 files, docs/ 17 files"); `choice` sets its profile and mode. */
export function setupPreview(workspace: string, choice?: RepoConfigValues): SetupPlan {
  const files: SetupPlan['files'] = []
  for (let i = 1; i <= 231; i++) files.push({ path: `aidlc/${i <= 9 ? ['aidlc.config.toml', 'task-tracker.md', 'core/gates.yml', 'core/lifecycle.md', 'templates/task.md', 'templates/plan.md', 'templates/review.md', 'agents/defaults/README.md', 'schemas/task.schema.json'][i - 1]! : `packs/file-${String(i).padStart(3, '0')}.md`}`, action: 'create' })
  for (let i = 1; i <= 17; i++) files.push({ path: `docs/${i === 1 ? 'requirements/README.md' : i === 2 ? 'design/README.md' : `architecture/adr-template-${String(i).padStart(2, '0')}.md`}`, action: 'create' })
  return { v: 1, kind: 'init', workspace, profile: choice?.profile ?? 'standard', mode: choice?.mode ?? 'orchestrated', agent: 'generic', count: files.length, files, notes: [] }
}

/** The mockup's "Why this order" paragraph (mockup leftHTML), the plan's overview prose. */
export const PLAN_OVERVIEW = 'The schema comes first because the writer and the audit log both read it. The backfill job and rate limiting have no dependencies, so they run beside it. The rollout task waits for everything it switches on.'
/** The plan file's body: `PLAN_OVERVIEW` under `## Overview` (A08c reads it with `overviewText`), then the task list. */
function planDoc(title: string): string {
  return `# ${title}\n\n## Overview\n\n${PLAN_OVERVIEW}\n\n## Tasks\n\n- Wave 1: the export schema, the writer and the audit log.\n- Wave 2: rate limiting and the backfill job.\n- Wave 3: the rollout.\n`
}

/** Delays of the settings actions (ms): a read, and a save (as long as the mockup's approval). */
export const CONFIG_LOAD_MS = 200
export const CONFIG_SAVE_MS = 700

export function createDevActions(src: DevSource, hooks: DevActionHooks = {}): PaneActions {
  const toast = (t: string) => { hooks.toast?.(t) }
  const p = src.player
  return {
    async approve(_a: Approval) { const res = await src.approve(); if (res.ok) toast('Design approved'); return res },
    async requestChanges(_a: Approval, note: string) { const res = src.requestChanges(note); if (res.ok) toast('Sent to the planner'); return res },
    answerInChat() { hooks.focusChat?.() },
    async resumeRun() { toast('Resumed'); src.start('general'); return ok(src) },
    async retryKit() {
      // mockup 'retryload' ("The plan could not be read"): no toast, the loading scenario starts again and, still
      // loading 1.2 s later, the run starts; mockup 'retry' (the kit card): a toast, and the run starts 1.2 s later
      // if the kit is still down
      const loading = p.scenario === 'loading'
      if (loading) src.start('loading'); else toast('Retrying the kit')
      const epoch = src.epoch
      await src.delay(1200)
      if (src.epoch !== epoch) return { ok: false, code: 'cancelled', message: 'The run changed before the kit was retried.' }
      if (loading ? p.scenario === 'loading' && p.loading : p.run?.kitDown !== undefined) src.start('general')
      return ok(src)
    },
    async stopCampaign() { const res = src.stopCampaign(); if (res.ok) toast('Campaign stopped'); return res },
    async setup(preview: boolean, choice?: RepoConfigValues) {
      if (choice !== undefined) {
        const checked = validateRepoConfigValues(choice)
        if (!checked.ok) return { ok: false, code: 'bad-values', message: `The settings are not valid: ${checked.problems[0] ?? 'unknown problem'}` }
        if (choice.mode === 'orchestrated') return { ok: false, code: 'bad-values', message: NO_WORKFLOWS }
        // the host route (A11 setupValues, profileUnavailable(null, ...)): Strict is refused for a new repo before anything is written
        if (choice.profile === 'full') return { ok: false, code: 'needs-components', message: DEV_STRICT_NEW_REPO }
      }
      if (preview) return setupPreview(`/work/${p.run?.repo ?? 'billing-service'}`, choice)
      toast('Setting up AIDLC'); const epoch = src.epoch
      await src.delay(1000)
      if (src.epoch !== epoch) return { ok: false, code: 'cancelled', message: 'The run changed before set up finished.' }
      // no choice: the mockup's setup (the scripted runs' own settings); a choice held on the setup card is the new repo's
      if (choice !== undefined) src.adoptSetupChoice(choice)
      src.start('general'); return ok(src)
    },
    async loadConfig(): Promise<RepoConfig> {
      const epoch = src.epoch
      await src.delay(CONFIG_LOAD_MS)
      if (src.epoch !== epoch) throw new Error('The run changed before the settings were read. Open them again.')
      return src.readConfig()
    },
    async saveConfig(config: RepoConfig, values: RepoConfigValues): Promise<ActionResult> {
      const epoch = src.epoch
      await src.delay(CONFIG_SAVE_MS)
      if (src.epoch !== epoch) return { ok: false, code: 'cancelled', message: 'The run changed before the settings were saved. Open them again.' }
      return src.writeConfig(config, values)
    },
    turnOn() { src.start('general') },
    openFile(path: string) { toast(`Opened ${path}`) },
    openAgent(agentId: string) { hooks.openAgent?.(agentId) },
    async fetchTask(id: number): Promise<TaskDetail> {
      const r = p.run; const t = r?.tasks.find(x => x.id === id)
      if (r === null || r === undefined || t === undefined) return { v: 1, id, task: null, findings: [], acceptance: [], overview: null, as_of: null }
      const findings: TaskDetail['findings'] = []
      const modes = src.savedConfig?.gates ?? null
      for (const g of GATES) {
        const gs = t.gates[g.id]; if (gs.finding === undefined || gs.finding === '') continue
        if (modes !== null && modes[GATE_TABLE.find(x => x.id === g.id)!.key] === 'off') continue   // an Off gate has no findings
        findings.push({ level: gs.status === 'warn' ? 'warning' : 'error', message: gs.finding, location: null, gate: GATE_TABLE.find(x => x.id === g.id)!.key })
      }
      return { v: 1, id, task: toTask(r, t, modes), findings, acceptance: t.subs.map(s => ({ text: s.title, done: s.done >= s.total })), overview: null, as_of: iso(r.check.at ?? r.clock) }
    },
    async fetchDoc(path: string) {
      if (path.startsWith('aidlc/plans/')) return planDoc(p.run?.title ?? 'Export job timeouts')
      return `# ${path.split('/').at(-1) ?? path}\n\nStand-in text for ${path} in the dev harness.\n`
    },
    async fetchRequirement(id: string): Promise<RequirementDetail> {
      const r = p.run; const q = r?.reqs.find(x => x.id === id)
      const req = q === undefined || r === null || r === undefined ? null : { id: q.id, title: q.title, file: 'docs/requirements/export.md', covered: q.covered, tasks: r.tasks.filter(t => t.reqs.includes(id)).map(t => t.id) }
      const tests: RequirementDetail['tests'] = q?.covered === 'passed' ? [{ id: `TEST-0${id.slice(-2)}-01`, file: null, status: 'passed' }] : q?.covered === 'static' ? [{ id: `TEST-0${id.slice(-2)}-01`, file: null, status: 'static' }] : []
      return { v: 1, id, requirement: req, text: q?.title ?? '', tests, as_of: r === null || r === undefined ? null : iso(r.clock) }
    },
    async fetchUnit(id: string): Promise<UnitEvidence> {
      const c = p.run?.campaign; const u = c?.units.find(x => x.name === id || String(x.idx) === id)
      if (u === undefined) throw new Error(`no unit ${id}`)
      const eqOk = ['reviewing', 'verified', 'integrated'].includes(u.state); const done = u.state === 'verified' || u.state === 'integrated'
      const level = u.state === 'parked' ? 'parked' : done ? 'differential+fuzz' : u.state === 'reviewing' ? 'differential' : u.state === 'captured' ? 'tests-only' : 'static'
      const short = u.name.split('::')[1] ?? u.name
      return {
        v: 1, id: u.name, name: u.name, module: u.mod, state: u.state, level,
        tests: { carried: done ? Math.round(u.pairs / 40) : 0, generated: 0, passed: done ? Math.round(u.pairs / 40) : 0, failed: 0 },
        golden: eqOk ? { matched: u.pairs, total: u.pairs } : u.state === 'failed' ? { matched: u.pairs - 3, total: u.pairs } : { matched: 0, total: 0 },
        coverage_src: eqOk ? 60 + (u.idx % 35) : null, fuzz_seconds: done ? 60 : 0,
        mismatches: u.state === 'failed' && u.msg !== undefined && u.msg !== null ? [{ input: 'input 217', expected: '-0.0', got: '0.0' }] : [],
        compile_rounds: u.round, lint_warnings: 0, unsafe: { blocks: UNSAFE.has(u.name) ? 1 : 0, justified: UNSAFE.has(u.name) ? 1 : 0 },
        attempts: Math.max(1, u.attempts + (u.state === 'failed' ? 0 : 1)), model: MODEL, tokens: 0, duration_ms: 0,
        source_hash: null, source_files: [`src/${u.mod}/${short}.cpp`], target_files: [`src/${u.mod}/${short}.rs`], network: [], as_of: iso(p.run?.clock ?? START),
      }
    },
  }
}
