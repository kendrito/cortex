/**
 * The kit's reason lines of a guard denial as a model may read them. This module has no Node
 * import, on purpose: the loop's cards (cards.ts) are also bundled for the browser by the pane's
 * dev page (src/pane/dev/to-contract.ts), and src/host/guards.ts, which runs the guards, needs
 * `node:path`. guards.ts re-exports `guardReasonLines` from here, so there is one cut rule for
 * every host package. Pure.
 */

import { CAPS } from '../../contract/index.js'
import { cutHumanCommands, neutralize } from '../../snapshot/neutral.js'
import { cutWaiverHints } from '../internal.js'
import { clip } from './ports.js'

/** A review command of the kit in a reason line, with the words that lead to it. */
const REVIEW_COMMAND = /[\s,;:(—-]*(?:\b(?:run|use|with|or)\b[\s]*)?`?(?:python[^\s`]*\s+)?(?:-m\s+)?aidlc(?:\/cli)?\s+review\b/iu

/**
 * The kit's reason lines of a guard denial (its `- [gate] message` bullets) as the model may read
 * them: human-only commands and waiver hints cut, names neutralised, any other review command
 * dropped with the rest of its sentence. At most five lines.
 */
export function guardReasonLines(kitText: string): string[] {
  const out: string[] = []
  for (const line of kitText.split(/\r?\n/u)) {
    const bullet = /^[ \t]*-[ \t]+(.+)$/u.exec(line)
    if (bullet === null) continue
    let text = cutWaiverHints(neutralize(cutHumanCommands(bullet[1]!)))
    const command = REVIEW_COMMAND.exec(text)
    if (command !== null) text = `${text.slice(0, command.index).replace(/[\s,;:(-]+$/u, '')} (a step for a person)`
    text = text.trim()
    if (text !== '' && !out.includes(text)) out.push(clip(text, CAPS.finding))
    if (out.length === 5) break
  }
  return out
}
