/**
 * Detection (MASTER-PLAN B.1, A.8): the campaign and general auto-start scorers, the decision
 * table, the borderline call's prompt and answer, the typed campaign phrases and the detection
 * record. Everything here is pure. The disk scan that builds a workspace summary is host-only and
 * is imported from `./scan.js` directly, so the pane bundle never pulls in Node modules.
 *
 * Use, per user message of a root session (host side):
 *   1. `summary = await cache.get(root)` (`scan.ts`), off the turn path.
 *   2. `campaign = scoreIntent(text, summary)`, `general = scoreGeneral(text, summary, { openTasks })`.
 *   3. `decision = decideDetection({ text, campaign, general, settings, session })`.
 *   4. `ask`: send `buildBorderlinePrompt(text, summary)` to the session's model, then decide again
 *      with `verdict: parseBorderlineAnswer(answer)` (a failed call is `{ ok: false, reason }`).
 *   5. `enter`: append `toDetectRecord(result, summary, now)` (campaign) or the activation record
 *      (general); `mention`: say `mentionText(result)` once; `stop-campaign` / `start-campaign`:
 *      mark the detection with `stoppedDetect` / `restartedDetect`.
 */

export { DEFAULT_PAIR_TABLE, compileTable } from './table.js'
export type { CompiledTable, ConstructPair, EntryKind, LanguageEntry, PairTable } from './table.js'
export { hasProjectFile, isIgnoredPath, normalizePath, statsOf, summarizeEntries } from './workspace.js'
export type { LanguageStat, PathEntry, SummarizeOptions, WorkspaceSummary } from './workspace.js'
export { BORDERLINE_POINTS, ENTER_POINTS, scoreIntent } from './score.js'
export type { IntentKind, IntentResult, PairSide, Scope, Signal, SignalId } from './score.js'
export { scoreGeneral } from './general.js'
export type { GeneralContext } from './general.js'
export {
  BORDERLINE_LANGUAGES_MAX, BORDERLINE_MIN_CONFIDENCE, BORDERLINE_SCHEMA, BORDERLINE_SYSTEM, BORDERLINE_TEXT_MAX,
  borderlineEnters, buildBorderlinePrompt, languageTable, parseBorderlineAnswer,
} from './borderline.js'
export type { BorderlineIntent, BorderlineParse, BorderlineRequest, BorderlineScope, BorderlineVerdict } from './borderline.js'
export { FRESH_SESSION, bandOf, decideDetection } from './decide.js'
export type { AutoStart, Band, DecideInput, DetectDecision, DetectSessionState, DetectSettings, NoneReason, Track } from './decide.js'
export { liftsSuppression, parseCampaignPhrase } from './phrases.js'
export type { CampaignPhrase } from './phrases.js'
export { campaignCardText, detectSizeText, mentionText, restartedDetect, stoppedDetect, toDetectRecord } from './record.js'
export { readProse } from './text.js'
export type { InlineSpan, Prose } from './text.js'
