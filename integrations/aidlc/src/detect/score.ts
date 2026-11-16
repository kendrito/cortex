/**
 * Campaign intent scorer (MASTER-PLAN B.1, maps/translation.md 3.1 and 4). Pure and deterministic:
 * `scoreIntent(prompt, workspaceSummary, pairTable)` adds the weighted signals of the request and
 * of the workspace and returns the score with the kind, the language pair, the scope and every
 * signal in plain words (the pane's "Why"). Weights are integer points (0.45 = 45) so the 0.70
 * threshold is exact. No model call, no I/O.
 *
 * Weights (maps/translation.md 3.1): translation verb + two languages or frameworks +45; refactor
 * verb + scope word +30; explicit scale +15; verification words +10; single symbol, snippet or
 * question -40; greenfield -30; workspace: source present and sizeable +15, named source absent
 * -25, fresh target +5, build system +5.
 *
 * Reading rules chosen here (notes/A06.md): scale, verification and workspace signals count only
 * when the request itself is campaign-shaped (a pair or a refactor scope fired), so an ordinary
 * message in a large repository scores nothing; the pair signal also covers framework and version
 * migrations, in-language construct migrations (class components to hooks, int32 to int64) and
 * library swaps (maps/translation.md 3.8 lists them as framework migrations and in-place refactors);
 * a pair whose source is not named takes the workspace's main language only when the request also
 * names a module or project scope; a versioned target whose own language is sizeable in the
 * workspace (any position) reads as a version upgrade of that language, and a target that is the
 * main language never takes a different language; with no direction word, two names form a pair
 * only through a "from"/"of" source or a replacement in so many words (a replacement verb with
 * "with"/"by", or "using"/"via" right before the last name, and no clause between the names:
 * "the Python client that talks with the Rust server" is not a pair); a sentence-initial "Go to"
 * is the imperative unless a language or framework that ends the headline follows the "to" ("Go to
 * Rust: ...", "C to Rust migration"; "Go to the Python bindings and port them ..." is the imperative);
 * a request about the whole code base in so many words with both sides named is not narrowed by an
 * incidental identifier or code span, but a code span that is a file name or follows "in" still is;
 * "this package" (crate, library, gem) as the object of the translation or refactor verb ("Convert
 * this package ...") in a workspace that is one package (`rootPackage`: the root holds the manifest,
 * no other folder does and the listing was complete) is the whole project: scope `project` and the
 * "whole project" scale signal, as "the whole project" gets; never when the request names a file,
 * symbol or snippet, nor for a package met in passing ("re-export it from the package").
 */

import {
  GREENFIELD, isQuestion, MODULE_SCOPE, narrowReason, PROJECT_SCOPE, PROJECT_WORD, readProse, REFACTOR_VERB,
  scalePhrase, TRANSLATION_VERB, VERIFICATION, WHOLE_CODEBASE, formatCount,
} from './text.js'
import type { NarrowReason, Prose } from './text.js'
import { compileTable, DEFAULT_PAIR_TABLE, languageIdsOf } from './table.js'
import type { CompiledTable, LanguageEntry, PairTable } from './table.js'
import { hasProjectFile, statsOf } from './workspace.js'
import type { WorkspaceSummary } from './workspace.js'

export type IntentKind = 'translation' | 'refactor' | 'general'
export type Scope = 'unit' | 'module' | 'project'

export type SignalId =
  | 'pair' | 'inferred-pair' | 'construct-pair' | 'library-swap' | 'refactor-scope' | 'scale' | 'verification'
  | 'narrow' | 'question' | 'greenfield' | 'source-sizeable' | 'source-absent' | 'fresh-target' | 'build-system'
  | 'human-language' | 'file-format' | 'model-agreed'
  | 'build-request' | 'multi-step' | 'plan-words' | 'several-parts' | 'lifecycle-words' | 'quality-words'
  | 'open-tasks' | 'small-change' | 'too-short'

export interface Signal {
  id: SignalId
  /** Integer points; 45 is 0.45. Zero-point signals explain why something did not count. */
  points: number
  /** The signal in plain words, as the pane's "Why" lists it. */
  text: string
}

export interface PairSide {
  /** Table id, with `@version` for a versioned mention (`python@2`); a construct id for constructs. */
  id: string
  /** Display name, at most 40 characters ("C++", "Python 3", "class components"). */
  name: string
}

export interface IntentResult {
  track: 'campaign' | 'general'
  /** Points / 100, between 0 and 1. */
  score: number
  /** Sum of the signal points, clipped to 0 .. 100. */
  points: number
  kind: IntentKind
  pair: { from: string; to: string } | null
  /** The pair with table ids, for the campaign host. */
  sides: { from: PairSide; to: PairSide } | null
  /** Pair adapter id in the form of maps/translation.md 3.8 (`cpp->rust`, `framework:angularjs->react`, `refactor:in-place`). */
  adapter: string | null
  scope: Scope
  signals: Signal[]
  /** The request itself is shaped like this track's work (a core signal fired). */
  core: boolean
}

