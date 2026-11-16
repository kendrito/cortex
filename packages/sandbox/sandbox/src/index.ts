/**
 * Service Definition for the same-world process-confinement capability seam: wrap exact subprocess argv under a
 * host-path file policy. Containers, microVMs, and remote execution replace the
 * surrounding capability seam instead; this service shares the host kernel and filesystem.
 * @module @cortex/sandbox
 */

import { Context, Service } from '@cortex/cordis'
import { HarnessError } from '@cortex/llm'
import type { SessionId } from '@cortex/session'

export {
  ESCALATION_TARGETS,
  SANDBOX_ESCALATION_ERROR_CODES,
  SandboxEscalationError,
  WIDER_MODES,
  approveEscalation,
  escalationHintMarker,
  repositoryGuardNotice,
  sandboxDenialMarker,
  sandboxPermissionsDescription,
  validateEscalationArgs,
} from './escalation.ts'
export type {
  EscalationApproval,
  EscalationApprover,
  EscalationOutcome,
  EscalationRequest,
  SandboxEscalationErrorCode,
} from './escalation.ts'
export { canonicalPath, workspaceWritableRoots, writableRoots, SandboxInvalidRootError } from './roots.ts'
export { assertReadOnlyPaths, gitGuardComparablePath, gitGuardCovers, gitGuardEntries, gitGuardGaps, gitIncludeTargets } from './git-guard.ts'
export type { GitGuardEntry, GitGuardKind } from './git-guard.ts'

/**
 * File-effect policy for confined processes. `read-only` permits only required
 * sinks such as `/dev/null`; `workspace-write` also permits the workspace,
 * explicit extra roots where supported, and backend-defined temp areas; `danger-full-access` bypasses confinement. Network
 * and process visibility are outside this vocabulary.
 */
export type SandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access'

/** A confining (non-`danger-full-access`) mode — the modes a {@link SandboxPolicy} can carry. */
export type ConfinedSandboxMode = Exclude<SandboxMode, 'danger-full-access'>

/**
 * The complete file-effect policy resolved for one capability call. The root
 * is carried even under modes that do not consume it so callers can resolve
 * policy once before choosing the enforcement path.
 */
export interface SandboxExecutionPolicy {
  /** The file-effect mode this execution runs under. */
  mode: SandboxMode
  /** Absolute root directory `workspace-write` may write under. */
  workspaceRoot: string
  /**
   * Extra physical absolute directories `workspace-write` may also write under.
   * Absence means none. The enforcing host rejects missing, non-directory, and
   * symlinked entries on each call. Remote paths are checked on the remote host.
   * Windows process confinement ignores these; harness filesystem operations honor them.
   * These grant nothing under `read-only` or `danger-full-access`.
   */
  additionalWritableRoots?: readonly string[]
  /**
   * Absolute paths inside the workspace root or an extra root that stay
   * read-only for THIS call under `workspace-write`, although their root is
   * writable: a folder (with everything in it, present or future), a file, or
   * a name that does not exist yet. Absence means none. A caller uses it to
   * keep its own records (a ledger, evidence, an integrity file) out of reach
   * of the build, test or script it confines. The folders on the way from the
   * root to such a path cannot be renamed, deleted or replaced either. Held
   * the same way as the repository-metadata guard (`gitGuardEntries`): the
   * filesystem fence and Seatbelt match names; bwrap and the Windows ACL
   * backend hold existing file objects only, so a path that does not exist
   * yet (or is a link) makes their wrap report `partial` enforcement: create
   * the folder before confining. Landlock cannot hold these at all and
   * reports `partial`. On Windows the protection is written on the file
   * objects and stands after the call (later confined calls in the workspace
   * stay denied there; host processes are not affected). A path outside every
   * writable root is ignored (children cannot write there anyway); a relative
   * path, or a writable root itself, is rejected with `SANDBOX_INVALID_ROOT`
   * and the call does not run. These add nothing under `read-only` or
   * `danger-full-access`.
   */
  readOnlyPaths?: readonly string[]
  /**
   * Opaque identity of the calling session (the branded `cortex-session`
   * SessionId). Backends key per-session state off it (e.g. windows-acl gives
   * each live session/workspace pair a random private temp directory and SID,
   * while the workspace SID and standing grant remain per-workspace); absent
   * for agentless calls, which fall back to per-call backend state.
   */
  sessionId?: SessionId
}

/**
 * Enforcement completeness for this host. `partial` means an active backend or
 * older kernel ABI cannot govern every promised file effect; callers requiring
 * an absolute boundary must not treat it as `full`.
 */
