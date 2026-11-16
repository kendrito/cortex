/**
 * General auto-start scorer (MASTER-PLAN A.8): the same family as the campaign scorer with its own
 * signal table, for "does this request need a plan". The plan names the signals but not their
 * weights; the weights below are chosen here (notes/A06.md) on the same 0.45 / 0.70 scale, so the
 * same decision table applies. Pure, no I/O.
 *
 * | Signal | Points |
 * |---|---|
 * | build or feature request (verb + a feature-sized object) | +35 |
 * | planning words (plan, requirements, spec, roadmap, milestones) | +25 |
 * | lifecycle words (AIDLC, lifecycle, gates, next task) | +30 |
 * | multi-step (two or more work verbs, "then", "step by step", a numbered list) | +20 |
 * | several parts (two or more of frontend, backend, database, API, UI ...) | +20 |
 * | quality asked for ("with tests", "reviewed") | +10 |
 * | workspace: `aidlc/` with open tasks | +15 |
 * | question or advice | -40 |
 * | small change (typo, rename, one file or symbol, a snippet) | -40 |
 * | under four words | -30 |
 *
 * As in the campaign scorer, modifiers and workspace signals count only when a core signal
 * (build request, planning words or lifecycle words) fired, and not for a question ("How would I
 * plan and build ..." asks for advice).
 */

import { isQuestion, MODULE_SCOPE, narrowReason, PROJECT_SCOPE, PROJECT_WORD, readProse, scalePhrase } from './text.js'
import { compileTable, DEFAULT_PAIR_TABLE } from './table.js'
import type { PairTable } from './table.js'
import type { IntentResult, Scope, Signal, SignalId } from './score.js'
import type { WorkspaceSummary } from './workspace.js'

const GENERAL_WEIGHTS = {
  buildRequest: 35, planWords: 25, lifecycleWords: 30, multiStep: 20, severalParts: 20, quality: 10,
  openTasks: 15, question: -40, smallChange: -40, tooShort: -30,
} as const

export interface GeneralContext {
  /** Open (not complete, not abandoned) AIDLC tasks, when the host knows them from the snapshot. */
  openTasks?: number | null
}

const BUILD_VERB = /\b(?:build(?:s|ing)?|implement(?:s|ed|ing)?|creat(?:e|es|ed|ing)|develop(?:s|ed|ing)?|add(?:s|ed|ing)?|mak(?:e|es|ing)|set(?:ting)?\s+up|setup|writ(?:e|es|ing)|design(?:s|ed|ing)?|introduc(?:e|es|ed|ing)|ship(?:s|ped|ping)?|deliver(?:s|ed|ing)?|integrat(?:e|es|ed|ing)|wir(?:e|es|ed|ing)\s+up|support(?:s|ed|ing)?)\b/giu
const FEATURE_OBJECT = /\b(?:features?|app|apps|application|services?|system|modules?|apis?|endpoints?|backend|frontend|dashboards?|integrations?|pipelines?|website|site|pages?|screens?|cli|tool|tools|plugins?|extensions?|server|client|library|sdk|workflows?|flows?|support|authentication|auth|login|signup|sign-up|onboarding|payments?|checkout|search|sync|notifications?|admin|panel|editor|game|bot|scheduler|queue|cache|database|schema|migrations?|subsystem|components?|mode|engine|parser|compiler|interpreter|framework|platform|portal|store|marketplace|crud|ci|deployment|release\s+process)\b/iu
const PLAN_WORDS = /\b(?:plan|planning|roadmap|requirements?|spec|specs|specification|design\s+doc(?:ument)?|acceptance\s+criteria|user\s+stor(?:y|ies)|architecture|rfc|prd|milestones?)\b/iu
const LIFECYCLE_WORDS = /\b(?:aidlc|lifecycle|life\s+cycle|gates?|task\s+tracker|next\s+(?:ready\s+)?task|tracked\s+tasks?)\b/iu
const STEP_WORDS = /\bstep\s+by\s+step\b|\bend[- ]to[- ]end\b|\bin\s+(?:that|this)\s+order\b|\bphases?\b|\bstages?\b|\biteratively\b|\bincrementally\b|\bfirst\b[^.!?]{0,120}\bthen\b|,\s*then\b|\band\s+then\b/iu
const WORK_VERBS = /\b(?:build|implement|add|create|write|test|deploy|document|refactor|migrate|design|plan|set\s+up|integrate|update|review|wire\s+up|ship|configure|define|draft)\b/giu
const PARTS = /\b(?:frontend|front-end|backend|back-end|database|db|api|ui|server|client|auth(?:entication)?|tests|docs|documentation|migrations?|schema|cli|worker|queue|cache|admin|dashboard|mobile|web|infrastructure|ci|deployment|monitoring|logging|emails?|notifications?)\b/giu
const SEVERAL = /\b(?:several|multiple|many|a\s+few|a\s+number\s+of)\s+(?:files|components|services|modules|parts|pieces|screens|pages|endpoints|packages)\b/iu
const LIST_ITEM = /^\s*(?:\d+[.)]|[-*•])\s+\S/gmu
const QUALITY = /\bwith\s+(?:unit\s+|integration\s+|e2e\s+|end-to-end\s+)?tests\b|\b(?:and|add|plus|write)\s+(?:unit\s+|integration\s+)?tests\b|\btest\s+coverage\b|\bcode\s+review\b|\breviewed\b|\bdocumented\b/iu
const SMALL = /\b(?:typo|small\s+(?:fix|change|tweak|edit|bug)|quick\s+(?:fix|change|question|tweak|look)|one-?liner|one[- ]line|tiny|minor\s+(?:fix|change|tweak)|just\s+(?:fix|change|rename|update|add|remove|bump)|rename|bump|fix\s+(?:the\s+|a\s+|this\s+)?(?:bug|typo|test|error|crash|warning|lint|build))\b/iu

