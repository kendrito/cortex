/**
 * The kit-string neutraliser (MASTER-PLAN A.6, measure 2). The vendored kit is byte-identical to
 * its source, and some of its text names other agent products, their makers or their adapter
 * ids. Every kit string the pane shows (findings, blocking messages, human next steps, approval
 * commands and questions, kit error text, problem cards, handoff agent names) passes through
 * `neutralize` before it enters the snapshot body (findings and blocking messages through
 * `kitMessage`, which first cuts the human-only kit commands, `cutHumanCommands`):
 *
 * - a product name becomes "the agent" (an article in front of it is absorbed, a possessive kept);
 * - a maker's name becomes "provider";
 * - an adapter or executor id, or a product word written all in lower case on its own (the way
 *   configuration values and command flags spell an adapter), becomes "agent adapter";
 * - a name joined into an identifier (`$AIDLC_CLAUDE_BIN`, `[orchestration.codex]`, `--codex`,
 *   `CodexExecutor`) is replaced inside it, in the same letter case ("AGENT", "agent", "Agent");
 * - names joined only by slashes (`Claude/Codex`) are prose, read as the first name.
 *
 * File paths are data and are left exactly as they are (`isPathToken`): a URL; a token that starts
 * like a path (drive letter, `/`, `\`, `~`, `./`, `../`, or a dot entry such as `.claude`); a token
 * with a slash or backslash where at least one segment is not itself a bare name; a file name with
 * a known extension (`CLAUDE.md`, `codex.exe`, `*.toml`). A dotted token without a known extension
 * (`orchestration.codex`) is not a path. A name is never left because only part of it lies in a
 * path token: a name of two words whose second word is a path (`Claude code.exe`) or whose first
 * word is the tail of one (`.claude Code`) is read as its first word alone, which is replaced
 * outside a path and kept inside one. The function is pure, idempotent, and returns its input
 * string itself when there is nothing to change.
 */

/** Product names, matched in any letter case; a two-word name wins over its first word. */
export const PRODUCT_NAMES: readonly string[] = ['Claude Code', 'Claude', 'Codex']
/** Maker names, matched in any letter case. */
export const COMPANY_NAMES: readonly string[] = ['Anthropic', 'OpenAI', 'DeepSeek']
/** Adapter and executor ids, as the kit spells them in configuration and messages (`_` matches `-` too). */
export const ADAPTER_IDS: readonly string[] = ['claude-code', 'claude-headless', 'codex-headless']
/** Every name above, for probes and tests (case-insensitive). */
export const NEUTRAL_WORDS: readonly string[] = [...PRODUCT_NAMES, ...COMPANY_NAMES, ...ADAPTER_IDS]

/**
 * A word as a case-insensitive pattern written out per letter (`[cC][lL]...`), so the regexes
 * below need no `i` flag and their look-arounds can tell letter case apart (camel-case joins).
 * A space matches any whitespace run; a hyphen matches `-` or `_`.
 */
const anyCase = (word: string): string => [...word].map(ch => {
  if (ch === ' ') return '\\s+'
  if (ch === '-') return '[-_]'
  if (/[A-Za-z]/u.test(ch)) return `[${ch.toLowerCase()}${ch.toUpperCase()}]`
  return ch.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}).join('')
const alternation = (words: readonly string[]): string => [...words].sort((a, b) => b.length - a.length).map(anyCase).join('|')

/** Fast test: does the text name anything at all? */
const ANY = new RegExp(alternation(NEUTRAL_WORDS), 'u')
/** A slash-separated segment that is a bare name. */
const NAME_SEGMENT = new RegExp(`^(?:${alternation(NEUTRAL_WORDS)})$`, 'u')

/** Start of a name: no letter or digit before it, or a camel-case join (`omitClaude`). */
const NAME_START = '(?:(?<![A-Za-z0-9])|(?<=[a-z0-9])(?=[A-Z]))'
/**
 * End of a one-word name: no letter or digit after it, or a camel-case join (`CodexExecutor`).
 * A name of two words ends only where no letter or digit follows, so it never ends on a camel-case
 * join inside a longer word (`claude CoDeX` is the one-word name `claude`, then `CoDeX`).
 */
