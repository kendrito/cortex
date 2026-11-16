/**
 * General auto-start (MASTER-PLAN A.8): a person's message in a root session that is not under
 * AIDLC yet is scored for "this needs a plan". At or above 0.70 the session is promoted by a
 * `plugin:aidlc/activate {by:'auto'}` record (mid-session too); between 0.45 and 0.70 one
 * structured call on the session's own model decides (only the person's text and the workspace's
 * language table are sent, A06); `autoStart: suggest` mentions it once and never promotes; `off`
 * does nothing. The campaign track and the typed "stop campaign" / "start campaign" phrases belong
 * to the campaign host (A13, requests/A13.md item 2): when the campaign track wins a message, this
 * module does nothing, so one message never starts two runs. A person's `/aidlc off` sticks: a
 * session whose newest switch is the person's off is never scored or promoted again until the
 * person turns AIDLC on (`personOff`, folded live and rebuilt from the stored log on resume and fork).
 *
 * Off the turn path: the scoring runs after the message is committed; nothing is awaited by the turn.
 */

import { buildBorderlinePrompt, decideDetection, mentionText, parseBorderlineAnswer, scoreGeneral, scoreIntent } from '../../detect/index.js'
import type { BorderlineParse, BorderlineRequest, DetectSessionState, IntentResult, WorkspaceSummary } from '../../detect/index.js'
import type { AgentLike, AidlcHost, SessionLike } from '../internal.js'
import type { LoopPorts } from './ports.js'
import { clip } from './ports.js'

/** How long one workspace summary for scoring is reused. */
export const SUMMARY_TTL_MS = 60_000
/** The borderline call's own deadline. */
export const BORDERLINE_TIMEOUT_MS = 20_000

export type AutoStartOutcome =
  | { kind: 'promoted'; by: 'score' | 'model'; reason: string }
  | { kind: 'mentioned' }
  | { kind: 'none'; why: string }

export interface AutoStartDeps {
  host: AidlcHost
  ask: LoopPorts['ask']
  /** Workspace summary for the scorers (`summarizeWorkspace`); null switches scoring off. */
  summarize: ((root: string) => Promise<WorkspaceSummary>) | null
  now(): number
  /** The stored log of a session (the Session Controller's inspection); absent or null = not readable. */
  events?: LoopPorts['events']
}

// ---- the person's own switch ------------------------------------------------------------------------

/**
 * Whether the person switched AIDLC off for a session (MASTER-PLAN A.8: an auto start is "undone by
 * /aidlc off"): the newest `plugin:aidlc/activate` record is `{on:false, by:'user'}`, or the newest
 * settled `/aidlc on|off` command was a successful `off`. The runtime records every first off as an
 * activation record; the command pair counts too for logs written by older builds (whose off in a
 * session that was not on yet wrote no record) and for an off whose record could not be written.
 * `pending` pairs a `command/run` with its `command/done`, as the live fold does.
 */
export interface SwitchFold { off: boolean; readonly pending: Map<string, boolean> }

/** Event types that can move the person's switch. */
export const SWITCH_EVENTS: ReadonlySet<string> = new Set(['plugin:aidlc/activate', 'command/run', 'command/done'])

/** At most this many `/aidlc` commands wait for their `command/done` per session. */
const MAX_PENDING = 16

/** A command pairing id as the live fold reads it (a string, or a finite number as text). */
function commandKey(value: unknown): string | undefined {
  return typeof value === 'string' ? value : typeof value === 'number' && Number.isFinite(value) ? String(value) : undefined
}

/** `true` for `/aidlc on`, `false` for `/aidlc off`, undefined for any other sub-command. */
function switchWord(args: unknown): boolean | undefined {
  const word = (typeof args === 'string' ? args : '').trim().toLowerCase()
  return word === 'on' ? true : word === 'off' ? false : undefined
}

