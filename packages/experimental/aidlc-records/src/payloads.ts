/**
 * Payload shapes and validation for the five AIDLC plugin records.
 *
 * This module has no imports on purpose: the AIDLC integration keeps an identical copy of these
 * shapes in its own contract and a parity test compares the two validators over the same inputs.
 * A stored record carries whatever JSON an earlier or later build wrote, so readers validate every
 * payload before use and skip the ones that fail. Unknown extra fields are tolerated so a newer
 * build's records still fold in an older one.
 * @module @cortex/experimental-aidlc/payloads
 */

/** Lifecycle gate keys in lifecycle order. */
export const AIDLC_GATE_KEYS = ['intake', 'design', 'planning', 'implementation', 'validation', 'integration', 'deployment', 'audit'] as const

/** One lifecycle gate key. */
export type AidlcGateKey = (typeof AIDLC_GATE_KEYS)[number]

/** States of an AIDLC run. */
export const AIDLC_RUN_STATES = ['running', 'waiting_human', 'held', 'paused', 'finished', 'cancelled', 'failed'] as const

/** One run state. */
export type AidlcRunState = (typeof AIDLC_RUN_STATES)[number]

/** Glyphs an agent role can show. */
export const AIDLC_AGENT_GLYPHS = ['plan', 'code', 'data', 'test', 'review', 'security', 'translate', 'integrate'] as const

/** One agent glyph. */
export type AidlcAgentGlyph = (typeof AIDLC_AGENT_GLYPHS)[number]

/** Snapshot body blocks a tick can name as changed. */
export const AIDLC_BODY_BLOCKS = ['workspace', 'kit', 'config', 'now', 'plan', 'requirements', 'tasks', 'approvals', 'campaign', 'health'] as const

/** One snapshot body block. */
export type AidlcBodyBlock = (typeof AIDLC_BODY_BLOCKS)[number]

/** Largest serialized payload of one record, in UTF-8 bytes. */
export const AIDLC_RECORD_MAX_BYTES = 16_384

/** Length caps, in UTF-16 code units, for record strings. */
export const AIDLC_RECORD_CAPS = {
  /** Run ids, agent ids, stations, units and goal ids. */
  id: 200,
  /** Role spec ids and display names. */
  name: 80,
  /** Activation reasons and run notes. */
  note: 400,
  /** One detection signal sentence. */
  signal: 200,
  /** Number of detection signals. */
  signals: 12,
  /** One language name in a detected pair. */
  language: 40,
} as const

/** Tags one child agent with its AIDLC role and where it works; status comes from the agent tree. */
export interface AidlcAgentTag {
  /** Child Session id. */
  agentId: string
  /** Role spec id. */
  role: string
  /** Role display name. */
  display: string
  /** Glyph drawn for the role. */
  glyph: AidlcAgentGlyph
  /** `task:<id>`, `module:<id>`, or null for staff agents. */
  station: string | null
  /** Gate the agent works on, if any. */
  gate: AidlcGateKey | null
  /** Attempt number, 1 for the first. */
  attempt: number
  /** Agent id this agent retries, if any (never empty). */
  retryOf: string | null
  /** Agent id that handed work to this agent, if any. */
  handoffFrom: string | null
  /** Campaign unit id, if any. */
  unit: string | null
}

/** Campaign or general auto-start detection outcome. */
export interface AidlcDetect {
  /** Detected kind of work. */
  kind: 'translation' | 'refactor' | 'general'
  /** Source and target language for a translation. */
  pair: { from: string; to: string } | null
  /** Source lines in scope. */
  lines: number
  /** Source files in scope. */
  files: number
  /** Scorer result between 0 and 1. */
  score: number
  /** Plain-language reasons. */
  signals: string[]
  /** Whether stopping the campaign leaves nothing to undo. */
  reversible: boolean
  /** UTC ISO 8601 detection time. */
  at: string
  /** Whether the person stopped the campaign. */
  stopped: boolean
}