/** Points at or above which a request enters (0.70). */
export const ENTER_POINTS = 70
/** Points at or above which the borderline call decides (0.45). */
export const BORDERLINE_POINTS = 45

const WEIGHTS = {
  pair: 45, refactorScope: 30, scale: 15, verification: 10, narrow: -40, greenfield: -30,
  sourceSizeable: 15, sourceAbsent: -25, freshTarget: 5, buildSystem: 5,
} as const

/** Source size that counts as sizeable (maps/translation.md 3.1). */
const SIZEABLE = { lines: 2000, files: 20 } as const

interface Mention {
  entry: LanguageEntry
  version: string | null
  start: number
  end: number
  /** 2: after to/into/->/"in favour of", 1: after "in", 0: not a target position. */
  target: 0 | 1 | 2
  /** After "from" or "of". */
  source: boolean
  /** Followed by a code noun ("C++ code", "the C library"). */
  codeNoun: boolean
}

/** Words allowed between a direction word and its target ("to the modern C++", "into idiomatic Rust"). */
const TARGET_WORDS = '(?:(?:the|a|an|modern|idiomatic|safe|memory-safe|memory\\s+safe|strict|strictly\\s+typed|typed|native|pure|plain|proper|clean|safer|newer|latest)\\s+){0,3}'
const STRONG_TARGET = new RegExp(`(?:\\b(?:to|into|onto|towards?)\\s+|\\bin\\s+favou?r\\s+of\\s+|(?:->|→|=>)\\s*)${TARGET_WORDS}$`, 'iu')
/** "to"/"into" after a contextual name and the target words that may follow, up to the next word. */
const TO_THEN_TARGET = new RegExp(`^\\s*(?:to|into)\\s+${TARGET_WORDS}`, 'iu')
const WEAK_TARGET = /\bin\s+(?:(?:modern|idiomatic|safe|memory-safe|strict|typed|native|pure|plain|proper|clean)\s+){0,2}$/iu
const SOURCE_BEFORE = /\b(?:from|of)\s+(?:(?:the|our|this|existing|legacy|old|current|original)\s+){0,2}$/iu
const CONTEXT_BEFORE = /(?:\b(?:from|to|into|in|of|plain|ansi|legacy|old|our|the|existing|modern|idiomatic|safe|pure|native|between|and|or)\s+|(?:->|→|=>)\s*)$/iu
/** A code noun after a contextual name ("the C library", "Go services"). */
const CONTEXT_NOUN_AFTER = /^\s+(?:code|codebase|code\s+base|sources?|files?|librar(?:y|ies)|projects?|programs?|modules?|implementation|version|port|apis?|headers?|bindings?|extensions?|compiler|side|services?|backend|server|tools?|binar(?:y|ies)|crates?|packages?|parts?|layer)\b/iu
/** An arrow after a contextual name ("Go -> Rust"): accepted anywhere, sentence start included. */
const CONTEXT_ARROW_AFTER = /^\s*(?:->|→|=>)/u
/**
 * "to"/"into" after a contextual name ("port C to Rust"). At the start of a sentence it counts only
 * when a language or framework that ends the headline follows the "to" (`HEADLINE_TARGET_END`:
 * "Go to Rust: migrate ...", "C to Rust migration"): "Go to the networking module ...", "Go to
 * settings ..." and "Go to the Python bindings and port them ..." are imperatives.
 */
