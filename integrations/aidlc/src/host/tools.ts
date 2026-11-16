/**
 * The core's model tools (MASTER-PLAN A.8): `aidlc_status`, `aidlc_resume` and `aidlc_check`
 * (gate ids or keys, fixes gap 4 of maps/aidlc-kit.md). Attached to the AIDLC session's agent and
 * every governed descendant. Read-only: no tool can approve, attest or finalize. A check run by
 * the tool also feeds the pane (its result becomes the newest for those gates). The wave 8
 * packages add their tools through `registries.registerTool`.
 *
 * What the model gets is never the kit's raw text (hand-off H2-06, H6-2, H6-3): the kit names
 * commands only a person runs (`review init --human`, `review approve`, `run approve`), and a small
 * model passes them on or tries them. Every text of a result is cut before such a command, the
 * person's next steps become a count, and a result that waits for a person says so. While the kit
 * is down the answer names no path and tells the model to stop.
 */

import { GATE_TABLE, gateKeyOf } from '../contract/index.js'
import type { GateKey } from '../contract/index.js'
import type { KitCall, KitOutcome } from '../kit/index.js'
import { cutHumanCommands, kitMessage } from '../snapshot/index.js'
import { cutWaiverHints, KIT_NOT_FOUND_CODES, KIT_REFUSED_CODES } from './internal.js'
import type { AgentLike, HostTool, SessionLike } from './internal.js'

export const CORE_TOOL_NAMES = ['aidlc_status', 'aidlc_resume', 'aidlc_check'] as const

export interface ToolHost {
  isActive(session: SessionLike): boolean
  governing(session: SessionLike): SessionLike | undefined
  rootOf(session: SessionLike): string
  runKit(root: string, call: KitCall, signal?: AbortSignal): Promise<KitOutcome>
  /**
   * Run a check through the workspace's check lane, so it never overlaps a scheduled check; a
   * readable result becomes the newest for its gates (feeds the pane).
   */
  runCheck(root: string, call: Extract<KitCall, { kind: 'check' }>, signal?: AbortSignal): Promise<KitOutcome>
  refresh(session: SessionLike): void
  /** One warning line in the Cortex log (a kit failure whose text the model must not get). */
  warn?(message: string): void
}

/** `aidlc_check`'s gate argument: a key (planning) or an id (G-PLN), any case; '' = every gate. */
export function readGateArg(value: unknown): { ok: true; gate: GateKey | undefined } | { ok: false; message: string } {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (raw === '' || raw.toLowerCase() === 'all') return { ok: true, gate: undefined }
  const key = gateKeyOf(raw.toLowerCase()) ?? gateKeyOf(raw.toUpperCase())
  if (key === undefined) {
    return { ok: false, message: `Not a gate: ${raw.slice(0, 40)}. Use one of ${GATE_TABLE.map(g => `${g.key} (${g.id})`).join(', ')}.` }
  }
  return { ok: true, gate: key }
}

/**
 * Runner reasons that mean "no Python" (by `reason.code`). "Not found" is `KIT_NOT_FOUND_CODES`
 * and "cannot run in this workspace" is `KIT_REFUSED_CODES` (internal.ts), as the Now card, the
 * pane and the loop's `kitWaitOf` name them: a Python inside the workspace was found, Cortex does
 * not start it, so it is a refusal and no missing Python.
 */
const PYTHON_MISSING: ReadonlySet<string> = new Set(['python-missing', 'python-too-old'])

/**
 * What a tool call answers while the kit is down (hand-off H6-3): the problem in three plain
 * words, no path and no repair hint (nothing to go looking for), and what to do: stop. Never the
 * kit's or the runner's own message.
 */
export function kitDownText(code: string): string {
  const why = KIT_REFUSED_CODES.has(code) ? 'it cannot run in this workspace'
    : KIT_NOT_FOUND_CODES.has(code) ? 'it was not found'
      : PYTHON_MISSING.has(code) ? 'Python for it is missing' : 'it does not answer'
  return `The AIDLC kit is not available right now (${why}). Do not call this tool again this turn, do not look for the kit or Python and do not try to repair them. The person sees it in the AIDLC pane. End your turn unless the person asked for something else.`
}

/** What a tool call answers in a workspace that is not set up (the guide says the same before setup). */
export const NOT_SET_UP_TEXT = 'AIDLC is not set up in this workspace yet. The person sets it up from the AIDLC pane. Do not create the lifecycle files by hand and do not call this tool again this turn.'