/** Fold one session event into the switch; true when `off` changed. */
export function foldSwitch(state: SwitchFold, event: unknown): boolean {
  if (typeof event !== 'object' || event === null) return false
  const { type, ignorable } = event as { type?: unknown; ignorable?: unknown }
  const raw = (event as { data?: unknown }).data
  const data = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
  const before = state.off
  if (type === 'plugin:aidlc/activate') {
    if (ignorable !== true || typeof data.on !== 'boolean' || (data.by !== 'user' && data.by !== 'auto')) return false
    state.off = !data.on && data.by === 'user'
  } else if (type === 'command/run') {
    if (data.name !== 'aidlc') return false
    const id = commandKey(data.commandId)
    const wanted = switchWord(data.args)
    if (id === undefined || wanted === undefined) return false
    if (state.pending.size >= MAX_PENDING && !state.pending.has(id)) {
      const oldest: string | undefined = state.pending.keys().next().value
      if (oldest !== undefined) state.pending.delete(oldest)
    }
    state.pending.set(id, wanted)
    return false
  } else if (type === 'command/done') {
    const id = commandKey(data.commandId)
    const wanted = id === undefined ? undefined : state.pending.get(id)
    if (id === undefined || wanted === undefined) return false
    state.pending.delete(id)
    if (data.kind !== 'success') return false
    state.off = !wanted
  } else {
    return false
  }
  return state.off !== before
}

/** The person's switch from a whole log (oldest first): true when the person turned AIDLC off. */
export function personSwitchedOff(events: Iterable<unknown>): boolean {
  const state: SwitchFold = { off: false, pending: new Map() }
  for (const event of events) foldSwitch(state, event)
  return state.off
}

/**
 * The switch of one session in this process: folded live from its events, and read once from the
 * stored log the first time it is needed (a resumed session, a fork whose log carries the parent's
 * history, a session open when the plugin started). Events committed while that read runs are kept
 * in `buffer` and folded again on top of the log (the fold is idempotent for them).
 */
interface SwitchMemory extends SwitchFold { known: boolean; reading: Promise<boolean> | null; buffer: unknown[] | null }

/**
 * The borderline call on the session's model (exported for the campaign host, requests/A13.md
 * item 3): the request's system text and user text only, no tools, temperature 0 by the prompt's
 * own contract. Resolves to the model's raw answer, or null when the call failed or timed out.
 */
export async function askBorderline(ask: LoopPorts['ask'], agent: AgentLike, request: BorderlineRequest, signal?: AbortSignal): Promise<string | null> {
  if (ask === null) return null
  if (signal?.aborted === true) return null
  // One call per agent and message (requests/A13.md item 37): the campaign host and the loop judge
  // the same person's message, and a second borderline call for it would only cost a model request.
  // The call in flight, and then its answer, is shared for BORDERLINE_SHARE_MS; a failed call is not kept.
  const now = Date.now()
  const byText = sharedAsks.get(agent) ?? new Map<string, { at: number; answer: Promise<string | null> }>()
  sharedAsks.set(agent, byText)
  for (const [text, held] of byText) if (now - held.at >= BORDERLINE_SHARE_MS) byText.delete(text)
  let entry = byText.get(request.user)
  if (entry === undefined) {
    const answer = (async (): Promise<string | null> => {
      try {
        return await ask(agent, { system: request.system, user: request.user, maxOutputTokens: request.maxOutputTokens }, AbortSignal.timeout(BORDERLINE_TIMEOUT_MS))
      } catch {
        return null
      }
    })()
    const made = { at: now, answer }
    entry = made
    byText.set(request.user, made)
    void answer.then(found => { if (found === null && byText.get(request.user) === made) byText.delete(request.user) })
  }
  if (signal === undefined) return entry.answer
  // A caller that gives up gets null; the shared call goes on for the other one.
  return Promise.race([entry.answer, new Promise<null>(resolve => { signal.addEventListener('abort', () => resolve(null), { once: true }) })])
}

