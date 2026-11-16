/**
 * The Cortex services the loop uses, typed structurally (no import from core, as the rest of the
 * host does). The entry (`index.ts`) adapts the wave 8 child context to these ports; the suites
 * pass fakes.
 *
 *   goals              the goal service (Q5): every mutation is compare-and-set on `{ id, revision }`
 *   continuation       the session's `conversationContinuation` value (B24, #7358), read through the
 *                      projection registry's `snapshot` (not the deprecated `stateOf`)
 *   continueSession    the session's own continuation path: the Session Controller's empty prompt
 *   questions          the open `ask_user_question` calls of the root (B11 `userQuestions` projection)
 *   message            a host-authored message (non-`user` source kind, #6450) or the person's words
 *   ask                one structured call on the session's model (the borderline auto-start call)
 *   lastRun            the newest `plugin:aidlc/run` record of a session (state and note; approval
 *                      traces skipped, `lastRunRecord`), read once
 *                      after a restart through the Session Controller's `inspect`, so a run that was
 *                      paused before the restart shows why it is paused
 *   events             the stored log of a session (the same inspection), read once per session for
 *                      the person's `/aidlc off` (auto-start never promotes past it)
 */

import { clip } from '../internal.js'
import type { AgentLike, SessionLike } from '../internal.js'

export type GoalPhase = 'active' | 'paused' | 'blocked' | 'complete'
export interface GoalBlock { readonly code: string; readonly message: string }
export interface GoalRefLike { readonly id: string; readonly revision: number }
export interface GoalViewLike extends GoalRefLike {
  readonly objective: string
  readonly phase: GoalPhase
  readonly blockedReason?: GoalBlock
  readonly maxGoalRounds: number
  readonly roundsStarted: number
  readonly activation: 'armed' | 'disarmed'
}

/** The goal service as the loop calls it (packages/goal/goal `GoalService`). */
export interface LoopGoals {
  get(agent: AgentLike): GoalViewLike | undefined
  create(agent: AgentLike, request: { objective: string; maxGoalRounds?: number }): GoalViewLike
  edit(agent: AgentLike, ref: GoalRefLike, request: { maxGoalRounds?: number }): GoalViewLike
  pause(agent: AgentLike, ref: GoalRefLike): GoalViewLike
  resume(agent: AgentLike, ref: GoalRefLike): GoalViewLike
  block(agent: AgentLike, ref: GoalRefLike, reason: GoalBlock): GoalViewLike
  complete(agent: AgentLike, ref: GoalRefLike): GoalViewLike
}

/** One open question of the root (`userQuestions.active[]`). */
export interface OpenQuestion { readonly callId: string; readonly question: string; readonly detail?: string | null; readonly options: readonly string[] }

/** Where a host-authored message is headed. */
export type HostMessageKind =
  /** The change-only `aidlc:resume` state reminder: one collapsed "AIDLC state" row. */
  | { kind: 'reminder'; text: string }
  /** A one-off engine notice (stop guard steer, decision prompt). */
  | { kind: 'notice'; text: string; summary: string }
  /** The person's own words from the pane ("Request changes" note): a `user` message. */
  | { kind: 'person'; text: string }

export interface LoopPorts {
  goals: LoopGoals | null
  /** The failed `turn/end` seq a manual continuation addresses, or null when nothing is continuable. */
  continuation(session: SessionLike): number | null
  /** Queue the session's own continuation (an empty prompt through the Session Controller). */
  continueSession(session: SessionLike): Promise<void>
  /** Open questions the root asked with `ask_user_question` (empty when none or unknown). */
  questions(session: SessionLike): readonly OpenQuestion[]
  /** Build a message for `agent.inject` / `agent.steer` / `agent.followup`. */
  message(kind: HostMessageKind): unknown
  /**
   * Put a new state reminder in the place of the ones still queued for the next step of the agent
   * (not yet taken by a step); true when it stands in the queue now, false when none was queued (the
   * caller injects it). Optional: absent means every reminder is injected.
   */
  supersedeReminder?(agent: AgentLike, message: unknown): boolean
  /** One structured call on the session's model; resolves to the answer text, or null when it failed. */
  ask: ((agent: AgentLike, request: { system: string; user: string; maxOutputTokens: number }, signal?: AbortSignal) => Promise<string | null>) | null
  /** The newest run record of the session (null when none or not readable); optional, absent means unknown. */
  lastRun?(session: SessionLike): Promise<RunRecordLike | null>
  /**
   * The session's stored log, oldest first (a fork's log includes the inherited prefix), or null when
   * not readable; optional. Read once per session and process, for the person's `/aidlc off`.
   */
  events?(session: SessionLike): Promise<readonly unknown[] | null>
}

