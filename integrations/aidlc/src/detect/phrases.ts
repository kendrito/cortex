/**
 * Typed "stop campaign" and "start campaign" (MASTER-PLAN A.8, B.1). A phrase counts when it is the
 * whole message or a clause of its own, phrased as an instruction: quoted mentions ("say 'stop
 * campaign' to ..."), negations ("don't stop the campaign"), questions about it ("what does stop
 * campaign do?") and words inside code do not count. Pure.
 */

export type CampaignPhrase = 'stop' | 'start'

const LEAD = String.raw`(?:(?:ok(?:ay)?|now|yes|please|hey|just|so|then|actually|alright|right)[\s,]+)*`
const POLITE_TAIL = String.raw`(?:[\s,]+(?:please|now|for\s+now|thanks|thank\s+you|again|mode|right\s+now))*`
const WANT = String.raw`(?:(?:i(?:\s+(?:want|would\s+like|need)|['’]d\s+like)\s+to|let['’]?s|we\s+(?:want|need)\s+to)\s+)?`
const AND_MORE = String.raw`(?:\s+(?:and|but|then|so)\b.*)?`
const KIND = String.raw`(?:(?:the|this|that|a|my|our)\s+)?(?:(?:translation|refactor(?:ing)?|code)\s+)?`
const STOP = new RegExp(String.raw`^${LEAD}${WANT}(?:(?:can|could|would|will)\s+you\s+)?(?:stop|cancel|end|abort|quit|exit|drop|halt|turn\s+off|switch\s+off|disable|undo)\s+${KIND}campaign(?:\s+mode)?${POLITE_TAIL}${AND_MORE}$|^${LEAD}${KIND}campaign\s+off${POLITE_TAIL}$|^${LEAD}no\s+campaign${POLITE_TAIL}$`, 'iu')
const START = new RegExp(String.raw`^${LEAD}${WANT}(?:(?:can|could|would|will)\s+you\s+)?(?:start|resume|restart|re-?start|re-?enable|enable|turn\s+on|switch\s+on|restore|continue|begin|run)\s+${KIND}campaign(?:\s+mode)?${POLITE_TAIL}${AND_MORE}$|^${LEAD}${KIND}campaign\s+on${POLITE_TAIL}$`, 'iu')
const QUOTED = /"[^"\n]{0,200}"|“[^”\n]{0,200}”|‘[^’\n]{0,200}’|(?<![\w])'[^'\n]{0,200}'(?![\w])|`[^`\n]{0,200}`/gu
const FENCE = /```[\s\S]*?(?:```|$)/gu
const WRAP = /^["“‘'`]+|["”’'`]+$/gu
const REQUEST_LEAD = /^(?:(?:can|could|would|will)\s+you|please)\b/iu

/** Splits a message into clauses at sentence ends, line breaks, commas and semicolons. */
function clauses(text: string): { text: string; question: boolean }[] {
  const out: { text: string; question: boolean }[] = []
  for (const part of text.split(/(?<=[.!?;])\s+|\n+|,\s*(?=\S)/u)) {
    const trimmed = part.trim()
    if (trimmed === '') continue
    const question = /\?\s*$/u.test(trimmed)
    out.push({ text: trimmed.replace(/[\s.!?;:]+$/u, '').trim(), question })
  }
  return out
}

function phraseOf(clause: string): CampaignPhrase | null {
  if (STOP.test(clause)) return 'stop'
  if (START.test(clause)) return 'start'
  return null
}

/**
 * The typed campaign instruction in a message, or null. When a message holds both, the last one
 * wins ("stop campaign. Actually, start campaign" starts it).
 */
export function parseCampaignPhrase(text: string): CampaignPhrase | null {
  if (text.length > 4000) return null
  const unfenced = text.replace(FENCE, ' ')
  // The whole message, unwrapped from its quotes: a person may copy the hint as `"stop campaign"`.
  const whole = unfenced.trim().replace(/[\s.!?;:]+$/u, '').replace(WRAP, '').trim()
  const direct = phraseOf(whole)
  if (direct) return direct
  const prose = unfenced.replace(QUOTED, ' ')
  let found: CampaignPhrase | null = null
  for (const clause of clauses(prose)) {
    if (clause.question && !REQUEST_LEAD.test(clause.text)) continue
    const phrase = phraseOf(clause.text)
    if (phrase) found = phrase
  }
  return found
}

const POSITIVE_CAMPAIGN = /\bcampaign\b/iu
const NEGATIVE_CAMPAIGN = /\b(?:stop|cancel|end|abort|quit|exit|drop|halt|disable|undo|no|not|without|never|don't|do\s+not|isn't|is\s+not|instead\s+of)\b[^.!?\n]{0,40}\bcampaigns?\b|\bcampaign\s+off\b/iu

/**
 * True when a message lifts the "stopped" suppression (maps/translation.md section 4: a repeat
 * re-triggers only if it says "campaign" or "start", or the person re-enables it). A typed "start
 * campaign" lifts it; so does a request that asks for a campaign in so many words ("port it to
 * Rust as a campaign"). A bare "start" does not, because ordinary requests use it ("start with the
 * leaf utilities").
 */
export function liftsSuppression(text: string): boolean {
  if (parseCampaignPhrase(text) === 'start') return true
  const prose = text.replace(FENCE, ' ').replace(QUOTED, ' ')
  return POSITIVE_CAMPAIGN.test(prose) && !NEGATIVE_CAMPAIGN.test(prose)
}
