/**
 * Reading a request the way the scorers need it: pasted code separated from prose, the prose cut
 * into sentences, and the shared word lists (scope, scale, verification, questions, narrow work).
 * Every pattern is bounded (no nested open quantifiers), so a long message costs linear time.
 * Pure, no Node imports.
 */

/** Characters of prose the scorers read; the rest of a very long message is ignored. */
export const MAX_PROSE = 8000
/** Characters of raw input looked at in total (code blocks included). */
export const MAX_INPUT = 40000
/** A pasted block shorter than this is a snippet (maps/translation.md 3.1: "a pasted block < 200 lines"). */
export const SNIPPET_LINES = 200

export interface Prose {
  /** The text without pasted code; inline code spans are replaced by the word `CODESPAN`. */
  prose: string
  sentences: string[]
  /** Lines of pasted code (fenced blocks and code-shaped runs). */
  codeLines: number
  /** Inline code spans. */
  inlineCode: number
  /** The first inline code spans (at most `MAX_SPANS`), kept for the narrow-work check. */
  spans: InlineSpan[]
  words: number
}

export interface InlineSpan {
  /** The text between the backticks, trimmed. */
  text: string
  /** The span follows "in", "inside" or "within" ("in `parser.cpp`", "inside `parse_header`"). */
  afterIn: boolean
}

/** Inline code spans kept with their text; the rest are only counted. */
export const MAX_SPANS = 32

