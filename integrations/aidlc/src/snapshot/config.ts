/**
 * `aidlc/aidlc.config.toml`, resolved the way the kit resolves it: an `auto` value takes the
 * profile default (aidlc/profiles.md and the comments in the config template), unknown values
 * fall back to the default and are reported. The result carries what the snapshot and the other
 * parsers need: profile, adoption mode, gate modes, the design approval rule, the review rule,
 * the requirement id pattern and the paths. Pure.
 */

import { GATE_TABLE } from '../contract/index.js'
import type { GateDef, GateKey, GateMode } from '../contract/index.js'
import { parseToml, tomlGet } from './toml.js'
import type { TomlValue } from './toml.js'
import { slashPath } from './text.js'

export type Profile = 'minimal' | 'standard' | 'full' | 'maintainer'
export type DesignApproval = 'off' | 'status' | 'record'
export type ArtifactState = 'off' | 'optional' | 'required'

export interface WorkspacePaths {
  aidlcRoot: string          // workspace-relative, forward slashes, no trailing slash ("aidlc")
  requirements: string
  designHld: string
  designLld: string
  adrs: string
  rtm: string
  /** The RTM waivers file (`paths.rtm_waivers`); its "REQs without tests" rows are accepted orphans. */
  rtmWaivers: string
}

export interface ResolvedConfig {
  profile: Profile
  /** The profile as written, when it is not one the kit knows (then `profile` is standard). */
  profileWritten: string
  projectName: string | null
  kitVersion: string | null
  mode: string                                  // adoption mode: governance | assisted | orchestrated
  gates: Record<GateKey, GateMode>
  designApproval: DesignApproval
  review: ArtifactState
  reqIdFormat: string                           // the source of the regex, as configured
  paths: WorkspacePaths
  problems: string[]
}

/** Gate defaults per profile (aidlc/profiles.md; the matrix in the config template). */
export const PROFILE_GATES: Readonly<Record<Profile, Readonly<Record<GateKey, GateMode>>>> = {
  minimal: { intake: 'off', design: 'off', planning: 'soft', implementation: 'soft', validation: 'off', integration: 'off', deployment: 'off', audit: 'soft' },
  standard: { intake: 'hard', design: 'soft', planning: 'hard', implementation: 'hard', validation: 'soft', integration: 'hard', deployment: 'soft', audit: 'hard' },
  full: { intake: 'hard', design: 'hard', planning: 'hard', implementation: 'hard', validation: 'hard', integration: 'hard', deployment: 'hard', audit: 'hard' },
  maintainer: { intake: 'hard', design: 'hard', planning: 'hard', implementation: 'hard', validation: 'hard', integration: 'hard', deployment: 'soft', audit: 'hard' },
}
const PROFILE_DESIGN: Readonly<Record<Profile, DesignApproval>> = { minimal: 'off', standard: 'status', full: 'record', maintainer: 'record' }
const PROFILE_REVIEW: Readonly<Record<Profile, ArtifactState>> = { minimal: 'off', standard: 'optional', full: 'required', maintainer: 'required' }
/** Requirement id patterns per profile, as the kit writes them (kit/aidlc/cli/profiles.py). */
export const PROFILE_REQ: Readonly<Record<Profile, string>> = {
  minimal: 'REQ-\\d{3}', standard: 'REQ-\\d{3}', full: 'REQ-CSCI-\\d{2}-\\d{3}', maintainer: 'REQ-(?:\\d{3}|AIDLC-\\d{3})',
}

export const DEFAULT_PATHS: WorkspacePaths = {
  aidlcRoot: 'aidlc', requirements: 'docs/requirements', designHld: 'docs/design/hld', designLld: 'docs/design/lld',
  adrs: 'docs/architecture', rtm: 'docs/verification/RTM.md', rtmWaivers: 'docs/verification/RTM-waivers.md',
}

const PROFILES: readonly Profile[] = ['minimal', 'standard', 'full', 'maintainer']
const MODES = ['governance', 'assisted', 'orchestrated']

const text = (value: TomlValue | undefined): string | undefined => (typeof value === 'string' ? value.trim() : undefined)

