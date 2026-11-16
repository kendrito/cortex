/**
 * Local sandbox backend. It selects the platform runner chain (Linux bwrap then
 * Landlock; macOS Seatbelt; Windows the ACL restricted-token runner), functionally probes
 * competing candidates once, and reports each wrap's enforcement and stderr
 * classification facts. Missing or unusable confinement fails closed rather
 * than returning the original argv.
 *
 * The windows-acl rung additionally owns the write grants: the write SID is
 * the per-WORKSPACE identity derived from the canonical workspace path
 * (`workspaceWriteSid`), while every live session receives a RANDOM private
 * temp directory and its own derived capability (`tempWriteSid`). The
 * workspace-root ACE materializes once per workspace per server lifetime
 * and STANDS (the cross-session reuse cache — the exact-ACE skip makes
 * every later provision O(1) instead of re-propagating the tree per
 * session); the private-temp ACEs are revoked on dispose. The runner
 * receives both SIDs (their presence marks the seam-managed contract) and
 * stops managing DACLs itself. The rung reports partial enforcement because
 * NTFS hard links alias one file object across paths, reads stay unconfined,
 * and a tree another AppContainer tool has ACL'd with a package SID is not
 * readable by the Low-integrity child.
 *
 * Every rung also applies the repository-metadata guard of `@cortex/sandbox`
 * (`gitGuardEntries`): bwrap mounts every git folder and guarded file
 * read-only and every anchor (a folder on the way from a root to one of
 * them) onto itself, Seatbelt denies them by name (case-insensitively below
 * the root; an anchor by its exact name only), and the windows-acl rung puts
 * standing, inherited deny ACEs and Medium labels on them (on an anchor a
 * rename, delete and re-ACL deny only) before every confined call (and
 * before a host git run, through `guardRepositoryMetadata`). bwrap and windows-acl hold
 * existing file objects only, so a wrap whose entries have gaps
 * (`gitGuardGaps`) reports partial enforcement, which includes every root
 * without a repository (its root-level `.git` and `HEAD` names cannot be
 * held); Landlock cannot carve them out of a writable root, so its
 * workspace-write wraps report partial enforcement. A policy's per-call
 * `readOnlyPaths` are held by the same entries on every rung.
 * @module @cortex/sandbox-local
 */

import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  LAUNCHER_BIN,
  LAUNCHER_FAILURE_EXIT,
  launcherPath as landlockLauncherPath,
  probe as defaultProbeLandlock,
} from '@deepseek-ai/node-addon-system/landlock-run'
import { Context } from '@cortex/cordis'
import z from '@cortex/schemastery'
import { SandboxPreparationError, SandboxProvider, SandboxUnavailableError, assertReadOnlyPaths, canonicalPath, gitGuardComparablePath, gitGuardEntries, gitGuardGaps, workspaceWritableRoots } from '@cortex/sandbox'
import type { ConfinedArgv, ConfinedSandboxMode, GitGuardEntry, RunnerFailureRule, SandboxEnforcement, SandboxExecutionPolicy, SandboxPolicy } from '@cortex/sandbox'
import type { SessionId } from '@cortex/session'
import { AclWriteGrant, isTempRootInsideWorkspace, registerAclDiagnosisSkill, tempWriteSid, workspaceWriteSid } from '@cortex/sandbox-windows-acl'
import { assertNever } from '@cortex/util-values'
import { bwrapProfileArgs, gitGuardHeldByObjects, gitGuardProbeFiles, landlockProfileArgs, materialGitGuards, seatbeltProfileArgs } from './profiles.ts'

/**
 * Classify one failed Windows ACL preparation step; the platform failure, or an
 * `AggregateError` of it and its cleanup failures, becomes the `cause`.
 * @param step - the preparation step, as the message names it.
 * @param error - the step's own failure, typically a `Win32Error` or Node errno error.
 * @param cleanupFailures - rollback failures that followed it.
 * @returns the coded preparation failure.
 */
function aclPreparationFailure(step: string, error: unknown, cleanupFailures: readonly unknown[] = []): SandboxPreparationError {
  const failed = cleanupFailures.length === 0 ? `${step} failed` : `${step} failed and its cleanup also failed`
  return new SandboxPreparationError(
    `sandbox-local: windows-acl ${failed}: ${String(error)}. The command did not run; `
    + 'check that the current user can change permissions on the workspace and temp directories, or run with danger-full-access.',
    'SANDBOX_PREPARATION_FAILED',
    { cause: cleanupFailures.length === 0 ? error : new AggregateError([error, ...cleanupFailures], `sandbox-local windows-acl ${failed}`) },
  )
}

/** Plugin config. All optional — `static Config` supplies the defaults. */
export interface Config {
  /**
   * Override the runner argv; bwrap-compatible profile arguments are appended. A
   * non-empty override asserts full enforcement and skips built-in selection and
   * probing. A runner that starts but refuses its profile must be identifiable by
   * {@link runnerFailureSignatures}. Consumers classify a spawn rejection only after
   * confirming the workdir is usable. `ENOENT` or `EACCES` identifies the runner when
   * `error.path` equals argv[0] and `error.syscall` is `spawn` or `spawn <runner>`, or
   * when `error.path` is absent and `error.syscall` is exactly `spawn <runner>`.
   */
  runnerCommand?: string[]
  /**
   * Case-insensitive stderr substrings emitted when a configured
   * {@link runnerCommand} refuses its profile before executing the wrapped
   * command. Required and non-empty with `runnerCommand`; rejected without
   * it. Each entry is a non-empty, single-line, case-insensitive substring
   * covering the executable runner's own failure dialect.
   */
  runnerFailureSignatures?: string[]
  /** Positive timeout for each functional probe; zero would mean unbounded to Node. */
  probeTimeoutMs?: number
}

