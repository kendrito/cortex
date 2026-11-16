/**
 * The `agentActivity` projection (MASTER-PLAN A.3 "Live agent tree", A.4 `AgentActivity`, D.2): one
 * small per-session state folded from that session's own committed events, so every live agent's
 * status, current tool and activity sentence reach the browser on the existing control stream.
 *
 *   turn/start          running; the activity is "Starting" until the first tool
 *   step/start          steps + 1
 *   tool/call           toolCalls + 1; current = { tool, describeTool(name, args), since }; recent + 1
 *   tool/result         the current call ended: current = null (the client shows the newest recent entry)
 *   todo/write          with no call in flight, the in-progress todo is the activity
 *   compaction/*        "Compacting the conversation" while it runs
 *   llm/retry-started   "Retrying after a provider error"
 *   turn/end            completed | interrupted (aborted, interrupted) | failed (error, max-tokens, blocked)
 *   assistant/message   the provider-reported tokens of the step (kept out of the view, see below)
 *
 * Rules: the activity sentence is built from a call's arguments only, never from file contents or
 * results, and is cut to 120 characters; `recent` keeps the last 12 entries; events a fork or seed
 * inherited (seq below the header's inherited count) are ignored; an event that changes nothing
 * returns the same state object, and the view (the contract's `AgentActivity`) is a nested object
 * that keeps its identity when only the internal token count moved, so a frame is pushed only on a
 * visible change.
 *
 * Tokens: the session's total of the four token buckets (uncached input, output, cache read, cache
 * write), with the same replacement rule as the token meter (a retried step replaces its sample).
 * The host reads it to give the pane the run's token total; it is not on the wire.
 */

import { CAPS, gateKeyOf, gateLabel, validateActivity } from '../../contract/index.js'
import type { AgentActivity } from '../../contract/index.js'
import { clip } from '../../snapshot/index.js'
import type { EventLike } from '../internal.js'
import type { ProjectionDefinitionLike } from '../registries.js'

export const ACTIVITY_KEY = 'agentActivity'
export const ACTIVITY_STATE_VERSION = 1
export const RECENT_CAP = CAPS.recent
export const ACTIVITY_CAP = CAPS.activity

/** The folded state: the contract view plus what only the host reads. */
export interface ActivityState {
  view: AgentActivity
  /** Events below this seq were inherited from a fork or seed. */
  from: number
  /** The call `view.current` describes, or null. */
  callId: string | null
  /** Total tokens of the session. */
  tokens: number
  /** The newest usage sample (the slot a retried step replaces). */
  last: { turn: number; step: number; total: number } | null
}

export const IDLE_ACTIVITY: AgentActivity = Object.freeze({
  v: 1, status: 'idle', current: null, steps: 0, toolCalls: 0, startedAt: null, endedAt: null, lastError: null, recent: Object.freeze([]) as unknown as AgentActivity['recent'],
}) as AgentActivity

export function initialActivity(from = 0): ActivityState {
  return { view: IDLE_ACTIVITY, from: Number.isSafeInteger(from) && from > 0 ? from : 0, callId: null, tokens: 0, last: null }
}

// ---- describeTool -------------------------------------------------------------------------------

/** One line (white space folded), cut to `max` characters by the shared `clip`. */
const sentence = (text: string, max: number = ACTIVITY_CAP): string => clip(text.replace(/\s+/gu, ' ').trim(), max)

const str = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

/** The last two segments of a path ("backfill/resume.py"): short, and no user or drive names. */
export function shortPath(path: string): string {
  const parts = path.replace(/\\/gu, '/').split('/').filter(part => part !== '' && part !== '.')
  return parts.slice(-2).join('/')
}

