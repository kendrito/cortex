/**
 * The host's internal face (MASTER-PLAN E.5). Wave 8 packages (loop, agents, campaign) receive
 * `registries` (registries.ts), whose `host` member is the `AidlcHost` below: everything they may
 * read or ask of the core without editing A10's files. The small helpers every host package needs
 * (the parent chain, an optional service, a session's stored events, message text, `clip`) are
 * written once at the end of this file.
 *
 * The Cortex services are typed structurally here (no import from core), as `src/kit/spawn.ts`
 * does; the full types live in the Cortex tree.
 */

import type {
  AidlcBody, AidlcLive, AidlcRecords, AidlcRecordType, Approval, Campaign, GateKey, NowCard, Reason,
} from '../contract/index.js'
import type { KitCall, KitOutcome, RunOptions } from '../kit/index.js'
import type { KitInputs, WorkspaceFiles } from '../snapshot/index.js'
import type { ConfigDeps } from './config.js'
import type { Settings } from './settings.js'

/* eslint-disable @typescript-eslint/no-explicit-any */
/** A Cortex service or context the host reads loosely. */
export type Any = any

/** The parts of a Cortex Session the host reads. */
export interface SessionLike {
  readonly id: string
  readonly header: { id?: string; parentSession?: string; origin?: string; createdAt?: number | string; isSeeded?: boolean; [key: string]: unknown }
  readonly seq?: number
}

/** The parts of a Cortex Agent the host uses. */
export interface AgentLike {
  readonly id: string
  readonly session: SessionLike
  readonly ctx: Any
  inject(message: unknown): void
  steer(message: unknown): void
}

/** A committed Session event as the host sees it. */
export interface EventLike { type: string; data?: unknown; time?: number; ignorable?: boolean; seq?: number }

/** What a command verb answers; it becomes the command's result row. */
export interface CommandResult { kind: 'success' | 'error'; text: string }

/** One `/api/aidlc/*` request after the core resolved the session it names. */
export interface RouteRequest {
  readonly request: Request
  readonly url: URL
  readonly method: 'GET' | 'POST'
  /** The live session named by `?session=` (GET) or `{ session }` (POST body); undefined when none is live. */
  readonly agent: AgentLike | undefined
  /** Parsed JSON body of a POST (an empty object when absent or unreadable). */
  readonly body: Record<string, unknown>
}
export type RouteHandler = (request: RouteRequest) => Promise<Response> | Response

/** One tool call reaching the guard pipeline, mapped onto the kit's guard dialect. */
export interface GuardPayload {
  tool_name: 'Bash' | 'PowerShell' | 'Write' | 'Edit'
  tool_input: { command?: string; file_path?: string }
}

/** The call a guard rule or write-scope provider judges. */
export interface GuardCall {
  readonly name: string
  readonly arguments: unknown
  readonly agent: AgentLike
  /** The AIDLC session that governs the caller (itself, or the AIDLC session that delegated it). */
  readonly governing: SessionLike
  /** The caller's working directory (paths resolve against it). */
  readonly cwd: string
  /** The governing workspace root. */
  readonly root: string
  /** Every guard payload of the call (one per path for `apply_patch`). */
  readonly payloads: readonly GuardPayload[]
  /** Shell text of the call ('' for file tools). */
  readonly text: string
  /** Absolute paths the call writes (empty for shell calls). */
  readonly writes: readonly string[]
  /** Absolute paths the call reads, when the tool names them (read tools). */
  readonly reads: readonly string[]
  readonly signal?: AbortSignal
}

export type GuardVerdict = { deny: string } | undefined

/** A model tool contributed by a wave 8 package, attached to every governed agent it accepts. */
export interface HostTool {
  readonly name: string
  /** Default 'all'. 'root': only the AIDLC session's own agent; 'child': only its descendants. */
  readonly scope?: 'root' | 'child' | 'all'
  /** Extra filter, evaluated at attach time. */
  when?(agent: AgentLike, info: { root: boolean; governing: SessionLike }): boolean
  /** The tool definition (passed through `defineTool`). */
  define(agent: AgentLike): Any
}

/** A `/aidlc <verb> ...` contribution; the longest matching verb wins. */
export interface CommandVerb {
  /** One or two lower-case words, e.g. 'resume' or 'campaign on'. */
  readonly verb: string
  readonly hint?: string
  handler(input: { agent: AgentLike; args: string }): Promise<CommandResult> | CommandResult
}