/** Probe whether `bwrap` can create the profile; the provider caches the bounded result. */
function defaultProbeBwrap(timeoutMs: number): boolean {
  const probe = spawnSync('bwrap', [...bwrapProfileArgs({ mode: 'read-only', workspaceRoot: '/' }), '--', 'true'], {
    timeout: timeoutMs,
    stdio: 'ignore',
  })
  return probe.status === 0
}

/**
 * Functional Seatbelt probe: apply the real `read-only` profile through
 * `sandbox-exec -p` and run `true` under it — exit 0 means the kernel
 * accepted and enforced the profile (`sandbox-exec` exits non-zero when
 * `sandbox_init` refuses it). A missing `sandbox-exec` (every non-macOS
 * host) fails the spawn and probes `unusable`, exactly like the other
 * rungs' absent binaries. Apple marks the CLI deprecated but ships it on
 * every macOS; if it ever disappears, this probe is what fails closed.
 */
function defaultProbeSeatbelt(seatbeltExec: string, timeoutMs: number): boolean {
  const probe = spawnSync(seatbeltExec, [...seatbeltProfileArgs({ mode: 'read-only', workspaceRoot: '/' }), '--', 'true'], {
    timeout: timeoutMs,
    stdio: 'ignore',
  })
  return probe.status === 0
}

/**
 * Functional windows-acl probe: run the runner in read-only mode (zero grants,
 * no ACL mutation) around `cmd /c exit 0` — exit 0 means the runner created
 * the restricted token and spawned the child under it. The win32 chain is a
 * sole candidate, so the product never probes; the probe exists for override
 * chains and mirrors the other rungs' shape.
 */
function defaultProbeWindowsAcl(runnerInvocation: string[], timeoutMs: number): boolean {
  const program = runnerInvocation[0]
  if (program === undefined) return false
  const probe = spawnSync(program, [
    ...runnerInvocation.slice(1),
    '--workspace', tmpdir(), '--temp', tmpdir(), '--mode', 'read-only',
    '--', 'cmd', '/c', 'exit', '0',
  ], {
    timeout: timeoutMs,
    stdio: 'ignore',
  })
  return probe.status === 0
}

/** Test hook: inject probe verdicts / a fake launcher / a platform without real runners. */
export interface SandboxInternals {
  /** Replaces `process.platform` for chain selection (exercise any platform's chain from any host). */
  platform?: string
  /** Replaces the platform's chain wholesale (walk mechanics — e.g. probing a rung the product chains only reach unprobed). */
  chain?: readonly SelectedRunner['runner'][]
  /** Replaces the functional `bwrap` probe (the Linux chain's first rung). */
  probeBwrap?: () => boolean
  /** Replaces the functional Landlock launcher probe (the Linux chain's second rung). */
  probeLandlock?: (launcher: string) => SandboxEnforcement | 'unusable'
  /** Replaces the functional Seatbelt probe (the darwin chain's sole rung — only consulted if that chain ever grows). */
  probeSeatbelt?: (seatbeltExec: string) => boolean
  /** Replaces the resolved `landlock-run` launcher path (a fake launcher script). */
  landlockLauncher?: string
  /** Replaces the `sandbox-exec` executable the probe and wraps invoke (a fake script). */
  seatbeltExec?: string
  /** Replaces the resolved windows-acl runner argv prefix (a fake runner). */
  windowsAclRunnerArgs?: string[]
  /** Replaces the resolved windows-acl runner built entry path (a fake lib/runner.js location). */
  windowsAclRunnerEntry?: string
  /** Replaces the functional windows-acl probe (the win32 chain's sole rung — only consulted if that chain ever grows). */
  probeWindowsAcl?: () => boolean
  /** Replaces the private-temp-directory removal at provider dispose (a throwing fake exercises the cleanup-failure path). */
  rmTempDir?: (path: string) => void
}

/** The chain's verdict: which runner confines, and how completely it enforces. */
type SelectedRunner = { runner: 'bwrap' | 'landlock' | 'seatbelt' | 'windows-acl'; enforcement: SandboxEnforcement }

/** One live session/workspace pair's private temp directory and capability. */
interface AclTempCapability {
  dir: string
  writeSid: string
  grant: AclWriteGrant
}

/**
 * The runner chain per platform — selection is BY PLATFORM first, probes
 * second: a platform's chain is probed in preference order only when it has
 * MORE than one candidate (probing arbitrates; it does not re-validate a
 * choice that has no alternative). A platform with no chain fails closed at
 * `confine()`. Linux prefers `bwrap` (its mount profile is closest to the
 * mode vocabulary) over the Landlock launcher; darwin has exactly one
 * candidate, selected without any probe.
 */
const PLATFORM_CHAINS: Record<string, readonly SelectedRunner['runner'][]> = {
  linux: ['bwrap', 'landlock'],
  darwin: ['seatbelt'],
  // The Windows restricted-token runner (@cortex/sandbox-windows-acl):
  // a sole candidate, selected without a probe — its execution-time refusal
  // fails closed through its stderr signature (windows-acl-run:) and exit 127.
  win32: ['windows-acl'],
}

/**
 * Enforcement completeness a rung claims when selected WITHOUT a probe (a
 * chain of one). `bwrap` and Seatbelt govern every promised file effect by
 * construction, so the claim is a profile fact; `landlock` is listed for the
 * table's totality but is unreachable without a probe (the Linux chain has
 * two rungs, so it is only ever selected through its probe, whose report is
 * what distinguishes full from per-ABI-partial — and the launcher additionally
 * self-reports partial enforcement on stderr at every confined run).
 */
const STATIC_ENFORCEMENT: Record<SelectedRunner['runner'], SandboxEnforcement> = {
  bwrap: 'full',
  landlock: 'full',
  seatbelt: 'full',
  // Everyone stays in both restricting lists for process initialization, but
  // the Low label denies the write authority it used to confer. NTFS hard
  // links still alias a granted workspace file to a path outside it, reads
  // stay unconfined, and an AppContainer-ACL'd tree is unreadable to the
  // child: the backend enforces the remaining ACL-addressable surface but
  // must not advertise the absolute promise.
  'windows-acl': 'partial',
}