const CONTEXT_TO_AFTER = /^\s*\b(?:to|into)\b/iu
/** Nothing but space, quotes, brackets or a list bullet before the mention: it opens the sentence. */
const SENTENCE_OPEN = /^[\s"'“‘(\[*•-]*$/u
/**
 * After the table name that follows a sentence-initial "Go to": the end of the sentence, a
 * punctuation mark or a translation noun ("Go to Rust: ...", "C to Rust migration", "Pascal to C#
 * port"). Anything else, a code noun above all ("Go to the Python bindings"), is the imperative.
 */
const HEADLINE_TARGET_END = /^\s*(?:$|[:,.;!?]|[-–—](?=\s|$)|(?:migration|port|conversion|rewrite|translation|transition|upgrade)s?\b)/iu
/**
 * With no direction word and no "from"/"of" source, the last of two names is the target only in
 * a replacement: "with"/"by" between them governed by a replacement verb before the first name
 * ("replace the C++ engine with Rust"), or "using"/"via" right before the last name ("rewrite the
 * C++ engine using Rust") when that name stands alone (`STANDS_ALONE`: "using the Rust SDK" names
 * a tool, not a target); and the words between them hold no clause ("the Python client that
 * talks with the Rust server", "the Python jobs to run with the Java scheduler"). Listed names
 * ("the Python and Go services") and incidental ones ("the Python wrapper around the C++ library")
 * are not a pair. "in favour of" is a strong target position (`STRONG_TARGET`).
 */
const REPLACEMENT_VERB = /\b(?:replac\p{L}*|swap\p{L}*|substitut\p{L}*|supersed\p{L}*)\b/iu
const WITH_OR_BY = /\b(?:with|by)\b/iu
const USING_BEFORE = new RegExp(`\\b(?:using|via)\\s+${TARGET_WORDS}$`, 'iu')
/**
 * After the name that follows "using"/"via": the end of the sentence, a punctuation mark, a closing
 * bracket or quote, a spaced dash, or a joining word ("using Rust.", "using Rust and keep ...",
 * "using Rust instead of C++"). Any other word ("using the Rust extension", "via the Go service")
 * makes the name a modifier of that noun.
 */
const STANDS_ALONE = /^\s*(?:$|[:,.;!?)\]"”]|[-–—](?=\s|$)|(?:and|but|or|so|instead|rather|while|with|for|in|on|as|because)\b)/iu
const CLAUSE_WORD = /\b(?:that|which|who|whom|whose|used|uses|talk(?:s|ing)?|works?|working|compatible|together|along|to\s+\p{L}+)\b/iu
const BARE_VERSION_TARGET = /^\s*(?:to|->|→|=>|into)\s+(\d{1,2}(?:\.\d{1,2})?)\b(?!\s*(?:%|files?|lines?|k\b))/iu
/** "Python -> Go": an arrow between two words names a pair even without a verb. */
const ARROW = /\S\s*(?:->|→|=>)\s*\S/u
const CONNECTOR = /\b(?:to|into|with|for|by)\b|->|→|=>/iu
/**
 * Verbs that take the whole package as the thing converted or refactored ("Convert this package",
 * "Port the whole crate", "Rewrite our library"). Verbs that only touch a package in passing (move,
 * add, re-export, leave, update, change, rename, replace, remove) are not among them.
 */
const ROOT_PACKAGE_VERB = '(?:port(?:s|ed|ing)?|convert(?:s|ed|ing)?|translat(?:e|es|ed|ing)|re-?writ(?:e|es|ing|ten)|rewrote|re-?implement(?:s|ed|ing)?|migrat(?:e|es|ed|ing)|transpil(?:e|es|ed|ing)|switch(?:es|ed|ing)?|upgrad(?:e|es|ed|ing)|redo(?:es|ing)?|recod(?:e|es|ed|ing)|refactor(?:s|ed|ing)?|rework(?:s|ed|ing)?|restructur(?:e|es|ed|ing)|reorgani[sz](?:e|es|ed|ing)|moderni[sz](?:e|es|ed|ing)|standardi[sz](?:e|es|ed|ing))'
/**
 * "Convert this package", "Port the whole crate", "Rewrite all of our library": the package the
 * person works in, as the object of the request's translation or refactor verb in the same sentence
 * (the verb, then an optional "all of", then this/the/our [whole|entire|full] package|crate|library|
 * gem). It must also stand alone (end of sentence, punctuation or a joining word after it), so "the
 * package manager", "this package's README" and "the package name" are not it, nor a named one ("the
 * parser package"), nor a package met in passing ("re-export it from the package", "leave the
 * library as it is", "add it to the crate"). Groups: 1 the verb, 2 the determiner, 3 the noun.
 * `rootPackageIn` then checks that this verb is the one that carries the core signal.
 */
const ROOT_PACKAGE_WORD = new RegExp(`\\b(${ROOT_PACKAGE_VERB})\\s+(?:all\\s+of\\s+)?(this|the|our)\\s+(?:(?:whole|entire|full)\\s+)?(package|crate|library|gem)(?=\\s*(?:$|[:,.;!?)\\]"”]|[-–—](?=\\s|$))|\\s+(?:from|to|into|in|and|so|with|over|as|for|while|but|or|without|using|keeping|then|too|itself|completely|fully|entirely)\\b)`, 'giu')
/**
 * "switch/migrate/upgrade the library": with "the", these verbs name a dependency being swapped or
 * bumped far more often than the workspace itself ("Switch the library to dayjs.", "Migrate the
 * library from moment to dayjs.", "upgrade the library to the latest version").
 */
const DEPENDENCY_VERB = /^(?:switch|migrat|upgrad)/iu
const LIBRARY_SWAP = /\b(?:replac(?:e|es|ed|ing)|swap(?:s|ped|ping)?|switch(?:es|ed|ing)?|migrat(?:e|es|ed|ing))\b[^.!?;]{0,80}?\b(?:librar(?:y|ies)|packages?|frameworks?|sdks?|dependenc(?:y|ies)|crates?|gems?)\b[^.!?;]{0,60}?\b(?:with|to|for|by)\s+\S/iu

/** Finds the table mentions in one sentence, longest first, with their target/source position. */
function mentionsIn(sentence: string, compiled: CompiledTable): Mention[] {
  // Every raw table match first, so a contextual name can see whether a table name follows its "to".
  const raw: { entry: LanguageEntry; version: string | undefined; start: number; end: number }[] = []
  for (const { entry, pattern } of compiled.entries) {
    pattern.lastIndex = 0
    for (let match = pattern.exec(sentence); match; match = pattern.exec(sentence)) {
      raw.push({ entry, version: match[1], start: match.index, end: match.index + match[0].length })
    }
  }
  if (raw.length === 0) return []
  /** The furthest end of the raw matches starting at each position ("C#" over "C"). */
  const endAt = new Map<number, number>()
  for (const item of raw) endAt.set(item.start, Math.max(endAt.get(item.start) ?? 0, item.end))
  /**
   * A contextual name followed by to/into: mid-sentence always; at the sentence start only before
   * a table name that ends the headline ("Go to Rust: ...", "C to Rust migration"), never before a
   * table name with a code noun ("Go to the Python bindings and port them ...").
   */
  const countsByTo = (start: number, end: number, after: string): boolean => {
    if (!CONTEXT_TO_AFTER.test(after)) return false
    if (!SENTENCE_OPEN.test(sentence.slice(0, start))) return true
    const lead = TO_THEN_TARGET.exec(sentence.slice(end, end + 96))
    if (lead === null) return false
    const nameEnd = endAt.get(end + lead[0].length)
    return nameEnd !== undefined && HEADLINE_TARGET_END.test(sentence.slice(nameEnd, nameEnd + 48))
  }
  const found: Mention[] = []
  for (const { entry, version, start, end } of raw) {
    const before = sentence.slice(Math.max(0, start - 48), start)
    const after = sentence.slice(end, end + 32)
    const codeNoun = CONTEXT_NOUN_AFTER.test(after)
    if (entry.contextual && !CONTEXT_BEFORE.test(before) && !codeNoun && !CONTEXT_ARROW_AFTER.test(after)
      && !countsByTo(start, end, after)) continue
    const target: Mention['target'] = STRONG_TARGET.test(before) ? 2 : WEAK_TARGET.test(before) ? 1 : 0
    // "in favour of Rust" is a target, not an "of" source.
    const source = target !== 2 && SOURCE_BEFORE.test(before)
    found.push({ entry, version: entry.versioned ? (version ?? null) : null, start, end, target, source, codeNoun })
    // "Python 2 to 3": the bare number after "to" is a target mention of the same language.
    if (entry.versioned && version !== undefined) {
      const bare = BARE_VERSION_TARGET.exec(sentence.slice(end, end + 24))
      if (bare?.[1] !== undefined) {
        const at = end + bare[0].length - bare[1].length
        found.push({ entry, version: bare[1], start: at, end: at + bare[1].length, target: 2, source: false, codeNoun: false })
      }
    }
  }
  // Keep the longest match where matches overlap ("C/C++" over "C", "Objective-C" over "C").
  found.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start))
  const kept: Mention[] = []
  let reach = -1
  for (const mention of found) {
    if (mention.start < reach) continue
    kept.push(mention)
    reach = mention.end
  }
  return kept
}

