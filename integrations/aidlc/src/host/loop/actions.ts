/**
 * The loop's action routes and command verbs (MASTER-PLAN A.5 items 5 and 7, A.8b; E.5 "routes:
 * approve, request-changes, run/resume, kit/retry, setup", plus the per-repo settings save).
 *
 *   POST /api/aidlc/approve          { session, approval, nonce, choice? }
 *   POST /api/aidlc/request-changes  { session, approval, nonce, note }
 *   POST /api/aidlc/run/resume       { session, continue, raiseLimit, continuation }
 *   POST /api/aidlc/kit/retry        { session }
 *   POST /api/aidlc/setup            { session, approval, nonce, config? }
 *   POST /api/aidlc/config           { session, nonce, hash, values }   (nonce and hash from GET /api/aidlc/config)
 *   /aidlc resume, /aidlc pause
 *
 * Every POST answers `ActionResult` (`{ ok: true, rev }` or `{ ok: false, code, message }`). What
 * protects them, on top of the server's Host/Origin fence and the session cookie (A.5 item 7):
 *   - same origin only (an `Origin` of another site, `null`, or `Sec-Fetch-Site: cross-site` is
 *     refused) and a JSON body (a plain form post cannot set that content type);
 *   - verdicts never come from the client: an approval names an open approval and its one-time
 *     nonce (host memory only, rotated on use, retired when the approval's inputs change); the host
 *     re-reads the kit's state, checks the approval is still open with the same inputs, and runs the
 *     kit's own human command. "Use" is the moment the route goes on to record the decision: a click
 *     the route refuses before that (L6-aw1) leaves the nonce and the card as they are, and the
 *     card says why;
 *   - a decision the kit recorded takes its approval off the pane at once (the body lists it until
 *     the kit is read again): a second click on it is answered ok and writes nothing. A design the
 *     person sent back with a note is not on offer while the note is applied (409 `revising`);
 *   - three traces per approval: a transcript card, the kit's record, a `run` record; the campaign's
 *     own design approval (`campaign-design:<id>`, no kit task) goes to the campaign host instead,
 *     which writes its card and its run record with the approved terms;
 *   - no model tool reaches any of this (the loop registers no tool; its guard rule denies agent
 *     calls to these paths, guards.ts).
 */

import { join } from 'node:path'
import { ACTION_ROUTE_NAMES, apiPath, NO_SESSION_CODE } from '../../contract/index.js'
import type { Approval } from '../../contract/index.js'
import { neutralize, readResume } from '../../snapshot/index.js'
import { configNonceId, hostConfigDeps, localDay, matchPreset, mergeValues, newRepoValues, NO_WORKFLOWS, PRESET_LABELS, profileUnavailable, readValuesInput, saveRepoConfig, setupProfile } from '../config.js'
import type { ConfigDeps, RepoConfigValues } from '../config.js'
import type { AgentLike, AidlcHost, Any, CommandResult, RouteRequest, SessionLike } from '../internal.js'
import type { Registries } from '../registries.js'
import { approvalProblem, CAMPAIGN_VIEW_RESUME, KIT_DOWN_REFUSAL, NOTE_NOT_SENT, personPauseCard, REVISING_REFUSAL, rosterPath, TRANSCRIPT } from './cards.js'
import { GATE_BLOCK, isRunGoal, PERSON_RAISE, RAISE_STEP, roundCap } from './goal.js'
import { changesKey, OPEN_RUN, PERSON_NOTE, setupApprovalId } from './loop.js'
import type { LoopHost } from './loop.js'
import { approvalTraceNote, clip, RUN_CODE } from './ports.js'
import { kitWaitSuffix, openInKit } from './state.js'
import type { KitWait } from './state.js'
import { campaignApprovalHandler, isCampaignApproval } from '../campaign/approval.js'
import { isWaiverApproval } from './campaign-link.js'
import { DESIGN_GATE_MESSAGE, engineOwned } from '../campaign/goal.js'

/**
 * The paths of the loop's action routes, from the contract's one table of action route names (the
 * client builds its URLs from the same table, and the guard rule its pattern: guards.ts). The
 * campaign host registers `campaign/stop`.
 */
export const ACTION_PATHS = {
  approve: apiPath(ACTION_ROUTE_NAMES.approve),
  requestChanges: apiPath(ACTION_ROUTE_NAMES.requestChanges),
  resume: apiPath(ACTION_ROUTE_NAMES.resume),
  retryKit: apiPath(ACTION_ROUTE_NAMES.retryKit),
  setup: apiPath(ACTION_ROUTE_NAMES.setup),
  config: apiPath(ACTION_ROUTE_NAMES.config),
} as const

export const NOTE_MAX = 2000

type Refusal = { status: number; code: string; message: string }
const refuse = (status: number, code: string, message: string): Refusal => ({ status, code, message })

export interface ActionDeps {
  /** The per-repo settings' kit and file system (A10 `config.ts`); default: the core's own. */
  configDeps?: () => ConfigDeps
  /** The settings save (A10 `saveRepoConfig`); the suites pass a recorder. */
  save?: typeof saveRepoConfig
}

/**
 * The request fence every action route shares: same origin, JSON, a live root session.
 * The core's dispatcher already refuses a foreign Origin; this repeats it so the rule holds
 * whoever mounts the handler, and adds the Sec-Fetch-Site and content-type checks.
 */