/**
 * A probe bound must be a positive finite number: Node treats
 * `spawnSync({ timeout: 0 })` as NO timeout, so an unvalidated 0 would
 * silently mean "unbounded" — the opposite of what the field promises.
 */
function assertPositiveFinite(name: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`sandbox-local: ${name} must be a positive finite number`)
  }
}

/**
 * The denial dialect each runner's kernel speaks — the case-insensitive stderr substrings a
 * denied file effect produces under it, carried on every wrap (the seam's
 * `ConfinedArgv.denialSignatures`).
 */
const DENIAL_SIGNATURES = {
  bwrap: ['read-only file system'],
  landlock: ['permission denied'],
  seatbelt: ['operation not permitted'],
  // pwsh/.NET: "Access to the path '...' is denied."; cmd: "Access is denied.";
  // Node EACCES: "permission denied"; EPERM: "operation not permitted".
  'windows-acl': ['access is denied', 'access to the path', 'permission denied', 'operation not permitted'],
  runnerCommand: ['read-only file system', 'permission denied'],
} as const satisfies Record<SelectedRunner['runner'] | 'runnerCommand', readonly string[]>

/** The windows-acl runner's documented failure exit (its own RUNNER_FAILURE_EXIT contract, distinct from Landlock's 125). */
const WINDOWS_ACL_RUNNER_FAILURE_EXIT = 127

/** Whether the comparable path `path` equals the comparable path `base` or lies below it. */
function comparablyWithin(path: string, base: string): boolean {
  if (path === base) return true
  return path.startsWith(base.endsWith(sep) ? base : `${base}${sep}`)
}

/**
 * Whether the wraps and the fence, which hold `listed` (the guard entries of
 * the roots of the policy), hold `entry` (a guard entry derived for one
 * repository) at least as strictly: a listed tree at or above its path, a
 * listed file at its path for a file or an anchor, a listed anchor at its
 * path for an anchor.
 */
function guardEntryListed(entry: GitGuardEntry, listed: readonly GitGuardEntry[]): boolean {
  const path = gitGuardComparablePath(entry.path)
  return listed.some((other) => {
    const held = gitGuardComparablePath(other.path)
    if (other.kind === 'tree') return comparablyWithin(path, held)
    if (held !== path) return false
    return other.kind === 'file' ? entry.kind !== 'tree' : entry.kind === 'anchor'
  })
}

/**
 * Most applies of the repository-metadata guard one windows-acl
 * `guardRepositoryMetadata` makes while the derived entries keep changing
 * (a child replacing guarded files as they are read); then it answers partial.
 */
const ACL_GUARD_APPLIES = 4

/**
 * Runner-owned fatal diagnostics. Landlock has a versioned exit-125 plus
 * fatal-line launcher-failure contract. Bubblewrap's current fatal paths exit
 * 1 but its public contract does not reserve that status, while sandbox-exec
 * publishes no launcher-failure status; those backends remain signature-only.
 * The windows-acl runner prints `windows-acl-run: <detail>` on every
 * runner-side failure and exits 127 — the rule is exit-gated on that status
 * so a confined command that merely PRINTS the signature (or a runner
 * cleanup failure reported on a non-zero child exit) is never misclassified
 * as "the command did not run". Keep the Landlock tuple aligned with the
 * assembled snapshot fixture at
 * `packages/test-support/session-snapshot/tests/fixtures/partial-landlock-sandbox.ts`.
 */
const RUNNER_FAILURE_RULES = {
  bwrap: [{ fatalSignatures: ['bwrap: '] }],
  landlock: [{
    allowedExitCodes: [LAUNCHER_FAILURE_EXIT],
    fatalSignatures: [`${LAUNCHER_BIN}: `],
    informationalLines: [`${LAUNCHER_BIN}: partial enforcement (older Landlock ABI)`],
  }],
  seatbelt: [{ fatalSignatures: ['sandbox-exec: '] }],
  'windows-acl': [{ allowedExitCodes: [WINDOWS_ACL_RUNNER_FAILURE_EXIT], fatalSignatures: ['windows-acl-run: '] }],
} as const satisfies Record<SelectedRunner['runner'], readonly RunnerFailureRule[]>

/**
 * Local process-sandbox provider. Registers as `ctx.sandbox`. Caches the
 * chain verdict and, on the windows-acl rung, the write grants
 * ({@link AclWriteGrant}: the standing workspace-root grant per workspace
 * and the revocable private-temp grant per live session/workspace pair, the
 * latter revoked on provider dispose); the one-time probes spawn nothing
 * else.
 */
export class LocalSandboxProvider extends SandboxProvider {
  // Inline schema call: the config catalog walks `static Config` statically.
  static Config: z<Config> = z.object({
    runnerCommand: z.array(z.string()).default([]),
    runnerFailureSignatures: z.array(z.string()).default([]),
    probeTimeoutMs: z.natural().default(5_000),
  })

  /** Test hook (mirrors the bash executors' `internals`). */
  internals: SandboxInternals = {}

  private readonly runnerCommand: string[] | undefined
  private readonly configuredRunnerFailureSignatures: string[]
  private readonly probeTimeoutMs: number
  /** Cached chain verdict; undefined until the first confined wrap needs it. */
  private selectedRunner: SelectedRunner | 'unavailable' | undefined
  /**
   * Server-lifetime write grants (windows-acl rung): the STANDING
   * workspace-root grant per workspace (its ACE is the cross-session reuse
   * cache and outlives the provider — never revoked) and the REVOCABLE
   * private-temp grant per live session/workspace pair (revoked on provider
   * dispose).
   */
  private readonly workspaceGrants = new Map<string, AclWriteGrant>()
  private readonly tempCapabilities = new Map<string, AclTempCapability>()