/** A write the pre-execute pipeline asks write-scope providers about. */
export interface WriteCall extends GuardCall {
  /** The role tag of the calling agent in the governing run, when tagged. */
  readonly role: string | null
}
export interface WriteScopeProvider {
  readonly id: string
  /** Path globs (workspace-relative) a role may write, or undefined when this provider has no rule for it. */
  scopes?(role: string, call: WriteCall): readonly string[] | undefined
  /** A verdict for the whole call: deny with a reason, or undefined to let others decide. */
  check?(call: WriteCall): GuardVerdict | Promise<GuardVerdict>
}

/** What a Now card and approval provider adds to one session's body at build time. */
export interface BodyContribution {
  now?: { card: NowCard; priority: number } | null
  /** Open approvals; the core fills each one's nonce from `host.nonces` (a provider's own value is ignored). */
  approvals?: readonly Approval[]
  campaign?: Campaign | null
  taskModules?: ReadonlyMap<number, string>
  stopHeld?: string | null
  errors?: readonly Reason[]
  /**
   * Run totals a provider knows and the core does not (A12: the tokens of the whole run, agents
   * that have left included). Merged by maximum, so a total never drops while agents come and go.
   */
  activity?: { tokens?: number }
}
export interface NowProviderInput {
  readonly session: SessionLike
  readonly live: AidlcLive
  /** The body published last (null before the first build). */
  readonly body: AidlcBody | null
  readonly kitOk: boolean
}
export type NowProvider = (input: NowProviderInput) => BodyContribution | null | undefined

/** One part of the `aidlc:resume` state reminder (A11 builds it, A13 adds the campaign stage line). */
export interface ReminderPart {
  readonly id: string
  readonly order: number
  text(session: SessionLike): string | null
}

/** Priorities of the Now card the core composes; providers outrank them by passing a higher number. */
export const NOW_PRIORITY = { working: 10, problem: 50, approval: 80, question: 80, paused: 70, held: 60, done: 40 } as const

/** Host-side counters, exposed by `GET /api/aidlc/state` for the long rig run (MASTER-PLAN D.2). */
export interface HostCounters {
  rebuilds: number
  ticks: number
  ticksCoalesced: number
  fetchFull: number
  fetchPatch: number
  fetchEmpty: number
  guardCalls: number
  guardSpawns: number
  guardPrefiltered: number
  guardFailOpen: number
  guardDenied: number
  /** Shell lines the approval guard denied because it could not read them (no human-only word in them). */
  guardUnjudged: number
  watchEvents: number
  kitStatus: number
  kitResume: number
  kitChecks: number
  recordErrors: number
  cards: number
  /** State reminder injections (A11 increments it; L2 asserts it). */
  reminderInjections: number
  /** Further named counters a wave 8 package keeps for the D.2 live assertions (served as is). */
  extra: Record<string, number>
}

/**
 * One-time nonces of open approvals: host memory only, never logged (MASTER-PLAN A.5 item 7).
 * Kept per workspace and approval id (defects/pass-2-r2.md R2-5): approval ids repeat across
 * workspaces (`design:<task id>`), so every call names `root`, the approval's workspace (any
 * spelling; keyed by `workspaceKey`), and acts on that workspace's nonce only.
 */
export interface NonceStore {
  /** The current nonce of an approval (created on first use). */
  of(approvalId: string, root: string): string
  /** True when `nonce` is the current one; the comparison takes constant time. */
  verify(approvalId: string, nonce: string, root: string): boolean
  /** Replace the nonce after a use (or on demand). */
  rotate(approvalId: string, root: string): string
  /** Forget an approval that closed. */
  drop(approvalId: string, root: string): void
}

