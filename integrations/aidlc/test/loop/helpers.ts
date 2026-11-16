// Shared helpers of the loop suites (not a suite itself). The real host core (A10's runtime over
// the general workspace, from test/host/helpers.ts) with this package applied as its loop entry,
// a goal service that keeps the real phase rules (packages/goal/goal), fake ports, and a commit
// that refuses a re-entrant append the way `Session.commit` does. The settings save is A10's real
// `saveRepoConfig` over the in-memory workspace (a suite may set a canned answer instead), and
// `configKit` is a kit that acts on the config file like the real one. Nothing here writes to the
// disk, uses the network or a real process; the kit's config template is read from the package.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { GATE_TABLE } from '../../src/contract/index.js'
import { generalStatusJson, generalWorkspace } from '../fixtures/workspaces/general.js'
import type { EventLike, SessionLike } from '../../src/host/internal.js'
import { applyEdit, CONFIG_FILE, readConfigText, saveRepoConfig } from '../../src/host/config.js'
import type { SaveResult } from '../../src/host/config.js'
import { startLoop } from '../../src/host/loop/wire.js'
import type { LoopActions } from '../../src/host/loop/actions.js'
import type { LoopHost } from '../../src/host/loop/loop.js'
import { lastRunRecord } from '../../src/host/loop/ports.js'
import type { GoalBlock, GoalRefLike, GoalViewLike, HostMessageKind, LoopGoals, LoopPorts, OpenQuestion } from '../../src/host/loop/ports.js'
import { RUN_OBJECTIVE } from '../../src/host/loop/goal.js'
import type { Settings } from '../../src/host/settings.js'
import { activeAgent, flush, generalAnswer, isRoot, ok, packageRoot, setupHost } from '../host/helpers.js'
import type { Answer, FakeAgent, FakeSession, HostSetup } from '../host/helpers.js'

export { activeAgent, flush, RUN_OBJECTIVE }
export type { FakeAgent, FakeSession, HostSetup }

type Listener = (...args: unknown[]) => unknown

export interface Bus {
  on(name: string, listener: Listener): () => void
  emit(name: string, ...args: unknown[]): unknown[]
  count(name: string): number
}

export function bus(): Bus {
  const listeners = new Map<string, Set<Listener>>()
  return {
    on(name, listener) {
      let set = listeners.get(name)
      if (set === undefined) { set = new Set(); listeners.set(name, set) }
      set.add(listener)
      return () => { set!.delete(listener) }
    },
    emit(name, ...args) { return [...(listeners.get(name) ?? [])].map(listener => listener(...args)) },
    count: name => listeners.get(name)?.size ?? 0,
  }
}

export function reentrant(): Error {
  return new Error('session append cannot reenter while another append is being published')
}

const coded = (message: string, code: string): Error => Object.assign(new Error(message), { code })

/** The goal service with its real phase rules; each mutation commits a `goal/change` event. */
export class FakeGoals implements LoopGoals {
  readonly views = new Map<string, GoalViewLike>()
  readonly calls: { op: string; session: string }[] = []
  /** Throw GOAL_STALE_REVISION once on the next mutation. */
  staleOnce = false
  private next = 0
  constructor(private readonly changed: (session: SessionLike, operation: string, view: GoalViewLike) => void) {}

  get(agent: { session: SessionLike }): GoalViewLike | undefined { return this.views.get(agent.session.id) }

  private commit(agent: { session: SessionLike }, op: string, view: GoalViewLike): GoalViewLike {
    this.views.set(agent.session.id, view)
    this.calls.push({ op, session: agent.session.id })
    this.changed(agent.session, op, view)
    return view
  }

  private current(agent: { session: SessionLike }, ref: GoalRefLike): GoalViewLike {
    if (this.staleOnce) { this.staleOnce = false; throw coded('stale', 'GOAL_STALE_REVISION') }
    const view = this.get(agent)
    if (view === undefined) throw coded('no current goal', 'GOAL_NOT_FOUND')
    if (view.id !== ref.id || view.revision !== ref.revision) throw coded('stale', 'GOAL_STALE_REVISION')
    return view
  }

  create(agent: { session: SessionLike }, request: { objective: string; maxGoalRounds?: number }): GoalViewLike {
    const current = this.get(agent)
    if (current !== undefined && current.phase !== 'complete') throw coded('exists', 'GOAL_ALREADY_EXISTS')
    this.next += 1
    return this.commit(agent, 'create', { id: `goal-${String(this.next)}`, revision: 1, objective: request.objective, phase: 'active', maxGoalRounds: request.maxGoalRounds ?? 256, roundsStarted: 0, activation: 'armed' })
  }