/** Turns AIDLC on or off for one Session. */
export interface AidlcActivateRecord {
  /** New state. */
  on: boolean
  /** Who switched it. */
  by: 'user' | 'auto'
  /** Why, in plain words, or null. */
  reason: string | null
}

/** Records a state change of the Session's AIDLC run. */
export interface AidlcRunRecord {
  /** Stable run id. */
  id: string
  /** General lifecycle run or translation campaign. */
  kind: 'general' | 'translation'
  /** New run state. */
  state: AidlcRunState
  /** Current phase, the approval step, or null. */
  phase: AidlcGateKey | 'approval' | null
  /** Goal id driving the run, or null. */
  goal: string | null
  /** Short note for the change, or null. Words for people; never parsed when `code` is present. */
  note: string | null
  /**
   * Machine-read reason of the change (why the run paused, stopped or was taken over). Optional:
   * records written before the field existed have none, and readers then fall back to `note`.
   */
  code?: string
}

/** Tags, ends, moves or hands off one child agent. */
export interface AidlcAgentRecord {
  /** Operation. */
  op: 'tag' | 'end' | 'move' | 'handoff'
  /** The tag, required for `tag`. */
  tag?: AidlcAgentTag
  /** The agent the operation applies to. */
  agentId: string
  /**
   * How the agent ended, required for `end`; `moved` closes a tag the agent no longer holds here
   * (a fork inherited it, or a restart lost it) without counting it as a failed attempt.
   */
  outcome?: 'done' | 'failed' | 'moved'
  /** New station, required for `move`. */
  to?: string | null
  /** Agent that hands off, required for `handoff`; optional spawning parent for `tag`. */
  from?: string
}

/** Announces that the fetched snapshot body changed. */
export interface AidlcTickRecord {
  /** Newest body revision. */
  rev: number
  /** Blocks that changed. */
  blocks: AidlcBodyBlock[]
}

/** Payload of each AIDLC record, keyed by record type. */
export interface AidlcRecordPayloads {
  'plugin:aidlc/activate': AidlcActivateRecord
  'plugin:aidlc/run': AidlcRunRecord
  'plugin:aidlc/agent': AidlcAgentRecord
  'plugin:aidlc/detect': AidlcDetect
  'plugin:aidlc/tick': AidlcTickRecord
}

/** One AIDLC record type. */
export type AidlcRecordType = keyof AidlcRecordPayloads

/** Every AIDLC record type. */
export const AIDLC_RECORD_TYPES: readonly AidlcRecordType[] = [
  'plugin:aidlc/activate', 'plugin:aidlc/run', 'plugin:aidlc/agent', 'plugin:aidlc/detect', 'plugin:aidlc/tick',
]

/** Outcome of checking one record payload. */
export type AidlcRecordCheck =
  | { readonly ok: true; readonly type: AidlcRecordType; readonly bytes: number }
  | { readonly ok: false; readonly reason: string }

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/u
const encoder = new TextEncoder()

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isText(value: unknown, max: number, empty = true): value is string {
  return typeof value === 'string' && value.length <= max && (empty || value.length > 0)
}

function isTextOrNull(value: unknown, max: number): boolean {
  return value === null || isText(value, max)
}