export function fence(request: RouteRequest): Refusal | AgentLike {
  if (request.method !== 'POST') return refuse(405, 'method', 'Use POST.')
  const headers = request.request.headers
  const type = headers.get('content-type') ?? ''
  if (!/^application\/json\b/iu.test(type.trim())) return refuse(415, 'content-type', 'Send the action as JSON.')
  const site = headers.get('sec-fetch-site')
  if (site !== null && site !== 'same-origin' && site !== 'none') return refuse(403, 'origin', 'Cross-origin requests are refused.')
  const origin = headers.get('origin')
  if (origin !== null && origin !== '') {
    let host: string | null = null
    try { host = origin === 'null' ? null : new URL(origin).host } catch { host = null }
    if (host === null || host !== (headers.get('host') ?? request.url.host)) return refuse(403, 'origin', 'Cross-origin requests are refused.')
  }
  const agent = request.agent
  if (agent === undefined) return refuse(404, NO_SESSION_CODE, 'That session is not open.')
  return agent
}

/** Is the approval still open in the kit's freshly read `resume --json`? (state.ts, shared with the outside-the-pane check) */
export { openInKit }

/**
 * Does a parsed `aidlc/team.json` name someone who may approve a design? The kit rule
 * (`kit/aidlc/cli/commands/review/identity.py` `_roster`, `tech_leads`, `_is_tech_lead`): the file
 * is a bare list or `{ members: [...] }`, a lead is any member whose role text contains "lead" in
 * any case ("tech-lead", "Tech Lead"), and a member is known by an email, a github login or a name.
 */
export function rosterHasLead(parsed: unknown): boolean {
  const members: unknown = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) && 'members' in parsed ? (parsed as { members: unknown }).members : parsed
  if (!Array.isArray(members)) return false
  return members.some(member => {
    if (member === null || typeof member !== 'object' || Array.isArray(member)) return false
    const entry = member as { role?: unknown; email?: unknown; github?: unknown; name?: unknown }
    if (entry.role === undefined || entry.role === null || !String(entry.role).toLowerCase().includes('lead')) return false
    return [entry.email, entry.github, entry.name].some(value => typeof value === 'string' && value.trim() !== '')
  })
}

/** The setup card sentence when the roster names no lead: what to do, with no guess at the cause. */
export const noLeadNote = (folder = 'aidlc'): string => ` No tech-lead is listed in ${rosterPath(folder)} yet, so a design approval cannot be recorded: add your git email (git config user.email) there with the role tech-lead.`

/** "Light: minimal profile, assisted mode" for the setup card's transcript line. */
export function presetLabel(values: RepoConfigValues): string {
  const match = matchPreset(values)
  const label = match.preset === 'custom' ? 'Custom' : PRESET_LABELS[match.base]
  return `${label}: ${values.profile} profile, ${values.mode} mode`
}

export class LoopActions {
  constructor(private readonly loop: LoopHost, private readonly deps: ActionDeps = {}) {}

  private get host(): AidlcHost { return this.loop.host }

  private configDeps(): ConfigDeps {
    if (this.deps.configDeps !== undefined) return this.deps.configDeps()
    return this.host.configDeps?.() ?? hostConfigDeps(this.host)
  }

  private fail(refusal: Refusal): Response {
    return this.host.json(refusal.status, { ok: false, code: refusal.code, message: refusal.message })
  }

  private done(session: SessionLike): Response {
    const rev = this.host.body(session)?.rev ?? this.host.liveOf(session).rev
    return this.host.json(200, { ok: true, rev })
  }

  register(registries: Registries): (() => void)[] {
    const route = (path: string, handler: (agent: AgentLike, request: RouteRequest) => Promise<Response>) =>
      registries.registerRoute('POST', path, async request => {
        const fenced = fence(request)
        if (!('id' in fenced)) return this.fail(fenced)
        return handler(fenced, request)
      })
    return [
      route(ACTION_PATHS.approve, (agent, request) => this.approve(agent, request.body, false)),
      route(ACTION_PATHS.requestChanges, (agent, request) => this.approve(agent, request.body, true)),
      route(ACTION_PATHS.resume, async (agent, request) => {
        const body = request.body
        const continuation = typeof body.continuation === 'number' && Number.isSafeInteger(body.continuation) ? body.continuation : null
        const result = await this.resume(agent, { continue: body.continue === true, raiseLimit: body.raiseLimit === true, continuation }, 'pane')
        return 'ok' in result ? this.done(agent.session) : this.fail(result)
      }),
      route(ACTION_PATHS.retryKit, async agent => {
        if (this.host.isChild(agent.session)) return this.fail(refuse(400, 'child', 'Retry the kit from the main session.'))
        await this.host.retryKit(this.host.rootOf(agent.session))
        return this.done(agent.session)
      }),
      route(ACTION_PATHS.setup, (agent, request) => this.setup(agent, request.body)),
      route(ACTION_PATHS.config, (agent, request) => this.saveConfig(agent, request.body)),
      registries.registerVerb({ verb: 'resume', hint: 'resume', handler: async ({ agent }) => this.verbResume(agent) }),
      registries.registerVerb({ verb: 'pause', hint: 'pause', handler: ({ agent }) => this.pause(agent) }),
    ]
  }

  // ---- approve and request changes ------------------------------------------------------------

  /**
   * Check the setup consent's one-time nonce; it is rotated at once, so a replay or a double submit
   * fails (the approve routes use `check` and `take`). Nonces are kept per workspace and approval id (R2-5: `design:2` in one project never
   * touches `design:2` in another); every other session on the workspace is rebuilt with the new
   * one (S2-9), and the calling session is refreshed by its route.
   */
  private spend(session: SessionLike, body: Record<string, unknown>): Refusal | string {
    const checked = this.check(session, body)
    if (!('id' in checked)) return checked
    return this.take(session, checked.id, checked.nonce) ?? checked.id
  }

