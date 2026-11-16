/**
 * The kit queue of one workspace (MASTER-PLAN A.3 Scheduler, D.2 "Kit calls", "Turn path").
 *   - `status` and `resume` are single flight and coalesced: a change during a call schedules
 *     exactly one more (the runner's `fresh` share), and starts are at least 2 s apart under churn
 *     (30 s for a backstop while the watcher reports every change itself: `refreshStatus(ms)`;
 *     two starts, so 4 kit processes a minute, which leaves 2 of the 6 for the prompt log).
 *   - `check` runs per gate, only for gates whose inputs changed, after 5 s of quiet. The quiet is
 *     counted over the changes that touch a gate: a burst that touches none (the prompt log, a
 *     campaign ledger) and a backstop leave a pending timer alone (a backstop pulls one due more
 *     than 5 s away in to 5 s), and the wait is at most 30 s from the first mark, so a busy
 *     campaign never starves a changed gate. Never two at
 *     once (one lane carries every check: the quiet drain, a request, the `aidlc_check` tool),
 *     cancellable, and cached by a fingerprint (git HEAD plus the newest modification time, the
 *     file count and a (path, mtime, size) hash of the gate's inputs; for validation also its
 *     `--results` spec). A full `check` runs only on request (task close-out, run finish, Retry).
 *     A check whose answer could not be used (a failure, a refusal, output that cannot be read)
 *     leaves its gate marked stale, and unreadable output marks the kit (the old result is shown
 *     with its time, never as current).
 *   - Nothing here is awaited on a turn path; every call has the runner's timeout, and a failure
 *     sets the kit state (reason, time) while the last results stay, labelled with their time.
 *   - A workspace that is not set up (no `aidlc/aidlc.config.toml`) gets no kit call at all: the
 *     kit answers "config not found" with a non-zero exit, which the runner counts against the
 *     workspace's circuit, so two refreshes would open it and the person's Set up click would be
 *     refused for a minute (INT-w78-a1 failure 2). Its results and call failures are dropped.
 */

import { GATE_KEYS } from '../contract/index.js'
import type { GateKey, Iso, Reason } from '../contract/index.js'
import { KIT_TIMEOUTS } from '../kit/index.js'
import type { KitCall, KitOutcome, KitRunner } from '../kit/index.js'
import { safeName } from '../campaign/util.js'
import { CONFIG_PATH, gateChecks, readCheck, readResume, readStatus } from '../snapshot/index.js'
import type { KitInputs } from '../snapshot/index.js'
import type { Clock } from './publish.js'
import { systemClock } from './publish.js'

export const STATUS_MIN_INTERVAL_MS = 2_000
/**
 * `status` + `resume` for backstops (turn ends, commands) while the watcher is reliable: at most
 * one start per 30 s. Two starts are 4 kit processes in any minute, so the D.2 steady state (at
 * most 6 a minute) keeps room for two prompt log calls (defects/pass-7-r3.md N4).
 */
export const BACKSTOP_STATUS_INTERVAL_MS = 30_000
export const CHECK_QUIET_MS = 5_000
/** The longest a gate marked for its quiet check waits while gate inputs keep changing (N5). */
export const CHECK_MAX_WAIT_MS = 30_000
/** The kit call layer refuses a `--results` value longer than this (args.ts TEXT_MAX). */
export const RESULTS_SPEC_MAX = 2_000

/** Why a kit call was not made: the workspace has no AIDLC config yet (never counted on the circuit). */
export const NOT_SET_UP_REASON: Reason = {
  code: 'not-installed',
  message: 'AIDLC is not set up in this workspace yet. The person sets it up from the AIDLC pane or with /aidlc init.',
}

/** The answer to a kit call skipped because the workspace is not set up: no process, not counted. */
export function notSetUpOutcome(kind: KitCall['kind']): KitOutcome {
  return { ok: false, kind, reason: NOT_SET_UP_REASON, code: null, stdout: '', stderr: '', ms: 0, counted: false }
}

/** The JUnit files of one campaign (B.5), as a workspace-relative glob the kit reads. */
export const campaignJunitGlob = (id: string): string => `.cortex/aidlc/campaigns/${safeName(id)}/junit/*.xml`
/** The campaign folder a gate input names (its JUnit files feed the validation gate). */
export const campaignJunitDir = (id: string): string => `.cortex/aidlc/campaigns/${safeName(id)}/junit`

/** A pattern the kit call layer passes as given: relative, inside the workspace, no control character. */
function plainPattern(value: string): boolean {
  if (value === '' || value.trim() !== value) return false
  if ([...value].some(ch => ch < ' ' || ch === '\u007f')) return false
  if (/^[\\/~]/u.test(value) || /^[A-Za-z]:/u.test(value)) return false
  return !value.split(/[\\/]/u).includes('..')
}

