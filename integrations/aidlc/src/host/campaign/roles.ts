/**
 * Campaign roles (MASTER-PLAN B.4): who writes what, how a role agent is started, and the campaign
 * role write-scope table. A13 owns the table and registers it as a write-scope provider; A12's
 * engine enforces scopes in `tools/pre-execute` (this provider also judges the whole call itself, so
 * the rule holds whichever engine runs first).
 *
 * | Role (id)              | Glyph     | Writes                                                | Output            |
 * |------------------------|-----------|-------------------------------------------------------|-------------------|
 * | campaign-indexer       | data      | `<campaign>/index/**`                                 | index summary     |
 * | campaign-planner       | plan      | design and plan drafts, task files, docs              | plan              |
 * | campaign-test-author   | test      | harness and golden files only                         | capture record    |
 * | campaign-translator    | translate | the unit's target files only (signature frozen)       | body              |
 * | campaign-verifier      | test      | nothing (explains a difference the engine measured)   | diagnosis schema  |
 * | campaign-reviewer      | review    | nothing (fresh context, not the translator)           | findings schema   |
 * | campaign-integrator    | integrate | leftover stubs in the target                          | integration verdict |
 *
 * Nobody touches the source tree (an in-place refactor's unit files are its target files) and no
 * role writes outside the workspace. Role ids carry a `campaign-` prefix so they never collide
 * with the general roles of A12's table; the pane shows the display names.
 *
 * Role agents cannot spawn agents, have no shell and cannot leave the scope model (R3-9): their
 * `toolFilter` is an allow list of the file tools the role needs (`roleToolFilter`), so every other
 * global tool is gone, whatever it is called: shells, agent tools, schedules, MCP tools. The
 * campaign's own tools and the AIDLC tools are registered per agent and stay visible. Builds and
 * tests go through `campaign_build` and `campaign_run`. When the session's tools cannot be
 * confirmed, no role agent starts.
 *
 * Reserved rows (R3-5): the indexer, planner and integrator are never started by the engine. The
 * inventory is host code, the orchestrator plans, and the orchestrator itself integrates and makes
 * the `campaign_unit` "report integrated" call. Their rows keep the ids, scopes and display names
 * stable for the pane and for a later engine that starts them.
 */

import { isAbsolute, relative, resolve } from 'node:path'
import { shortHash } from '../../campaign/util.js'
import type { AgentGlyph } from '../../contract/index.js'
import type { GuardVerdict, WriteCall, WriteScopeProvider } from '../internal.js'

const CAMPAIGN_ROLES = ['campaign-indexer', 'campaign-planner', 'campaign-test-author', 'campaign-translator', 'campaign-verifier', 'campaign-reviewer', 'campaign-integrator'] as const
export type CampaignRole = (typeof CAMPAIGN_ROLES)[number]

export interface RoleInfo { display: string; glyph: AgentGlyph; writes: string; persona: string }

export const ROLE_TABLE: Readonly<Record<CampaignRole, RoleInfo>> = {
  'campaign-indexer': { display: 'Indexer', glyph: 'data', writes: 'the campaign index folder', persona: 'You index source code for a translation campaign. You read; you write only into the campaign index folder.' },
  'campaign-planner': { display: 'Planner', glyph: 'plan', writes: 'design and plan drafts and task files', persona: 'You plan a translation campaign: mapping rules, module layout and tasks. You never edit source or target code.' },
  'campaign-test-author': { display: 'Test author', glyph: 'test', writes: "the unit's harness and golden files", persona: 'You capture the observable behaviour of one source unit as golden input and output pairs. You write only harness and golden files.' },
  'campaign-translator': { display: 'Translator', glyph: 'translate', writes: "the unit's target files", persona: "You translate exactly one unit. You keep the frozen signatures, keep the original behaviour bug for bug unless the policy says otherwise, and write only the unit's target files. You never edit tests or golden files." },
  'campaign-verifier': { display: 'Equivalence verifier', glyph: 'test', writes: 'nothing', persona: 'You explain why a translated unit does not behave like the original on a captured input. The engine has already run the comparison; you read the code and the harness output and report the cause; you change no file.' },
  'campaign-reviewer': { display: 'Idiom reviewer', glyph: 'review', writes: 'nothing', persona: 'You review one translated unit with fresh eyes: mapping rules, unsafe code and its justifications, idioms. You report findings, which are defects only (a check that passed is not a finding); you change no file.' },
  'campaign-integrator': { display: 'Integrator', glyph: 'integrate', writes: 'leftover stubs in the target', persona: 'You integrate verified modules: you check that no stub is left in a verified unit and run the whole build and tests.' },
}