  /**
   * The first half of `spend` for the approve routes: is the named approval's nonce the current one?
   * Nothing is rotated here. A click that is refused before anything is recorded (the approval is
   * not open any more, the campaign host says no, the kit cannot be read) keeps its nonce, so the
   * card the person looks at stays as it is and is not rebuilt for every click (L6-aw1: about 110
   * refused clicks rebuilt the root and wrote 365 ticks). `take` is the second half.
   */
  private check(session: SessionLike, body: Record<string, unknown>): Refusal | { id: string; nonce: string } {
    const id = body.approval
    const nonce = body.nonce
    if (typeof id !== 'string' || id === '' || id.length > 200) return refuse(400, 'no-approval', 'Name the approval.')
    if (typeof nonce !== 'string' || nonce === '') return refuse(400, 'no-nonce', 'The approval token is missing. Read the pane again and retry.')
    const root = this.host.rootOf(session)
    if (!this.host.nonces.verify(id, nonce, root)) {
      const retired = this.loop.rootMemory(root).retired.get(id)
      return retired?.has(nonce) === true
        ? refuse(409, 'changed', 'What this approval covers changed since it was shown. Look at it again before approving.')
        : refuse(403, 'bad-nonce', 'This approval was already used or is no longer open.')
    }
    return { id, nonce }
  }

  /**
   * Use the nonce: called with no await between it and the call that records the decision. The nonce
   * is verified again (a double submit passed `check` twice; only the first one gets here with the
   * current nonce) and rotated at once; every other session on the workspace is rebuilt with the new
   * one (S2-9), the calling session by its route.
   */
  private take(session: SessionLike, id: string, nonce: string): Refusal | null {
    const root = this.host.rootOf(session)
    if (!this.host.nonces.verify(id, nonce, root)) return refuse(403, 'bad-nonce', 'This approval was already used or is no longer open.')
    this.host.nonces.rotate(id, root)
    this.loop.rebuildRoot(root, session.id)
    return null
  }

  /**
   * A click the route refused with nothing recorded and the nonce unused: the reason goes on the
   * approval's card (as a kit refusal does). The card is rebuilt only when what it says changes, so
   * the same refusal again writes nothing (no tick, no new card time).
   */
  private refused(session: SessionLike, id: string, refusal: Refusal, changes: boolean): Response {
    const memory = this.loop.memoryOf(session.id)
    const shown = memory.approveFailed
    if (shown === null || shown.id !== id || shown.problem !== refusal.message || shown.changes !== changes) {
      memory.approveFailed = { id, problem: refusal.message, changes }
      this.host.rebuild(session)
    }
    return this.fail(refusal)
  }

  /** Is `id` an open approval the kit must record while the kit of this session's workspace is not ok? */
  private kitDown(session: SessionLike, id: string): boolean {
    const body = this.host.body(session)
    if (body === null || body.kit.ok) return false
    const approval = body.approvals.find(entry => entry.id === id)
    if (approval === undefined || isCampaignApproval(approval) || isWaiverApproval(approval)) return false
    return approval.kind !== 'setup' && !(approval.kind === 'question' && approval.run === null)
  }

