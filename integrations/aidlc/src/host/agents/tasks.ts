/**
 * Task file editing for `aidlc_task_write` (MASTER-PLAN A.8): create a task from the project's
 * template for its scope, set its status, tick a criterion, add or tick its tracker row. Pure text
 * functions; the tool (tools.ts) reads and writes the files.
 *
 * The output follows the kit's task schema (`verifiers/task_schema.py`): the H1 `# Task N: Title`,
 * the required `##` headings in order (the Trivial set for a Trivial scope), the status values
 * `pending`, `in_progress (YYYY-MM-DD)`, `review`, `complete (commit <sha>, YYYY-MM-DD)` and
 * `abandoned (YYYY-MM-DD, reason)`, dependencies as `Task NN`, sub-tasks as `### Sub-Task N.k`.
 * A field the caller does not give keeps the template's own text, so the planning gate judges
 * exactly what is there; nothing is invented.
 */

import type { TaskStatus } from '../../contract/index.js'

/** Byte order mark and CRLF removed (the rest of the text is left exactly as written). */
export function lf(raw: string): string {
  const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw
  return text.includes('\r') ? text.replace(/\r\n?/gu, '\n') : text
}

/** Apply a change to the LF form of a file and give it back with its own BOM and line ends. */
export function editText(raw: string, change: (text: string) => string): string {
  const bom = raw.charCodeAt(0) === 0xfeff ? '\ufeff' : ''
  const crlf = raw.includes('\r\n')
  const out = change(lf(raw))
  return bom + (crlf ? out.replace(/\n/gu, '\r\n') : out)
}

export const TASK_TYPES = ['Feature', 'Bug Fix', 'Infrastructure', 'Refactor', 'Hotfix', 'Documentation'] as const
export const PRIORITIES = ['P0 Critical', 'High', 'Medium', 'Low'] as const
export const COMPLEXITIES = ['Low', 'Medium', 'High'] as const
export const SCOPES = ['Trivial', 'Standard', 'Architectural'] as const
export const STATUSES: readonly TaskStatus[] = ['pending', 'in_progress', 'review', 'complete', 'abandoned']

/** The kit's `templates/task.md` structure with its placeholder values (used when the workspace has no template). */
export const STANDARD_TEMPLATE = `# Task NN: <Imperative Verb Phrase>

## Type
Feature

## Status:
pending

## User Story
As a <role>, I want <capability> so that <benefit>.

## Priority:
Medium

## Complexity:
Medium

## Phase:
standalone

## Scope Classification
Standard

## Requirements
- REQ-001

## Design References
- docs/design/lld/example.md#section

## Current State
- ...

## Implementation Plan

### Sub-Task NN.1 — <description>

**File(s):** \`path/to/file.py\`

**Acceptance criteria:**
- [ ] ...

## Files to Create
| File | Purpose |
|------|---------|
| \`path/to/new_file.py\` | ... |

## Files to Modify
| File | Change |
|------|--------|
| \`path/to/existing.py\` | ... |

## Dependencies
- None

## Testing

### Unit Tests
- [ ] ...

### Integration Tests
- [ ] ...

### E2E Tests
- [ ] ...

### Verification Commands
\`\`\`bash
python -m pytest tests/unit/test_relevant.py -v
\`\`\`

## Risks
- None foreseen

## Acceptance Criteria
- [ ] All new/changed tests pass
- [ ] No regressions in existing test suite
- [ ] ...
`

/** The kit's `templates/task-trivial.md` structure. */
export const TRIVIAL_TEMPLATE = `# Task NN: <Imperative Verb Phrase>

## Type
Feature

## Status:
pending

## Scope Classification
Trivial

## Requirements
- REQ-001

## Design References
- docs/design/lld/example.md#section

## Implementation Plan
- ...

## Files to Modify
| File | Change |
|------|--------|
| \`path/to/file.py\` | ... |

## Testing
\`\`\`bash
python -m pytest tests/unit/test_relevant.py -q
\`\`\`

## Acceptance Criteria
- [ ] ...
`

export interface SubtaskInput { title: string; files?: readonly string[]; criteria?: readonly string[] }
export interface FileRow { path: string; note?: string }