export const isCampaignRole = (role: string | null | undefined): role is CampaignRole => role !== null && role !== undefined && (CAMPAIGN_ROLES as readonly string[]).includes(role)

/** The global file tools every role may use to read. */
export const READ_TOOLS = ['read', 'read_image', 'glob', 'grep'] as const
/** The global file tools of the roles that write (their writes go through the write-scope pipeline). */
export const WRITE_TOOLS = ['write', 'edit', 'apply_patch'] as const
/** The roles that write files. */
const WRITING_ROLES: ReadonlySet<CampaignRole> = new Set<CampaignRole>(['campaign-indexer', 'campaign-planner', 'campaign-test-author', 'campaign-translator', 'campaign-integrator'])

/**
 * The tool filter of a role agent (R3-9): an allow list of the global file tools that exist for the
 * parent (a name that does not exist would fail the start). Null when it cannot be confirmed that
 * the agent would start with these tools and nothing else: no way to ask which tools exist, no
 * `read` tool among them, or no write tool for a role that writes. The caller then starts no agent.
 */
export function roleToolFilter(role: CampaignRole, exists: ((name: string) => boolean) | undefined): { allow: string[] } | null {
  if (exists === undefined) return null
  const has = (name: string): boolean => { try { return exists(name) } catch { return false } }
  const allow: string[] = READ_TOOLS.filter(has)
  if (!allow.includes('read')) return null
  if (WRITING_ROLES.has(role)) {
    const writers = WRITE_TOOLS.filter(has)
    if (writers.length === 0) return null
    allow.push(...writers)
  }
  return { allow }
}

/**
 * Tools a role agent must never have (the real tool names of the packages' tool-* folders). The
 * allow list above already leaves them out; the list is kept as the statement of what is refused
 * and for the suites, which assert that none of them is ever allowed. Agent spawning: `subagent`,
 * `workflow`, `ralph` (agent rounds) and the agent-team tools. Shells and processes: `bash`,
 * `pwsh`, the terminal tools and the job tools. Leaving the scope model: `create_worktree` and
 * `working_directory` move the agent's working folder. Goals: `create_goal`, `update_goal`.
 */
export const DENIED_TOOLS = [
  'subagent', 'workflow', 'bash', 'pwsh',
  'terminal_open', 'terminal_send', 'terminal_signal', 'terminal_close',
  'job_kill', 'job_output',
  'ralph', 'spawn_teammate', 'team_task_create', 'team_task_update', 'send_message', 'wait_agent', 'interrupt_agent',
  'create_worktree', 'working_directory',
  'create_goal', 'update_goal',
] as const

/** What the scope of one role agent is computed from. */
export interface ScopeContext {
  workspace: string
  /** `.cortex/aidlc/campaigns/<id>` relative to the workspace, forward slashes. */
  campaignDir: string
  targetRoot: string
  sourceRoots: readonly string[]
  /** Every planned source file (workspace-relative): nobody writes these, except an in-place unit's own files. */
  sourceFiles: readonly string[]
  /** The unit's target files (translator), relative to the workspace. */
  unitTargets: readonly string[]
  /** Every unit's target files (the in-place integrator). */
  allTargets: readonly string[]
  /** Unit id, for the golden and harness folders. */
  unit: string | null
  inPlace: boolean
  /** The carried test files (recorded at the design approval): no role writes them. */
  testFiles?: readonly string[]
}