const keyOf = (mention: Mention): string => (mention.version === null ? mention.entry.id : `${mention.entry.id}@${mention.version}`)
const nameOf = (mention: Mention): string => {
  if (mention.version === null) return mention.entry.name
  return mention.entry.id === 'cpp' ? `C++${mention.version}` : `${mention.entry.name} ${mention.version}`
}
const sideOf = (mention: Mention): PairSide => ({ id: keyOf(mention), name: nameOf(mention).slice(0, 40) })

/** Same language or framework, same version (or no version on either side): not a pair. */
function samePair(a: Mention, b: Mention): boolean {
  if (a.entry.id !== b.entry.id) return false
  return a.version === b.version || a.version === null || b.version === null
}

interface PairHit { from: Mention | null; to: Mention }

/** `last` replaces `previous` in so many words (see `REPLACEMENT_VERB` above for the two forms). */
function replacementBetween(sentence: string, previous: Mention, last: Mention): boolean {
  const between = sentence.slice(previous.end, last.start)
  if (CLAUSE_WORD.test(between)) return false
  if (USING_BEFORE.test(between) && STANDS_ALONE.test(sentence.slice(last.end, last.end + 32))) return true
  return WITH_OR_BY.test(between) && REPLACEMENT_VERB.test(sentence.slice(0, previous.start))
}

/**
 * The target of a sentence (last strong, else last weak) and its source if named in it. With no
 * target position, a "from"/"of" source makes the last other mention the target; otherwise the last
 * mention is the target only when it replaces the mention before it in so many words (a
 * replacement verb with "with"/"by", or "using"/"via" right before it, and no clause between).
 * Listed or incidental names are not a pair.
 */