  constructor(ctx: Context, config: Config) {
    super(ctx)
    // The schema (static Config) defaults every field — the casts record
    // those runtime facts. An empty runnerCommand means "not configured":
    // use the platform chain.
    const runner = config.runnerCommand as string[]
    const runnerFailureSignatures = config.runnerFailureSignatures as string[]
    if (runner.length === 0 && runnerFailureSignatures.length > 0) {
      throw new Error('sandbox-local: runnerFailureSignatures requires runnerCommand')
    }
    if (runner.length > 0 && runnerFailureSignatures.length === 0) {
      throw new Error('sandbox-local: runnerCommand requires at least one runnerFailureSignatures entry')
    }
    if (runnerFailureSignatures.some(signature => signature.trim().length === 0 || /[\r\n]/u.test(signature))) {
      throw new Error('sandbox-local: runnerFailureSignatures entries must be non-empty single-line strings')
    }
    this.runnerCommand = runner.length > 0 ? runner : undefined
    this.configuredRunnerFailureSignatures = runnerFailureSignatures
    this.probeTimeoutMs = config.probeTimeoutMs as number
    assertPositiveFinite('probeTimeoutMs', this.probeTimeoutMs)
    // An operator-supplied runner does not use the ACL backend. The registry
    // remains optional and may be mounted after this provider.
    /* v8 ignore next 3 -- Windows-only registration; the Linux coverage lane cannot take this branch */
    if (process.platform === 'win32' && this.runnerCommand === undefined) {
      ctx.inject(['skills'], (skillsCtx) => { registerAclDiagnosisSkill(skillsCtx) })
    }
    // The temp grants are revoked with the provider: a clean server
    // shutdown leaves no temp ACEs behind (workspace ACEs stand by design —
    // the reuse cache; an unclean shutdown leaves them for the next
    // provision's exact-ACE skip).
    ctx.effect(() => () => {
      this.revokeAclGrants()
    })
  }

  /**
   * Wrap `argv` in the selected runner's invocation for `policy` — the configured
   * `runnerCommand` when present (the operator's assertion, no probe), else the platform
   * chain's runner speaking its own profile dialect.
   *
   * @param argv - the exact argv the caller is about to spawn.
   * @param policy - the file-effect policy this execution runs under.
   * @param signal - cancellation before policy resolution or grant creation.
   * @returns the wrapped argv plus the selected backend's enforcement completeness, denial
   *   signatures, and structured runner-failure rules; throws the fail-closed
   *   `SANDBOX_UNAVAILABLE` error when the platform has no usable runner.
   * @throws {SandboxInvalidRootError} A per-call read-only path of a workspace-write
   *   policy is relative or is a writable root itself. An operator runner and the
   *   bwrap, Landlock and Seatbelt rungs check it against the workspace root and
   *   every extra writable root (which they validate anyway); the windows-acl
   *   rung checks it against the workspace root only and never inspects extra
   *   roots (its process confinement does not grant them).
   */
  async confine(argv: readonly string[], policy: SandboxPolicy, signal?: AbortSignal): Promise<ConfinedArgv> {
    signal?.throwIfAborted()
    policy = { ...policy, workspaceRoot: canonicalPath(policy.workspaceRoot) }
    if (this.runnerCommand !== undefined) {
      // An invalid per-call read-only path (relative, or a writable root
      // itself) stops the call before the wrap is built.
      if (policy.mode === 'workspace-write') assertReadOnlyPaths(workspaceWritableRoots(policy), policy.readOnlyPaths)
      return Promise.resolve<ConfinedArgv>({
        argv: [...this.runnerCommand, ...bwrapProfileArgs(policy), '--', ...argv],
        // The operator asserts full enforcement of the bwrap profile, whose
        // repository-metadata guard holds existing file objects only.
        enforcement: policy.mode === 'workspace-write' && !gitGuardHeldByObjects(workspaceWritableRoots(policy), policy.readOnlyPaths) ? 'partial' : 'full',
        denialSignatures: DENIAL_SIGNATURES.runnerCommand,
        runnerFailureRules: [{ fatalSignatures: this.configuredRunnerFailureSignatures }],
      })
    }
    const selected = this.selectRunner(policy.mode)
    // The same stop on the chain, also on a rung that never derives the guard
    // entries for this wrap (Landlock, an already partial rung). bwrap,
    // Landlock and Seatbelt validate every extra writable root for their
    // profile anyway. The windows-acl rung must not: only harness file tools
    // honour extra roots there, so a missing or linked extra directory may
    // not stop a confined command. It checks against the workspace root alone
    // (the root its entries are derived for), before any grant is created.
    if (policy.mode === 'workspace-write') {
      assertReadOnlyPaths(selected.runner === 'windows-acl' ? [policy.workspaceRoot] : workspaceWritableRoots(policy), policy.readOnlyPaths)
    }
    const runnerArgv = this.runnerArgv(selected.runner, policy)
    return Promise.resolve<ConfinedArgv>({
      argv: [...runnerArgv, '--', ...argv],
      // Already partial (windows-acl, an older Landlock ABI): no scan needed.
      enforcement: selected.enforcement === 'full' && policy.mode === 'workspace-write' && this.guardLeavesGaps(selected.runner, policy, policy.readOnlyPaths)
        ? 'partial'
        : selected.enforcement,
      denialSignatures: DENIAL_SIGNATURES[selected.runner],
      runnerFailureRules: RUNNER_FAILURE_RULES[selected.runner],
    })
  }

