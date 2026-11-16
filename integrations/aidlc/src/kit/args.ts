/**
 * Every kit command Cortex runs, as a typed call (MASTER-PLAN A.3, A.5 item 7, A.6). The argv is
 * built here and nowhere else, so two rules hold by construction and are re-checked before any
 * spawn (`assertKitArgs`):
 *   - `init` always carries `--agent generic` (KIT_AGENT) exactly once, and no other command
 *     carries `--agent`; `--force` is never passed.
 *   - only these commands run. Network or vendor commands (`doctor`, `install`, `hooks`,
 *     `workflows`, `run start`, `review run`) and `uninstall` are refused. `resolve` runs only as
 *     `resolve --check` (without it the command rewrites the config); `migrate --to <profile>` is
 *     the profile-change path of the per-repo settings (A.8b).
 * Free text (notes, reasons, choices) travels as `--flag=value`, so text that starts with a dash
 * can never be read as a flag.
 */

import { isAbsolute } from 'node:path'
import { GATE_KEYS } from '../contract/index.js'
import type { GateKey } from '../contract/index.js'
import { KIT_AGENT, KIT_TIMEOUTS, PYTHON_FLAGS } from './constants.js'

export type AdoptionMode = 'governance' | 'assisted' | 'orchestrated'
export type KitProfile = 'minimal' | 'standard' | 'full'
export type ReviewGate = 'design' | 'implementation' | 'validation' | 'integration'
export type ReviewVerdict = 'APPROVE' | 'REQUEST_CHANGES' | 'BLOCK'

export const ADOPTION_MODES: readonly AdoptionMode[] = ['governance', 'assisted', 'orchestrated']
export const KIT_PROFILES: readonly KitProfile[] = ['minimal', 'standard', 'full']
export const REVIEW_GATES: readonly ReviewGate[] = ['design', 'implementation', 'validation', 'integration']
export const REVIEW_VERDICTS: readonly ReviewVerdict[] = ['APPROVE', 'REQUEST_CHANGES', 'BLOCK']

export type KitCall =
  | { kind: 'version' }
  | { kind: 'status' }
  | { kind: 'resume'; brief?: boolean }
  /**
   * `results`: JUnit XML files the validation gate judges coverage from (`--results`): paths or
   * globs relative to the workspace, comma-separated; only with the validation gate or a full check.
   */
  | { kind: 'check'; gate?: GateKey; results?: string }
  | { kind: 'init'; target: string; mode: AdoptionMode; profile: KitProfile; dryRun?: boolean; name?: string; type?: 'greenfield' | 'brownfield' }
  | { kind: 'upgrade'; apply?: boolean }
  | { kind: 'guard'; which: 'guard' | 'push-guard' | 'stop-guard'; payload: string }
  | { kind: 'log'; which: 'prompt' | 'response'; payload: string }
  | { kind: 'review-status'; task: number }
  /** `resolve --check`: exit 0 = nothing to expand, 1 = some `auto` value would be expanded (no write). */
  | { kind: 'resolve-check' }
  /** `migrate --to <profile>`: the kit rewrites the config for another profile (A.8b). */
  | { kind: 'migrate'; to: KitProfile }
  /** Human-only (A.5 item 7): reached from a person's click on the approve route, never from a model tool. */
  | { kind: 'review-approve'; task: number; gate: ReviewGate; verdict?: ReviewVerdict; note?: string }
  | { kind: 'run-approve'; run: string; node: string; reason?: string }
  | { kind: 'run-answer'; run: string; node?: string; choice: string; reason?: string }

export type KitCallKind = KitCall['kind']

/** What the runner needs to run one call. */
export interface KitCommand {
  kind: KitCallKind
  args: string[]                 // after `--root <workspace>`
  stdin: string | undefined
  timeoutMs: number
  /** Exit codes that are a result (a verdict), not a kit failure. */
  okCodes: readonly number[]
  /** Exit codes where the kit refused the request: not a result, but not a broken kit either. */
  refusalCodes: readonly number[]
  /** stdout is one JSON document. */
  json: boolean
  /** The call writes into the workspace. */
  writes: boolean
  /** Human-only command (an approval or answer). */
  human: boolean
  /** Identical concurrent calls may share one process. */
  shareable: boolean
}

