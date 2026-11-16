/**
 * The campaign's own design approval (L5, MASTER-PLAN B.4 network consent, A.8b "stays on in every
 * preset"): the approval the campaign host raises once the design is drafted, whatever the kit
 * preset is and whether or not a kit task exists for it. It is an ordinary `Approval` of the body
 * (kind `design`, gate `design`, no kit task, `run` the campaign id), so the pane shows the Approve
 * and Request changes buttons and the loop holds the goal for it like any human gate.
 *
 * The kit knows nothing of this approval, so the pane's approve and request-changes routes (A11)
 * hand it to the campaign host through `campaignApprovalHandler` instead of asking the kit. The
 * host registers its handler per `AidlcHost`; nothing here is reachable by a model tool.
 */

import type { Approval } from '../../contract/index.js'
import type { AgentLike } from '../internal.js'

/** Approval ids of campaign design approvals: this prefix, then the campaign id. */
export const CAMPAIGN_APPROVAL_PREFIX = 'campaign-design:'

/** The id of a campaign's design approval. */
export const campaignApprovalId = (campaignId: string): string => `${CAMPAIGN_APPROVAL_PREFIX}${campaignId}`

/** Is this approval a campaign design approval (by its id)? */
export const isCampaignApproval = (approval: { id: string }): boolean => approval.id.startsWith(CAMPAIGN_APPROVAL_PREFIX)

/** The campaign's design approval as the body carries it (the core fills the nonce). */
export function campaignApproval(campaignId: string): Approval {
  return { id: campaignApprovalId(campaignId), nonce: '', kind: 'design', task: null, gate: 'design', run: campaignId, node: null, question: null, options: [], command: null }
}

/** What the person decided on the campaign design. */
export interface CampaignDecision {
  /** True: changes are requested (the note says which); false: approved. */
  changes: boolean
  /** The person's note (required for changes). */
  note: string
  /** "offline only" keeps every campaign build offline (B.4); anything else leaves the choice as it is. */
  choice?: string | null
  /** How the decision reached the host. */
  by: 'pane' | 'chat'
}

export type CampaignDecisionResult = { ok: true } | { ok: false; status: number; code: string; message: string }

export type CampaignApprovalHandler = (agent: AgentLike, approvalId: string, decision: CampaignDecision) => Promise<CampaignDecisionResult>

const handlers = new WeakMap<object, CampaignApprovalHandler>()

/** The campaign host of an `AidlcHost` takes the decisions on its design approvals; returns the disposer. */
export function registerCampaignApprovals(host: object, handler: CampaignApprovalHandler): () => void {
  handlers.set(host, handler)
  return () => { if (handlers.get(host) === handler) handlers.delete(host) }
}

const viewLookups = new WeakMap<object, (sessionId: string) => boolean>()

/** The campaign host of an `AidlcHost` says which sessions only show a campaign (R3-3); returns the disposer. */
export function registerCampaignViews(host: object, lookup: (sessionId: string) => boolean): () => void {
  viewLookups.set(host, lookup)
  return () => { if (viewLookups.get(host) === lookup) viewLookups.delete(host) }
}

/**
 * For the loop (A11): does this session only show a campaign that another session or window drives
 * (a fork, a second session, a second window)? Such a session drives nothing of the campaign: the
 * loop refuses campaign work there (no integration rounds, no close-out), and the campaign guard
 * denies its writes into the campaign's target files. False when no campaign host is registered.
 */
export function isCampaignView(host: object, session: { id: string }): boolean {
  try { return viewLookups.get(host)?.(session.id) === true } catch { return false }
}

/**
 * For the approve and request-changes routes (A11): the handler of a campaign design approval, or
 * null when the approval is not one (the kit path applies) or no campaign host is registered.
 */
export function campaignApprovalHandler(host: object, approval: { id: string }): CampaignApprovalHandler | null {
  if (!isCampaignApproval(approval)) return null
  return handlers.get(host) ?? null
}
