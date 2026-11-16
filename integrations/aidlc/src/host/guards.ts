/**
 * Guards in the kit's hook dialect (MASTER-PLAN A.3 "Failure handling", A.5 item 7, BACKPORT
 * section 6 #6747): how a Cortex tool call maps onto the payloads the kit's PreToolUse guards
 * read, the TypeScript prefilter that skips the Python guard for calls that cannot match, and how
 * a guard outcome becomes a verdict. Everything is pure except the last section, the pre-execute
 * chain (`guardChain`), which runs those checks in order through a port the runtime gives it.
 *
 *   - Shell tools become Bash/PowerShell with their command.
 *   - File tools become Write/Edit with their path, made absolute against the caller's directory.
 *   - `apply_patch` gives one payload per affected path (Add -> Write, Update and Delete -> Edit,
 *     a Move target -> Write); any deny denies the whole call. A patch that cannot be parsed is
 *     judged as a write to the workspace root.
 *   - The prefilter sends a call to the kit only when the kit's own rule could act on it (a
 *     superset of that rule, never a subset): a shell command that the kit's shell rule, read the
 *     way the kit reads it, could deny (`shellMayBeDenied`); a write under a `reviews` folder or
 *     the configured review folder, links resolved; for the push guard, a command its raw pattern
 *     names. Everything else skips the spawn (counted).
 */

import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { CAPS } from '../contract/index.js'
import type { KitCall, KitOutcome, RunOptions } from '../kit/index.js'
import { clip, cutHumanCommands, neutralize } from '../snapshot/index.js'
import { projectRoot } from './hub.js'
import { cutWaiverHints } from './internal.js'
import { applyPatchHunks, patchFiles } from './patch.js'
import type { AgentLike, GuardCall, GuardPayload, HostCounters, SessionLike, WriteCall } from './internal.js'
import type { JudgeResult } from './registries.js'

export type { GuardPayload } from './internal.js'

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

/** A tool's file path as the tool resolves it: relative paths against the caller's directory. */
export function absolutePath(value: unknown, cwd: string | undefined): string | undefined {
  const raw = text(value)
  return raw === undefined || cwd === undefined || isAbsolute(raw) ? raw : resolve(cwd, raw)
}

export interface PatchPaths { ok: boolean; add: string[]; update: string[]; remove: string[]; moveTo: string[] }

/**
 * The tool's parser (fs-patch `parse.ts`) trims with Unicode White_Space, which holds U+0085
 * (NEL); JS `trim()` and `\s` do not (and `\s` holds U+FEFF, which White_Space does not). The
 * host trims both sets, so whatever the tool reads as a frame or header line the host reads too.
 */
const BLANK_ENDS = /^[\s\p{White_Space}]+|[\s\p{White_Space}]+$/gu
const blankTrim = (value: string): string => value.replace(BLANK_ENDS, '')
/** The tool's own spelling of a header path: trailing White_Space removed, leading kept. */
const toolTrimEnd = (value: string): string => value.replace(/\p{White_Space}+$/u, '')

/**
 * A file header anywhere in the frame, indented or not (by `\s` or White_Space). The tool's
 * parser trims the blanks around a header outside an update hunk and reads a `*** Move to:` line
 * inside one, so matching every indented header (even one the tool would read as context) only
 * judges more. The rest of the line is `[^\n]+`, not `.+`: lines are split on `\n` only, as the
 * tool splits them, so a path holding U+2028 or U+2029 (which `.` does not match) is still read.
 */
const PATCH_HEADER = /^[\s\p{White_Space}]*\*\*\* (Add File|Update File|Delete File|Move to): ([^\n]+)$/u

/**
 * Paths an `apply_patch` input touches, by operation. `ok` is false when the text is not a patch
 * (no `*** Begin Patch` ... `*** End Patch` frame, or no file operation inside it). Every line
 * from the first Begin to the LAST End is read: an indented `*** End Patch` inside an update
 * hunk is context to the tool, not the end, so an operation after it is still judged. The
 * heredoc wrapper the tool accepts (`<<EOF` ... `EOF`) sits outside the frame and is skipped.
 * Lines split on `\r?\n` as the tool splits them (a lone CR stays inside its line and its path).
 */
export function patchPaths(input: string): PatchPaths {
  const out: PatchPaths = { ok: false, add: [], update: [], remove: [], moveTo: [] }
  const lines = input.split(/\r?\n/u)
  const begin = lines.findIndex(line => blankTrim(line) === '*** Begin Patch')
  let end = -1
  for (let i = lines.length - 1; i > begin; i--) if (blankTrim(lines[i]!) === '*** End Patch') { end = i; break }
  if (begin < 0 || end < 0) return out
  for (const line of lines.slice(begin + 1, end)) {
    const match = PATCH_HEADER.exec(line)
    if (match === null) continue
    const [, op, raw] = match as unknown as [string, string, string]
    const target = op === 'Add File' ? out.add : op === 'Update File' ? out.update : op === 'Delete File' ? out.remove : out.moveTo
    const path = blankTrim(raw)
    if (path === '') continue
    target.push(path)
    // The tool keeps a path's leading blanks and drops trailing White_Space; judge that spelling
    // too, and the one with trailing `\s` dropped, whenever they differ from the trimmed one.
    for (const kept of [toolTrimEnd(raw), raw.replace(/\s+$/u, '')]) if (kept !== '' && !target.includes(kept)) target.push(kept)
  }
  out.ok = out.add.length + out.update.length + out.remove.length > 0
  return out
}

/**
 * Every guard payload of one Cortex tool call (empty for a call no guard judges).
 * @param root - the workspace root an unparseable patch is judged against.
 */
export function mapToolCall(name: string, args: unknown, cwd?: string, root?: string): GuardPayload[] {
  const a = (args !== null && typeof args === 'object' ? args : {}) as Record<string, unknown>
  switch (name) {
    case 'bash':
    case 'terminal_send':
    case 'exec_command': {
      const command = text(a.command) ?? text(a.cmd) ?? text(a.input) ?? text(a.text)
      return command === undefined ? [] : [{ tool_name: 'Bash', tool_input: { command } }]
    }
    case 'pwsh': {
      const command = text(a.command)
      return command === undefined ? [] : [{ tool_name: 'PowerShell', tool_input: { command } }]
    }
    case 'write': {
      const file = absolutePath(a.file_path, cwd) ?? absolutePath(a.path, cwd)
      return file === undefined ? [] : [{ tool_name: 'Write', tool_input: { file_path: file } }]
    }
    case 'edit': {
      const file = absolutePath(a.file_path, cwd) ?? absolutePath(a.path, cwd)
      return file === undefined ? [] : [{ tool_name: 'Edit', tool_input: { file_path: file } }]
    }
    case 'str_replace_editor': {
      const file = absolutePath(a.path, cwd)
      if (file === undefined || a.command === 'view') return []
      return [{ tool_name: a.command === 'create' ? 'Write' : 'Edit', tool_input: { file_path: file } }]
    }
    case 'apply_patch': {
      const input = text(a.input) ?? text(a.patch) ?? ''
      const paths = patchPaths(input)
      const base = root ?? cwd
      if (!paths.ok) return base === undefined ? [] : [{ tool_name: 'Write', tool_input: { file_path: resolve(base) } }]
      const abs = (path: string): string => absolutePath(path, cwd) ?? path
      const out: GuardPayload[] = []
      const seen = new Set<string>()
      const push = (tool: 'Write' | 'Edit', path: string): void => {
        const file = abs(path)
        const key = `${tool}\u0000${file}`
        if (seen.has(key)) return
        seen.add(key)
        out.push({ tool_name: tool, tool_input: { file_path: file } })
      }
      for (const path of paths.add) push('Write', path)
      for (const path of paths.update) push('Edit', path)
      for (const path of paths.remove) push('Edit', path)
      for (const path of paths.moveTo) push('Write', path)
      return out
    }
    default:
      return []
  }
}

/** Paths a read tool names (for the credentials-file rule of A11); empty for other tools. */
export function readPaths(name: string, args: unknown, cwd?: string): string[] {
  const a = (args !== null && typeof args === 'object' ? args : {}) as Record<string, unknown>
  if (name === 'read' || name === 'read_image' || (name === 'str_replace_editor' && a.command === 'view')) {
    const file = absolutePath(a.file_path, cwd) ?? absolutePath(a.path, cwd)
    return file === undefined ? [] : [file]
  }
  return []
}

// ---- the kit's shell rule, read as the kit reads it -------------------------------------------
//
// A port of `harness_policy.py` `_command_denial` (kit/aidlc/cli/orchestration, the rule
// `aidlc review guard` applies to Bash and PowerShell payloads). The kit denies a shell command
// only when one of its readings holds a word that is, or as a glob could match, a command word
// (`review`, `run`) and a different word that is, or could match, one of that command's actions
// (one glob word may be both when the command orders a glob's matches). The prefilter sends a
// command to the kit exactly then, plus when the TypeScript side cannot read it as cheaply as the
// kit (a brace expansion past this side's smaller bound): a superset, never a subset. Every
// character class is Python's (`re` on `str`): `\s` is `str.isspace`, `\w` is a Unicode letter,
// number or underscore, `\d` a Unicode decimal digit, so a spelling the kit splits or joins is
// split or joined here too.