const NAME_END = '(?:(?![A-Za-z0-9])|(?<=[a-z])(?=[A-Z]))'
const WORDS_END = '(?![A-Za-z0-9])'
const isMultiWord = (word: string): boolean => /\s/u.test(word)
/** The names of one kind as a pattern; `multiWord` false leaves the names of two or more words out. */
function namePattern(words: readonly string[], multiWord: boolean): string {
  const single = `(?:${alternation(words.filter(word => !isMultiWord(word)))})${NAME_END}`
  const multi = words.filter(isMultiWord)
  return multiWord && multi.length > 0 ? `(?:${alternation(multi)})${WORDS_END}|${single}` : single
}
/**
 * One pass over the text. Ids come first in the alternation, so an id is never read as a product
 * name followed by "-code"; an id is not followed by `-` either.
 */
const namesSource = (multiWord: boolean): string =>
  `(?:(?<![A-Za-z0-9])(?<article>[tT][hH][eE]|[aA][nN]?)\\s+)?${NAME_START}` +
  `(?:(?<id>${alternation(ADAPTER_IDS)})(?:(?![A-Za-z0-9-])|(?<=[a-z])(?=[A-Z]))` +
  `|(?<product>${namePattern(PRODUCT_NAMES, multiWord)})` +
  `|(?<maker>${namePattern(COMPANY_NAMES, multiWord)}))` +
  `(?<possessive>'s|’s)?`
const NAMES = new RegExp(namesSource(true), 'gu')
/**
 * The same pass with one-word names only, run at the start of a match whose name of two words
 * reaches into a path token (`Claude code.exe`, `.claude Code`): the first word is then read alone.
 */
const SINGLE_NAMES = new RegExp(namesSource(false), 'yu')
/** Names joined only by slashes or backslashes (`Claude/Codex`): prose, read as the first name. */
const SLASHED_NAMES = new RegExp(
  `(?<![A-Za-z0-9_./\\\\-])(${alternation(NEUTRAL_WORDS)})(?:[/\\\\](?:${alternation(NEUTRAL_WORDS)}))+(?![A-Za-z0-9_/\\\\-]|\\.[A-Za-z0-9])`,
  'gu',
)

/** File extensions that make a dotted token a file name (lower case). */
const FILE_EXTENSIONS: ReadonlySet<string> = new Set([
  'md', 'markdown', 'txt', 'rst', 'toml', 'json', 'jsonl', 'yaml', 'yml', 'ini', 'cfg', 'conf', 'env', 'lock', 'log',
  'py', 'pyc', 'pyi', 'js', 'mjs', 'cjs', 'ts', 'mts', 'cts', 'tsx', 'jsx', 'sh', 'bash', 'zsh', 'fish', 'ps1', 'psm1', 'cmd', 'bat',
  'exe', 'dll', 'so', 'dylib', 'app', 'bin', 'html', 'htm', 'css', 'xml', 'csv', 'tsv', 'sql', 'db', 'sqlite', 'zip', 'gz', 'tgz',
  'tar', 'whl', 'rs', 'go', 'java', 'kt', 'rb', 'c', 'h', 'cpp', 'hpp', 'cs', 'swift', 'png', 'jpg', 'jpeg', 'gif', 'svg', 'pdf',
  'patch', 'diff', 'bak', 'tmp', 'out', 'pem', 'key', 'crt',
])