/**
 * What a result that waits for a person tells the model (the wording of the task tools). Only the
 * waiting task stops: with other tasks ready or in progress the run goes on (hand-off review R2-2).
 */
export const WAITING_FOR_PERSON = 'A task waits for an approval by a person, who is asked in the AIDLC pane now. Do not work on that task, do not ask about the approval, do not run or show review commands, and do not change the scope or the settings. Go on with other tasks that are ready or in progress; if there is none, end your turn. The run continues by itself after the approval.'

/**
 * The same for a child agent, which works on the one task it was given (its guide says so): it
 * stops and reports, and is never sent to other tasks (hand-off review R3-03).
 */
export const WAITING_FOR_PERSON_CHILD = 'A task waits for an approval by a person, who is asked in the AIDLC pane now. If it is the task you were given, stop work on it and end with a short report that says so. Do not ask about the approval, do not run or show review commands, do not change the scope or the settings and do not start another task.'

/** What every tool description says about that field. */
export const WAITING_HINT = 'When the result has waiting_for_person, do what that field says.'

/** What replaces the person's next steps of `resume` (`next.human`). */
export const PERSON_STEPS_NOTE = 'These steps are for the person. Cortex asks them in the AIDLC pane.'

const DESIGN_WAIT = /design is not approved/u
/** Keys whose text is a finding or a blocking message of the kit (cut and neutralised). */
const MESSAGE_KEYS: ReadonlySet<string> = new Set(['message', 'detail', 'reason', 'error'])
const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * One kit JSON result as the model gets it:
 *   - every string is cut before a human-only command (`cutHumanCommands`) and loses the kit's
 *     waiver hints (`cutWaiverHints`: a waiver is a step for a person); a finding or blocking
 *     message is neutralised as well (`kitMessage`);
 *   - `next.human` (the person's commands of `resume`) becomes `{ for_the_person, note }`;
 *   - top-level `waiting_for_person` is added when a finding or blocking message says the design
 *     is not approved, a task's `blocking.design_approval` is set, or `next.human` was not empty.
 * A value that is not an object (the kit printed something else) is returned cut, as it is.
 * `waiting` is the sentence of that field: the caller passes the child's for a governed child.
 */
export function modelJson(value: unknown, waiting: string = WAITING_FOR_PERSON): unknown {
  let waits = false
  const walk = (node: unknown, key: string | null, depth: number): unknown => {
    if (typeof node === 'string') {
      if (DESIGN_WAIT.test(node)) waits = true
      return cutWaiverHints(key !== null && MESSAGE_KEYS.has(key) ? kitMessage(node) : cutHumanCommands(node))
    }
    if (depth > 40) return null
    if (Array.isArray(node)) return node.map(entry => walk(entry, key, depth + 1))
    if (!isObject(node)) return node
    const out: Record<string, unknown> = {}
    for (const [name, entry] of Object.entries(node)) {
      if (name === 'design_approval' && entry === true) waits = true
      if (key === 'next' && name === 'human' && Array.isArray(entry)) {
        if (entry.length > 0) waits = true
        out[name] = { for_the_person: entry.length, note: PERSON_STEPS_NOTE }
        continue
      }
      out[name] = walk(entry, name, depth + 1)
    }
    return out
  }
  const cut = walk(value, null, 0)
  return waits && isObject(cut) ? { waiting_for_person: waiting, ...cut } : cut
}

/** Kit output that is not JSON: each line cut before a human-only command, without the kit's waiver hints. */
export function modelText(text: string): string {
  return text.split('\n').map(line => cutWaiverHints(cutHumanCommands(line))).join('\n')
}

/** A kit stdout for the model: JSON through `modelJson` (printed again), anything else through `modelText`. */
export function modelOutput(stdout: string, waiting: string = WAITING_FOR_PERSON): string {
  const body = stdout.trim().replace(/^﻿/u, '')
  if (body === '') return ''
  if (body.startsWith('{') || body.startsWith('[')) {
    try { return JSON.stringify(modelJson(JSON.parse(body) as unknown, waiting), null, 2) } catch { /* not JSON after all */ }
  }
  return modelText(body)
}

/** What a tool call answers when the kit exited non-zero and printed nothing to read (its stderr goes to the log only). */
export function kitFailedText(code: number | null): string {
  return `The AIDLC kit failed for this call (exit ${String(code)}). Do not call this tool again this turn and do not look for the kit; go on with work that does not need it, or end your turn.`
}

/**
 * The text a kit call gives the model: its output made safe for it, or why it did not run. Throws
 * when nothing came back. The kit's stderr (a traceback that names the kit path) never reaches
 * the model: `log` gets its tail (hand-off review R2-11). `waiting`: see `modelJson`.
 */
export function toolText(outcome: KitOutcome, label: string, log?: (message: string) => void, waiting: string = WAITING_FOR_PERSON): string {
  if (outcome.ok) {
    const body = modelOutput(outcome.stdout, waiting)
    if (outcome.code !== 0 && body === '') {
      log?.(`${label} failed (exit ${String(outcome.code)}) with no output: ${outcome.stderr.trim().slice(-800)}`)
      throw new Error(kitFailedText(outcome.code))
    }
    return outcome.code === 0 ? body : `${body}\n(exit ${String(outcome.code)})`
  }
  // Not set up is no kit outage: the kit was never asked (scheduler.ts `notSetUpOutcome`).
  if (outcome.reason.code === 'not-installed') throw new Error(NOT_SET_UP_TEXT)
  throw new Error(kitDownText(outcome.reason.code))
}

const text = { schema: { type: 'string' as const }, render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }] }