/** Resolve a parsed config table. */
export function resolveConfig(raw: string): ResolvedConfig {
  const { table, problems } = parseToml(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw)
  const written = text(tomlGet(table, 'profile')) ?? 'standard'
  const known = PROFILES.find(p => p === written.toLowerCase())
  if (known === undefined) problems.push(`profile ${JSON.stringify(written.slice(0, 40))} is not one the kit knows; read as standard`)
  const profile: Profile = known ?? 'standard'

  const gates = { ...PROFILE_GATES[profile] }
  for (const { key } of GATE_TABLE) {
    const value = text(tomlGet(table, `gates.${key}`))
    if (value === undefined || value === 'auto') continue
    if (value === 'hard' || value === 'soft' || value === 'off') gates[key] = value
    else problems.push(`gates.${key} = ${JSON.stringify(value.slice(0, 40))} is not hard, soft or off`)
  }

  const precondition = text(tomlGet(table, 'review.design_precondition'))
  let designApproval = PROFILE_DESIGN[profile]
  if (precondition === 'off' || precondition === 'status' || precondition === 'record') designApproval = precondition
  else if (precondition !== undefined && precondition !== 'auto') problems.push(`review.design_precondition = ${JSON.stringify(precondition.slice(0, 40))} is not off, status or record`)

  const reviewValue = text(tomlGet(table, 'artifacts.review'))
  let review = PROFILE_REVIEW[profile]
  if (reviewValue === 'off' || reviewValue === 'optional' || reviewValue === 'required') review = reviewValue

  const modeValue = text(tomlGet(table, 'adoption.mode'))
  const mode = modeValue !== undefined && MODES.includes(modeValue) ? modeValue : 'governance'
  if (modeValue !== undefined && !MODES.includes(modeValue)) problems.push(`adoption.mode = ${JSON.stringify(modeValue.slice(0, 40))} is not governance, assisted or orchestrated`)

  const reqFormat = text(tomlGet(table, 'identifiers.req_id_format'))
  let reqIdFormat = reqFormat === undefined || reqFormat === 'auto' || reqFormat.length === 0 ? PROFILE_REQ[profile] : reqFormat
  const reqProblem = reqPatternProblem(reqIdFormat)
  if (reqProblem !== null) {
    problems.push(`identifiers.req_id_format is not used (${reqProblem}); the ${profile} default is used`)
    reqIdFormat = PROFILE_REQ[profile]
  }

  const pathOf = (key: string, fallback: string): string => {
    const value = text(tomlGet(table, `paths.${key}`))
    return value === undefined || value.length === 0 ? fallback : slashPath(value).replace(/^\.\//u, '')
  }
  const paths: WorkspacePaths = {
    aidlcRoot: pathOf('aidlc_root', DEFAULT_PATHS.aidlcRoot),
    requirements: pathOf('requirements', DEFAULT_PATHS.requirements),
    designHld: pathOf('design_hld', DEFAULT_PATHS.designHld),
    designLld: pathOf('design_lld', DEFAULT_PATHS.designLld),
    adrs: pathOf('adrs', DEFAULT_PATHS.adrs),
    rtm: pathOf('rtm', DEFAULT_PATHS.rtm),
    rtmWaivers: pathOf('rtm_waivers', DEFAULT_PATHS.rtmWaivers),
  }
  const name = text(tomlGet(table, 'project.name'))
  return {
    profile, profileWritten: written, projectName: name === undefined || name.length === 0 ? null : name,
    kitVersion: text(tomlGet(table, 'kit_version')) ?? null, mode, gates, designApproval, review, reqIdFormat, paths, problems,
  }
}

/** The config block of the snapshot. */
export function configBlock(config: ResolvedConfig): { profile: string; mode: string; design_approval: DesignApproval; gates: GateDef[] } {
  return {
    profile: config.profile, mode: config.mode, design_approval: config.designApproval,
    gates: GATE_TABLE.map(({ key, id, label }) => ({ key, id, label, state: config.gates[key] })),
  }
}

/** Longest requirement id pattern the host runs (a longer one is refused). */
export const REQ_PATTERN_MAX = 120

/** Python's named groups in JavaScript syntax (`(?P<name>` becomes `(?<name>`). */
const toJsPattern = (source: string): string => source.replace(/\(\?P</gu, '(?<')

type QuantifierKind = 'none' | 'once' | 'bounded' | 'unbounded'

/**
 * A quantifier: its kind (`once` is at most one copy, `bounded` a fixed most above one), whether
 * zero copies match (`min0`), whether the count is fixed (`fixed`: none, `{n}`) and whether more
 * than one copy can match (`repeats`).
 */
interface Quantifier { kind: QuantifierKind; min0: boolean; fixed: boolean; repeats: boolean }

/**
 * The characters a part of the pattern can consume, as UTF-16 code-unit ranges, or `any` when the
 * part is not recognised. The sets follow JavaScript without the `u` flag, the engine the host runs.
 */
type CharSet = readonly (readonly [number, number])[] | 'any'

const DIGIT_SET: CharSet = [[0x30, 0x39]]
const WORD_SET: CharSet = [[0x30, 0x39], [0x41, 0x5a], [0x5f, 0x5f], [0x61, 0x7a]]
const SPACE_SET: CharSet = [
  [0x09, 0x0d], [0x20, 0x20], [0xa0, 0xa0], [0x1680, 0x1680], [0x2000, 0x200a], [0x2028, 0x2029], [0x202f, 0x202f],
  [0x205f, 0x205f], [0x3000, 0x3000], [0xfeff, 0xfeff],
]
const charSet = (code: number): CharSet => [[code, code]]

function overlaps(a: CharSet | null, b: CharSet | null): boolean {
  if (a === null || b === null) return false
  if (a === 'any' || b === 'any') return true
  return a.some(([lo, hi]) => b.some(([lo2, hi2]) => lo <= hi2 && lo2 <= hi))
}

function union(a: CharSet | null, b: CharSet | null): CharSet | null {
  if (a === null) return b
  if (b === null) return a
  return a === 'any' || b === 'any' ? 'any' : [...a, ...b]
}

/** One escape at `at` (a backslash): its set, the single character it stands for (if one), and where it ends. */
function readEscape(source: string, at: number, inClass: boolean): { set: CharSet; code: number | null; end: number } {
  const ch = source[at + 1] ?? ''
  const single = (code: number, end: number): { set: CharSet; code: number; end: number } => ({ set: charSet(code), code, end })
  const hex = (count: number): number | null => {
    const digits = source.slice(at + 2, at + 2 + count)
    return digits.length === count && /^[0-9A-Fa-f]+$/u.test(digits) ? Number.parseInt(digits, 16) : null
  }
  if (ch === 'd') return { set: DIGIT_SET, code: null, end: at + 2 }
  if (ch === 'w') return { set: WORD_SET, code: null, end: at + 2 }
  if (ch === 's') return { set: SPACE_SET, code: null, end: at + 2 }
  const controls: Record<string, number> = { t: 0x09, n: 0x0a, v: 0x0b, f: 0x0c, r: 0x0d }
  if (controls[ch] !== undefined) return single(controls[ch]!, at + 2)
  if (ch === 'b' && inClass) return single(0x08, at + 2)
  if (ch === 'x' && hex(2) !== null) return single(hex(2)!, at + 4)
  if (ch === 'u' && hex(4) !== null) return single(hex(4)!, at + 6)
  if (ch === 'c' && /^[A-Za-z]$/u.test(source[at + 2] ?? '')) return single(source.charCodeAt(at + 2) % 32, at + 3)
  if (ch === '0') {
    let end = at + 2
    while (end < at + 4 && /[0-7]/u.test(source[end] ?? '')) end++
    return { set: 'any', code: null, end }
  }
  // Any other letter or digit escape (\D, \S, \W, \b, \p, ...) is not a known set.
  if (/[A-Za-z0-9]/u.test(ch) || ch === '') return { set: 'any', code: null, end: at + 2 }
  return single(ch.charCodeAt(0), at + 2)
}

/** One bracket class at `at` (a `[`), read the way JavaScript reads it: its set and where it ends. */
function readClass(source: string, at: number): { set: CharSet; end: number } {
  let k = at + 1
  const negated = source[k] === '^'
  if (negated) k++
  let set: CharSet | null = null
  const item = (from: number): { set: CharSet; code: number | null; end: number } =>
    source[from] === '\\' ? readEscape(source, from, true) : { set: charSet(source.charCodeAt(from)), code: source.charCodeAt(from), end: from + 1 }
  while (k < source.length && source[k] !== ']') {
    const low = item(k)
    k = low.end
    if (source[k] === '-' && k + 1 < source.length && source[k + 1] !== ']') {
      const high = item(k + 1)
      k = high.end
      set = union(set, low.code !== null && high.code !== null && high.code >= low.code ? [[low.code, high.code]] : 'any')
      continue
    }
    set = union(set, low.set)
  }
  // A negated class is not a known set; `[]` matches nothing.
  return { set: negated ? 'any' : (set ?? []), end: k + 1 }
}

interface Frame {
  /** What may vary in length right before the group (its first part meets it). */
  entry: CharSet | null
  /** What may vary in length right before the current position (optional parts skipped). */
  trailing: CharSet | null
  /** `trailing` at the end of each finished alternative. */
  exits: CharSet | null
  /** Every character a part inside can consume. */
  consumes: CharSet | null
  /** What the group can start with: every part up to and including the first mandatory one, over all alternatives. */
  firsts: CharSet | null
  /** The current alternative has passed a mandatory part, so `firsts` is complete for it. */
  firstDone: boolean
  /** An alternative can match nothing. */
  canBeEmpty: boolean
  /** This group, or a group inside it, holds an alternation. */
  alternation: boolean
  /** This group holds an alternation at its own level. */
  branches: boolean
  /** A part inside varies in length (`?`, `{n,m}`, `+`, `*`, an optional group, an alternation). */
  variable: boolean
  look: boolean
  /** What the current alternative can start with (its parts up to and including the first mandatory one). */
  altFirsts: CharSet | null
  /** The union of `altFirsts` over the finished alternatives. */
  priorFirsts: CharSet | null
  /** A finished alternative can match nothing. */
  priorEmpty: boolean
  /** Two alternatives can start with the same character, or two can match nothing. */
  ambiguous: boolean
  /** The current alternative as a plain literal string so far, or null once it holds anything else. */
  literal: string | null
  /** The finished alternatives as plain literal strings, or null once one was not a plain literal. */
  literals: string[] | null
}

const SIDE_BY_SIDE = 'two parts of varying length that can match the same characters stand side by side'
const SAME_ALTERNATIVES = 'two alternatives of a group can match the same characters'
const REPEATED_GROUP = 'a repeated group holds a quantifier or an alternation'
const UNREAD_GROUP = 'it uses a group form the host does not read'

/**
 * Why the host will not run a requirement id pattern, or null when it is safe to run. The pattern
 * comes from a workspace file, and the host runs it in its own process over every task and
 * requirements file (the kit runs it out of process under a time limit), so a pattern that can
 * backtrack catastrophically would freeze the host. Refused: longer than `REQ_PATTERN_MAX`; a
 * backreference; a `(?` group other than `(?:`, `(?=`, `(?!`, `(?<=`, `(?<!`, `(?<name>` and
 * `(?P<name>` with an ASCII name (inline flags such as `(?i)` included); a group that can match more
 * than once (`+`, `*`, `{n,}`, `{n,m}`, `{n}` with n above 1) and holds a varying quantifier (`?`,
 * `+`, `*`, `{n,}`, `{n,m}`) or an alternation; two parts of varying length whose characters can
 * overlap with only optional parts, or parts those characters also match, between them (`\d+\d*`,
 * `\d?\d?`, `\d{1,9}\d{1,9}`, `\d+-?\d+`, `.+.+`, `\w+\d+`, `(\d)?(\d)?`, `(\d|)(\d|)`); two
 * alternatives of one group that can match the same input: an alternative whose first characters
 * (its parts up to and including the first mandatory one) overlap an earlier alternative's, or that
 * can match nothing while an earlier one can too (`(\d|\d)`, `(\d|\w)`, `(|)`, `(a?|)`,
 * `(?:\d|\d\d)`, `(?:\d(?:x|)|\dx)`), checked in every group but the pattern's top level and a
 * look-around's own alternatives (groups inside a look-around are checked), except a group whose
 * alternatives are all plain literal strings (single characters, no class, set escape, quantifier
 * or group) and pairwise different (`(?:REQ|RFC)`, `(?:REQ|REQ-AIDLC)`; `(a|a)` stays refused);
 * a pattern that does not compile or that matches the empty string. A part of varying length is an
 * atom or a repeated group with `?`, `*`, `+`, `{n,}` or `{n,m}` (n below m), an optional group
 * (`?`, `{0,1}`, `{0}`), or a group with its own alternation. Neighbours with disjoint characters
 * pass (`[A-Z]+\d+`, `[A-Z]+-?\d+`, `[A-Z]{2,5}\d{1,4}`): the known sets are `\d`, `\s`, `\w`, a
 * literal and a bracket class without negation; anything else (`.`, `\D`, a negated class) can
 * match anything. The kit's four profile patterns all pass.
 */
export function reqPatternProblem(source: string): string | null {
  if (source.length > REQ_PATTERN_MAX) return `longer than ${String(REQ_PATTERN_MAX)} characters`
  if (/\\k<|\\[1-9]|\(\?P=/u.test(source)) return 'it uses a backreference'
  const newFrame = (entry: CharSet | null, look: boolean): Frame => ({
    entry, trailing: entry, exits: null, consumes: null, firsts: null, firstDone: false, canBeEmpty: false,
    alternation: false, branches: false, variable: false, look,
    altFirsts: null, priorFirsts: null, priorEmpty: false, ambiguous: false, literal: '', literals: [],
  })
  const stack: Frame[] = [newFrame(null, false)]
  let i = 0
  /** Close the current alternative of `frame` (on `|` or `)`): compare it with the earlier ones. */
  const finishAlternative = (frame: Frame): void => {
    const empty = !frame.firstDone
    if (overlaps(frame.altFirsts, frame.priorFirsts) || (empty && frame.priorEmpty)) frame.ambiguous = true
    frame.priorFirsts = union(frame.priorFirsts, frame.altFirsts)
    frame.priorEmpty ||= empty
    frame.altFirsts = null
    if (frame.literals !== null && frame.literal !== null) frame.literals.push(frame.literal)
    else frame.literals = null
    frame.literal = ''
  }
  /** Alternatives that are plain literal strings, all different, never match the same input. */
  const distinctLiterals = (frame: Frame): boolean =>
    frame.literals !== null && new Set(frame.literals).size === frame.literals.length
  const quantifier = (): Quantifier => {
    const ch = source[i]
    let q: Quantifier = { kind: 'none', min0: false, fixed: true, repeats: false }
    if (ch === '+' || ch === '*') { q = { kind: 'unbounded', min0: ch === '*', fixed: false, repeats: true }; i++ }
    else if (ch === '?') { q = { kind: 'once', min0: true, fixed: false, repeats: false }; i++ }
    else if (ch === '{') {
      const brace = /^\{(\d+)(,(\d*))?\}/u.exec(source.slice(i))
      if (brace !== null) {
        const min = Number(brace[1])
        const max = brace[2] === undefined ? min : brace[3] === '' ? Infinity : Number(brace[3])
        q = {
          kind: max === Infinity ? 'unbounded' : max > 1 ? 'bounded' : 'once',
          min0: min === 0, fixed: max === min, repeats: max > 1,
        }
        i += brace[0].length
      }
    }
    if (q.kind !== 'none' && (source[i] === '?' || source[i] === '+')) i++   // lazy or possessive suffix
    return q
  }
  /**
   * Place one part with characters `set` and quantifier `q` in `frame`. A part whose count varies
   * must not meet what may vary right before it; a fixed part that meets it extends that run.
   */
  const place = (frame: Frame, set: CharSet, q: Quantifier): string | null => {
    if (!q.fixed) {
      if (overlaps(frame.trailing, set)) return SIDE_BY_SIDE
      frame.trailing = q.min0 ? union(frame.trailing, set) : set
    } else if (overlaps(frame.trailing, set)) frame.trailing = union(frame.trailing, set)
    else if (!q.min0) frame.trailing = null
    frame.variable ||= !q.fixed
    frame.consumes = union(frame.consumes, set)
    if (!frame.firstDone) {
      frame.firsts = union(frame.firsts, set)
      frame.altFirsts = union(frame.altFirsts, set)
      frame.firstDone = !q.min0
    }
    return null
  }
  while (i < source.length) {
    const ch = source[i]!
    const top = stack[stack.length - 1]!
    if (ch === '(') {
      const head = /^\((?:\?(?::|=|!|<=|<!|P?<[A-Za-z_]\w*>))?/u.exec(source.slice(i))!
      // Any other `(?` form (an inline flag, a name with `$` or a non-ASCII letter) is not parsed on.
      if (head[0] === '(' && source[i + 1] === '?') return UNREAD_GROUP
      i += head[0].length
      top.literal = null   // an alternative holding a group is not a plain literal
      stack.push(newFrame(top.trailing, ['(?=', '(?!', '(?<=', '(?<!'].includes(head[0])))
      continue
    }
    if (ch === ')') {
      if (stack.length === 1) return 'it does not compile'
      const group = stack.pop()!
      const parent = stack[stack.length - 1]!
      i++
      const q = quantifier()
      finishAlternative(group)
      // A look-around's own alternatives are tried once each and consume nothing; every other group's are compared.
      if (group.branches && !group.look && group.ambiguous && !distinctLiterals(group)) return SAME_ALTERNATIVES
      if (!group.firstDone) group.canBeEmpty = true   // the last alternative
      parent.alternation ||= group.alternation
      parent.variable ||= group.variable
      if (group.look) continue   // a look-around consumes nothing
      if (q.repeats) {
        if (group.alternation || group.variable) return REPEATED_GROUP
        // A repeated group of fixed parts: one part over every character it can consume.
        const problem = place(parent, group.consumes ?? [], group.canBeEmpty ? { ...q, min0: true } : q)
        if (problem !== null) return problem
        continue
      }
      const exits = union(group.exits, group.trailing)
      const empty = q.min0 || group.canBeEmpty
      if (q.min0 || group.branches) {
        // An optional group, or one with its own alternation, is itself a part of varying length.
        if (overlaps(group.firsts, group.entry)) return SIDE_BY_SIDE
        const after = union(exits, group.consumes)
        parent.trailing = empty ? union(after, group.entry) : after
        parent.variable = true
      } else parent.trailing = exits
      parent.consumes = union(parent.consumes, group.consumes)
      if (!parent.firstDone) {
        parent.firsts = union(parent.firsts, group.firsts)
        parent.altFirsts = union(parent.altFirsts, group.firsts)
        parent.firstDone = !empty
      }
      continue
    }
    if (ch === '|') {
      finishAlternative(top)   // the top level's verdict is never read: its alternatives are tried once per position
      top.exits = union(top.exits, top.trailing)
      top.trailing = top.entry
      if (!top.firstDone) top.canBeEmpty = true
      top.firstDone = false
      top.alternation = true
      top.branches = true
      i++
      continue
    }
    if (ch === '^' || ch === '$') { i++; top.literal = null; continue }   // zero width: what runs before still meets what follows
    // One atom: an escape, a character class, `.` or a single character, then its quantifier.
    let set: CharSet
    let literal: string | null = null   // the one character the atom stands for, if it is a plain literal
    if (ch === '\\') {
      const escape = readEscape(source, i, false)
      set = escape.set
      literal = escape.code === null ? null : String.fromCharCode(escape.code)
      i = escape.end
    } else if (ch === '[') { const cls = readClass(source, i); set = cls.set; i = cls.end }
    else { set = ch === '.' ? 'any' : charSet(source.charCodeAt(i)); literal = ch === '.' ? null : ch; i++ }
    const q = quantifier()
    top.literal = top.literal !== null && literal !== null && q.kind === 'none' ? top.literal + literal : null
    const problem = place(top, set, q)
    if (problem !== null) return problem
  }
  if (stack.length !== 1) return 'it does not compile'
  try {
    if (new RegExp(toJsPattern(source)).test('')) return 'it matches the empty string'
  } catch {
    return 'it does not compile'
  }
  return null
}

/**
 * The requirement id pattern as a global JavaScript regex. The kit's patterns are Python regexes;
 * the subset its configs use (`\d`, `{n}`, groups, alternation) reads the same in JavaScript.
 * A pattern `reqPatternProblem` refuses falls back to the profile default.
 */
export function reqIdRegex(config: Pick<ResolvedConfig, 'reqIdFormat' | 'profile'>): RegExp {
  const source = reqPatternProblem(config.reqIdFormat) === null ? config.reqIdFormat : PROFILE_REQ[config.profile]
  return new RegExp(toJsPattern(source), 'g')
}