const norm = (path: string): string => path.replace(/\\/gu, '/').replace(/^\.\//u, '').replace(/\/+$/u, '')
const fold = (path: string): string => (process.platform === 'win32' ? path.toLowerCase() : path)

/** Longest readable part of a unit folder name (keeps deep campaign paths under the Windows path limit). */
const UNIT_DIR_READABLE = 60

/**
 * The folder name of a unit under the campaign's `golden/` and `harness/` folders: the test author's
 * write scope, the capture and verify prompts, `campaign_unit` claim and the harness rule of
 * `campaign_run` all use this one function. A readable part (runs of characters outside
 * [A-Za-z0-9._-] become `_`, clipped) plus `-` and the first 8 hex of sha256(id): ids the readable
 * part maps alike (`a::operator+` and `a::operator-`, modules `a_b` and `a/b`) still get different
 * folders, ids differing only in case too (so a case-folding file system keeps them apart), and the
 * name never ends with a dot or space.
 */
export function unitDirOf(unit: string): string {
  const readable = unit.replace(/[^A-Za-z0-9._-]+/gu, '_').slice(0, UNIT_DIR_READABLE)
  return `${readable}-${shortHash(unit).slice(0, 8)}`
}

/**
 * Path globs (workspace-relative; `dir/**` or an exact path) a campaign role may write, followed by
 * `!` globs no role writes (A12's engine: a matching `!` glob always wins): the carried test files
 * for every role, and for a role whose positive globs reach beyond its own files (the integrator
 * of a separate target folder) the campaign folder too. An in-place target (refactor, or a target
 * root at the workspace root as `js->ts`) gives the integrator the planned target files, never
 * `**` (S3-1).
 */
export function scopeGlobs(role: CampaignRole, c: ScopeContext): string[] {
  const dir = norm(c.campaignDir)
  const unitDir = c.unit === null ? null : unitDirOf(c.unit)
  const tests = (c.testFiles ?? []).map(file => `!${norm(file)}`)
  const root = norm(c.targetRoot)
  const atRoot = root === '' || root === '.'
  switch (role) {
    case 'campaign-indexer': return [`${dir}/index/**`, ...tests]
    case 'campaign-planner': return [`${dir}/design.md`, `${dir}/plan/**`, 'aidlc/tasks/**', 'aidlc/plans/**', 'aidlc/task-tracker.md', 'docs/**', ...tests]
    case 'campaign-test-author': return [...unitDir === null ? [`${dir}/golden/**`, `${dir}/harness/**`] : [`${dir}/golden/${unitDir}/**`, `${dir}/harness/${unitDir}/**`], ...tests]
    case 'campaign-translator': return [...c.unitTargets.map(norm), ...tests]
    case 'campaign-verifier': return []
    case 'campaign-reviewer': return []
    case 'campaign-integrator': return c.inPlace || atRoot ? [...c.allTargets.map(norm), ...tests] : [`${root}/**`, `!${dir}/**`, ...tests]
  }
}

/** Does a workspace-relative path match one glob (`a/b/**` prefix, `**` all, or an exact path)? */
export function globMatch(glob: string, rel: string): boolean {
  const g = fold(norm(glob))
  const p = fold(norm(rel))
  if (g === '**') return true
  if (g.endsWith('/**')) {
    const base = g.slice(0, -3)
    return p === base || p.startsWith(`${base}/`)
  }
  return g === p
}

/** The workspace-relative form of an absolute path, or null when it lies outside the workspace. */
export function insideWorkspace(workspace: string, path: string): string | null {
  const full = isAbsolute(path) ? path : resolve(workspace, path)
  const rel = relative(resolve(workspace), resolve(full))
  if (rel === '') return ''
  if (rel.startsWith('..') || isAbsolute(rel) || /^[A-Za-z]:/u.test(rel)) return null
  return norm(rel)
}

/** The verdict for one write call of a campaign role agent. */
export function judgeRoleWrite(role: CampaignRole, c: ScopeContext, writes: readonly string[]): GuardVerdict {
  const info = ROLE_TABLE[role]
  const all = scopeGlobs(role, c)
  const globs = all.filter(glob => !glob.startsWith('!'))
  const never = all.filter(glob => glob.startsWith('!')).map(glob => glob.slice(1))
  for (const path of writes) {
    const rel = insideWorkspace(c.workspace, path)
    if (rel === null) return { deny: `A campaign ${info.display.toLowerCase()} writes only inside the workspace.` }
    const allowed = globs.some(glob => globMatch(glob, rel)) && !never.some(glob => globMatch(glob, rel))
    // An in-place unit's files are its target files: its translator (and the integrator, for every unit) may write them.
    const own = role === 'campaign-integrator' ? c.allTargets : c.unitTargets
    const inSource = c.sourceFiles.some(file => globMatch(file, rel)) && !(c.inPlace && own.some(t => globMatch(t, rel)))
    if (!allowed || inSource) {
      if (globs.length === 0) return { deny: `A campaign ${info.display.toLowerCase()} changes no files; ${rel} was refused.` }
      return { deny: `A campaign ${info.display.toLowerCase()} may write only ${info.writes}; ${rel} is outside that scope.` }
    }
  }
  return undefined
}

/**
 * The campaign role write-scope provider. `lookup` gives the scope context of a calling agent
 * when it is a campaign role agent the engine started (null otherwise: the provider has no rule).
 */
export function campaignWriteScope(lookup: (call: WriteCall) => { role: CampaignRole; context: ScopeContext } | null): WriteScopeProvider {
  return {
    id: 'campaign-roles',
    scopes(role: string, call: WriteCall): readonly string[] | undefined {
      if (!isCampaignRole(role)) return undefined
      const found = lookup(call)
      return found === null ? [] : scopeGlobs(role, found.context)
    },
    check(call: WriteCall): GuardVerdict {
      const found = lookup(call)
      if (found === null) {
        // A tagged campaign role with no live campaign behind it writes nothing.
        return isCampaignRole(call.role) && call.writes.length > 0 ? { deny: 'This campaign role has no running campaign behind it.' } : undefined
      }
      return judgeRoleWrite(found.role, found.context, call.writes)
    },
  }
}

// ---- output schemas (object-rooted JSON Schema) ---------------------------------------------------
// Only the subset the subagent service enforces at start (type, oneOf, properties, required,
// additionalProperties, items, enum, const and annotations): a range keyword such as `minimum`
// refuses every role agent at its start (L5-aw1). The engine counts cases and unsafe blocks itself,
// so no answered number is trusted and no range needs checking here.

export const SCHEMAS = {
  capture: {
    type: 'object',
    properties: {
      pairs: { type: 'integer', description: 'Golden cases written to cases.jsonl, zero or more (the engine counts them itself).' },
      files: { type: 'array', items: { type: 'string' }, description: 'Harness and golden files written, workspace-relative.' },
      note: { type: 'string' },
    },
    required: ['pairs'],
  },
  translate: {
    type: 'object',
    properties: {
      files: { type: 'array', items: { type: 'string' }, description: 'Target files written, workspace-relative.' },
      unsafe: { type: 'integer', description: 'Unsafe blocks added, zero or more (the engine measures them itself).' },
      note: { type: 'string' },
    },
    required: ['files'],
  },
  // The verifier explains a difference the engine measured; its words never enter the evidence.
  diagnose: {
    type: 'object',
    properties: {
      cause: { type: 'string', description: 'Why the translated unit gives a different output for the failing input, in one to three sentences.' },
      fix: { type: 'string', description: 'What the translator should change.' },
    },
    required: ['cause'],
  },
  review: {
    type: 'object',
    properties: {
      ok: { type: 'boolean', description: 'true when the unit has no defect; false only when findings names at least one.' },
      findings: { type: 'array', items: { type: 'string' }, description: 'Defects only, one per entry, each saying what is wrong and where. A check that passed is not a finding: leave it out. Empty when ok is true.' },
    },
    required: ['ok', 'findings'],
  },
} as const satisfies Record<string, Record<string, unknown>>