export interface CreateInput {
  id: number
  title: string
  type?: string
  scope?: string
  priority?: string
  complexity?: string
  phase?: string
  user_story?: string
  requirements?: readonly string[]
  design_refs?: readonly string[]
  current_state?: readonly string[]
  subtasks?: readonly SubtaskInput[]
  files_create?: readonly FileRow[]
  files_modify?: readonly FileRow[]
  depends_on?: readonly number[]
  verification?: readonly string[]
  risks?: readonly string[]
  acceptance?: readonly string[]
}

/** Text for one line of a task file: no line breaks, no HTML comment markers, trimmed and capped. */
export function line(text: string, max = 400): string {
  return text.replace(/[\r\n\u2028\u2029]+/gu, ' ').replace(/<!--|-->/gu, '').replace(/\s+/gu, ' ').trim().slice(0, max)
}

/** `task-<id>-<slug>.md` from the title (the kit's file pattern `^task-(\d+)-[a-z0-9-]+\.md$`). */
export function taskFileName(id: number, title: string): string {
  const slug = title.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 48).replace(/-+$/u, '') || 'task'
  return `task-${String(id)}-${slug}.md`
}

/** The level-2 sections of a text: heading line index and the range of its body. */
function h2(lines: readonly string[]): { name: string; at: number; end: number }[] {
  const out: { name: string; at: number; end: number }[] = []
  let fence = false
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i]!
    if (/^\s*```/u.test(text)) fence = !fence
    if (fence) continue
    const match = /^##\s+(.+?)\s*$/u.exec(text)
    if (match !== null && !text.startsWith('###')) {
      if (out.length > 0) out[out.length - 1]!.end = i
      out.push({ name: match[1]!, at: i, end: lines.length })
    }
  }
  return out
}

const sameHeading = (a: string, b: string): boolean => a.replace(/:\s*$/u, '').trim().toLowerCase() === b.replace(/:\s*$/u, '').trim().toLowerCase()

/** Replace the body of one `## heading` section (the heading line is kept as written). */
export function setSection(text: string, heading: string, body: string): string {
  const lines = text.split('\n')
  const section = h2(lines).find(entry => sameHeading(entry.name, heading))
  if (section === undefined) return text
  const next = [...lines.slice(0, section.at + 1), ...body.replace(/\n+$/u, '').split('\n'), '', ...lines.slice(section.end)]
  return next.join('\n')
}

const bullets = (items: readonly string[]): string => items.map(item => `- ${line(item)}`).join('\n')
const checks = (items: readonly string[]): string => items.map(item => `- [ ] ${line(item)}`).join('\n')
const code = (path: string): string => `\`${line(path, 300).replace(/`/gu, '')}\``
const cell = (text: string): string => line(text, 300).replace(/\|/gu, '\\|')

/** Pick one allowed value case-insensitively, or throw with the list. */
export function oneOf<T extends string>(field: string, value: string | undefined, allowed: readonly T[]): T | undefined {
  if (value === undefined || value.trim() === '') return undefined
  const hit = allowed.find(item => item.toLowerCase() === value.trim().toLowerCase())
  if (hit === undefined) throw new Error(`${field} must be one of: ${allowed.join(', ')}.`)
  return hit
}