const FENCE = /```[^\n]*\n([\s\S]*?)(?:\n```|$)/gu
const INLINE = /`[^`\n]{1,200}`/gu
const SPAN_AFTER_IN = /\b(?:in|inside|within)\s+(?:the\s+)?(?:file\s+)?$/iu
const CODE_LINE = /^(?:\t|\s{4,})\S|[;{}]\s*$|^\s*(?:#include\b|#define\b|import\s+\S|from\s+\S+\s+import\b|def\s+\w|fn\s+\w|func\s+\w|class\s+\w+\s*[:({]|public\s|private\s|static\s|let\s+\w+\s*=|const\s+\w+\s*=|var\s+\w+\s*=|return\b|\}\s*else\b)/u

/** Reads a message: pasted code out, prose in sentences. */
export function readProse(text: string): Prose {
  let raw = text.length > MAX_INPUT ? text.slice(0, MAX_INPUT) : text
  if (raw.includes('\r')) raw = raw.replace(/\r\n?/gu, '\n')
  let codeLines = 0
  raw = raw.replace(FENCE, (_all, body: string) => {
    codeLines += body.length === 0 ? 0 : body.split('\n').length
    return '\n'
  })
  // Unfenced code: a run of at least three code-shaped lines (blank lines inside the run allowed).
  const lines = raw.split('\n')
  const keep: string[] = []
  let run: string[] = []
  let shaped = 0
  const flush = (): void => {
    if (shaped >= 3) codeLines += shaped
    else keep.push(...run)
    run = []
    shaped = 0
  }
  for (const line of lines) {
    if (CODE_LINE.test(line)) { run.push(line); shaped += 1; continue }
    if (line.trim() === '' && run.length > 0) { run.push(line); continue }
    flush()
    keep.push(line)
  }
  flush()
  let inlineCode = 0
  const spans: InlineSpan[] = []
  let prose = keep.join('\n').replace(INLINE, (span: string, offset: number, whole: string) => {
    inlineCode += 1
    if (spans.length < MAX_SPANS) {
      spans.push({ text: span.slice(1, -1).trim(), afterIn: SPAN_AFTER_IN.test(whole.slice(Math.max(0, offset - 24), offset)) })
    }
    return ' CODESPAN '
  })
  if (prose.length > MAX_PROSE) prose = prose.slice(0, MAX_PROSE)
  const sentences = prose
    .split(/(?<=[.!?;])\s+|\n+/u)
    .map(sentence => sentence.trim())
    .filter(sentence => sentence.length > 0)
  const words = prose.split(/\s+/u).filter(word => /\w/u.test(word)).length
  return { prose, sentences, codeLines, inlineCode, spans, words }
}

// ---------------------------------------------------------------------------------------------
// Word lists shared by the campaign and the general scorer

/** "port", "convert", "rewrite", "migrate" ... and their nouns. */
export const TRANSLATION_VERB = /\b(?:port(?:s|ed|ing)?|convert(?:s|ed|ing)?|conversion|translat(?:e|es|ed|ing|ion)|re-?writ(?:e|es|ing|ten)|rewrote|re-?implement(?:s|ed|ing|ation)?|migrat(?:e|es|ed|ing|ion)|mov(?:e|es|ed|ing)|transpil(?:e|es|ed|ing)|switch(?:es|ed|ing)?|upgrad(?:e|es|ed|ing)|redo|recode)\b/iu

/** Verbs of a systematic change. */
export const REFACTOR_VERB = /\b(?:refactor(?:s|ed|ing)?|renam(?:e|es|ed|ing)|replac(?:e|es|ed|ing)|chang(?:e|es|ed|ing)|updat(?:e|es|ed|ing)|upgrad(?:e|es|ed|ing)|moderni[sz](?:e|es|ed|ing)|migrat(?:e|es|ed|ing)|swap(?:s|ped|ping)?|switch(?:es|ed|ing)?|rework(?:s|ed|ing)?|restructur(?:e|es|ed|ing)|reorgani[sz](?:e|es|ed|ing)|standardi[sz](?:e|es|ed|ing)|convert(?:s|ed|ing)?|remov(?:e|es|ed|ing)|deprecat(?:e|es|ed|ing)|clean(?:s|ed|ing)?\s+up)\b/iu

const SCOPE_NOUN = '(?:files?|modules?|packages?|crates?|class(?:es)?|components?|services?|call\\s?sites?|callers|uses?|usages?|occurrences?|instances?|places?|references?|imports?|endpoints?|handlers?|tests?|functions?|methods?|ids?|types?|structs?|director(?:y|ies)|folders?|projects?|repos?|screens?|pages?|views?|controllers?|models?|headers?|sources?|libraries|apis?)'
const PROJECT_NOUN = '(?:code\\s?base|codebase|project|repo(?:sitory)?|app(?:lication)?|program|system|tree|source(?:\\s+tree)?|monorepo|solution|product|code)'

/** A scope word of a repo-wide change: "every file", "across the repo", "the whole codebase". */
export const PROJECT_SCOPE = new RegExp([
  `\\b(?:whole|entire|full)\\s+${PROJECT_NOUN}\\b`,
  `\\b(?:all|every)\\s+(?:of\\s+)?(?:the\\s+|our\\s+)?(?:[\\w-]+\\s+){0,2}?${SCOPE_NOUN}\\b`,
  '\\beverywhere\\b',
  `\\bacross\\s+(?:the\\s+|our\\s+|all\\s+|every\\s+)?(?:whole\\s+|entire\\s+)?(?:${PROJECT_NOUN}|modules?|services?|files?|board|packages?)\\b`,
  `\\bthroughout\\s+(?:the\\s+|our\\s+)?(?:whole\\s+|entire\\s+)?${PROJECT_NOUN}\\b`,
  '\\b(?:repo|codebase|code-base|project|org)-wide\\b',
  '\\bglobally\\b',
  "\\b(?:the|our|this)\\s+(?:code\\s?base|codebase|repo(?:sitory)?|monorepo)\\b(?!'s|\\s+(?:readme|description|settings|name|url|link|docs?|wiki|licen[cs]e|config(?:uration)?|owner|permissions?)\\b)",
].join('|'), 'iu')

/** Module-level scope words, or a directory path such as `src/net`. */
export const MODULE_SCOPE = /\b(?:modules?|packages?|crates?|librar(?:y|ies)|subsystems?|components?|services?|layers?|engine|pipeline|backend|frontend|director(?:y|ies)|folders?|subprojects?|plugins?|drivers?|server|client|sdk|core)\b(?!\.\w)|(?:^|[\s(])(?:\.{0,2}\/)?(?:src|lib|libs|app|apps|pkg|cmd|internal|include|modules|packages|crates|core|server|client|engine|services|components|source|sources|test|tests)\/[\w./-]*/iu

/** The prose names the code base as a whole ("the codebase", "our project", "the repo"). */
export const PROJECT_WORD = /\b(?:code\s?base|codebase|repo(?:sitory)?|monorepo|(?:the|our|this|whole|entire)\s+(?:project|app(?:lication)?|code|program|system))\b/iu

/**
 * The prose names the whole code base in so many words ("the codebase", "the repo", "our project",
 * "the entire app"), stricter than `PROJECT_WORD`: "the code", "this program" or "the system" can
 * mean one file's code, so they never lift the narrow-work check.
 */
export const WHOLE_CODEBASE = /\b(?:code\s?base|codebase|repo(?:sitory)?|monorepo|(?:our|whole|entire)\s+(?:project|app(?:lication)?))\b/iu

/** Explicit scale: a large number of lines or files, or "the whole project". */
const SCALE_NUMBER = /\b(\d{1,3}(?:[.,]\d{3})+|\d+(?:\.\d+)?)\s*(k|m|thousand|million)?\+?\s*(lines?|loc|sloc|kloc|files?|source files|modules?|classes|functions|packages|crates)\b/giu
const SCALE_WORDS = new RegExp([
  '\\b(?:thousands|millions|tens of thousands|hundreds of thousands)\\s+of\\s+(?:lines|files|modules|loc)\\b',
  '\\bhundreds\\s+of\\s+(?:files|modules|classes|packages)\\b',
  `\\b(?:whole|entire|full)\\s+${PROJECT_NOUN}\\b`,
  '\\ball\\s+(?:of\\s+)?(?:the|our)\\s+code\\b',
  '\\b(?:large|huge|massive|big)\\s+(?:code\\s?base|codebase|legacy\\s+code\\s?base|project|monorepo)\\b',
].join('|'), 'iu')

/** Returns the phrase that names a large scale, or null. */
export function scalePhrase(prose: string): string | null {
  SCALE_NUMBER.lastIndex = 0
  for (let match = SCALE_NUMBER.exec(prose); match; match = SCALE_NUMBER.exec(prose)) {
    const raw = match[1] ?? '0'
    const digits = /^\d{1,3}(?:[.,]\d{3})+$/u.test(raw) ? raw.replace(/[.,]/gu, '') : raw
    let value = Number.parseFloat(digits)
    const unit = (match[2] ?? '').toLowerCase()
    if (unit === 'k' || unit === 'thousand') value *= 1000
    if (unit === 'm' || unit === 'million') value *= 1_000_000
    const noun = (match[3] ?? '').toLowerCase()
    if (noun === 'kloc') value *= 1000
    const isLines = /^(?:lines?|loc|sloc|kloc)$/u.test(noun)
    if ((isLines && value >= 1000) || (!isLines && value >= 20)) return match[0].trim()
  }
  const words = SCALE_WORDS.exec(prose)
  return words ? words[0].trim() : null
}

/** Words that ask for equivalent behaviour. */
export const VERIFICATION = /\b(?:keep(?:s|ing)?\s+(?:the\s+)?(?:behaviou?r|output|semantics|results?)\s+(?:identical|the same|unchanged|equivalent)|(?:identical|same|unchanged|equivalent)\s+(?:behaviou?r|output|outputs|results|semantics)|behaviou?r(?:ally)?[- ](?:identical|equivalent|preserving)|equivalen(?:t|ce)|bit-for-bit|byte-for-byte|1:1|one-to-one|(?:don't|do not|without)\s+break(?:ing)?(?:\s+(?:the|any))?\s+(?:tests?|anything|behaviou?r|builds?)|tests?\s+(?:still\s+)?pass(?:ing)?|keep(?:s|ing)?\s+(?:\w+\s+)?(?:working|passing)|still\s+works?|memory[- ]safe(?:ty)?|safe\s+rust|no\s+regressions?|feature\s+parity|parity)\b/iu

/** Asking for advice or a comparison, anywhere in the main sentence. */
const ADVICE_ANY = /\b(?:how\s+(?:would|do|can|should|could|does)\s+(?:i|we|one|it)|what(?:['’]s|\s+is|\s+are)\s+the\s+(?:best|difference|differences|equivalent|\w+\s+equivalent|pros|cons|tradeoffs?|trade-offs?)|pros\s+and\s+cons|should\s+(?:we|i)\b|is\s+it\s+(?:worth|possible|a\s+good\s+idea|better)|would\s+it\s+(?:make\s+sense|be\s+(?:better|worth))|difference\s+between|thoughts\s+on|your\s+opinion|advice\s+on|recommend(?:ation)?s?\s+for|what\s+do\s+you\s+think)\b/iu
/** Asking for an explanation: only when the main sentence starts with it ("Port it and explain each change" is work). */
const ADVICE_LEAD = /^(?:explain|describe|summari[sz]e|compare|tell\s+me\s+(?:about|why|how|what)|walk\s+me\s+through|help\s+me\s+understand)\b/iu
const QUESTION_LEAD = /^(?:what|why|how|which|when|where|who|whose|is|are|does|do|did|should|has|have|was|were|isn't|aren't|doesn't)\b/iu
const REQUEST_LEAD = /^(?:(?:can|could|would|will)\s+you|please)\b/iu
const REQUEST_STRIP = /^(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?|please\s+)/iu

/** The main request (first sentence) is a question or asks for advice or an explanation. */
export function isQuestion(sentences: readonly string[]): boolean {
  const first = sentences[0]
  if (first === undefined) return false
  if (ADVICE_ANY.test(first) || ADVICE_LEAD.test(first.replace(REQUEST_STRIP, ''))) return true
  if (REQUEST_LEAD.test(first)) return false
  return QUESTION_LEAD.test(first) && /\?\s*$/u.test(first)
}

/** "this function", "the parse_header function", "the following snippet". */
const NARROW_WORDS = /\b(?:this|that|the\s+following|the\s+below)\s+(?:function|method|snippet|code\s+snippet|class|struct|enum|interface|line|lines|block|loop|test|variable|file|expression|query|regex|script|macro|constant|type|signature|bug)\b|\bthe\s+[\w:.]+\s+(?:function|method|class|struct|enum|interface|macro|constant|variable|test)\b|\bone[- ]liner\b|\bthis\s+code\b/iu
const SNAKE = /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/u
const CAMEL = /\b[a-z]+[A-Z][A-Za-z0-9]*\b/u
const QUALIFIED = /\b\w+::\w+|\b\w+\(\)/u
const FILE_EXT = '(?:c|cc|cpp|cxx|h|hh|hpp|rs|go|py|js|jsx|mjs|ts|tsx|java|kt|cs|swift|rb|php|scala|lua|m|mm|sh|ps1|json|ya?ml|toml|md|txt|html|css|sql|xml)'
const FILE_REF = new RegExp(`(?<![\\w/])[\\w./-]*\\w\\.${FILE_EXT}\\b`, 'giu')
const FILE_IN = new RegExp(`\\b(?:in|inside|within)\\s+(?:the\\s+)?(?:file\\s+)?((?<![\\w/])[\\w./-]*\\w\\.${FILE_EXT})\\b`, 'giu')
/** A whole code span that is a file name (`parser.cpp`, `src/utils.py`). */
const FILE_NAME = new RegExp(`^[\\w./-]*\\w\\.${FILE_EXT}$`, 'iu')
const BROAD = /\b(?:across|throughout|everywhere|whole|entire|(?:repo|codebase|code-base|project)-wide)\b|\b(?:all|every)\s+(?:the\s+|our\s+)?(?:files|modules|packages|crates|services|directories|folders)\b/iu
const NOT_SYMBOLS = new Set(['macos', 'ios', 'ipados', 'iphone', 'ipad', 'icloud', 'ebay', 'jquery', 'grpc', 'mtls', 'vcpu', 'devops'])

export type NarrowReason = 'snippet' | 'symbol' | 'file' | null

/**
 * Why a request is about one function, file or snippet, or null. A named symbol or file only
 * counts when the prose names no wider scope ("every call to old_log() across the repo" is wide).
 *
 * The explicit checks (a pasted snippet, "in <file>", "this function", "the X function", and a
 * code span that is a file name or follows "in"/"inside"/"within": "the code in `parser.cpp`")
 * always apply. The implicit ones (any other inline code span, a bare file name, a snake_case,
 * camelCase or qualified name) are skipped when `wholeProject` is set: the caller passes it when the
 * prose names the whole code base in so many words (`WHOLE_CODEBASE`) and both sides of a pair are
 * named, so "Convert our project from JavaScript to TypeScript with strictNullChecks enabled" is not
 * narrowed by its option name, nor "Port our app from C++ to Rust and use `cxx` for the bridge".
 */
export function narrowReason(read: Prose, wide: boolean, dottedAliases: ReadonlySet<string>, wholeProject = false): NarrowReason {
  if (read.codeLines > 0 && read.codeLines < SNIPPET_LINES) return 'snippet'
  const fileSpan = (span: InlineSpan): boolean => FILE_NAME.test(span.text) && !dottedAliases.has(span.text.toLowerCase())
  // "Update all imports in main.rs": a change confined to one named file, unless the prose says it is broad.
  if (!BROAD.test(read.prose)) {
    FILE_IN.lastIndex = 0
    for (let match = FILE_IN.exec(read.prose); match; match = FILE_IN.exec(read.prose)) {
      if (!dottedAliases.has((match[1] ?? '').toLowerCase())) return 'file'
    }
    if (read.spans.some(span => span.afterIn && fileSpan(span))) return 'file'
  }
  if (wide) return null
  if (NARROW_WORDS.test(read.prose)) return 'symbol'
  // A code span that names a file, or names the one place the work happens ("in `parse_header`").
  for (const span of read.spans) {
    if (fileSpan(span)) return 'file'
    if (span.afterIn) return 'symbol'
  }
  if (wholeProject) return null
  if (read.inlineCode > 0) return 'symbol'
  FILE_REF.lastIndex = 0
  for (let match = FILE_REF.exec(read.prose); match; match = FILE_REF.exec(read.prose)) {
    if (!dottedAliases.has(match[0].toLowerCase())) return 'file'
  }
  if (SNAKE.test(read.prose) || QUALIFIED.test(read.prose)) return 'symbol'
  const camel = CAMEL.exec(read.prose)
  if (camel && !NOT_SYMBOLS.has(camel[0].toLowerCase())) return 'symbol'
  return null
}

/** New code with no existing source ("write a new", "from scratch", "create an app"). */
export const GREENFIELD = /\b(?:write|create|build|make|start|scaffold|bootstrap|generate|set\s+up)\s+(?:me\s+|us\s+)?(?:a|an)\s+(?:brand[- ])?new\b|\bfrom\s+scratch\b|\bgreenfield\b|\bnew\s+(?:project|app|application|repo|crate|service|cli)\b|\bcreate\s+(?:a|an)\s+(?:app|application|project|cli|tool|website|game|service|library)\b/iu

/** Formats an integer the way the pane does (`toLocaleString('en-US')`, done by hand for Node builds without ICU). */
export function formatCount(value: number): string {
  const whole = Math.max(0, Math.round(value))
  return String(whole).replace(/\B(?=(\d{3})+(?!\d))/gu, ',')
}

/** Truncates text to a cap, ending with an ellipsis when cut. */
export function cap(text: string, max: number): string {
  if (text.length <= max) return text
  return `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…`
}