/** A token that is a file path, a URL or a file name: left as it is. */
export function isPathToken(token: string): boolean {
  const bare = token.replace(/^[("'`[<{]+|[)"'`\]>},.;:!?]+$/gu, '')
  if (bare.length === 0) return false
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//u.test(bare)) return true
  if (/^(?:[A-Za-z]:[\\/]|[\\/~]|\.{1,2}(?:[\\/]|[A-Za-z0-9_]))/u.test(bare)) return true
  if (/[\\/]/u.test(bare)) return !bare.split(/[\\/]+/u).filter(part => part.length > 0).every(part => NAME_SEGMENT.test(part))
  const extension = /\.([A-Za-z][A-Za-z0-9]{0,7})$/u.exec(bare)
  return extension !== null && FILE_EXTENSIONS.has(extension[1]!.toLowerCase())
}

/** Character ranges of path tokens in `text`. */
function pathRanges(text: string): [number, number][] {
  const ranges: [number, number][] = []
  const token = /\S+/gu
  for (let match = token.exec(text); match !== null; match = token.exec(text)) {
    if (isPathToken(match[0])) ranges.push([match.index, match.index + match[0].length])
  }
  return ranges
}

/** True when the character before `index` (spaces skipped) ends a sentence, or there is none. */
function sentenceStart(text: string, index: number): boolean {
  let i = index - 1
  while (i >= 0 && /\s/u.test(text[i]!)) i--
  return i < 0 || '.!?:\n'.includes(text[i]!)
}

interface NameGroups { id?: string; article?: string; product?: string; maker?: string; possessive?: string }

const WORD_CHAR = /[A-Za-z0-9]/u

/** `plain` in the letter case of `original`: all capitals, a capital first, or lower case. */
function inCaseOf(original: string, plain: string): string {
  if (!/[a-z]/u.test(original)) return plain.toUpperCase()
  if (/^[A-Z]/u.test(original)) return `${plain.charAt(0).toUpperCase()}${plain.slice(1)}`
  return plain
}

/** The text with every product, maker and adapter name replaced outside file paths. */
export function neutralize(text: string): string {
  if (!ANY.test(text)) return text
  const base = text.replace(SLASHED_NAMES, (_match: string, first: string) => first)
  const paths = pathRanges(base)
  const inPath = (from: number, to: number): boolean => paths.some(([start, end]) => from < end && to > start)
  /** The path range that holds all of [from, to), if one does. */
  const holdingPath = (from: number, to: number): [number, number] | undefined => paths.find(([start, end]) => from >= start && to <= end)
  // A manual pass, so a name is never skipped because only part of it lies in a path token: a name
  // of two words that reaches into one is read again as its first word alone. A one-word name lies
  // within one token, so it is either wholly inside a path (skipped to the path's end, never past
  // other text) or outside every path.
  const pieces: string[] = []
  let last = 0
  NAMES.lastIndex = 0
  for (let found = NAMES.exec(base); found !== null; found = NAMES.exec(base)) {
    let match: RegExpExecArray = found
    let range = nameRange(match)
    if (holdingPath(range[0], range[1]) === undefined && inPath(range[0], range[1])) {
      SINGLE_NAMES.lastIndex = match.index
      const single = SINGLE_NAMES.exec(base)
      if (single === null) { NAMES.lastIndex = match.index + 1; continue }
      match = single
      range = nameRange(match)
    }
    const path = holdingPath(range[0], range[1])
    if (path !== undefined) { NAMES.lastIndex = Math.max(path[1], match.index + 1); continue }
    if (inPath(range[0], range[1])) { NAMES.lastIndex = match.index + 1; continue }   // cannot happen; never loops
    pieces.push(base.slice(last, match.index), replaceName(base, match, inPath))
    last = match.index + match[0].length
    NAMES.lastIndex = last
  }
  if (pieces.length === 0 && base === text) return text
  pieces.push(base.slice(last))
  let out = pieces.join('')
  // "the agent agent" (a product name used before the word "agent") folds into one word.
  // Repeats fold in the same pass ("the agent agent agents" -> "the agents"), so a second call changes nothing.
  out = out.replace(/\b([Tt]he agent)(?:\s+agent\b)*\s+agent(s?)\b/gu, (_match: string, first: string, plural: string) => `${first}${plural}`)
  // "agent adapter adapter" (an id used before the word "adapter") folds the same way.
  out = out.replace(/\b(agent adapter)(?:\s+adapter\b)*\s+adapter(s?)\b/gu, (_match: string, first: string, plural: string) => `${first}${plural}`)
  return out
}

/** Where the name itself (no article, no possessive) lies in the text, as [start, end). */
function nameRange(found: RegExpExecArray): [number, number] {
  const groups = (found.groups ?? {}) as NameGroups
  const possessive = groups.possessive ?? ''
  const nameText = groups.id ?? groups.product ?? groups.maker ?? ''
  const nameAt = found.index + found[0].length - possessive.length - nameText.length
  return [nameAt, nameAt + nameText.length]
}

/** The replacement for one name match that lies outside every path. */
function replaceName(base: string, found: RegExpExecArray, inPath: (from: number, to: number) => boolean): string {
  const match = found[0]
  const offset = found.index
  const groups = (found.groups ?? {}) as NameGroups
  const possessive = groups.possessive ?? ''
  const nameText = groups.id ?? groups.product ?? groups.maker ?? ''
  const [nameAt, nameEnd] = nameRange(found)
  const before = base[nameAt - 1] ?? ''
  const after = base[nameEnd] ?? ''
  // Joined into an identifier (`_`, `-` or `.` before, `_` or `.` after, or a camel-case join):
  // replaced in place, in the name's own letter case; nothing around it changes.
  const joined = before === '_' || before === '-' || WORD_CHAR.test(before) || (before === '.' && WORD_CHAR.test(base[nameAt - 2] ?? ''))
    || (possessive === '' && (after === '_' || WORD_CHAR.test(after) || (after === '.' && WORD_CHAR.test(base[nameEnd + 1] ?? ''))))
  if (joined) {
    const plain = groups.id !== undefined ? `agent${nameText.includes('_') ? '_' : '-'}adapter` : groups.product !== undefined ? 'agent' : 'provider'
    return `${match.slice(0, nameAt - offset)}${inCaseOf(nameText, plain)}${possessive}`
  }
  // An "article" that is the tail of a path token stays with the path; only the name is replaced.
  const articleKept = groups.article !== undefined && inPath(offset, nameAt)
  const article = articleKept ? undefined : groups.article
  const prefix = article === undefined ? match.slice(0, nameAt - offset) : ''
  const start = article === undefined ? nameAt : offset
  // Capitalize only where the original was capitalized at the start of a sentence.
  const capital = sentenceStart(base, start) && /^[A-Z]/u.test(base.slice(start, start + 1))
  // An id keeps the article in front of it ("the claude-code runner" -> "the agent adapter runner").
  if (groups.id !== undefined) return `${match.slice(0, nameAt - offset)}agent adapter${possessive}`
  if (groups.product !== undefined) {
    const lowerWord = article === undefined && possessive === '' && !/\s/u.test(nameText) && nameText === nameText.toLowerCase()
    if (lowerWord) return `${prefix}agent adapter`
    return `${prefix}${capital ? 'The' : 'the'} agent${possessive}`
  }
  if (article !== undefined) return `${prefix}${capital ? 'The' : 'the'} provider${possessive}`
  return `${prefix}${capital ? 'Provider' : 'provider'}${possessive}`
}

/** The kit commands that create or seal a person's approval (the kit's resume.HUMAN_ONLY_RE). */
const HUMAN_ONLY = /\b(?:review\s+(?:approve|attest|init|finalize)|run\s+(?:approve|answer))\b/u
/** What stands in place of a cut command. */
export const HUMAN_STEP_TAIL = ' (a step for a person)'

/**
 * A kit message without the human-only kit commands it names (`! python aidlc/cli review init
 * --human ... finalize`, "re-approve with `aidlc review approve`"): cut before the first one,
 * together with the clause that introduces it (as the kit's resume._finding_text does), and ended
 * with `HUMAN_STEP_TAIL`. Those commands do not exist in a Cortex workspace (the person approves
 * in the pane), so neither the model nor the person is shown one. With no separator in front of
 * the command the cut falls back to the last sentence end. Pure and idempotent; a message that
 * names no such command is returned as the same string. Apply it before `neutralize`.
 */
export function cutHumanCommands(message: string): string {
  const match = HUMAN_ONLY.exec(message)
  if (match === null) return message
  let head = message.slice(0, match.index)
  let cut = -1
  for (const sep of [' \u2014 ', ' - ', '; ', ': ']) {
    cut = head.lastIndexOf(sep)
    if (cut > 0) break
  }
  if (cut <= 0) {
    const sentence = /^[\s\S]*[.!?](?=\s)/u.exec(head)
    cut = sentence === null ? -1 : sentence[0].length
  }
  if (cut > 0) head = head.slice(0, cut)
  head = head.replace(/[\s,;:!.`(\-]+$/u, '')
  // A bracket the cut left open is closed, so the sentence still reads.
  const open = (head.match(/[(]/gu)?.length ?? 0) - (head.match(/[)]/gu)?.length ?? 0)
  if (open > 0) head += ')'.repeat(open)
  return head.length === 0 ? 'A step for a person' : `${head}${HUMAN_STEP_TAIL}`
}

/** The kit text of a finding or a blocking message as the body carries it: human-only commands cut, names neutralised. */
export const kitMessage = (message: string): string => neutralize(cutHumanCommands(message))

/** `neutralize` for a nullable value. */
export const neutralizeOrNull = (text: string | null): string | null => (text === null ? null : neutralize(text))

/**
 * The names the text still holds outside file paths (for tests and probes); empty when clean.
 * A case-insensitive substring test over every token that is not a path, the same test the
 * banned-words probes and the kit-names report run, so a name inside an identifier is found too.
 */
export function namesOutsidePaths(text: string): string[] {
  const prose = text.split(/\s+/u).filter(token => token.length > 0 && !isPathToken(token)).join(' ').toLowerCase()
  return NEUTRAL_WORDS.filter(word => prose.includes(word.toLowerCase()))
}