/** A new task file from the template, with every given field filled in. */
export function renderTask(template: string, input: CreateInput): string {
  const scope = oneOf('scope', input.scope, SCOPES) ?? (template.includes('Trivial') && !template.includes('## User Story') ? 'Trivial' : 'Standard')
  const trivial = scope === 'Trivial'
  let text = lf(template).replace(/\n*$/u, '\n')
  const title = line(input.title, 200)
  if (title === '') throw new Error('A task needs a title.')
  text = /^#\s+Task\b.*$/mu.test(text) ? text.replace(/^#\s+Task\b.*$/mu, `# Task ${String(input.id)}: ${title}`) : `# Task ${String(input.id)}: ${title}\n\n${text}`
  const set = (heading: string, body: string | undefined): void => { if (body !== undefined && body !== '') text = setSection(text, heading, body) }
  set('Type', oneOf('type', input.type, TASK_TYPES))
  set('Status:', 'pending')
  set('Scope Classification', scope)
  if (!trivial) {
    set('User Story', input.user_story !== undefined ? line(input.user_story, 1000) : undefined)
    set('Priority:', oneOf('priority', input.priority, PRIORITIES))
    set('Complexity:', oneOf('complexity', input.complexity, COMPLEXITIES))
    if (input.phase !== undefined && input.phase.trim() !== '') {
      const phase = input.phase.trim()
      if (!/^(?:\d{1,4}|standalone)$/u.test(phase)) throw new Error('phase is a phase number of the owning plan, or standalone.')
      set('Phase:', phase)
    }
    if (input.current_state !== undefined && input.current_state.length > 0) set('Current State', bullets(input.current_state))
  }
  if (input.requirements !== undefined && input.requirements.length > 0) set('Requirements', bullets(input.requirements))
  if (input.design_refs !== undefined && input.design_refs.length > 0) set('Design References', bullets(input.design_refs))
  if (input.subtasks !== undefined && input.subtasks.length > 0) {
    if (trivial) {
      set('Implementation Plan', bullets(input.subtasks.map(sub => sub.title)))
    } else {
      const blocks = input.subtasks.slice(0, 50).map((sub, i) => {
        const parts = [`### Sub-Task ${String(input.id)}.${String(i + 1)} — ${line(sub.title, 200)}`]
        if (sub.files !== undefined && sub.files.length > 0) parts.push('', `**File(s):** ${sub.files.map(code).join(', ')}`)
        if (sub.criteria !== undefined && sub.criteria.length > 0) parts.push('', '**Acceptance criteria:**', checks(sub.criteria))
        return parts.join('\n')
      })
      set('Implementation Plan', `\n${blocks.join('\n\n')}`)
    }
  }
  const table = (head: string, rows: readonly FileRow[]): string =>
    [head, '|------|------|', ...rows.map(row => `| ${code(row.path)} | ${cell(row.note ?? '')} |`)].join('\n')
  if (!trivial && input.files_create !== undefined) set('Files to Create', input.files_create.length === 0 ? 'None' : table('| File | Purpose |', input.files_create))
  if (input.files_modify !== undefined) set('Files to Modify', input.files_modify.length === 0 ? 'None' : table('| File | Change |', input.files_modify))
  if (!trivial && input.depends_on !== undefined) {
    const ids = [...new Set(input.depends_on.filter(id => Number.isSafeInteger(id) && id > 0 && id !== input.id))]
    set('Dependencies', ids.length === 0 ? '- None' : ids.map(id => `- Task ${String(id)}`).join('\n'))
  }
  if (input.verification !== undefined && input.verification.length > 0) {
    const block = ['```bash', ...input.verification.map(command => line(command, 500)), '```'].join('\n')
    if (trivial) set('Testing', block)
    else text = text.replace(/(###\s+Verification Commands\s*\n)```[a-z]*\n[\s\S]*?\n```/u, (_m, head: string) => `${head}${block}`)
  }
  if (!trivial && input.risks !== undefined && input.risks.length > 0) set('Risks', bullets(input.risks))
  if (input.acceptance !== undefined && input.acceptance.length > 0) set('Acceptance Criteria', checks(input.acceptance))
  return text.replace(/\n{3,}/gu, '\n\n')
}

// ---- status ------------------------------------------------------------------------------------

export interface StatusInput { status: string; commit?: string; reason?: string; date: string }

/** The kit's status value for a change. */
export function statusValue(input: StatusInput): string {
  const status = oneOf('status', input.status, STATUSES)
  if (status === undefined) throw new Error(`status must be one of: ${STATUSES.join(', ')}.`)
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(input.date)) throw new Error('bad date')
  switch (status) {
    case 'pending': return 'pending'
    case 'in_progress': return `in_progress (${input.date})`
    case 'review': return 'review'
    case 'complete': {
      const commit = (input.commit ?? '').trim().toLowerCase()
      if (!/^[0-9a-f]{7,40}$/u.test(commit)) throw new Error('A complete task names its commit: give commit as the 7 to 40 character hex sha.')
      return `complete (commit ${commit}, ${input.date})`
    }
    default: {
      const reason = line(input.reason ?? '', 200).replace(/[()]/gu, '')
      if (reason === '') throw new Error('An abandoned task needs a reason.')
      return `abandoned (${input.date}, ${reason})`
    }
  }
}

/**
 * Put a status value in the task file: the value line under `## Status:` (comments and blank
 * lines skipped), the value after the colon when it is written on the heading line, a legacy
 * `**Status:**` line, or a new section after the title.
 */
export function setStatus(raw: string, value: string): string {
  return editText(raw, text => statusIn(text, value))
}

function statusIn(text: string, value: string): string {
  const lines = text.split('\n')
  const at = lines.findIndex(entry => /^##\s+Status\b/iu.test(entry))
  if (at >= 0) {
    const inline = /^(##\s+Status:?)[ \t]*([^:\s].*)$/iu.exec(lines[at]!)
    if (inline !== null) {
      lines[at] = `${inline[1]!.endsWith(':') ? inline[1]! : `${inline[1]!}:`} ${value}`
    } else {
      let i = at + 1
      let placed = false
      while (i < lines.length) {
        const entry = lines[i]!.trim()
        if (entry === '') { i++; continue }
        if (entry.startsWith('<!--')) {
          while (i < lines.length && !lines[i]!.includes('-->')) i++
          i++
          continue
        }
        if (entry.startsWith('#')) break
        lines[i] = value
        placed = true
        break
      }
      if (!placed) lines.splice(at + 1, 0, value)
    }
  } else {
    const legacy = lines.findIndex(entry => /^\s*\*\*Status:?\*\*/iu.test(entry))
    if (legacy >= 0) {
      lines[legacy] = lines[legacy]!.replace(/^(\s*\*\*Status:?\*\*:?)\s*.*$/iu, `$1 ${value}`)
    } else {
      const title = lines.findIndex(entry => /^#\s/u.test(entry))
      lines.splice(title + 1, 0, '', '## Status:', value)
    }
  }
  return lines.join('\n')
}

// ---- checkboxes ----------------------------------------------------------------------------------

export interface Checkbox { index: number; text: string; done: boolean; section: string }

/** Every checkbox line of a task file outside comments and code fences (index = line in the LF text). */
export function checkboxes(raw: string): Checkbox[] {
  const lines = lf(raw).split('\n')
  const out: Checkbox[] = []
  let fence = false
  let comment = false
  let section = ''
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i]!
    if (comment) { if (text.includes('-->')) comment = false; continue }
    if (/^\s*<!--/u.test(text) && !text.includes('-->')) { comment = true; continue }
    if (/^\s*```/u.test(text)) { fence = !fence; continue }
    if (fence) continue
    const heading = /^(#{2,3})\s+(.+?)\s*$/u.exec(text)
    if (heading !== null) {
      // A `###` heading under Acceptance Criteria keeps the section name of its `##` parent.
      if (heading[1] === '##' || !/^acceptance criteria/iu.test(section)) section = heading[2]!
      continue
    }
    const box = /^\s*[-*+]\s*\[([ xX])\]\s*(.+?)\s*$/u.exec(text)
    if (box !== null) out.push({ index: i, text: box[2]!, done: box[1] !== ' ', section })
  }
  return out
}

const squash = (text: string): string => text.toLowerCase().replace(/[`*_]/gu, '').replace(/\s+/gu, ' ').trim()

/**
 * The one checkbox a criterion names (within the sections whose heading starts with `section`,
 * when given): an exact text match, else the only one containing it.
 */
export function findCheckbox(raw: string, criterion: string, section?: string): Checkbox {
  const wanted = squash(criterion)
  if (wanted === '') throw new Error('Name the criterion to tick by its text.')
  const where = squash(section ?? '')
  const all = checkboxes(raw).filter(box => where === '' || squash(box.section).startsWith(where))
  if (all.length === 0 && where !== '') throw new Error(`No checkbox in a section starting "${line(section ?? '', 80)}".`)
  const exact = all.filter(box => squash(box.text) === wanted)
  if (exact.length === 1) return exact[0]!
  const partial = exact.length > 1 ? exact : all.filter(box => squash(box.text).includes(wanted))
  if (partial.length === 1) return partial[0]!
  if (partial.length === 0) throw new Error(`No checkbox in the task matches "${line(criterion, 80)}".`)
  throw new Error(`Several checkboxes match "${line(criterion, 80)}": ${partial.slice(0, 5).map(box => `"${line(box.text, 60)}" (${box.section})`).join(', ')}. Give more of its text, or the section it sits under.`)
}

/** Tick or untick one checkbox line. */
export function setCheckbox(raw: string, box: Checkbox, done: boolean): string {
  return editText(raw, text => {
    const lines = text.split('\n')
    lines[box.index] = lines[box.index]!.replace(/\[([ xX])\]/u, done ? '[x]' : '[ ]')
    return lines.join('\n')
  })
}

/** Acceptance criteria still open (the close-out refuses them). */
export function openAcceptance(raw: string): string[] {
  return checkboxes(raw).filter(box => !box.done && /^acceptance criteria/iu.test(box.section)).map(box => box.text)
}

// ---- the tracker ---------------------------------------------------------------------------------

const rowPattern = (id: number): RegExp => new RegExp(`^(\\s*[-*+]\\s*)\\[([ xX])\\](\\s*Task[ \\t]+${String(id)}\\b)`, 'mu')

/** Add `- [ ] Task N — Title` under "Standalone Tasks" (or a new such section) unless the tracker names the task already. */
export function addTrackerRow(raw: string, id: number, title: string): { text: string; added: boolean } {
  if (new RegExp(`\\bTask ${String(id)}\\b`, 'u').test(lf(raw))) return { text: raw, added: false }
  return { text: editText(raw, text => trackerWithRow(text, id, title)), added: true }
}

function trackerWithRow(text: string, id: number, title: string): string {
  const row = `- [ ] Task ${String(id)} — ${line(title, 200)}`
  const lines = text.split('\n')
  const head = lines.findIndex(entry => /^##\s+Standalone Tasks\b/iu.test(entry))
  if (head >= 0) {
    let i = head + 1
    // After the heading: skip blank lines and comment blocks, then keep the existing rows together.
    while (i < lines.length && (lines[i]!.trim() === '' || lines[i]!.trim().startsWith('<!--'))) {
      if (lines[i]!.trim().startsWith('<!--')) { while (i < lines.length && !lines[i]!.includes('-->')) i++ }
      i++
    }
    while (i < lines.length && /^\s*[-*+]\s*\[/u.test(lines[i]!)) i++
    // Keep the row a list item of its own: a blank line before it (unless it follows a row) and after it.
    const block = [row]
    if (i > 0 && lines[i - 1]!.trim() !== '' && !/^\s*[-*+]\s*\[/u.test(lines[i - 1]!)) block.unshift('')
    if (i < lines.length && lines[i]!.trim() !== '') block.push('')
    lines.splice(i, 0, ...block)
    return lines.join('\n')
  }
  const completed = lines.findIndex(entry => /^---\s*$/u.test(entry) || /^##\s+Completed\b/iu.test(entry))
  const block = ['## Standalone Tasks', '', row, '']
  if (completed >= 0) lines.splice(completed, 0, ...block)
  else lines.push('', ...block)
  return lines.join('\n').replace(/\n{3,}/gu, '\n\n')
}

/** Tick the task's tracker row, adding a ticked row when there is none. */
export function tickTrackerRow(raw: string, id: number, title: string): string {
  const tick = (text: string): string => text.replace(rowPattern(id), (_m, lead: string, _box: string, rest: string) => `${lead}[x]${rest}`)
  if (rowPattern(id).test(lf(raw))) return editText(raw, tick)
  return editText(raw, text => tick(trackerWithRow(text, id, title)))
}

/** A local calendar date `YYYY-MM-DD` (the kit judges dates on the host's calendar). */
export function localDate(ms: number): string {
  const d = new Date(ms)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