  async approve(agent: AgentLike, body: Record<string, unknown>, changes: boolean): Promise<Response> {
    const host = this.host
    const session = agent.session
    if (host.isChild(session)) return this.fail(refuse(400, 'child', 'Approvals are made in the main session.'))
    const note = typeof body.note === 'string' ? body.note.trim() : ''
    if (changes && note === '') return this.fail(refuse(400, 'no-note', 'Write what should change.'))
    if (note.length > NOTE_MAX) return this.fail(refuse(400, 'note-too-long', `Keep the note under ${String(NOTE_MAX)} characters.`))
    const named = typeof body.approval === 'string' ? body.approval : ''
    // The kit recorded this approval a moment ago and the body has not dropped it yet (H2-13): a
    // second click on the same card is the same decision. Nothing is written twice.
    if (!changes && named !== '' && this.loop.isDecided(session.id, named)) return this.done(session)
    // The kit is not working (not found, Python missing or too old, stopped responding; L4-aw1 fix 4):
    // an approval the kit records is off until it is back. Asked before the nonce, which stays as it
    // is, so the same card takes the click once the kit answers again. The campaign design approval
    // and the waiver are decided by the host with no kit call and stay open; the setup card and a
    // question answered in the chat keep their own answers below.
    if (named !== '' && this.kitDown(session, named)) return this.fail(refuse(409, 'kit-down', KIT_DOWN_REFUSAL))
    // The design is being revised from the person's note (H2-03): nothing to approve yet.
    if (named !== '' && this.loop.isRevising(session.id, named)) return this.fail(refuse(409, 'revising', REVISING_REFUSAL))
    const checked = this.check(session, body)
    if (!('id' in checked)) return this.fail(checked)
    const { id, nonce } = checked
    const memory = this.loop.memoryOf(session.id)
    const shared = this.loop.rootMemory(host.rootOf(session))
    this.loop.clearOutside(session)
    const shown = memory.fingerprints.get(id)
    // Verdicts come from the kit, never from the client: read its state again first.
    await host.refresh(session)
    const current = host.body(session)
    const approval = current?.approvals.find(entry => entry.id === id)
    if (approval === undefined) return this.fail(refuse(409, 'closed', 'This approval is no longer open.'))
    if (shown !== undefined && this.loop.fingerprint(session, approval, current) !== shown) {
      // The nonce the person held is retired (a later click with it is answered "changed") and every
      // session on the workspace gets the new one. Once per change, never once per click.
      const changedRoot = host.rootOf(session)
      shared.retire(id, nonce)
      if (host.nonces.verify(id, nonce, changedRoot)) host.nonces.rotate(id, changedRoot)
      this.loop.rebuildRoot(changedRoot)
      return this.fail(refuse(409, 'changed', 'What this approval covers changed since it was shown. Look at it again before approving.'))
    }
    // The campaign's own design approval (requests/A13.md item 35; adv round 3 R3-3, P3R3-2): the kit
    // knows nothing of it, so the campaign host takes the decision. It writes the transcript card and
    // the run record (the approval note with the terms, or the note of the changes), lifts its own
    // gate and, for changes, sends the note to the orchestrator as the person's message. No kit call,
    // no "Design for Task" trace and no second steer here.
    if (isCampaignApproval(approval)) return this.campaignDecision(agent, approval, nonce, { changes, note, choice: typeof body.choice === 'string' ? body.choice : null })
    // The G-VAL waiver (N15): the loop's own approval, no kit call.
    if (isWaiverApproval(approval)) return this.waiverDecision(agent, approval, nonce, changes)
    if (approval.kind === 'setup') return this.fail(refuse(400, 'use-setup', 'Set up AIDLC with the setup button.'))
    if (approval.kind === 'question' && approval.run === null) return this.fail(refuse(409, 'answer-in-chat', 'Answer the question in the chat.'))
    if (changes && approval.kind !== 'design') return this.fail(refuse(400, 'unsupported', 'Changes can be requested for a design approval only; write them in the chat.'))
    const root = host.rootOf(session)
    // The kit's own state, read now (not the cached results the body was built from): the approval must still be open there.
    const fresh = await host.kit(root, { kind: 'resume' }, { share: 'fresh' })
    const resume = fresh.ok ? readResume(fresh.json) : null
    if (resume === null) {
      // Nothing was recorded and the nonce is unused: the card says why, once.
      return this.refused(session, id, refuse(502, 'kit', `The kit state could not be read: ${fresh.ok ? 'unreadable output' : neutralize(fresh.reason.message)}`), changes)
    }
    // The pane still shows it and the kit, read now, does not: the card says so until the next body
    // (which drops the approval and its nonce, `trackApprovals`). No nonce is dropped and no root is
    // rebuilt here: a click on a card that stays must not rebuild it every time (L6-aw1).
    if (!openInKit(approval, resume)) return this.refused(session, id, refuse(409, 'closed', 'This approval is no longer open.'), changes)
    // The record the kit is about to write is the host's own, not an approval made outside the pane
    // (P1-2). A request for changes leaves its own trace, never the trace of an approval (adv 1 r2
    // R2-2): an approval that appears after it was made by nobody in the pane.
    const traces = changes ? [changesKey(id)] : approval.kind === 'design' && approval.task !== null ? [id, `design:${String(approval.task)}`] : [id]
    let outcome
    if (approval.kind === 'design') {
      if (approval.task === null) return this.fail(refuse(409, 'closed', 'This approval names no task.'))
      const used = this.take(session, id, nonce)
      if (used !== null) return this.fail(used)
      this.loop.recordByPane(root, traces)
      outcome = await host.kit(root, { kind: 'review-approve', task: approval.task, gate: 'design', verdict: changes ? 'REQUEST_CHANGES' : 'APPROVE', ...note === '' ? {} : { note } })
    } else if (approval.kind === 'checkpoint') {
      if (approval.run === null || approval.node === null) return this.fail(refuse(409, 'closed', 'This checkpoint names no run.'))
      const used = this.take(session, id, nonce)
      if (used !== null) return this.fail(used)
      this.loop.recordByPane(root, traces)
      outcome = await host.kit(root, { kind: 'run-approve', run: approval.run, node: approval.node })
    } else {
      const choice = typeof body.choice === 'string' ? body.choice.trim() : ''
      if (choice === '') return this.fail(refuse(400, 'no-choice', 'Answer the question in the chat, or pick an answer.'))
      const used = this.take(session, id, nonce)
      if (used !== null) return this.fail(used)
      this.loop.recordByPane(root, traces)
      outcome = await host.kit(root, { kind: 'run-answer', run: approval.run!, ...approval.node === null ? {} : { node: approval.node }, choice: clip(choice, NOTE_MAX) })
    }
    if (!outcome.ok) {
      this.loop.forgetPane(root, traces)
      // The person sees why on the card itself, in plain words, with its new nonce (L6-av1: a 502 and no reason).
      const problem = approvalProblem(neutralize(outcome.reason.message), changes, host.files(session)?.aidlcRoot ?? 'aidlc')
      memory.approveFailed = { id, problem, changes }
      host.rebuild(session)
      return this.fail(refuse(502, 'kit', `The kit did not record it: ${problem}`))
    }
    memory.approveFailed = null
    const now = this.loop.deps.now()
    // Three traces a person sees: this card, the kit's record (under the person's git identity) and a
    // run record. With no run record yet (an approval right after activation, a session switched on
    // by an older build), the run starts first, so the trace has the run it belongs to (P1-4).
    host.card(session, changes ? TRANSCRIPT.changesRequested(approval, now) : TRANSCRIPT.approved(approval, now), changes ? 'Changes requested' : 'Approved from the pane')
    if (host.liveOf(session).run === null && host.isActive(session)) await this.loop.start(agent, 'An approval was made from the pane')
    const run = host.liveOf(session).run
    const what = approval.kind === 'design' ? `Design for Task ${String(approval.task)}` : approval.kind === 'checkpoint' ? `Checkpoint ${approval.node ?? ''}` : `Question ${approval.node ?? ''}`
    if (run !== null) host.append(session, 'plugin:aidlc/run', { id: run.id, kind: run.kind, state: run.state, phase: run.phase, goal: this.loop.goal.view(agent)?.id ?? null, note: approvalTraceNote(what, changes), code: RUN_CODE.trace })
    else host.logger.warn(`loop: no run record for the approval of ${what}: the session has no run`)
    host.nonces.drop(id, root)
    memory.fingerprints.delete(id)
    shared.retired.delete(id)
    shared.rotatedFor.delete(id)
    this.loop.rebuildRoot(root, session.id)
    if (changes) {
      // The note is the person's own words: a user message to the orchestrator (#6450).
      const message = this.loop.deps.ports.message({ kind: 'person', text: note })
      const follow = (agent as Any).followup
      const status = (agent as Any).status
      const busy = status !== undefined && status !== 'idle'
      // Until the turn that applies the note has ended, the design is being revised (H2-03, the
      // mockup's requestChanges): the working card, no approval on offer, no "end your turn" for
      // the revision, and "revised" on the card only afterwards. A follow-up waits behind a turn
      // that is running, so two turn ends pass then. The goal is not resumed: the turn the note
      // starts is the person's, and the gate is the same one when the revised design comes back.
      this.loop.noteRevising(session, approval, busy && typeof follow === 'function')
      try {
        if (typeof follow === 'function') follow.call(agent, message)
        else agent.steer(message)
      } catch (error) {
        // The kit has the request, but no turn will apply the note: the revision ends here (Approve
        // answers again, no "revising" card that nothing ends) and the card says what to do.
        this.loop.endRevisingFor(session, id)
        memory.approveFailed = { id, problem: NOTE_NOT_SENT, changes: true, recorded: true }
        host.logger.warn(`loop: the note of a request for changes could not be sent: ${clip(error instanceof Error ? error.message : String(error), 300)}`)
      }
    } else {
      // The approval stays in the body until the kit is read again: it is off the pane now (H2-13).
      this.loop.noteDecided(session, approval, current)
      // The cached planning check still says "design is not approved": it is run again now (not
      // awaited), so the first aidlc_task of the resumed round does not answer waiting_for_person.
      void Promise.resolve().then(() => host.check(root, 'planning')).catch(() => undefined)
    }
    await host.refresh(session)
    this.loop.reconcileNow(session)
    return this.done(session)
  }

