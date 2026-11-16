/**
 * Tier 1 parsers: one pure function per lifecycle file kind (task, plan, tracker, requirements
 * document, review record, agent handoff). Each takes the file's text (as read from disk, byte
 * order mark and CRLF included) and returns plain data; none throws on a malformed file, it
 * returns what it could read plus `problems`. They follow the kit's own parse where the kit has
 * one (section walk, status values, Task Breakdown and Milestones tables, `Task NN` dependency
 * tokens, the last seal comment of a review record), so the pane and the gates agree.
 */

import type { TaskStatus } from '../contract/index.js'
import {
  bullets, checkboxes, clip, firstValue, isSeparatorRow, normalizeText, plain, sectionMap, sections, stripComments, tableRows,
} from './text.js'

// ---------------------------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------------------------

export const TASK_FILE = /^task-(\d+)-[a-z0-9-]+\.md$/u

export interface ParsedStatus { status: TaskStatus; since: string | null; commit: string | null; raw: string; valid: boolean }

const STATUS_PATTERNS: [RegExp, (m: RegExpExecArray) => Omit<ParsedStatus, 'raw' | 'valid'>][] = [
  [/^pending\s*$/u, () => ({ status: 'pending', since: null, commit: null })],
  [/^in_progress(?:\s*\((\d{4}-\d{2}-\d{2})\))?\s*$/u, m => ({ status: 'in_progress', since: m[1] ?? null, commit: null })],
  [/^review\s*$/u, () => ({ status: 'review', since: null, commit: null })],
  [/^complete\s*\(commit\s+([0-9a-f]{7,40}),\s*(\d{4}-\d{2}-\d{2})\)\s*$/u, m => ({ status: 'complete', since: m[2]!, commit: m[1]! })],
  [/^abandoned\s*\((\d{4}-\d{2}-\d{2}).*\)\s*$/u, m => ({ status: 'abandoned', since: m[1]!, commit: null })],
]

/**
 * A task's status line (the kit's TSK status values). A value the kit would refuse is read by its
 * first word when that word is a status, otherwise as pending, and marked invalid.
 */
export function parseStatus(line: string): ParsedStatus {
  const raw = line.trim()
  for (const [pattern, read] of STATUS_PATTERNS) {
    const match = pattern.exec(raw)
    if (match !== null) return { ...read(match), raw, valid: true }
  }
  const word = /^([a-z_]+)/u.exec(raw)?.[1]
  const loose: TaskStatus = word === 'in_progress' || word === 'review' || word === 'complete' || word === 'abandoned' ? word : 'pending'
  const date = /(\d{4}-\d{2}-\d{2})/u.exec(raw)?.[1] ?? null
  const commit = loose === 'complete' ? /\b([0-9a-f]{7,40})\b/u.exec(raw)?.[1] ?? null : null
  return { status: loose, since: date, commit, raw, valid: false }
}

export interface ParsedSubtask { id: string; title: string; done: number; total: number }
export interface ParsedTask {
  id: number
  title: string
  type: string | null
  scope: string | null
  priority: string | null
  phase: string | null
  status: ParsedStatus
  requirements: string[]
  designRefs: string[]
  dependsOn: number[]
  subtasks: ParsedSubtask[]
  acceptance: { done: number; total: number }
  hasBom: boolean
  problems: string[]
}

const PLACEHOLDER = /^(?:\.\.\.|…|none|n\/a|-|—|tbd|<.*>)$/iu
/** A section value with comments removed, or null when the section is empty or a placeholder. */
const valueOf = (body: string | undefined): string | null => {
  const value = plain(firstValue(body))
  return value.length === 0 || PLACEHOLDER.test(value) ? null : value
}