export type SandboxEnforcement = 'full' | 'partial'

/**
 * What one confined execution is allowed to touch — carried PER CALL, not
 * fixed on the provider: two consumers may confine under different policies
 * at the same instant (bash under `read-only` while a confined child agent
 * needs its state directory writable), and an approved escalated retry is a
 * new call with a wider policy. Defaulting/resolution is an explicit step at
 * the consumer boundary; the provider treats the policy as fully specified.
 */
export interface SandboxPolicy extends SandboxExecutionPolicy {
  /** The file-effect mode this execution runs under. */
  mode: ConfinedSandboxMode
}

/**
 * Evidence that identifies a sandbox runner failing before it executes the
 * wrapped command. A consumer first applies {@link allowedExitCodes} when
 * present, removes {@link informationalLines} by case-insensitive exact line
 * equality, then matches {@link fatalSignatures} case-insensitively within
 * each remaining stderr line. Exit status alone never proves runner failure.
 */
export interface RunnerFailureRule {
  /** Nonzero process exit codes on which this rule may match; omitted permits any nonzero exit. */
  allowedExitCodes?: readonly number[]
  /** Non-empty substrings identifying a fatal runner diagnostic on one stderr line. */
  fatalSignatures: readonly string[]
  /** Benign stderr lines excluded by exact full-line equality before fatal matching. */
  informationalLines?: readonly string[]
}

/**
 * A {@link SandboxProvider.confine} result: the argv to spawn in place of
 * the caller's own, plus the enforcement completeness the selected backend
 * achieves for it.
 */
export interface ConfinedArgv {
  /** The wrapped argv (runner, profile, separator, then the caller's argv). */
  argv: string[]
  /** How completely the selected backend enforces the policy's file effects. */
  enforcement: SandboxEnforcement
  /**
   * The selected backend's denial DIALECT: the case-insensitive stderr
   * substrings a file effect denied by THIS backend produces (EROFS text
   * under bwrap's read-only binds, EACCES under Landlock, EPERM under
   * Seatbelt). A consumer that infers denials from a failed run's stderr
   * matches against exactly these rather than a cross-backend union — the
   * union claims denials a given backend never produces.
   */
  denialSignatures: readonly string[]
  /**
   * Structured runner-failure evidence rules. Consumers require a matching
   * fatal stderr line (after informational exclusions) and any rule-specific
   * exit-code gate before checking denial signatures: runner failure means the
   * command never ran, while denial means confinement worked and blocked it.
   */
  runnerFailureRules: readonly RunnerFailureRule[]
}

/**
 * Error code for a requested confined mode when no backend is usable. The
 * provider fails closed, and `HarnessError` carries the code through
 * `tool/result` so callers can distinguish missing confinement from command
 * failure.
 */
export const SANDBOX_UNAVAILABLE = 'SANDBOX_UNAVAILABLE'

/**
 * Thrown when {@link SandboxProvider.confine} cannot enforce the requested
 * mode. Carries {@link SANDBOX_UNAVAILABLE} through the structured error
 * channel.
 */
export class SandboxUnavailableError extends HarnessError {
  constructor(mode: ConfinedSandboxMode, detail?: string) {
    super(
      `sandbox mode "${mode}" is requested but no sandbox backend is usable on this host; `
      + 'refusing to run the command unconfined. Install bubblewrap or run a Landlock-enforcing '
      + 'kernel (Linux), ensure sandbox-exec is usable (macOS), or ensure the ACL '
      + 'restricted-token runner can start (Windows) — otherwise switch the consumer to '
      + 'danger-full-access.'
      + (detail === undefined ? '' : ` Runner failure: ${detail}`),
      SANDBOX_UNAVAILABLE,
    )
    this.name = 'SandboxUnavailableError'
  }
}

/**
 * Every {@link SandboxPreparationError} code:
 * - `SANDBOX_PREPARATION_FAILED` — the provider could not set up host state the confined process needs, such as a
 *   Windows ACL grant or a private temp directory; `cause` holds the platform failure.
 * - `SANDBOX_INVALID_TEMP_ROOT` — the host temp root lies inside the workspace, so a private temp directory would
 *   inherit the workspace grant; move the temp root or the workspace.
 */
export const SANDBOX_PREPARATION_ERROR_CODES = ['SANDBOX_PREPARATION_FAILED', 'SANDBOX_INVALID_TEMP_ROOT'] as const

/** One code from {@link SANDBOX_PREPARATION_ERROR_CODES}. */
export type SandboxPreparationErrorCode = typeof SANDBOX_PREPARATION_ERROR_CODES[number]