  /**
   * The person accepts the campaign's evidence as it is (N15, Cortex's own step; requests/A13.md item
   * 25): nonce and fingerprint were checked by the route; the nonce is used here, then the loop
   * completes the run goal and writes the finished run record whose note is exactly `WAIVER_NOTE`.
   * Traces: the transcript card, that run record, and the pane's own trace of the click. Request
   * changes is not a waiver: the person says in the chat what to fix.
   */
  private waiverDecision(agent: AgentLike, approval: Approval, nonce: string, changes: boolean): Response {
    const host = this.host
    const session = agent.session
    const id = approval.id
    if (changes) return this.fail(refuse(400, 'unsupported', 'Say in the chat which units to fix first.'))
    if (approval.run === null || this.loop.waiverOf(this.loop.memoryOf(session.id), host.liveOf(session).run) === null) {
      return this.refused(session, id, refuse(409, 'closed', 'The campaign is no longer waiting for this decision.'), false)
    }
    const used = this.take(session, id, nonce)
    if (used !== null) return this.fail(used)
    const root = host.rootOf(session)
    this.loop.recordByPane(root, [id])
    if (!this.loop.acceptEvidence(agent, approval.run)) {
      this.loop.forgetPane(root, [id])
      return this.fail(refuse(409, 'closed', 'The campaign is no longer waiting for this decision.'))
    }
    const memory = this.loop.memoryOf(session.id)
    memory.approveFailed = null
    host.card(session, TRANSCRIPT.evidenceAccepted(this.loop.deps.now()), 'Evidence accepted')
    host.nonces.drop(id, root)
    memory.fingerprints.delete(id)
    const shared = this.loop.rootMemory(root)
    shared.retired.delete(id)
    shared.rotatedFor.delete(id)
    this.loop.rebuildRoot(root, session.id)
    return this.done(session)
  }

  /** Campaign design decisions in flight, by workspace and approval id (a double submit is refused, it waits for nobody). */
  private readonly deciding = new Set<string>()

  /**
   * Approve, or request changes for, the campaign's own design approval through the campaign host's
   * handler (`campaignApprovalHandler`). A refusal answers with the handler's status and message
   * (a view: "approve its design in the session that runs it"; a design being revised) and the card
   * says why. By the handler's contract a refusal recorded nothing, so the nonce is not used: the
   * same card, with the same nonce, takes the next click, and a refusal that repeats rebuilds
   * nothing (L6-aw1). One decision at a time per approval (`deciding`); a decision that was taken
   * closes the approval and drops its nonce, so the same click again is refused. A handler that
   * throws may have recorded a part: the nonce is used up and the card gets the new one.
   */
  private async campaignDecision(agent: AgentLike, approval: { id: string }, nonce: string, decision: { changes: boolean; note: string; choice: string | null }): Promise<Response> {
    const host = this.host
    const session = agent.session
    const id = approval.id
    const root = host.rootOf(session)
    const memory = this.loop.memoryOf(session.id)
    const shared = this.loop.rootMemory(root)
    const handler = campaignApprovalHandler(host, approval)
    if (handler === null) return this.refused(session, id, refuse(409, 'closed', 'The campaign that asked for this approval is not running in this session.'), decision.changes)
    const key = `${root}\n${id}`
    if (this.deciding.has(key)) return this.fail(refuse(409, 'busy', 'This approval is being recorded. Wait a moment.'))
    // A click that finished while this one read the state used the nonce.
    if (!host.nonces.verify(id, nonce, root)) return this.fail(refuse(403, 'bad-nonce', 'This approval was already used or is no longer open.'))
    this.deciding.add(key)
    let result: Awaited<ReturnType<typeof handler>>
    try {
      result = await handler(agent, id, { ...decision, by: 'pane' })
    } catch (error) {
      host.nonces.rotate(id, root)
      this.loop.rebuildRoot(root, session.id)
      const message = `The campaign could not record it: ${clip(neutralize(error instanceof Error ? error.message : String(error)), 300)}`
      memory.approveFailed = { id, problem: message, changes: decision.changes }
      host.rebuild(session)
      return this.fail(refuse(502, 'campaign', message))
    } finally {
      this.deciding.delete(key)
    }
    if (!result.ok) return this.refused(session, id, refuse(result.status, result.code, result.message), decision.changes)
    memory.approveFailed = null
    host.nonces.drop(id, root)
    memory.fingerprints.delete(id)
    shared.retired.delete(id)
    shared.rotatedFor.delete(id)
    this.loop.rebuildRoot(root, session.id)
    await host.refresh(session)
    this.loop.reconcileNow(session)
    return this.done(session)
  }