/** REQ ids the regex finds, in order, each once. */
export function reqIds(text: string, regex: RegExp): string[] {
  const out: string[] = []
  regex.lastIndex = 0
  for (let match = regex.exec(text); match !== null; match = regex.exec(text)) {
    if (match[0].length === 0) { regex.lastIndex++; continue }
    if (!out.includes(match[0])) out.push(match[0])
  }
  return out
}

/** Design references: each bullet's first path-like token (anchor kept), or the bullet text. */
function designRefs(body: string | undefined): string[] {
  const out: string[] = []
  for (const item of bullets(body)) {
    const text = plain(item)
    if (PLACEHOLDER.test(text)) continue
    const token = /`?([A-Za-z0-9_.~-]*\/[^\s`,;()]+)`?/u.exec(text)?.[1] ?? text
    const ref = token.replace(/[.,;:]+$/u, '')
    if (ref.length > 0 && !out.includes(ref)) out.push(ref)
  }
  return out
}

/** `Task NN` tokens in a Dependencies body (comments removed), in order, each once. */
export function dependencyIds(body: string | undefined, self: number): number[] {
  const out: number[] = []
  if (body === undefined) return out
  for (const match of stripComments(body).matchAll(/\bTask[ \t]+(\d+)\b/gu)) {
    const id = Number(match[1])
    if (id !== self && !out.includes(id)) out.push(id)
  }
  return out
}

const SUBTASK = /^Sub-?Task\s+([^\s:—–-][^\s:—–]*)\s*(?:[—–:]|\s-\s|-)?\s*(.*)$/iu

/** Sub-tasks: `### Sub-Task <id> — <title>` headings under Implementation Plan, each with its checkboxes. */
function subtasks(text: string, taskId: number): ParsedSubtask[] {
  const plan = sections(text, [2]).find(section => section.heading === 'Implementation Plan')
  if (plan === undefined) return []
  const out: ParsedSubtask[] = []
  for (const section of sections(plan.body, [3])) {
    const match = SUBTASK.exec(section.heading)
    if (match === null) continue
    const id = match[1]!.replace(/^NN(?=\.)/u, String(taskId)).replace(/[.:]+$/u, '')
    const title = plain(match[2] ?? '')
    out.push({ id: clip(id, 40), title: clip(title, 200), ...checkboxes(section.body) })
  }
  return out
}

/** The title from the `# Task N: <title>` line (byte order mark tolerated), else the first H1, else the slug. */
function taskTitle(text: string, slug: string): string {
  const exact = /^#\s*Task\s+\d+\s*:\s*(.+?)\s*$/mu.exec(text)
  if (exact !== null) return plain(exact[1]!)
  const any = /^#\s+(.+?)\s*$/mu.exec(text)
  if (any !== null) return plain(any[1]!)
  return slug.replace(/-/gu, ' ')
}

/**
 * One task file. `fileName` is the base name (`task-42-slug.md`); the id comes from it, as in the
 * kit. Requirements are the REQ ids cited in `## Requirements`, or anywhere in the file (outside
 * comments) when that section cites none, which is the kit's intake rule.
 */
export function parseTask(raw: string, fileName: string, reqRegex: RegExp): ParsedTask | null {
  const name = TASK_FILE.exec(fileName)
  if (name === null) return null
  const id = Number(name[1])
  const hasBom = raw.charCodeAt(0) === 0xfeff
  const text = normalizeText(raw)
  const map = sectionMap(text)
  const problems: string[] = []
  const statusLine = firstValue(map.get('Status:'))
  const status = statusLine.length === 0
    ? { status: 'pending' as const, since: null, commit: null, raw: '', valid: false }
    : parseStatus(statusLine)
  if (statusLine.length === 0) problems.push('has no status line under "## Status:"')
  else if (!status.valid) problems.push(`has a status the kit does not accept: ${clip(statusLine, 80)}`)
  const reqSection = stripComments(map.get('Requirements') ?? '')
  let requirements = reqIds(reqSection, reqRegex)
  if (requirements.length === 0) requirements = reqIds(stripComments(text), reqRegex)
  const slug = fileName.replace(/^task-\d+-/u, '').replace(/\.md$/u, '')
  const accept = checkboxes(map.get('Acceptance Criteria') ?? '')
  return {
    id,
    title: clip(taskTitle(text, slug), 200),
    type: valueOf(map.get('Type')),
    scope: valueOf(map.get('Scope Classification')),
    priority: valueOf(map.get('Priority:') ?? map.get('Priority')),
    phase: valueOf(map.get('Phase:') ?? map.get('Phase')),
    status,
    requirements: requirements.slice(0, 200),
    designRefs: designRefs(map.get('Design References')).slice(0, 100),
    dependsOn: dependencyIds(map.get('Dependencies'), id).slice(0, 200),
    subtasks: subtasks(text, id).slice(0, 100),
    acceptance: accept,
    hasBom,
    problems,
  }
}