  edit(agent: { session: SessionLike }, ref: GoalRefLike, request: { maxGoalRounds?: number }): GoalViewLike {
    const view = this.current(agent, ref)
    return this.commit(agent, 'edit', { ...view, revision: view.revision + 1, maxGoalRounds: request.maxGoalRounds ?? view.maxGoalRounds })
  }

  pause(agent: { session: SessionLike }, ref: GoalRefLike): GoalViewLike {
    const view = this.current(agent, ref)
    if (view.phase !== 'active') throw coded(`cannot pause ${view.phase}`, 'GOAL_INVALID_TRANSITION')
    return this.commit(agent, 'pause', { ...view, revision: view.revision + 1, phase: 'paused', activation: 'disarmed' })
  }

  resume(agent: { session: SessionLike }, ref: GoalRefLike): GoalViewLike {
    const view = this.current(agent, ref)
    if (view.phase === 'complete') throw coded('complete', 'GOAL_INVALID_TRANSITION')
    if (view.phase === 'active' && view.activation === 'armed') throw coded('already active and armed', 'GOAL_INVALID_TRANSITION')
    if (view.roundsStarted >= view.maxGoalRounds) throw coded('exhausted', 'GOAL_INVALID_TRANSITION')
    const { blockedReason: _gone, ...rest } = view
    return this.commit(agent, 'resume', { ...rest, revision: view.revision + 1, phase: 'active', activation: 'armed' })
  }

  block(agent: { session: SessionLike }, ref: GoalRefLike, reason: GoalBlock): GoalViewLike {
    const view = this.current(agent, ref)
    if (view.phase !== 'active') throw coded(`cannot block ${view.phase}`, 'GOAL_INVALID_TRANSITION')
    return this.commit(agent, 'block', { ...view, revision: view.revision + 1, phase: 'blocked', blockedReason: reason, activation: 'disarmed' })
  }

  complete(agent: { session: SessionLike }, ref: GoalRefLike): GoalViewLike {
    const view = this.current(agent, ref)
    if (view.phase === 'complete') throw coded('complete', 'GOAL_INVALID_TRANSITION')
    const { blockedReason: _gone, ...rest } = view
    return this.commit(agent, 'complete', { ...rest, revision: view.revision + 1, phase: 'complete', activation: 'disarmed' })
  }

  /** The process-local disarm (no durable change, no revision). */
  disarm(agent: { session: SessionLike }): void {
    const view = this.get(agent)
    if (view !== undefined) this.views.set(agent.session.id, { ...view, activation: 'disarmed' })
  }

  /** Set fields directly (a goal as it comes back after a restart, a round admitted). */
  put(agent: { session: SessionLike }, patch: Partial<GoalViewLike>): GoalViewLike {
    const view = { ...this.get(agent)!, ...patch }
    this.views.set(agent.session.id, view)
    return view
  }
}

export interface LoopSetup {
  setup: HostSetup
  events: Bus
  loop: LoopHost
  actions: LoopActions
  goals: FakeGoals
  ports: LoopPorts
  /** Continuation seq per session (the `conversationContinuation` value). */
  continuation: Map<string, number>
  continued: string[]
  questions: Map<string, OpenQuestion[]>
  /** Every settings save the routes asked for (then run through A10's real save unless `saveResult` holds a canned answer). */
  saves: { root: string; request: { values: unknown; hash?: unknown } }[]
  saveResult: { value: SaveResult | null }
  /** Paths written or removed under the workspace (the workspace file system and the settings file system share it). */
  written: string[]
  /** Calls of the borderline asker. */
  asked: { system: string; user: string }[]
  /** Sessions whose stored log the loop read (the `events` port). */
  logReads: string[]
  installed: { value: boolean }
  commit(session: FakeSession, event: EventLike): EventLike
  publishing(sessionId: string): boolean
  /** A root agent with AIDLC on (the activation record), its first body built, the loop settled. */
  root(id?: string): Promise<LoopAgent>
  settle(): Promise<void>
  cleanups: (() => void)[]
}

/** A fake agent that also records what is queued to it. */
export interface LoopAgent extends FakeAgent {
  status: 'idle' | 'running'
  steered: unknown[]
  followed: unknown[]
}

export function asLoopAgent(agent: FakeAgent): LoopAgent {
  const out = agent as LoopAgent
  out.status = 'idle'
  out.steered = []
  out.followed = []
  out.steer = (message: unknown) => { out.steered.push(message) }
  ;(out as unknown as { followup(message: unknown): void }).followup = (message: unknown) => { out.followed.push(message) }
  return out
}

/** A canned save answer of A10's `SaveResult` shape. */
export function savedResult(changes: Extract<SaveResult, { ok: true }>['changes'], summary: string, notes: string[] = []): SaveResult {
  return { ok: true, changes, summary, notes, config: null as never }
}