/**
 * The `--results` value of a check that runs the validation gate while campaigns run in the
 * workspace (requests A13 item 8): the repo's own `[paths].test_results` (the kit reads `--results`
 * instead of it, so it is carried along) plus each campaign's `junit/*.xml`. null, so the kit reads
 * its own setting unchanged, when no campaign runs, or when a repo pattern is one the call layer
 * would refuse (absolute, outside the workspace) or the value would be too long: never less
 * evidence than the kit reads by itself.
 */
export function campaignResultsSpec(repo: unknown, campaignIds: readonly string[]): string | null {
  if (campaignIds.length === 0) return null
  const items = typeof repo === 'string' ? [repo] : Array.isArray(repo) ? repo.filter((v): v is string => typeof v === 'string') : []
  // The kit splits each entry on commas and trims the parts (verifiers/test_results.py `patterns`).
  const parts: string[] = []
  for (const item of items) for (const part of item.split(',')) { const trimmed = part.trim(); if (trimmed !== '') parts.push(trimmed) }
  if (!parts.every(plainPattern)) return null
  for (const id of [...new Set(campaignIds)].sort()) {
    const glob = campaignJunitGlob(id)
    if (!parts.includes(glob)) parts.push(glob)
  }
  const spec = parts.join(',')
  return spec.length > RESULTS_SPEC_MAX ? null : spec
}

/** The kit's prompt log (kit `log.py`): written at every governed turn, read by no gate verdict and no body block (P3-8). */
export const promptLogDir = (aidlcRoot: string): string => `${aidlcRoot.replace(/\\/gu, '/').replace(/\/+$/u, '')}/prompt`

/** A call that gave nothing to use: it failed (recorded on the kit state), was refused or was cancelled. */
const UNUSED: unique symbol = Symbol('unused')

/** The time of the newest gate result in hand (what the pane's "as of" labels show), or null. */
export function newestCheckAt(checks: KitInputs['checks'] | undefined): Iso | null {
  let newest: Iso | null = null
  for (const key of GATE_KEYS) {
    const at = checks?.[key]?.at
    if (typeof at === 'string' && (newest === null || Date.parse(at) > Date.parse(newest))) newest = at
  }
  return newest
}

/** Workspace-relative path prefixes each gate reads (the kit's verifiers, coarsely). */
export function gateInputs(aidlcRoot: string, paths: { requirements?: string | null; design?: string | null }): Record<GateKey, string[]> {
  const a = aidlcRoot
  const req = paths.requirements ?? 'docs/requirements'
  const des = paths.design ?? 'docs/design'
  return {
    intake: [req, `${a}/tasks`],
    design: [des, `${a}/tasks`, `${a}/reviews`],
    planning: [`${a}/plans`, `${a}/tasks`, `${a}/task-tracker.md`],
    implementation: [`${a}/tasks`, `${a}/reviews`, `${a}/agent-handoffs`],
    validation: [`${a}/tasks`, `${a}/reviews`, req],
    integration: [`${a}/reviews`, `${a}/tasks`],
    deployment: [`${a}/tasks`, `${a}/reviews`],
    audit: [a],
  }
}

/**
 * Gates a burst of changed paths touches; the config or a null (unknown) path touches every gate.
 * A path under an `ignored` prefix (the prompt log) touches none.
 */
export function gatesTouched(paths: readonly (string | null)[], inputs: Record<GateKey, string[]>, configPath: string, ignored: readonly string[] = []): GateKey[] {
  const out = new Set<GateKey>()
  for (const path of paths) {
    if (path !== null && ignored.some(prefix => path === prefix || path.startsWith(`${prefix}/`))) continue
    if (path === null || path === configPath) return [...GATE_KEYS]
    for (const key of GATE_KEYS) {
      if (inputs[key].some(prefix => path === prefix || path.startsWith(`${prefix}/`))) out.add(key)
    }
  }
  return GATE_KEYS.filter(key => out.has(key))
}

export interface KitState {
  ok: boolean
  /** Why the kit is not ok (lookup, Python, timeout, exit, unreadable output, circuit). */
  reason: Reason | null
  /** When the failure happened, and the call that failed. */
  failedAt: Iso | null
  failedCall: string | null
  failedSeconds: number | null
  /** Time of the newest result in hand (any call). */
  asOf: Iso | null
}

