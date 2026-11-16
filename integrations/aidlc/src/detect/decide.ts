/**
 * What to do with one message (MASTER-PLAN A.8, B.1, G): the decision table over the two scores,
 * the `autoStart` and `campaignDetect` settings, the session's state and, when it was made, the
 * borderline call's answer. Pure; the host acts on the result and keeps the session state.
 *
 * | Score | `auto` (or a session already under AIDLC, for campaigns) | `suggest` | `off` |
 * |---|---|---|---|
 * | 0.70 or more | enter | mention once | nothing |
 * | 0.45 to 0.70 | ask the model; enter if it agrees, else mention once | mention once | nothing |
 * | under 0.45 | nothing | nothing | nothing |
 *
 * Campaigns also need `campaignDetect`, no campaign already running, and no suppression (a stopped
 * campaign stays stopped for the session unless the message lifts it, `phrases.ts`). General
 * auto-start applies only to a session that is not under AIDLC yet. When both tracks have an
 * outcome the stronger wins: enter over ask over mention, campaign over general on a tie.
 *
 * Typed phrases come first, whatever the settings say, but only inside a session where detection
 * already acted (MASTER-PLAN G):
 *
 * | Phrase | Session state | Decision |
 * |---|---|---|
 * | "stop campaign" | a campaign is running (`campaign`) | `stop-campaign` |
 * | "start campaign" | stopped (`suppressed`) or a campaign was mentioned (`mentioned.campaign`) | `start-campaign` |
 * | either | anything else | no phrase: the message is scored like any other |
 */

import { borderlineEnters } from './borderline.js'
import type { BorderlineParse } from './borderline.js'
import { liftsSuppression, parseCampaignPhrase } from './phrases.js'
import { BORDERLINE_POINTS, ENTER_POINTS } from './score.js'
import type { IntentResult, Signal } from './score.js'

export type AutoStart = 'auto' | 'suggest' | 'off'
export type Track = 'campaign' | 'general'
export type Band = 'enter' | 'borderline' | 'below'

export interface DetectSettings {
  autoStart: AutoStart
  campaignDetect: boolean
}

const DEFAULT_DETECT_SETTINGS: DetectSettings = { autoStart: 'auto', campaignDetect: true }

export interface DetectSessionState {
  /** The session already runs under AIDLC (manually or by an earlier auto-start). */
  active: boolean
  /** A campaign is already running in this session. */
  campaign: boolean
  /** The person stopped a campaign in this session; re-detection is suppressed. */
  suppressed: boolean
  /** A mention was already made in this session, per track (at most one each). */
  mentioned: { campaign: boolean; general: boolean }
}

export const FRESH_SESSION: DetectSessionState = { active: false, campaign: false, suppressed: false, mentioned: { campaign: false, general: false } }

export type NoneReason = 'below' | 'off' | 'suppressed' | 'mentioned' | 'disabled' | 'already' | 'declined'

export type DetectDecision =
  | { action: 'stop-campaign' }
  | { action: 'start-campaign' }
  | { action: 'enter'; track: Track; result: IntentResult; by: 'score' | 'model'; activate: boolean; unsuppress: boolean }
  | { action: 'ask'; tracks: Track[]; result: IntentResult; unsuppress: boolean }
  | { action: 'mention'; track: Track; result: IntentResult; unsuppress: boolean }
  | { action: 'none'; reasons: { campaign: NoneReason; general: NoneReason } }

export interface DecideInput {
  text: string
  /** `scoreIntent` result, or null when campaign scoring was skipped. */
  campaign: IntentResult | null
  /** `scoreGeneral` result, or null when it was skipped. */
  general: IntentResult | null
  settings?: DetectSettings
  session?: DetectSessionState
  /** The borderline call's parsed answer for this message, once it was made (a failed call is `{ ok: false }`). */
  verdict?: BorderlineParse | null
}

export function bandOf(points: number): Band {
  if (points >= ENTER_POINTS) return 'enter'
  if (points >= BORDERLINE_POINTS) return 'borderline'
  return 'below'
}

type Outcome =
  | { kind: 'enter'; by: 'score' | 'model'; result: IntentResult }
  | { kind: 'ask'; result: IntentResult }
  | { kind: 'mention'; result: IntentResult }
  | { kind: 'none'; reason: NoneReason }

const RANK: Record<Outcome['kind'], number> = { enter: 3, ask: 2, mention: 1, none: 0 }