function pairIn(mentions: readonly Mention[], sentence: string): PairHit | null {
  const strong = mentions.filter(mention => mention.target === 2)
  const weak = mentions.filter(mention => mention.target === 1)
  let to = strong.at(-1) ?? weak.at(-1)
  if (!to && mentions.length >= 2) {
    if (mentions.some(mention => mention.source)) {
      to = mentions.filter(mention => !mention.source).at(-1)
    } else {
      const last = mentions[mentions.length - 1] as Mention
      const previous = mentions[mentions.length - 2] as Mention
      if (replacementBetween(sentence, previous, last)) to = last
    }
  }
  if (!to) return null
  const target: Mention = to
  const others = mentions.filter(mention => mention !== target && !samePair(mention, target))
  const from = others.find(mention => mention.source) ?? others[0] ?? null
  return { from, to: target }
}

function adapterOf(from: PairSide, to: PairSide, compiled: CompiledTable): string {
  const fromEntry = compiled.byId.get(from.id.split('@')[0] ?? '')
  const toEntry = compiled.byId.get(to.id.split('@')[0] ?? '')
  const framework = fromEntry?.kind === 'framework' || toEntry?.kind === 'framework' || fromEntry?.id === toEntry?.id
  return framework ? `framework:${from.id}->${to.id}` : `${from.id}->${to.id}`
}

/** A construct migration in one sentence ("class components to hooks"); `toStart` is where its target starts. */
function constructIn(sentence: string, compiled: CompiledTable): { from: PairSide; to: PairSide; toStart: number } | null {
  for (const { pair, from, to } of compiled.constructs) {
    from.lastIndex = 0
    for (let a = from.exec(sentence); a; a = from.exec(sentence)) {
      const aEnd = a.index + a[0].length
      to.lastIndex = aEnd
      for (let b = to.exec(sentence); b && b.index - aEnd <= 60; b = to.exec(sentence)) {
        if (b[0].toLowerCase() === a[0].toLowerCase()) continue
        if (!CONNECTOR.test(sentence.slice(aEnd, b.index))) continue
        const fromName = (pair.fromName ?? a[0]).slice(0, 40)
        const toName = (pair.toName ?? b[0]).slice(0, 40)
        return { from: { id: `${pair.id}:${a[0].toLowerCase()}`, name: fromName }, to: { id: `${pair.id}:${b[0].toLowerCase()}`, name: toName }, toStart: b.index }
      }
    }
  }
  return null
}

/**
 * The source a target named alone implies. A versioned target ("to Python 3.12") whose own
 * language is sizeable in the workspace, in any position, is a version migration of that language.
 * Otherwise it is the workspace's main code language (the first table language of the summary,
 * most lines first) when that is sizeable; when the main language is the target itself (or one of
 * its hosts) no other language is taken and there is no pair. `version` tells the caller which of
 * the two it got.
 */
function inferredSource(summary: WorkspaceSummary, target: Mention, compiled: CompiledTable): { side: PairSide; version: boolean } | null {
  if (target.version !== null) {
    const own = summary.languages.find(language => language.id === target.entry.id)
    if (own && (own.lines >= SIZEABLE.lines || own.files >= SIZEABLE.files)) {
      return { side: { id: target.entry.id, name: target.entry.name }, version: true }
    }
  }
  const targetIds = new Set([target.entry.id, ...(target.entry.host ?? [])])
  for (const language of summary.languages) {
    const entry = compiled.byId.get(language.id)
    if (!entry || entry.kind !== 'language') continue
    if (language.lines < SIZEABLE.lines && language.files < SIZEABLE.files) return null
    if (!targetIds.has(entry.id)) return { side: { id: entry.id, name: entry.name }, version: false }
    return null
  }
  return null
}

/**
 * The package noun ("package", "crate", "library", "gem") when the request converts or refactors
 * the package the workspace is (`ROOT_PACKAGE_WORD`, in a sentence that is about code), else null.
 * A request that names a file, a symbol or a snippet is about that, not the whole package: the
 * narrow check runs here without the package word's own module scope (which would hide the file),
 * widened only by a project scope or a scale phrase, as the scorer's own check is.
 *
 * The package must be the object of the verb that carries the core signal, not a package touched
 * in a second clause ("Port the CLI module to Rust and upgrade the library to ..."):
 * - with a core target (the pair's target, the construct's target or the inferred pair's lone
 *   target), only its own sentence can name the package, and the target must come after the package
 *   noun with no translation or refactor verb between the noun and it ("Convert this package from
 *   JavaScript to TypeScript", "Convert this package: JavaScript to TypeScript"); a package in any
 *   other sentence is a second clause ("Port the CLI module to Rust. Then refactor the library.");
 * - with no core target (a refactor scope), no translation or refactor verb may come before the
 *   matched verb in that sentence.
 * Never when the only core signal is a library swap (the package is then the dependency swapped),
 * and never "switch/migrate/upgrade the package|library|..." (`DEPENDENCY_VERB` with "the").
 * @param anchor - the sentence index and start of the core target, or null when the core has none.
 */