/** The core's API for wave 8 packages (MASTER-PLAN E.5). */
export interface AidlcHost {
  /** Random id of this host start (the snapshot route's `epoch`). */
  readonly epoch: string
  readonly counters: HostCounters
  readonly nonces: NonceStore
  settings(): Settings
  /** The live agent of a session id. */
  agentOf(sessionId: string): AgentLike | undefined
  /** The folded `aidlc` state (retained projection handle). */
  liveOf(session: SessionLike): AidlcLive
  /** Is this session running under AIDLC (its own state, kept through a plugin switch-off while its run is open)? */
  isActive(session: SessionLike): boolean
  /** The AIDLC session that governs this one: itself, or the AIDLC session that delegated it. */
  governing(session: SessionLike): SessionLike | undefined
  /** True when the session is a child: `origin === 'subagent'` and a parent session in its header (A.3, B19). */
  isChild(session: SessionLike): boolean
  /** The session's working directory and the AIDLC project root above it. */
  workspaceOf(session: SessionLike): string
  rootOf(session: SessionLike): string
  /** Run one kit call for a workspace (single flight, circuit, timeouts: src/kit/runner.ts). */
  kit(workspace: string, call: KitCall, options?: RunOptions): Promise<KitOutcome>
  /** The kit results the workspace scheduler holds. */
  kitResults(root: string): KitInputs
  /** Run the gate check now (one gate, or all when omitted); resolves when the body has the result. */
  check(root: string, gate?: GateKey): Promise<void>
  /**
   * "Retry the kit" (the Now card's action, A11's route): close the runner's circuit, probe Python
   * again, forget the cached kit lookup and the root's problem times, run status, resume and a full
   * check once more, and rebuild the root's bodies. Resolves when that is done.
   */
  retryKit(root: string): Promise<void>
  /** Append one validated AIDLC record; false (counted, logged) when the service refused it. */
  append<K extends AidlcRecordType>(session: SessionLike, type: K, data: AidlcRecords[K]): boolean
  /** Write a transcript system card (a notice the person sees, never a user message). */
  card(session: SessionLike, text: string, summary?: string): void
  /** Re-read the workspace and the kit for this session's body (backstop refresh). */
  refresh(session: SessionLike): Promise<void>
  /** Rebuild the body from the files in hand (host state changed: provider, counters, kit). */
  rebuild(session: SessionLike): void
  /** The body published last for the session, and the parsed workspace it came from. */
  body(session: SessionLike): AidlcBody | null
  files(session: SessionLike): WorkspaceFiles | null
  /** The state reminder parts joined in order ('' when none has text). */
  reminder(session: SessionLike): string
  /** JSON response with the integration's headers. */
  json(status: number, body: unknown): Response
  readonly logger: { warn(message: string): void; info?(message: string): void }
  /**
   * The token totals kept over a restart for one root session, by agent id (empty when none), and
   * the report of new totals (each agent kept at the highest total seen; written with the core's
   * other kept facts). Optional: a host without kept facts (a test fake) has neither.
   */
  keptTokens?(rootId: string): Readonly<Record<string, number>>
  keepTokens?(rootId: string, tokens: Readonly<Record<string, number>>): void
  /**
   * The repository hold for a workspace before a host process touches its git folders: `full` (the
   * sandbox holds them), `not-needed` (nothing confines the agents, or nothing can be planted), or
   * `partial` (no host git or kit process may start). Optional for the same reason.
   */
  guardRepository?(workspace: string, signal: AbortSignal): Promise<'full' | 'partial' | 'not-needed'>
  /**
   * The folders outside `workspace` that its agent processes may write (the extra writable roots
   * of every live sandbox policy of the workspace). A host git process must not trust a repository
   * above the workspace that lies in one of them more than the workspace's own (hand-off H4-5), so
   * the host commit passes them on as the kit runner does. Optional for the same reason.
   */
  writableRoots?(workspace: string): string[]
  /**
   * What the per-repo settings read, save and ask the kit through (config.ts), with the host's own
   * file system. Optional for the same reason: a host without it gets `hostConfigDeps(host)`.
   */
  configDeps?(): ConfigDeps
}

// ---- facts shared by the host packages (hand-off review round 2) -----------------------------------

/** The services the wave 8 entries (loop, agents, campaign) need besides the core's own. */
export const WAVE8_INJECT: readonly string[] = ['goals', 'subagents', 'sandbox', 'sandboxPolicy']

/**
 * The kit code sets, defined once in the contract (the pane reads the same): `KIT_NOT_FOUND_CODES`
 * (no usable kit: "The AIDLC kit was not found") and `KIT_REFUSED_CODES` (the runner starts no
 * kit process in the workspace until the person changes something: "The AIDLC kit cannot run in
 * this workspace"). The two are disjoint.
 */
export { KIT_NOT_FOUND_CODES, KIT_REFUSED_CODES } from '../contract/index.js'

/** What stands in place of a waiver hint of the kit. */
export const WAIVER_HINT_TAIL = ' (a waiver is a step for a person)'

