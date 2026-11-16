/**
 * The repository hold (P1-1; requests/A02.md item 14, B06 R16; hand-off H4-5): what the host asks
 * the sandbox before a kit or host git process reads a workspace's git folders, and what it tells
 * the kit runner about folders outside the workspace that agent processes may write.
 *
 * An agent process that can write `.git/config` can plant a program git starts (a filter, a diff
 * driver). So before each such process the sandbox must hold the repository's metadata against
 * the policies the agent processes of that workspace run under; when it cannot, no process starts.
 * The services are read structurally (no import from the Cortex tree) through a port the runtime
 * gives, so the rule is written once: the kit runner, the task tool's host commit (A12) and the
 * git refusal of the guard chain all ask here.
 */

import { existsSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import type { SessionLike } from './internal.js'

/** A sandbox policy as the host reads it (structural; `SandboxExecutionPolicy` of the sandbox package). */
export interface SandboxPolicyLike { mode?: string; additionalWritableRoots?: unknown; [key: string]: unknown }

/** The sandbox policy service as the host reads it (structural). */
export interface SandboxPolicyPortLike { resolve(request: { session?: unknown }): SandboxPolicyLike }

/**
 * The sandbox service as the host reads it (structural). `repositoryRoot`: the work tree root of
 * the repository the host will run git in, when it is not the workspace root of `policy`.
 */
export interface SandboxGuardPortLike { guardRepositoryMetadata?(policy: Record<string, unknown>, signal?: AbortSignal, repositoryRoot?: string): Promise<string> }

export type RepositoryHoldAnswer = 'full' | 'partial' | 'not-needed'

export interface RepositoryHoldPort {
  /** The sandbox and its policy service (null: this profile has none). */
  sandbox(): SandboxGuardPortLike | null
  policies(): SandboxPolicyPortLike | null
  /** The live sessions whose workspace root is `workspace`. */
  sessionsOf(workspace: string): SessionLike[]
  now(): number
  /** Does this path exist? Default: the real file system. */
  exists?(path: string): boolean
}

/** How long an answer about one root and policy is kept for the guard chain. */
const HOLD_TTL_MS = 30_000
const HOLD_CACHE = 64

const unconfined = (policy: SandboxPolicyLike): boolean => policy.mode === 'danger-full-access' || policy.mode === 'read-only'

/** True when `path` is `folder` or lies inside it. */
function insideFolder(path: string, folder: string): boolean {
  const rel = relative(resolve(folder), resolve(path))
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('../') && !rel.startsWith('..\\'))
}

export class RepositoryHold {
  /** Whether the agent's own shell commits in a root (`guard` said `partial`) for one set of policies, asked at most once per 30 s. */
  private readonly holds = new Map<string, { at: number; shell: boolean }>()

  constructor(private readonly port: RepositoryHoldPort) {}

  /** The sandbox policy of one session's agent processes (null without the policy service or when it throws). */
  policyOf(session: SessionLike | undefined): SandboxPolicyLike | null {
    const policies = this.port.policies()
    if (policies === null || typeof policies.resolve !== 'function') return null
    try { return policies.resolve(session === undefined ? {} : { session }) } catch { return null }
  }

  /** The policies the agent processes of `workspace` run under: each live session's; with none, the one a new session gets. */
  private policiesOf(workspace: string): (SandboxPolicyLike | null)[] {
    const sessions = this.port.sessionsOf(workspace)
    return sessions.length === 0 ? [this.policyOf(undefined)] : sessions.map(session => this.policyOf(session))
  }

