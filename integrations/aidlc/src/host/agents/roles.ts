/**
 * The general role table (MASTER-PLAN A.3 "Children are guided, not only guarded", E.2 A12): the
 * AIDLC agent spec ids an orchestrator delegates to in an ordinary run, with their display names
 * and glyphs (the mockup's ROLES table, FINAL-DESIGN 4.4), the gate their work stands for, a one
 * line summary (from the kit's `agents/defaults` specs) and the paths each may write.
 *
 * Write scopes are Cortex's own and layout-neutral. The kit's default specs name project folders
 * (`src/**`, `web/**`, `db/**`) that most workspaces do not have, so they are not copied: roles
 * that change code may write anywhere in the workspace except the lifecycle's own records, roles
 * that review, test or classify write nothing, the test author writes tests only, and the planner
 * writes lifecycle tasks, plans and documents. Every role keeps the kit specs' `deny` lists
 * (`*.env`, `secrets/`). A scope is a list of workspace-relative globs; a `!` glob excludes.
 * Campaign roles are A13's table (ids prefixed `campaign-`), enforced by the same engine.
 *
 * Also here: reading a role and a task station from what the orchestrator wrote when it
 * delegated (the description and prompt of its `subagent` call), and the two guidance texts
 * (the orchestrator's team section and a child's role section). Pure.
 */

import type { AgentGlyph, GateKey } from '../../contract/index.js'

export type RoleKind = 'planner' | 'implementer' | 'test-author' | 'tester' | 'reviewer' | 'analyst' | 'integrator'

export interface GeneralRole {
  readonly id: string
  readonly display: string
  readonly glyph: AgentGlyph
  readonly kind: RoleKind
  /** The gate this role's work stands for: a tagged agent at a task marks that gate running. */
  readonly gate: GateKey | null
  readonly summary: string
}

/** The general roles, in the order the orchestrator's team section lists them. */
export const GENERAL_ROLES: readonly GeneralRole[] = [
  { id: 'planner', display: 'Planner', glyph: 'plan', kind: 'planner', gate: 'planning', summary: 'Turns a request into requirements, design notes and task files.' },
  { id: 'python-developer', display: 'Python developer', glyph: 'code', kind: 'implementer', gate: 'implementation', summary: 'Implements Python code for one task.' },
  { id: 'react-developer', display: 'React developer', glyph: 'code', kind: 'implementer', gate: 'implementation', summary: 'Implements React and TypeScript UI code for one task.' },
  { id: 'database-developer', display: 'Database developer', glyph: 'data', kind: 'implementer', gate: 'implementation', summary: 'Implements schema and migration changes for one task.' },
  { id: 'developer', display: 'Developer', glyph: 'code', kind: 'implementer', gate: 'implementation', summary: 'Implements the code of one task.' },
  { id: 'test-author', display: 'Test author', glyph: 'test', kind: 'test-author', gate: 'implementation', summary: "Writes tests from the task's contract, independently of the implementation." },
  { id: 'tester', display: 'Tester', glyph: 'test', kind: 'tester', gate: 'validation', summary: "Runs the project's checks and reports structured results." },
  { id: 'correctness-reviewer', display: 'Correctness reviewer', glyph: 'review', kind: 'reviewer', gate: 'implementation', summary: 'Reviews a change for defects the tests would not catch.' },
  { id: 'test-reviewer', display: 'Test reviewer', glyph: 'review', kind: 'reviewer', gate: 'implementation', summary: 'Reviews whether the tests actually constrain the implementation.' },
  { id: 'security-reviewer', display: 'Security reviewer', glyph: 'security', kind: 'reviewer', gate: 'implementation', summary: 'Reviews a change for security-relevant behaviour.' },
  { id: 'failure-classifier', display: 'Failure classifier', glyph: 'review', kind: 'analyst', gate: 'validation', summary: 'Decides whether a failure is a defect, a flake, an environment fault or a bad test.' },
  { id: 'reconciler', display: 'Reconciler', glyph: 'review', kind: 'analyst', gate: 'implementation', summary: 'Reconciles several reviews into one actionable result.' },
  { id: 'triage', display: 'Triage', glyph: 'plan', kind: 'analyst', gate: 'intake', summary: 'Classifies incoming work, its scope and the capabilities it needs.' },
  { id: 'integrator', display: 'Integrator', glyph: 'integrate', kind: 'integrator', gate: 'integration', summary: "Merges the specialists' work and verifies the integrated result." },
]