  // ---- resume, continue, raise the limit, pause ------------------------------------------------

  /**
   * Resume, Continue or Raise the limit. While the run waits for the kit (L4-av1) the resume takes
   * (the pause is cleared, the goal kept blocked with `aidlc-kit`), and every word about it says so:
   * the transcript card, the run record and the answer name the kit problem and Retry the kit.
   */
  async resume(agent: AgentLike, opts: { continue: boolean; raiseLimit: boolean; continuation: number | null }, by: 'pane' | 'command' | 'setup'): Promise<Refusal | { ok: true; text: string; kit: KitWait | null }> {
    const host = this.host
    const loop = this.loop
    const session = agent.session
    if (host.isChild(session)) return refuse(400, 'child', 'Resume the run from the main session.')
    if (!host.isActive(session)) return refuse(409, 'not-active', 'AIDLC is not on for this session.')
    const live = host.liveOf(session)
    const run = live.run
    if (run === null || !OPEN_RUN.has(run.state)) return refuse(409, 'no-run', 'There is no open AIDLC run in this session.')
    // A session that only shows a campaign (a fork, a second session on the run) never drives it by a
    // resume, whether or not the session that writes it is open (adv round 3 R3-3: Resume in a fork
    // of a cold original lifted the campaign's design gate in a read-only session). The campaign
    // host's "start campaign" checks who writes and takes it over.
    if (loop.campaignView(session)) return refuse(409, 'view', CAMPAIGN_VIEW_RESUME)
    // One driver per run (S2-2): a fork or a second session waits until the other one stops driving.
    if (loop.otherDriver(session, run.id)) return refuse(409, 'other-driver', 'Another open session is driving this AIDLC run. Pause it there, or let it finish, then resume here.')
    const memory = loop.memoryOf(session.id)
    if (opts.continue) {
      // The main chat's own continuation path (B24, #7358): only the failed turn it can continue now.
      const seq = loop.deps.ports.continuation(session)
      if (seq === null || (opts.continuation !== null && opts.continuation !== seq)) return refuse(409, 'not-continuable', 'The chat has no failed turn to continue any more. Use Resume.')
      try {
        await loop.deps.ports.continueSession(session)
      } catch (error) {
        return refuse(409, 'not-continuable', `The chat could not continue: ${clip(error instanceof Error ? error.message : String(error), 300)}`)
      }
    }
    // A raise made before a restart lives only in the goal's cap (the allowance is memory): the new
    // limit is the cap reached plus 256, never the setting plus 256 again (which the cap already passed).
    if (opts.raiseLimit) memory.allowance = Math.max(memory.allowance, loop.limitOf(session.id) - host.settings().maxRounds) + PERSON_RAISE
    const previous = memory.paused
    // Three more failed attempts of a gate are needed before the run pauses again, and a finished
    // plan is checked once more.
    loop.clearPause(session, memory)
    const body = host.body(session)
    // The approvals that hold this run, as the rest of the loop reads them (`holding`).
    const gateOpen = loop.holding(memory, run, body).length > 0 || memory.questions.length > 0
    let view = loop.goal.view(agent)
    if (!memory.waitingForRequest) {
      if (view === undefined || view.phase === 'complete' || !isRunGoal(view)) {
        if (view !== undefined && view.phase !== 'complete' && !isRunGoal(view)) {
          memory.paused = previous
          return refuse(409, 'foreign', 'This session already has a goal of its own. Finish or clear it first.')
        }
        const ensured = loop.ownGoal(() => loop.goal.ensure(agent, roundCap((body?.tasks ?? []).length, loop.limitOf(session.id))))
        if (!ensured.ok) { memory.paused = previous; return refuse(409, ensured.code, ensured.message) }
        view = ensured.view
      }
      // An engine hold, an open human gate and the campaign's own design gate (lifted by the campaign
      // host when the person decides, requests/A13.md item 36a) stay as they are.
      const code = view.blockedReason?.code ?? ''
      const held = view.phase === 'blocked' && (engineOwned(view) || (code === GATE_BLOCK && (gateOpen || view.blockedReason?.message === DESIGN_GATE_MESSAGE)))
      if (!held) {
        const result = loop.ownGoal(() => loop.goal.resume(agent, loop.limitOf(session.id), opts.raiseLimit ? PERSON_RAISE : RAISE_STEP))
        if (!result.ok) {
          if (result.code === 'limit') { loop.pauseForLimit(agent); return refuse(409, 'limit', result.message) }
          memory.paused = previous
          return refuse(409, result.code, result.message)
        }
      }
    }
    const now = loop.deps.now()
    // The kit wait holds the goal after the resume (the goal class keeps it blocked with
    // `aidlc-kit`): resumed, but no round runs until the kit is back.
    const kit = loop.kitProblem(session)
    const waits = kit === null ? '' : ', waiting for the AIDLC kit'
    // The running record is written even when the campaign host holds the goal (its toolchain card's
    // "Check again" is this route): the campaign host probes again on it (requests/A13.md item 5).
    host.append(session, 'plugin:aidlc/run', {
      id: run.id, kind: run.kind, state: gateOpen ? 'waiting_human' : 'running', phase: gateOpen ? loop.gatePhase(session, run, body) : loop.phaseAfterGate(session, run, body),
      goal: loop.goal.view(agent)?.id ?? null,
      note: `${opts.continue ? 'Continued after a provider error' : opts.raiseLimit ? `Round limit raised to ${String(loop.limitOf(session.id))}` : `Resumed ${by === 'pane' ? 'from the pane' : by === 'setup' ? 'after the setup' : 'with /aidlc resume'}`}${waits}`,
    })
    const said = opts.continue ? TRANSCRIPT.continued(now) : opts.raiseLimit ? TRANSCRIPT.raised(loop.limitOf(session.id), now) : TRANSCRIPT.resumed(now)
    const text = kit === null ? said : `${said.replace(/\.$/u, '')}${kitWaitSuffix(kit)}`
    if (by === 'pane') host.card(session, text, 'AIDLC run resumed')
    else if (by === 'setup') host.card(session, kit === null ? TRANSCRIPT.setupResumed(now) : `${TRANSCRIPT.setupResumed(now).replace(/\.$/u, '')}${kitWaitSuffix(kit)}`, 'AIDLC run resumed')
    loop.inject(agent, 'resume')
    await host.refresh(session)
    loop.reconcileNow(session)
    return { ok: true, text, kit }
  }