const TEMPLATE_PATH = join(packageRoot(), 'kit', 'aidlc', 'templates', 'aidlc.config.toml')
const GATE_ID = new Map(GATE_TABLE.map(gate => [gate.key, gate.id]))

/**
 * A kit that acts on the config file like the real one, over the in-memory workspace: `init` writes
 * the kit's template with the profile and mode (and the workspace counts as set up from then on),
 * `status` reports the gates the file holds now, `resolve-check` accepts; the rest answers as `base`.
 */
export function configKit(s: Pick<LoopSetup, 'setup' | 'installed'>, base: Answer = generalAnswer): Answer {
  return (workspace, call, signal) => {
    const raw = call as { kind: string; target?: string; mode?: string; profile?: string; dryRun?: boolean }
    if (raw.kind === 'init' && raw.dryRun !== true) {
      const template = readFileSync(TEMPLATE_PATH, 'utf8').replace(/^profile = "[^"]*"/mu, `profile = "${raw.profile ?? 'minimal'}"`)
      s.setup.fs.write(join(raw.target ?? workspace, CONFIG_FILE), applyEdit(template, { table: 'adoption', key: 'mode', value: raw.mode ?? 'assisted', profile: null }))
      s.installed.value = true
      return ok('init', '')
    }
    if (raw.kind === 'resolve-check') return ok('status', '')
    if (raw.kind === 'status') {
      const json = generalStatusJson() as Record<string, unknown>
      return s.setup.fs.readText(join(workspace, CONFIG_FILE)).then(file => {
        if (file === null) return ok('status', JSON.stringify(json), json)
        const gates = readConfigText(file).values.gates
        const next = { ...json, gates: Object.fromEntries(GATE_TABLE.map(gate => [GATE_ID.get(gate.key)!, gates[gate.key]])) }
        return ok('status', JSON.stringify(next), next)
      })
    }
    return base(workspace, call, signal)
  }
}