const BY_ID: ReadonlyMap<string, GeneralRole> = new Map(GENERAL_ROLES.map(role => [role.id, role]))

export function generalRole(id: string | null | undefined): GeneralRole | undefined {
  return id === null || id === undefined ? undefined : BY_ID.get(id)
}

/** Where the configured lifecycle and document folders are (workspace-relative, forward slashes). */
export interface ScopePaths {
  aidlcRoot: string
  requirements: string | null
  design: readonly string[]
}

export const DEFAULT_SCOPE_PATHS: ScopePaths = { aidlcRoot: 'aidlc', requirements: null, design: [] }

const tidy = (path: string): string => path.replace(/\\/gu, '/').replace(/^\.\//u, '').replace(/\/+$/u, '')

/** What the kit specs deny every writing role. */
const SECRETS = ['!**/.env', '!**/*.env', '!**/.env.*', '!**/secrets/**'] as const

/** Lifecycle records only a person, the kit or the orchestrator writes. */
function lifecycleRecords(a: string): string[] {
  return [
    `!${a}/plans/**`, `!${a}/reviews/**`, `!${a}/agents/**`, `!${a}/core/**`, `!${a}/agent-handoffs/**`, `!${a}/templates/**`,
    `!${a}/packs/**`, `!${a}/workflows/**`, `!${a}/schemas/**`, `!${a}/prompt/**`, `!${a}/aidlc.config.toml`, `!${a}/team.json`,
    '!.cortex/**', '!.git/**', '!**/.git/**',
  ]
}

/** Test files in the layouts of the common ecosystems. */
export const TEST_GLOBS: readonly string[] = [
  'test/**', 'tests/**', 'spec/**', '**/test/**', '**/tests/**', '**/__tests__/**', '**/testdata/**', '**/fixtures/**',
  '**/*.test.*', '**/*.spec.*', '**/test_*.py', '**/*_test.py', '**/*_test.go', '**/conftest.py',
]

/**
 * The globs a general role may write (workspace-relative; `!` excludes), or undefined for a role
 * this table does not know.
 */
export function generalScopes(roleId: string, paths: ScopePaths = DEFAULT_SCOPE_PATHS): string[] | undefined {
  const role = BY_ID.get(roleId)
  if (role === undefined) return undefined
  const a = tidy(paths.aidlcRoot) || 'aidlc'
  switch (role.kind) {
    case 'planner': {
      const docs = ['docs/**', ...(paths.requirements !== null ? [`${tidy(paths.requirements)}/**`] : []), ...paths.design.map(dir => `${tidy(dir)}/**`)]
      return [`${a}/tasks/**`, `${a}/plans/**`, `${a}/task-tracker.md`, ...docs, ...SECRETS]
    }
    case 'implementer':
    case 'integrator':
      return ['**', ...lifecycleRecords(a), ...SECRETS]
    case 'test-author':
      return [...TEST_GLOBS, ...SECRETS]
    default:
      return []
  }
}

/** A short sentence of what a general role may write (for denials and guidance). */
export function writesText(roleId: string): string {
  const role = BY_ID.get(roleId)
  switch (role?.kind) {
    case 'planner': return 'lifecycle tasks, plans and documents'
    case 'implementer':
    case 'integrator': return 'code in the workspace, not the lifecycle records, secrets or environment files'
    case 'test-author': return 'test files'
    case undefined: return 'what its role allows'
    default: return 'nothing'
  }
}

// ---- reading a delegation --------------------------------------------------------------------

/** A role and a station read from a delegation's description and prompt. */
export interface Delegation {
  role: string
  /** True when the orchestrator named the role; false when it was inferred from words. */
  named: boolean
  /** `task:N` when a task id was named, else null. */
  station: string | null
}

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')

/** Role ids and display names, longest first, so "test-reviewer" wins over "tester". */
const NAMES: readonly { role: string; pattern: RegExp }[] = GENERAL_ROLES
  .flatMap(role => [role.id, role.display, role.id.replace(/-/gu, ' ')].map(name => ({ role: role.id, name })))
  .sort((a, b) => b.name.length - a.name.length)
  .map(({ role, name }) => ({ role, pattern: new RegExp(`(?:^|[^a-z0-9-])${escape(name.toLowerCase())}(?:$|[^a-z0-9-])`, 'u') }))

/** Words that point at a role when none is named; first match wins. */
const HINTS: readonly [RegExp, string][] = [
  [/\bsecurity\b[^.\n]{0,40}\breview|\breview\w*\b[^.\n]{0,40}\bsecurity\b|\bthreat model/u, 'security-reviewer'],
  [/\breview\w*\b[^.\n]{0,30}\btests?\b|\btest (?:quality|review)/u, 'test-reviewer'],
  [/\breview|\baudit the (?:change|diff)/u, 'correctness-reviewer'],
  [/\bclassif\w* (?:the |a )?(?:test )?failures?\b|\bflak(?:y|e)\b|\bwhy (?:the )?tests? fail/u, 'failure-classifier'],
  [/\breconcil/u, 'reconciler'],
  [/\btriage\b/u, 'triage'],
  [/\b(?:write|add|author|create)\w* (?:\w+ ){0,3}tests?\b|\btest author\b/u, 'test-author'],
  [/\brun (?:the )?(?:\w+ ){0,2}(?:tests?|checks?|suite)\b|\bverify (?:the )?build\b|\btest run\b/u, 'tester'],
  // "Plan text-kit library": a text that starts with the verb "plan" is a planning job.
  [/^\s*plan(?:ning)?\s+(?!and\b|then\b|&)\S|\b(?:draft|write|create|make|update|refine)\w* (?:the |a |an )?(?:\w+ ){0,2}(?:plan|requirements?|design|adr|hld|lld|task files?)\b|\bplan(?:ning)? (?:the|a|an|this)\b|\bsplit \w+ (?:\w+ )?into tasks\b|\btask breakdown\b/u, 'planner'],
  [/\bintegrat\w*|\bmerge (?:the )?(?:work|branches|changes)\b/u, 'integrator'],
  [/\bmigrations?\b|\bschema\b|\bsql\b|\bdatabase\b/u, 'database-developer'],
  [/\breact\b|\bfrontend\b|\bfront-end\b|\.tsx\b|\bui component/u, 'react-developer'],
  [/\bpython\b|\.py\b|\bpytest\b|\bdjango\b|\bflask\b|\bfastapi\b/u, 'python-developer'],
]

/** The first `Task N` (also `task-N`, `task #N`, `T-N` is not read) in a text, or null. */
export function taskIdIn(text: string): number | null {
  const match = /\btask[ \t]*[-#:]?[ \t]*(\d{1,6})\b/iu.exec(text)
  if (match === null) return null
  const id = Number(match[1])
  return Number.isSafeInteger(id) && id > 0 ? id : null
}

/** A role named at the very start of a text ("planner: ...", "Test author - ...", "[tester] ..."), or undefined. */
function leadingRole(text: string): string | undefined {
  const lead = /^\s*\[([a-z][a-z -]{1,40})\]/u.exec(text) ?? /^\s*([a-z][a-z -]{1,40}?)\s*(?::|—|–| - )/u.exec(text)
  if (lead === null) return undefined
  const words = ` ${lead[1]!.trim()} `
  return NAMES.find(entry => entry.pattern.test(words))?.role
}

/**
 * The role and station of a delegation. A named role (its id or display name at the start of
 * the description or of the prompt, or `role: <id>` anywhere) wins; otherwise the words of the description, then
 * of the prompt's first 600 characters, decide, and anything else is a developer. The station is
 * the first task id named, when `knownTask` accepts it.
 */
export function readDelegation(description: string, prompt: string, knownTask: (id: number) => boolean = () => true): Delegation {
  const desc = description.toLowerCase().slice(0, 300)
  const head = prompt.toLowerCase().slice(0, 600)
  let role: string | undefined
  let named = false
  const explicit = /\brole\s*[:=]\s*([a-z][a-z -]{1,40})/u.exec(`${desc}\n${head}`)
  if (explicit !== null) {
    const words = ` ${explicit[1]!.trim()} `
    role = NAMES.find(entry => entry.pattern.test(words))?.role
    named = role !== undefined
  }
  // "python-developer: ...", "Test author - ...", or "[test-author] ...": at the start of the
  // description, else at the start of the prompt (a description "Plan text-kit library" with a
  // prompt "planner: ..." names the planner).
  for (const source of [desc, head]) {
    if (role !== undefined) break
    role = leadingRole(source)
    named = role !== undefined
  }
  if (role === undefined) role = HINTS.find(([pattern]) => pattern.test(desc))?.[1] ?? HINTS.find(([pattern]) => pattern.test(head))?.[1]
  const id = taskIdIn(description) ?? taskIdIn(prompt.slice(0, 600))
  return { role: role ?? 'developer', named, station: id !== null && knownTask(id) ? `task:${String(id)}` : null }
}

// ---- guidance texts --------------------------------------------------------------------------

/**
 * The orchestrator's stable team section (`aidlc:team`): how to name a delegation so the pane and
 * the write scopes know the role and the task, and how to wait so a person can still reach it. It
 * never changes while the session is under AIDLC, so it stays inside the cached prompt prefix.
 */
export function teamSectionText(): string {
  const roles = GENERAL_ROLES.filter(role => role.id !== 'reconciler' && role.id !== 'triage').map(role => role.id).join(', ')
  return [
    '## AIDLC team',
    'Start the description of every AIDLC subagent with its role and task, for example "python-developer: Task 42 add the CSV writer". One task per agent.',
    `Roles: ${roles}.`,
    'Roles write only their own files: reviewers, testers and classifiers none, test authors tests, planners tasks, plans and documents; any other write is refused.',
    "Start workflows with run_in_background: true, then end your turn or wait with job_output, so a person's message can reach you.",
    'In a translation or refactor campaign the campaign engine works the module tasks with its own agents: do not do or delegate them; follow the Campaign line of the state reminder and campaign_status.',
    'Git: aidlc_task_write commits for you (op commit, op close). Never run git init, add, commit, checkout or branch in a shell unless a result of aidlc_task_write tells you to, and never ask for more access.',
  ].join('\n')
}

/** A child's stable role section (`aidlc:role`), or '' for an agent with no general role tag. */
export function roleSectionText(roleId: string, display: string, station: string | null): string {
  const role = BY_ID.get(roleId)
  if (role === undefined) return ''
  const name = display.replace(/[^\w .-]/gu, '').slice(0, 40) || role.display
  const task = station !== null && station.startsWith('task:') ? `Task ${station.slice(5)}` : null
  const lines = [`## Your role: ${name}`, role.summary]
  const writes = writesText(roleId)
  if (writes === 'nothing') {
    lines.push('You change no files: read, run what you need, and report what you find.')
  } else {
    lines.push(`You may write ${writes}; any other write is refused.`)
    lines.push('Never run git init, add, commit, checkout or branch in a shell unless a result of aidlc_task_write tells you to commit with your own shell: aidlc_task_write with op commit commits your work.')
    // A planner runs no test, and a handoff needs a test command that was really run (H6-9).
    if (role.kind !== 'planner') {
      lines.push(`When your part${task !== null ? ` of ${task}` : ''} is done, record it with aidlc_handoff (the files you created or changed and the test commands you ran with their exit codes). If you ran no test, write no handoff and never invent a command.`)
    }
  }
  lines.push('End with a short report: what changed, what was tested, what is left.')
  return lines.join('\n')
}