/** A run record as the loop reads it back (`code`: the machine-read reason, absent on records written before the field existed). */
export interface RunRecordLike { readonly state: string; readonly note: string | null; readonly code?: string | null }

/**
 * The machine-read reasons the loop writes into `plugin:aidlc/run` `code` (H1-07): why a run
 * paused, and which records are only the trace of an approval. The restart path reads `code` first
 * and falls back to the wording of `note` for records written before the field existed. Stored
 * sessions depend on these values: never change one, add a new one (test/loop/notes-frozen.test.ts).
 * Values with parts are `<kind>:<part>:<part>`; a part is a number, a gate key, a stage or `-`.
 */
export const RUN_CODE = {
  person: 'person',
  restart: 'restart',
  fork: 'fork',
  otherDriver: 'other-driver',
  cleared: 'cleared',
  foreign: 'foreign',
  noGoal: 'no-goal',
  blocked: 'blocked',
  error: 'error',
  /** An approval trace or a settings change outside the pane: the record keeps the run state and says nothing about why. */
  trace: 'trace',
  /** The finished record of a campaign whose evidence the person accepted as it is. */
  waiver: 'gval-waiver',
  stalled: (steps: number): string => `stalled:${String(steps)}`,
  taskStalled: (task: number | null, steps: number): string => `task-stalled:${task === null ? '-' : String(task)}:${String(steps)}`,
  campaignStalled: (stage: string, steps: number): string => `campaign-stalled:${stage}:${String(steps)}`,
  limit: (rounds: number): string => `limit:${String(rounds)}`,
  gate: (gate: string, task: number): string => `gate:${gate}:${String(task)}`,
  finish: (gate: string, person: boolean): string => `${person ? 'finish-person' : 'finish'}:${gate}`,
} as const

const SUFFIX = {
  approved: ' approved from the pane',
  changes: ' sent back with changes from the pane',
  chat: ' answered in chat',
  outside: ' approved outside the pane',
} as const
/** How an approval was recorded: `false` the pane approved it, `true` the pane sent it back with changes. */
export type TraceKind = boolean | 'chat' | 'outside'
/** Stored sessions depend on these words (records written before `code` existed): never reword, add a new note (test/loop/notes-frozen.test.ts). */
const APPROVAL_TRACE = /^(?:Design for Task \S*|Checkpoint .*|Question .*)(?: approved from the pane| sent back with changes from the pane| answered in chat| approved outside the pane)$/su
/** The run record note of a settings change no pane save recorded (P1-2). Stored sessions depend on these words: never reword, add a new note. */
export const CONFIG_OUTSIDE_NOTE = 'Settings changed outside the pane'

/**
 * The note of the run record an approval writes as one of its three traces ("Design for Task 42
 * approved from the pane", "Question pick-format answered in chat", "Design for Task 42 approved
 * outside the pane"). That record keeps the run's current state, so it says nothing about why a
 * run is in that state.
 */
export function approvalTraceNote(what: string, kind: TraceKind): string {
  const suffix = kind === true ? SUFFIX.changes : kind === false ? SUFFIX.approved : SUFFIX[kind]
  return `${clip(what, 300)}${suffix}`
}