function rootPackageIn(
  read: Prose, notCode: ReadonlySet<string>, wide: boolean, dotted: ReadonlySet<string>, wholeProject: boolean,
  anchor: CoreAnchor | null, swapOnly: boolean,
): string | null {
  if (swapOnly) return null
  const noun = rootPackageNoun(read.sentences, notCode, anchor)
  if (noun === null) return null
  return narrowReason(read, wide, dotted, wholeProject) === null ? noun : null
}

/** The first `ROOT_PACKAGE_WORD` match whose verb carries the core signal (rules in `rootPackageIn`). */
function rootPackageNoun(sentences: readonly string[], notCode: ReadonlySet<string>, anchor: CoreAnchor | null): string | null {
  for (let index = 0; index < sentences.length; index += 1) {
    // With a core target, only the target's own sentence can name the package as its object.
    if (anchor !== null && anchor.sentence !== index) continue
    const sentence = sentences[index] ?? ''
    if (notCode.has(sentence)) continue
    ROOT_PACKAGE_WORD.lastIndex = 0
    for (let match = ROOT_PACKAGE_WORD.exec(sentence); match; match = ROOT_PACKAGE_WORD.exec(sentence)) {
      if ((match[2] ?? '').toLowerCase() === 'the' && DEPENDENCY_VERB.test(match[1] ?? '')) continue
      const verbStart = match.index
      const nounEnd = verbStart + match[0].length
      if (anchor !== null) {
        if (anchor.start < nounEnd) continue
        const between = sentence.slice(nounEnd, anchor.start)
        if (TRANSLATION_VERB.test(between) || REFACTOR_VERB.test(between)) continue
      } else {
        const before = sentence.slice(0, verbStart)
        if (TRANSLATION_VERB.test(before) || REFACTOR_VERB.test(before)) continue
      }
      ROOT_PACKAGE_WORD.lastIndex = 0
      return (match[3] ?? 'package').toLowerCase()
    }
  }
  return null
}

/** Where the core signal's target stands: the sentence index and the target's start in it. */
interface CoreAnchor { sentence: number; start: number }

/**
 * Scores one request for a translation or refactor campaign.
 * @param prompt - the person's message, as typed.
 * @param summary - the workspace summary, or null when it is unknown (workspace signals are then skipped).
 * @param pairTable - languages, frameworks and constructs; defaults to the built-in table.
 */