/** Scores one request for general AIDLC auto-start. */
export function scoreGeneral(
  prompt: string,
  summary: WorkspaceSummary | null,
  context: GeneralContext = {},
  pairTable: PairTable = DEFAULT_PAIR_TABLE,
): IntentResult {
  const compiled = compileTable(pairTable)
  const read = readProse(prompt)
  const signals: Signal[] = []
  const push = (id: SignalId, points: number, text: string): void => { signals.push({ id, points, text }) }

  // Core: a feature-sized build request (verb then object within a few words), planning or lifecycle words.
  let build = false
  BUILD_VERB.lastIndex = 0
  for (let verb = BUILD_VERB.exec(read.prose); verb && !build; verb = BUILD_VERB.exec(read.prose)) {
    const window = read.prose.slice(verb.index + verb[0].length, verb.index + verb[0].length + 60)
    const words = window.split(/\s+/u).filter(Boolean).slice(0, 7).join(' ')
    if (FEATURE_OBJECT.test(words)) build = true
  }
  if (build) push('build-request', GENERAL_WEIGHTS.buildRequest, 'You asked to build a feature or a larger piece of work.')
  if (PLAN_WORDS.test(read.prose)) push('plan-words', GENERAL_WEIGHTS.planWords, 'The request asks for a plan or requirements.')
  if (LIFECYCLE_WORDS.test(read.prose)) push('lifecycle-words', GENERAL_WEIGHTS.lifecycleWords, 'The request refers to the AIDLC lifecycle or its tasks.')
  const core = signals.length > 0
  const question = isQuestion(read.sentences)

  // Modifiers only for a core request that is not a question ("How would I plan and build ..." asks for advice).
  if (core && !question) {
    const verbs = new Set<string>()
    WORK_VERBS.lastIndex = 0
    for (let verb = WORK_VERBS.exec(read.prose); verb; verb = WORK_VERBS.exec(read.prose)) verbs.add(verb[0].toLowerCase().replace(/\s+/gu, ' '))
    LIST_ITEM.lastIndex = 0
    const items = (prompt.match(LIST_ITEM) ?? []).length
    if (verbs.size >= 2 || items >= 2 || STEP_WORDS.test(read.prose)) push('multi-step', GENERAL_WEIGHTS.multiStep, 'The request has several steps.')
    const parts = new Set<string>()
    PARTS.lastIndex = 0
    for (let part = PARTS.exec(read.prose); part; part = PARTS.exec(read.prose)) parts.add(part[0].toLowerCase().replace(/-/gu, ''))
    if (parts.size >= 2 || SEVERAL.test(read.prose)) push('several-parts', GENERAL_WEIGHTS.severalParts, 'The request touches several parts of the code.')
    if (QUALITY.test(read.prose)) push('quality-words', GENERAL_WEIGHTS.quality, 'You asked for tests or review along with the work.')
    const known = context.openTasks
    if (known !== undefined && known !== null) {
      if (known > 0) push('open-tasks', GENERAL_WEIGHTS.openTasks, `This workspace has ${String(known)} open AIDLC ${known === 1 ? 'task' : 'tasks'}.`)
    } else if (summary?.aidlc.present && summary.aidlc.taskFiles > 0) {
      const files = summary.aidlc.taskFiles
      push('open-tasks', GENERAL_WEIGHTS.openTasks, `This workspace already has AIDLC tasks (${String(files)} task ${files === 1 ? 'file' : 'files'}).`)
    }
  }

  const wide = PROJECT_SCOPE.test(read.prose) || MODULE_SCOPE.test(read.prose) || scalePhrase(read.prose) !== null
  const narrow = narrowReason(read, wide, compiled.dottedAliases)
  if (question) push('question', GENERAL_WEIGHTS.question, 'The request is a question or asks for advice, not for the work itself.')
  else if (SMALL.test(read.prose) || narrow !== null) push('small-change', GENERAL_WEIGHTS.smallChange, 'The request is a small, contained change.')
  if (read.words < 4) push('too-short', GENERAL_WEIGHTS.tooShort, 'The request is very short.')

  let points = 0
  for (const signal of signals) points += signal.points
  points = Math.min(100, Math.max(0, points))
  signals.sort((a, b) => b.points - a.points)
  const scope: Scope = narrow !== null || question ? 'unit' : PROJECT_SCOPE.test(read.prose) || PROJECT_WORD.test(read.prose) ? 'project' : 'module'
  return { track: 'general', score: points / 100, points, kind: 'general', pair: null, sides: null, adapter: null, scope, signals, core }
}