/** The three core tools as host tools (scope: the AIDLC session and its descendants). */
export function coreTools(host: ToolHost): HostTool[] {
  const governed = (agent: AgentLike): SessionLike => {
    const session = host.governing(agent.session)
    if (session === undefined) throw new Error('AIDLC is not active in this session.')
    return session
  }
  // A governed child is told to stop and report; the governing session may go on with other tasks.
  const waitingFor = (agent: AgentLike, session: SessionLike): string => session.id === agent.session.id ? WAITING_FOR_PERSON : WAITING_FOR_PERSON_CHILD
  const read = (call: KitCall, label: string) => (agent: AgentLike) => async (_input: unknown, exec?: { signal?: AbortSignal }): Promise<string> => {
    const session = governed(agent)
    return toolText(await host.runKit(host.rootOf(session), call, exec?.signal), label, message => host.warn?.(message), waitingFor(agent, session))
  }
  return [
    {
      name: 'aidlc_status',
      define: agent => ({
        name: 'aidlc_status',
        description: `AIDLC dashboard for this workspace as JSON: profile, gate states, active tasks, plans and milestones. Read-only. ${WAITING_HINT}`,
        parameters: {},
        output: text,
        execute: read({ kind: 'status' }, 'aidlc status')(agent),
        presentCall: () => ({ card: 'generic', title: 'AIDLC status', kind: 'read' }),
      }),
    },
    {
      name: 'aidlc_resume',
      define: agent => ({
        name: 'aidlc_resume',
        description: `Where the AIDLC work stands as JSON: in-flight tasks and what blocks them, last reviews, uncommitted lifecycle files and your next steps. ${WAITING_HINT}`,
        parameters: {},
        output: text,
        execute: read({ kind: 'resume' }, 'aidlc resume')(agent),
        presentCall: () => ({ card: 'generic', title: 'AIDLC resume', kind: 'read' }),
      }),
    },
    {
      name: 'aidlc_check',
      define: agent => ({
        name: 'aidlc_check',
        description: `Run the AIDLC gate checks and return the results with their findings as JSON. Give one gate as a key (intake, design, planning, implementation, validation, integration, deployment, audit) or an id (G-REQ, G-DES, G-PLN, G-IMP, G-VAL, G-MRG, G-DEP, G-AUD), or none for every enabled gate. Can take a while. A finding marked as a step for a person is not yours to do. ${WAITING_HINT}`,
        parameters: {
          gate: { type: 'string', description: 'One gate key or id; leave out for every enabled gate.' },
        },
        output: text,
        execute: async (input: { gate?: unknown }, exec?: { signal?: AbortSignal }) => {
          const session = governed(agent)
          const gate = readGateArg(input?.gate)
          if (!gate.ok) throw new Error(gate.message)
          const root = host.rootOf(session)
          const outcome = await host.runCheck(root, gate.gate === undefined ? { kind: 'check' } : { kind: 'check', gate: gate.gate }, exec?.signal)
          if (outcome.ok && outcome.json !== undefined) host.refresh(session)
          return toolText(outcome, gate.gate === undefined ? 'aidlc check' : `aidlc check --gate ${gate.gate}`, message => host.warn?.(message), waitingFor(agent, session))
        },
        presentCall: (input: { gate?: unknown }) => {
          const gate = readGateArg(input?.gate)
          return { card: 'generic', title: gate.ok && gate.gate !== undefined ? `AIDLC check: ${gate.gate}` : 'AIDLC check', kind: 'read' }
        },
      }),
    },
  ]
}