export interface SchedulerOptions {
  root: string
  runner: KitRunner
  /** The kit results or the kit state changed: rebuild the bodies (no file changed). */
  changed: () => void
  /**
   * Fingerprint of a gate's evidence (`head|mtime`, validation also `|results spec`; HEAD stays the
   * first `|` part); the same string means "nothing changed".
   */
  fingerprint: (gate: GateKey) => Promise<string>
  /**
   * The prints of several gates from one walk (each file read once, HEAD read once: R4-4). Absent:
   * `fingerprint` per gate. A gate missing from the answer is printed alone.
   */
  fingerprints?: (gates: readonly GateKey[]) => Promise<ReadonlyMap<GateKey, string>>
  /** Gates that are not off (unknown: every gate). */
  enabled?: () => readonly GateKey[]
  inputs?: () => Record<GateKey, string[]>
  configPath?: string
  /** Workspace-relative prefixes whose changes touch no gate (the prompt log). */
  ignored?: () => readonly string[]
  /**
   * Called once for each kit call this queue starts by itself (`status`, `resume`, the quiet gate
   * checks, a full check); never for `runExclusive` (the model's `aidlc_check` tool). The runtime
   * counts host-initiated kit calls with it (D.2 "Kit calls").
   */
  hostCall?: (kind: KitCall['kind']) => void
  /**
   * The `--results` value for a check that runs the validation gate (the gate alone or a full
   * check): the campaign JUnit files (`campaignResultsSpec`); null leaves the kit's own setting.
   */
  results?: () => Promise<string | null> | string | null
  /**
   * Whether the workspace is set up (its `aidlc/aidlc.config.toml` exists). False: no `status`,
   * `resume` or `check` is run (see the file comment). Absent, or a source that throws: set up.
   */
  installed?: () => Promise<boolean> | boolean
  clock?: Clock
  now?: () => Iso
}

/** One full check: its promise (callers join it) and the input generation it started at. */
interface FullCheck { promise: Promise<void>; generation: number }

export class KitScheduler {
  readonly kit: Required<Pick<KitInputs, 'checks'>> & KitInputs = { status: null, resume: null, checks: {} }
  state: KitState = { ok: true, reason: null, failedAt: null, failedCall: null, failedSeconds: null, asOf: null }
  readonly counts = { status: 0, resume: 0, checks: 0, skippedByFingerprint: 0, resultsPassed: 0, skippedNotSetUp: 0 }
  private readonly clock: Clock
  private readonly isoNow: () => Iso
  private lastStatusStart = Number.NEGATIVE_INFINITY
  private statusTimer: unknown = null
  /** When the armed status timer fires (the earliest wanted start). */
  private statusDue = Number.POSITIVE_INFINITY
  private statusFlight: Promise<void> | null = null
  private statusAgain = false
  /** Gates whose evidence is known to have changed (a watcher burst, an unusable answer): the pane's "out of date". */
  private dirty = new Set<GateKey>()
  /**
   * Gates a backstop asked to look at (R4-2): nothing is known to have changed, so they are not
   * stale and move no generation. The drain checks one only when its print changed.
   */
  private probe = new Set<GateKey>()
  private quietTimer: unknown = null
  /** When the pending quiet timer was first armed (the first dirty mark it waits for): the cap of its restarts. */
  private quietSince = 0
  /** When the pending quiet timer fires (meaningful only while `quietTimer` is set). */
  private quietDue = 0
  /** The check running now (for `inFlight`); set synchronously when its turn on the lane starts. */
  private checking: { gate: GateKey | 'all'; controller: AbortController } | null = null
  /** The one check lane: every check (quiet drain, request, tool) runs on it, one at a time. */
  private laneBusy = false
  private readonly laneQueue: (() => void)[] = []
  /** The single drain in flight, and whether the quiet timer fired again while it ran. */
  private draining: Promise<void> | null = null
  private drainAgain = false
  private fingerprints = new Map<GateKey, string>()
  private fullRunning = false
  /** Moves on every `filesChanged` that touches a gate: a running full check joined only at the same value. */
  private generation = 0
  /** The full check running now, and the one waiting for the lane (P3R2-3). */
  private fullFlight: FullCheck | null = null
  private fullQueued: FullCheck | null = null
  private disposed = false

  constructor(private readonly options: SchedulerOptions) {
    this.clock = options.clock ?? systemClock
    this.isoNow = options.now ?? (() => new Date(this.clock.now()).toISOString())
  }

  /** In-flight checks for the builder (`running` per task gate). */
  inFlight(): Partial<Record<GateKey, 'all'>> {
    if (this.checking === null) return {}
    if (this.checking.gate === 'all') return Object.fromEntries(GATE_KEYS.map(key => [key, 'all'])) as Partial<Record<GateKey, 'all'>>
    return { [this.checking.gate]: 'all' }
  }

  get checkState(): { running: boolean; stale: boolean } {
    return { running: this.fullRunning, stale: this.dirty.size > 0 }
  }

  get pendingChecks(): readonly GateKey[] { return [...this.dirty] }