export class KitArgsError extends Error {
  override name = 'KitArgsError'
}

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/u
const TEXT_MAX = 2000

function id(value: string, what: string): string {
  if (!ID.test(value)) throw new KitArgsError(`aidlc: ${what} is not a valid id: ${JSON.stringify(value.slice(0, 40))}`)
  return value
}

function text(value: string, what: string): string {
  if (value.includes('\0')) throw new KitArgsError(`aidlc: ${what} contains a NUL character`)
  if (value.length > TEXT_MAX) throw new KitArgsError(`aidlc: ${what} is longer than ${String(TEXT_MAX)} characters`)
  return value
}

/** Event payloads (guard and log stdin) can be large (a write's content); only their size is capped. */
const PAYLOAD_MAX = 4 << 20
function payload(value: string, what: string): string {
  if (value.length > PAYLOAD_MAX) throw new KitArgsError(`aidlc: ${what} is larger than 4 MiB`)
  return value
}

function oneOf<T extends string>(value: T, allowed: readonly T[], what: string): T {
  if (!allowed.includes(value)) throw new KitArgsError(`aidlc: ${what} must be one of ${allowed.join(', ')}`)
  return value
}

/** A path or glob inside the workspace: relative, no `..` segment, no drive, home or UNC prefix. */
function workspacePattern(value: string, what: string): string {
  if (value === '' || value.trim() !== value) throw new KitArgsError(`aidlc: ${what} must be a path without surrounding spaces`)
  if ([...value].some(ch => ch < ' ' || ch === '\u007f')) throw new KitArgsError(`aidlc: ${what} contains a control character`)
  if (/^[\\/~]/u.test(value) || /^[A-Za-z]:/u.test(value)) throw new KitArgsError(`aidlc: ${what} must be relative to the workspace`)
  if (value.split(/[\\/]/u).includes('..')) throw new KitArgsError(`aidlc: ${what} must stay inside the workspace`)
  return value
}

/** `--results`: one or more workspace patterns, comma-separated as the kit reads them. */
function resultsSpec(value: string): string {
  text(value, 'test results path')
  return value.split(',').map(part => workspacePattern(part, 'test results path')).join(',')
}

function taskId(value: number): string {
  if (!Number.isSafeInteger(value) || value < 0) throw new KitArgsError('aidlc: a task id must be a non-negative integer')
  return String(value)
}

const base = { stdin: undefined, okCodes: [0], refusalCodes: [], json: false, writes: false, human: false, shareable: true } as const

/** The `init` arguments; the adapter is pinned here (KIT_AGENT). */
export function initArgs(call: Extract<KitCall, { kind: 'init' }>): string[] {
  if (call.target.trim() === '') throw new KitArgsError('aidlc: init needs a target folder')
  // The kit runs in its own folder, so a relative target would land there instead of the workspace.
  if (!isAbsolute(call.target)) throw new KitArgsError('aidlc: init needs an absolute target folder')
  return [
    'init', '--target', call.target, '--agent', KIT_AGENT,
    '--mode', oneOf(call.mode, ADOPTION_MODES, 'mode'), '--profile', oneOf(call.profile, KIT_PROFILES, 'profile'),
    '--non-interactive',
    ...call.name === undefined ? [] : [`--name=${text(call.name, 'project name')}`],
    ...call.type === undefined ? [] : ['--type', oneOf(call.type, ['greenfield', 'brownfield'] as const, 'project type')],
    ...call.dryRun === true ? ['--dry-run'] : [],
  ]
}