/** How long one borderline answer is shared between the campaign host and the loop. */
export const BORDERLINE_SHARE_MS = 60_000

/** Borderline calls in flight or answered, per agent and message text (`askBorderline`). */
const sharedAsks = new WeakMap<object, Map<string, { at: number; answer: Promise<string | null> }>>()

/** The detection state of one session as the decision table reads it (general track). */
interface SessionMemory { mentioned: boolean; asked: number }

export class AutoStart {
  private readonly memory = new Map<string, SessionMemory>()
  /** The person's switch per root session (kept across `/aidlc off`, dropped with the agent). */
  private readonly switches = new Map<string, SwitchMemory>()
  private readonly summaries = new Map<string, { at: number; summary: Promise<WorkspaceSummary> }>()
  /** Calls made on the model (the suites and the live L7 count them). */
  borderlineCalls = 0

  constructor(private readonly deps: AutoStartDeps) {}

  private state(sessionId: string): SessionMemory {
    let entry = this.memory.get(sessionId)
    if (entry === undefined) { entry = { mentioned: false, asked: 0 }; this.memory.set(sessionId, entry) }
    return entry
  }

  forget(sessionId: string): void { this.memory.delete(sessionId) }

  /** Everything kept for a session whose agent went away; a reopened session reads its log again. */
  drop(sessionId: string): void {
    this.memory.delete(sessionId)
    this.switches.delete(sessionId)
  }

  /**
   * A session known to have no history in its log (a fresh, unseeded session): its switch is
   * known from its live events alone, so no log read is needed.
   */
  fresh(sessionId: string): void {
    const entry = this.switches.get(sessionId)
    if (entry === undefined) this.switches.set(sessionId, { off: false, pending: new Map(), known: true, reading: null, buffer: null })
    else if (entry.reading === null) entry.known = true
  }

  /** A committed event of a root session, folded during its own commit (before any later message is handled). */
  observe(sessionId: string, event: { type: string; data?: unknown; ignorable?: boolean }): void {
    if (!SWITCH_EVENTS.has(event.type)) return
    let entry = this.switches.get(sessionId)
    if (entry === undefined) {
      // Only an activation or an `/aidlc` command starts an entry; other commands never move the switch.
      if (event.type === 'command/done') return
      if (event.type === 'command/run' && (event.data as { name?: unknown } | undefined)?.name !== 'aidlc') return
      entry = { off: false, pending: new Map(), known: false, reading: null, buffer: null }
      this.switches.set(sessionId, entry)
    }
    entry.buffer?.push(event)
    foldSwitch(entry, event)
  }

  /** Whether the person switched AIDLC off for this session (read from its log once when not yet known). */
  personOff(session: SessionLike): Promise<boolean> {
    let entry = this.switches.get(session.id)
    if (entry === undefined) {
      entry = { off: false, pending: new Map(), known: false, reading: null, buffer: null }
      this.switches.set(session.id, entry)
    }
    if (entry.known) return Promise.resolve(entry.off)
    entry.reading ??= this.readSwitch(session, entry)
    return entry.reading
  }

  /** The switch as known right now, without reading the log (false when nothing says off). */
  personOffNow(sessionId: string): boolean { return this.switches.get(sessionId)?.off === true }

  private async readSwitch(session: SessionLike, entry: SwitchMemory): Promise<boolean> {
    entry.buffer = []
    let events: readonly unknown[] | null = null
    try { events = await (this.deps.events?.(session) ?? Promise.resolve(null)) } catch { events = null }
    const buffer = entry.buffer ?? []
    entry.buffer = null
    if (events !== null) {
      const folded: SwitchFold = { off: false, pending: new Map() }
      for (const event of events) foldSwitch(folded, event)
      for (const event of buffer) foldSwitch(folded, event)
      entry.off = folded.off
      entry.pending.clear()
      for (const [id, wanted] of folded.pending) entry.pending.set(id, wanted)
    }
    // An unreadable log keeps what the live events said; it is not read again for this agent.
    entry.known = true
    entry.reading = null
    return entry.off
  }