  /**
   * `status` + `resume`, at most one start per `minIntervalMs` (2 s for a change, 30 s for a
   * backstop while the watcher is reliable); a change while one runs gets exactly one more after
   * it (a backstop does not: the run in flight is fresh enough). A wanted start inside the spacing
   * arms one timer at the earliest wanted time; a start meanwhile covers it.
   */
  refreshStatus(minIntervalMs: number = STATUS_MIN_INTERVAL_MS): Promise<void> {
    if (this.disposed) return Promise.resolve()
    if (this.statusFlight !== null) {
      // Exactly one more run after the one in flight, however many changes arrive meanwhile.
      if (minIntervalMs <= STATUS_MIN_INTERVAL_MS) this.statusAgain = true
      return this.statusFlight
    }
    const now = this.clock.now()
    const wait = this.lastStatusStart + Math.max(STATUS_MIN_INTERVAL_MS, minIntervalMs) - now
    if (wait > 0) {
      const due = now + wait
      if (this.statusTimer === null || due < this.statusDue) {
        if (this.statusTimer !== null) this.clock.clearTimeout(this.statusTimer)
        this.statusDue = due
        this.statusTimer = this.clock.setTimeout(() => {
          this.statusTimer = null
          this.statusDue = Number.POSITIVE_INFINITY
          void this.refreshStatus()
        }, wait)
      }
      return Promise.resolve()
    }
    // This start covers any start the timer was armed for.
    if (this.statusTimer !== null) { this.clock.clearTimeout(this.statusTimer); this.statusTimer = null; this.statusDue = Number.POSITIVE_INFINITY }
    this.lastStatusStart = now
    const flight = this.runStatus().finally(() => {
      if (this.statusFlight === flight) this.statusFlight = null
      if (this.statusAgain && !this.disposed) {
        this.statusAgain = false
        void this.refreshStatus()
      }
    })
    this.statusFlight = flight
    return flight
  }

  private async runStatus(): Promise<void> {
    const ready = this.setUp()
    if (!(typeof ready === 'boolean' ? ready : await ready)) { this.notSetUp(); return }
    if (this.disposed) return
    const [status, resume] = await Promise.all([
      this.call({ kind: 'status' }, 'aidlc status', KIT_TIMEOUTS.status),
      this.call({ kind: 'resume' }, 'aidlc resume', KIT_TIMEOUTS.resume),
    ])
    this.counts.status += 1
    this.counts.resume += 1
    if (this.disposed) return
    const at = this.isoNow()
    let changed = false
    if (status !== null && status !== UNUSED) {
      const value = readStatus(status)
      if (value !== null) { this.kit.status = { value, at }; changed = true }
    }
    if (resume !== null && resume !== UNUSED) {
      const value = readResume(resume)
      if (value !== null) { this.kit.resume = { value, at }; changed = true }
    }
    if (changed) this.state = { ...this.state, asOf: at }
    this.options.changed()
  }

  /**
   * Is the workspace set up? (No `installed` source, or one that throws or rejects: yes, as
   * before.) Synchronous whenever the source is (the hub's is, and so is "no source"): callers
   * await only a thenable, so a check still marks itself in flight before its first await.
   */
  private setUp(): boolean | Promise<boolean> {
    const source = this.options.installed
    if (source === undefined) return true
    let answer: Promise<boolean> | boolean
    try { answer = source() } catch { return true }
    if (typeof answer === 'boolean') return answer
    return Promise.resolve(answer).then(value => value, () => true)
  }

  /**
   * A kit call skipped because the workspace is not set up: the kit results of an earlier install
   * and any failure of this queue's own calls no longer apply (the pane shows the setup card, not a
   * kit problem). The kit location and Python problems are the runtime's and stay. Tells the
   * bodies only when something was dropped, so a poke on a fresh repo rebuilds nothing.
   */
  private notSetUp(): void {
    this.counts.skippedNotSetUp += 1
    if (this.disposed) return
    let changed = false
    if ((this.kit.status ?? null) !== null || (this.kit.resume ?? null) !== null) { this.kit.status = null; this.kit.resume = null; changed = true }
    for (const key of GATE_KEYS) if (this.kit.checks[key] !== undefined) { delete this.kit.checks[key]; changed = true }
    this.fingerprints.clear()
    this.dirty.clear()
    this.probe.clear()
    if (!this.state.ok && (this.state.failedCall ?? '').startsWith('aidlc ')) { this.clearFailure(); changed = true }
    if (changed) this.options.changed()
  }

