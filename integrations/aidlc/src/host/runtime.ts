/**
 * The AIDLC host core (MASTER-PLAN A.3, A.5, A.8, D.2; package A10). `AidlcRuntime` wires the
 * projection, the workspace hubs, the session publishers, the guards, the tools, the routes and
 * the transcript cards to the Cortex services, and implements `AidlcHost` for the wave 8 packages.
 * Cortex runtime values (`defineTool`, `createUserMessage`) come in through `deps`, so this module
 * and its tests import nothing from the Cortex tree; index.ts passes the real ones.
 *
 * Rules kept here:
 *   - Nothing is awaited on a turn path except a guard that might match (prefilter first).
 *   - No `Session.append` of an `aidlc/*` type: durable facts go through `ctx.aidlcRecords`.
 *   - Nothing is written into the log of a session that is not using AIDLC.
 *   - A build, kit or record failure never throws into a session: it is caught, counted, and shown.
 */

import { randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { ACTION_ROUTE_NAMES, API_BASE, apiPath, CAPS, GATE_TABLE, PLUGIN_OFF_KEY } from '../contract/index.js'
import type { AidlcBody, AidlcLive, AidlcRecords, AidlcRecordType, Approval, BodyBlock, GateKey, Iso, NowCard, Reason, SetupPlan } from '../contract/index.js'
import {
  cortexHome, createKitRunner, createPythonProbe, createReviewKeySource, locateKit, parseInitPreview, parseUpgradePreview, probeExec, reviewKeyFile, safeSearchPath,
  snapshotKitSource, subprocessSpawner,
} from '../kit/index.js'
import type { KitCall, KitLocation, KitOutcome, KitRunner, LocateOptions, PythonProbe, PythonResult, ReviewKeyResult, RunOptions } from '../kit/index.js'
import { NOW_CARDS } from '../pane/model/copy.js'
import { clip, CONFIG_PATH, gateChecks, neutralize, nodeWorkspaceFs, parseToml, readCheck, tomlGet } from '../snapshot/index.js'
import type { HostState, KitInputs, WorkspaceFiles, WorkspaceFs } from '../snapshot/index.js'
import { activationCardText, activationRecord, activationRefusal, cardSummary, detectionCardText, isGoverned, runOpen } from './activation.js'
import type { CommandOps } from './commands.js'
import { hostConfigDeps, loadRepoConfig, nodeConfigFs, loadModePreview, setupProfile } from './config.js'
import type { ConfigDeps, ConfigFs, LoadResult } from './config.js'
import { guardChain, nearestReal } from './guards.js'
import type { GuardChainPort, GuardExec } from './guards.js'
import { guideText } from './guide.js'
import { integrationMayBeHard, isInstalled, projectRoot, sameWorkspace, SessionPublisher, WorkspaceHub, workspaceKey, WorkspaceMap } from './hub.js'
import type {
  AgentLike, AidlcHost, Any, BodyContribution, CommandResult, EventLike, HostCounters, HostTool, NonceStore, RouteRequest, SessionLike,
} from './internal.js'
import { descendsFrom, KIT_REFUSED_CODES, NOW_PRIORITY, service } from './internal.js'
import { controllerOf, openRunningSessions, StoredSessions } from './open.js'
import type { OpenOutcome, SessionControllerLike } from './open.js'
import { fileStateStore, hostStateDir, KeptFacts, MAX_AGENTS } from './persist.js'
import type { HostStateStore } from './persist.js'
import { PromptLog } from './prompt-log.js'
import { aidlcProjection, LiveReader, runSummaryProjection } from './projections.js'
import type { Clock } from './publish.js'
import { RateWindow, SampleWindow, systemClock } from './publish.js'
import { HostRegistries } from './registries.js'
import type { ProjectionDefinitionLike, ProjectionHandleLike, Registries, RouteEntry } from './registries.js'
import { RepositoryHold } from './repository-hold.js'
import type { SandboxGuardPortLike, SandboxPolicyPortLike } from './repository-hold.js'
import { readRoutes } from './routes-read.js'
import type { ReadRoutesHost } from './routes-read.js'
import { newestCheckAt, notSetUpOutcome } from './scheduler.js'
import { MODES, PROFILES, pythonSetting } from './settings.js'
import type { Settings } from './settings.js'
import { CORE_TOOL_NAMES, coreTools, readGateArg } from './tools.js'
import type { WatchFn } from './watcher.js'
import { nodeWatchFn } from './watcher.js'

export { PLUGIN_OFF_KEY } from '../contract/index.js'
export type { SandboxGuardPortLike, SandboxPolicyLike, SandboxPolicyPortLike } from './repository-hold.js'

export const API = API_BASE
/** Just after plan mode's policy (500), as the legacy lifecycle section was. */
export const GUIDE_ORDER = 520
const LOCATE_TTL_MS = 10_000

/** A wave 8 entry module (E.5): `apply(ctx, registries)`, sync or async. */
export interface EntryModule { apply(ctx: Any, registries: Registries): unknown }

export interface RuntimeDeps {
  /** `defineTool` of `@cortex/tools` (identity in tests). */
  defineTool(definition: Any): Any
  /** A transcript notice: `createUserMessage` with a non-user `aidlc` notice source. */
  notice(text: string, summary: string): unknown
  runner?: KitRunner
  python?: PythonProbe
  locate?(workspace: string | undefined, settings: Settings): KitLocation
  /** The kit lookup `locate` is built on (default `locateKit`); not used with `locate`. */
  locateKit?(options: LocateOptions): KitLocation
  fs?: WorkspaceFs
  clock?: Clock
  /** null disables file watching. */
  watchFn?: WatchFn | null
  installed?(path: string): boolean
  epoch?: string
  /** The Session Controller that opens sessions at host start; default `ctx.get('sessionController')` (null: none). */
  sessions?: unknown
  /** The real path of an existing path, or null (default `realpathSync.native`); the guards and the read routes resolve links with it. */
  realpath?(path: string): string | null
  /** The file system the per-repo settings read and save through (default `nodeConfigFs()`: exact bytes, links refused). */
  configFs?: ConfigFs
  /** A monotonic time in milliseconds for the fetch-time counters (default `performance.now`). */
  perfNow?(): number
  /**
   * The review-record key every kit process gets (`AIDLC_REVIEW_KEY`, P1-2 fix 2): default
   * `createReviewKeySource({ file: reviewKeyFile() })`, the installation key under the Cortex home.
   * Used only by the runner the core makes itself (not with `runner`).
   */
  reviewKey?: () => ReviewKeyResult
  /**
   * Where the facts a restart must not lose are kept (gate results with their prints, guard
   * counters; persist.ts). Default: files under the Cortex home, but only with the runner the core
   * makes itself (a host given a `runner`, as every suite is, keeps nothing unless it passes one);
   * null keeps nothing.
   */
  store?: HostStateStore | null
  /** The sandbox services (default: the wave 8 child's, else `ctx.get`); tests pass fakes. */
  sandbox?: unknown
  sandboxPolicy?: unknown
}

/** Child agents counted per run at most (health.activity.agents). */
const MAX_CHILDREN = 10_000
/** How long after the plugin applied the wave 8 entries may take to start before the log says what is missing. */
const ENTRIES_GRACE_MS = 10_000
/** The longest the opening at start waits for the Session Controller (its list and up to 50 inspections). */
const OPEN_AT_START_MS = 60_000

const nodeRealpath = (path: string): string | null => {
  try { return realpathSync.native(path) } catch { return null }
}

/** One mounted path: its handlers by method; `held` keeps it mounted with none (the action routes). */
interface RouteSlot { handlers: Map<string, (request: RouteRequest) => Promise<Response> | Response>; dispose: () => unknown; held: boolean }

/** A session id as a route may name it: word characters, dot, colon and dash (no line break reaches a log line). */
const SESSION_ID = /^[\w.:-]{1,200}$/u

/**
 * The Now card of such a session: the body says it no longer runs under AIDLC, so the pane does
 * not show a frozen body as on. No action: the plugin is turned on from its card on the Plugins
 * page, and the next turn edge picks the session up again.
 */
export function pluginOffCard(at: Iso): NowCard {
  return {
    key: PLUGIN_OFF_KEY, kind: 'paused', title: 'AIDLC is switched off', at,
    detail: 'AIDLC was switched off on the Plugins page and this session has no open run, so its plan, gates and agents are no longer updated here.',
    ask: 'turn AIDLC on from its card on the Plugins page to continue.', refs: [], actions: [], stats: [],
  }
}

const TICK_TYPE = 'plugin:aidlc/tick'
const nowIso = (clock: Clock): Iso => new Date(clock.now()).toISOString()
/** The profile and mode of `GET /api/aidlc/setup?preview=1&profile=&mode=` (the setup card's choice); unknown values are ignored. */
export function setupChoice(url: URL): Partial<Pick<Settings, 'profile' | 'mode'>> {
  const profile = url.searchParams.get('profile')
  const mode = url.searchParams.get('mode')
  return {
    ...(PROFILES as readonly string[]).includes(profile ?? '') ? { profile: profile as Settings['profile'] } : {},
    ...(MODES as readonly string[]).includes(mode ?? '') ? { mode: mode as Settings['mode'] } : {},
  }
}

const localDay = (ms: number): string => {
  const d = new Date(ms)
  return `${String(d.getFullYear())}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** What a live Cortex agent offers for a transcript notice: its status and its session log (read structurally). */
interface NoticeTarget {
  readonly status?: unknown
  readonly session: { append?: unknown }
}

/**
 * Write one transcript notice (a non-user `aidlc` `user/message`) where the person sees it at once.
 * In a turn the agent claims it at its next step (`inject`). An idle agent has no next step:
 * `inject` only splices the notice into its inbox (an `agent/inbox/spliced` event, never a
 * `user/message`), so the card stays out of the transcript and the log until a later turn
 * (requests/A23.md item 27). Idle, the notice is appended to the session log as a context
 * message instead: no wake, no model call; the next turn reads it from the log like any context.
 * An agent without a status or a session log (a test fake) keeps `inject`.
 * @returns how it was written.
 */
export function writeNotice(agent: AgentLike, message: unknown): 'logged' | 'injected' {
  const live = agent as unknown as NoticeTarget
  const append = live.session.append
  if (live.status === 'idle' && typeof append === 'function') {
    (append as (type: string, data: unknown, intent: unknown) => unknown).call(live.session, 'user/message', message, { surfaceOp: 'append' })
    return 'logged'
  }
  agent.inject(message)
  return 'injected'
}

/** The launch environment snapshot as the kit lookup reads it (`@cortex/launch-environment`, typed structurally). */
export interface LaunchEnvironmentLike {
  get(name: string): { value: string; source: string; path?: string } | undefined
  getFrom(name: string, sources: readonly string[]): { value: string; source: string; path?: string } | undefined
}

/**
 * The `AIDLC_KIT` the kit lookup may trust: from the launch snapshot only the layers `process`
 * (the environment Cortex was started with) and `user-env` (the .env in the Cortex home, the
 * person's own); with no snapshot (a composition the product launcher did not boot) the process
 * environment. `ignored`: the project .env that set it and was not listed (its path, or '' when
 * the snapshot names none), else null.
 */
export function trustedKitEnv(snapshot: LaunchEnvironmentLike | null, env: Record<string, string | undefined>): { value: string | undefined; ignored: string | null } {
  if (snapshot === null || typeof snapshot.getFrom !== 'function') return { value: env.AIDLC_KIT, ignored: null }
  const value = snapshot.getFrom('AIDLC_KIT', ['process', 'user-env'])?.value
  const project = snapshot.getFrom('AIDLC_KIT', ['project-env'])
  return { value, ignored: project === undefined || project.value.trim() === '' ? null : project.path ?? '' }
}

/** The warning of a kit located while a project .env named another (`envFile` '' when its path is unknown). */
export function kitEnvIgnoredReason(envFile: string, home: string): Reason {
  return {
    code: 'kit-env-ignored',
    message: `AIDLC_KIT in ${envFile === '' ? 'the .env file of the project folder' : envFile} was ignored: a .env file in the project folder cannot choose the kit Cortex runs. Export AIDLC_KIT, put it in ${join(home, '.env')}, or set Kit folder on the AIDLC card in Plugins.`,
  }
}

/**
 * The host's nonce store (`NonceStore`): approval id, then workspace (`workspaceKey`), then the
 * nonce. A nonce of one workspace is never accepted, rotated or dropped for another.
 */
export function makeNonces(fresh: () => string = () => randomBytes(18).toString('base64url')): NonceStore {
  const map = new Map<string, Map<string, string>>()
  const put = (id: string, key: string): string => {
    const nonce = fresh()
    let byRoot = map.get(id)
    if (byRoot === undefined) { byRoot = new Map(); map.set(id, byRoot) }
    byRoot.set(key, nonce)
    return nonce
  }
  return {
    of(id, root) {
      const key = workspaceKey(root)
      return map.get(id)?.get(key) ?? put(id, key)
    },
    verify(id, nonce, root) {
      const current = map.get(id)?.get(workspaceKey(root))
      if (current === undefined || typeof nonce !== 'string') return false
      const a = Buffer.from(current)
      const b = Buffer.from(nonce)
      return a.length === b.length && timingSafeEqual(a, b)
    },
    rotate(id, root) { return put(id, workspaceKey(root)) },
    drop(id, root) {
      const byRoot = map.get(id)
      if (byRoot === undefined) return
      byRoot.delete(workspaceKey(root))
      if (byRoot.size === 0) map.delete(id)
    },
  }
}

export class AidlcRuntime implements AidlcHost {
  readonly epoch: string
  readonly counters: HostCounters = {
    rebuilds: 0, ticks: 0, ticksCoalesced: 0, fetchFull: 0, fetchPatch: 0, fetchEmpty: 0, guardCalls: 0, guardSpawns: 0, guardPrefiltered: 0,
    guardFailOpen: 0, guardDenied: 0, guardUnjudged: 0, watchEvents: 0, kitStatus: 0, kitResume: 0, kitChecks: 0, recordErrors: 0, cards: 0,
    reminderInjections: 0, extra: {},
  }
  readonly nonces = makeNonces()
  readonly registries: HostRegistries
  readonly runner: KitRunner
  readonly reader = new LiveReader()
  readonly logger: { warn(message: string): void; info?(message: string): void }
  /** One hub per workspace: any spelling of a root finds it (`workspaceKey`, S2-7). */
  readonly hubs = new WorkspaceMap<WorkspaceHub>()
  readonly publishers = new Map<string, SessionPublisher>()
  /** Root sessions this host governs now (ticks on, hub attached). */
  readonly governed = new Set<string>()
  /**
   * The highest body revision any publisher of a session gave in this host start (S2-6). A
   * publisher made again (the agent was disposed and created again, the root moved) starts above
   * it, so one (epoch, rev) never names two bodies, even when the last tick never reached the log.
   */
  private readonly revHigh = new Map<string, number>()
  /**
   * Sessions whose latest activation record seen in this host start is a person's off (L2-av1).
   * A repeated `/aidlc off` there writes nothing more. Seen records only: the host makes no
   * synchronous read of the session log (deprecated in Cortex), so after a restart one more off
   * record may be written, which folds to the same state. One id per session that opted out.
   */
  private readonly userOff = new Set<string>()
  /** Sessions writing their last tick while they leave (a disposed agent, the plugin switched off). */
  private readonly closing = new Set<string>()
  /** Since when a session shows the plugin-off card (a stable time, so rebuilds do not churn ticks). */
  private readonly offAt = new Map<string, Iso>()
  /** Kit calls other than guards per sliding minute (D.2 "Kit calls"), on the state route. */
  private readonly kitRate = new RateWindow()
  /**
   * The host-initiated part of `kitRate`: the calls the kit queues start by themselves (`status`,
   * `resume`, the scheduled and requested checks) and the prompt log. A model tool call
   * (`aidlc_status`, `aidlc_resume`, `aidlc_task`, `aidlc_check`), setup and the version probe are
   * only in the total (defects/pass-7-r3.md N4).
   */
  private readonly kitHostRate = new RateWindow()
  /** `kitInputBursts` (the steady/churn marker) of the hubs that were closed (the served count never goes back). */
  private retiredInputBursts = 0
  /** The runner every kit call of this host goes through: the real one, with the calls counted. */
  private readonly kitRunner: KitRunner
  openOutcome: OpenOutcome | null = null
  /** The opening of sessions with a running run, once started (after the wave 8 entries). */
  private opening: Promise<void> | null = null
  /**
   * True once the wave 8 entries have applied (their `onAgentCreated` hooks are registered).
   * While false, `agentCreated` installs the guide and syncs at once but defers the hooks; the
   * entries' start replays every live agent to them exactly once.
   */
  private entriesReady = false
  /** The latest start of the entries; an older start that a restart overtook leaves the replay to it. */
  private entriesStart = 0
  /** Agents created while the entries were starting, with the source of their creation. */
  private readonly deferredCreated = new Map<AgentLike, unknown>()
  private readonly python: PythonProbe
  /**
   * The Python probe result per workspace (the probe searches that workspace's cleaned PATH), with
   * the setting it belongs to (null: asked again at the next read) and the newest probe started.
   */
  private readonly pythonResults = new Map<string, { setting: string | null; result: PythonResult | null; probe: number }>()
  private pythonProbeId = 0
  private readonly realpathFn: (path: string) => string | null
  /** The guards' repo facts per workspace key ([paths].reviews, integration gate), kept 10 s and dropped on a file change. */
  private readonly reviewDirs = new Map<string, { at: number; dirs: string[]; integrationHard: boolean }>()
  /** Ticks coalesced by publishers that are gone (the live ones are added when the counter is read). */
  private retiredCoalesced = 0
  private readonly verbListeners = new Set<() => void>()
  private readonly clock: Clock
  private readonly perfNow: () => number
  /** D.2 "Body fetch": times of fetches answered from memory, of fetches that built the body, and patch answer sizes. */
  private readonly fetchMs = new SampleWindow()
  private readonly fetchBuildMs = new SampleWindow()
  private readonly patchBytes = new SampleWindow()
  private readonly fs: WorkspaceFs
  private readonly watchFn: WatchFn | null
  private readonly installedFn: (path: string) => boolean
  private readonly tools = new Map<AgentLike, Map<string, () => unknown>>()
  private readonly prompts = new Map<AgentLike, () => unknown>()
  private readonly warned = new Map<string, Set<string>>()
  private readonly errors = new Map<string, Reason[]>()
  private readonly problemAt = new Map<string, Iso>()
  /** Why the prompt log cannot be written in a workspace (by workspace key): one problem line, not a warning per turn. */
  private readonly logRefusals = new Map<string, Reason>()
  private readonly mounted = new Map<string, RouteSlot>()
  private readonly coreTools: HostTool[]
  private disposed = false
  private readonly locations = new Map<string, { at: number; location: KitLocation }>()
  /** The log said once that an AIDLC_KIT of a project .env was ignored. */
  private kitEnvWarned = false
  /** The retained handle of the `aidlcRun` summary projection. */
  runSummaryHandle: unknown = null
  /** The Session Controller once Cortex has provided it (index.ts `setSessionController`). */
  private controllerValue: unknown = undefined
  /** The wave 8 child, whose `sandbox` and `sandboxPolicy` the repository guard reads (null while it is not running). */
  private wave8: Any = null
  /** True while the wave 8 child runs with its entries applied (their handlers are registered). */
  private entriesLive = false
  private entriesTimer: unknown = null
  /** The guard counters, the child agents seen below each governed root (health.activity.agents counts them, L9-aw1) and the facts kept over a restart (persist.ts). */
  private readonly kept: KeptFacts
  /** The kit's prompt log (prompt-log.ts). */
  private readonly promptLog: PromptLog
  /** The repository hold the kit runner, the host commit and the git refusal ask (repository-hold.ts). */
  private readonly hold: RepositoryHold
  /** Stored sessions a read route names (open.ts). */
  private readonly stored: StoredSessions
  /** What the guard chain reads and asks of this host (guards.ts). */
  private readonly guardPort: GuardChainPort

  constructor(readonly ctx: Any, private readonly settingsFn: () => Settings, readonly deps: RuntimeDeps) {
    this.clock = deps.clock ?? systemClock
    this.perfNow = deps.perfNow ?? (() => performance.now())
    this.fs = deps.fs ?? nodeWorkspaceFs()
    this.watchFn = deps.watchFn === undefined ? nodeWatchFn : deps.watchFn
    this.installedFn = deps.installed ?? isInstalled
    this.realpathFn = deps.realpath ?? nodeRealpath
    this.epoch = deps.epoch ?? randomBytes(9).toString('base64url')
    this.logger = { warn: (message: string) => ctx.logger?.warn?.(`aidlc: ${message}`), info: (message: string) => ctx.logger?.info?.(`aidlc: ${message}`) }
    const spawner = subprocessSpawner(ctx.subprocess)
    // The probe never searches, and never starts, a program in a folder the workspace's agents may write (R3-3).
    this.python = deps.python ?? createPythonProbe(
      probeExec(spawner), undefined,
      workspace => safeSearchPath(process.env, workspace, process.platform, this.hold.writableRoots(workspace)),
      { writableRoots: workspace => this.hold.writableRoots(workspace) },
    )
    this.runner = deps.runner ?? createKitRunner({
      spawner,
      locate: workspace => this.locate(workspace),
      // Probed per workspace: the probe searches the cleaned PATH the kit process of that workspace gets.
      python: workspace => this.python.get(pythonSetting(this.settings()), workspace),
      // Every kit process gets the host's review key, so the kit refuses review records an agent
      // sealed itself; an unreadable key starts no kit process (`kit-review-key`).
      reviewKey: deps.reviewKey ?? createReviewKeySource({ file: reviewKeyFile() }),
      // The sandbox holds the repository's git folders before each kit process (P1-1, requests/A02.md item 14).
      guardRepository: (workspace, signal) => this.guardRepository(workspace, signal),
      // A repository above the workspace inside a folder the agents may write is read like the workspace's own (H4-5).
      writableRoots: workspace => this.hold.writableRoots(workspace),
      // The review-record folder as the repo config names it, so the kit process is held off it wherever it lies.
      reviewsFolder: workspace => this.reviewsFolder(workspace),
    })
    this.hold = new RepositoryHold({
      sandbox: () => this.port<SandboxGuardPortLike>('sandbox'),
      policies: () => this.port<SandboxPolicyPortLike>('sandboxPolicy'),
      sessionsOf: workspace => this.liveAgents().map(agent => agent.session).filter(session => sameWorkspace(this.rootOf(session), workspace)),
      now: () => this.clock.now(),
    })
    this.kept = new KeptFacts(deps.store !== undefined ? deps.store : deps.runner === undefined ? fileStateStore(hostStateDir()) : null, {
      clock: this.clock,
      disposed: () => this.disposed,
      warn: message => { this.logger.warn(message) },
      rootOf: id => this.publishers.get(id)?.root,
      hub: root => this.hubs.get(root),
      loaded: root => { this.rebuildRoot(root) },
    })
    this.promptLog = new PromptLog({
      governed: id => this.governed.has(id),
      workspaceOf: session => this.workspaceOf(session),
      rootOf: session => this.rootOf(session),
      installed: root => this.installedFn(root),
      readText: path => this.fs.readText(path),
      kit: (root, call) => this.kit(root, call),
      hostCall: () => { this.kitHostRate.note(this.clock.now()) },
      warn: message => { this.logger.warn(message) },
      refused: (root, reason) => { this.logRefused(root, reason) },
    })
    this.guardPort = this.makeGuardPort()
    this.stored = new StoredSessions({
      disposed: () => this.disposed,
      enabled: () => this.settings().enabled,
      controller: () => this.sessionController(),
      agentOf: id => this.agentOf(id),
      clock: this.clock,
      logger: this.logger,
    })
    const raw = this.runner
    this.kitRunner = {
      run: (workspace, call, options) => {
        if (call.kind !== 'guard') this.kitRate.note(this.clock.now())
        return raw.run(workspace, call, options)
      },
      circuit: workspace => raw.circuit(workspace),
      retry: workspace => raw.retry(workspace),
      stats: () => raw.stats(),
    }
    this.registries = new HostRegistries(this, {
      mountRoute: entry => this.mountRoute(entry),
      registerProjection: definition => this.registerProjection(definition),
      toolsChanged: () => { for (const agent of this.liveAgents()) this.syncTools(agent) },
      providersChanged: () => this.rebuildAll(),
      verbsChanged: () => {
        for (const listener of [...this.verbListeners]) {
          try { listener() } catch (error) { this.logger.warn(`could not refresh the /aidlc command: ${String(error)}`) }
        }
      },
      logger: this.logger,
    })
    for (const verb of ['on', 'off', 'status', 'init', 'check', 'upgrade']) this.registries.reserved.add(`verb ${verb}`)
    this.coreTools = coreTools({
      isActive: session => this.isActive(session),
      governing: session => this.governing(session),
      rootOf: session => this.rootOf(session),
      // Not set up: no kit call (it would only say "config not found" and count on the circuit).
      runKit: (root, call, signal) => this.installedFn(root) ? this.kit(root, call, signal === undefined ? {} : { signal }) : Promise.resolve(notSetUpOutcome(call.kind)),
      runCheck: (root, call, signal) => {
        const hub = this.hubs.get(root)
        if (hub !== undefined) return hub.scheduler.runExclusive(call, signal)
        return this.installedFn(root) ? this.kit(root, call, signal === undefined ? {} : { signal }) : Promise.resolve(notSetUpOutcome(call.kind))
      },
      refresh: session => { void this.refresh(session) },
      warn: message => { this.logger.warn(message) },
    })
  }

  /** Call `listener` whenever a command verb is added or removed (the `/aidlc` hint is rebuilt). */
  onVerbsChanged(listener: () => void): () => void {
    this.verbListeners.add(listener)
    return () => { this.verbListeners.delete(listener) }
  }

  // ---- AidlcHost: reading -------------------------------------------------------------------

  settings(): Settings { return this.settingsFn() }

  agentOf(sessionId: string): AgentLike | undefined {
    try { return this.ctx.agents?.get?.(sessionId) as AgentLike | undefined } catch { return undefined }
  }

  private liveAgents(): AgentLike[] {
    try { return (this.ctx.agents?.list?.() ?? []) as AgentLike[] } catch { return [] }
  }

  liveOf(session: SessionLike): AidlcLive { return this.reader.of(session) }

  isActive(session: SessionLike): boolean {
    return isGoverned(this.liveOf(session), this.settings())
  }

  /** A child is a subagent's session (B19 #7039: `origin === 'subagent'` with a parent); a fork is not. */
  isChild(session: SessionLike): boolean {
    const header = session.header ?? {}
    return header.origin === 'subagent' && typeof header.parentSession === 'string' && header.parentSession !== ''
  }

  governing(session: SessionLike): SessionLike | undefined {
    let current: SessionLike | undefined = session
    for (let depth = 0; current !== undefined && depth < 8; depth++) {
      if (this.isActive(current)) return current
      if (!this.isChild(current)) return undefined
      const parent: unknown = current.header.parentSession
      current = typeof parent === 'string' ? this.agentOf(parent)?.session : undefined
    }
    return undefined
  }

  workspaceOf(session: SessionLike): string {
    try {
      const dir = this.ctx.workingDirectory?.get?.(session)
      if (typeof dir === 'string' && dir !== '') return dir
    } catch { /* not resolvable: fall through */ }
    return process.cwd()
  }

  rootOf(session: SessionLike): string { return projectRoot(this.workspaceOf(session), this.installedFn) }

  private locate(workspace: string | undefined): KitLocation {
    const settings = this.settings()
    if (this.deps.locate !== undefined) return this.deps.locate(workspace, settings)
    // AIDLC_KIT counts only from the environment Cortex was started with and from the .env of the
    // Cortex home. The launchers also copy the .env of the folder Cortex was started in into
    // `process.env`, and an agent can write that file: it never chooses the kit the host runs (R3-1).
    const kitEnv = trustedKitEnv(service<LaunchEnvironmentLike>(this.ctx, 'launchEnvironment'), process.env)
    const location = (this.deps.locateKit ?? locateKit)({
      setting: settings.kitPath, env: { ...process.env, AIDLC_KIT: kitEnv.value },
      ...workspace === undefined ? {} : { workspace, writableRoots: this.hold.writableRoots(workspace) },
    })
    if (kitEnv.ignored === null) return location
    const warning = kitEnvIgnoredReason(kitEnv.ignored, cortexHome())
    if (!this.kitEnvWarned) { this.kitEnvWarned = true; this.logger.warn(warning.message) }
    // A located kit says so in its warning (a warning it already has stays: the log has this one).
    return location.ok && location.warning === null ? { ...location, warning } : location
  }

  /** The lookup for body builds: reads a few marker files, so it is kept for 10 s per root and kit setting. */
  private located(root: string): KitLocation {
    const key = `${workspaceKey(root)}\u0000${this.settings().kitPath}`
    const hit = this.locations.get(key)
    const now = this.clock.now()
    if (hit !== undefined && now - hit.at < LOCATE_TTL_MS) return hit.location
    const location = this.locate(root)
    this.locations.set(key, { at: now, location })
    return location
  }

  /** A sandbox service the host reads optionally: the deps' own, the wave 8 child's, then the context's (null when none). */
  private port<T>(name: 'sandbox' | 'sandboxPolicy'): T | null {
    const given = this.deps[name]
    if (given !== undefined) return (given ?? null) as T | null
    return service<T>(this.wave8, name) ?? service<T>(this.ctx, name)
  }

  /**
   * The repository hold for `workspace` (P1-1; requests/A02.md item 14, B06 R16): what the kit
   * runner asks before every kit process that reads a git folder in the agents' reach, and what
   * A12's host commit asks (`AidlcHost.guardRepository`). The rule is repository-hold.ts.
   */
  guardRepository(workspace: string, signal: AbortSignal): Promise<'full' | 'partial' | 'not-needed'> {
    return this.hold.guard(workspace, signal)
  }

  /** The folders outside `workspace` that its agent processes may write (`AidlcHost.writableRoots`; repository-hold.ts). */
  writableRoots(workspace: string): string[] {
    return this.hold.writableRoots(workspace)
  }

  /** A kit call; a workspace with a hub is called by the hub's spelling, so its circuit and queue are one. */
  kit(workspace: string, call: KitCall, options: RunOptions = {}): Promise<KitOutcome> {
    return this.kitRunner.run(this.hubs.get(workspace)?.root ?? workspace, call, options)
  }

  kitResults(root: string): KitInputs { return this.hubs.get(root)?.kit ?? {} }

  async check(root: string, gate?: GateKey): Promise<void> {
    const hub = this.hubs.get(root)
    if (hub === undefined) return
    await hub.scheduler.check(gate)
  }

  async retryKit(root: string): Promise<void> {
    if (this.disposed) return
    this.runner.retry(root)
    this.python.reset()
    this.locations.clear()
    this.reviewDirs.delete(workspaceKey(root))
    this.logRefusals.delete(workspaceKey(root))
    const prefix = `${workspaceKey(root)}\u0000`
    for (const key of [...this.problemAt.keys()]) if (key.startsWith(prefix)) this.problemAt.delete(key)
    // Every other workspace asks again at its next read (the old answer stays until the new one lands).
    for (const entry of this.pythonResults.values()) entry.setting = null
    const probe = this.probePython(root)
    await Promise.all([probe, this.hubs.get(root)?.scheduler.retry() ?? Promise.resolve()])
    this.rebuildRoot(root)
  }

  /**
   * The Python probe result of the current setting for one workspace; a changed setting starts a
   * new probe (the old answer stays until it lands). The first probe starts with the workspace's
   * hub, so a session that does not use AIDLC never starts one.
   */
  private pythonNow(root: string): PythonResult | null {
    const entry = this.pythonResults.get(workspaceKey(root))
    const stale = entry === undefined ? this.hubs.get(root) !== undefined : entry.setting !== pythonSetting(this.settings())
    if (stale) void this.probePython(root)
    return entry?.result ?? null
  }

  /** Probe Python for the current setting and this workspace; the answer rebuilds the root's bodies. */
  private probePython(root: string): Promise<void> {
    const setting = pythonSetting(this.settings())
    const key = workspaceKey(root)
    const id = ++this.pythonProbeId
    const entry = this.pythonResults.get(key) ?? { setting, result: null, probe: id }
    entry.setting = setting
    entry.probe = id
    this.pythonResults.set(key, entry)
    return this.python.get(setting, this.hubs.get(root)?.root ?? root).then(result => {
      if (entry.probe !== id || this.disposed) return
      entry.result = result
      this.rebuildRoot(root)
    }, () => undefined)
  }

  /**
   * The workspace's review-record folder (`[paths].reviews` of the kit config, default
   * `aidlc/reviews`), as configured and with links resolved, as the kit's write guard compares it.
   * Kept 10 s per root and dropped when the workspace's files change.
   */
  async reviewsDirs(root: string): Promise<string[]> {
    return (await this.repoFacts(root)).dirs
  }

  /**
   * The review-record folder a kit process of `workspace` writes to, read from the repo config
   * anew for each call: the kit reads the file itself, so a value kept from before a change would
   * check one folder while the kit writes to another (R3-6). One config read per kit call that
   * writes a review record.
   */
  async reviewsFolder(workspace: string): Promise<string> {
    this.reviewDirs.delete(workspaceKey(workspace))
    return (await this.repoFacts(workspace)).dirs[0]!
  }

  /**
   * What the guards read from the repo config, kept 10 s per workspace and dropped when its files
   * change: the review folders (above) and whether the integration gate may be hard for the kit
   * (`integrationMayBeHard`: the push guard is a no-op otherwise).
   */
  private async repoFacts(root: string): Promise<{ dirs: string[]; integrationHard: boolean }> {
    const now = this.clock.now()
    const key = workspaceKey(root)
    const hit = this.reviewDirs.get(key)
    if (hit !== undefined && now - hit.at < LOCATE_TTL_MS) return hit
    let configured = 'aidlc/reviews'
    let raw: string | null = null
    try {
      raw = await this.fs.readText(join(root, CONFIG_PATH))
      if (raw !== null) {
        const value = tomlGet(parseToml(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw).table, 'paths.reviews')
        // As the kit reads it: `cfg['paths']['reviews'] or 'aidlc/reviews/'`, used as given (not trimmed).
        if (typeof value === 'string' && value !== '') configured = value
      }
    } catch { raw = null /* an unreadable config: the kit's default */ }
    const dir = isAbsolute(configured) ? resolve(configured) : resolve(root, configured)
    const real = nearestReal(dir, this.realpathFn)
    const facts = { at: now, dirs: real === dir ? [dir] : [dir, real], integrationHard: integrationMayBeHard(raw) }
    this.reviewDirs.set(key, facts)
    return facts
  }

  body(session: SessionLike): AidlcBody | null { return this.publishers.get(session.id)?.body ?? null }
  files(session: SessionLike): WorkspaceFiles | null { return this.publishers.get(session.id)?.builder.files ?? null }
  reminder(session: SessionLike): string { return this.registries.reminderText(session) }

  json(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), {
      status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
    })
  }

  // ---- AidlcHost: writing -------------------------------------------------------------------

  append<K extends AidlcRecordType>(session: SessionLike, type: K, data: AidlcRecords[K]): boolean {
    try {
      this.ctx.aidlcRecords.append(session, type, data)
      return true
    } catch (error) {
      this.counters.recordErrors += 1
      this.noteError(session.id, { code: 'record', message: `An AIDLC record could not be written: ${error instanceof Error ? error.message : String(error)}` })
      this.logger.warn(`could not append ${type}: ${String(error)}`)
      return false
    }
  }

  card(session: SessionLike, text: string, summary?: string): void {
    const agent = this.agentOf(session.id)
    if (agent === undefined) return
    this.deliverNotice(agent, this.deps.notice(text, summary ?? cardSummary(text)), 'a transcript card', () => { this.counters.cards += 1 })
  }

  /**
   * `writeNotice`, once more after the current event is published when it throws. A card asked
   * for inside a `session/event` observer of the same session (the activation and detection
   * records, a wave 8 handler) cannot append there: the Session refuses a nested append while an
   * event is being published, and the inbox splice of `inject` is an append too. A microtask runs
   * after that boundary closes; the idle-or-in-turn choice is made again then.
   */
  private deliverNotice(agent: AgentLike, message: unknown, what: string, written?: () => void): void {
    const attempt = (): void => { writeNotice(agent, message); written?.() }
    try {
      attempt()
    } catch {
      queueMicrotask(() => {
        if (this.disposed) return
        try { attempt() } catch (error) { this.logger.warn(`could not write ${what}: ${String(error)}`) }
      })
    }
  }

  /**
   * A backstop (a turn end, a command, a route, a tool): re-read this session's body once, and let
   * its workspace hub re-read the other sessions there, mark the gates for their quiet check and
   * refresh the kit's view at the backstop pace (`WorkspaceHub.poke`).
   */
  async refresh(session: SessionLike): Promise<void> {
    const governing = this.governing(session) ?? session
    const publisher = this.ensurePublisher(governing)
    this.hubs.get(publisher.root)?.poke(governing.id)
    await this.runRefresh(publisher, governing)
  }

  rebuild(session: SessionLike): void {
    const publisher = this.publishers.get(session.id)
    if (publisher === undefined) return
    const pending = publisher.rebuild(this.kitResults(publisher.root), () => this.hostStateFor(session, publisher))
    if (pending !== null) void pending.catch(error => this.buildFailed(session, error))
  }

  private rebuildAll(): void {
    for (const id of this.governed) {
      const session = this.agentOf(id)?.session
      if (session !== undefined) this.rebuild(session)
    }
  }

  private noteError(sessionId: string, reason: Reason): void {
    const list = this.errors.get(sessionId) ?? []
    if (!list.some(entry => entry.code === reason.code && entry.message === reason.message)) list.push(reason)
    this.errors.set(sessionId, list.slice(-10))
  }

  private buildFailed(session: SessionLike, error: unknown): void {
    this.noteError(session.id, { code: 'build', message: `The AIDLC snapshot could not be built: ${error instanceof Error ? error.message : String(error)}` })
    this.logger.warn(`snapshot build failed: ${String(error)}`)
  }

  // ---- bodies --------------------------------------------------------------------------------

  /** The session's publisher, created on first use (and again when the session moved to another root). */
  ensurePublisher(session: SessionLike): SessionPublisher {
    const root = this.rootOf(session)
    const existing = this.publishers.get(session.id)
    if (existing !== undefined && sameWorkspace(existing.root, root)) return existing
    const governed = this.governed.has(session.id)
    if (existing !== undefined) {
      existing.dispose()
      this.retiredCoalesced += existing.ticks.coalesced
      // The session moved to another root: it leaves the old root's hub (released when empty) ...
      if (governed) this.leaveHub(session.id, existing.root)
    }
    const live = this.liveOf(session)
    const startRev = Math.max(live.rev, this.revHigh.get(session.id) ?? 0)
    const publisher = new SessionPublisher(session.id, root, startRev, {
      fs: this.fs, clock: this.clock,
      tick: (rev, blocks) => this.writeTick(session.id, rev, blocks, session),
      changed: change => {
        this.counters.rebuilds += 1
        if (change.rev > (this.revHigh.get(session.id) ?? -1)) this.revHigh.set(session.id, change.rev)
        const current = this.agentOf(session.id)?.session ?? session
        this.registries.emit(this.registries.bodyChanged.all, current, change)
      },
    })
    publisher.publishing = governed
    this.publishers.set(session.id, publisher)
    if (governed) {
      // ... and joins the new root's, so that root's watcher and kit queue serve it.
      this.hubFor(root).sessions.add(session.id)
      if (existing !== undefined) void this.hubs.get(root)?.scheduler.refreshStatus()
    }
    return publisher
  }

  private leaveHub(id: string, root: string): void {
    const hub = this.hubs.get(root)
    if (hub === undefined) return
    hub.leave(id)
    if (hub.sessions.size === 0) {
      // The workspace's facts are kept before its hub goes (a later hub of it starts from them).
      this.kept.saveNow(hub)
      hub.dispose(); this.retiredInputBursts += hub.kitInputBursts; this.hubs.delete(root)
    }
  }

  private async runRefresh(publisher: SessionPublisher, session: SessionLike): Promise<void> {
    try {
      await publisher.refresh(this.kitResults(publisher.root), () => this.hostStateFor(session, publisher))
      this.hubs.get(publisher.root)?.noteFiles(publisher.builder.files)
    } catch (error) {
      this.buildFailed(session, error)
    }
  }

  /**
   * A tick only into a session that runs under AIDLC now (a volatile switch-off has no record of its
   * own), or one that is leaving and writes its last tick (`closing`: a disposed agent, whose
   * session is still attached, or the plugin switched off with the run ended).
   */
  private writeTick(sessionId: string, rev: number, blocks: BodyBlock[], fallback?: SessionLike): void {
    const session = this.agentOf(sessionId)?.session ?? fallback
    if (session === undefined) return
    if (!this.closing.has(sessionId) && (!this.governed.has(sessionId) || !this.isActive(session))) return
    this.appendTick(session, rev, blocks)
    this.noteCoalesced()
  }

  /**
   * Append one tick. A tick asked for while an event of the same session is being published (a
   * release from the observer of a run record) cannot be appended there: the session refuses a
   * nested append. It is written once more right after (a microtask); only that failure counts.
   */
  private appendTick(session: SessionLike, rev: number, blocks: BodyBlock[]): void {
    try {
      this.ctx.aidlcRecords.append(session, TICK_TYPE, { rev, blocks })
      this.counters.ticks += 1
    } catch {
      queueMicrotask(() => {
        if (!this.disposed && this.append(session, TICK_TYPE, { rev, blocks })) this.counters.ticks += 1
      })
    }
  }

  private noteCoalesced(): void {
    let total = this.retiredCoalesced
    for (const publisher of this.publishers.values()) total += publisher.ticks.coalesced
    this.counters.ticksCoalesced = total
  }

  /** One hub per root, shared by its sessions. */
  private hubFor(root: string): WorkspaceHub {
    let hub = this.hubs.get(root)
    if (hub === undefined) {
      hub = new WorkspaceHub(root, { fs: this.fs, runner: this.kitRunner, clock: this.clock, watchFn: this.watchFn, now: () => nowIso(this.clock), installed: this.installedFn, hostCall: () => this.kitHostRate.note(this.clock.now()) }, (source, paths, except) => this.hubChanged(source, paths, except ?? null))
      this.hubs.set(root, hub)
      if (!this.pythonResults.has(workspaceKey(root))) void this.probePython(root)
      this.kept.load(hub)
    }
    return hub
  }

  /** The prompt log's standing refusal for a workspace changed (null: it works again): its bodies show or drop the problem line. */
  private logRefused(root: string, reason: Reason | null): void {
    const key = workspaceKey(root)
    const before = this.logRefusals.get(key)
    if (reason === null) {
      if (before === undefined) return
      this.logRefusals.delete(key)
    } else {
      const shown: Reason = { code: reason.code, message: `The prompt log is not being written: ${neutralize(reason.message)}` }
      if (before !== undefined && before.code === shown.code && before.message === shown.message) return
      this.logRefusals.set(key, shown)
      this.logger.warn(`the prompt log is not being written in ${root}: ${reason.message}`)
    }
    this.rebuildRoot(root)
  }

  private hubChanged(hub: WorkspaceHub, paths: readonly string[] | null, except: string | null = null): void {
    if (paths !== null) this.reviewDirs.delete(workspaceKey(hub.root))
    // Kit results changed: the gate results kept over a restart are written a moment later.
    else this.kept.schedule(hub.root)
    if (paths !== null && hub.watcher !== null) this.counters.watchEvents = [...this.hubs.values()].reduce((n, h) => n + (h.watcher?.events ?? 0), 0)
    this.counters.kitStatus = [...this.hubs.values()].reduce((n, h) => n + h.scheduler.counts.status, 0)
    this.counters.kitResume = [...this.hubs.values()].reduce((n, h) => n + h.scheduler.counts.resume, 0)
    this.counters.kitChecks = [...this.hubs.values()].reduce((n, h) => n + h.scheduler.counts.checks, 0)
    for (const id of hub.sessions) {
      if (id === except) continue
      const publisher = this.publishers.get(id)
      const session = this.agentOf(id)?.session
      if (publisher === undefined || session === undefined) continue
      if (paths === null) this.rebuild(session)
      else void this.runRefresh(publisher, session)
    }
  }

  private rebuildRoot(root: string): void {
    for (const publisher of this.publishers.values()) {
      if (!sameWorkspace(publisher.root, root)) continue
      const session = this.agentOf(publisher.sessionId)?.session
      if (session !== undefined) this.rebuild(session)
    }
  }

  /** The kit block of the body. */
  kitBlock(root: string): AidlcBody['kit'] {
    const location = this.located(root)
    const source = snapshotKitSource(location)
    const python = this.pythonNow(root)
    const hub = this.hubs.get(root)
    const state = hub?.scheduler.state
    const ok = location.ok && (python === null || python.ok) && (state?.ok ?? true)
    let warning: Reason | null = source.warning
    if (location.ok && python !== null && !python.ok) warning = python.reason
    else if (location.ok && state !== undefined && !state.ok && state.reason !== null) warning = state.reason
    // "as of" is the newest real gate check (L4-aw1): a status or resume refresh is no gate result,
    // so with no check ever run the pane keeps "Last gate check never".
    return {
      ok, version: location.ok ? location.version : null, source: source.source,
      python: python !== null && python.ok ? python.version : null, warning, as_of: newestCheckAt(hub?.kit.checks),
    }
  }

  /** The core's Now card for a kit that is not ok (null when it is). */
  problemCard(root: string): NowCard | null {
    const used = new Set<string>()
    const card = this.composeProblem(root, used)
    // A problem that is gone forgets its time, so the same problem coming back later is new.
    const prefix = `${workspaceKey(root)}\u0000`
    for (const key of [...this.problemAt.keys()]) if (key.startsWith(prefix) && !used.has(key)) this.problemAt.delete(key)
    return card
  }

  private composeProblem(root: string, used: Set<string>): NowCard | null {
    const location = this.located(root)
    const python = this.pythonNow(root)
    const hub = this.hubs.get(root)
    const state = hub?.scheduler.state
    // The gate results' own time (what the pane's "as of" labels show), never a status refresh's.
    const checksAt = newestCheckAt(hub?.kit.checks)
    const since = (key: string): Iso => {
      const full = `${workspaceKey(root)}\u0000${key}`
      used.add(full)
      const at = this.problemAt.get(full)
      if (at !== undefined) return at
      const fresh = nowIso(this.clock)
      this.problemAt.set(full, fresh)
      return fresh
    }
    const guards = ' Guards are failing open, so writes under aidlc/reviews are not being checked.'
    const actions: NowCard['actions'] = [{ id: 'retry-kit', label: 'Retry the kit', primary: true }, { id: 'show-kit', label: 'Show kit path', primary: false }]
    if (!location.ok) {
      const key = `kit:${location.reason.code}`
      return {
        key, kind: 'problem', title: 'The AIDLC kit was not found', at: since(key), ask: 'retry the kit, or check its path.',
        detail: clip(`${neutralize(location.reason.message)}${guards}`, CAPS.detail), refs: [], actions, stats: [],
      }
    }
    if (python !== null && !python.ok) {
      return NOW_CARDS.pythonMissing({ key: `kit:${python.reason.code}`, at: since(`kit:${python.reason.code}`), tooOld: python.reason.code === 'python-too-old' })
    }
    if (state !== undefined && !state.ok && state.reason !== null) {
      const at = state.failedAt ?? since('kit:failed')
      // Named only when the newest gate result is older than the failure (a later check is current).
      const before = checksAt !== null && Date.parse(checksAt) <= Date.parse(at) ? checksAt : null
      if (state.reason.code === 'kit-timeout' && state.failedSeconds !== null) {
        return NOW_CARDS.kitTimeout({ key: 'kit:timeout', at, command: state.failedCall ?? 'aidlc', seconds: state.failedSeconds, since: at, asOf: before })
      }
      // The runner's own refusal: the kit did not stop, Cortex does not start it in this workspace.
      const refused = KIT_REFUSED_CODES.has(state.reason.code)
      return {
        key: `kit:${state.reason.code}`, kind: 'problem', at,
        title: refused ? 'The AIDLC kit cannot run in this workspace' : 'The AIDLC kit stopped responding',
        ask: refused ? 'fix what the message names, then retry the kit.' : 'retry the kit, or check its path.',
        detail: clip(`${state.failedCall ?? 'The kit'} failed: ${neutralize(state.reason.message)}${before === null ? '' : ' Gate results below are from before that time.'}${guards}`, CAPS.detail),
        refs: [], actions, stats: [],
      }
    }
    return null
  }

  /** The host's own state at build time for one session's body. */
  hostStateFor(session: SessionLike, publisher: SessionPublisher): HostState {
    const root = publisher.root
    const live = this.liveOf(session)
    const governed = this.governed.has(session.id)
    const hub = this.hubs.get(root)
    const kit = this.kitBlock(root)
    let best: { card: NowCard; priority: number } | null = null
    const approvals: Approval[] = []
    let campaign: BodyContribution['campaign'] | undefined
    let taskModules: BodyContribution['taskModules'] | undefined
    let stopHeld: string | null | undefined
    let tokens = 0
    const errors: Reason[] = [...(this.errors.get(session.id) ?? [])]
    const logRefusal = this.logRefusals.get(workspaceKey(root))
    if (logRefusal !== undefined && governed) errors.push(logRefusal)
    // AIDLC still on for this session, but the plugin is switched off and its run has ended: it is
    // no longer governed, and its body says so (S2-10), instead of a frozen body shown as on.
    if (!governed && live.active && !this.isChild(session) && !this.isActive(session)) {
      let since = this.offAt.get(session.id)
      if (since === undefined) { since = nowIso(this.clock); this.offAt.set(session.id, since) }
      best = { card: pluginOffCard(since), priority: NOW_PRIORITY.problem }
    } else {
      this.offAt.delete(session.id)
    }
    if (governed) {
      const problem = this.problemCard(root)
      if (problem !== null) best = { card: problem, priority: NOW_PRIORITY.problem }
      // While the kit is down (not found, Python missing or too old, stopped responding) gate checks
      // and approvals cannot work: its problem card stays the Now card above any approval, question or
      // held card (L4-aw1); the loop refuses an approval action while the kit is down (requests/A11.md).
      const kitDown = problem !== null && !kit.ok
      for (const provider of this.registries.nowProviders.all) {
        let contribution: BodyContribution | null | undefined
        try {
          contribution = provider({ session, live, body: publisher.body, kitOk: kit.ok })
        } catch (error) {
          errors.push({ code: 'provider', message: `A Now card provider failed: ${String(error)}` })
          continue
        }
        if (contribution === null || contribution === undefined) continue
        if (!kitDown && contribution.now !== undefined && contribution.now !== null && (best === null || contribution.now.priority > best.priority)) best = contribution.now
        // Nonces are the core's (host memory only): whatever a provider put there is replaced.
        if (contribution.approvals !== undefined) for (const approval of contribution.approvals) approvals.push({ ...approval, nonce: this.nonces.of(approval.id, root) })
        if (contribution.campaign !== undefined) campaign = contribution.campaign
        if (contribution.taskModules !== undefined) taskModules = contribution.taskModules
        if (contribution.stopHeld !== undefined) stopHeld = contribution.stopHeld
        if (contribution.errors !== undefined) errors.push(...contribution.errors)
        const total = contribution.activity?.tokens
        if (typeof total === 'number' && Number.isFinite(total) && total > tokens) tokens = Math.floor(total)
      }
    }
    // The run's agents: every agent the team fold has seen (live tags and history segments) and every
    // child agent of the root seen in this host start, tagged or not (workflow members and other
    // staff children, L9-aw1), so the total the pane keeps as its floor never drops when agents
    // leave. Roles (the registry) are not agents.
    this.noteCampaign(hub, session.id, governed, campaign)
    const agentIds = new Set<string>(this.kept.childrenOf(session.id))
    for (const tag of live.team.live) agentIds.add(tag.agentId)
    for (const segment of live.team.history) agentIds.add(segment.agentId)
    const at = this.clock.now()
    return {
      at: new Date(at).toISOString(), today: localDay(at), kit,
      now: best?.card ?? null, approvals, nonce: id => this.nonces.of(id, root), runStartedAt: live.run?.started_at ?? null,
      inFlight: hub?.scheduler.inFlight() ?? {}, team: live.team.live,
      check: hub?.scheduler.checkState ?? { running: false, stale: false },
      guards: this.healthGuards(session.id),
      stopHeld: stopHeld ?? null,
      activity: { events: Math.max(0, session.seq ?? 0), agents: agentIds.size, tokens },
      errors,
      ...campaign === undefined ? {} : { campaign },
      ...taskModules === undefined ? {} : { taskModules },
    }
  }

  /** The campaign a governed session runs feeds its workspace's validation checks (`--results`); none otherwise. */
  private noteCampaign(hub: WorkspaceHub | undefined, sessionId: string, governed: boolean, campaign: BodyContribution['campaign'] | undefined): void {
    if (hub === undefined) return
    hub.noteCampaign(sessionId, governed && campaign !== undefined && campaign !== null && campaign.stage !== 'cancelled' && campaign.id !== '' ? campaign.id : null)
  }

  // ---- activation ----------------------------------------------------------------------------

  /** Attach or release the core's machinery for one live agent after its state may have changed. */
  sync(agent: AgentLike): void {
    if (this.disposed) return
    const session = agent.session
    const rootSession = !this.isChild(session)
    const governed = rootSession && this.isActive(session)
    const id = session.id
    if (!rootSession) this.noteChild(session)
    let changed = false
    if (governed && !this.governed.has(id)) {
      this.governed.add(id)
      const publisher = this.ensurePublisher(session)
      publisher.publishing = true
      this.hubFor(publisher.root).sessions.add(id)
      void this.runRefresh(publisher, session).then(() => this.hubs.get(publisher.root)?.scheduler.refreshStatus())
      changed = true
    } else if (!governed && this.governed.has(id)) {
      // Still on but no longer governed: the plugin was switched off and the run has ended. The
      // body says so and its last tick is written; a session turned off (`/aidlc off`) gets none.
      this.release(id, session, rootSession && this.liveOf(session).active ? 'off' : 'drop')
      changed = true
    }
    this.syncTools(agent)
    if (changed) this.syncDescendants(id)
  }

  /** A child agent below a governed root is one of the run's agents (counted even when no role tag names it). */
  private noteChild(session: SessionLike): void {
    const governing = this.governing(session)
    if (governing === undefined || governing.id === session.id) return
    const seen = this.kept.childrenOf(governing.id)
    if (seen.size >= MAX_CHILDREN || seen.has(session.id)) return
    seen.add(session.id)
    // The first agents of a run are kept over a restart, so "agents used" does not fall (H1-12).
    const root = this.publishers.get(governing.id)?.root
    if (root !== undefined && seen.size <= MAX_AGENTS) this.kept.schedule(root)
  }

  /** A root entered or left AIDLC: every live agent below it gains or loses its AIDLC tools at once. */
  private syncDescendants(rootId: string): void {
    for (const other of this.liveAgents()) {
      if (other.session.id !== rootId && descendsFrom(this, other.session, rootId)) this.syncTools(other)
    }
  }

  /**
   * The session stops being governed. `drop`: a pending tick is dropped (it left AIDLC; writeTick
   * checks it). `flush`: its pending tick is written first (a disposed agent: the session is still
   * attached, S2-6). `off`: the body is rebuilt with the plugin-off card and that last change is
   * ticked, so the pane stops showing it as on (S2-10). The hub is left last, so the last body keeps
   * the workspace's kit results.
   */
  private release(id: string, session?: SessionLike, mode: 'drop' | 'flush' | 'off' = 'drop'): void {
    this.governed.delete(id)
    const publisher = this.publishers.get(id)
    if (publisher === undefined) return
    if (mode !== 'drop' && session !== undefined) {
      this.closing.add(id)
      try {
        if (mode === 'off' && publisher.body !== null) {
          const pending = publisher.rebuild(this.kitResults(publisher.root), () => this.hostStateFor(session, publisher))
          if (pending !== null) void pending.catch(error => this.buildFailed(session, error))
        }
        publisher.ticks.flush()
      } finally {
        this.closing.delete(id)
      }
    } else {
      publisher.ticks.flush()
    }
    publisher.publishing = false
    this.leaveHub(id, publisher.root)
  }

  /** `/aidlc on|off` (and the pane's "Turn on now", through the command). */
  async activate(agent: AgentLike, on: boolean): Promise<CommandResult> {
    const settings = this.settings()
    const session = agent.session
    if (this.isChild(session)) return { kind: 'error', text: "AIDLC is switched on or off in the main session, not in an agent's session." }
    const live = this.liveOf(session)
    const refusal = activationRefusal(settings, on)
    if (refusal !== null) return { kind: 'error', text: refusal }
    if (on && live.active) return { kind: 'success', text: 'AIDLC is already on for this session.' }
    if (!on && !live.active) {
      // A session that was never on (or is off already): the person's off is still recorded once,
      // so auto-start sees the opt-out and does not promote the session on the next message.
      if (this.userOff.has(session.id)) return { kind: 'success', text: 'AIDLC is already off for this session.' }
      if (!this.append(session, 'plugin:aidlc/activate', activationRecord(false, 'user'))) {
        return { kind: 'error', text: 'AIDLC could not record the change for this session. See the log for details.' }
      }
      this.userOff.add(session.id)
      this.sync(agent)
      return { kind: 'success', text: 'AIDLC off for this session.' }
    }
    if (!on && live.run !== null && runOpen(live)) {
      // The person ended the run by turning AIDLC off; record it so nothing resumes it later.
      this.append(session, 'plugin:aidlc/run', { id: live.run.id, kind: live.run.kind, state: 'cancelled', phase: live.run.phase, goal: null, note: 'AIDLC turned off by the person.' })
    }
    if (!this.append(session, 'plugin:aidlc/activate', activationRecord(on, 'user'))) {
      return { kind: 'error', text: 'AIDLC could not record the change for this session. See the log for details.' }
    }
    if (on) this.userOff.delete(session.id)
    else this.userOff.add(session.id)
    this.sync(agent)
    return { kind: 'success', text: on ? 'AIDLC on: this session runs under the AIDLC lifecycle.' : 'AIDLC off for this session.' }
  }

  /** A committed event of any live session. */
  onEvent(session: SessionLike, event: EventLike): void {
    if (this.disposed) return
    const type = event.type
    if (type === 'plugin:aidlc/activate' && event.ignorable === true) {
      const agent = this.agentOf(session.id)
      if (agent !== undefined) this.sync(agent)
      const data = event.data as AidlcRecords['plugin:aidlc/activate'] | undefined
      if (data !== undefined && typeof data.on === 'boolean') {
        if (data.on) this.userOff.delete(session.id)
        else if (data.by === 'user') this.userOff.add(session.id)
      }
      if (data !== undefined && typeof data.on === 'boolean') this.card(session, activationCardText(data, this.installedFn(this.rootOf(session))))
      return
    }
    if (type === 'plugin:aidlc/detect' && event.ignorable === true) {
      const text = detectionCardText(event.data as AidlcRecords['plugin:aidlc/detect'])
      if (text !== null && this.liveOf(session).detect !== null) this.card(session, text)
      return
    }
    if (type === 'plugin:aidlc/run' && event.ignorable === true) {
      const agent = this.agentOf(session.id)
      if (agent !== undefined) this.sync(agent)
      return
    }
    if (type === 'turn/start') {
      // A volatile setting (the plugin switch) has no record: each turn edge applies it.
      const agent = this.agentOf(session.id)
      if (agent !== undefined) this.sync(agent)
      return
    }
    if (type === 'turn/end') {
      const agent = this.agentOf(session.id)
      if (agent !== undefined) this.sync(agent)
      const governing = this.governing(session)
      if (governing === undefined) return
      this.registries.emit(this.registries.turnEnd.all, session, agent, event)
      void this.refresh(governing)
      if (governing.id === session.id) this.promptLog.turnEnd(session)
      return
    }
    if (type === 'user/message' || type === 'assistant/message') this.promptLog.message(session, event)
  }

  // ---- tools and the guide section --------------------------------------------------------------

  /** Attach the tools this agent should have now and detach the rest. */
  syncTools(agent: AgentLike): void {
    if (agent.ctx?.tools?.register === undefined) return
    const governing = this.governing(agent.session)
    const root = governing !== undefined && governing.id === agent.session.id
    const wanted = new Map<string, HostTool>()
    if (governing !== undefined) {
      for (const tool of [...this.coreTools, ...this.registries.tools.all]) {
        const scope = tool.scope ?? 'all'
        if (scope === 'root' && !root) continue
        if (scope === 'child' && root) continue
        try {
          if (tool.when !== undefined && !tool.when(agent, { root, governing })) continue
        } catch { continue }
        wanted.set(tool.name, tool)
      }
    }
    let have = this.tools.get(agent)
    if (have === undefined) { have = new Map(); this.tools.set(agent, have) }
    for (const [name, dispose] of [...have]) {
      if (wanted.has(name)) continue
      have.delete(name)
      try { void Promise.resolve(dispose()).catch(() => undefined) } catch { /* already gone */ }
    }
    for (const [name, tool] of wanted) {
      if (have.has(name)) continue
      try {
        have.set(name, agent.ctx.tools.register(this.deps.defineTool(tool.define(agent))))
      } catch (error) {
        this.logger.warn(`could not add the ${name} tool: ${String(error)}`)
      }
    }
  }

  private detachAgent(agent: AgentLike): void {
    const have = this.tools.get(agent)
    if (have !== undefined) {
      for (const dispose of have.values()) { try { void Promise.resolve(dispose()).catch(() => undefined) } catch { /* gone */ } }
      this.tools.delete(agent)
    }
    const prompt = this.prompts.get(agent)
    if (prompt !== undefined) {
      this.prompts.delete(agent)
      try { void Promise.resolve(prompt()).catch(() => undefined) } catch { /* gone */ }
    }
  }

  /** The stable `aidlc:guide` text for one agent ('' when the agent is not governed). */
  guideFor(agent: AgentLike): string {
    const governing = this.governing(agent.session)
    if (governing === undefined) return ''
    const files = this.publishers.get(governing.id)?.builder.files ?? null
    const tools = [...(this.tools.get(agent)?.keys() ?? [])].filter(name => name.startsWith('aidlc_'))
    const child = governing.id !== agent.session.id
    const tag = child ? this.liveOf(governing).team.live.find(entry => entry.agentId === agent.session.id) : undefined
    return guideText({
      aidlcRoot: files?.aidlcRoot ?? 'aidlc',
      requirements: files?.config?.paths.requirements ?? null,
      design: files?.config?.paths.designHld ?? null,
      installed: files?.installed ?? this.installedFn(this.rootOf(governing)),
      tools: tools.length > 0 ? tools : [...CORE_TOOL_NAMES],
      child,
      role: tag?.display ?? null,
      // The repo's own adoption mode (A.8b: its file always wins); unknown until its config is read.
      mode: files?.config?.mode ?? null,
    })
  }

  private installGuide(agent: AgentLike): void {
    if (this.prompts.has(agent)) return
    const section = { name: 'aidlc:guide', order: GUIDE_ORDER, interpolate: false, text: () => this.guideFor(agent) }
    try {
      if (typeof agent.ctx?.inject === 'function') {
        const fiber = agent.ctx.inject(['systemPrompt'], (scope: Any) => { scope.systemPrompt.section(section) })
        this.prompts.set(agent, () => fiber?.dispose?.())
      } else if (agent.ctx?.systemPrompt?.section !== undefined) {
        this.prompts.set(agent, agent.ctx.systemPrompt.section(section))
      }
    } catch (error) {
      this.logger.warn(`could not add the AIDLC guide section: ${String(error)}`)
    }
  }

  async agentCreated(agent: AgentLike, source: unknown): Promise<void> {
    this.installGuide(agent)
    this.sync(agent)
    // Before the entries applied, their hooks are missing or partial: defer, `startEntries` replays.
    if (!this.entriesReady) { if (!this.deferredCreated.has(agent)) this.deferredCreated.set(agent, source); return }
    this.registries.emit(this.registries.agentCreated.all, agent, { source, governing: this.governing(agent.session) })
  }

  agentDisposed(agent: AgentLike): void {
    this.deferredCreated.delete(agent)
    this.detachAgent(agent)
    const id = agent.session.id
    // The agent left the registry before its session detaches: the pending tick is written now.
    if (this.governed.has(id)) this.release(id, agent.session, 'flush')
    // Its guard counters and run activity stay in the workspace's kept facts (the session may be opened again).
    this.kept.retire(id)
    const publisher = this.publishers.get(id)
    if (publisher !== undefined) { publisher.dispose(); this.retiredCoalesced += publisher.ticks.coalesced; this.publishers.delete(id) }
    this.offAt.delete(id)
    this.promptLog.forget(id)
    this.warned.delete(id)
    this.errors.delete(id)
  }

  // ---- guards ---------------------------------------------------------------------------------

  /** The guards block of the body: human-approval and rule denials only (`unjudged` lines are not in `denied`). */
  private healthGuards(id: string): { failOpen: number; denied: number; lastDenial: string | null } {
    const entry = this.kept.shown(id)
    return entry === undefined ? { failOpen: 0, denied: 0, lastDenial: null } : { failOpen: entry.failOpen, denied: entry.denied, lastDenial: entry.lastDenial }
  }

  /** The token totals kept over a restart for one root session, and the report of new ones (A12; persist.ts). */
  keptTokens(rootId: string): Readonly<Record<string, number>> { return this.kept.keptTokens(rootId) }
  keepTokens(rootId: string, tokens: Readonly<Record<string, number>>): void { this.kept.keepTokens(rootId, { ...tokens }) }

  private warnOnce(agent: AgentLike, session: SessionLike, key: string, message: string): void {
    const set = this.warned.get(session.id) ?? new Set<string>()
    this.warned.set(session.id, set)
    if (set.has(key)) return
    set.add(key)
    this.logger.warn(message)
    // The warning is in the log and on the pane even when the card cannot be written.
    this.deliverNotice(agent, this.deps.notice(`AIDLC warning: ${message}`, `AIDLC warning: ${cardSummary(message)}`), 'a warning card')
  }

  /** What the guard chain (guards.ts) reads and asks of this host. */
  private makeGuardPort(): GuardChainPort {
    return {
      disposed: () => this.disposed,
      governing: session => this.governing(session),
      workspaceOf: session => this.workspaceOf(session),
      rootOf: session => this.rootOf(session),
      installed: root => this.installedFn(root),
      counters: this.counters,
      counts: governing => this.kept.counts(governing.id),
      changed: (governing, rebuild) => {
        this.kept.schedule(this.rootOf(governing))
        if (rebuild) this.rebuild(governing)
      },
      judge: call => this.registries.judge(call),
      judgeWrite: call => this.registries.judgeWrite(call),
      policyMode: session => this.hold.policyOf(session)?.mode,
      shellCommits: (root, signal) => this.hold.shellCommits(root, signal),
      hasTool: (agent, name) => this.tools.get(agent)?.has(name) === true,
      folders: governing => {
        const files = this.publishers.get(governing.id)?.builder.files
        const paths = files?.config?.paths
        return { aidlcRoot: files?.aidlcRoot ?? 'aidlc', requirements: paths?.requirements, designHld: paths?.designHld, designLld: paths?.designLld }
      },
      roleOf: (governing, agent) => this.liveOf(governing).team.live.find(entry => entry.agentId === agent.session.id)?.role ?? null,
      readText: path => this.fs.readText(path),
      reviewsDirs: root => this.reviewsDirs(root),
      integrationHard: async root => (await this.repoFacts(root)).integrationHard,
      realpath: path => this.realpathFn(path),
      kit: (root, call, options) => this.kit(root, call, options),
      warnOnce: (agent, governing, key, message) => { this.warnOnce(agent, governing, key, message) },
      log: message => { this.logger.info?.(message) },
    }
  }

  /** `tools/pre-execute`: guard rules, write scopes, then the kit's guards for calls that might match (`guardChain`). */
  preExecute(exec: GuardExec, next: () => Promise<unknown>): Promise<unknown> {
    return guardChain(this.guardPort, exec, next)
  }

  // ---- projections ----------------------------------------------------------------------------

  private async registerProjection<S>(definition: ProjectionDefinitionLike<S>): Promise<ProjectionHandleLike<S>> {
    return await this.ctx.sessionProjections.register(definition) as ProjectionHandleLike<S>
  }

  /** Register the `aidlc` projection, await it, and keep the handle. */
  async registerLive(): Promise<void> {
    const handle = await this.ctx.sessionProjections.register(aidlcProjection) as ProjectionHandleLike<AidlcLive>
    this.reader.attach(handle)
    // The run state on Session list rows (`aidlcRun`, a summary unit): an unopened session shows its
    // running or paused dot from the list (A.3 step 8, L3-aw1). The host never reads it itself.
    try {
      this.runSummaryHandle = await this.ctx.sessionProjections.register(runSummaryProjection) as unknown
    } catch (error) {
      this.logger.warn(`could not register the session row projection: ${String(error)}`)
    }
  }

  // ---- routes ---------------------------------------------------------------------------------

  /** The mounted slot of one path (registered with Cortex on first use). */
  private slotFor(path: string): RouteSlot {
    let slot = this.mounted.get(path)
    if (slot === undefined) {
      const handlers = new Map<string, (request: RouteRequest) => Promise<Response> | Response>()
      const fetch = (request: Request): Promise<Response> => this.dispatch(path, handlers, request)
      let dispose: () => unknown = () => undefined
      try {
        const register = () => this.ctx.connection.fetch.register({ path, methods: ['GET', 'POST'], requestBody: 'buffered', fetch })
        dispose = typeof this.ctx.effect === 'function' ? this.ctx.effect(register, `aidlc ${path}`) : register()
      } catch (error) {
        this.logger.warn(`could not mount ${path}: ${String(error)}`)
      }
      slot = { handlers, dispose, held: false }
      this.mounted.set(path, slot)
    }
    return slot
  }

  /**
   * The path of every action route is mounted from the start and stays mounted with no handler
   * (hand-off review R2-04): while the wave 8 child is down (a service is missing, still starting
   * or restarting), a click in the pane answers 503 `not-ready` from `dispatch` instead of a 404
   * of Cortex that says nothing. The wave 8 packages add their handlers to these slots.
   */
  mountActionPaths(): void {
    for (const name of Object.values(ACTION_ROUTE_NAMES)) this.slotFor(apiPath(name)).held = true
  }

  private mountRoute(entry: RouteEntry): () => void {
    this.slotFor(entry.path).handlers.set(entry.method, entry.handler)
    return () => {
      const current = this.mounted.get(entry.path)
      if (current === undefined) return
      current.handlers.delete(entry.method)
      if (current.handlers.size === 0 && !current.held) {
        this.mounted.delete(entry.path)
        try { void Promise.resolve(current.dispose()).catch(() => undefined) } catch { /* gone */ }
      }
    }
  }

  /** One request: method, origin fence for POST, the named session, then the handler. */
  async dispatch(path: string, handlers: Map<string, (request: RouteRequest) => Promise<Response> | Response>, request: Request): Promise<Response> {
    const method = request.method.toUpperCase()
    const handler = handlers.get(method)
    // An action route whose package has not started (a wave 8 service is missing or still starting)
    // says so, instead of "method not allowed" with nothing to go on (hand-off H1-04).
    if (handler === undefined && method === 'POST' && !this.entriesLive) {
      return this.json(503, { ok: false, code: 'not-ready', message: 'AIDLC actions are not available yet: the run loop has not started. See the Cortex log for the service it waits for.' })
    }
    if (handler === undefined || (method !== 'GET' && method !== 'POST')) return this.json(405, { ok: false, code: 'method', message: `${method} is not allowed on ${path}.` })
    const url = new URL(request.url)
    let body: Record<string, unknown> = {}
    if (method === 'POST') {
      const origin = request.headers.get('origin')
      if (origin !== null && origin !== '' && origin !== 'null') {
        let host: string | null = null
        try { host = new URL(origin).host } catch { host = null }
        const expected = request.headers.get('host') ?? url.host
        if (host !== expected) return this.json(403, { ok: false, code: 'origin', message: 'Cross-origin requests are refused.' })
      } else if (origin === 'null') {
        return this.json(403, { ok: false, code: 'origin', message: 'Cross-origin requests are refused.' })
      }
      try {
        const parsed = await request.json() as unknown
        if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) body = parsed as Record<string, unknown>
      } catch { /* empty or not JSON: an empty body */ }
    }
    const named = method === 'POST' ? body.session : url.searchParams.get('session')
    const valid = typeof named === 'string' && SESSION_ID.test(named)
    let agent = valid ? this.agentOf(named) : undefined
    // The pane reads a stored session that has AIDLC on but no live agent (after a restart): the
    // person has it open, which A.3 step 8 counts as opening it (L4-aw1).
    if (agent === undefined && valid && method === 'GET') agent = await this.stored.resolve(named)
    try {
      return await handler({ request, url, method, agent, body })
    } catch (error) {
      this.logger.warn(`${method} ${path} failed: ${String(error)}`)
      return this.json(500, { ok: false, code: 'internal', message: 'The AIDLC route failed; see the log.' })
    }
  }

  /** The Session Controller: the deps' own, the one Cortex provided, then `ctx.get` (null when none). */
  private sessionController(): SessionControllerLike | null {
    let value: unknown = this.deps.sessions
    if (value === undefined) value = this.controllerValue
    if (value === undefined) value = service<unknown>(this.ctx, 'sessionController') ?? undefined
    return controllerOf(value)
  }

  /**
   * Cortex provided the Session Controller (index.ts reads it optionally). The opening at start
   * waits for it: the plugin can start before the controller has, and with no controller then the
   * sessions with a running run were never opened (L3-aw1, L4-aw1).
   */
  setSessionController(value: unknown): void {
    this.controllerValue = value
    this.maybeOpen()
  }

  /**
   * Facts of the host that need no session (`GET /api/aidlc/state` without one, and its 404).
   * `entries`: the run loop, the agent team and the campaigns have started (their handlers are
   * registered); false while a service they need is missing or still starting.
   */
  hostFacts(): Record<string, unknown> {
    return { enabled: this.settings().enabled, epoch: this.epoch, openAtStart: this.openOutcome ?? { kind: 'pending' }, entries: this.entriesLive }
  }

  /** The core's GET routes. */
  mountReadRoutes(): void {
    const host: ReadRoutesHost = {
      json: (status, body) => this.json(status, body),
      snapshot: async (request, since, epoch) => {
        const started = this.perfNow()
        this.resyncIfOff(request.agent!)
        const session = request.agent!.session
        const publisher = this.ensurePublisher(session)
        // From memory: a body is in hand and this fetch does not rebuild it (the off state's first paint re-reads the files).
        let built = publisher.body === null
        if (!this.governed.has(session.id) && since < 0) { built = true; await this.runRefresh(publisher, session) }
        else await publisher.ready(this.kitResults(publisher.root), () => this.hostStateFor(session, publisher)).catch(error => this.buildFailed(session, error))
        if (publisher.body === null) { built = true; await this.runRefresh(publisher, session) }
        if (publisher.body === null) return { ok: false, code: 'no-body', message: 'The AIDLC body could not be built.' }
        const { kind, ...response } = publisher.ring.response(this.epoch, since, epoch)
        ;(built ? this.fetchBuildMs : this.fetchMs).record(this.perfNow() - started)
        if (kind === 'full') this.counters.fetchFull += 1
        else if (kind === 'patch') {
          this.counters.fetchPatch += 1
          // The answer's size as sent (UTF-8 JSON), measured after the time was taken.
          this.patchBytes.record(Buffer.byteLength(JSON.stringify(response), 'utf8'))
        } else this.counters.fetchEmpty += 1
        return response
      },
      state: async request => { this.resyncIfOff(request.agent!); return this.stateOf(request.agent!) },
      facts: () => this.hostFacts(),
      realpath: async path => this.realpathFn(path),
      setupPreview: request => this.setupPreview(request.agent!, undefined, setupChoice(request.url)),
      kitCheck: () => this.kitCheck(),
      repoConfig: request => this.repoConfig(request.agent!),
      modePreview: (request, mode, profile) => loadModePreview(this.configDeps(), this.rootOf(request.agent!.session), mode, profile),
      lazy: async request => {
        this.resyncIfOff(request.agent!)
        const session = request.agent!.session
        const publisher = this.ensurePublisher(session)
        await publisher.ready(this.kitResults(publisher.root), () => this.hostStateFor(session, publisher)).catch(() => undefined)
        const body = publisher.body
        if (body === null) return null
        return { root: publisher.root, body, files: publisher.builder.files, checks: this.kitResults(publisher.root).checks ?? {}, fs: this.fs }
      },
    }
    const routes = readRoutes(host)
    for (const [name, handler] of Object.entries(routes)) {
      const path = `${API}/${name}`
      this.registries.reserved.add(`GET ${path}`)
      this.mountRoute({ method: 'GET', path, handler })
    }
  }

  /**
   * A read of a session still governed that is no longer active (the plugin was switched off on
   * the Plugins page after its run ended, with no turn edge since: that setting has no event) first
   * releases it, so the read serves the plugin-off body instead of a frozen body shown as on (S2-10).
   */
  private resyncIfOff(agent: AgentLike): void {
    if (this.governed.has(agent.session.id) && !this.isActive(agent.session)) this.sync(agent)
  }

  async stateOf(agent: AgentLike): Promise<Record<string, unknown>> {
    const session = agent.session
    const settings = this.settings()
    const live = this.liveOf(session)
    const root = this.rootOf(session)
    const location = this.locate(root)
    this.noteCoalesced()
    return {
      enabled: settings.enabled, active: this.isActive(session), mode: live.mode, started: live.started,
      workspace: this.workspaceOf(session), root, installed: this.installedFn(root),
      kit: { ...this.kitBlock(root), reason: location.ok ? null : location.reason },
      run: live.run, rev: live.rev, epoch: this.epoch,
      counters: { ...this.counters, extra: { ...this.counters.extra, ...this.measuredCounters() } }, kitRunner: this.runner.stats(),
      openAtStart: this.openOutcome ?? { kind: 'pending' }, entries: this.entriesLive,
    }
  }

  /**
   * The D.2 counters the core measures rather than counts (served in `counters.extra` of
   * `GET /api/aidlc/state`; requests A23 item 3):
   *   - `watchers` / `kitQueues`: the most watcher sets / kit queues any one workspace has
   *     (workspaces told apart by `workspaceKey`, so two spellings of one folder count as one);
   *     L14 expects 1 for two sessions on one workspace. `workspaces`: workspaces with a hub.
   *   - `patchBytesMedian` / `patchBytesMax` over the last 256 patch answers, `patchBytesTotal`
   *     over all of them (with `fetchPatch`).
   *   - `fetchMsMax` / `fetchMsMedian` over the last 256 fetches answered from memory (time from
   *     the request to the answer, serialization excluded); `fetchBuildMsMax` for fetches that built
   *     the body (first paint of a session, the off state's re-read).
   *   - `checkResults`: validation checks that carried campaign JUnit files (live workspaces).
   *   - `kitSpawnsLastMinute` / `kitSpawnsPerMinMax`: kit calls other than guards (status, resume,
   *     check, log, setup, version) in the last minute and the most in any sliding minute of this
   *     host start, whoever asked: the host itself, a model tool, a person. Information: the
   *     budget is judged on the host-initiated part below. Calls the runner joins to one in
   *     flight count once each, so this is an upper bound.
   *   - `kitHostLastMinute` / `kitHostPerMinMax`: the host-initiated part of the two above (the
   *     kit queues' own `status`, `resume` and checks, and the prompt log); model tool calls,
   *     setup and the version probe are left out (D.2 "Kit calls": steady state at most 6 per
   *     minute: two backstop refreshes are 4, which leaves 2 for the prompt log).
   *   - `kitInputBursts`: the steady/churn marker, monotonic over this host start. It moves on a
   *     watcher burst that reached the kit inputs (`status` + `resume` at the 2 s spacing follow)
   *     and on each `check` a kit queue starts by itself. A check runs only when gate evidence
   *     changed (a campaign JUnit file and git HEAD after a commit included, which no counted
   *     burst reports), was never checked, went stale or was asked for, so it is designed work
   *     too. An interval in which the marker did not move is steady: the host starts only the
   *     30 s backstop `status` + `resume` (at most 4 a minute) and one prompt log call per root
   *     reply or person message.
   */
  measuredCounters(): Record<string, number> {
    const perWorkspace = new Map<string, { watchers: number; queues: number }>()
    let checkResults = 0
    let kitInputBursts = this.retiredInputBursts
    for (const hub of this.hubs.values()) {
      kitInputBursts += hub.kitInputBursts
      const key = workspaceKey(hub.root)
      const entry = perWorkspace.get(key) ?? { watchers: 0, queues: 0 }
      entry.queues += 1
      if (hub.watcher !== null) entry.watchers += 1
      perWorkspace.set(key, entry)
      checkResults += hub.scheduler.counts.resultsPassed
    }
    let watchers = 0
    let kitQueues = 0
    for (const entry of perWorkspace.values()) { watchers = Math.max(watchers, entry.watchers); kitQueues = Math.max(kitQueues, entry.queues) }
    const ms = (value: number): number => Math.round(value * 100) / 100
    return {
      watchers, kitQueues, workspaces: perWorkspace.size,
      kitSpawnsLastMinute: this.kitRate.count(this.clock.now()), kitSpawnsPerMinMax: this.kitRate.most,
      kitHostLastMinute: this.kitHostRate.count(this.clock.now()), kitHostPerMinMax: this.kitHostRate.most, kitInputBursts,
      patchBytesMedian: Math.round(this.patchBytes.median()), patchBytesMax: this.patchBytes.max(), patchBytesTotal: this.patchBytes.total,
      fetchMsMax: ms(this.fetchMs.max()), fetchMsMedian: ms(this.fetchMs.median()), fetchBuildMsMax: ms(this.fetchBuildMs.max()),
      checkResults,
    }
  }

  /** `GET /api/aidlc/setup?preview=1` and the `/aidlc init|upgrade` preview: writes nothing. */
  async setupPreview(agent: AgentLike, kind?: 'init' | 'upgrade', choice: Partial<Pick<Settings, 'profile' | 'mode'>> = {}): Promise<{ ok: true; plan: SetupPlan } | { ok: false; status: number; code: string; message: string }> {
    // The choice held on the setup card (A.8b) previews that profile and mode; the defaults for new repos otherwise.
    const settings = { ...this.settings(), ...choice }
    const root = this.rootOf(agent.session)
    const installed = this.installedFn(root)
    const which = kind ?? (installed ? 'upgrade' : 'init')
    if (which === 'init' && installed) return { ok: false, status: 409, code: 'installed', message: `AIDLC is already set up in ${root}.` }
    if (which === 'upgrade' && !installed) return { ok: false, status: 409, code: 'not-installed', message: 'AIDLC is not set up in this workspace yet; use /aidlc init.' }
    // A first setup uses the profile the kit can set up (`setupProfile`: Strict sets up as Balanced), as `/aidlc init` does.
    const first = which === 'init' ? setupProfile(settings.profile) : { profile: settings.profile, note: null }
    const outcome = which === 'init'
      ? await this.kit(root, { kind: 'init', target: root, mode: settings.mode, profile: first.profile, dryRun: true })
      : await this.kit(root, { kind: 'upgrade' })
    if (!outcome.ok) return { ok: false, status: 502, code: outcome.reason.code, message: neutralize(outcome.reason.message) }
    const context = { workspace: root, profile: first.profile, mode: settings.mode, exists: (rel: string) => existsSync(join(root, rel)), neutral: neutralize }
    const plan = which === 'init' ? parseInitPreview(outcome.stdout, context) : parseUpgradePreview(outcome.stdout, context)
    return { ok: true, plan: first.note === null ? plan : { ...plan, notes: [first.note, ...plan.notes] } }
  }

  /** What the per-repo settings use (A.8b): the kit through this host, the config file system, the settings. */
  configDeps(): ConfigDeps {
    return hostConfigDeps(this, this.deps.configFs ?? nodeConfigFs(), () => this.clock.now())
  }

  /** `GET /api/aidlc/config`: the repo's own settings, from its file and the kit's status. Writes nothing. */
  async repoConfig(agent: AgentLike): Promise<LoadResult> {
    return loadRepoConfig(this.configDeps(), this.rootOf(agent.session))
  }

  /** The Plugins card's kit check: does the kit run, which version, which Python. */
  async kitCheck(): Promise<Record<string, unknown>> {
    const location = this.locate(undefined)
    if (!location.ok) return { ok: false, source: location.source, reason: location.reason }
    const outcome = await this.kit(tmpdir(), { kind: 'version' })
    return outcome.ok
      ? { ok: true, root: location.root, source: location.source, version: outcome.stdout.trim().replace(/^aidlc\s+/iu, '') || location.version, python: outcome.python.version }
      : { ok: false, root: location.root, source: location.source, reason: outcome.reason }
  }

  // ---- commands -------------------------------------------------------------------------------

  commandOps(): CommandOps {
    return {
      activate: (agent, on) => this.activate(agent, on),
      status: agent => this.statusText(agent),
      preview: async (agent, kind) => {
        const result = await this.setupPreview(agent, kind)
        return result.ok ? result : { ok: false, message: result.message }
      },
      apply: (agent, kind) => this.applySetup(agent, kind),
      check: (agent, gate) => this.checkCommand(agent, gate),
      enabled: () => this.settings().enabled,
      touched: agent => { const g = this.governing(agent.session); if (g !== undefined) void this.refresh(g) },
    }
  }

  private async statusText(agent: AgentLike): Promise<string> {
    const settings = this.settings()
    const session = agent.session
    const root = this.rootOf(session)
    const live = this.liveOf(session)
    const kit = this.kitBlock(root)
    const location = this.locate(root)
    const lines = [
      `AIDLC is ${settings.enabled ? 'enabled' : 'switched off'} on the Plugins page; this session is ${this.isActive(session) ? `running under AIDLC (${live.mode === 'auto' ? 'started automatically' : 'turned on by you'})` : 'not using AIDLC'}.`,
      location.ok ? `Kit: ${location.root} (${location.source}${location.version === null ? '' : `, ${location.version}`})${kit.ok ? '' : ` - not working: ${kit.warning?.message ?? 'see the pane'}`}` : `Kit: ${location.reason.message}`,
      `Workspace: ${root} (${this.installedFn(root) ? 'AIDLC set up' : 'AIDLC not set up'})`,
    ]
    if (live.run !== null) lines.push(`Run: ${live.run.state.replace('_', ' ')}${live.run.phase === null ? '' : `, ${live.run.phase}`}.`)
    const guards = this.kept.liveCounts(session.id)
    if (guards !== undefined && (guards.failOpen > 0 || guards.denied > 0 || guards.unjudged > 0)) lines.push(`Guards: ${String(guards.denied)} denied, ${String(guards.failOpen)} allowed unchecked${guards.unjudged > 0 ? `, ${String(guards.unjudged)} command lines the guard could not read` : ''}.`)
    return lines.join('\n')
  }

  private async applySetup(agent: AgentLike, kind: 'init' | 'upgrade'): Promise<CommandResult> {
    const settings = this.settings()
    const root = this.rootOf(agent.session)
    const installed = this.installedFn(root)
    if (kind === 'init' && installed) return { kind: 'success', text: `AIDLC is already set up in ${root}.` }
    if (kind === 'upgrade' && !installed) return { kind: 'error', text: 'AIDLC is not set up in this workspace yet; use /aidlc init.' }
    // Decided before the kit call: `init --profile full` on a repo with no components installs its
    // files and then fails at resolve, which would leave a half set-up repo (`setupProfile`).
    const first = setupProfile(settings.profile)
    const outcome = kind === 'init'
      ? await this.kit(root, { kind: 'init', target: root, mode: settings.mode, profile: first.profile })
      : await this.kit(root, { kind: 'upgrade', apply: true })
    if (!outcome.ok) return { kind: 'error', text: `aidlc ${kind} failed: ${neutralize(outcome.reason.message)}` }
    const files = /installed (\d+) kit file/u.exec(outcome.stdout)?.[1]
    const governing = this.governing(agent.session) ?? agent.session
    void this.refresh(governing)
    if (kind === 'init') {
      const why = first.note === null ? '' : ` ${first.note}`
      return { kind: 'success', text: `AIDLC set up in ${root}${files === undefined ? '' : ` (${files} files)`}.${why}${this.isActive(agent.session) ? '' : ' Use /aidlc on to run this session under it.'}` }
    }
    return { kind: 'success', text: `AIDLC files upgraded in ${root}.` }
  }

  private async checkCommand(agent: AgentLike, raw: string | undefined): Promise<CommandResult> {
    const gate = readGateArg(raw)
    if (!gate.ok) return { kind: 'error', text: gate.message }
    const root = this.rootOf(agent.session)
    if (!this.installedFn(root)) return { kind: 'error', text: 'AIDLC is not set up in this workspace yet; use /aidlc init.' }
    const hub = this.hubs.get(root)
    let checks: KitInputs['checks']
    if (hub !== undefined) {
      await hub.scheduler.check(gate.gate)
      checks = hub.kit.checks
      if (!hub.scheduler.state.ok) return { kind: 'error', text: `The check did not run: ${neutralize(hub.scheduler.state.reason?.message ?? 'unknown error')}` }
    } else {
      const outcome = await this.kit(root, gate.gate === undefined ? { kind: 'check' } : { kind: 'check', gate: gate.gate })
      if (!outcome.ok) return { kind: 'error', text: `The check did not run: ${neutralize(outcome.reason.message)}` }
      const parsed = readCheck(outcome.json)
      checks = parsed === null ? {} : gateChecks(parsed, nowIso(this.clock))
    }
    const rows = GATE_TABLE.filter(entry => gate.gate === undefined || entry.key === gate.gate).flatMap(entry => {
      const result = checks?.[entry.key]
      if (result === undefined) return []
      const findings = result.findings.filter(f => f.level !== 'info').length
      return [`${entry.id} ${entry.label}: ${result.status}${findings === 0 ? '' : ` (${String(findings)} ${findings === 1 ? 'finding' : 'findings'})`}`]
    })
    return { kind: 'success', text: rows.length === 0 ? 'The check returned no gate results.' : rows.join('\n') }
  }

  // ---- start and stop -------------------------------------------------------------------------

  /**
   * Start the wave 8 entries (E.5) in the child that injects their services, in order, each
   * awaited, then hand every live agent to the entries' `onAgentCreated` hooks once, then open the
   * sessions with a running run. While the entries start, `agentCreated` defers its hooks (the
   * guide and the sync still run at once), so an agent live when the plugin starts, one Cortex
   * creates while an async entry is still applying, and every live agent after a restart of this
   * child (a service reloaded) reach the hooks exactly once: a deferred agent goes to every hook,
   * any other live agent only to the hooks registered by this start (the older ones saw it).
   * Opening comes last: the agents it opens fire `agent/created` with the hooks in place; without
   * the entries' services there is nothing to resume a run with anyway, so `openAtStart` stays
   * `pending` until this child starts. Opening runs once per host (a child that starts again does
   * not reopen) and is not awaited here, so a slow Session Controller never holds the child's
   * start (`openingSettled()` waits for it).
   */
  async startEntries(child: Any, entries: readonly EntryModule[]): Promise<void> {
    this.entriesReady = false
    this.entriesLive = false
    // The repository guard reads this child's `sandbox` and `sandboxPolicy` (P1-1).
    this.wave8 = child
    // The child stops when one of its services goes: the host then reads no service of it.
    try {
      if (typeof child?.effect === 'function') child.effect(() => () => { this.entriesStopped(child) }, 'aidlc wave 8 entries')
    } catch { /* a context without effects: the next start replaces the child */ }
    const start = ++this.entriesStart
    const before = new Set(this.registries.agentCreated.all)
    for (const entry of entries) {
      if (this.disposed || start !== this.entriesStart) return
      try {
        await entry.apply(child, this.registries)
      } catch (error) {
        this.logger.warn(`a wave 8 entry failed to start: ${String(error)}`)
      }
    }
    if (this.disposed || start !== this.entriesStart) return
    this.entriesReady = true
    this.entriesLive = this.wave8 === child
    const deferred = new Map(this.deferredCreated)
    this.deferredCreated.clear()
    const hooks = this.registries.agentCreated.all
    const added = hooks.filter(hook => !before.has(hook))
    for (const agent of this.liveAgents()) {
      const missed = deferred.has(agent)
      const targets = missed ? hooks : added
      if (targets.length === 0) continue
      this.registries.emit(targets, agent, { source: missed ? deferred.get(agent) : 'plugin-start', governing: this.governing(agent.session) })
    }
    this.maybeOpen()
  }

  /** The wave 8 child was disposed (a service it injects went away): its services are no longer read. */
  private entriesStopped(child: Any): void {
    if (this.wave8 !== child) return
    this.wave8 = null
    this.entriesLive = false
    // Agents created from now on are deferred again, so the next start replays them to every
    // hook with their own source (`resume`, `startup`), never as `plugin-start`.
    this.entriesReady = false
  }

  /**
   * Called once when the plugin has applied (index.ts), with the services the wave 8 child
   * injects. The child starts only when Cortex provides every one of them; when it has not
   * started after 10 s the log says once which services are missing, because without the entries
   * there is no run loop, no agent team, no campaign and no action route, and nothing else says
   * why (hand-off H1-04). The pane, the guards and the core tools work without them.
   */
  watchEntries(services: readonly string[]): void {
    if (this.entriesTimer !== null || this.disposed) return
    this.entriesTimer = this.clock.setTimeout(() => {
      this.entriesTimer = null
      if (this.disposed || this.entriesLive) return
      const missing = services.filter(name => service<unknown>(this.ctx, name) === null)
      const why = missing.length === 0
        ? 'they are still starting, or one of them failed to start'
        : `Cortex does not provide ${missing.join(', ')}`
      this.logger.warn(`the run loop, the agent team and the campaigns have not started (${why}): runs do not continue and the action routes answer 503 not-ready until they do; the pane, the guards and the status tools work`)
    }, ENTRIES_GRACE_MS)
  }

  /**
   * Start the opening at start once the entries applied and a Session Controller is there (once
   * per host). Without a controller yet the paused-dot fallback is the outcome until Cortex
   * provides one (`setSessionController`), which then starts the opening.
   */
  private maybeOpen(): void {
    if (this.disposed || !this.entriesReady || this.opening !== null) return
    if (this.sessionController() === null) {
      if (this.openOutcome === null) {
        this.openOutcome = { kind: 'unavailable' }
        this.logger.info?.('sessions with a running run continue when they are opened (no session controller yet)')
      }
      return
    }
    this.opening = this.openAtStart().catch((error: unknown) => {
      this.logger.warn(`could not open the sessions with a running run: ${String(error)}`)
      this.openOutcome = { kind: 'opened', ids: [], failed: [], inspected: 0 }
    })
  }

  /** Settles once the opening at start has finished (at once when it has not started). */
  openingSettled(): Promise<void> { return this.opening ?? Promise.resolve() }

  /**
   * Open the sessions with a running run (A.3 step 8) through the Session Controller, read
   * optionally (no inject): at most three, newest first, when `autoResume` is on. Without the
   * service the paused-dot fallback holds. Called by `startEntries` once the entries have applied.
   */
  async openAtStart(): Promise<void> {
    const settings = this.settings()
    if (!settings.enabled) { this.openOutcome = { kind: 'opened', ids: [], failed: [], inspected: 0 }; return }
    // A controller that never answers does not leave the opening pending for ever (H1-05).
    const stop = new AbortController()
    const timer = this.clock.setTimeout(() => { stop.abort() }, OPEN_AT_START_MS)
    try {
      this.openOutcome = await openRunningSessions(this.sessionController(), { alreadyLive: id => this.agentOf(id) !== undefined, autoResume: settings.autoResume, signal: stop.signal })
      if (stop.signal.aborted) this.logger.warn(`opening at start: the session controller did not answer within ${String(OPEN_AT_START_MS / 1000)} s; sessions with a running run continue when they are opened`)
    } catch (error) {
      this.logger.warn(`could not open the sessions with a running run: ${String(error)}`)
      this.openOutcome = { kind: 'opened', ids: [], failed: [], inspected: 0 }
    } finally {
      this.clock.clearTimeout(timer)
    }
    const outcome = this.openOutcome
    // The outcome is logged, so a restart that opened nothing can be told from one that failed.
    if (outcome.kind === 'unavailable') this.logger.info?.('sessions with a running run continue when they are opened (no session controller)')
    else if (outcome.failed.length > 0) this.logger.warn(`opening at start: opened ${String(outcome.ids.length)}, could not open ${outcome.failed.join(', ')} (${String(outcome.inspected)} inspected)`)
    else this.logger.info?.(`opening at start: opened ${outcome.ids.length === 0 ? 'none' : outcome.ids.join(', ')} (${String(outcome.inspected)} inspected, autoResume ${settings.autoResume ? 'on' : 'off'})`)
  }

  dispose(): void {
    // The kept facts are written once more (taken now; the write finishes in the background).
    for (const hub of this.hubs.values()) this.kept.saveNow(hub)
    this.kept.dispose()
    if (this.entriesTimer !== null) { this.clock.clearTimeout(this.entriesTimer); this.entriesTimer = null }
    this.disposed = true
    this.wave8 = null
    this.entriesLive = false
    for (const publisher of this.publishers.values()) publisher.dispose()
    for (const hub of this.hubs.values()) hub.dispose()
    for (const agent of [...this.tools.keys()]) this.detachAgent(agent)
    this.publishers.clear()
    this.hubs.clear()
    this.governed.clear()
    this.verbListeners.clear()
  }
}
