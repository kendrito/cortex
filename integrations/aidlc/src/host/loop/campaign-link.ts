/**
 * Where the loop and the campaign host meet outside the registries: a typed link per `AidlcHost`.
 * The second meeting point is `campaign/approval.ts` (the campaign host's decision on its own
 * design approval, which the approve route of the loop hands over). A leaf module (it imports only types), so each side can import it without an import
 * cycle (campaign/host.ts already imports loop/actions.ts and loop/ports.ts).
 *
 *   set by the campaign host
 *     doneCheck       "is this campaign done?", asked before the loop writes a `finished` run record
 *                     for a campaign run (adversarial round 4 P3R4-2, N14, N15)
 *     terms           a digest of the terms the campaign design approval covers, part of that
 *                     approval's fingerprint (A.5 item 7: changed terms retire the nonce)
 *   set by the loop
 *     personOff       whether the person switched AIDLC off for the session with `/aidlc off`
 *     startAfterStop  start the ordinary run after "stop campaign" (FINAL-DESIGN 9.8)
 *     approvalView    what the loop holds of the approvals of a session (still open for the
 *                     person, being revised from a note), for the agent tools (A12): the raw body
 *                     lists an approval for a moment after the click, and the review record keeps
 *                     REQUEST_CHANGES long after the revision turn ended
 *
 * - `registerCampaignDoneCheck(host, check)`: not done means no finished record, no goal completion
 *   and no "AIDLC run finished" line; the reminder and the Now card carry the problem. With no check
 *   registered the loop finishes as before and words its line as a closed run that waits for the
 *   campaign's own check (N14).
 * - The G-VAL waiver (N15, requests/A13.md item 25): when the only thing between the campaign and
 *   done is G-VAL, the person, and only the person, can accept the evidence from the pane. The loop
 *   shows an approval `gval-waiver:<run id>` with "Accept the evidence"; the approve route checks
 *   its nonce and fingerprint and then writes the finished run record whose note is exactly
 *   `WAIVER_NOTE`. No model tool, no message and no other record path writes that note.
 */

import type { Approval } from '../../contract/index.js'
import type { AgentLike, SessionLike } from '../internal.js'

/**
 * The exact marker of the waiver in a finished run record. Stored sessions depend on these words:
 * never reword it, add a new note instead (test/loop/notes-frozen.test.ts).
 */
export const WAIVER_NOTE = 'Evidence accepted through the kit waiver'

/** What the campaign host says about its campaign at the finish of the run. */
export type CampaignDoneVerdict =
  | { done: true }
  | {
    done: false
    /** One plain sentence: why the campaign is not done (shown on the card and in the reminder). */
    problem: string
    /** True when only G-VAL stands between the campaign and done: the person may accept the evidence. */
    waivable: boolean
  }

export type CampaignDoneCheck = (session: SessionLike, runId: string) => Promise<CampaignDoneVerdict> | CampaignDoneVerdict

/** A digest of the terms the campaign design approval of a session covers now, or null when there is none. */
export type CampaignTerms = (session: SessionLike, approvalId: string) => string | null

/** The link of one host: every member is optional, a side that is not there answers "no". */
export interface CampaignLink {
  doneCheck?: CampaignDoneCheck
  terms?: CampaignTerms
  personOff?: (session: SessionLike) => Promise<boolean>
  startAfterStop?: (agent: AgentLike, why: string) => Promise<boolean>
  approvalView?: (session: SessionLike) => LoopApprovalView | null
}

/** What the loop holds of the approvals of a session: the ones the person can still decide, and the approval ids being revised from a note. */
export interface LoopApprovalView { held: readonly Approval[]; revising: readonly string[] }

const links = new WeakMap<object, CampaignLink>()

/** The link of a host (created empty on first use). */
export function campaignLink(host: object): CampaignLink {
  let link = links.get(host)
  if (link === undefined) { link = {}; links.set(host, link) }
  return link
}

/** Set one member of a host's link; the disposer removes it only while it is still the one set. */
function setLink<K extends keyof CampaignLink>(host: object, key: K, value: NonNullable<CampaignLink[K]>): () => void {
  const link = campaignLink(host)
  link[key] = value
  return () => { if (link[key] === value) delete link[key] }
}

/** The campaign host of an `AidlcHost` judges the finish of its campaign runs; returns the disposer. */
export function registerCampaignDoneCheck(host: object, check: CampaignDoneCheck): () => void {
  return setLink(host, 'doneCheck', check)
}

/** For the loop: the registered check, or null when no campaign host registered one. */
export function campaignDoneCheck(host: object): CampaignDoneCheck | null {
  return links.get(host)?.doneCheck ?? null
}

/** The campaign host gives the digest of the terms its design approval covers; returns the disposer. */
export function registerCampaignTerms(host: object, terms: CampaignTerms): () => void {
  return setLink(host, 'terms', terms)
}

/** For the loop: that digest for a session's campaign design approval, or null (none registered, no campaign, a throw). */
export function campaignTerms(host: object, session: SessionLike, approvalId: string): string | null {
  const terms = links.get(host)?.terms
  if (terms === undefined) return null
  try { return terms(session, approvalId) } catch { return null }
}

/** The loop of a host offers its calls to the campaign host and the agent tools; returns the disposer. */
export function registerLoopLink(host: object, loop: Required<Pick<CampaignLink, 'personOff' | 'startAfterStop'>> & Pick<CampaignLink, 'approvalView'>): () => void {
  const off = [setLink(host, 'personOff', loop.personOff), setLink(host, 'startAfterStop', loop.startAfterStop)]
  if (loop.approvalView !== undefined) off.push(setLink(host, 'approvalView', loop.approvalView))
  return () => { for (const dispose of off) dispose() }
}

/**
 * For the agent tools (A12): what the loop holds of the approvals of this session. Null when no
 * loop runs, the session has no open run, or the read throws: the caller then reads the body as before.
 */
export function loopApprovalView(host: object, session: SessionLike): LoopApprovalView | null {
  const view = links.get(host)?.approvalView
  if (view === undefined) return null
  try { return view(session) } catch { return null }
}

/**
 * For the campaign host (A13): whether the person switched AIDLC off for this session with
 * `/aidlc off` (MASTER-PLAN A.8), so a campaign detection does not switch it on again either.
 * False when no loop runs.
 */
export function personTurnedOff(host: object, session: SessionLike): Promise<boolean> {
  return links.get(host)?.personOff?.(session) ?? Promise.resolve(false)
}

/**
 * For the campaign host (A13), after a person's "stop campaign" (FINAL-DESIGN 9.8, the mockup's
 * doStop): the loop starts, or adopts, its ordinary run as the person's request, so the stopped
 * campaign goes on as ordinary tasks. `why` is the note of the run record. True when a general run
 * drives now; false when no loop runs or nothing started (the caller then pauses the goal).
 */
export function startAfterCampaignStop(host: object, agent: AgentLike, why: string): Promise<boolean> {
  return links.get(host)?.startAfterStop?.(agent, why) ?? Promise.resolve(false)
}

/** Approval ids of the G-VAL waiver: this prefix, then the run (campaign) id. */
export const WAIVER_APPROVAL_PREFIX = 'gval-waiver:'

/** The waiver approval id of a run. */
export const waiverApprovalId = (runId: string): string => `${WAIVER_APPROVAL_PREFIX}${runId}`.slice(0, 200)

/** Is this approval the G-VAL waiver (by its id)? */
export const isWaiverApproval = (approval: { id: string }): boolean => approval.id.startsWith(WAIVER_APPROVAL_PREFIX)