/**
 * The fixed leads of run record notes that carry text the host did not write (adversarial round 3
 * R3-1): the orchestrator's blocker (`update_goal` blocked reason), a provider or goal-service
 * error, the kit's stop guard reason, a file name. The run id of such a record is the live run's,
 * which is the campaign id during a campaign, and the campaign host reads its approval, oracle,
 * baseline, take-over and pane traces from run record notes; with the lead a note of this kind can
 * never equal or start with one of those host notes, whatever the model, a provider or a file says.
 */
export const NOTE_LEADS = {
  blocker: 'Orchestrator blocker: ',
  error: 'Stopped on an error: ',
  goal: 'Goal not started: ',
  guard: 'Stop guard: ',
} as const
export type NoteLead = keyof typeof NOTE_LEADS

/** A run record note for text of a foreign source: the fixed lead, then the text on one line, within the note cap. */
export function sourcedNote(lead: NoteLead, text: string): string {
  const flat = text.replace(/\s+/gu, ' ').trim()
  return clip(`${NOTE_LEADS[lead]}${flat === '' ? 'no reason given' : flat}`, 400)
}

/** Read a note back: its lead (null for a host note, or a note written before the leads existed) and the text after it. */
export function readSourcedNote(note: string): { lead: NoteLead | null; text: string } {
  for (const lead of Object.keys(NOTE_LEADS) as NoteLead[]) {
    if (note.startsWith(NOTE_LEADS[lead])) return { lead, text: note.slice(NOTE_LEADS[lead].length) }
  }
  return { lead: null, text: note }
}

export const isApprovalTrace = (note: string | null): boolean => note !== null && (note === CONFIG_OUTSIDE_NOTE || APPROVAL_TRACE.test(note))

/**
 * The newest `plugin:aidlc/run` record in a list of session events (newest last) that says why the
 * run is in its state, or null. Approval traces are skipped: an approval clicked while a run is
 * paused writes a `paused` record with its own note, and the pause card after a restart must come
 * from the record that began the pause (the person, the limit, an error), not from that trace.
 */
export function lastRunRecord(events: readonly unknown[]): RunRecordLike | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i] as { type?: unknown; data?: unknown } | null
    if (event === null || typeof event !== 'object' || event.type !== 'plugin:aidlc/run') continue
    const data = event.data as { state?: unknown; note?: unknown; code?: unknown } | null
    if (data === null || typeof data !== 'object' || typeof data.state !== 'string') continue
    const note = typeof data.note === 'string' ? data.note : null
    const code = typeof data.code === 'string' && data.code !== '' ? data.code : null
    // The code first; the wording only for records written before the code existed.
    if (code === RUN_CODE.trace || (code === null && isApprovalTrace(note))) continue
    return code === null ? { state: data.state, note } : { state: data.state, note, code }
  }
  return null
}

/** `error.code` of a thrown service error, when it has one. */
export function errorCode(error: unknown): string | null {
  if (typeof error === 'object' && error !== null) {
    const code = (error as { code?: unknown }).code
    if (typeof code === 'string') return code
  }
  return null
}

export const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** The one `clip` of the host packages (../internal.ts, from snapshot/text.ts), under the name the loop modules import. */
export { clip }

/**
 * A clause as one sentence of a card, a transcript line or the reminder: the first letter a
 * capital, exactly one closing period (a text that already ends with `.`, `!`, `?` or an ellipsis
 * keeps its own end). The campaign host hands its problems over as clauses ("the whole build
 * fails"), and they are placed between sentences of the loop.
 */