  /**
   * Re-establish the repository-metadata guard before a host git run (see
   * the seam's contract). bwrap and Seatbelt (and a bwrap-compatible
   * `runnerCommand`) express the guard in every wrap, so there is nothing to
   * redo. The windows-acl rung re-applies the standing deny ACEs and Medium
   * labels to the workspace's guard paths (a repository may have appeared
   * since the last confined call), derives them again from what is now held
   * until nothing new appears (`partial` if it keeps changing), and refuses a
   * guarded file or git folder that a process holds open for writing or
   * deleting.
   * Seatbelt matches names, so it holds every entry (`full`). bwrap and
   * windows-acl protect existing file objects: `full` only when the entries
   * have no gaps (`gitGuardGaps`: a missing name outside every guarded git
   * folder, such as a new `commondir` in a root that is itself a git folder or
   * a missing include target, a linked `.git`, or a linked folder on the way
   * to an entry), else `partial`. A root without a repository always has such
   * a gap (nothing there can refuse a new root-level `.git` or `HEAD`), so
   * these two answer `partial` for it. Landlock cannot carve the guard out of
   * a writable root, so it reports `partial` for every workspace-write
   * policy. `read-only` is `full` (children write nothing);
   * `danger-full-access` is `partial` (unconfined children can rewrite
   * anything). The policy's `readOnlyPaths` play no part in this answer: it
   * is about repository metadata only. Every git index is read again for
   * this answer (`freshIndex`), never taken from the remembered one.
   *
   * With a `repositoryRoot` other than the workspace root (a repository above
   * the workspace inside an extra writable root, the monorepo layout) the
   * answer is about that repository alone, see `guardOtherRepository`: the
   * windows-acl rung answers `full` when no entry of it lies inside the
   * workspace root (confined commands cannot write outside it, and the fence
   * holds the file tools by name), bwrap by the gaps of that repository's
   * entries, Seatbelt `full`, Landlock `partial`; every rung answers
   * `partial` when the wraps and the fence do not hold that repository (its
   * root is inside a writable root without being one).
   * @param policy - the policy children of this workspace run under (any mode).
   * @param signal - cancellation before the guard is applied.
   * @param repositoryRoot - the work tree root of the repository the host will run git in, when it is not the workspace root.
   * @returns whether children under `policy` are kept out of the repository metadata.
   * @throws {SandboxUnavailableError} No backend is usable for a confined mode.
   * @throws {SandboxPreparationError} The Windows guard could not be applied or a guarded path is held open for writing.
   * @throws {SandboxInvalidRootError} With a `repositoryRoot`: an extra writable root of the policy cannot be used.
   */
  override async guardRepositoryMetadata(
    policy: SandboxExecutionPolicy,
    signal?: AbortSignal,
    repositoryRoot?: string,
  ): Promise<SandboxEnforcement> {
    signal?.throwIfAborted()
    if (policy.mode === 'read-only') return 'full'
    if (policy.mode === 'danger-full-access') return 'partial'
    const confined: SandboxPolicy = { ...policy, mode: policy.mode, workspaceRoot: canonicalPath(policy.workspaceRoot) }
    if (repositoryRoot !== undefined) {
      const asked = canonicalPath(repositoryRoot)
      if (gitGuardComparablePath(asked) !== gitGuardComparablePath(confined.workspaceRoot)) {
        return this.guardOtherRepository(confined, asked)
      }
    }
    if (this.runnerCommand !== undefined) return gitGuardHeldByObjects(workspaceWritableRoots(confined), [], true) ? 'full' : 'partial'
    const selected = this.selectRunner(confined.mode)
    if (selected.runner === 'windows-acl') return this.holdAclRepository(confined.workspaceRoot)
    return this.guardLeavesGaps(selected.runner, confined, [], true) ? 'partial' : 'full'
  }

  /**
   * `guardRepositoryMetadata` for a repository whose work tree root is not
   * the workspace root. Its guard entries are derived for that root alone
   * (`gitGuardEntries([repositoryRoot])`: its git folder, settings, pointer
   * and include targets, `.gitmodules`, registered checkouts and the anchors
   * on the way), so the names that would make the workspace root or another
   * extra root a repository of its own do not count against it. Of these,
   * only the entries inside a workspace-owned writable root matter: nothing
   * under `policy` can write the others.
   *
   * Each such entry must be one the wraps and the fence hold, which derive
   * their entries from the policy's own roots: an entry they do not list
   * (a repository root that lies inside a writable root without being one, a
   * checkout it registers inside the workspace while the repository itself
   * is outside every root) is writable, so the answer is `partial`. Then, by
   * rung: Landlock `partial` when any entry is reachable at all; Seatbelt
   * `full` (names); bwrap and an operator runner `full` without gaps among
   * the reachable entries; windows-acl applies the deny entries to the
   * reachable entries inside the workspace root (the only root its process
   * confinement grants), settles them like the entries of the workspace
   * root itself, and answers by their gaps: none inside the workspace root
   * is `full`.
   * @param policy - the canonical workspace-write policy.
   * @param repositoryRoot - the canonical work tree root asked about.
   * @returns `full` when nothing under `policy` can write the metadata of that repository.
   */
  private guardOtherRepository(policy: SandboxPolicy, repositoryRoot: string): SandboxEnforcement {
    const roots = workspaceWritableRoots(policy)
    const below = (path: string, bases: readonly string[]): boolean => {
      const comparable = gitGuardComparablePath(path)
      return bases.some(base => comparablyWithin(comparable, gitGuardComparablePath(base)))
    }
    const reachable = (): GitGuardEntry[] => gitGuardEntries([repositoryRoot], [], { freshIndex: true })
      .filter(entry => below(entry.path, roots))
    const held = (entries: readonly GitGuardEntry[]): boolean => {
      if (entries.length === 0) return true
      const listed = gitGuardEntries(roots, [], { freshIndex: true })
      return entries.every(entry => guardEntryListed(entry, listed))
    }
    const runner = this.runnerCommand !== undefined ? 'bwrap' : this.selectRunner(policy.mode).runner
    switch (runner) {
      case 'landlock': return reachable().length === 0 ? 'full' : 'partial'
      case 'seatbelt': return held(reachable()) ? 'full' : 'partial'
      case 'bwrap': {
        const entries = reachable()
        return held(entries) && gitGuardGaps(entries).length === 0 ? 'full' : 'partial'
      }
      case 'windows-acl': {
        const inWorkspace = (): GitGuardEntry[] => reachable().filter(entry => below(entry.path, [policy.workspaceRoot]))
        if (this.holdAclRepository(policy.workspaceRoot, inWorkspace) !== 'full') return 'partial'
        return held(reachable()) ? 'full' : 'partial'
      }
      default: return assertNever(runner)
    }
  }

