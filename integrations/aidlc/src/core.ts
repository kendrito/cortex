/**
 * The AIDLC integration's pure model, shared by the host plugin and its tests: settings,
 * the per-session projection fold, how Cortex tool calls map onto the payload the kit's
 * guards read, how a guard's exit becomes a decision, and how the kit CLI is invoked.
 * No Cortex imports and no clock, so every rule here is testable on its own.
 *
 * Nothing from the AIDLC kit is copied here: the kit is installed separately and run as a
 * subprocess. Only its command-line contract (commands, flags, exit codes) is relied on.
 */

import { existsSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import type { AidlcView, InitPlan, PlannedFile } from './view.js'

export type { AidlcView, InitPlan, PlannedFile } from './view.js'
export { readView } from './view.js'

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export const PROFILES = ['minimal', 'standard', 'full'] as const
export const MODES = ['governance', 'assisted', 'orchestrated'] as const
export type Profile = (typeof PROFILES)[number]
export type Mode = (typeof MODES)[number]

/** The plugin's settings as the host reads them for one call. */
export interface Settings {
  /** Whether the person switched AIDLC on in its Plugins card. Off by default. */
  enabled: boolean
  /** Folder of an installed AIDLC kit (the one holding `aidlc/cli`); empty falls back to AIDLC_KIT. */
  kitPath: string
  /** Python 3.11+ used to run the kit. */
  python: string
  /** Profile `init` installs with. */
  profile: Profile
  /** Adoption mode `init` installs with. */
  mode: Mode
}

export const DEFAULT_SETTINGS: Settings = {
  enabled: false, kitPath: '', python: 'python', profile: 'minimal', mode: 'governance',
}

/** Reads one config field, whether the loader handed a volatile reference or a plain value. */
export function readField<T>(value: unknown, fallback: T): T {
  const raw = value !== null && typeof value === 'object' && typeof (value as { get?: unknown }).get === 'function'
    ? (value as { get(): unknown }).get()
    : value
  return (raw === undefined || raw === null ? fallback : raw) as T
}

/** Normalizes a raw config object into settings, keeping only known values. */
export function readSettings(config: Record<string, unknown> | undefined): Settings {
  const c = config ?? {}
  const profile = readField<string>(c.profile, DEFAULT_SETTINGS.profile)
  const mode = readField<string>(c.mode, DEFAULT_SETTINGS.mode)
  return {
    enabled: readField<boolean>(c.enabled, false) === true,
    kitPath: String(readField<string>(c.kitPath, '')).trim(),
    python: String(readField<string>(c.python, DEFAULT_SETTINGS.python)).trim() || DEFAULT_SETTINGS.python,
    profile: (PROFILES as readonly string[]).includes(profile) ? profile as Profile : DEFAULT_SETTINGS.profile,
    mode: (MODES as readonly string[]).includes(mode) ? mode as Mode : DEFAULT_SETTINGS.mode,
  }
}

// ---------------------------------------------------------------------------
// The kit
// ---------------------------------------------------------------------------

export type KitResult =
  | { ok: true; root: string; cli: string }
  | { ok: false; reason: string }

/** Does `inner` sit inside (or equal) `outer`, after resolving links? */
export function isInside(inner: string, outer: string): boolean {
  const real = (path: string): string => { try { return realpathSync.native(path) } catch { return resolve(path) } }
  const rel = relative(real(outer).toLowerCase(), real(inner).toLowerCase())
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/**
 * Locates the installed kit: the setting first, then `AIDLC_KIT`, then the first of the
 * host's well-known `candidates` (folders an `aidlc` kit is usually cloned to) that holds
 * a kit. The workspace's own `aidlc/cli` (a copy `init` wrote into the repository) is
 * never used: a kit inside the session workspace is refused, so a repository cannot swap
 * in its own CLI.
 */
export function locateKit(
  settings: Settings,
  env: Record<string, string | undefined>,
  workspace?: string,
  candidates: readonly string[] = [],
): KitResult {
  const configured = settings.kitPath || (env.AIDLC_KIT ?? '').trim()
  if (configured === '') {
    for (const candidate of candidates) {
      if (!isAbsolute(candidate)) continue
      const root = resolve(candidate)
      const cli = join(root, 'aidlc', 'cli')
      if (!existsSync(join(cli, '__main__.py'))) continue
      if (workspace !== undefined && isInside(root, workspace)) continue
      return { ok: true, root, cli }
    }
    return { ok: false, reason: 'No AIDLC kit was found. Clone the kit into a folder named aidlc next to Cortex, or set the kit folder on the AIDLC card in Plugins.' }
  }
  if (!isAbsolute(configured)) return { ok: false, reason: `The AIDLC kit path must be absolute: ${configured}` }
  const root = resolve(configured)
  const cli = join(root, 'aidlc', 'cli')
  if (!existsSync(join(cli, '__main__.py'))) return { ok: false, reason: `No AIDLC kit at ${root} (aidlc/cli/__main__.py is missing).` }
  if (workspace !== undefined && isInside(root, workspace)) {
    return { ok: false, reason: 'The AIDLC kit path is inside this workspace; Cortex only runs a kit installed outside the repository.' }
  }
  return { ok: true, root, cli }
}

/**
 * The argv for one kit command. `-I -S -B` isolates Python from the workspace and the
 * environment (no cwd on sys.path, no PYTHON* variables, no site hooks, no bytecode
 * written into the kit) and `-X utf8` keeps output decodable.
 */
export function kitArgv(python: string, cli: string, workspace: string, args: readonly string[]): string[] {
  return [python, '-I', '-S', '-B', '-X', 'utf8', cli, '--root', workspace, ...args]
}

/** Environment entries every kit run gets on top of the subprocess service's scrubbed base. */
export function kitEnv(workspace: string): Record<string, string> {
  return { CLAUDE_PROJECT_DIR: workspace, GIT_TERMINAL_PROMPT: '0', PYTHONUTF8: '1', NO_COLOR: '1' }
}

/** Commands this plugin ever runs. Anything that reaches the network (doctor, install, review run) is absent. */
export const ALLOWED_COMMANDS = new Set(['init', 'status', 'check', 'resume', 'log', 'review', '--version'])
const ALLOWED_REVIEW = new Set(['guard', 'push-guard', 'stop-guard'])

/** Refuses argv a caller should never build (a guard against future drift). */
export function assertAllowed(args: readonly string[]): void {
  const [command, sub] = args
  if (command === undefined || !ALLOWED_COMMANDS.has(command)) throw new Error(`aidlc: command not allowed: ${String(command)}`)
  if (command === 'review' && (sub === undefined || !ALLOWED_REVIEW.has(sub))) throw new Error(`aidlc: review action not allowed: ${String(sub)}`)
}

/** One finished kit process. `code` is null when it never ran or was killed. */
export interface RunOutcome {
  code: number | null
  stdout: string
  stderr: string
  /** Spawn failure, timeout or abort, when the process did not finish on its own. */
  error?: string
}

/** Where `init` writes its configuration; its presence means AIDLC is installed. */
export function configPath(workspace: string): string {
  return join(workspace, 'aidlc', 'aidlc.config.toml')
}

export function isInstalled(workspace: string): boolean {
  return existsSync(configPath(workspace))
}

/**
 * The project an AIDLC run judges: the nearest folder at or above `dir` that holds an AIDLC
 * install, or `dir` itself when none does. A session's current directory can move into a
 * subfolder (or a subagent can start in one), and the kit must still see the project root.
 */
export function projectRoot(dir: string): string {
  let current = resolve(dir)
  for (let depth = 0; depth < 64; depth++) {
    if (isInstalled(current)) return current
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  return resolve(dir)
}

/** The `init` arguments for these settings. The adapter is always `generic`: the kit has no Cortex adapter. */
export function initArgs(settings: Settings, workspace: string, dryRun: boolean): string[] {
  return ['init', '--target', workspace, '--agent', 'generic', '--mode', settings.mode, '--profile', settings.profile,
    '--non-interactive', ...dryRun ? ['--dry-run'] : []]
}


/** Reads the file list `init --dry-run` prints (`  create    aidlc/README.md  …`); its actions are create, overwrite, keep, remove and skip. */
export function parseDryRun(stdout: string): InitPlan {
  const files: PlannedFile[] = []
  for (const line of stdout.split(/\r?\n/)) {
    const match = /^\s{2}(create|overwrite|keep|remove|skip)\s+(\S+)(?:\s+.*)?$/.exec(line)
    if (match === null) continue
    const [, action, path] = match as unknown as [string, string, string]
    files.push({ action, path })
  }
  const counts: Record<string, number> = {}
  const byDir = new Map<string, number>()
  for (const file of files) {
    counts[file.action] = (counts[file.action] ?? 0) + 1
    const parts = file.path.split('/')
    const dir = parts.length > 2 ? `${parts[0]}/${parts[1]}/` : parts.length === 2 ? `${parts[0]}/` : file.path
    byDir.set(dir, (byDir.get(dir) ?? 0) + 1)
  }
  return { files, counts, groups: [...byDir].map(([dir, count]) => ({ dir, count })) }
}

/** Writes `init` performs that its dry run does not list. Told to the person before they consent. */
export const INIT_EXTRAS = [
  'aidlc/aidlc.config.toml (profile, mode and project name)',
  'AI_AGENT.md (the generic agent adapter)',
  '.gitignore entries for the local prompt log',
]

// ---------------------------------------------------------------------------
// The per-session projection
// ---------------------------------------------------------------------------

/** What the `aidlc` projection keeps per session. */
export interface AidlcState {
  v: 1
  /** Whether this session runs under AIDLC. */
  active: boolean
  /** Whether the session's first turn has started; on/off is fixed from then on. */
  started: boolean
  /** A `/aidlc on|off` in flight, waiting for its `command/done`. */
  running: { commandId: string; wanted: boolean } | null
}

export const INITIAL: AidlcState = { v: 1, active: false, started: false, running: null }


export interface FoldEvent { type: string; data?: unknown }

/** `on` / `off` from a command's raw input, or undefined for any other sub-command. */
export function switchOf(args: string | undefined): boolean | undefined {
  const word = (args ?? '').trim().toLowerCase()
  return word === 'on' ? true : word === 'off' ? false : undefined
}

/**
 * Folds one session event. Activation is derived from the session's own command records:
 * a `/aidlc on|off` that settled with success switches the session; nothing else does, so
 * resume and fork restore the state without a custom event type.
 */
export function fold(state: AidlcState, event: FoldEvent): AidlcState {
  const data = (event.data ?? {}) as Record<string, unknown>
  switch (event.type) {
    case 'command/run': {
      if (data.name !== 'aidlc') return state
      const wanted = switchOf(typeof data.args === 'string' ? data.args : undefined)
      if (wanted === undefined) return state
      return { ...state, running: { commandId: String(data.commandId), wanted } }
    }
    case 'command/done': {
      if (state.running === null || data.commandId !== state.running.commandId) return state
      return data.kind === 'success'
        ? { ...state, active: state.running.wanted, running: null }
        : { ...state, running: null }
    }
    case 'turn/start':
      return state.started ? state : { ...state, started: true }
    default:
      return state
  }
}

/** Accepts any stored state, normalizing what an older build wrote. */
export function readState(value: unknown): AidlcState {
  if (value === null || typeof value !== 'object') return INITIAL
  const v = value as Partial<AidlcState>
  const running = v.running !== null && typeof v.running === 'object' && typeof v.running.commandId === 'string'
    ? { commandId: v.running.commandId, wanted: v.running.wanted === true }
    : null
  return { v: 1, active: v.active === true, started: v.started === true, running }
}

export function view(state: AidlcState): AidlcView {
  return { active: state.active, started: state.started }
}


// ---------------------------------------------------------------------------
// Guards: Cortex tool calls in the kit's hook dialect
// ---------------------------------------------------------------------------

/** The payload the kit's PreToolUse guards read on stdin. */
export interface GuardPayload {
  tool_name: 'Bash' | 'PowerShell' | 'Write' | 'Edit'
  tool_input: { command?: string; file_path?: string }
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

/** A tool's file path as the tool resolves it: relative paths against the caller's current directory. */
function filePath(value: unknown, cwd: string | undefined): string | undefined {
  const raw = text(value)
  return raw === undefined || cwd === undefined || isAbsolute(raw) ? raw : resolve(cwd, raw)
}

/**
 * Maps one Cortex tool call onto the tool names the kit's approval guard recognizes,
 * or undefined for a call no guard judges. Shell tools become Bash/PowerShell with their
 * command; file creation and edits become Write/Edit with their path, made absolute against
 * `cwd` (the calling agent's current directory, where the tool itself resolves it).
 */
export function mapToolCall(name: string, args: unknown, cwd?: string): GuardPayload | undefined {
  const a = (args !== null && typeof args === 'object' ? args : {}) as Record<string, unknown>
  switch (name) {
    case 'bash':
    case 'terminal_send': {
      const command = text(a.command) ?? text(a.input) ?? text(a.text)
      return command === undefined ? undefined : { tool_name: 'Bash', tool_input: { command } }
    }
    case 'pwsh': {
      const command = text(a.command)
      return command === undefined ? undefined : { tool_name: 'PowerShell', tool_input: { command } }
    }
    case 'write': {
      const file = filePath(a.file_path, cwd) ?? filePath(a.path, cwd)
      return file === undefined ? undefined : { tool_name: 'Write', tool_input: { file_path: file } }
    }
    case 'edit': {
      const file = filePath(a.file_path, cwd) ?? filePath(a.path, cwd)
      return file === undefined ? undefined : { tool_name: 'Edit', tool_input: { file_path: file } }
    }
    case 'str_replace_editor': {
      const file = filePath(a.path, cwd)
      if (file === undefined || a.command === 'view') return undefined
      return { tool_name: a.command === 'create' ? 'Write' : 'Edit', tool_input: { file_path: file } }
    }
    default:
      return undefined
  }
}

/** The command words the kit's push guard looks for; anything else it allows without reading config. */
const PUSH_OR_MERGE = /\bgit\s+push\b|\bgh\s+pr\s+merge\b/

/** Which kit guards judge this call: the approval guard always, the push guard for a push or merge. */
export function guardsFor(payload: GuardPayload): ('guard' | 'push-guard')[] {
  const shell = payload.tool_name === 'Bash' || payload.tool_name === 'PowerShell'
  return shell && PUSH_OR_MERGE.test(payload.tool_input.command ?? '') ? ['guard', 'push-guard'] : ['guard']
}

export type GuardVerdict =
  | { kind: 'allow' }
  | { kind: 'deny'; reason: string }
  /** The guard could not judge (kit missing, crashed, timed out): the call goes ahead with a warning. */
  | { kind: 'unavailable'; warning: string }

/** A kit guard's exit as a decision: 0 allows, 2 denies with stderr as the reason, anything else fails open. */
export function verdictOf(outcome: RunOutcome, which: string): GuardVerdict {
  if (outcome.error !== undefined || outcome.code === null) {
    return { kind: 'unavailable', warning: `AIDLC ${which} did not run (${outcome.error ?? 'killed'}); the call was allowed unchecked.` }
  }
  if (outcome.code === 0) return { kind: 'allow' }
  if (outcome.code === 2) {
    const reason = outcome.stderr.trim() || outcome.stdout.trim() || `Denied by AIDLC ${which}.`
    return { kind: 'deny', reason }
  }
  const detail = (outcome.stderr.trim().split(/\r?\n/).at(-1) ?? '').slice(0, 300)
  return { kind: 'unavailable', warning: `AIDLC ${which} failed (exit ${outcome.code}${detail ? `: ${detail}` : ''}); the call was allowed unchecked.` }
}

/** Reads a stop-guard's stdout: `{"decision":"block","reason":…}` holds the turn open. */
export function stopBlockOf(outcome: RunOutcome): string | undefined {
  if (outcome.code !== 0 || outcome.stdout.trim() === '') return undefined
  try {
    const parsed = JSON.parse(outcome.stdout.trim().split(/\r?\n/).at(-1) ?? '') as { decision?: unknown; reason?: unknown }
    return parsed.decision === 'block' ? String(parsed.reason ?? 'AIDLC stop guard blocked the end of this turn.') : undefined
  } catch { return undefined }
}

// ---------------------------------------------------------------------------
// Prompt text
// ---------------------------------------------------------------------------

/** Cortex's own short guidance for a session running under AIDLC. */
export const GUIDANCE = [
  '# AIDLC lifecycle',
  'This session runs under AIDLC, a file-based development lifecycle kept in the workspace\'s aidlc/ folder. Work moves through phases, and each phase closes at a gate: G-REQ (requirements), G-DES (design), G-PLN (plan), G-IMP (implementation), G-VAL (validation), G-MRG (merge), G-DEP (deployment) and G-AUD (audit). The project\'s profile decides which gates are hard, soft or off.',
  '- Before you change code, find the task the work belongs to under aidlc/tasks/ (listed in aidlc/task-tracker.md), or open one, and keep its status and tracker row current as you go.',
  '- The project\'s own documents (aidlc/process-flow.md, aidlc/core/operating-card.md) are the rules of this lifecycle; read them once early in the session and follow them over anything general.',
  '- Use aidlc_resume for in-flight work and next steps, aidlc_status for gate states, and aidlc_check (optionally one gate) before you say a phase is done. Prefer these tools to running the CLI copy in the repository.',
  '- Never write review records under aidlc/reviews/ by hand, and never run the commands that create or seal a human approval (review approve, attest or finalize; run approve or answer). Ask the person to run those themselves; this session\'s guard blocks them.',
  '- Pushes and merges can be held until the integration review passes. When a call is denied with an AIDLC reason, tell the person why instead of working around it.',
  '- Cortex logs this session\'s prompts and replies under aidlc/prompt/; leave that log alone.',
].join('\n')

/** The live `resume --brief` view as model context, or empty when there is none. */
export function briefContext(brief: string | undefined): string {
  const body = (brief ?? '').trim()
  if (body === '') return ''
  const lines = body.split(/\r?\n/).slice(0, 20)
  return ['# AIDLC: where the work is (live)', ...lines].join('\n')
}

/** Text content of a message's blocks. */
export function textOf(content: unknown): string {
  if (!Array.isArray(content)) return ''
  return content
    .filter((b): b is { type: 'text'; text: string } => b !== null && typeof b === 'object' && (b as { type?: unknown }).type === 'text' && typeof (b as { text?: unknown }).text === 'string')
    .map(b => b.text).join('\n')
}