export function sentence(text: string): string {
  const body = text.trim().replace(/\.{2,}$/u, '.')
  if (body === '') return ''
  const first = body.charAt(0)
  const capital = `${first.toUpperCase()}${body.slice(1)}`
  return /[.!?\u2026]["')\]]?$/u.test(capital) ? capital : `${capital}.`
}

/** Failed attempts of one gate on one task before the run pauses (A.3 step 3); the cards and the run notes name the count. */
export const GATE_ATTEMPTS = 3

/** The Cortex tools that run a command line (the names the core's guard maps to a shell, src/host/guards.ts `mapToolCall`). */
export const SHELL_TOOLS: ReadonlySet<string> = new Set(['bash', 'pwsh', 'exec_command', 'terminal_send'])

/**
 * One open question from the `questions` list of an `ask_user_question` call (the first one; several
 * questions say so), or null when the list is not readable. Shared by the `userQuestions` projection
 * reader (wire.ts) and the loop's own fold of the call (L5-av1).
 */
export function questionOf(callId: unknown, questions: unknown): OpenQuestion | null {
  if (typeof callId !== 'string' || callId === '' || !Array.isArray(questions) || questions.length === 0) return null
  const first = (questions[0] ?? {}) as { question?: unknown; detail?: unknown; options?: unknown }
  const more = questions.length > 1 ? ` (and ${String(questions.length - 1)} more)` : ''
  return {
    callId,
    question: clip(`${typeof first.question === 'string' ? first.question : 'A question for you'}${more}`, 1000),
    detail: typeof first.detail === 'string' ? clip(first.detail, 600) : null,
    options: Array.isArray(first.options) ? first.options.map(option => String((option as { label?: unknown } | null)?.label ?? '')).filter(Boolean).slice(0, 10) : [],
  }
}

/**
 * The open question of an `ask_user_question` tool call, from the call's own arguments (the log
 * records them as JSON text; an object is read as it is). Null when they hold no question: such a
 * call never reached the tool, so there is nothing to answer.
 */
export function questionOfCall(callId: unknown, args: unknown): OpenQuestion | null {
  let parsed: unknown = args
  if (typeof args === 'string') {
    try { parsed = JSON.parse(args) } catch { return null }
  }
  if (typeof parsed !== 'object' || parsed === null) return null
  return questionOf(callId, (parsed as { questions?: unknown }).questions)
}

/**
 * A tool permission request of the root or of one of its agents that waits for the person in the
 * chat (the session's `approval/asked` with no `approval/decided` yet; L1-aw1: the pane said
 * "Nothing needed from you" for nine minutes while one was open). Host memory only: the request
 * itself dies with the process, so nothing of it is kept across a restart.
 */
export interface PermissionAsk {
  /** `<asking session>:<request id>`. */
  readonly key: string
  /** The session that asked (the root, or a child of the run). */
  readonly session: string
  readonly child: boolean
  readonly tool: string
  /** The command or path the call names, in one short line (null when the call was not seen or names none). */
  readonly summary: string | null
  readonly reason: string | null
  readonly at: string
  /** Shown once it has stayed open for `PERMISSION_SHOW_MS` (a policy or a reviewer that answers at once shows nothing). */
  shown: boolean
  timer: unknown
}

const SUMMARY_FIELDS = ['command', 'cmd', 'script', 'file_path', 'path', 'url'] as const

/**
 * One short line for what a tool call is about, from its arguments (JSON text or an object): the
 * command, script or path it names, first line only. Null when it names none. Never the whole
 * arguments: a card title is no place for file contents.
 */
export function commandSummary(args: unknown): string | null {
  let parsed: unknown = args
  if (typeof args === 'string') {
    try { parsed = JSON.parse(args) } catch {
      // Cut or malformed arguments: the first named field is read from the text itself.
      const found = /"(?:command|cmd|script|file_path|path|url)"\s*:\s*"([^"\\]{1,200})/u.exec(args)
      parsed = found === null ? null : { command: found[1] }
    }
  }
  if (typeof parsed !== 'object' || parsed === null) return null
  for (const field of SUMMARY_FIELDS) {
    const value = (parsed as Record<string, unknown>)[field]
    const text = Array.isArray(value) ? value.filter(part => typeof part === 'string').join(' ') : value
    if (typeof text !== 'string') continue
    const line = text.split(/\r?\n/u).map(part => part.trim()).find(part => part !== '') ?? ''
    if (line !== '') return clip(line.replace(/\s+/gu, ' '), 90)
  }
  return null
}