  /**
   * The windows-acl half of `guardRepositoryMetadata`: apply the guard, then
   * derive the entries again from what is now held, until a derivation names
   * nothing that was not applied. The derivation reads files a child could
   * still replace until the deny entries land (a `.gitmodules` that registers
   * another checkout, a settings file that includes another file): the ACL
   * is set by path, so it holds the replacement, and the next derivation
   * reads that held file and guards what it names. Stable after the first
   * apply unless a child raced it; still changing after
   * {@link ACL_GUARD_APPLIES} applies is `partial`.
   * @param workspaceRoot - the canonical workspace root.
   * @param derive - the entries to hold, all inside the workspace root (by default the entries of the workspace root, read fresh).
   * @returns `full` when the settled entries have no gaps, else `partial`.
   */
  private holdAclRepository(
    workspaceRoot: string,
    derive: () => GitGuardEntry[] = () => gitGuardEntries([workspaceRoot], [], { freshIndex: true }),
  ): SandboxEnforcement {
    const applied = new Set<string>()
    const keyOf = (entry: GitGuardEntry): string => `${entry.kind} ${gitGuardComparablePath(entry.path)}`
    for (let round = 0; round <= ACL_GUARD_APPLIES; round++) {
      const entries = derive()
      const material = entries.filter(entry => entry.exists && !entry.link)
      if (round > 0 && material.every(entry => applied.has(keyOf(entry)))) return gitGuardGaps(entries).length === 0 ? 'full' : 'partial'
      if (round === ACL_GUARD_APPLIES) break
      this.guardAclRepository(workspaceRoot, true, [], material)
      for (const entry of material) applied.add(keyOf(entry))
    }
    return 'partial'
  }

  /**
   * Whether a workspace-write wrap by `runner` leaves some repository-metadata
   * guard entry (or one of `readOnlyPaths`, when given) writable: Landlock any
   * entry at all (it cannot carve paths out of a granted root), bwrap the
   * gaps of the workspace-owned roots, windows-acl the gaps of the workspace
   * root (its process confinement grants only that root), Seatbelt none (it
   * matches names). `freshIndex` is set for the host pre-run answer.
   */
  private guardLeavesGaps(runner: SelectedRunner['runner'], policy: SandboxPolicy, readOnlyPaths: readonly string[] = [], freshIndex = false): boolean {
    switch (runner) {
      case 'bwrap': return !gitGuardHeldByObjects(workspaceWritableRoots(policy), readOnlyPaths, freshIndex)
      case 'landlock': return gitGuardEntries(workspaceWritableRoots(policy), readOnlyPaths, { freshIndex }).length > 0
      case 'seatbelt': return false
      case 'windows-acl': return !gitGuardHeldByObjects([policy.workspaceRoot], readOnlyPaths, freshIndex)
      default: return assertNever(runner)
    }
  }

  /**
   * Apply the repository-metadata guard to the workspace root's git paths
   * under the workspace write SID (process confinement on Windows grants only
   * the workspace root, so extra roots need none). Uses the standing
   * workspace grant when this provider holds one, else a transient SID
   * handle for this one apply. Fail-closed: any failure throws
   * `SANDBOX_PREPARATION_FAILED` and the caller does not run.
   * @param workspaceRoot - the canonical workspace root.
   * @param probeWriters - also refuse a guarded path held open for writing or deleting.
   * @param readOnlyPaths - the policy's per-call read-only paths, guarded the same way (a confined call only).
   * @param entries - the existing, non-link entries to apply, when the caller derived them already.
   */
  private guardAclRepository(
    workspaceRoot: string,
    probeWriters: boolean,
    readOnlyPaths: readonly string[] = [],
    // Unreadable paths simply guard nothing more; only an invalid read-only
    // path throws (SANDBOX_INVALID_ROOT), before anything is changed.
    entries: readonly GitGuardEntry[] = materialGitGuards([workspaceRoot], readOnlyPaths),
  ): void {
    if (entries.length === 0) return
    const standing = this.workspaceGrants.get(workspaceRoot)
    let grant: AclWriteGrant
    try {
      grant = standing ?? AclWriteGrant.create(workspaceWriteSid(workspaceRoot))
    } catch (error) {
      throw aclPreparationFailure('repository metadata guard', error)
    }
    try {
      grant.guard(entries, probeWriters ? { probeWriters, probeFiles: gitGuardProbeFiles(entries) } : {})
    } catch (error) {
      if (standing === undefined) {
        try {
          grant.dispose()
        } catch (cleanupError) {
          throw aclPreparationFailure('repository metadata guard', error, [cleanupError])
        }
      }
      throw aclPreparationFailure('repository metadata guard', error)
    }
    if (standing === undefined) {
      try {
        grant.dispose()
      } catch (error) {
        throw aclPreparationFailure('repository metadata guard cleanup', error)
      }
    }
  }

  /** The selected rung's runner invocation (program + profile arguments) for one policy. */
  private runnerArgv(runner: SelectedRunner['runner'], policy: SandboxPolicy): string[] {
    switch (runner) {
      case 'bwrap': return ['bwrap', ...bwrapProfileArgs(policy)]
      case 'landlock': return [this.landlockLauncher(), ...landlockProfileArgs(policy)]
      case 'seatbelt': return [this.seatbeltExec(), ...seatbeltProfileArgs(policy)]
      case 'windows-acl': return this.windowsAclRunnerArgv(policy)
      default: return assertNever(runner)
    }
  }