  private async verbResume(agent: AgentLike): Promise<CommandResult> {
    const result = await this.resume(agent, { continue: false, raiseLimit: false, continuation: null }, 'command')
    if (!('ok' in result)) return { kind: 'error', text: result.message }
    return { kind: 'success', text: result.kit === null ? 'AIDLC run resumed.' : `AIDLC run resumed${kitWaitSuffix(result.kit)}` }
  }

  pause(agent: AgentLike): CommandResult {
    const host = this.host
    const loop = this.loop
    const session = agent.session
    if (host.isChild(session)) return { kind: 'error', text: 'Pause the run from the main session.' }
    const live = host.liveOf(session)
    const run = live.run
    if (run === null || !OPEN_RUN.has(run.state)) return { kind: 'error', text: 'There is no open AIDLC run in this session.' }
    if (run.state === 'paused') return { kind: 'success', text: 'The AIDLC run is already paused.' }
    const memory = loop.memoryOf(session.id)
    const at = new Date(loop.deps.now()).toISOString()
    memory.outside = null
    memory.paused = { reason: 'person', at, error: null, card: personPauseCard(at) }
    // A finish waiting for the turn to end does not override the pause (resuming tries it again).
    memory.finishDeferred = null
    // An engine or toolchain hold, or a gate, stays as it is; the campaign host pauses its goal on the record (requests/A13.md item 14).
    loop.ownGoal(() => loop.goal.pause(agent))
    loop.appendRun(session, 'paused', PERSON_NOTE, undefined, undefined, RUN_CODE.person)
    host.card(session, TRANSCRIPT.paused(loop.deps.now()), 'AIDLC run paused')
    host.rebuild(session)
    return { kind: 'success', text: 'AIDLC run paused. Resume it with /aidlc resume or the pane.' }
  }

  // ---- setup (owner decision 3) and the per-repo settings (A.8b) ---------------------------------

  /**
   * The values a setup writes: the defaults for new repos (A.8 / A.8b, Light by default), or the
   * choice from the setup card (A20's snake-case `RepoConfigValues`, read by A10's `readValuesInput`)
   * over the preset of its profile with its mode. With workflows is refused. A10's one setup rule
   * (`setupProfile`, before any kit call): a "Default for new repos" the kit cannot set up on a new
   * repo (Strict: no `[[components.list]]` yet) sets up as Balanced, with the reason as `note` for
   * the transcript card, as the setup preview and `GET /api/aidlc/config` show it; a choice that
   * names such a profile is refused (`needs-components`) before the nonce is spent.
   */
  private setupValues(raw: unknown): { ok: true; values: RepoConfigValues; note: string | null } | Refusal {
    const settings = this.host.settings()
    const today = localDay(this.loop.deps.now())
    const fallback = setupProfile(settings.profile)
    if (raw === undefined || raw === null) return { ok: true, values: newRepoValues(fallback.profile, settings.mode, today), note: fallback.note }
    const input = readValuesInput(raw)
    if (!input.ok) return refuse(400, 'bad-values', `The settings are not valid: ${input.message}`)
    if (input.values.mode === 'orchestrated') return refuse(400, 'bad-values', NO_WORKFLOWS)
    const chosen = input.values.profile
    if (chosen !== undefined) {
      const why = profileUnavailable(null, chosen)
      if (why !== null) return refuse(409, 'needs-components', why)
    }
    const profile = chosen ?? fallback.profile
    const values = { ...mergeValues(newRepoValues(profile, input.values.mode ?? settings.mode, today), input.values), profile }
    return { ok: true, values, note: chosen === undefined ? fallback.note : null }
  }