export function scoreIntent(prompt: string, summary: WorkspaceSummary | null, pairTable: PairTable = DEFAULT_PAIR_TABLE): IntentResult {
  const compiled = compileTable(pairTable)
  const read = readProse(prompt)
  const signals: Signal[] = []
  const push = (id: SignalId, points: number, text: string): void => { signals.push({ id, points, text }) }

  // 1. The pair: explicit languages or frameworks, then constructs, then library swaps, then a target alone.
  let sides: { from: PairSide; to: PairSide } | null = null
  let kind: IntentKind | null = null
  let adapter: string | null = null
  let lonelyTarget: Mention | null = null
  /** Where the core target stands (pair, construct or inferred-pair target), for the package rule. */
  let anchor: CoreAnchor | null = null
  let lonelyAnchor: CoreAnchor | null = null
  let humanLanguage = false
  let fileFormat = false
  /** Sentences about human-language text or file formats: they never count as campaign work. */
  const notCode = new Set<string>()
  const verbSentences = read.sentences.filter(sentence => TRANSLATION_VERB.test(sentence) || ARROW.test(sentence))
  const allMentions = read.sentences.map(sentence => mentionsIn(sentence, compiled))
  for (const sentence of verbSentences) {
    const index = read.sentences.indexOf(sentence)
    const mentions = allMentions[index] ?? []
    const hit = pairIn(mentions, sentence)
    if (!hit) {
      if (compiled.humanTarget.test(sentence)) { humanLanguage = true; notCode.add(sentence) }
      else if (compiled.formats.test(sentence)) { fileFormat = true; notCode.add(sentence) }
      continue
    }
    let from = hit.from
    if (!from) {
      // A source named as code in another sentence ("We have 50k lines of C++. Port it to Rust.").
      from = allMentions.flat().find(mention => !samePair(mention, hit.to) && (mention.source || mention.codeNoun)) ?? null
    }
    if (from && !samePair(from, hit.to)) {
      sides = { from: sideOf(from), to: sideOf(hit.to) }
      kind = 'translation'
      adapter = adapterOf(sides.from, sides.to, compiled)
      push('pair', WEIGHTS.pair, `You asked to port the code from ${sides.from.name} to ${sides.to.name}.`)
      anchor = { sentence: index, start: hit.to.start }
      break
    }
    if (hit.to.target > 0 && !lonelyTarget) {
      lonelyTarget = hit.to
      lonelyAnchor = { sentence: index, start: hit.to.start }
    }
  }
  if (!sides) {
    for (const [index, sentence] of read.sentences.entries()) {
      if (notCode.has(sentence) || (!REFACTOR_VERB.test(sentence) && !TRANSLATION_VERB.test(sentence))) continue
      const construct = constructIn(sentence, compiled)
      if (construct) {
        sides = { from: construct.from, to: construct.to }
        anchor = { sentence: index, start: construct.toStart }
        kind = 'refactor'
        adapter = 'refactor:in-place'
        push('construct-pair', WEIGHTS.pair, `You asked to change ${construct.from.name} to ${construct.to.name} in the existing code.`)
        break
      }
    }
  }
  if (!kind && LIBRARY_SWAP.test(read.prose)) {
    kind = 'refactor'
    adapter = 'refactor:in-place'
    push('library-swap', WEIGHTS.pair, 'You asked to replace one library with another in the existing code.')
  }

  const projectScope = read.sentences.some(sentence => PROJECT_SCOPE.test(sentence))
  const moduleScope = MODULE_SCOPE.test(read.prose)
  const projectWord = PROJECT_WORD.test(read.prose)
  const scale = scalePhrase(read.prose)
  if (!kind && lonelyTarget && summary && (projectScope || moduleScope || projectWord || scale !== null)) {
    const source = lonelyTarget.entry.kind === 'language' ? inferredSource(summary, lonelyTarget, compiled) : null
    if (source) {
      const to = sideOf(lonelyTarget)
      sides = { from: source.side, to }
      anchor = lonelyAnchor
      kind = 'translation'
      adapter = adapterOf(sides.from, sides.to, compiled)
      push('inferred-pair', WEIGHTS.pair, source.version
        ? `You named ${to.name} as the target, and the ${source.side.name} code here would be upgraded (a version upgrade).`
        : `You named ${to.name} as the target, and most code here is ${source.side.name}.`)
    }
  }
  if (humanLanguage && !kind) push('human-language', 0, 'Translating text into a human language is not a code campaign.')
  if (fileFormat && !kind) push('file-format', 0, 'Converting between file formats is not a code campaign.')

  // 2. Refactor verb with a scope word, in the same sentence.
  const refactorScope = read.sentences.some(sentence => !notCode.has(sentence) && REFACTOR_VERB.test(sentence) && PROJECT_SCOPE.test(sentence))
  if (refactorScope) {
    push('refactor-scope', WEIGHTS.refactorScope, 'You asked for one change across the whole code base.')
    kind ??= 'refactor'
    adapter ??= 'refactor:in-place'
  }
  const core = signals.some(signal => signal.points > 0)
  // The whole code base in so many words with both sides named: an incidental identifier or code
  // span does not narrow it ("the code" or "the program" alone is not enough: it can be one file's).
  const wholeCodebase = WHOLE_CODEBASE.test(read.prose)
  const explicitPair = signals.some(signal => signal.id === 'pair' || signal.id === 'construct-pair')
  // "Convert this package ..." where the workspace is that one package: the whole project (L6).
  // Only without a scale phrase (one +15 at most), so the narrow check's wide flag is the project
  // scope alone here (`projectScope || scale !== null` with scale null). The package must be the
  // object of the core verb, and a library swap alone never makes it the workspace.
  const swapOnly = core && signals.every(signal => signal.points <= 0 || signal.id === 'library-swap')
  const rootPackage = scale === null && summary?.rootPackage
    ? rootPackageIn(read, notCode, projectScope, compiled.dottedAliases, wholeCodebase && explicitPair, anchor, swapOnly)
    : null

  // 3. Request-level modifiers (only for a campaign-shaped request).
  if (core && scale !== null) push('scale', WEIGHTS.scale, scaleText(scale))
  else if (core && rootPackage !== null && summary?.rootPackage) {
    push('scale', WEIGHTS.scale, `The request covers the whole ${rootPackage}: this workspace is that ${rootPackage} (${summary.rootPackage} at its root).`)
  }
  if (core && VERIFICATION.test(read.prose)) push('verification', WEIGHTS.verification, 'You asked for identical behaviour, which needs output checks.')
  const wide = projectScope || moduleScope || scale !== null || rootPackage !== null
  const narrow: NarrowReason = narrowReason(read, wide, compiled.dottedAliases, wholeCodebase && explicitPair)
  const question = isQuestion(read.sentences)
  if (question) push('question', WEIGHTS.narrow, 'The request is a question or asks for advice, not for the work itself.')
  else if (narrow) push('narrow', WEIGHTS.narrow, narrowText(narrow))
  const namedSource = signals.some(signal => signal.id === 'pair')
  if (GREENFIELD.test(read.prose) && !namedSource) push('greenfield', WEIGHTS.greenfield, 'The request is for new code, not for existing code.')

  // 4. Workspace evidence.
  if (core && summary) workspaceSignals(summary, sides, kind ?? 'refactor', compiled, push)

  let points = 0
  for (const signal of signals) points += signal.points
  points = Math.min(100, Math.max(0, points))
  const finalKind: IntentKind = kind ?? (verbSentences.length > 0 ? 'translation' : 'refactor')
  signals.sort((a, b) => b.points - a.points)
  return {
    track: 'campaign',
    score: points / 100,
    points,
    kind: finalKind,
    pair: sides ? { from: sides.from.name, to: sides.to.name } : null,
    sides,
    adapter: core ? adapter : null,
    // A generic project word ("the code") widens the scope only when nothing narrowed the request.
    scope: scopeOf(narrow, question, projectScope || scale !== null || rootPackage !== null || wholeCodebase || (projectWord && narrow === null), moduleScope),
    signals,
    core,
  }
}