  /** The extra writable folders of one policy, absolute (relative ones against the workspace). */
  private extraRoots(policy: SandboxPolicyLike, workspace: string): string[] {
    const raw = policy.additionalWritableRoots
    if (!Array.isArray(raw)) return []
    return raw.filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '').map(entry => isAbsolute(entry) ? resolve(entry) : resolve(workspace, entry))
  }

  /**
   * The folders outside `workspace` that its agent processes may write: the extra writable roots
   * of every live policy of the workspace (`KitRunnerOptions.writableRoots`). A repository above
   * the workspace that lies in one of them is read like the workspace's own. Never throws.
   */
  writableRoots(workspace: string): string[] {
    const out = new Set<string>()
    try {
      for (const policy of this.policiesOf(workspace)) {
        if (policy === null || policy.mode === 'read-only') continue
        for (const root of this.extraRoots(policy, workspace)) out.add(root)
      }
    } catch { /* a policy that cannot be read adds nothing here; `guard` refuses for it */ }
    return [...out]
  }

  /**
   * The work tree root of the repository above `workspace` (the nearest parent folder holding
   * `.git`), or null when the workspace has a `.git` of its own or no parent has one.
   */
  enclosingRepository(workspace: string): string | null {
    const exists = this.port.exists ?? existsSync
    try {
      let dir = resolve(workspace)
      if (exists(join(dir, '.git'))) return null
      for (let depth = 0; depth < 64; depth++) {
        const parent = dirname(dir)
        if (parent === dir) return null
        dir = parent
        if (exists(join(dir, '.git'))) return dir
      }
    } catch { /* unreadable: no enclosing repository known */ }
    return null
  }

  /**
   * The distinct confined policies of `workspace` (by their JSON text) and whether one of its
   * policies could not be read. Full access and read-only policies are left out: nothing confines
   * those agents, or nothing can be planted.
   */
  private confined(workspace: string): { distinct: Map<string, SandboxPolicyLike>; unknown: boolean } {
    const distinct = new Map<string, SandboxPolicyLike>()
    let unknown = false
    for (const policy of this.policiesOf(workspace)) {
      // A policy that cannot be read cannot be held for: refused (the safe answer).
      if (policy === null) { unknown = true; continue }
      if (unconfined(policy)) continue
      let key: string
      try { key = JSON.stringify(policy) } catch { key = String(distinct.size) }
      distinct.set(key, policy)
    }
    return { distinct, unknown }
  }

  /**
   * Whether an agent's own shell is the commit path for `root`: the host does not commit there,
   * because `guard` answers `partial` (hand-off review R2-01). It is the same question the host
   * commit asks (A12's repository hold, so aidlc_task_write says "your own shell can commit"), and
   * so it gets the same answer: every live session's policy, the repository above the workspace in
   * an extra writable folder, an unreadable policy and a sandbox without a guard all count. False,
   * so the git refusal stays, when the host commits (`full`, `not-needed`) and when the sandbox
   * throws. Asked at most once per 30 s for one root and set of policies.
   */
  async shellCommits(root: string, signal?: AbortSignal): Promise<boolean> {
    let key: string
    try {
      const { distinct, unknown } = this.confined(root)
      key = `${root}\u0000${unknown ? '?' : ''}\u0000${[...distinct.keys()].sort().join('\u0000')}`
    } catch { return false }
    const now = this.port.now()
    const known = this.holds.get(key)
    if (known !== undefined && now - known.at < HOLD_TTL_MS) return known.shell
    let shell = false
    try { shell = await this.guard(root, signal ?? new AbortController().signal) === 'partial' } catch { return false }
    if (this.holds.size >= HOLD_CACHE) this.holds.clear()
    this.holds.set(key, { at: now, shell })
    return shell
  }

  /**
   * The kit runner's repository hold for `workspace`: the policies the agent processes of that
   * workspace run under (each live session whose root it is; with none, the policy a new session
   * gets). `not-needed` when every one is full access (the person chose unconfined agents) or
   * read-only (nothing can be planted), and when this profile has no sandbox at all (neither
   * service: nothing confines the agents either); `partial` when there is a policy but no sandbox
   * guard; otherwise the sandbox's answer per distinct policy, `full` only when every answer is.
   *
   * A workspace without a `.git` of its own that lies in a repository above it, inside an extra
   * writable folder of the policy (workspace `repo/packages/app`, extra folder `repo`), runs git
   * in that repository: the sandbox is asked about it (`repositoryRoot`), so a `partial` answer
   * there starts no kit process (hand-off H4-5).
   *
   * A sandbox error throws: the runner refuses with its message.
   */
  async guard(workspace: string, signal: AbortSignal): Promise<RepositoryHoldAnswer> {
    const policies = this.port.policies()
    const sandbox = this.port.sandbox()
    if ((policies === null || typeof policies.resolve !== 'function') && (sandbox === null || typeof sandbox.guardRepositoryMetadata !== 'function')) return 'not-needed'
    const { distinct, unknown } = this.confined(workspace)
    if (unknown) return 'partial'
    if (distinct.size === 0) return 'not-needed'
    if (sandbox === null || typeof sandbox.guardRepositoryMetadata !== 'function') return 'partial'
    let above: string | null | undefined
    for (const policy of distinct.values()) {
      const extra = this.extraRoots(policy, workspace)
      // Looked up once, also when the answer is null (no repository above the workspace).
      if (extra.length > 0 && above === undefined) above = this.enclosingRepository(workspace)
      const repository = extra.length === 0 ? null : above ?? null
      const answer = repository !== null && extra.some(root => insideFolder(repository, root))
        ? await sandbox.guardRepositoryMetadata({ ...policy, workspaceRoot: workspace }, signal, repository)
        : await sandbox.guardRepositoryMetadata({ ...policy, workspaceRoot: workspace }, signal)
      if (answer !== 'full') return 'partial'
    }
    return 'full'
  }
}
