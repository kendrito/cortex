/**
 * The `/aidlc` command (MASTER-PLAN A.8): `on | off | status | init | check [gate] | upgrade`,
 * plus the verbs wave 8 registers (`resume`, `pause`, `campaign on|off`). `init` and `upgrade`
 * show a preview first (the kit's dry run as a `SetupPlan`) and write only when the person repeats
 * the command with `apply`: typing that is the person's own consent, as the pane's "Set up AIDLC"
 * click is. Every command is a refresh backstop.
 */

import type { SetupPlan } from '../contract/index.js'
import type { AgentLike, CommandResult } from './internal.js'
import type { HostRegistries } from './registries.js'

export interface CommandOps {
  /** Switch AIDLC on or off for the agent's session (appends the activation record). */
  activate(agent: AgentLike, on: boolean): Promise<CommandResult>
  status(agent: AgentLike): Promise<string>
  /** The preview of `init` or `upgrade`, or why there is none. */
  preview(agent: AgentLike, kind: 'init' | 'upgrade'): Promise<{ ok: true; plan: SetupPlan } | { ok: false; message: string }>
  /** Write `init` or `upgrade`. */
  apply(agent: AgentLike, kind: 'init' | 'upgrade'): Promise<CommandResult>
  /** Run one gate or every gate; a short summary. */
  check(agent: AgentLike, gate: string | undefined): Promise<CommandResult>
  enabled(): boolean
  /** Backstop refresh after a command. */
  touched(agent: AgentLike): void
}

const fail = (text: string): CommandResult => ({ kind: 'error', text })
const done = (text: string): CommandResult => ({ kind: 'success', text })

export const CORE_VERBS = ['on', 'off', 'status', 'init', 'check', 'upgrade'] as const

/** The preview as the command's text: count, folders, profile and mode, and how to apply it. */
export function previewText(plan: SetupPlan): string {
  const groups = new Map<string, number>()
  for (const file of plan.files) {
    if (file.action === 'keep') continue
    const parts = file.path.split('/')
    const dir = parts.length > 1 ? `${parts[0]!}/` : file.path
    groups.set(dir, (groups.get(dir) ?? 0) + 1)
  }
  const where = [...groups].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([dir, n]) => `${dir} (${String(n)})`).join(', ')
  const verb = plan.kind === 'init' ? 'Setting up AIDLC' : 'Upgrading the AIDLC files'
  const lines = [
    `${verb} in ${plan.workspace} would write ${String(plan.count)} ${plan.count === 1 ? 'file' : 'files'}${where === '' ? '' : `: ${where}`}. Profile ${plan.profile}, mode ${plan.mode}. Everything runs on this computer.`,
  ]
  for (const note of plan.notes.slice(0, 5)) lines.push(`Note: ${note}`)
  lines.push(plan.count === 0
    ? 'Nothing to write.'
    : `Nothing has been written yet. Run /aidlc ${plan.kind} apply to write these files${plan.kind === 'init' ? ', or use Set up AIDLC in the pane' : ''}.`)
  return lines.join('\n')
}

/** Handles one `/aidlc` input. */
export async function runCommand(raw: string, agent: AgentLike, ops: CommandOps, registries: HostRegistries): Promise<CommandResult> {
  const input = raw.trim()
  const words = input.toLowerCase().split(/\s+/u).filter(Boolean)
  const word = words[0] ?? 'status'
  try {
    if (word === 'status') return done(await ops.status(agent))
    if (word === 'on' || word === 'off') {
      if (words.length > 1) return fail(`Usage: /aidlc ${word}`)
      return await ops.activate(agent, word === 'on')
    }
    if (!(CORE_VERBS as readonly string[]).includes(word)) {
      const contributed = registries.verbFor(input)
      if (contributed !== undefined) return await contributed.verb.handler({ agent, args: contributed.args })
      const extra = registries.verbs.all.map(verb => verb.verb)
      return fail(`Usage: /aidlc ${[...CORE_VERBS, ...extra].join(' | ')}`)
    }
    if (!ops.enabled()) return fail('AIDLC is switched off. Turn it on from its card on the Plugins page first.')
    if (word === 'check') return await ops.check(agent, words[1])
    // init | upgrade [apply]
    const kind = word as 'init' | 'upgrade'
    if (words.length > 2 || (words[1] !== undefined && words[1] !== 'apply')) return fail(`Usage: /aidlc ${kind} [apply]`)
    if (words[1] === 'apply') return await ops.apply(agent, kind)
    const preview = await ops.preview(agent, kind)
    return preview.ok ? done(previewText(preview.plan)) : fail(preview.message)
  } finally {
    ops.touched(agent)
  }
}

/** The command's input hint (core verbs and the registered ones). */
export function commandHint(registries: HostRegistries): string {
  return [...CORE_VERBS.map(verb => (verb === 'check' ? 'check [gate]' : verb === 'init' || verb === 'upgrade' ? `${verb} [apply]` : verb)), ...registries.verbs.all.map(verb => verb.hint ?? verb.verb)].join('|')
}

/**
 * The `/aidlc` command's registration. The command registry freezes a definition (its input hint
 * included), so the command is registered again, the old registration released first, whenever
 * the hint changes: verbs that wave 8 registers later then appear in it.
 */
export class CommandRegistration {
  private release: (() => unknown) | null = null
  private hint: string | null = null

  constructor(
    private readonly register: (hint: string) => unknown,
    private readonly hintOf: () => string,
    private readonly logger: { warn(message: string): void },
  ) {}

  /** The hint registered now (null before the first registration). */
  get current(): string | null { return this.hint }

  /** Register, or register again when the hint changed. */
  refresh(): void {
    const next = this.hintOf()
    if (this.release !== null && next === this.hint) return
    this.drop()
    try {
      const disposer = this.register(next)
      this.release = typeof disposer === 'function' ? disposer as () => unknown : () => undefined
      this.hint = next
    } catch (error) {
      this.logger.warn(`could not register the /aidlc command: ${String(error)}`)
    }
  }

  dispose(): void {
    this.drop()
    this.hint = null
  }

  private drop(): void {
    const release = this.release
    this.release = null
    if (release === null) return
    try { void Promise.resolve(release()).catch(() => undefined) } catch { /* already gone */ }
  }
}