/** Python's `\s` for `str` patterns (`str.isspace`): ASCII blanks, the separators 0x1C-0x1F, NEL and the Unicode spaces. */
const PY_SPACE = '\\t\\n\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000'
/** Python's `\w` for `str` patterns. */
const PY_WORD = '\\p{L}\\p{N}_'

/** The command words the kit's push guard looks for, on the raw command (guards.py `_cmd_push_guard`). */
const PUSH_OR_MERGE = new RegExp(`\\bgit[${PY_SPACE}\\s]+push\\b|\\bgh[${PY_SPACE}\\s]+pr[${PY_SPACE}\\s]+merge\\b`, 'u')
/** Line continuations, joined before anything is read (as the kit does). */
const CONTINUATION = /\\\r?\n/gu
/** Characters that only join a word: quote marks (with the `$` of `$'..'` and `$".."`) and the escapes of bash, PowerShell and cmd. */
const JOINERS = /\$(?=["'])|["'`\\^]/gu
/** The simple expansions, deleted in the kit's second reading (`_EXPANSIONS_RE`). */
const EXPANSIONS = new RegExp(`\\$\\{[^{}]*\\}|\\$\\([^()]*\\)|\`[^\`]*\`|\\$(?:[A-Za-z_][${PY_WORD}]*|[0-9@*#?$!-])|%[A-Za-z_][${PY_WORD}]*%`, 'gu')
/** A glob group (bash extglob `@(..)` and friends, zsh `appro(v|x)e`), read as `*` (`_GLOB_GROUP_RE`). */
const GLOB_GROUP = new RegExp(`(?:[@+!?*]|(?<=[${PY_WORD}\\]\\-]))\\([^()]*\\)`, 'gu')
/** Where a word ends (`_WORD_BREAK_RE`). */
const WORD_BREAK = new RegExp(`[${PY_SPACE};&|()<>]+`, 'u')
/** A sequence expression body (`_SEQUENCE_RE`), matched whole. */
const SEQUENCE = /^(?:([A-Za-z]|-?\p{Nd}+)\.\.([A-Za-z]|-?\p{Nd}+)(?:\.\.-?\p{Nd}+)?)$/u
/** A zsh glob qualifier (`_QUALIFIER_RE`); one holding `o` or `O` orders a glob's matches. */
const QUALIFIER = new RegExp(`(?<=[^${PY_SPACE};&|(<>$])\\(([^()]*)\\)`, 'gu')
/** A bracket expression touching a word, read as `*` (`_BRACKET_SPAN_RE`). */
const BRACKET_SPAN = new RegExp(`(?<=[^${PY_SPACE};&|()<>])\\[[^\\]]{0,64}\\]+|\\[[^\\]]{0,64}\\]+(?=[^${PY_SPACE};&|()<>])`, 'gu')
/** One shell word (`_SHELL_WORD_RE`). */
const SHELL_WORD = new RegExp(`[^${PY_SPACE};&|()<>]+`, 'gu')
/** Each human-only command word with its actions (`_HUMAN_COMMANDS`). */
const HUMAN_COMMANDS: readonly (readonly [string, readonly string[]])[] = [['review', ['approve', 'attest', 'init', 'finalize']], ['run', ['approve', 'answer']]]
const HUMAN_NAMES: readonly string[] = [...new Set(HUMAN_COMMANDS.flatMap(([command, actions]) => [command, ...actions]))]
/**
 * Bounds on brace expansion, smaller than the kit's (`_MAX_WORDS` 65,536 words, `_MAX_READ`
 * 2,000,000 characters, past which it denies unread): past these the command goes to the kit,
 * which reads it or denies it, so this side's reading stays cheap on the tool path.
 */
const LOCAL_MAX_WORDS = 4_096
const LOCAL_MAX_READ = 200_000
const MAX_NESTING = 64

/** Shell text with line continuations and joining characters deleted, as the kit reads it first. */
export function joinedShellText(command: string): string {
  return command.replace(CONTINUATION, '').replace(JOINERS, '')
}

function innermostFirst(pattern: RegExp, replacement: string, text: string): string {
  for (let i = 0; i < MAX_NESTING; i++) {
    const replaced = text.replace(pattern, replacement)
    if (replaced === text) break
    text = replaced
  }
  return text
}

/** The kit's `_readings`: joined, expansions deleted first, and each read as globs (with `extended`, a word holding `^` is `*`). */
export function shellReadings(command: string, extended = false): string[] {
  const joinedLines = command.replace(CONTINUATION, '')
  const out: string[] = []
  for (const source of [joinedLines, joinedLines.replace(EXPANSIONS, '')]) {
    const joined = source.replace(JOINERS, '')
    const text = extended ? source.replace(SHELL_WORD, word => (word.includes('^') ? '*' : word)) : source
    const globbed = text.replace(JOINERS, '')
    out.push(joined, innermostFirst(GLOB_GROUP, '*', globbed), innermostFirst(GLOB_GROUP, '*', globbed.replace(BRACKET_SPAN, '*')))
  }
  return out
}

function sequenceWords(first: string, last: string): string[] {
  const alpha = (value: string): boolean => /^\p{L}$/u.test(value)
  if (first.length === 1 && last.length === 1 && alpha(first) && alpha(last)) {
    const a = first.charCodeAt(0)
    const b = last.charCodeAt(0)
    const step = a <= b ? 1 : -1
    const out: string[] = []
    for (let c = a; step > 0 ? c <= b : c >= b; c += step) out.push(String.fromCharCode(c))
    return out
  }
  return [first, last]
}

/** The kit's `_brace_group`: the leftmost-opening group with a top-level comma or a sequence, as (start, end, alternatives). */
function braceGroup(word: string): [number, number, string[]] | null {
  const opened: [number, number[]][] = []
  let best: [number, number, number[]] | null = null
  for (let i = 0; i < word.length; i++) {
    const char = word[i]
    if (char === '{') opened.push([i, []])
    else if (char === ',' && opened.length > 0) opened[opened.length - 1]![1].push(i)
    else if (char === '}' && opened.length > 0) {
      const [start, commas] = opened.pop()!
      if (best !== null && best[0] < start) continue
      if (commas.length > 0 || SEQUENCE.test(word.slice(start + 1, i))) best = [start, i, commas]
    }
  }
  if (best === null) return null
  const [start, end, commas] = best
  if (commas.length === 0) {
    const sequence = SEQUENCE.exec(word.slice(start + 1, end))!
    return [start, end, sequenceWords(sequence[1]!, sequence[2]!)]
  }
  const cuts = [start, ...commas, end]
  const parts: string[] = []
  for (let k = 0; k + 1 < cuts.length; k++) parts.push(word.slice(cuts[k]! + 1, cuts[k + 1]!))
  return [start, end, parts]
}

/**
 * The kit's `_words`: split at breaks, brace groups expanded leftmost first, with `splitCommas`
 * each word split at its commas. null when the expansion passes the bounds (the kit's own, where
 * it denies unread, or this side's smaller ones, where the kit must read it).
 */
function shellWords(text: string, splitCommas: boolean): string[] | null {
  const words: string[] = []
  let grown = 0
  let read = 0
  for (const word of text.split(WORD_BREAK)) {
    const pending = word === '' ? [] : [word]
    while (pending.length > 0) {
      const current = pending.pop()!
      let group: [number, number, string[]] | null = null
      if (current.includes('{')) {
        read += current.length
        group = braceGroup(current)
      }
      if (group === null) {
        const parts = splitCommas ? current.split(',') : [current]
        for (const part of parts) if (part !== '') words.push(part)
      } else {
        const [start, end, parts] = group
        grown += parts.length - 1
        for (let k = parts.length - 1; k >= 0; k--) pending.push(current.slice(0, start) + parts[k]! + current.slice(end + 1))
      }
      if (grown > LOCAL_MAX_WORDS || read > LOCAL_MAX_READ) return null
    }
  }
  return words
}

/**
 * A glob word against a name, as `fnmatch.fnmatchcase` reads it once brackets are read (only `*`,
 * `?` and literal characters are left; a lone `[` is literal). A linear wildcard match, no regular
 * expression: a word of 50,000 characters costs one pass.
 */
function globMatches(name: string, pattern: string): boolean {
  const p = [...pattern]
  const t = [...name]
  let i = 0
  let j = 0
  let star = -1
  let mark = 0
  while (j < t.length) {
    if (i < p.length && (p[i] === '?' || p[i] === t[j])) { i += 1; j += 1 }
    else if (i < p.length && p[i] === '*') { star = i; i += 1; mark = j }
    else if (star >= 0) { i = star + 1; mark += 1; j = mark }
    else return false
  }
  while (i < p.length && p[i] === '*') i += 1
  return i === p.length
}

/** The kit's `_may_be`: is `word` the name, or a glob that could match it? */
function mayBe(name: string, raw: string, extended: boolean): boolean {
  let word = raw.toLowerCase()
  if (extended && /[*?[#~]/u.test(word)) return true
  if (!/[*?[]/u.test(word)) return word === name
  const first = word.indexOf('[')
  const last = word.lastIndexOf(']')
  if (first >= 0 && first < last) word = `${word.slice(0, first)}*${word.slice(last + 1)}`
  // A `[` left has no partner: a literal one (globMatches escapes it).
  return globMatches(name, word)
}

/** The kit's `_human_pair`: a command word and, at another index (or the same, when ordered), one of its actions. */
function humanPair(words: readonly string[], ordered: boolean, extended: boolean): boolean {
  const seen = new Map<string, number[]>(HUMAN_NAMES.map(name => [name, []]))
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!
    for (const name of HUMAN_NAMES) {
      const list = seen.get(name)!
      if (list.length < 2 && mayBe(name, word, extended)) list.push(i)
    }
  }
  for (const [command, actions] of HUMAN_COMMANDS) {
    for (const action of actions) {
      for (const c of seen.get(command)!) for (const a of seen.get(action)!) if (ordered || c !== a) return true
    }
  }
  return false
}

/**
 * Could the kit's approval guard deny this shell command? Its `_command_denial`, read the same way;
 * true also when the brace expansion is past a bound (the kit denies past its own; past this side's
 * smaller one the kit decides).
 */
export function shellMayBeDenied(command: string): boolean {
  const base = shellReadings(command)
  const texts = [...base]
  for (const text of base) {
    const words = shellWords(text, false)
    if (words === null) return true
    texts.push(words.join(' '))
  }
  const extended = texts.some(text => text.replace(/_/gu, '').toLowerCase().includes('extendedglob'))
  const ordered = texts.some(text => text.includes('GLOBSORT') || [...text.matchAll(QUALIFIER)].some(found => found[1]!.toLowerCase().includes('o')))
  for (const text of extended ? shellReadings(command, true) : base) {
    for (const splitCommas of text.includes(',') ? [false, true] : [false]) {
      const words = shellWords(text, splitCommas)
      if (words === null || humanPair(words, ordered, extended)) return true
    }
  }
  return false
}

/** Could the kit's push guard act on this payload? Only a shell command its raw-text pattern names (a push or a merge). */
export function pushMightMatch(payload: GuardPayload): boolean {
  if (payload.tool_name !== 'Bash' && payload.tool_name !== 'PowerShell') return false
  return PUSH_OR_MERGE.test(payload.tool_input.command ?? '')
}

/** A path inside a folder named `reviews` (the kit's default `aidlc/reviews/`). */
const REVIEWS_PATH = /(^|[\\/])reviews([\\/]|$)/iu

/** What the write prefilter needs to know about the workspace. */
export interface PrefilterOptions {
  /** Absolute review-record folders: the configured `[paths].reviews` as given and with links resolved. */
  readonly reviews?: readonly string[]
  /** The real path of an existing path, or null when it does not exist; without it paths are judged as written. */
  readonly realpath?: (path: string) => string | null
  /** Compare paths without case (default: on Windows). */
  readonly caseless?: boolean
}

/** A path with its nearest existing ancestor resolved through links (the rest appended as written). */
export function nearestReal(path: string, realpath: (path: string) => string | null): string {
  let current = resolve(path)
  const rest: string[] = []
  for (let depth = 0; depth < 128; depth++) {
    const real = realpath(current)
    if (real !== null) return rest.length === 0 ? real : join(real, ...rest.reverse())
    const parent = dirname(current)
    if (parent === current) break
    rest.push(basename(current))
    current = parent
  }
  return resolve(path)
}

const comparable = (path: string, caseless: boolean): string => {
  const slashed = resolve(path).replace(/\\/gu, '/').replace(/\/+$/u, '')
  return caseless ? slashed.toLowerCase() : slashed
}

/**
 * The approval guard's prefilter: true when the kit's `aidlc review guard` must see this payload,
 * false when it cannot deny it (kit/aidlc/cli/orchestration/harness_policy.py
 * `human_approval_denial`):
 *   - a shell command goes to the kit when the kit's own shell rule could deny it
 *     (`shellMayBeDenied`). The kit's shell rule does not judge where a command writes, so a
 *     shell write into the review folder is not sent (the kit would allow it);
 *   - a write goes to the kit when its path, as written or with its nearest existing ancestor
 *     resolved through links, lies in a folder named `reviews` or in a configured review folder.
 * The push guard has its own test (`pushMightMatch`).
 */
export function mightMatch(payload: GuardPayload, options: PrefilterOptions = {}): boolean {
  if (payload.tool_name === 'Bash' || payload.tool_name === 'PowerShell') {
    const command = payload.tool_input.command ?? ''
    return command !== '' && shellMayBeDenied(command)
  }
  const file = payload.tool_input.file_path ?? ''
  if (file === '') return false
  if (REVIEWS_PATH.test(file)) return true
  const real = options.realpath === undefined ? file : nearestReal(file, options.realpath)
  if (real !== file && REVIEWS_PATH.test(real)) return true
  const bases = options.reviews ?? []
  if (bases.length === 0) return false
  const caseless = options.caseless ?? process.platform === 'win32'
  const targets = real === file ? [comparable(file, caseless)] : [comparable(file, caseless), comparable(real, caseless)]
  for (const base of bases) {
    const b = comparable(base, caseless)
    if (targets.some(target => target === b || target.startsWith(`${b}/`))) return true
  }
  return false
}

export type KitGuardVerdict =
  | { kind: 'allow' }
  | { kind: 'deny'; reason: string }
  /** The guard could not judge (kit missing, crashed, timed out): the call goes ahead, counted and shown. */
  | { kind: 'unavailable'; warning: string }

/** A kit guard outcome as a decision: exit 0 allows, exit 2 denies with stderr, anything else fails open. */
export function guardVerdict(outcome: KitOutcome, which: string): KitGuardVerdict {
  if (!outcome.ok) {
    return { kind: 'unavailable', warning: `AIDLC ${which} did not run (${outcome.reason.message}); the call was allowed unchecked.` }
  }
  if (outcome.code === 2) return { kind: 'deny', reason: outcome.stderr.trim() || outcome.stdout.trim() || `Denied by AIDLC ${which}.` }
  return { kind: 'allow' }
}

/**
 * The kit's shell denial for a human-only command (`_denial_text`). Not anchored: the kit guard
 * prints it after "AIDLC policy denied this tool call: " (kit review/guards.py); the drift test in
 * test/host/grep.test.ts keeps this wording and the next equal to the vendored kit.
 */
const KIT_HUMAN_DENIAL = /`(?:review|run) [a-z]+` names, or may expand to, a command that creates or seals a human approval/u
/** The kit's denial of a brace expansion past its bound (`_TOO_LARGE`). */
const KIT_TOO_LARGE = /brace expansion is larger than the human-approval guard can judge/u
/** The action words that only an approval command uses (`init` and `answer` are everyday words). */
const APPROVAL_ACTIONS: readonly string[] = ['approve', 'attest', 'finalize']

/** Is the word written out in the command as a word of its own (no glob, bracket or brace reading)? */
function literalWord(textLower: string, word: string): boolean {
  return new RegExp(`(?<![a-z0-9])${word}(?![a-z0-9])`, 'u').test(textLower)
}

/** What the model is told when the approval guard denied a command line it could not read as plain words. */
export const UNJUDGED_SHELL_REASON = 'Denied by the AIDLC approval guard, and not because of what the code does: the guard cannot judge inline code with brackets, braces or wildcards on a command line. Do not retry or reword this command line. Write the code to a script file inside the workspace (where your role may write) and run that file, with plain arguments. If your role writes no files, do not use inline code: run the project commands and test files with plain arguments (npm test, node --test, node <file> <args>) and report what you could not check, so a test author can add it. Approving a review or a run stays a step only a person takes.'

/** What the model is told when its command line names a human-only command outright. */
export function humanCommandReason(pair: string): string {
  return `\`${pair}\` creates or seals a human approval, which an AI agent never runs. The person approves in the AIDLC pane, and Cortex asks them there. Do not show or suggest this command. Say in one sentence that the work waits for the approval of a person and end your turn. Text that only mentions such a command goes through the file tools, never a shell command line.`
}

export interface ShellDenial {
  /** The reason for the model; null keeps the kit text (the caller neutralises it). */
  reason: string | null
  /**
   * The guard could not read the command line (inline code, a script block, a wildcard) and the
   * line does not name a human-only command: denied all the same, but not a human-approval
   * denial, so it is counted apart from those.
   */
  unjudged: boolean
}

/**
 * Reads a kit approval-guard denial of a shell command (MASTER-PLAN A.5 item 7; L1 w1 finding:
 * 34 of 218 shell calls denied as `review approve` with neither word in them, because the kit
 * reads `[..]`, `{..}` and `*` as globs that could spell one). The kit rule stays as it is; this
 * only decides what the model is told and how the denial is counted. Null for any other denial
 * (a write, another kit message). Pure.
 *
 * The line is read as the kit's words (quotes and escapes joined away, split at the kit's word
 * breaks) and a command word counts only with the word right after it, so `run`, `review`,
 * `answer` and `init` as everyday words (inline code, `npm run <script>`) name nothing:
 *
 *   - A command word directly followed by one of its actions, both written out (`review approve`,
 *     `run answer`): a real human-approval denial, said plainly.
 *   - Otherwise the guard could not judge the line: the model is told to move the code to a script
 *     file. The denial still counts as a human-approval one when the line names the command: a
 *     command word whose next word could, as a glob, match one of its actions (`review appr*`), or
 *     a written-out `approve`, `attest` or `finalize`. Everything else is `unjudged`.
 */
export function shellDenial(payload: GuardPayload, kitReason: string): ShellDenial | null {
  if (payload.tool_name !== 'Bash' && payload.tool_name !== 'PowerShell') return null
  const kitText = kitReason.trim()
  const human = KIT_HUMAN_DENIAL.test(kitText)
  const tooLarge = !human && KIT_TOO_LARGE.test(kitText)
  if (!human && !tooLarge) return null
  const textLower = joinedShellText(payload.tool_input.command ?? '').toLowerCase()
  const words = textLower.split(WORD_BREAK).filter(word => word !== '')
  let named = APPROVAL_ACTIONS.some(word => literalWord(textLower, word))
  for (let i = 0; i + 1 < words.length; i++) {
    const found = HUMAN_COMMANDS.find(([command]) => command === words[i])
    if (found === undefined) continue
    const [command, actions] = found
    const next = words[i + 1]!
    if (!tooLarge && actions.includes(next)) return { reason: humanCommandReason(`${command} ${next}`), unjudged: false }
    // Past the brace bound nobody expanded the next word: a brace group there could spell an action.
    if (!named && (actions.some(action => mayBe(action, next, false)) || (tooLarge && next.includes('{')))) named = true
  }
  return { reason: tooLarge ? null : UNJUDGED_SHELL_REASON, unjudged: !named }
}

// ---- git writes and escalation for git (L2-aw1 finding 1) ---------------------------------------
//
// Under a sandbox the repository data (.git) cannot be written by shell commands, so a raw
// `git add` / `git commit` fails on .git/index.lock and the sandbox's denial invites a retry with
// `sandbox_permissions`: a permission card nobody answers in an unattended run. Commits and task
// branches are made by Cortex (A12's task tool), so the host refuses such a line before the
// sandbox sees it, with a reason the model can act on. Read-only git stays allowed. Pure.

/** Subcommands that always write the repository data. */
const GIT_WRITES: ReadonlySet<string> = new Set([
  'add', 'commit', 'init', 'merge', 'rebase', 'reset', 'rm', 'mv', 'cherry-pick', 'revert', 'am', 'pull', 'fetch',
  'checkout', 'switch', 'update-ref', 'update-index', 'gc', 'prune', 'repack', 'replace', 'filter-branch',
])
/** Global options of git that take the next word as their value. */
const GIT_VALUE_OPTIONS: ReadonlySet<string> = new Set(['-c', '-C', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env', '--super-prefix'])
/** Words that may stand before `git` on a command line (a call operator, a wrapper). */
const GIT_PREFIXES: ReadonlySet<string> = new Set(['&', '.', 'sudo', 'command', 'exec', 'env', 'time', 'nohup', 'call', 'start', '/c', 'cmd', 'cmd.exe', '-c'])

/** One shell segment as words: quotes kept apart (a quoted word is text, except a quoted path to git after `&`). */
function shellSegments(command: string): { word: string; quoted: boolean }[][] {
  const segments: { word: string; quoted: boolean }[][] = []
  let current: { word: string; quoted: boolean }[] = []
  let word = ''
  let quoted = false
  let quote: string | null = null
  let any = false
  const end = (): void => { if (any) current.push({ word, quoted }); word = ''; quoted = false; any = false }
  const cut = (): void => { end(); if (current.length > 0) segments.push(current); current = [] }
  const text = command.replace(/\\\r?\n|`\r?\n/gu, ' ')
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (quote !== null) {
      if (ch === quote) quote = null
      else word += ch
      continue
    }
    if (ch === '"' || ch === "'") { quote = ch; quoted = true; any = true; continue }
    if (ch === '\n' || ch === '\r' || ch === ';' || ch === '|' || ch === '(' || ch === ')' || ch === '{' || ch === '}') { cut(); continue }
    if (ch === '&') {
      // `&&` and a trailing `&` end a segment; a lone `&` before a word is the PowerShell call operator.
      if (text[i + 1] === '&') { cut(); i += 1; continue }
      end()
      current.push({ word: '&', quoted: false })
      continue
    }
    if (/\s/u.test(ch)) { end(); continue }
    word += ch
    any = true
  }
  cut()
  return segments
}

const isGitWord = (word: string): boolean => /(?:^|[\\/])git(?:\.exe)?$/iu.test(word)

/** The git subcommand and its arguments of one segment, or null when the segment does not run git. */
function gitCall(segment: readonly { word: string; quoted: boolean }[]): { sub: string; args: string[] } | null {
  let i = 0
  while (i < segment.length) {
    const { word, quoted } = segment[i]!
    if (isGitWord(word) && (!quoted || (i > 0 && segment[i - 1]!.word === '&'))) break
    if (quoted || !(GIT_PREFIXES.has(word.toLowerCase()) || /^[A-Za-z_][A-Za-z0-9_]*=/u.test(word))) return null
    i += 1
  }
  if (i >= segment.length) return null
  i += 1
  while (i < segment.length && segment[i]!.word.startsWith('-')) {
    const option = segment[i]!.word
    i += GIT_VALUE_OPTIONS.has(option) ? 2 : 1
  }
  if (i >= segment.length) return null
  return { sub: segment[i]!.word.toLowerCase(), args: segment.slice(i + 1).map(entry => entry.word) }
}

/** Does this git call write the repository data? */
function gitCallWrites(sub: string, args: readonly string[]): boolean {
  if (GIT_WRITES.has(sub)) return true
  const plain = args.filter(arg => !arg.startsWith('-'))
  const has = (...flags: string[]): boolean => args.some(arg => flags.includes(arg) || flags.some(flag => flag.startsWith('--') && arg.startsWith(`${flag}=`)))
  switch (sub) {
    case 'branch':
      if (has('-d', '-D', '-m', '-M', '-c', '-C', '-f', '-u', '--delete', '--move', '--copy', '--force', '--set-upstream-to', '--unset-upstream', '--edit-description', '--track')) return true
      return plain.length > 0 && !has('-l', '--list', '--contains', '--no-contains', '--merged', '--no-merged', '--points-at', '--show-current')
    case 'stash': return !['list', 'show'].includes(plain[0]?.toLowerCase() ?? '')
    case 'tag': return plain.length > 0 && !has('-l', '--list', '-v', '--verify', '--contains', '--no-contains', '--points-at', '--merged', '--no-merged')
    case 'config':
      if (has('--unset', '--unset-all', '--add', '--replace-all', '--edit', '-e', '--rename-section', '--remove-section')) return true
      return plain.length >= 2 && !has('--get', '--get-all', '--get-regexp', '--get-urlmatch', '-l', '--list')
    case 'restore': return has('--staged', '-S')
    case 'apply': return has('--index', '--cached', '-3', '--3way')
    case 'worktree': return !['list'].includes(plain[0]?.toLowerCase() ?? 'list')
    case 'remote': return ['add', 'remove', 'rm', 'rename', 'set-url', 'set-head', 'set-branches', 'prune', 'update'].includes(plain[0]?.toLowerCase() ?? '')
    case 'submodule': return !['status', 'summary', 'foreach'].includes(plain[0]?.toLowerCase() ?? 'status')
    case 'notes': return ['add', 'append', 'copy', 'edit', 'merge', 'remove', 'prune'].includes(plain[0]?.toLowerCase() ?? '')
    default: return false
  }
}

/** Words after which a quoted word is a command line of its own (`bash -c "..."`, `pwsh -Command "..."`, `cmd /c "..."`, `iex "..."`). */
const INNER_COMMAND: ReadonlySet<string> = new Set(['-c', '-command', '/c', '/k', 'iex', 'invoke-expression'])

/** The git subcommands of a shell command line that write the repository data (empty: none). */
export function gitWrites(command: string, depth = 0): string[] {
  const out: string[] = []
  const add = (sub: string): void => { if (!out.includes(sub)) out.push(sub) }
  for (const segment of shellSegments(command)) {
    const call = gitCall(segment)
    if (call !== null && gitCallWrites(call.sub, call.args)) add(call.sub)
    if (depth >= 3) continue
    for (let i = 1; i < segment.length; i++) {
      if (segment[i]!.quoted && INNER_COMMAND.has(segment[i - 1]!.word.toLowerCase())) for (const sub of gitWrites(segment[i]!.word, depth + 1)) add(sub)
    }
  }
  return out
}

/** A command line or path that names git or the repository data folder. */
const NAMES_GIT = /(?:^|[^A-Za-z0-9_-])git(?:\.exe)?(?:[^A-Za-z0-9_-]|$)|(?:^|[\\/\s"'])\.git(?:[\\/\s"']|$)/iu

/**
 * What the model is told when a git write or an escalation for git is refused.
 * @param taskTool - whether the agent has `aidlc_task_write` (only then is it named).
 */
export function gitWriteReason(taskTool: boolean): string {
  const how = taskTool
    ? 'Commits and task branches are made by Cortex: use aidlc_task_write (op status starts the task branch, op commit commits).'
    : 'Commits and task branches are made by Cortex for the agent that holds the task, never in the shell: report what you changed instead.'
  return `Denied by AIDLC: in this session git commands that write the repository (add, commit, checkout, switch, branch, init, merge, rebase, reset, stash) are not run in the shell. ${how} Do not ask for full access or a permission repair for .git. Read-only git (status, diff, log, show) works.`
}

/**
 * The host's refusal of one tool call for git (L2-aw1 finding 1), or null:
 *   - `escalation`: the call asks for `sandbox_permissions` and its command line names git or a
 *     path inside a .git folder (any mode: the card it raises would wait on a person);
 *   - `write`: a shell line that runs a git subcommand writing the repository data, only when
 *     `sandboxed` (the agent's processes run confined; full access is left alone).
 */
export function gitDenial(args: unknown, payloads: readonly GuardPayload[], sandboxed: boolean): 'escalation' | 'write' | null {
  const a = (args !== null && typeof args === 'object' ? args : {}) as Record<string, unknown>
  const escalation = typeof a.sandbox_permissions === 'string' && a.sandbox_permissions.trim() !== ''
  for (const payload of payloads) {
    const shell = payload.tool_name === 'Bash' || payload.tool_name === 'PowerShell'
    const subject = shell ? payload.tool_input.command ?? '' : payload.tool_input.file_path ?? ''
    if (escalation && NAMES_GIT.test(subject)) return 'escalation'
    if (shell && sandboxed && gitWrites(subject).length > 0) return 'write'
  }
  return null
}

// ---- agents writing their own design approval (L2-aw1 finding 2) --------------------------------

/**
 * A document status line that approves it: `Status: Approved`, `**Status:** Accepted`,
 * `- Status: approved`, `| Status | Approved |`, or front matter `status: accepted`.
 */
const APPROVED_STATUS = /^[ \t>*_-]*(?:\|[ \t]*)?(?:\*\*|__)?status(?:\*\*|__)?[ \t]*(?::|\|)[ \t]*(?:\*\*|__)?[ \t]*(?:approved|accepted)\b/imu

/** Does the text hold a status line that approves the document? */
export function approvesDocument(text: string): boolean {
  return APPROVED_STATUS.test(text)
}

/** What the model is told when it writes an approved status into a design or requirements document. */
export const SELF_APPROVAL_REASON = 'Denied by AIDLC: design and requirement documents are written with Status: Draft. Only a person changes a document to Approved or Accepted. Keep Status: Draft and say that the document waits for a person to approve it.'

/** One file write of a tool call as text: the new text and, for an edit, the text it replaces. */
export interface DocumentWrite { path: string; text: string; replaced: string | null; whole: boolean }

/**
 * The texts a file tool call writes, per path (absolute against `cwd`): `write` (whole file),
 * `edit` and `str_replace_editor` (the new and the old string), `apply_patch` (added lines against
 * removed lines per file). Shell tools are judged on their command text by the caller. Pure.
 */
export function documentWrites(name: string, args: unknown, cwd?: string): DocumentWrite[] {
  const a = (args !== null && typeof args === 'object' ? args : {}) as Record<string, unknown>
  const str = (value: unknown): string => typeof value === 'string' ? value : ''
  switch (name) {
    case 'write': {
      const path = absolutePath(a.file_path, cwd) ?? absolutePath(a.path, cwd)
      return path === undefined ? [] : [{ path, text: str(a.content), replaced: null, whole: true }]
    }
    case 'edit': {
      const path = absolutePath(a.file_path, cwd) ?? absolutePath(a.path, cwd)
      return path === undefined ? [] : [{ path, text: str(a.new_string), replaced: str(a.old_string), whole: false }]
    }
    case 'str_replace_editor': {
      const path = absolutePath(a.path, cwd)
      if (path === undefined) return []
      if (a.command === 'create') return [{ path, text: str(a.file_text), replaced: null, whole: true }]
      if (a.command === 'str_replace') return [{ path, text: str(a.new_str), replaced: str(a.old_str), whole: false }]
      if (a.command === 'insert') return [{ path, text: str(a.new_str), replaced: '', whole: false }]
      return []
    }
    case 'apply_patch': {
      const input = text(a.input) ?? text(a.patch) ?? ''
      const out: DocumentWrite[] = []
      let current: DocumentWrite | null = null
      for (const line of input.split(/\r?\n/u)) {
        const header = PATCH_HEADER.exec(line)
        if (header !== null) {
          const path = absolutePath(blankTrim(header[2]!), cwd) ?? blankTrim(header[2]!)
          if (header[1] === 'Delete File') { current = null; continue }
          // The hunk of an update that moves its file is written at the new path.
          if (header[1] === 'Move to') { if (current !== null) current.path = path; continue }
          current = { path, text: '', replaced: header[1] === 'Add File' ? null : '', whole: header[1] === 'Add File' }
          out.push(current)
          continue
        }
        if (current === null) continue
        if (line.startsWith('+')) current.text += `${line.slice(1)}\n`
        else if (line.startsWith('-') && current.replaced !== null) current.replaced += `${line.slice(1)}\n`
      }
      return out
    }
    default:
      return []
  }
}

/** What the approval and waiver checks need of one tool call (`GuardCall` gives all of it but the file read). */
export interface WriteCheckInput {
  readonly name: string
  readonly arguments: unknown
  readonly cwd: string
  readonly root: string
  /** Shell text of the call ('' for file tools). */
  readonly text: string
  /** The text of a file on disk, or null when it cannot be read. */
  readText(path: string): Promise<string | null>
}

const CASELESS_PATHS = process.platform === 'win32' || process.platform === 'darwin'
const slashedPath = (path: string): string => { const slashed = resolve(path).replace(/\\/gu, '/').replace(/\/+$/u, ''); return CASELESS_PATHS ? slashed.toLowerCase() : slashed }
const slashedText = (value: string): string => { const slashed = value.replace(/\\/gu, '/'); return CASELESS_PATHS ? slashed.toLowerCase() : slashed }

/**
 * Does this call write `Status: Approved` (or Accepted) into a design or requirements document
 * (`folders`: the configured `[paths]` requirements and design folders, the defaults when unknown)?
 * File tools: the new text holds such a line that the text it replaces (an edit), or the file on
 * disk (a whole-file write), does not. Shell tools: the command line names one of those folders and
 * holds such a line (a heredoc or `Set-Content` the guard can read). An approval a person already
 * wrote stays writable, so an agent can still edit an approved document.
 */
export async function writesOwnApproval(call: WriteCheckInput, folders: readonly (string | null | undefined)[]): Promise<boolean> {
  const known = folders.filter((folder): folder is string => typeof folder === 'string' && folder !== '' && !folder.includes('..'))
  const bases = [...new Set(known.map(folder => slashedPath(isAbsolute(folder) ? folder : join(call.root, folder))))]
  const inside = (path: string): boolean => { const p = slashedPath(path); return bases.some(base => p === base || p.startsWith(`${base}/`)) }
  if (call.text !== '' && approvesDocument(call.text)) {
    const lower = slashedText(call.text)
    if (known.some(folder => lower.includes(slashedText(folder)))) return true
  }
  for (const write of documentWrites(call.name, call.arguments, call.cwd)) {
    if (!inside(write.path) || !approvesDocument(write.text)) continue
    if (write.replaced !== null && !write.whole) { if (!approvesDocument(write.replaced)) return true; continue }
    // A whole-file write (or an added file): allowed only when the file already says so.
    const current = write.replaced === null ? await call.readText(write.path).catch(() => null) : write.replaced
    if (current === null || !approvesDocument(current)) return true
  }
  return false
}

// ---- a file write as the host can apply it (review round 3 R3-01, R3-02) ---------------------------
//
// The waiver and scope checks judge what a task file will hold, not what one call adds to it: a
// value-only edit (`<name / role>` to a name) or two half edits add nothing that reads as a
// decision. So each write is applied to the file on disk first, wherever the host can do that.

/** One file write of a tool call with the way to apply it. */
export interface FileWrite extends DocumentWrite {
  /** The file whose text the write starts from (the old path of a patch that moves its file). */
  source: string
  /**
   * The texts the file may hold afterwards (an edit: its first place and every place), or null
   * when the host cannot apply the write to `current` (an old string the file does not hold, a
   * hunk it cannot find, an insert without a line): the caller then judges the new text itself.
   */
  results(current: string | null): string[] | null
}

/** The writes of a file tool call (`documentWrites`) with their results. Pure. */
export function fileWrites(name: string, args: unknown, cwd?: string): FileWrite[] {
  const a = (args !== null && typeof args === 'object' ? args : {}) as Record<string, unknown>
  const writes = documentWrites(name, args, cwd)
  if (name !== 'apply_patch') {
    return writes.map((write): FileWrite => ({
      ...write, source: write.path,
      results: (current) => {
        if (write.whole) return [write.text]
        if (current === null) return null
        if (name === 'str_replace_editor' && a.command === 'insert') {
          const lines = current.split('\n')
          const at = a.insert_line
          if (typeof at !== 'number' || !Number.isInteger(at) || at < 0 || at > lines.length) return null
          return [[...lines.slice(0, at), write.text.replace(/\r?\n$/u, ''), ...lines.slice(at)].join('\n')]
        }
        const replaced = write.replaced ?? ''
        if (replaced === '' || !current.includes(replaced)) return null
        const first = current.replace(replaced, () => write.text)
        const every = current.split(replaced).join(write.text)
        return first === every ? [first] : [first, every]
      },
    }))
  }
  // A patch: the tool's own reading of it. A file the patch names twice, and a file only the
  // wider header match of `documentWrites` sees, are not applied here.
  const spelled = (path: string): string => absolutePath(blankTrim(path), cwd) ?? blankTrim(path)
  const files = patchFiles(text(a.input) ?? text(a.patch) ?? '') ?? []
  const count = new Map<string, number>()
  for (const file of files) {
    for (const path of file.kind === 'update' && file.moveTo !== undefined ? [file.path, file.moveTo] : [file.path]) count.set(spelled(path), (count.get(spelled(path)) ?? 0) + 1)
  }
  return writes.map((write): FileWrite => {
    const file = files.find(entry => entry.kind !== 'delete' && spelled(entry.kind === 'update' && entry.moveTo !== undefined ? entry.moveTo : entry.path) === write.path)
    if (file === undefined || file.kind === 'delete' || count.get(write.path) !== 1 || count.get(spelled(file.path)) !== 1) return { ...write, source: write.path, results: () => null }
    if (file.kind === 'add') return { ...write, source: write.path, results: () => [file.content] }
    return {
      ...write, source: spelled(file.path),
      results: (current) => {
        const after = current === null ? null : applyPatchHunks(current, file.hunks)
        return after === null ? null : [after]
      },
    }
  })
}

// ---- agents writing a waiver (hand-off H2-02, H6-1; review R2-01, R3-01) --------------------------
//
// A waiver block in a task file (`## Requirements Waiver:`, `## Design Waiver:`, `## Test Waiver:`,
// `## Review Waiver:`) makes the kit pass the intake, design, planning or review gate without the
// thing the gate asks for. The kit counts a waiver by its fields, not by its heading (kit
// verifiers/task_schema.py `has_block_fields`: Reason, Approver, Date and Sunset each populated,
// HTML comments stripped), and its task template already ships the first three headings empty,
// with the field lines in a comment. So an agent that may write task files could waive a hard
// gate by filling the fields in under an existing heading, or by taking the comment marks away and
// changing the values. A waiver is a decision of a person: the host refuses a write after which
// the task file holds a waiver heading with text under it, or a populated `Approver:` or
// `Sunset:` line, that it does not hold now. What a person already wrote stays (the same heading,
// the same line).

/** The waiver kinds an agent never adds. */
export type WaiverKind = 'requirements' | 'design' | 'test' | 'review'
const WAIVER_KINDS: readonly WaiverKind[] = ['requirements', 'design', 'test', 'review']
/** A waiver heading at the start of a line (any heading level, any case, the colon optional). */
const waiverHeading = (kind: WaiverKind): RegExp => new RegExp(`^[ \\t>]*#{1,6}[ \\t]*${kind}[ \\t]+waiver\\b`, 'imu')
/** The same words anywhere in a shell command line (`echo "## Review Waiver: ..." >> file`). */
const waiverInShell = (kind: WaiverKind): RegExp => new RegExp(`#{1,6}[ \\t]*${kind}[ \\t]+waiver\\b`, 'iu')
/** A comment as the kit strips it (`<!--.*?-->`, closed only): text after an opener that is never closed counts. */
const HTML_COMMENT = /<!--[\s\S]*?-->/gu
const ANY_HEADING = /^[ \t>]*#{1,6}[ \t]/u
/**
 * A field line of a waiver block that names who decided or until when, and its value as the kit
 * reads it (`^\s*\**Field\**\s*:\s*(.+?)\s*$`: everything after the colon, emphasis marks
 * included). The start of the line is read wider than the kit does (`- Approver: x`, `> ...`).
 */
const DECISION_LINE = /^[\s>*_-]*(approver|sunset)[*_]*\s*:\s*(.*?)\s*$/iu
/** The same in a shell command line: the field, a colon and a value that starts no placeholder. */
const DECISION_IN_SHELL = /(?<![A-Za-z0-9_])(approver|sunset)[*_]*[ \t]*:[ \t*_]*([^\s<"'`*_][^\s"'`]*)/giu
/** A value the kit reads as not filled in: exactly its rule (empty, starts with `<`, `TBD`). */
const placeholder = (value: string): boolean => value === '' || value.startsWith('<') || value === 'TBD'
/** The date pattern of the template format comment, in a piece of a file that does not show the comment marks. */
const DATE_PATTERN = /^yyyy-mm-dd$/iu

/** The waiver kinds whose heading the text holds. */
export function waiversIn(text: string): WaiverKind[] {
  return WAIVER_KINDS.filter(kind => waiverHeading(kind).test(text))
}

/**
 * The waiver kinds whose heading the text holds with text under it (HTML comments stripped, up to
 * the next heading): the template's empty headings are not among them.
 */
export function filledWaiversIn(text: string): WaiverKind[] {
  const lines = text.replace(HTML_COMMENT, '').split(/\r?\n/u)
  const out: WaiverKind[] = []
  for (let i = 0; i < lines.length; i++) {
    const kind = WAIVER_KINDS.find(k => waiverHeading(k).test(lines[i]!))
    if (kind === undefined || out.includes(kind)) continue
    // Text on the heading line after the colon counts as well (`## Test Waiver: covered by ...`).
    const after = lines[i]!.replace(/^.*?waiver\b[ \t]*:?/iu, '').trim()
    let filled = after !== ''
    for (let j = i + 1; !filled && j < lines.length && !ANY_HEADING.test(lines[j]!); j++) filled = lines[j]!.trim() !== ''
    if (filled) out.push(kind)
  }
  return out
}

/**
 * The populated `Approver:` and `Sunset:` lines of a text as `field:value` (lower case). `raw`
 * keeps HTML comments; `piece` is for a part of a file (the added lines of a patch), where the
 * template date pattern `YYYY-MM-DD` may stand inside a comment the part does not open: there it
 * does not count.
 */
export function decisionLines(text: string, raw = false, piece = false): string[] {
  const out: string[] = []
  for (const line of (raw ? text : text.replace(HTML_COMMENT, '')).split(/\r?\n/u)) {
    const match = DECISION_LINE.exec(line)
    if (match === null) continue
    const value = match[2]!
    if (!placeholder(value) && !(piece && DATE_PATTERN.test(value))) out.push(`${match[1]!.toLowerCase()}:${value.toLowerCase()}`)
  }
  return out
}

/** What the model is told when it adds or fills in a waiver in a task file. */
export const WAIVER_REASON = 'Denied by AIDLC: a Requirements, Design, Test or Review Waiver, and its Approver and Sunset lines, are written by a person only. Do not add or fill in a waiver another way. Say what the task waits for (which requirement, design reference, test or review is missing and why), then go on with other work or end your turn.'

/** The tasks folder as it shows in a slashed path or command text (`aidlc/tasks`). */
const tasksFolder = (aidlcRoot: string): string => `${slashedText(aidlcRoot).replace(/^\.?\/+|\/+$/gu, '') || 'aidlc'}/tasks`

/**
 * Does this call add or fill in a waiver in a task file (any file under `<aidlcRoot>/tasks/`, in
 * the workspace or in a worktree of it)?
 *
 * File tools, a write the host can apply (a whole file, an edit whose old string the file holds,
 * a patch whose hunks it holds, an insert): judged on its result. Denied when the result holds a
 * populated `Approver:` or `Sunset:` line or a waiver heading with text under it (HTML comments
 * stripped, as the kit reads them) that the file on disk does not hold, or, for an edit, a waiver
 * heading of a kind the file does not hold. A new task made from the kit template is allowed (its
 * headings are empty); text changed inside the template comment is allowed (the kit does not read
 * it), and taking the comment marks away afterwards is judged then.
 * File tools, a write the host cannot apply: the new text holds such a heading or line that
 * neither the text it replaces nor the file on disk holds.
 * Shell tools: the command line names the tasks folder and holds a waiver heading or such a line.
 */
export async function writesWaiver(call: WriteCheckInput, aidlcRoot: string): Promise<boolean> {
  const folder = tasksFolder(aidlcRoot)
  const inTasks = (path: string): boolean => `${slashedPath(path)}/`.includes(`/${folder}/`)
  if (call.text !== '' && slashedText(call.text).includes(folder)) {
    if (WAIVER_KINDS.some(kind => waiverInShell(kind).test(call.text))) return true
    for (const match of call.text.matchAll(DECISION_IN_SHELL)) if (!placeholder(match[2]!)) return true
  }
  for (const write of fileWrites(call.name, call.arguments, call.cwd)) {
    if (!inTasks(write.path)) continue
    const current = await call.readText(write.source).catch(() => null)
    const results = write.results(current)
    if (results !== null) {
      const disk = current ?? ''
      const lines = decisionLines(disk)
      const filled = filledWaiversIn(disk)
      const headings = waiversIn(disk)
      for (const result of results) {
        if (decisionLines(result).some(line => !lines.includes(line))) return true
        if (filledWaiversIn(result).some(kind => !filled.includes(kind))) return true
        if (!write.whole && waiversIn(result).some(kind => !headings.includes(kind))) return true
      }
      continue
    }
    const headings = waiversIn(write.text).filter(kind => write.replaced === null || !waiversIn(write.replaced).includes(kind))
    const held = write.replaced === null ? [] : decisionLines(write.replaced, true)
    const lines = decisionLines(write.text, false, true).filter(line => !held.includes(line))
    if (headings.length === 0 && lines.length === 0) continue
    // Not in the text it replaces: allowed only when the file on disk already holds it.
    if (current === null) return true
    const onDisk = waiversIn(current)
    if (headings.some(kind => !onDisk.includes(kind))) return true
    const diskLines = decisionLines(current, true)
    if (lines.some(line => !diskLines.includes(line))) return true
  }
  return false
}

// ---- agents changing the scope of a task (review R2-05, R3-02) ------------------------------------
//
// `## Scope Classification` of a task decides whether the kit asks for a design approval: only a
// task whose scope reads exactly `Standard` or `Architectural` needs one (kit
// verifiers/design_approval.py `precondition_applies`). An agent that rewrites that line to
// anything else (`Trivial`, `Minor`, `standard`, `Standard.`) takes the task out of the approval.
// The scope of an existing Standard or Architectural task is changed by a person only; a move
// between the two stays open, and a new task may be created with any scope.

/** The characters Python reads as blank (`str.strip`, `\s`): JS `trim` and `\s` differ (U+FEFF, U+001C to U+001F, U+0085). */
const PY_BLANK = '\\t\\n\\x0b\\x0c\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000'
const PY_ENDS = new RegExp(`^[${PY_BLANK}]+|[${PY_BLANK}]+$`, 'gu')
const pyStrip = (value: string): string => value.replace(PY_ENDS, '')
/** Python `str.splitlines`. */
const PY_LINES = /\r\n|[\n\r\x0b\x0c\x1c\x1d\x1e\x85\u2028\u2029]/u
/** The kit's `HEADING_RE` (`^(#{1,6})\s+(.+?)\s*$`, MULTILINE: a line starts and ends at `\n` only, `.` is any character but `\n`). */
const KIT_HEADING = new RegExp(`(?<![^\\n])(#{1,6})[${PY_BLANK}]+([^\\n]+?)[${PY_BLANK}]*(?![^\\n])`, 'gu')

/**
 * The scope of a task text exactly as the kit reads it (`_taskwalk.py` `extract_sections` and
 * `first_nonblank`): the body of the last `## Scope Classification` heading up to the next
 * `##` heading, closed HTML comments stripped, its first line that is not blank, a leading `- `
 * cut. '' when there is none.
 */
export function kitScope(text: string): string {
  const all = text.replace(/\r\n?/gu, '\n')
  const headings = [...all.matchAll(KIT_HEADING)].filter(match => match[1]!.length === 2)
  let body: string | null = null
  headings.forEach((match, index) => {
    if (pyStrip(match[2]!) !== 'Scope Classification') return
    body = all.slice(all.indexOf('\n', match.index) + 1, headings[index + 1]?.index ?? all.length)
  })
  if (body === null) return ''
  for (const raw of (body as string).replace(HTML_COMMENT, '').split(PY_LINES)) {
    const line = pyStrip(raw)
    if (line !== '') return line.startsWith('- ') ? pyStrip(line.slice(2)) : line
  }
  return ''
}

const SCOPE_VALUES: readonly string[] = ['Standard', 'Architectural']
/** Does the kit ask this task text for a design approval (its scope is exactly Standard or Architectural)? */
export const kitGuarded = (text: string): boolean => SCOPE_VALUES.includes(kitScope(text))

/** A line that is the word Trivial by itself (emphasis allowed), as a scope value is written. */
const TRIVIAL_LINE = /^[ \t>*_`-]*trivial[ \t*_`]*$/imu
/** A `Scope Classification` heading in a piece of a file (any level, any case, the words on the next line too). */
const SCOPE_HEADING = /^[\s>]*#{1,6}\s*scope\s+classification\b/imu
/** Does a piece of a file hold a line the kit would read as a guarded scope value? */
const scopeLineIn = (text: string): boolean => text.split(PY_LINES).some((raw) => {
  const line = pyStrip(raw)
  return SCOPE_VALUES.includes(line.startsWith('- ') ? pyStrip(line.slice(2)) : line)
})
/** A task file path in a shell command line (`aidlc/tasks/task-3-x.md`); `folder` is escaped by the caller. */
const taskPathsIn = (text: string, folder: string): string[] => {
  const out: string[] = []
  const slashed = text.replace(/\\/gu, '/')
  const lower = CASELESS_PATHS ? slashed.toLowerCase() : slashed
  let from = 0
  for (;;) {
    const at = lower.indexOf(`${folder}/`, from)
    if (at === -1) break
    let start = at
    while (start > 0 && !/[\s"'`=;|&<>()]/u.test(slashed[start - 1]!)) start--
    let end = at + folder.length + 1
    while (end < slashed.length && !/[\s"'`;|&<>()]/u.test(slashed[end]!)) end++
    out.push(slashed.slice(start, end))
    from = end
  }
  return out
}

/** What the model is told when it changes the scope of an existing Standard or Architectural task. */
export const SCOPE_REASON = 'Denied by AIDLC: the scope of an existing Standard or Architectural task is changed by a person only. Say why the scope should change and end your turn.'

/**
 * Does this call take an existing task (a file under `<aidlcRoot>/tasks/` whose scope the kit
 * reads as Standard or Architectural on disk) out of that scope?
 *
 * File tools, a write the host can apply (see `fileWrites`): denied when a result is no longer
 * Standard or Architectural for the kit. A move between the two is allowed.
 * File tools, a write the host cannot apply: denied when its new text holds a `Scope
 * Classification` heading or the word Trivial on a line by itself, or when it removes a Standard
 * or Architectural line and puts none back.
 * Shell tools: the command line names the tasks folder and holds `Scope Classification`, the
 * value Standard or Architectural as the kit spells it, or Trivial with either word in any case
 * (the task paths themselves aside), unless every task file it names is absent or not Standard or
 * Architectural on disk (a new task stays allowed; with no file the host can name, denied).
 */
export async function lowersScope(call: WriteCheckInput, aidlcRoot: string): Promise<boolean> {
  const folder = tasksFolder(aidlcRoot)
  const inTasks = (path: string): boolean => `${slashedPath(path)}/`.includes(`/${folder}/`)
  const onDisk = async (path: string): Promise<string | null> => call.readText(path).catch(() => null)
  if (call.text !== '' && slashedText(call.text).includes(folder)) {
    const named = taskPathsIn(call.text, folder)
    // The words of the command without the task paths (a file may be named task-3-standard-export.md).
    const words = named.reduce((rest, path) => rest.split(path).join(' '), call.text.replace(/\\/gu, '/'))
    if (/scope\s+classification/iu.test(words) || /\b(?:Standard|Architectural)\b/u.test(words) || (/\btrivial\b/iu.test(words) && /\bstandard\b|\barchitectural\b/iu.test(words))) {
      const paths = named.filter(path => /\.md$/iu.test(path) && !/[*?[\]{}$%]/u.test(path))
      // No file the host can name (a wildcard, a variable): it cannot tell a new task from an existing one.
      if (paths.length === 0) return true
      for (const path of paths) {
        const current = await onDisk(isAbsolute(path) ? path : join(call.cwd, path))
        if (current !== null && kitGuarded(current)) return true
      }
    }
  }
  for (const write of fileWrites(call.name, call.arguments, call.cwd)) {
    if (!inTasks(write.source)) continue
    const current = await onDisk(write.source)
    if (current === null || !kitGuarded(current)) continue
    const results = write.results(current)
    if (results !== null) {
      if (results.some(result => !kitGuarded(result))) return true
      continue
    }
    if (SCOPE_HEADING.test(write.text) || TRIVIAL_LINE.test(write.text)) return true
    if (scopeLineIn(write.replaced ?? '') && !scopeLineIn(write.text)) return true
  }
  return false
}

// ---- what the model is told when a kit guard denies (review round 2 R2-4) -----------------------

/** A write under the review records, denied by the kit's approval guard. */
export const REVIEW_RECORD_REASON = 'Denied by AIDLC: review records are never written by an agent. A review is recorded by a person. Do not write the record another way and do not run review commands. Say what waits for a review and end your turn.'

/** A push or merge the kit's push guard holds. */
export const PUSH_HELD_REASON = 'Denied by AIDLC: the push or merge waits for the integration review, which a person records. Do not push or merge another way. Say so, then go on with other work or end your turn.'

/**
 * The kit's reason lines of a guard denial (its `- [gate] message` bullets) as the model may read
 * them: human-only commands and waiver hints cut, names neutralised, any other review command
 * dropped with the rest of its sentence. At most five lines. One cut rule for every host package.
 */
export function guardReasonLines(kitText: string): string[] {
  const out: string[] = []
  for (const line of kitText.split(/\r?\n/u)) {
    const bullet = /^[ \t]*-[ \t]+(.+)$/u.exec(line)
    if (bullet === null) continue
    let text = cutWaiverHints(neutralize(cutHumanCommands(bullet[1]!)))
    const command = /[\s,;:(\u2014-]*(?:\b(?:run|use|with|or)\b[\s]*)?`?(?:python[^\s`]*\s+)?(?:-m\s+)?aidlc(?:\/cli)?\s+review\b/iu.exec(text)
    if (command !== null) text = `${text.slice(0, command.index).replace(/[\s,;:(-]+$/u, '')} (a step for a person)`
    text = text.trim()
    if (text !== '' && !out.includes(text)) out.push(clip(text, CAPS.finding))
    if (out.length === 5) break
  }
  return out
}

/** Those lines as the bullets that end a denial ('' when the kit gave none). */
export function guardReasons(kitText: string): string {
  const lines = guardReasonLines(kitText)
  return lines.length === 0 ? '' : `\n${lines.map(text => `- ${text}`).join('\n')}`
}

/** The stdin payload of one PreToolUse guard call. */
export function guardStdin(sessionId: string, cwd: string, payload: GuardPayload): string {
  return JSON.stringify({ session_id: sessionId, cwd, hook_event_name: 'PreToolUse', ...payload })
}

// ---- the pre-execute chain ------------------------------------------------------------------------
//
// `tools/pre-execute` for one tool call of a governed agent: guard rules, the git refusal, the
// approval, waiver and scope checks, write scopes, then the kit's guards for calls that might match. The
// runtime owns the state (counters, kept facts, hubs); this section owns the order.

/** One session's guard counters. `unjudged`: shell lines the approval guard could not read (denied, but not human-approval denials). */
export interface GuardCounts { failOpen: number; denied: number; lastDenial: string | null; unjudged: number }

/** What the chain reads and asks of the host. */
export interface GuardChainPort {
  disposed(): boolean
  governing(session: SessionLike): SessionLike | undefined
  workspaceOf(session: SessionLike): string
  rootOf(session: SessionLike): string
  installed(root: string): boolean
  readonly counters: HostCounters
  /** The counters of the governing session (created on first use). */
  counts(governing: SessionLike): GuardCounts
  /** A counter changed: keep it over a restart and, with `rebuild`, show it in the body now. */
  changed(governing: SessionLike, rebuild: boolean): void
  judge(call: GuardCall): Promise<JudgeResult>
  judgeWrite(call: WriteCall): Promise<JudgeResult>
  /** The sandbox mode of the caller's processes (undefined when unknown). */
  policyMode(session: SessionLike): string | undefined
  /** Is the agent's own shell the commit path for `root` (the host commit is refused there: the repository hold is `partial`)? */
  shellCommits(root: string, signal?: AbortSignal): Promise<boolean>
  hasTool(agent: AgentLike, name: string): boolean
  /** The governing workspace's lifecycle folders as its config names them (null or undefined: unknown). */
  folders(governing: SessionLike): { aidlcRoot: string; requirements?: string | null; designHld?: string | null; designLld?: string | null }
  /** The caller's role tag in the governing run. */
  roleOf(governing: SessionLike, agent: AgentLike): string | null
  readText(path: string): Promise<string | null>
  reviewsDirs(root: string): Promise<string[]>
  /** May the integration gate be hard for the kit in this workspace (the push guard is a no-op otherwise)? */
  integrationHard(root: string): Promise<boolean>
  realpath(path: string): string | null
  kit(root: string, call: KitCall, options: RunOptions): Promise<KitOutcome>
  warnOnce(agent: AgentLike, governing: SessionLike, key: string, message: string): void
  /** One line in the Cortex log (the kit's own text of a denial, which the model does not get). */
  log?(message: string): void
}

export interface GuardExec { name: string; arguments: unknown; agent?: AgentLike; signal?: AbortSignal }

/** Run the chain for one call: a deny verdict, or `next()` when nothing denies it. */
export async function guardChain(port: GuardChainPort, exec: GuardExec, next: () => Promise<unknown>): Promise<unknown> {
  const agent = exec.agent
  if (agent === undefined || port.disposed()) return next()
  const governing = port.governing(agent.session)
  if (governing === undefined) return next()
  const cwd = port.workspaceOf(agent.session)
  const callerRoot = projectRoot(cwd, root => port.installed(root))
  const root = port.installed(callerRoot) ? callerRoot : port.rootOf(governing)
  const payloads = mapToolCall(exec.name, exec.arguments, cwd, root)
  const call: GuardCall = {
    name: exec.name, arguments: exec.arguments, agent, governing, cwd, root, payloads,
    text: payloads.filter(p => p.tool_name === 'Bash' || p.tool_name === 'PowerShell').map(p => p.tool_input.command ?? '').join('\n'),
    writes: payloads.filter(p => p.tool_name === 'Write' || p.tool_name === 'Edit').map(p => p.tool_input.file_path ?? '').filter(Boolean),
    reads: readPaths(exec.name, exec.arguments, cwd),
    ...exec.signal === undefined ? {} : { signal: exec.signal },
  }
  port.counters.guardCalls += 1
  const counts = port.counts(governing)
  const deny = (reason: string): { kind: 'deny'; reason: string } => {
    counts.denied += 1
    counts.lastDenial = clip(reason, CAPS.finding)
    port.counters.guardDenied += 1
    port.changed(governing, true)
    return { kind: 'deny', reason }
  }
  // A shell line the approval guard could not read (inline code, a script block, a wildcard)
  // with no human-only word in it: still denied, but it is no human-approval denial, so it
  // stays out of `health.guards` (the pane's Guards fact and last denial) and has its own count.
  const denyUnjudged = (reason: string): { kind: 'deny'; reason: string } => {
    counts.unjudged += 1
    port.counters.guardUnjudged += 1
    port.changed(governing, false)
    return { kind: 'deny', reason }
  }
  // Every check that could not run (a rule or provider that threw, a kit guard that did not
  // answer) is a fail-open: counted, shown in Health at once and warned about once, when the call
  // then goes ahead.
  const unchecked: { key: string; message: string }[] = []
  const rule = await port.judge(call)
  if (rule.verdict !== undefined) return deny(rule.verdict.deny)
  for (const failure of rule.failures) unchecked.push({ key: 'rule', message: `AIDLC guard check did not run (${failure}); the call was allowed unchecked.` })
  // Git writes in the shell and escalation asked for git (L2-aw1 finding 1): refused before the
  // sandbox sees them, so no permission card is raised that nobody in an unattended run answers.
  const git = gitDenial(exec.arguments, payloads, port.policyMode(agent.session) !== 'danger-full-access')
  // Where the sandbox cannot hold .git the host cannot commit, and aidlc_task_write tells the
  // agent to commit in its own shell: that one path stays open (escalation is refused always).
  if (git !== null && !(git === 'write' && await port.shellCommits(root, exec.signal))) return deny(gitWriteReason(port.hasTool(agent, 'aidlc_task_write')))
  const folders = port.folders(governing)
  const check: WriteCheckInput = { name: exec.name, arguments: exec.arguments, cwd, root, text: call.text, readText: path => port.readText(path) }
  // An agent never writes its own design or requirements approval (L2-aw1 finding 2) ...
  if (await writesOwnApproval(check, [folders.requirements ?? 'docs/requirements', folders.designHld ?? 'docs/design', folders.designLld ?? null])) return deny(SELF_APPROVAL_REASON)
  // ... never a waiver into a task file (hand-off H2-02, H6-1; review R2-01) ...
  if (await writesWaiver(check, folders.aidlcRoot)) return deny(WAIVER_REASON)
  // ... and never an existing task out of the scope that needs a design approval (review R2-05, R3-02).
  if (await lowersScope(check, folders.aidlcRoot)) return deny(SCOPE_REASON)
  if (call.writes.length > 0) {
    const scoped = await port.judgeWrite({ ...call, role: port.roleOf(governing, agent) })
    if (scoped.verdict !== undefined) return deny(scoped.verdict.deny)
    for (const failure of scoped.failures) unchecked.push({ key: 'write-scope', message: `AIDLC write scope check did not run (${failure}); the write was allowed unchecked.` })
  }
  const prefilter: PrefilterOptions = { reviews: call.writes.length > 0 ? await port.reviewsDirs(root) : [], realpath: path => port.realpath(path) }
  // The push guard needs the repo config: without one the kit's `review push-guard` exits 2 with
  // "config not found", which reads as a deny, and the kit itself only runs it from the hooks that
  // init writes. On a repo that is not set up there is no integration review to enforce, so it is
  // not called and not counted as a fail-open. It is also a no-op unless the integration gate is
  // hard (guards.py), so it runs only where the config may make it hard. The approval guard runs
  // whenever its own rule could deny the call (it protects the reviews folder without a config).
  let pushNeeded: boolean | undefined
  for (const payload of payloads) {
    const approval = mightMatch(payload, prefilter)
    const push = pushMightMatch(payload) && (pushNeeded ??= port.installed(root) && await port.integrationHard(root))
    if (!approval && !push) { port.counters.guardPrefiltered += 1; continue }
    for (const which of [...approval ? ['guard' as const] : [], ...push ? ['push-guard' as const] : []]) {
      port.counters.guardSpawns += 1
      const outcome = await port.kit(root, { kind: 'guard', which, payload: guardStdin(governing.id, cwd, payload) }, exec.signal === undefined ? {} : { signal: exec.signal })
      const verdict = guardVerdict(outcome, which === 'guard' ? 'approval guard' : 'push guard')
      if (verdict.kind === 'deny') {
        // The model never gets the kit's raw text (it goes to the log): it can name another
        // product, it names commands only a person runs or `review run` (hand-off H6-2, review
        // R2-4), and for a shell line the kit could not read it names a command the line does not
        // hold. A write under the review records and a held push get the host's own sentences.
        port.log?.(`${which === 'guard' ? 'approval guard' : 'push guard'} denied a ${payload.tool_name} call: ${clip(verdict.reason.replace(/\s+/gu, ' '), 600)}`)
        const shell = which === 'guard' ? shellDenial(payload, verdict.reason) : null
        const reason = shell?.reason
          ?? (which === 'push-guard' ? `${PUSH_HELD_REASON}${guardReasons(verdict.reason)}`
            : payload.tool_name === 'Write' || payload.tool_name === 'Edit' ? REVIEW_RECORD_REASON
              : cutWaiverHints(neutralize(cutHumanCommands(verdict.reason))))
        return shell?.unjudged === true ? denyUnjudged(reason) : deny(reason)
      }
      if (verdict.kind === 'unavailable' && exec.signal?.aborted !== true) unchecked.push({ key: which, message: verdict.warning })
    }
  }
  if (unchecked.length > 0) {
    counts.failOpen += unchecked.length
    port.counters.guardFailOpen += unchecked.length
    port.changed(governing, true)
    for (const entry of unchecked) port.warnOnce(agent, governing, entry.key, entry.message)
  }
  return next()
}