/**
 * Thrown by {@link SandboxProvider.confine} when host preparation for an
 * enforceable mode fails. The provider rolls back what it prepared before
 * throwing, and the command never runs.
 */
export class SandboxPreparationError extends HarnessError {
  override readonly code: SandboxPreparationErrorCode

  /**
   * @param message - names the preparation step and the safe next step.
   * @param code - the failure class consumers route on.
   * @param options - the platform failure, or an `AggregateError` with the cleanup failures, as `cause`.
   */
  constructor(message: string, code: SandboxPreparationErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'SandboxPreparationError'
    this.code = code
  }
}

declare module '@cortex/cordis' {
  interface Context {
    sandbox: SandboxProvider
  }
}

/**
 * Abstract process-sandbox service. {@link confine} must return enforcing argv
 * or fail closed at wrap or runner-execution time; silent unconfined passthrough
 * is forbidden. Functional probes arbitrate multi-runner chains and may be
 * skipped for a sole candidate, whose own refusal remains the fail-closed end.
 */
export abstract class SandboxProvider extends Service {
  /* v8 ignore next -- abstract service construction is covered through concrete provider packages. */
  constructor(ctx: Context) {
    super(ctx, 'sandbox')
  }

  /**
   * Wrap `argv` so it executes confined under `policy` on this host; the
   * caller spawns the returned argv in place of its own.
   * @param argv - the exact argv the caller is about to spawn (program plus
   *   arguments), NOT a shell string — a shell-shaped consumer passes
   *   `['bash', '-c', command]`.
   * @param policy - the file-effect policy this execution runs under,
   *   carried per call (see {@link SandboxPolicy}).
   * @param signal - cancellation while the provider resolves the policy and runner.
   * @returns the argv to spawn instead, plus the enforcement completeness
   *   the selected backend achieves for it.
   */
  abstract confine(argv: readonly string[], policy: SandboxPolicy, signal?: AbortSignal): Promise<ConfinedArgv>

  /**
   * Re-establish the repository-metadata guard (see `gitGuardEntries`) for
   * `policy` right before a HOST process runs git in its workspace, and
   * report whether confined children under that policy are kept out of the
   * repository metadata. Backends that express the guard in every wrap (a
   * fresh mount namespace or path rules per call) have nothing to redo; a
   * backend whose guard lives on the file objects (Windows security
   * descriptors) re-applies it and refuses when a process already holds a
   * guarded file or git folder open for writing or deleting.
   * `full` only when every guard entry is held; `partial` when a backend
   * cannot hold some of them (see `gitGuardGaps`), when the provider does not
   * implement the guard (this default), and always under
   * `danger-full-access`, whose unconfined children can rewrite anything.
   * Under `read-only` children write nothing, so the answer is `full`.
   *
   * Without `repositoryRoot` the answer is about the workspace-owned roots of
   * `policy` as a whole (the workspace root alone on a backend whose process
   * confinement grants only that root). With it, the answer is about that one
   * repository: the host is about to run git pinned to the repository whose
   * work tree root is `repositoryRoot`, which may lie above the workspace
   * root inside an extra writable root (workspace `repo/packages/app`, extra
   * root `repo`). Then only the guard entries of that repository count
   * (`gitGuardEntries([repositoryRoot])`), and of those only the ones a
   * confined child or a file tool under `policy` can reach; names that would
   * turn another root into a repository of its own play no part. A
   * repository root that lies inside a workspace-owned root without being
   * one is not held by the wraps and the fence, so the answer is `partial`.
   * @param policy - the policy children of this workspace run under (any mode).
   * @param signal - cancellation before the guard is applied.
   * @param repositoryRoot - the work tree root of the repository the host
   *   will run git in, when it is not the workspace root of `policy` (absolute).
   * @returns `full` when children under `policy` cannot write the repository
   *   metadata of its workspace-owned roots (or of `repositoryRoot`, when
   *   given), `partial` when they can.
   * @throws {SandboxPreparationError} The guard could not be applied, or a guarded path is held open for writing.
   */
  async guardRepositoryMetadata(
    policy: SandboxExecutionPolicy,
    signal?: AbortSignal,
    repositoryRoot?: string,
  ): Promise<SandboxEnforcement> {
    void repositoryRoot
    signal?.throwIfAborted()
    return policy.mode === 'read-only' ? 'full' : 'partial'
  }
}

export default SandboxProvider

export { classifyRunnerFailure, isRunnerSpawnFailure, matchesSignature } from './diagnostics.ts'