/** Assignments and flags that carry secrets, masked before a command becomes an activity sentence. */
export function redact(command: string): string {
  return command
    .replace(/\b([A-Za-z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PWD|CREDENTIAL)[A-Za-z0-9_]*)\s*=\s*("[^"]*"|'[^']*'|\S+)/giu, '$1=…')
    .replace(/(--?(?:password|passwd|token|api-key|apikey|secret|key)(?:=|\s+))("[^"]*"|'[^']*'|\S+)/giu, '$1…')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gu, '$1 …')
    .replace(/\b[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s:@/]+:[^\s@/]+@/gu, match => match.replace(/:[^:@]+@$/u, ':…@'))
}

const PATCH_HEADER = /^[ \t]*\*\*\* (Add File|Update File|Delete File|Move to):[ \t]*(.*?)[ \t\r]*$/gmu
const PATCH_VERB: Readonly<Record<string, string>> = { 'Add File': 'Creating', 'Update File': 'Editing', 'Delete File': 'Deleting' }

function describePatch(input: unknown): string {
  if (typeof input !== 'string') return 'Patching files'
  const files = new Map<string, string>()
  let last = ''
  for (const match of input.matchAll(PATCH_HEADER)) {
    const kind = match[1] ?? ''
    const path = match[2] ?? ''
    if (path === '') continue
    if (kind === 'Move to') { if (files.get(last) === 'Editing') files.set(last, 'Moving'); continue }
    files.set(path, PATCH_VERB[kind] ?? 'Editing')
    last = path
  }
  if (files.size === 0) return 'Patching files'
  if (files.size > 1) return `Patching ${String(files.size)} files`
  const [path, verb] = [...files][0]!
  return `${verb} ${shortPath(path) || path}`
}

/** One command line as a sentence: the model's own description, else "Running <first line>". */
function describeCommand(args: Readonly<Record<string, unknown>>): string {
  const description = str(args.description)
  if (description !== '') return description
  const raw = str(args.command) || str(args.cmd) || str(args.script) || str(args.input) || str(args.text)
  const line = raw.split(/\r?\n/u).find(entry => entry.trim() !== '')?.trim() ?? ''
  return line === '' ? 'Running a command' : `Running ${redact(line)}`
}

const taskWord = (value: unknown): string | null => {
  const id = typeof value === 'number' ? value : typeof value === 'string' && /^\d{1,6}$/u.test(value.trim()) ? Number(value) : NaN
  return Number.isSafeInteger(id) && id > 0 ? `Task ${String(id)}` : null
}

function phrase(name: string, args: Readonly<Record<string, unknown>>): string {
  const path = str(args.file_path) || str(args.path) || str(args.filePath) || str(args.file)
  const file = path === '' ? '' : shortPath(path)
  switch (name) {
    case 'read': case 'read_file': case 'read_image': case 'view':
      return file ? `Reading ${file}` : 'Reading'
    case 'write': case 'write_file': case 'create':
      return file ? `Writing ${file}` : 'Writing'
    case 'edit': case 'multi_edit': case 'str_replace_editor': case 'str_replace':
      return file ? `Editing ${file}` : 'Editing'
    case 'apply_patch':
      return describePatch(args.input ?? args.patch)
    case 'bash': case 'pwsh': case 'powershell': case 'shell': case 'exec_command': case 'terminal_send':
      return describeCommand(args)
    case 'glob': case 'grep': case 'search': case 'list': case 'ls':
      return 'Searching the code'
    case 'subagent': case 'subagent_fork':
      return str(args.description) ? `Delegating: ${str(args.description)}` : 'Delegating to an agent'
    case 'send_message':
      return 'Messaging an agent'
    case 'workflow': {
      const meta = typeof args.meta === 'object' && args.meta !== null ? args.meta as Record<string, unknown> : {}
      return str(meta.name) ? `Running the workflow ${str(meta.name)}` : 'Running a workflow'
    }
    case 'job_output':
      return args.wait === true ? 'Waiting for a background job' : 'Reading a background job'
    case 'job_kill':
      return 'Stopping a background job'
    case 'todo_write':
      return 'Planning'
    case 'run_code':
      return 'Running code'
    case 'skill':
      return 'Loading a skill'
    case 'ask_user_question':
      return 'Asking you a question'
    case 'aidlc_status':
      return 'Reading the AIDLC status'
    case 'aidlc_resume':
      return 'Reading where the work stands'
    case 'aidlc_check': {
      const gate = typeof args.gate === 'string' ? gateKeyOf(args.gate.trim().toLowerCase()) ?? gateKeyOf(args.gate.trim().toUpperCase()) : undefined
      return gate !== undefined ? `Checking ${gateLabel(gate)}` : 'Checking every gate'
    }
    case 'aidlc_task':
      return taskWord(args.id) !== null ? `Reading ${taskWord(args.id)!}` : 'Reading a task'
    case 'aidlc_task_write': {
      const task = taskWord(args.id)
      switch (args.op) {
        case 'create': return str(args.title) ? `Creating a task: ${str(args.title)}` : 'Creating a task'
        case 'status': return task !== null && str(args.status) ? `Setting ${task} to ${str(args.status).replace(/_/gu, ' ')}` : 'Updating a task'
        case 'tick': return task !== null ? `Ticking a criterion of ${task}` : 'Ticking a criterion'
        case 'close': return task !== null ? `Closing ${task}` : 'Closing a task'
        default: return 'Updating a task'
      }
    }
    case 'aidlc_handoff':
      return taskWord(args.task) !== null ? `Writing the handoff for ${taskWord(args.task)!}` : 'Writing a handoff'
  }
  if (name.startsWith('campaign_')) return `Using ${name.replace(/_/gu, ' ')}`
  if (name.startsWith('terminal_')) return 'Using a terminal'
  if (name.startsWith('memos_')) return 'Recalling memory'
  return `Using ${name.replace(/[_-]+/gu, ' ')}`
}

/**
 * The activity sentence of one tool call: from its name and arguments only (paths shortened to
 * their last two segments, secrets masked in commands), never from file contents; at most 120
 * characters.
 */
export function describeTool(name: string, args: Readonly<Record<string, unknown>>): string {
  return sentence(phrase(name, args)) || 'Working'
}

/** Arguments as an object: parsed from the event's JSON text, `{}` when malformed or streaming. */
export function parseArgs(raw: unknown): Record<string, unknown> {
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) return raw as Record<string, unknown>
  if (typeof raw !== 'string') return {}
  try {
    const value: unknown = JSON.parse(raw)
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

// ---- the fold ---------------------------------------------------------------------------------

const STARTING = 'Starting'
const COMPACTING = 'Compacting the conversation'
const RETRYING = 'Retrying after a provider error'

type Data = Record<string, unknown>
const dataOf = (event: EventLike): Data => (typeof event.data === 'object' && event.data !== null ? event.data as Data : {})
const timeOf = (event: EventLike): number => (typeof event.time === 'number' && Number.isFinite(event.time) && event.time >= 0 ? event.time : 0)
const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0)

function withView(state: ActivityState, patch: Partial<AgentActivity>, extra: Partial<Omit<ActivityState, 'view'>> = {}): ActivityState {
  return { ...state, ...extra, view: { ...state.view, ...patch } }
}

function pushRecent(recent: AgentActivity['recent'], text: string, at: number): AgentActivity['recent'] {
  const last = recent[recent.length - 1]
  if (last !== undefined && last.text === text) return recent
  const next = [...recent, { text, at }]
  return next.length > RECENT_CAP ? next.slice(next.length - RECENT_CAP) : next
}

/** Total tokens of one usage sample (the token meter's four buckets). */
function usageTotal(data: Data): number | null {
  const pick = (usage: unknown): number | null => {
    if (typeof usage !== 'object' || usage === null) return null
    const u = usage as Data
    return num(u.inputTokens) + num(u.outputTokens) + num(u.cacheReadTokens) + num(u.cacheWriteTokens)
  }
  const direct = pick(data.usage)
  if (direct !== null) return direct
  if (!Array.isArray(data.stream)) return null
  for (let i = data.stream.length - 1; i >= 0; i--) {
    const record = data.stream[i] as Data | null
    if (record?.type !== 'chunk') continue
    const chunk = record.chunk as Data | null
    if (chunk?.type === 'usage') return pick(chunk.usage)
  }
  return null
}

function endStatus(reason: Data): { status: AgentActivity['status']; error: string | null } | null {
  switch (reason.kind) {
    case 'completed': return { status: 'completed', error: null }
    case 'aborted': case 'interrupted': return { status: 'interrupted', error: null }
    case 'max-tokens': return { status: 'failed', error: 'Stopped at the output token limit.' }
    case 'blocked': return { status: 'failed', error: 'The step was blocked before it ran.' }
    case 'error': {
      const error = typeof reason.error === 'object' && reason.error !== null ? reason.error as Data : {}
      const message = str(error.message) || 'The turn failed.'
      return { status: 'failed', error: sentence(message, CAPS.finding) }
    }
    case 'forked': return null
    default: return { status: 'failed', error: 'The turn ended for an unknown reason.' }
  }
}

/**
 * Fold one committed event of the session into its activity state.
 * @returns the next state; the same object when the event changes nothing.
 */
export function foldActivity(state: ActivityState, event: EventLike): ActivityState {
  if (typeof event.seq === 'number' && event.seq < state.from) return state
  const at = timeOf(event)
  const view = state.view
  switch (event.type) {
    case 'turn/start':
      return withView(state, {
        status: 'running', endedAt: null, lastError: null,
        startedAt: view.startedAt ?? at,
        current: { tool: null, text: STARTING, since: at },
      }, { callId: null })
    case 'step/start':
      return withView(state, { steps: view.steps + 1 })
    case 'tool/call': {
      const data = dataOf(event)
      const name = str(data.name).slice(0, CAPS.name) || 'tool'
      const text = describeTool(name, parseArgs(data.arguments))
      const callId = typeof data.callId === 'string' ? data.callId : null
      return withView(state, {
        toolCalls: view.toolCalls + 1,
        current: { tool: name, text, since: at },
        recent: pushRecent(view.recent, text, at),
      }, { callId })
    }
    case 'tool/result': {
      const message = dataOf(event).message as Data | undefined
      const id = typeof message?.toolCallId === 'string' ? message.toolCallId : null
      if (state.callId === null || id !== state.callId) return state
      return withView(state, { current: null }, { callId: null })
    }
    case 'todo/write': {
      if (state.callId !== null) return state
      const todos = Array.isArray(dataOf(event).todos) ? dataOf(event).todos as Data[] : []
      const doing = todos.find(todo => todo?.status === 'in_progress')
      const text = doing === undefined ? '' : sentence(str(doing.content))
      if (text === '' || view.current?.text === text) return state
      return withView(state, { current: { tool: null, text, since: at }, recent: pushRecent(view.recent, text, at) })
    }
    case 'compaction/start':
      if (view.current?.text === COMPACTING) return state
      return withView(state, { current: { tool: null, text: COMPACTING, since: at } }, { callId: null })
    case 'compaction/end':
      return view.current?.text === COMPACTING ? withView(state, { current: null }) : state
    case 'llm/retry-started': {
      const data = dataOf(event)
      const last = state.last !== null && state.last.turn === data.turn && state.last.step === data.step ? null : state.last
      if (view.current?.text === RETRYING && last === state.last) return state
      return view.current?.text === RETRYING
        ? { ...state, last }
        : withView(state, { current: { tool: null, text: RETRYING, since: at } }, { last, callId: null })
    }
    case 'assistant/message':
    case 'assistant/attempt': {
      const data = dataOf(event)
      const total = usageTotal(data)
      if (total === null) return state
      const turn = typeof data.turn === 'number' ? data.turn : -1
      const step = typeof data.step === 'number' ? data.step : -1
      const previous = state.last !== null && state.last.turn === turn && state.last.step === step ? state.last.total : 0
      if (state.last !== null && state.last.turn === turn && state.last.step === step && previous === total) return state
      return { ...state, tokens: Math.max(0, state.tokens - previous + total), last: { turn, step, total } }
    }
    case 'turn/end': {
      const end = endStatus((dataOf(event).reason ?? {}) as Data)
      if (end === null) return state
      return withView(state, { status: end.status, endedAt: at, current: null, lastError: end.error ?? view.lastError }, { callId: null })
    }
    default:
      return state
  }
}

// ---- state schema and view --------------------------------------------------------------------

const finiteCount = (value: unknown): number => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0)

/** A stored state: kept when valid, rebuilt field by field otherwise (never throws). */
export function normalizeActivity(value: unknown): ActivityState {
  if (typeof value !== 'object' || value === null) return initialActivity()
  const raw = value as Data
  const view = validateActivity(raw.view).ok ? raw.view as AgentActivity : IDLE_ACTIVITY
  const last = typeof raw.last === 'object' && raw.last !== null
    ? { turn: Number((raw.last as Data).turn), step: Number((raw.last as Data).step), total: finiteCount((raw.last as Data).total) }
    : null
  const state: ActivityState = {
    view,
    from: finiteCount(raw.from),
    callId: typeof raw.callId === 'string' ? raw.callId : null,
    tokens: finiteCount(raw.tokens),
    last: last !== null && Number.isFinite(last.turn) && Number.isFinite(last.step) ? last : null,
  }
  const same = view === raw.view && state.from === raw.from && state.callId === raw.callId && state.tokens === raw.tokens
    && JSON.stringify(state.last) === JSON.stringify(raw.last ?? null)
  return same ? raw as unknown as ActivityState : state
}

/** The projection definition registered through `registries.registerProjection`. */
export const activityProjection: ProjectionDefinitionLike<ActivityState> = {
  key: ACTIVITY_KEY,
  stateVersion: ACTIVITY_STATE_VERSION,
  stateSchema: { parse: normalizeActivity },
  init: (_header: unknown, inheritedEventCount: unknown) => initialActivity(typeof inheritedEventCount === 'number' ? inheritedEventCount : 0),
  apply: foldActivity,
  wire: {
    viewSchema: {
      parse(value: unknown): AgentActivity {
        const checked = validateActivity(value)
        if (!checked.ok) throw new Error(`agentActivity: ${checked.problems.slice(0, 3).join('; ')}`)
        return value as AgentActivity
      },
    },
    view: (state: ActivityState) => state.view,
    summary: false,
  },
}