  /**
   * The windows-acl runner argv for one policy. With a calling session (the
   * policy's `sessionId`) under workspace-write, the grants are materialized
   * once per provider lifetime — the standing workspace-root grant per
   * workspace and a revocable, RANDOM private-temp capability per live
   * session/workspace pair. The runner receives `--write-sid` plus
   * `--temp-write-sid` and grants nothing itself. Agentless workspace-write
   * calls pass the ambient temp ROOT and no SID flags: the runner creates and
   * removes a random private child directory for that one invocation.
   * Additional directory grants apply only to harness filesystem operations
   * on Windows; process confinement keeps the workspace and private temp grants.
   * @param policy - the resolved per-call policy.
   * @returns the runner invocation.
   */
  private windowsAclRunnerArgv(policy: SandboxPolicy): string[] {
    const sessionId = policy.sessionId
    if (sessionId === undefined || policy.mode === 'read-only') {
      // Agentless workspace-write: the runner owns the DACLs for this one
      // invocation, so it also applies the repository-metadata guard.
      const guards = policy.mode === 'workspace-write' ? this.aclGuardFlags(policy.workspaceRoot, policy.readOnlyPaths) : []
      return [
        ...this.windowsAclRunnerInvocation(),
        '--workspace', policy.workspaceRoot,
        '--temp', tmpdir(),
        '--mode', policy.mode,
        ...guards,
      ]
    }
    const temp = this.materializeAclGrant(sessionId, policy.workspaceRoot)
    // Every call: a repository may have appeared, or a host process may have
    // replaced a guarded file outside the git folders, since the last one.
    this.guardAclRepository(policy.workspaceRoot, false, policy.readOnlyPaths)
    return [
      ...this.windowsAclRunnerInvocation(),
      '--workspace', policy.workspaceRoot,
      '--temp', temp.dir,
      '--mode', policy.mode,
      '--write-sid', workspaceWriteSid(policy.workspaceRoot),
      '--temp-write-sid', temp.writeSid,
    ]
  }

  /** The runner's `--guard-*` flags for the workspace root's existing guard paths and read-only paths (agentless workspace-write). */
  private aclGuardFlags(workspaceRoot: string, readOnlyPaths: readonly string[] = []): string[] {
    return materialGitGuards([workspaceRoot], readOnlyPaths).flatMap(entry => [`--guard-${entry.kind}`, entry.path])
  }

  /**
   * Materialize one workspace-write policy's ACEs once per provider
   * lifetime. The workspace SID and standing root grant are shared by the
   * workspace. The temp directory is random and carries a distinct SID, so
   * another session on the same workspace cannot use the shared workspace
   * SID to enter it. A fresh provider always chooses a new path; crash
   * residue therefore cannot collide with or authorize a resumed session.
   * Fail-closed: a half-materialized temp grant is revoked and its directory
   * removed before the error propagates. A temp root inside the workspace
   * throws `SandboxPreparationError` `SANDBOX_INVALID_TEMP_ROOT` before any ACL
   * change; any other failure throws `SANDBOX_PREPARATION_FAILED` with the
   * platform error as `cause`.
   * @param sessionId - the policy's calling-session identity.
   * @param workspaceRoot - the resolved policy root.
   * @returns the pair's private temp directory and write capability.
   */
  private materializeAclGrant(sessionId: SessionId, workspaceRoot: string): AclTempCapability {
    let tempInsideWorkspace: boolean
    try {
      tempInsideWorkspace = isTempRootInsideWorkspace(workspaceRoot, tmpdir())
    } catch (error) {
      throw aclPreparationFailure('workspace and temp directory resolution', error)
    }
    if (tempInsideWorkspace) {
      throw new SandboxPreparationError(
        `sandbox-local: windows-acl temp root must be outside the workspace: workspace=${workspaceRoot}; temp=${tmpdir()}. `
        + 'A private temp directory there would inherit the workspace grant, so the command did not run. '
        + 'Set TEMP and TMP to a directory outside the workspace, or open a workspace that does not contain the temp directory.',
        'SANDBOX_INVALID_TEMP_ROOT',
      )
    }
    const writeSid = workspaceWriteSid(workspaceRoot)
    if (!this.workspaceGrants.has(workspaceRoot)) {
      let grant: AclWriteGrant
      try {
        grant = AclWriteGrant.create(writeSid)
      } catch (error) {
        throw aclPreparationFailure('workspace grant', error)
      }
      try {
        grant.add(workspaceRoot, true)
      } catch (error) {
        // Free the SID; a standing ACE (if the apply succeeded before a
        // post-apply throw) is the intended end state, not an error
        // artifact — nothing to revoke.
        try {
          grant.dispose()
        } catch (cleanupError) {
          throw aclPreparationFailure('workspace grant', error, [cleanupError])
        }
        throw aclPreparationFailure('workspace grant', error)
      }
      this.workspaceGrants.set(workspaceRoot, grant)
    }
    const key = JSON.stringify([String(sessionId), workspaceRoot])
    const existing = this.tempCapabilities.get(key)
    if (existing !== undefined) return existing
    let tempDir: string
    try {
      tempDir = mkdtempSync(join(tmpdir(), 'cortex-'))
    } catch (error) {
      throw aclPreparationFailure('private temp directory creation', error)
    }
    const tempSid = tempWriteSid(tempDir)
    let grant: AclWriteGrant | undefined
    try {
      grant = AclWriteGrant.create(tempSid)
      grant.add(tempDir)
    } catch (error) {
      const cleanupFailures: unknown[] = []
      if (grant !== undefined) {
        try {
          grant.dispose()
        } catch (cleanupError) {
          cleanupFailures.push(cleanupError)
        }
      }
      try {
        this.removeTempDir(tempDir)
      } catch (cleanupError) {
        cleanupFailures.push(cleanupError)
      }
      throw aclPreparationFailure('temp grant materialization', error, cleanupFailures)
    }
    const capability = { dir: tempDir, writeSid: tempSid, grant }
    this.tempCapabilities.set(key, capability)
    return capability
  }