  /**
   * Files changed: mark the touched gates and check them after 5 s of quiet (N5). The quiet is
   * counted over changes that touch a gate: only such a burst restarts a pending timer, and never
   * past `CHECK_MAX_WAIT_MS` from the first mark the timer waits for. A burst that touches no gate
   * (the prompt log, a campaign ledger) and a backstop (`backstop`: nothing is known to have
   * changed; every gate is probed for its fingerprinted check, R4-2: a probed gate is not stale,
   * moves no generation, and is checked only when its print changed) leave a pending timer alone, with
   * one exception: a backstop that finds the timer due more than 5 s away (the long one, below)
   * re-arms it at 5 s, so a change only a backstop can see (HEAD after a commit, a watcher that
   * missed an event) is checked 5 s after it, as with no timer pending. With no timer pending, a
   * backstop or a touched gate arms the 5 s one; a burst that touched nothing arms the long one
   * (a gate left stale by an unusable answer is asked again, at a slow pace).
   */
  filesChanged(paths: readonly (string | null)[], backstop = false): void {
    if (this.disposed) return
    const inputs = this.options.inputs?.() ?? gateInputs('aidlc', {})
    const enabled = new Set(this.options.enabled?.() ?? GATE_KEYS)
    const ignored = this.options.ignored?.() ?? []
    let touched = false
    for (const gate of gatesTouched(paths, inputs, this.options.configPath ?? CONFIG_PATH, ignored)) {
      if (!enabled.has(gate)) continue
      // A backstop knows of no change: the gate is probed (checked only if its print moved), not stale.
      if (backstop) { if (!this.dirty.has(gate)) this.probe.add(gate) } else { this.dirty.add(gate); this.probe.delete(gate); touched = true }
    }
    if (touched) this.generation += 1
    if (this.dirty.size === 0 && this.probe.size === 0) return
    const now = this.clock.now()
    let wait = CHECK_QUIET_MS
    if (this.quietTimer !== null) {
      if (backstop) {
        // Due within 5 s already: left as it is. Later (the 30 s one of an untouched burst): pulled
        // in to 5 s, which is before its old due time and so never past the cap.
        if (this.quietDue <= now + CHECK_QUIET_MS) return
      } else {
        if (!touched) return
        wait = Math.max(0, Math.min(CHECK_QUIET_MS, this.quietSince + CHECK_MAX_WAIT_MS - now))
      }
      this.clock.clearTimeout(this.quietTimer)
    } else {
      this.quietSince = now
      if (!touched && !backstop) wait = CHECK_MAX_WAIT_MS
    }
    this.quietDue = now + wait
    this.quietTimer = this.clock.setTimeout(() => { this.quietTimer = null; void this.drain() }, wait)
  }