  /** The workspace summary for scoring (cached for a minute), or null when scoring has none. */
  async summaryFor(root: string): Promise<WorkspaceSummary | null> {
    try { return await (this.summary(root) ?? Promise.resolve(null)) } catch { return null }
  }

  /** The general start decision for an AIDLC session whose run ended (S2-5, `wantsRunFor`). */
  wantsRun(agent: AgentLike, text: string): Promise<boolean> {
    return wantsRunFor(this, this.deps, agent, text)
  }

  private summary(root: string): Promise<WorkspaceSummary> | null {
    const summarize = this.deps.summarize
    if (summarize === null) return null
    const now = this.deps.now()
    const hit = this.summaries.get(root)
    if (hit !== undefined && now - hit.at < SUMMARY_TTL_MS) return hit.summary
    const summary = summarize(root)
    const entry = { at: now, summary }
    // A failed scan, or one that ran out of time before its first path (it learned nothing), is not
    // kept: the next message scans again (requests/A06.md item 3). Only this same entry is removed,
    // never a newer scan that took its place.
    const forget = (): void => { if (this.summaries.get(root) === entry) this.summaries.delete(root) }
    summary.then(learned => { if (learned.truncated && learned.paths === 0) forget() }, forget)
    this.summaries.set(root, entry)
    return summary
  }

  /** One person's message in a root session. */
  async onPersonMessage(agent: AgentLike, text: string): Promise<AutoStartOutcome> {
    const host = this.deps.host
    const session = agent.session
    const settings = host.settings()
    if (!settings.enabled) return { kind: 'none', why: 'disabled' }
    if (settings.autoStart === 'off') return { kind: 'none', why: 'off' }
    if (host.isChild(session) || host.isActive(session)) return { kind: 'none', why: 'already' }
    if (text.trim() === '') return { kind: 'none', why: 'empty' }
    // The person said `/aidlc off` here: nothing is scored, asked, mentioned or promoted until `/aidlc on`.
    if (await this.personOff(session)) return { kind: 'none', why: 'person-off' }
    const root = host.rootOf(session)
    let summary: WorkspaceSummary | null = null
    try { summary = await (this.summary(root) ?? Promise.resolve(null)) } catch { summary = null }
    const openTasks = (host.body(session)?.tasks ?? []).filter(task => task.status !== 'complete' && task.status !== 'abandoned').length
    const general: IntentResult = scoreGeneral(text, summary, { openTasks })
    const campaign: IntentResult | null = settings.campaignDetect ? scoreIntent(text, summary) : null
    const memory = this.state(session.id)
    const live = host.liveOf(session)
    const sessionState: DetectSessionState = {
      active: false, campaign: live.campaign !== null, suppressed: live.detect?.stopped === true,
      mentioned: { campaign: true, general: memory.mentioned },
    }
    const detectSettings = { autoStart: settings.autoStart, campaignDetect: settings.campaignDetect }
    let decision = decideDetection({ text, campaign, general, settings: detectSettings, session: sessionState })
    if (decision.action === 'ask') {
      if (!decision.tracks.includes('general')) return { kind: 'none', why: 'campaign' }
      this.borderlineCalls += 1
      memory.asked += 1
      const request = buildBorderlinePrompt(text, summary)
      const answer = await askBorderline(this.deps.ask, agent, request)
      const verdict: BorderlineParse = answer === null ? { ok: false, reason: 'the call failed' } : parseBorderlineAnswer(answer)
      decision = decideDetection({ text, campaign, general, settings: detectSettings, session: sessionState, verdict })
    }
    // Promotion is decided once the awaits are over: the person (or the campaign host) may have
    // switched AIDLC on meanwhile, and a promotion never writes a second activation.
    if (host.isActive(session) || !host.settings().enabled) return { kind: 'none', why: 'already' }
    // An `/aidlc off` that arrived during the awaits wins as well.
    if (this.personOffNow(session.id)) return { kind: 'none', why: 'person-off' }
    switch (decision.action) {
      case 'enter': {
        if (decision.track !== 'general') return { kind: 'none', why: 'campaign' }
        const reason = clip(decision.by === 'model' ? 'The request needs a plan (checked with the session model)' : reasonOf(decision.result), 400)
        if (!host.append(session, 'plugin:aidlc/activate', { on: true, by: 'auto', reason })) return { kind: 'none', why: 'record' }
        return { kind: 'promoted', by: decision.by, reason }
      }
      case 'mention': {
        if (decision.track !== 'general' || memory.mentioned) return { kind: 'none', why: 'mentioned' }
        memory.mentioned = true
        host.card(session, mentionText(decision.result), 'AIDLC could plan this request')
        return { kind: 'mentioned' }
      }
      case 'ask':
      case 'stop-campaign':
      case 'start-campaign':
        return { kind: 'none', why: 'campaign' }
      default:
        return { kind: 'none', why: decision.reasons.general }
    }
  }
}