function trackOutcome(track: Track, result: IntentResult | null, policy: AutoStart, mentioned: boolean, verdict: BorderlineParse | null | undefined): Outcome {
  if (!result) return { kind: 'none', reason: 'below' }
  if (policy === 'off') return { kind: 'none', reason: 'off' }
  const band = bandOf(result.points)
  if (band === 'below') return { kind: 'none', reason: 'below' }
  if (policy === 'suggest') return mentioned ? { kind: 'none', reason: 'mentioned' } : { kind: 'mention', result }
  if (band === 'enter') return { kind: 'enter', by: 'score', result }
  if (verdict === undefined || verdict === null) return { kind: 'ask', result }
  if (borderlineEnters(verdict, track)) return { kind: 'enter', by: 'model', result: withVerdict(result, verdict, track) }
  return mentioned ? { kind: 'none', reason: 'declined' } : { kind: 'mention', result }
}

/** Decides what one message does. */
export function decideDetection(input: DecideInput): DetectDecision {
  const settings = input.settings ?? DEFAULT_DETECT_SETTINGS
  const session = input.session ?? FRESH_SESSION
  // Typed phrases act only where detection already acted in this session (MASTER-PLAN G); elsewhere
  // "Exit campaign and return to the menu" is ordinary project talk and is scored like any message.
  const phrase = parseCampaignPhrase(input.text)
  if (phrase === 'stop' && session.campaign) return { action: 'stop-campaign' }
  if (phrase === 'start' && (session.suppressed || session.mentioned.campaign)) return { action: 'start-campaign' }

  let campaign: Outcome
  let unsuppress = false
  if (!settings.campaignDetect) campaign = { kind: 'none', reason: 'disabled' }
  else if (session.campaign) campaign = { kind: 'none', reason: 'already' }
  else if (session.suppressed && !liftsSuppression(input.text)) campaign = { kind: 'none', reason: 'suppressed' }
  else {
    unsuppress = session.suppressed
    const policy: AutoStart = session.active ? 'auto' : settings.autoStart
    campaign = trackOutcome('campaign', input.campaign, policy, session.mentioned.campaign, input.verdict)
  }
  const general: Outcome = session.active
    ? { kind: 'none', reason: 'already' }
    : trackOutcome('general', input.general, settings.autoStart, session.mentioned.general, input.verdict)

  const best = RANK[general.kind] > RANK[campaign.kind] ? 'general' : 'campaign'
  const chosen = best === 'general' ? general : campaign
  const track: Track = best
  switch (chosen.kind) {
    case 'enter':
      return { action: 'enter', track, result: chosen.result, by: chosen.by, activate: !session.active, unsuppress: track === 'campaign' && unsuppress }
    case 'ask': {
      // One call answers both tracks: ask once with every track that is waiting on it.
      const tracks: Track[] = []
      if (campaign.kind === 'ask') tracks.push('campaign')
      if (general.kind === 'ask') tracks.push('general')
      return { action: 'ask', tracks, result: chosen.result, unsuppress: track === 'campaign' && unsuppress }
    }
    case 'mention':
      return { action: 'mention', track, result: chosen.result, unsuppress: track === 'campaign' && unsuppress }
    default:
      return {
        action: 'none',
        reasons: { campaign: campaign.kind === 'none' ? campaign.reason : 'below', general: general.kind === 'none' ? general.reason : 'below' },
      }
  }
}

/** A borderline result the model confirmed: its pair fills in a missing one, and "Why" says so. */
function withVerdict(result: IntentResult, verdict: BorderlineParse, track: Track): IntentResult {
  if (!verdict.ok) return result
  const { intent, source, target, scope } = verdict.verdict
  const signal: Signal = { id: 'model-agreed', points: 0, text: track === 'campaign' ? `A quick check of the request agreed it is a ${intent === 'refactor' ? 'refactor' : 'translation'} at ${scope} scope.` : 'A quick check of the request agreed it needs a plan.' }
  const kind = track === 'campaign' ? (intent === 'refactor' ? 'refactor' : intent === 'translation' ? 'translation' : result.kind) : result.kind
  const pair = result.pair ?? (track === 'campaign' && kind === 'translation' && source && target ? { from: source.slice(0, 40), to: target.slice(0, 40) } : null)
  return { ...result, kind, pair, scope: scope === 'unit' ? result.scope : scope, signals: [...result.signals, signal] }
}