/** Null or a non-empty id: an empty string never stands for "no agent", "no station" or "no goal". */
function isIdOrNull(value: unknown): boolean {
  return value === null || isText(value, AIDLC_RECORD_CAPS.id, false)
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isOneOf<T extends string>(value: unknown, values: readonly T[]): value is T {
  return typeof value === 'string' && (values as readonly string[]).includes(value)
}

function isType(value: string): value is AidlcRecordType {
  return (AIDLC_RECORD_TYPES as readonly string[]).includes(value)
}

/**
 * Check one agent tag.
 * @param tag - candidate tag.
 * @returns the first problem, or undefined when the tag is valid.
 */
export function checkAidlcAgentTag(tag: unknown): string | undefined {
  if (!isObject(tag)) return 'tag must be an object'
  const { id, name } = AIDLC_RECORD_CAPS
  if (!isText(tag.agentId, id, false)) return 'tag.agentId must be a non-empty string'
  if (!isText(tag.role, name, false)) return 'tag.role must be a non-empty string'
  if (!isText(tag.display, name, false)) return 'tag.display must be a non-empty string'
  if (!isOneOf(tag.glyph, AIDLC_AGENT_GLYPHS)) return 'tag.glyph is not a known glyph'
  if (!isIdOrNull(tag.station)) return 'tag.station must be a non-empty string or null'
  if (tag.gate !== null && !isOneOf(tag.gate, AIDLC_GATE_KEYS)) return 'tag.gate must be a gate key or null'
  if (!isCount(tag.attempt) || tag.attempt < 1) return 'tag.attempt must be a positive integer'
  if (!isIdOrNull(tag.retryOf)) return 'tag.retryOf must be a non-empty string or null'
  if (!isIdOrNull(tag.handoffFrom)) return 'tag.handoffFrom must be a non-empty string or null'
  if (!isIdOrNull(tag.unit)) return 'tag.unit must be a non-empty string or null'
  return undefined
}

/**
 * Check one detection payload.
 * @param detect - candidate payload.
 * @returns the first problem, or undefined when the payload is valid.
 */
export function checkAidlcDetect(detect: unknown): string | undefined {
  if (!isObject(detect)) return 'detect must be an object'
  const { language, signal, signals } = AIDLC_RECORD_CAPS
  if (!isOneOf(detect.kind, ['translation', 'refactor', 'general'] as const)) return 'detect.kind is not a known kind'
  const pair = detect.pair
  if (pair !== null && !(isObject(pair) && isText(pair.from, language, false) && isText(pair.to, language, false))) {
    return 'detect.pair must be { from, to } or null'
  }
  if (!isCount(detect.lines)) return 'detect.lines must be a non-negative integer'
  if (!isCount(detect.files)) return 'detect.files must be a non-negative integer'
  if (typeof detect.score !== 'number' || !(detect.score >= 0 && detect.score <= 1)) return 'detect.score must be between 0 and 1'
  if (!Array.isArray(detect.signals) || detect.signals.length > signals || !detect.signals.every(item => isText(item, signal))) {
    return 'detect.signals must be at most 12 short strings'
  }
  if (typeof detect.reversible !== 'boolean') return 'detect.reversible must be a boolean'
  if (typeof detect.at !== 'string' || !ISO.test(detect.at)) return 'detect.at must be a UTC ISO 8601 time'
  if (typeof detect.stopped !== 'boolean') return 'detect.stopped must be a boolean'
  return undefined
}

function checkActivate(data: Record<string, unknown>): string | undefined {
  if (typeof data.on !== 'boolean') return 'on must be a boolean'
  if (!isOneOf(data.by, ['user', 'auto'] as const)) return 'by must be "user" or "auto"'
  if (!isTextOrNull(data.reason, AIDLC_RECORD_CAPS.note)) return 'reason must be a short string or null'
  return undefined
}

function checkRun(data: Record<string, unknown>): string | undefined {
  const { id, note } = AIDLC_RECORD_CAPS
  if (!isText(data.id, id, false)) return 'id must be a non-empty string'
  if (!isOneOf(data.kind, ['general', 'translation'] as const)) return 'kind must be "general" or "translation"'
  if (!isOneOf(data.state, AIDLC_RUN_STATES)) return 'state is not a known run state'
  if (data.phase !== null && data.phase !== 'approval' && !isOneOf(data.phase, AIDLC_GATE_KEYS)) {
    return 'phase must be a gate key, "approval" or null'
  }
  if (!isIdOrNull(data.goal)) return 'goal must be a non-empty string or null'
  if (!isTextOrNull(data.note, note)) return 'note must be a short string or null'
  if (data.code !== undefined && !isText(data.code, AIDLC_RECORD_CAPS.name, false)) return 'code must be a short non-empty string'
  return undefined
}

function checkAgent(data: Record<string, unknown>): string | undefined {
  const { id } = AIDLC_RECORD_CAPS
  if (!isOneOf(data.op, ['tag', 'end', 'move', 'handoff'] as const)) return 'op is not a known operation'
  if (!isText(data.agentId, id, false)) return 'agentId must be a non-empty string'
  if (data.tag !== undefined) {
    const problem = checkAidlcAgentTag(data.tag)
    if (problem !== undefined) return problem
    if (isObject(data.tag) && data.tag.agentId !== data.agentId) return 'tag.agentId must equal agentId'
  }
  if (data.outcome !== undefined && !isOneOf(data.outcome, ['done', 'failed', 'moved'] as const)) return 'outcome must be "done", "failed" or "moved"'
  if (data.to !== undefined && !isIdOrNull(data.to)) return 'to must be a non-empty string or null'
  if (data.from !== undefined && !isText(data.from, id, false)) return 'from must be a non-empty string'
  switch (data.op) {
    case 'tag': return data.tag === undefined ? 'a tag operation needs a tag' : undefined
    case 'end': return data.outcome === undefined ? 'an end operation needs an outcome' : undefined
    case 'move': return data.to === undefined ? 'a move operation needs a destination' : undefined
    default: return data.from === undefined ? 'a handoff operation needs a source' : undefined
  }
}

function checkTick(data: Record<string, unknown>): string | undefined {
  if (!isCount(data.rev)) return 'rev must be a non-negative integer'
  const blocks = data.blocks
  if (!Array.isArray(blocks) || blocks.length > AIDLC_BODY_BLOCKS.length
    || !blocks.every(block => isOneOf(block, AIDLC_BODY_BLOCKS)) || new Set(blocks).size !== blocks.length) {
    return 'blocks must list distinct body block names'
  }
  return undefined
}

/**
 * Serialized size of a payload in UTF-8 bytes.
 * @param data - JSON payload.
 * @returns byte length, or undefined when the value is not JSON-serializable.
 */
export function aidlcRecordBytes(data: unknown): number | undefined {
  try {
    const json = JSON.stringify(data) as string | undefined
    return json === undefined ? undefined : encoder.encode(json).length
  } catch {
    return undefined
  }
}

/**
 * Check one record before it is appended or after it is read.
 * @param type - record type as stored.
 * @param data - JSON payload as stored.
 * @returns the validated type and size, or the first problem found.
 */
export function checkAidlcRecord(type: string, data: unknown): AidlcRecordCheck {
  if (!isType(type)) return { ok: false, reason: `unknown AIDLC record type ${JSON.stringify(type)}` }
  const bytes = aidlcRecordBytes(data)
  if (bytes === undefined) return { ok: false, reason: `${type}: payload is not JSON-serializable` }
  if (bytes > AIDLC_RECORD_MAX_BYTES) return { ok: false, reason: `${type}: payload is ${String(bytes)} bytes, over the ${String(AIDLC_RECORD_MAX_BYTES)} byte cap` }
  if (!isObject(data)) return { ok: false, reason: `${type}: payload must be an object` }
  let problem: string | undefined
  switch (type) {
    case 'plugin:aidlc/activate': problem = checkActivate(data); break
    case 'plugin:aidlc/run': problem = checkRun(data); break
    case 'plugin:aidlc/agent': problem = checkAgent(data); break
    case 'plugin:aidlc/detect': problem = checkAidlcDetect(data); break
    default: problem = checkTick(data)
  }
  return problem === undefined ? { ok: true, type, bytes } : { ok: false, reason: `${type}: ${problem}` }
}