/**
 * The general start decision for a session already under AIDLC whose run ended (S2-5): the same
 * scoring and borderline call as auto-start, as on `auto` (the person switched AIDLC on for this
 * session), so a feature request starts a new run and "thanks" does not. A message the campaign
 * track wins is left to the campaign host. Off the turn path, like the auto-start.
 */
export async function wantsRunFor(start: AutoStart, deps: AutoStartDeps, agent: AgentLike, text: string): Promise<boolean> {
  const host = deps.host
  const settings = host.settings()
  if (!settings.enabled || text.trim() === '') return false
  const session = agent.session
  const summary = await start.summaryFor(host.rootOf(session))
  const openTasks = (host.body(session)?.tasks ?? []).filter(task => task.status !== 'complete' && task.status !== 'abandoned').length
  const general = scoreGeneral(text, summary, { openTasks })
  const campaign = settings.campaignDetect ? scoreIntent(text, summary) : null
  const sessionState: DetectSessionState = {
    active: false, campaign: false, suppressed: host.liveOf(session).detect?.stopped === true,
    mentioned: { campaign: true, general: true },
  }
  const detectSettings = { autoStart: 'auto' as const, campaignDetect: settings.campaignDetect }
  let decision = decideDetection({ text, campaign, general, settings: detectSettings, session: sessionState })
  if (decision.action === 'ask') {
    if (!decision.tracks.includes('general')) return false
    start.borderlineCalls += 1
    const answer = await askBorderline(deps.ask, agent, buildBorderlinePrompt(text, summary))
    const verdict: BorderlineParse = answer === null ? { ok: false, reason: 'the call failed' } : parseBorderlineAnswer(answer)
    decision = decideDetection({ text, campaign, general, settings: detectSettings, session: sessionState, verdict })
  }
  return decision.action === 'enter' && decision.track === 'general'
}

/** One plain sentence for the activation card from the strongest signals. */
function reasonOf(result: IntentResult): string {
  const top = [...result.signals].filter(signal => signal.points > 0).sort((a, b) => b.points - a.points)[0]
  return top === undefined ? 'The request needs a plan' : top.text.replace(/\.$/u, '')
}

/** The person's message text of a `user/message` event, or null for any other source (#6450). */
export function personText(data: unknown): string | null {
  if (typeof data !== 'object' || data === null) return null
  const source = (data as { source?: { kind?: unknown } }).source
  if (source === undefined || source === null || source.kind !== 'user') return null
  const content = (data as { content?: unknown }).content
  if (!Array.isArray(content)) return null
  const out: string[] = []
  for (const block of content) if (typeof block === 'object' && block !== null && (block as { type?: unknown }).type === 'text') out.push(String((block as { text?: unknown }).text ?? ''))
  return out.join('\n')
}

export type { SessionLike }