const WAIVER_NAME = '(?:Requirements|Design|Test|Review) Waiver'
const WAIVER_FIELDS = '[A-Za-z]+(?:\\s*/\\s*[A-Za-z]+)*'
const WAIVER_HINTS: readonly (readonly [RegExp, string])[] = [
  // "(its Review Waiver lacks Approver / Sunset, so it does not excuse the missing record)"
  [new RegExp(`\\s*\\(its ${WAIVER_NAME} lacks [^()]*\\)`, 'gu'), WAIVER_HINT_TAIL],
  // "Design Waiver block is present but missing Reason / Approver / Date / Sunset"
  [new RegExp(`(${WAIVER_NAME}) block is present but missing ${WAIVER_FIELDS}`, 'gu'), `$1 block is not complete${WAIVER_HINT_TAIL}`],
  // ", and no Design Waiver block", " and no valid Test Waiver", ", and Design Waiver lacks Reason / Approver", " or a valid Test Waiver"
  [new RegExp(`,?\\s+(?:and|or)\\s+(?:no\\s+|a\\s+)?(?:valid\\s+)?${WAIVER_NAME}(?:\\s+block)?(?:\\s+lacks\\s+${WAIVER_FIELDS})?`, 'gu'), WAIVER_HINT_TAIL],
  // ", or record a ## Review Waiver:"
  [new RegExp(`,?\\s+or\\s+record\\s+a\\s+[#\\s]*${WAIVER_NAME}:?`, 'gu'), WAIVER_HINT_TAIL],
]

/**
 * A kit message without its waiver hints (hand-off review R2-01): the kit tells whoever reads a
 * finding that a waiver block would pass the gate ("no design reference cited, and no Design
 * Waiver block", "Design Waiver lacks Reason / Approver / Date / Sunset", "or a valid Test
 * Waiver"), and a small model then writes one. A waiver is a decision of a person, so each hint
 * becomes `WAIVER_HINT_TAIL`. Pure and idempotent; a text with no hint is returned as it is.
 */
export function cutWaiverHints(text: string): string {
  if (!text.includes('Waiver')) return text
  let out = text
  for (const [pattern, to] of WAIVER_HINTS) out = out.replace(pattern, to)
  return out
}

// ---- helpers shared by the host packages (hand-off H1-08) -----------------------------------------

export { clip } from '../snapshot/text.js'

/** Text content of a message's blocks (the `text` blocks joined by line breaks). */
export function textOf(content: unknown): string {
  if (!Array.isArray(content)) return ''
  return content
    .filter((b): b is { type: 'text'; text: string } => b !== null && typeof b === 'object' && (b as { type?: unknown }).type === 'text' && typeof (b as { text?: unknown }).text === 'string')
    .map(b => b.text).join('\n')
}

/** True when `session` is a live descendant (through subagent parents, at most 8 deep) of the session `rootId`. */
export function descendsFrom(host: Pick<AidlcHost, 'isChild' | 'agentOf'>, session: SessionLike, rootId: string): boolean {
  let current: SessionLike | undefined = session
  for (let depth = 0; current !== undefined && depth < 8; depth++) {
    if (!host.isChild(current)) return false
    const parent: unknown = current.header.parentSession
    if (parent === rootId) return true
    current = typeof parent === 'string' ? host.agentOf(parent)?.session : undefined
  }
  return false
}

/**
 * A Cortex service read optionally, or null when the profile does not have it: `ctx.get(name)`
 * first (a service the plugin does not inject, such as the Session Controller), then the injected
 * property. Never throws.
 */
export function service<T>(ctx: Any, name: string): T | null {
  try {
    const got: unknown = typeof ctx?.get === 'function' ? ctx.get(name) : undefined
    if (got !== undefined && got !== null) return got as T
  } catch { /* not reachable that way */ }
  try {
    const direct: unknown = ctx?.[name]
    return direct === undefined || direct === null ? null : direct as T
  } catch {
    return null
  }
}

/**
 * A session's stored events (oldest first) through the Session Controller's `inspect`, which does
 * not activate its agent; null when there is no controller, the read fails or it takes longer
 * than `ms` (a controller that never answers must not hang the caller).
 */
export async function storedEvents(ctx: Any, sessionId: string, ms = 10_000): Promise<readonly unknown[] | null> {
  const controller = service<Any>(ctx, 'sessionController')
  if (controller === null || typeof controller.inspect !== 'function') return null
  try {
    const inspection = await controller.inspect(sessionId, AbortSignal.timeout(ms)) as { events?: unknown } | undefined
    const events: unknown = inspection?.events
    return Array.isArray(events) ? events : null
  } catch {
    return null
  }
}