/** Builds one call. Throws KitArgsError on a value the kit must never see. */
export function buildKitCall(call: KitCall): KitCommand {
  let command: KitCommand
  switch (call.kind) {
    case 'version':
      command = { ...base, kind: call.kind, args: ['--version'], timeoutMs: KIT_TIMEOUTS.version }
      break
    case 'status':
      command = { ...base, kind: call.kind, args: ['status', '--format', 'json'], timeoutMs: KIT_TIMEOUTS.status, json: true }
      break
    case 'resume':
      command = call.brief === true
        ? { ...base, kind: call.kind, args: ['resume', '--brief'], timeoutMs: KIT_TIMEOUTS.resume }
        : { ...base, kind: call.kind, args: ['resume', '--json'], timeoutMs: KIT_TIMEOUTS.resume, json: true }
      break
    case 'check':
      if (call.results !== undefined && call.gate !== undefined && call.gate !== 'validation') {
        throw new KitArgsError('aidlc: test results are passed only to the validation gate or a full check')
      }
      command = {
        ...base, kind: call.kind, json: true, okCodes: [0, 1],
        args: [
          'check', ...call.gate === undefined ? [] : ['--gate', oneOf(call.gate, GATE_KEYS, 'gate')],
          ...call.results === undefined ? [] : [`--results=${resultsSpec(call.results)}`],
          '--format', 'json',
        ],
        timeoutMs: call.gate === undefined ? KIT_TIMEOUTS.checkFull : KIT_TIMEOUTS.checkGate,
      }
      break
    case 'init':
      command = call.dryRun === true
        ? { ...base, kind: call.kind, args: initArgs(call), timeoutMs: KIT_TIMEOUTS.initPreview }
        : { ...base, kind: call.kind, args: initArgs(call), timeoutMs: KIT_TIMEOUTS.init, refusalCodes: [1], writes: true, shareable: false }
      break
    case 'upgrade':
      command = call.apply === true
        ? { ...base, kind: call.kind, args: ['upgrade', '--apply'], timeoutMs: KIT_TIMEOUTS.upgrade, refusalCodes: [1], writes: true, shareable: false }
        : { ...base, kind: call.kind, args: ['upgrade'], timeoutMs: KIT_TIMEOUTS.upgradePreview, refusalCodes: [1] }
      break
    case 'guard':
      command = {
        ...base, kind: call.kind, args: ['review', oneOf(call.which, ['guard', 'push-guard', 'stop-guard'] as const, 'guard')],
        stdin: payload(call.payload, 'guard payload'), timeoutMs: KIT_TIMEOUTS.guard,
        // guard and push-guard answer "deny" with exit 2 (the reason on stderr); stop-guard prints JSON.
        okCodes: call.which === 'stop-guard' ? [0] : [0, 2],
      }
      break
    case 'log':
      command = {
        ...base, kind: call.kind, args: ['log', oneOf(call.which, ['prompt', 'response'] as const, 'log kind')],
        stdin: payload(call.payload, 'log payload'), timeoutMs: KIT_TIMEOUTS.log, writes: true, shareable: false,
      }
      break
    case 'review-status':
      command = { ...base, kind: call.kind, args: ['review', 'status', '--task', taskId(call.task)], timeoutMs: KIT_TIMEOUTS.review }
      break
    case 'resolve-check':
      // Exit 1 means an `auto` value would be expanded: an answer, not a failure. Exit 2 is the kit
      // refusing a config with problems (listed on stderr).
      command = { ...base, kind: call.kind, args: ['resolve', '--check'], timeoutMs: KIT_TIMEOUTS.resolve, okCodes: [0, 1], refusalCodes: [2] }
      break
    case 'migrate':
      command = {
        ...base, kind: call.kind, args: ['migrate', '--to', oneOf(call.to, KIT_PROFILES, 'profile')],
        timeoutMs: KIT_TIMEOUTS.migrate, refusalCodes: [1, 2], writes: true, shareable: false,
      }
      break
    case 'review-approve':
      command = {
        ...base, kind: call.kind, human: true, writes: true, shareable: false, refusalCodes: [1, 2], timeoutMs: KIT_TIMEOUTS.human,
        args: [
          'review', 'approve', '--task', taskId(call.task), '--gate', oneOf(call.gate, REVIEW_GATES, 'review gate'),
          `--verdict=${oneOf(call.verdict ?? 'APPROVE', REVIEW_VERDICTS, 'verdict')}`,
          ...call.note === undefined ? [] : [`--note=${text(call.note, 'note')}`],
        ],
      }
      break
    case 'run-approve':
      command = {
        ...base, kind: call.kind, human: true, writes: true, shareable: false, refusalCodes: [1, 2], timeoutMs: KIT_TIMEOUTS.human,
        args: ['run', 'approve', id(call.run, 'run id'), id(call.node, 'node id'), ...call.reason === undefined ? [] : [`--reason=${text(call.reason, 'reason')}`]],
      }
      break
    case 'run-answer':
      command = {
        ...base, kind: call.kind, human: true, writes: true, shareable: false, refusalCodes: [1, 2], timeoutMs: KIT_TIMEOUTS.human,
        args: [
          'run', 'answer', id(call.run, 'run id'), ...call.node === undefined ? [] : [id(call.node, 'node id')],
          `--choice=${text(call.choice, 'choice')}`, ...call.reason === undefined ? [] : [`--reason=${text(call.reason, 'reason')}`],
        ],
      }
      break
    default: {
      const unknown: never = call
      throw new KitArgsError(`aidlc: unknown kit call ${JSON.stringify((unknown as { kind?: unknown }).kind)}`)
    }
  }
  assertKitArgs(command.args)
  return command
}