  /**
   * The check lane: `task` starts now when the lane is free (synchronously, so its first step
   * runs before this returns), else after every task queued before it. Every check runs on it, so
   * two checks never overlap, whoever asked (quiet drain, request, tool).
   */
  private onLane<T>(task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const start = (): void => {
        this.laneBusy = true
        let run: Promise<T>
        try { run = task() } catch (error) { run = Promise.reject(error) }
        void run.then(resolve, reject).finally(() => {
          const next = this.laneQueue.shift()
          if (next !== undefined) next()
          else this.laneBusy = false
        })
      }
      if (this.laneBusy) this.laneQueue.push(start)
      else start()
    })
  }

  /**
   * The prints of `gates` from one walk (`options.fingerprints`), else one `fingerprint` call per
   * gate. A gate whose print could not be taken is left out (the caller treats it as changed).
   */
  private async printsOf(gates: readonly GateKey[]): Promise<Map<GateKey, string>> {
    const out = new Map<GateKey, string>()
    if (gates.length === 0) return out
    if (this.options.fingerprints !== undefined) {
      try {
        for (const [gate, print] of await this.options.fingerprints(gates)) if (gates.includes(gate)) out.set(gate, print)
      } catch { /* each gate alone below */ }
    }
    for (const gate of gates) {
      if (out.has(gate)) continue
      try { out.set(gate, await this.options.fingerprint(gate)) } catch { /* left out: checked */ }
    }
    return out
  }

  /** The gates a full check judges: every enabled one. */
  private enabledGates(): GateKey[] {
    const enabled = new Set(this.options.enabled?.() ?? GATE_KEYS)
    return GATE_KEYS.filter(key => enabled.has(key))
  }

  /**
   * Run the gates that were dirty when the quiet timer fired, one lane turn each. Only one drain is
   * in flight: a timer that fires while it runs makes it go round once more (with the gates dirty
   * by then), instead of starting a second loop.
   */
  private drain(): Promise<void> {
    if (this.draining !== null) {
      this.drainAgain = true
      return this.draining
    }
    const run = (async () => {
      do {
        this.drainAgain = false
        const gates = GATE_KEYS.filter(key => this.dirty.has(key) || this.probe.has(key))
        if (gates.length === 0) continue
        // One walk for the whole round (R4-4). A print taken before the lane turn is safe: an input
        // that changes later gives another print at the next drain.
        const prints = await this.printsOf(gates)
        for (const gate of gates) {
          if (this.disposed) return
          await this.onLane(async () => {
            // A full check or a tool result may have taken the gate meanwhile.
            const wasDirty = this.dirty.delete(gate)
            const wasProbed = this.probe.delete(gate)
            if (this.disposed || (!wasDirty && !wasProbed)) return
            // No print (the walk failed): treated as changed.
            const print = prints.get(gate) ?? String(this.clock.now())
            if (this.fingerprints.get(gate) === print && this.kit.checks[gate] !== undefined) {
              this.counts.skippedByFingerprint += 1
              return
            }
            await this.runCheck(gate, print)
          })
        }
      } while (this.drainAgain && !this.disposed)
    })().finally(() => {
      this.draining = null
      if (!this.disposed) this.options.changed()
    })
    this.draining = run
    return run
  }

  /**
   * Run one gate now, or every gate (`undefined`): task close-out, run finish, Retry, `/aidlc check`.
   * Waits its turn on the lane. Full checks are coalesced (P3R2-3, D.2 "Kit calls"): one asked for
   * while another full check waits for the lane joins that one; one asked for while a full check
   * runs joins it when no gate input changed since it started (the running check already reads
   * what the caller saw: every re-read of the files follows a `filesChanged`), and otherwise queues
   * one more, which later callers join. So a burst of task closes, two sessions closing the same
   * task, and the finish behind them cost at most two full checks.
   */
  check(gate?: GateKey): Promise<void> {
    if (this.disposed) return Promise.resolve()
    if (gate !== undefined) return this.checkOnLane(gate, null)
    if (this.fullQueued !== null) return this.fullQueued.promise
    if (this.fullFlight !== null && this.fullFlight.generation === this.generation) return this.fullFlight.promise
    const entry: FullCheck = { promise: Promise.resolve(), generation: this.generation }
    let started = false
    entry.promise = this.checkOnLane(undefined, () => {
      started = true
      if (this.fullQueued === entry) this.fullQueued = null
      entry.generation = this.generation
      this.fullFlight = entry
    }).finally(() => {
      if (this.fullFlight === entry) this.fullFlight = null
      if (this.fullQueued === entry) this.fullQueued = null
    })
    // Still waiting for the lane: later full checks join it.
    if (!started) this.fullQueued = entry
    return entry.promise
  }

  private checkOnLane(gate: GateKey | undefined, onStart: (() => void) | null): Promise<void> {
    return this.onLane(async () => {
      if (this.disposed) return
      onStart?.()
      let before: GateKey[] = []
      if (gate === undefined) {
        before = [...this.dirty]
        this.dirty.clear()
        this.probe.clear()
        if (this.quietTimer !== null) { this.clock.clearTimeout(this.quietTimer); this.quietTimer = null }
      } else {
        this.dirty.delete(gate)
        this.probe.delete(gate)
      }
      // The prints are taken before the kit call and kept for the gates the answer judged (R4-3), so
      // the next backstop asks the kit nothing when no input changed.
      // A full check takes them once it shows as running (it is marked before its first await).
      if (gate === undefined) { await this.runCheck('all', null, before, 'take'); return }
      const prints = await this.printsOf([gate])
      await this.runCheck(gate, prints.get(gate) ?? null, before, prints)
    }).finally(() => { if (!this.disposed) this.options.changed() })
  }

  /**
   * One check on the lane (the caller holds it); marks the gate in flight from its first line.
   * `before`: for a full check, the gates that were waiting for their quiet check when it started.
   * When the answer cannot be used (the call failed, was refused or cancelled, or its output cannot
   * be read), the gate (a full check: those waiting gates) is marked stale again, so the old result
   * keeps its stale mark and the next drain checks it; output that cannot be read also marks the
   * kit (a failure of this call, cleared by its next success).
   */
  private async runCheck(gate: GateKey | 'all', print: string | null, before: readonly GateKey[] = [], given: ReadonlyMap<GateKey, string> | 'take' = new Map()): Promise<void> {
    // No await unless the source is async: `checking` must be set before this yields.
    const ready = this.setUp()
    if (!(typeof ready === 'boolean' ? ready : await ready)) { this.notSetUp(); return }
    if (this.disposed) return
    const controller = new AbortController()
    this.checking = { gate, controller }
    if (gate === 'all') this.fullRunning = true
    this.options.changed()
    const label = gate === 'all' ? 'aidlc check' : `aidlc check --gate ${gate}`
    const unused = (keys: readonly GateKey[] = gate === 'all' ? before : [gate]): void => {
      if (this.disposed) return
      const enabled = new Set(this.options.enabled?.() ?? GATE_KEYS)
      for (const key of keys) {
        // Its print is forgotten too, so the next drain asks the kit even when no input changed.
        this.fingerprints.delete(key)
        if (enabled.has(key)) this.dirty.add(key)
      }
    }
    try {
      // A full check's prints, taken before the kit call (R4-3).
      const prints = given === 'take' ? await this.printsOf(this.enabledGates()) : given
      const call = await this.withResults(gate === 'all' ? { kind: 'check' } : { kind: 'check', gate })
      if (this.disposed) return
      const json = await this.call(call, label, gate === 'all' ? KIT_TIMEOUTS.checkFull : KIT_TIMEOUTS.checkGate, controller.signal)
      this.counts.checks += 1
      if (this.disposed) return
      if (json === UNUSED) { unused(); return }
      const parsed = json === null ? null : readCheck(json)
      // `readCheck` takes any JSON object; one with no known gate is no check result (as `acceptCheck`).
      if (parsed === null || parsed.gates.length === 0) {
        unused()
        this.state = {
          ...this.state, ok: false, failedAt: this.isoNow(), failedCall: label, failedSeconds: null,
          reason: { code: 'kit-output', message: 'The check output could not be read.' },
        }
        return
      }
      const at = this.isoNow()
      const anyPrint = print ?? [...prints.values()][0] ?? null
      const results = gateChecks(parsed, at, anyPrint === null ? null : anyPrint.split('|')[0] ?? null)
      for (const key of GATE_KEYS) {
        const result = results[key]
        if (result === undefined) continue
        this.kit.checks[key] = result
      }
      if (gate === 'all') {
        // Each judged gate keeps the print taken before the call; any other gate forgets its own.
        for (const key of GATE_KEYS) {
          const taken = prints.get(key)
          if (results[key] !== undefined && taken !== undefined) this.fingerprints.set(key, taken)
          else this.fingerprints.delete(key)
        }
        // A waiting gate the answer did not judge stays waiting (its old result keeps the stale mark).
        const missed = before.filter(key => results[key] === undefined)
        if (missed.length > 0) unused(missed)
      } else if (results[gate] === undefined) {
        // The kit did not judge the gate it was asked for: no print, so a skip never hides it.
        unused()
      } else if (print !== null) {
        this.fingerprints.set(gate, print)
      }
      this.state = { ...this.state, asOf: at }
    } finally {
      if (this.checking?.controller === controller) this.checking = null
      if (gate === 'all') this.fullRunning = false
    }
  }

  /**
   * A check asked for outside the schedule (the `aidlc_check` tool): it waits its turn on the
   * lane, so it never runs beside a scheduled check, and a readable result becomes the newest for
   * its gates (feeding the pane). The outcome comes back as the kit gave it; a failure here does
   * not mark the kit broken (the caller reports it).
   */
  runExclusive(asked: Extract<KitCall, { kind: 'check' }>, signal?: AbortSignal): Promise<KitOutcome> {
    return this.onLane(async () => {
      // Not set up: the kit would only say "config not found", and the runner would count it.
      const ready = this.setUp()
      if (!(typeof ready === 'boolean' ? ready : await ready)) { this.notSetUp(); return notSetUpOutcome('check') }
      const call = await this.withResults(asked)
      // Every enabled gate's print, taken before the run (one walk, R4-4) and kept for each gate the
      // answer judged (R4-3): a one-gate call whose answer covers more gates must not leave those
      // without a print, or the next backstop would run one kit process per gate with nothing changed.
      const prints = await this.printsOf(this.enabledGates())
      const controller = new AbortController()
      const abort = (): void => controller.abort()
      if (signal?.aborted === true) controller.abort()
      else signal?.addEventListener('abort', abort, { once: true })
      this.checking = { gate: call.gate ?? 'all', controller }
      this.options.changed()
      let accepted = false
      try {
        let outcome: KitOutcome
        try {
          outcome = await this.options.runner.run(this.options.root, call, { signal: controller.signal })
        } catch (error) {
          outcome = { ok: false, kind: 'check', reason: { code: 'kit-spawn', message: String(error) }, code: null, stdout: '', stderr: '', ms: 0, counted: true }
        }
        this.counts.checks += 1
        if (outcome.ok && outcome.json !== undefined) {
          const anyPrint = [...prints.values()][0]
          accepted = this.acceptCheck(outcome.json, anyPrint === undefined ? null : anyPrint.split('|')[0] ?? null, prints)
        }
        return outcome
      } finally {
        signal?.removeEventListener('abort', abort)
        if (this.checking?.controller === controller) this.checking = null
        if (!accepted && !this.disposed) this.options.changed()
      }
    })
  }

  /**
   * The check with the campaign JUnit files added when it runs the validation gate and campaigns
   * run here (`options.results`); a call that names its own results, another gate, or no campaign
   * goes unchanged. A failing `results` source leaves the call unchanged (the kit's own setting).
   */
  private async withResults(call: Extract<KitCall, { kind: 'check' }>): Promise<Extract<KitCall, { kind: 'check' }>> {
    if (this.options.results === undefined || call.results !== undefined) return call
    if (call.gate !== undefined && call.gate !== 'validation') return call
    let spec: string | null
    try { spec = await this.options.results() } catch { spec = null }
    if (spec === null || spec === '') return call
    this.counts.resultsPassed += 1
    return { ...call, results: spec }
  }

  /**
   * A check result obtained elsewhere: keep it as the newest. False, and nothing changes, when the
   * value is not a check result with at least one known gate (junk never clears a failure).
   * `prints`: the gates' prints taken before the call; a judged gate keeps its print (the next
   * backstop then asks nothing), a gate without one forgets the old print.
   */
  acceptCheck(json: unknown, head: string | null = null, prints?: ReadonlyMap<GateKey, string>): boolean {
    if (this.disposed) return false
    const parsed = readCheck(json)
    if (parsed === null || parsed.gates.length === 0) return false
    const at = this.isoNow()
    const results = gateChecks(parsed, at, head)
    const keys = GATE_KEYS.filter(key => results[key] !== undefined)
    if (keys.length === 0) return false
    for (const key of keys) {
      this.kit.checks[key] = results[key]!
      this.dirty.delete(key)
      this.probe.delete(key)
      const taken = prints?.get(key)
      if (taken !== undefined) this.fingerprints.set(key, taken)
      else this.fingerprints.delete(key)
    }
    if (!this.state.ok && (this.state.failedCall ?? '').startsWith('aidlc check')) this.clearFailure()
    this.state = { ...this.state, asOf: at }
    this.options.changed()
    return true
  }

  /**
   * One kit call: its JSON (null when it answered without any), or `UNUSED` when it failed (recorded
   * on the kit state; a refusal or a cancellation is recorded as nothing).
   */
  private async call(call: KitCall, label: string, timeoutMs: number, signal?: AbortSignal): Promise<unknown> {
    let outcome: KitOutcome
    try { this.options.hostCall?.(call.kind) } catch { /* a counter never stops a kit call */ }
    try {
      outcome = await this.options.runner.run(this.options.root, call, {
        ...signal === undefined ? {} : { signal },
        ...(call.kind === 'status' || call.kind === 'resume') ? { share: 'fresh' as const } : {},
      })
    } catch (error) {
      outcome = { ok: false, kind: call.kind, reason: { code: 'kit-spawn', message: String(error) }, code: null, stdout: '', stderr: '', ms: 0, counted: true }
    }
    if (outcome.ok) {
      // A success clears a failure of the same call (or any failure, for a full check): a kit whose
      // `status` hangs while `resume` answers is still shown as a problem.
      if (!this.state.ok && (this.state.failedCall === label || label === 'aidlc check')) this.clearFailure()
      return outcome.json ?? null
    }
    if (outcome.reason.code === 'cancelled') return UNUSED
    // A refusal (the kit declining a request) is not a broken kit; everything else is.
    if (outcome.reason.code !== 'kit-refused') {
      this.state = {
        ...this.state, ok: false, reason: outcome.reason, failedAt: this.isoNow(), failedCall: label,
        failedSeconds: outcome.reason.code === 'kit-timeout' ? Math.round(timeoutMs / 1000) : null,
      }
    }
    return UNUSED
  }

  private clearFailure(): void {
    this.state = { ...this.state, ok: true, reason: null, failedAt: null, failedCall: null, failedSeconds: null }
  }

  /**
   * Gate results kept from before a restart (the host's saved state, L3-aw1): taken for each gate
   * that has no result yet, with the print it was judged at, and every gate is probed, so the next
   * drain asks the kit only for a gate whose evidence changed since. The pane keeps the real time of
   * the last gate check instead of "never". Returns whether anything was taken.
   */
  restore(checks: NonNullable<KitInputs['checks']>, prints: Partial<Record<GateKey, string>>): boolean {
    if (this.disposed) return false
    let taken = false
    for (const key of GATE_KEYS) {
      const check = checks[key]
      if (check === undefined || this.kit.checks[key] !== undefined) continue
      this.kit.checks[key] = check
      const print = prints[key]
      if (typeof print === 'string') this.fingerprints.set(key, print)
      taken = true
    }
    if (!taken) return false
    this.filesChanged([null], true)
    this.options.changed()
    return true
  }

  /** The print each gate result in hand was judged at (saved with the results). */
  printsInHand(): Partial<Record<GateKey, string>> {
    const out: Partial<Record<GateKey, string>> = {}
    for (const [key, print] of this.fingerprints) if (this.kit.checks[key] !== undefined) out[key] = print
    return out
  }

  /** "Retry the kit": close the circuit and run everything once more. */
  async retry(): Promise<void> {
    this.options.runner.retry(this.options.root)
    this.clearFailure()
    this.lastStatusStart = Number.NEGATIVE_INFINITY
    // A full check that started before the retry never answers for it.
    this.generation += 1
    await this.refreshStatus()
    await this.check()
  }

  dispose(): void {
    this.disposed = true
    if (this.statusTimer !== null) this.clock.clearTimeout(this.statusTimer)
    if (this.quietTimer !== null) this.clock.clearTimeout(this.quietTimer)
    this.statusTimer = null
    this.quietTimer = null
    this.checking?.controller.abort()
  }
}