function scaleText(phrase: string): string {
  if (/^\d/u.test(phrase) || /^(?:all|about)\s+\d/iu.test(phrase)) return `The request names a large size: ${phrase}.`
  const lead = /^(?:whole|entire|full)\b/iu.test(phrase) ? 'the ' : ''
  return `The request covers ${lead}${phrase}.`
}

function narrowText(reason: Exclude<NarrowReason, null>): string {
  if (reason === 'snippet') return 'The request is about a pasted snippet.'
  if (reason === 'file') return 'The request is about one file.'
  return 'The request is about one function or symbol.'
}

function scopeOf(narrow: NarrowReason, question: boolean, project: boolean, module: boolean): Scope {
  if (narrow !== null && !project && !module) return 'unit'
  if (question && !project && !module) return 'unit'
  if (project) return 'project'
  return 'module'
}

function workspaceSignals(
  summary: WorkspaceSummary,
  sides: { from: PairSide; to: PairSide } | null,
  kind: IntentKind,
  compiled: CompiledTable,
  push: (id: SignalId, points: number, text: string) => void,
): void {
  const fromEntry = sides ? compiled.byId.get(sides.from.id.split('@')[0] ?? '') : undefined
  const toEntry = sides ? compiled.byId.get(sides.to.id.split('@')[0] ?? '') : undefined
  let absent = false
  if (kind === 'translation' && fromEntry) {
    const ids = languageIdsOf(compiled, fromEntry.id)
    const stats = statsOf(summary, ids)
    const hosts = ids.map(id => compiled.byId.get(id)?.name ?? id).join('/')
    const label = fromEntry.kind === 'framework' ? `${fromEntry.name} (${hosts})` : fromEntry.name
    if (stats.lines >= SIZEABLE.lines || stats.files >= SIZEABLE.files) {
      push('source-sizeable', WEIGHTS.sourceSizeable, `The workspace has ${formatCount(stats.lines)} lines of ${label} in ${formatCount(stats.files)} files.`)
    } else if (stats.files === 0 && !summary.truncated && ids.length > 0) {
      absent = true
      push('source-absent', WEIGHTS.sourceAbsent, `No ${label} files were found in this workspace.`)
    }
    if (!absent && toEntry && toEntry.id !== fromEntry.id) {
      const fresh = freshTarget(summary, toEntry, compiled, stats.files)
      if (fresh) push('fresh-target', WEIGHTS.freshTarget, fresh)
    }
  } else {
    const { files, lines } = summary.code
    if (lines >= SIZEABLE.lines || files >= SIZEABLE.files) {
      push('source-sizeable', WEIGHTS.sourceSizeable, `The workspace has ${formatCount(lines)} lines of code in ${formatCount(files)} files.`)
    } else if (files === 0 && !summary.truncated) {
      absent = true
      push('source-absent', WEIGHTS.sourceAbsent, 'No source code was found in this workspace.')
    }
  }
  if (summary.buildSystems.length > 0) {
    push('build-system', WEIGHTS.buildSystem, `A build system was found (${summary.buildSystems.slice(0, 3).join(', ')}).`)
  }
}

/** "+0.05 if the target scaffolding is absent or partial" (a fresh migration); null when it is neutral. */
function freshTarget(summary: WorkspaceSummary, target: LanguageEntry, compiled: CompiledTable, sourceFiles: number): string | null {
  const targetFiles = statsOf(summary, languageIdsOf(compiled, target.id)).files
  if (target.kind === 'language' && target.scaffold && target.scaffold.length > 0) {
    if (!hasProjectFile(summary, target.scaffold)) return `There is no ${target.name} project here yet.`
    if (targetFiles * 10 < sourceFiles) return `The ${target.name} side is only started.`
    return null
  }
  if (target.kind === 'language' && targetFiles === 0) return `There is no ${target.name} code here yet.`
  return null
}