const ALLOWED: Readonly<Record<string, readonly string[] | null>> = {
  '--version': null,
  status: null,
  resume: null,
  check: null,
  init: null,
  upgrade: null,
  resolve: ['--check'],
  migrate: ['--to'],
  review: ['guard', 'push-guard', 'stop-guard', 'status', 'approve'],
  log: ['prompt', 'response'],
  run: ['approve', 'answer'],
}

/** The second check before a spawn: refuses argv a future change might build by hand. */
export function assertKitArgs(args: readonly string[]): void {
  const [command, sub] = args
  if (command === undefined || !Object.hasOwn(ALLOWED, command)) throw new KitArgsError(`aidlc: kit command not allowed: ${String(command)}`)
  const subs = ALLOWED[command]
  if (subs !== null && subs !== undefined && (sub === undefined || !subs.includes(sub))) throw new KitArgsError(`aidlc: kit command not allowed: ${command} ${String(sub)}`)
  if (args.includes('--force')) throw new KitArgsError('aidlc: --force is never passed to the kit')
  // Exact shapes for the settings commands: `resolve` writes unless `--check` is its only argument.
  if (command === 'resolve' && args.length !== 2) throw new KitArgsError('aidlc: resolve runs only as resolve --check')
  if (command === 'migrate' && (args.length !== 3 || !(KIT_PROFILES as readonly string[]).includes(args[2] as string))) {
    throw new KitArgsError(`aidlc: migrate runs only as migrate --to <${KIT_PROFILES.join('|')}>`)
  }
  const agentAt = args.flatMap((arg, index) => (arg === '--agent' || arg.startsWith('--agent=') ? [index] : []))
  if (command === 'init') {
    if (agentAt.length !== 1 || args[agentAt[0] as number] !== '--agent' || args[(agentAt[0] as number) + 1] !== KIT_AGENT) {
      throw new KitArgsError(`aidlc: init must pass --agent ${KIT_AGENT} exactly once`)
    }
  } else if (agentAt.length > 0) {
    throw new KitArgsError(`aidlc: --agent is passed only to init`)
  }
}

/** The full argv for one kit process: Python, isolation flags, the CLI folder, `--root`, the command. */
export function kitArgv(python: readonly string[], cli: string, workspace: string, args: readonly string[]): string[] {
  return [...python, ...PYTHON_FLAGS, cli, '--root', workspace, ...args]
}