  /**
   * Dispose every write grant (provider dispose): the revocable temp ACEs
   * are revoked, the private temp directories this provider created are
   * removed, and every SID allocation is freed; the standing workspace ACEs
   * stay (the reuse cache). Cleanup failures are reported, not thrown:
   * cordis teardown must not be aborted by grant cleanup. A crash skips all
   * of it, but a new provider never reuses the residue's random path or SID;
   * OS temp hygiene (or manual removal) eventually reclaims it.
   */
  private revokeAclGrants(): void {
    if (this.workspaceGrants.size === 0 && this.tempCapabilities.size === 0) return
    const failures: unknown[] = []
    for (const grant of [...this.workspaceGrants.values(), ...[...this.tempCapabilities.values()].map(capability => capability.grant)]) {
      try {
        grant.dispose()
      } catch (error) {
        failures.push(error)
      }
    }
    for (const { dir } of this.tempCapabilities.values()) {
      try {
        this.removeTempDir(dir)
      } catch (error) {
        failures.push(error)
      }
    }
    this.workspaceGrants.clear()
    this.tempCapabilities.clear()
    if (failures.length > 0) {
      this.ctx.logger.warn(`sandbox-local: windows-acl grant cleanup completed with ${failures.length} failure(s)`)
      for (const error of failures) this.ctx.logger.warn(error)
    }
  }

  /** Remove one provider-owned private temp directory (injectable for cleanup tests). */
  private removeTempDir(dir: string): void {
    const remove = this.internals.rmTempDir ?? ((path: string) => { rmSync(path, { recursive: true, force: true }) })
    remove(dir)
  }

  /**
   * Resolve which runner confines commands, once, for the provider's
   * lifetime: this platform's chain ({@link PLATFORM_CHAINS}), its sole
   * candidate selected directly, multiple candidates arbitrated by
   * functional probes in chain order. Fail closed when the platform has no
   * chain or no candidate passes — the command never runs.
   */
  private selectRunner(mode: ConfinedSandboxMode): SelectedRunner {
    this.selectedRunner ??= this.chainVerdict()
    if (this.selectedRunner === 'unavailable') throw new SandboxUnavailableError(mode)
    return this.selectedRunner
  }

  /** Walk this platform's chain: sole candidate unprobed, several probed in order, none usable → unavailable. */
  private chainVerdict(): SelectedRunner | 'unavailable' {
    const chain = this.internals.chain ?? PLATFORM_CHAINS[this.internals.platform ?? process.platform] ?? []
    const [first, ...rest] = chain
    if (first === undefined) return 'unavailable'
    // A sole candidate needs no arbitration; its execution-time refusal still fails closed.
    if (rest.length === 0) return { runner: first, enforcement: STATIC_ENFORCEMENT[first] }
    for (const runner of chain) {
      const enforcement = this.probeRunner(runner)
      if (enforcement !== 'unusable') return { runner, enforcement }
    }
    return 'unavailable'
  }

  /** One rung's functional probe (each at most once, via the chain walk). */
  private probeRunner(runner: SelectedRunner['runner']): SandboxEnforcement | 'unusable' {
    // bwrap's mount profile and Seatbelt's deny-file-write* profile govern
    // every promised file effect by construction, so their passing probes
    // are always full enforcement; the Landlock launcher's probe report
    // distinguishes full from per-ABI-partial, while windows-acl is always
    // partial for its documented hard-link, unconfined-read, and
    // AppContainer-ACL boundaries.
    switch (runner) {
      case 'bwrap': {
        const probe = this.internals.probeBwrap ?? (() => defaultProbeBwrap(this.probeTimeoutMs))
        return probe() ? 'full' : 'unusable'
      }
      case 'landlock': {
        const probe = this.internals.probeLandlock ?? (launcher => defaultProbeLandlock(launcher, { timeoutMs: this.probeTimeoutMs }))
        return probe(this.landlockLauncher())
      }
      case 'seatbelt': {
        const probe = this.internals.probeSeatbelt ?? (exec => defaultProbeSeatbelt(exec, this.probeTimeoutMs))
        return probe(this.seatbeltExec()) ? 'full' : 'unusable'
      }
      case 'windows-acl': {
        const probe = this.internals.probeWindowsAcl
          ?? (() => defaultProbeWindowsAcl(this.windowsAclRunnerInvocation(), this.probeTimeoutMs))
        return probe() ? 'partial' : 'unusable'
      }
      default: return assertNever(runner)
    }
  }

  /** The Landlock launcher to probe and exec (test hook over the resolved one). */
  private landlockLauncher(): string {
    return this.internals.landlockLauncher ?? landlockLauncherPath()
  }

  /** The `sandbox-exec` executable to probe and exec (test hook over the system one). */
  private seatbeltExec(): string {
    return this.internals.seatbeltExec ?? 'sandbox-exec'
  }

  /**
   * The windows-acl runner argv prefix: the built lib/runner.js entry when
   * present (production), else the package source through tsx (development).
   * Pin the source loader and TypeScript paths to this installation, independently
   * of target cwd or environment overrides.
   * The prefix stays `[node, runner, ...]` — a future native-exe runner keeps
   * the same argv contract and only swaps these entries.
   */
  private windowsAclRunnerInvocation(): string[] {
    const override = this.internals.windowsAclRunnerArgs
    if (override !== undefined) return override
    const builtEntry = this.internals.windowsAclRunnerEntry ?? fileURLToPath(import.meta.resolve('@cortex/sandbox-windows-acl/runner'))
    if (existsSync(builtEntry)) return [process.execPath, builtEntry]
    const sourceEntry = fileURLToPath(import.meta.resolve('@cortex/sandbox-windows-acl/src/runner.ts'))
    const sourceConfig = fileURLToPath(new URL('../../../../tsconfig.base.json', import.meta.url))
    const registration = `import { register } from ${JSON.stringify(import.meta.resolve('tsx/esm/api'))}; register({ tsconfig: ${JSON.stringify(sourceConfig)} });`
    return [process.execPath, '--import', `data:text/javascript,${encodeURIComponent(registration)}`, sourceEntry]
  }
}

export default LocalSandboxProvider