/** The real core over the general workspace with the loop applied as its entry. */
export async function setupLoop(options: {
  settings?: Partial<Settings>
  files?: Record<string, string>
  answer?: Answer
  installed?: boolean
  ask?: ((user: string) => string | null) | null
  goals?: boolean
  /** Runtime dependencies to replace (the kit lookup, for a kit that is not found). */
  deps?: NonNullable<Parameters<typeof setupHost>[0]>['deps']
} = {}): Promise<LoopSetup> {
  const installed = { value: options.installed ?? true }
  // A workspace that is not set up has no `aidlc/aidlc.config.toml` (the snapshot reads `installed` from it).
  const files = options.files ?? (() => {
    const all = generalWorkspace()
    if (installed.value) return all
    const { [CONFIG_FILE]: _config, ...rest } = all
    return rest
  })()
  const setup = await setupHost({
    ...options.settings === undefined ? {} : { settings: options.settings },
    ...options.answer === undefined ? {} : { answer: options.answer },
    files,
    deps: { installed: path => isRoot(path) && installed.value, ...options.deps },
  })
  // A spy on every write and removal under the workspace (the settings file system writes through it too).
  const written: string[] = []
  const fsWrite = setup.fs.write.bind(setup.fs)
  const fsRemove = setup.fs.remove.bind(setup.fs)
  setup.fs.write = (path: string, text: string) => { written.push(path.replace(/\\/gu, '/')); fsWrite(path, text) }
  setup.fs.remove = (path: string) => { written.push(path.replace(/\\/gu, '/')); fsRemove(path) }
  const events = bus()
  const cleanups: (() => void)[] = []
  const busy = new Map<string, number>()
  const coreCommit = setup.fake.commit
  setup.fake.commit = (session, event) => {
    busy.set(session.id, (busy.get(session.id) ?? 0) + 1)
    try {
      coreCommit(session, event)
      events.emit('session/event', session, session.events[session.events.length - 1]!)
    } finally {
      const left = (busy.get(session.id) ?? 1) - 1
      if (left === 0) busy.delete(session.id)
      else busy.set(session.id, left)
    }
  }
  const publishing = (sessionId: string): boolean => busy.has(sessionId)
  const records = setup.fake.ctx.aidlcRecords as { append(session: FakeSession, type: string, data: unknown): number }
  const recordsAppend = records.append.bind(records)
  records.append = (session, type, data) => {
    if (publishing(session.id)) throw reentrant()
    return recordsAppend(session, type, data)
  }
  const goals = new FakeGoals((session, operation, view) => {
    // The real service appends `goal/change` to the session: the same re-entrancy rule holds.
    if (publishing(session.id)) throw reentrant()
    setup.fake.commit(session as FakeSession, { type: 'goal/change', data: { kind: 'goal/change', version: 1, operation, goal: { id: view.id, revision: view.revision, objective: view.objective, phase: view.phase, maxGoalRounds: view.maxGoalRounds, ...view.blockedReason === undefined ? {} : { blockedReason: view.blockedReason } } } })
  })
  const continuation = new Map<string, number>()
  const continued: string[] = []
  const questions = new Map<string, OpenQuestion[]>()
  const asked: { system: string; user: string }[] = []
  const logReads: string[] = []
  const ports: LoopPorts = {
    goals: options.goals === false ? null : goals,
    continuation: session => continuation.get(session.id) ?? null,
    async continueSession(session) { continued.push(session.id); continuation.delete(session.id) },
    questions: session => questions.get(session.id) ?? [],
    message: (kind: HostMessageKind) => ({ ...kind }),
    ask: options.ask === null || options.ask === undefined ? null : async (_agent, request) => { asked.push({ system: request.system, user: request.user }); return options.ask!(request.user) },
    // The stored log as the Session Controller's inspection gives it.
    lastRun: async session => lastRunRecord((session as FakeSession).events ?? []),
    // The same inspection for the person's `/aidlc off` (counted, so a suite can prove one read per session).
    events: async session => { logReads.push(session.id); return [...((session as FakeSession).events ?? [])] },
  }
  const saves: LoopSetup['saves'] = []
  const saveResult: { value: SaveResult | null } = { value: null }
  let started: ReturnType<typeof startLoop> | undefined
  const childCtx: Record<string, unknown> = {
    on: events.on,
    agents: setup.fake.ctx.agents,
    effect(fn: () => unknown) { const cleanup = fn(); if (typeof cleanup === 'function') cleanups.push(cleanup as () => void) },
  }
  let runs = 0
  await setup.runtime.startEntries(childCtx, [{
    apply: (ctx, registries) => {
      started = startLoop(ctx, registries, {
        ports, now: () => setup.clock.now(), setTimer: (fn, ms) => setup.clock.setTimeout(fn, ms), clearTimer: handle => setup.clock.clearTimeout(handle),
        summarize: null, runId: () => { runs += 1; return `run-${String(runs)}` },
        actions: {
          // The core's own settings deps (the in-memory workspace, the fake kit, its nonces).
          save: async (deps, root, request) => { saves.push({ root, request }); return saveResult.value ?? saveRepoConfig(deps, root, request) },
        },
      })
      cleanups.push(started.dispose)
    },
  }])
  if (started === undefined) throw new Error('the loop did not start')
  const loop = started.loop
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 6; i++) { await flush(); await loop.idle() }
  }
  const out: LoopSetup = {
    setup, events, loop, actions: started.actions, goals, ports, continuation, continued, questions, saves, saveResult, written, asked, logReads, installed, cleanups,
    publishing,
    commit(session, event) { setup.fake.commit(session, event); return session.events[session.events.length - 1]! },
    async root(id = 's1') {
      const agent = asLoopAgent(await activeAgent(setup, id))
      await settle()
      await setup.runtime.refresh(agent.session)
      await settle()
      return agent
    },
    settle,
  }
  return out
}

/** A new process: the loop forgets what it kept in memory for a session (its records stay). */
export function forget(s: LoopSetup, sessionId: string): void {
  ;(s.loop as unknown as { memory: Map<string, unknown> }).memory.delete(sessionId)
}

/** The run records appended to a session, oldest first. */
export function runRecords(s: LoopSetup, sessionId: string): { state: string; phase: unknown; note: unknown; id: string; goal: unknown }[] {
  return s.setup.fake.appended.filter(entry => entry.session === sessionId && entry.type === 'plugin:aidlc/run').map(entry => entry.data as { state: string; phase: unknown; note: unknown; id: string; goal: unknown })
}

/** Messages of a kind the loop injected into an agent. */
export function injected(agent: FakeAgent, kind: string): { kind: string; text: string; summary?: string }[] {
  return (agent.notices as unknown as { kind?: string; text: string; summary?: string }[]).filter(entry => entry.kind === kind) as { kind: string; text: string; summary?: string }[]
}

/** Transcript cards the core wrote for an agent (its `notice(text, summary)` objects). */
export function cards(agent: FakeAgent): string[] {
  return (agent.notices as unknown as { kind?: string; text: string }[]).filter(entry => entry.kind === undefined).map(entry => entry.text)
}

/** POST to an action route with the browser's headers. */
export function post(s: LoopSetup, path: string, body: unknown, headers: Record<string, string> = {}) {
  return s.setup.fake.post(path, body, { origin: 'http://127.0.0.1:3090', 'sec-fetch-site': 'same-origin', ...headers })
}