  async setup(agent: AgentLike, body: Record<string, unknown>): Promise<Response> {
    const host = this.host
    const session = agent.session
    if (host.isChild(session)) return this.fail(refuse(400, 'child', 'Set up AIDLC from the main session.'))
    if (!host.isActive(session)) return this.fail(refuse(409, 'not-active', 'Turn AIDLC on for this session first.'))
    const id = setupApprovalId(session.id)
    if (body.approval !== id) return this.fail(refuse(400, 'no-approval', 'Name the open setup approval.'))
    const chosen = this.setupValues(body.config)
    if (!('ok' in chosen)) return this.fail(chosen)
    const spent = this.spend(session, body)
    if (typeof spent !== 'string') return this.fail(spent)
    await host.refresh(session)
    const before = host.body(session)
    if (before === null || before.workspace.installed) {
      host.nonces.drop(id, host.rootOf(session))
      host.rebuild(session)
      return this.fail(refuse(409, 'installed', 'AIDLC is already set up in this workspace.'))
    }
    const values = chosen.values
    const root = host.rootOf(session)
    // The settings file the setup writes is the person's (P1-2: not a change outside the pane); the
    // outside check holds until the body was read again.
    this.loop.configSaving(root, 1)
    let partial = ''
    try {
      // The person's click is the consent of owner decision 3: this is the first write into the workspace.
      const outcome = await host.kit(root, { kind: 'init', target: root, mode: values.mode, profile: values.profile })
      if (!outcome.ok) {
        // The click spent its nonce: the setup card is rebuilt with the new one, so a second click works.
        host.rebuild(session)
        return this.fail(refuse(502, 'kit', `The kit could not set up AIDLC: ${neutralize(outcome.reason.message)}`))
      }
      // Then the review keys and every other value the choice holds (only what differs from the kit's template is written).
      try {
        const saved = await (this.deps.save ?? saveRepoConfig)(this.configDeps(), root, { values })
        if (!saved.ok) partial = ` The chosen settings were not all written (${saved.message}); open the gear to set them.`
        else if (saved.notes.length > 0) partial = ` ${saved.notes.join(' ')}`
      } catch (error) {
        partial = ` The chosen settings were not all written (${neutralize(error instanceof Error ? error.message : String(error))}); open the gear to set them.`
      }
      host.nonces.drop(id, root)
    } finally {
      try { await host.refresh(session) } finally {
        this.loop.configSaved(session)
        this.loop.configSaving(root, -1)
      }
    }
    const why = chosen.note === null ? '' : ` ${chosen.note}`
    const roster = await this.rosterNote(session, root, values)
    host.card(session, `${TRANSCRIPT.setup(before.workspace.name, presetLabel(values), this.loop.deps.now())}${why}${partial}${roster}`, 'AIDLC set up')
    // A request the person made before the setup starts the run now (H2-12: the guide says the
    // setup click takes it up), instead of a run that waits for a request that was already made.
    await this.loop.start(agent, this.loop.memoryOf(session.id).requestBeforeSetup ? 'request' : 'AIDLC was set up')
    await this.resumeAfterSetup(agent)
    return this.done(session)
  }

  /**
   * A setup that asks for a design sign-off needs a tech-lead in `aidlc/team.json` (the kit's init
   * names the installing git identity; with no git email the roster is empty and the first approval
   * is refused, L6-av1). The setup says so at once. '' when the roster has one, when no design
   * sign-off was chosen, or when the file cannot be judged. The rule is the kit's own
   * (`rosterHasLead`).
   */
  private async rosterNote(session: SessionLike, root: string, values: RepoConfigValues): Promise<string> {
    if (values.design_precondition === 'off' && !values.human_required_gates.includes('design')) return ''
    try {
      const folder = this.host.files(session)?.aidlcRoot ?? 'aidlc'
      const bytes = await this.configDeps().fs.read(join(root, folder, 'team.json'))
      return bytes !== null && rosterHasLead(JSON.parse(new TextDecoder().decode(bytes))) ? '' : noLeadNote(folder)
    } catch {
      return ''
    }
  }

  /**
   * A run that started before the setup and stopped for want of it (L6-av1: a campaign whose
   * orchestrator blocked with "AIDLC is not initialized" stayed Paused after the setup until a
   * second click on Resume) goes on now: the setup click was the consent. Only a stop the run made
   * itself (the orchestrator's blocker, an error, a pause another host wrote); a pause by the
   * person, the round limit, a fork or another driver stays.
   */
  private async resumeAfterSetup(agent: AgentLike): Promise<void> {
    const session = agent.session
    const run = this.host.liveOf(session).run
    if (run === null || run.state !== 'paused') return
    const reason = this.loop.memoryOf(session.id).paused?.reason ?? null
    if (reason !== null && reason !== 'blocked' && reason !== 'error') return
    const result = await this.resume(agent, { continue: false, raiseLimit: false, continuation: null }, 'setup')
    if (!('ok' in result)) this.host.logger.warn(`loop: the run could not continue after the setup: ${result.message}`)
  }

  /**
   * `POST /api/aidlc/config` (A.8b): the nonce `GET /api/aidlc/config` handed out for this repo
   * (`configNonceId(root)`, single use, rotated at once), then A10's save with the values as the
   * client sent them (snake case) and the hash of the file bytes the person saw (a changed file is
   * refused with `config-changed`). A save that changed something leaves a transcript card with the
   * changes and the notes (the kit's migrate warnings, the .gitignore change).
   */
  async saveConfig(agent: AgentLike, body: Record<string, unknown>): Promise<Response> {
    const host = this.host
    const session = agent.session
    if (host.isChild(session)) return this.fail(refuse(400, 'child', 'Change the settings from the main session.'))
    const root = host.rootOf(session)
    const id = configNonceId(root)
    const nonce = body.nonce
    if (typeof nonce !== 'string' || nonce === '') return this.fail(refuse(400, 'no-nonce', 'The settings token is missing. Open the settings again.'))
    if (!host.nonces.verify(id, nonce, root)) return this.fail(refuse(403, 'bad-nonce', 'These settings were already saved or are out of date. Open them again.'))
    host.nonces.rotate(id, root)
    this.loop.clearOutside(session)
    // What the file says after this save (written, refused or restored) is the person's (P1-2: not a
    // change outside the pane): the outside check holds until the body was read again.
    this.loop.configSaving(root, 1)
    let saved: Awaited<ReturnType<typeof saveRepoConfig>>
    try {
      saved = await (this.deps.save ?? saveRepoConfig)(this.configDeps(), root, { values: body.values, hash: body.hash })
    } finally {
      try { await host.refresh(session) } finally {
        this.loop.configSaved(session)
        this.loop.configSaving(root, -1)
      }
    }
    if (!saved.ok) return this.fail(refuse(saved.status, saved.code, saved.message))
    if (saved.changes.length > 0) host.card(session, TRANSCRIPT.config(saved.summary, saved.notes), 'AIDLC settings changed')
    return this.done(session)
  }
}