// ---------------------------------------------------------------------------------------------
// Plans
// ---------------------------------------------------------------------------------------------

export const PLAN_FILE = /^plan-[a-z0-9-]+\.md$/u

export interface ParsedMilestone { name: string; due: string | null; tasks: number[] }
export interface ParsedPlan {
  title: string
  status: string                          // draft | active | complete | abandoned | the first word written
  statusValid: boolean
  overview: string
  tasks: number[]                         // Task Breakdown ids, table order
  milestones: ParsedMilestone[]
  milestoneProblems: string[]
}

const PLAN_STATUS = /^(draft|active|complete\s*\(\d{4}-\d{2}-\d{2}\)|abandoned\s*\(\d{4}-\d{2}-\d{2}.*\))\s*$/u
const NO_TASKS = new Set(['', 'none', 'n/a', '-', '—'])

/** Task Breakdown ids: rows whose first cell is a number (the kit's `task_breakdown_ids`). */
export function breakdownIds(text: string): number[] {
  const body = sectionMap(text).get('Task Breakdown') ?? ''
  const out: number[] = []
  for (const cells of tableRows(body)) {
    const match = /^(\d+)$/u.exec(cells[0] ?? '')
    if (match !== null) out.push(Number(match[1]))
  }
  return out
}

/** The Milestones table with the kit's PLN-4.8 problems (`parse_milestones`). */
export function milestones(text: string): { milestones: ParsedMilestone[]; problems: string[] } {
  const body = sectionMap(text).get('Milestones')
  if (body === undefined) return { milestones: [], problems: [] }
  const breakdown = new Set(breakdownIds(text))
  const rows = tableRows(stripComments(body))
  const separator = rows.map(isSeparatorRow)
  const out: ParsedMilestone[] = []
  const problems: string[] = []
  const names = new Set<string>()
  const owner = new Map<number, string>()
  rows.forEach((cells, i) => {
    const header = (i + 1 < rows.length && separator[i + 1]) || (cells[0] ?? '').toLowerCase() === 'milestone'
    if (separator[i] || header) return
    const name = cells[0] ?? ''
    const dueCell = (cells[1] ?? '').replace(/`/gu, '').trim()
    const tasksCell = cells[2] ?? ''
    if (name.length === 0) { problems.push('a milestone row has no name'); return }
    const key = name.split(/\s+/u).join(' ').toLowerCase()
    if (names.has(key)) problems.push(`milestone ${name} is used twice`)
    names.add(key)
    const due = /^\d{4}-\d{2}-\d{2}$/u.test(dueCell) && !Number.isNaN(Date.parse(`${dueCell}T00:00:00Z`)) ? dueCell : null
    if (due === null) problems.push(`milestone ${name} has a due date that is not YYYY-MM-DD`)
    const tokens = tasksCell.split(',').map(token => token.trim())
    if (tokens.every(token => NO_TASKS.has(token.toLowerCase()))) { problems.push(`milestone ${name} lists no tasks`); return }
    const tasks: number[] = []
    for (const token of tokens) {
      if (token.length === 0) continue
      if (!/^\d+$/u.test(token)) { problems.push(`milestone ${name} names ${token}, which is not a task id`); continue }
      const id = Number(token)
      if (tasks.includes(id)) continue
      tasks.push(id)
      if (!breakdown.has(id)) problems.push(`milestone ${name} names task ${String(id)}, which is not in the Task Breakdown`)
      if (owner.has(id)) problems.push(`task ${String(id)} is in two milestones`)
      else owner.set(id, name)
    }
    if (due !== null) out.push({ name: clip(plain(name), 200), due, tasks })
  })
  return { milestones: out, problems }
}

export function parsePlan(raw: string, fileName: string): ParsedPlan {
  const text = normalizeText(raw)
  const map = sectionMap(text)
  const statusLine = firstValue(map.get('Status:'))
  const statusValid = PLAN_STATUS.test(statusLine)
  const word = /^([a-z_]+)/u.exec(statusLine)?.[1] ?? (statusLine.length === 0 ? 'draft' : 'unknown')
  const h1 = /^#\s+(.+?)\s*$/mu.exec(text)?.[1] ?? fileName.replace(/^plan-/u, '').replace(/\.md$/u, '').replace(/-/gu, ' ')
  const title = plain(h1.replace(/^Implementation Plan\s*:\s*/iu, ''))
  const overviewBody = stripComments(map.get('Overview') ?? '').trim()
  const overview = overviewBody.split(/\n\s*\n/u)[0] ?? ''
  const parsed = milestones(text)
  return {
    title: clip(title, 200), status: clip(word, 80), statusValid, overview: clip(plain(overview), 400),
    tasks: breakdownIds(text), milestones: parsed.milestones, milestoneProblems: parsed.problems,
  }
}

// ---------------------------------------------------------------------------------------------
// Tracker
// ---------------------------------------------------------------------------------------------

export interface ParsedTracker {
  /** Task ids the tracker mentions anywhere as `Task NN` (the kit's drift rule). */
  mentioned: Set<number>
  /** Task ids on a ticked checkbox row (`- [x] Task NN ...`). */
  ticked: Set<number>
}

export function parseTracker(raw: string): ParsedTracker {
  const text = normalizeText(raw)
  const mentioned = new Set<number>()
  const ticked = new Set<number>()
  for (const match of text.matchAll(/\bTask (\d+)\b/gu)) mentioned.add(Number(match[1]))
  for (const match of text.matchAll(/^\s*[-*+]\s*\[[xX]\]\s*Task[ \t]+(\d+)\b/gmu)) ticked.add(Number(match[1]))
  return { mentioned, ticked }
}

// ---------------------------------------------------------------------------------------------
// Requirements
// ---------------------------------------------------------------------------------------------

export interface ParsedRequirement { id: string; title: string }

/**
 * REQ headings of one requirements document: a heading line that starts with a REQ id, its
 * title after `:` or a dash. Ids cited only in prose are not definitions here (the kit's intake
 * check counts them, so a finding may still name one).
 */
export function parseRequirements(raw: string, reqRegex: RegExp): ParsedRequirement[] {
  const text = stripComments(normalizeText(raw))
  const out: ParsedRequirement[] = []
  const seen = new Set<string>()
  for (const section of sections(text, [1, 2, 3, 4, 5, 6])) {
    const ids = reqIds(section.heading, reqRegex)
    const id = ids[0]
    if (id === undefined || !section.heading.replace(/^[`*_[]+/u, '').startsWith(id) || seen.has(id)) continue
    seen.add(id)
    const rest = section.heading.slice(section.heading.indexOf(id) + id.length).replace(/^[`*_\]]+/u, '')
    const title = plain(rest.replace(/^\s*(?:[:—–-]|\s)\s*/u, ''))
    out.push({ id, title: clip(title, 200) })
  }
  return out
}

// ---------------------------------------------------------------------------------------------
// RTM waivers
// ---------------------------------------------------------------------------------------------

/** Line breaks as Python `str.splitlines` reads them (the kit splits the waivers file with it). */
const PY_LINES = /\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/u
/** Header cells the kit skips (`rtm._parse_waiver_table_row`). */
const WAIVER_HEADERS: ReadonlySet<string> = new Set(['req-id', 'test path', 'reference'])

/**
 * The requirement ids an RTM waivers file accepts as orphans: the first cell of each table row
 * under a `## ` heading the kit reads as "REQs without tests". Mirrors the kit exactly
 * (`aidlc/cli/verifiers/rtm.py` `_parse_waiver_rows`): no comment stripping, a heading is a line
 * that starts with `## `, a row is a line that starts with `|` after trimming and has at least
 * four cells, a first cell that is empty, starts with `-` or is a header word is skipped, and
 * backticks around the id are dropped. The kit judges the shape of each row separately; a row it
 * reports as malformed still suppresses the orphan, so it counts here too.
 */
export function parseWaivedReqs(raw: string): ReadonlySet<string> {
  const out = new Set<string>()
  let inReqs: boolean | null = null
  for (const line of raw.split(PY_LINES)) {
    if (line.startsWith('## ')) {
      const heading = line.slice(3).trim().toLowerCase()
      if (heading.includes('without tests') || heading.includes('reqs without')) inReqs = true
      else if (heading.includes('without `verifies') || heading.includes('without verifies') || heading.includes('tests without')
        || heading.includes('design references') || heading.includes('unknown req')) inReqs = false
      else inReqs = null
      continue
    }
    if (inReqs !== true) continue
    const trimmed = line.trim()
    if (!trimmed.startsWith('|')) continue
    const cells = trimmed.replace(/^\|+|\|+$/gu, '').split('|').map(cell => cell.trim())
    if (cells.length < 4) continue
    const first = cells[0]!
    if (first.length === 0 || first.startsWith('-') || WAIVER_HEADERS.has(first.toLowerCase())) continue
    const id = first.replace(/^`+|`+$/gu, '')
    if (id.length > 0 && id.length <= 200) out.add(id)
  }
  return out
}

// ---------------------------------------------------------------------------------------------
// Review records
// ---------------------------------------------------------------------------------------------

export const REVIEW_FILE = /^review-(\d+)-([a-z]+)\.md$/u

export interface ParsedReview {
  verdict: string | null                  // APPROVE | REQUEST_CHANGES | BLOCK | ABSTAIN | what is written
  sealed: boolean
  sealedAt: string | null                 // as written in the seal
  mode: 'human' | 'headless' | null
}

/** A review record: verdict, the last `<!-- aidlc-seal ... -->` comment, the reviewer mode. */
export function parseReview(raw: string): ParsedReview {
  const text = normalizeText(raw)
  // The seal is the last seal comment: an earlier one is body text (the kit's rule).
  const open = /<!--\s*aidlc-seal/gu
  let start = -1
  let openLength = 0
  for (let match = open.exec(text); match !== null; match = open.exec(text)) { start = match.index; openLength = match[0].length }
  let seal: Map<string, string> | null = null
  if (start !== -1) {
    const end = text.indexOf('-->', start)
    if (end !== -1) {
      seal = new Map()
      const inner = text.slice(start + openLength, end)
      for (const line of inner.split('\n')) {
        const colon = line.indexOf(':')
        if (colon > 0) seal.set(line.slice(0, colon).trim(), line.slice(colon + 1).trim())
      }
    }
  }
  const body = start === -1 ? text : text.slice(0, start)
  const map = sectionMap(body)
  const verdictText = firstValue(map.get('Verdict:')).toUpperCase()
  const reviewer = stripComments(map.get('Reviewer') ?? '')
  const modeWord = /^\s*[-*]?\s*mode\s*:\s*([A-Za-z-]+)/imu.exec(reviewer)?.[1]?.toLowerCase()
  const mode = modeWord === 'human' ? 'human' : modeWord === 'headless' || modeWord === 'subagent' ? 'headless' : null
  const sealedAt = seal?.get('sealed_at') ?? null
  const placeholder = (value: string | null | undefined): boolean => value === undefined || value === null || value.length === 0 || value.startsWith('<')
  return {
    verdict: verdictText.length === 0 || verdictText.startsWith('<') ? null : clip(verdictText.split(/\s+/u)[0]!, 200),
    sealed: seal !== null && !placeholder(seal.get('body_sha256')) && !placeholder(sealedAt),
    sealedAt: placeholder(sealedAt) ? null : sealedAt,
    mode,
  }
}

// ---------------------------------------------------------------------------------------------
// Agent handoffs
// ---------------------------------------------------------------------------------------------

export const HANDOFF_FILE = /^task-(\d+)\.(json|ya?ml)$/u

export interface ParsedHandoff { agent: string; role: string; commits: number; testsRun: number }

const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0)

/**
 * An agent handoff manifest (`agent-handoffs/task-N.json`, or the template's YAML form read line
 * by line). `testsRun` is the number of tests the recorded commands ran (passed + failed +
 * skipped), or the number of entries in an older list form.
 */
export function parseHandoff(raw: string, fileName: string): ParsedHandoff | null {
  const text = normalizeText(raw)
  if (fileName.endsWith('.json')) {
    let data: unknown
    try {
      data = JSON.parse(text)
    } catch {
      return null
    }
    if (typeof data !== 'object' || data === null || Array.isArray(data)) return null
    const record = data as Record<string, unknown>
    const agent = (typeof record.agent === 'object' && record.agent !== null ? record.agent : {}) as Record<string, unknown>
    const commits = Array.isArray(record.commits) ? record.commits.length : 0
    let testsRun = 0
    const tests = record.tests_run
    if (Array.isArray(tests)) testsRun = tests.length
    else if (typeof tests === 'object' && tests !== null) {
      const commands = (tests as Record<string, unknown>).commands
      if (Array.isArray(commands)) {
        for (const entry of commands) {
          if (typeof entry !== 'object' || entry === null) continue
          const row = entry as Record<string, unknown>
          testsRun += count(row.passed) + count(row.failed) + count(row.skipped)
        }
      }
    }
    return {
      agent: clip(typeof agent.name === 'string' ? agent.name.trim() : '', 200),
      role: clip(typeof agent.role === 'string' ? agent.role.trim() : '', 80),
      commits, testsRun,
    }
  }
  // YAML: the kit's constrained shape (no anchors, no flow style).
  const lines = stripComments(text).split('\n').map(line => line.replace(/\s+#.*$/u, ''))
  let agent = ''
  let role = ''
  let commits = 0
  let testsRun = 0
  let block = ''
  for (const line of lines) {
    const top = /^([a-z_]+):/u.exec(line)
    if (top !== null) block = top[1]!
    const field = /^\s+([a-z_]+):\s*(.*?)\s*$/u.exec(line)
    const unquote = (value: string): string => value.replace(/^(["'])(.*)\1$/u, '$2')
    if (block === 'agent' && field !== null) {
      if (field[1] === 'name') agent = unquote(field[2]!)
      if (field[1] === 'role') role = unquote(field[2]!)
    }
    if (block === 'commits' && /^\s*-\s+sha\s*:/u.test(line)) commits++
    if (block === 'tests_run') {
      const number = /^\s+(?:-\s+)?(passed|failed|skipped)\s*:\s*(\d+)/u.exec(line)
      if (number !== null) testsRun += Number(number[2])
    }
  }
  return { agent: clip(agent, 200), role: clip(role, 80), commits, testsRun }
}
