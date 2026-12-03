# Process Sandbox


The process-sandbox seam of [cortex-sandbox](../../packages/sandbox/sandbox) wraps a same-world subprocess argv in a file-effect policy without coupling consumers to a platform runner. [cortex-sandbox-local](../../packages/sandbox/sandbox-local) supplies Linux bwrap/Landlock, macOS Seatbelt, and the Windows ACL restricted-token backend; [cortex-bash-sandbox](../../packages/shell/bash-sandbox) and [cortex-pwsh-sandbox](../../packages/shell/pwsh-sandbox) consume it. [cortex-sandbox-ssh](../../packages/ssh/sandbox-ssh/README.md) applies the same policy through a remote backend paired with the SSH filesystem and subprocess providers.

Source: [`packages/sandbox/sandbox/src/index.ts`](../../packages/sandbox/sandbox/src/index.ts)

## Modes and enforcement

`SandboxMode` governs filesystem effects only. `read-only` asks the backend to deny writes — the POSIX runners additionally grant the `/dev/null` sink their shells require, while the Windows ACL runner grants no explicit writable root and reports partial enforcement for its ambient ACL gaps; `workspace-write` permits writes under the workspace root, extra directories where supported, and the backend's promised temp area; `danger-full-access` bypasses confinement. Windows subprocesses ignore extra directory grants; the harness file tools enforce them independently. Network and process visibility are outside this vocabulary.

```ts type-equiv
/**
 * File-effect policy for confined processes. `read-only` permits only required
 * sinks such as `/dev/null`; `workspace-write` also permits the workspace,
 * explicit extra roots where supported, and backend-defined temp areas; `danger-full-access` bypasses confinement. Network
 * and process visibility are outside this vocabulary.
 */
type SandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access'
```

Only the first two modes can be sent to a provider. A `danger-full-access` consumer spawns its original argv and does not call `ctx.sandbox`.

```ts type-equiv
/** A confining (non-`danger-full-access`) mode — the modes a {@link SandboxPolicy} can carry. */
type ConfinedSandboxMode = Exclude<SandboxMode, 'danger-full-access'>
```

Enforcement is a reported fact. `full` means the backend governs every file effect promised by the mode; `partial` means an active backend or older kernel ABI governs only a subset, so consumers that require the absolute promise must reject or surface that distinction. Older Landlock ABIs and the Windows ACL runner's hard-link, unconfined-read, and AppContainer-ACL boundaries are current partial cases, and a workspace without a repository is `partial` on bwrap, Windows and Landlock (see the [repository-metadata guard](#repository-metadata-guard)).

```ts type-equiv
/**
 * Enforcement completeness for this host. `partial` means an active backend or
 * older kernel ABI cannot govern every promised file effect; callers requiring
 * an absolute boundary must not treat it as `full`.
 */
type SandboxEnforcement = 'full' | 'partial'
```

## Per-call policy

The complete execution policy is resolved and carried per capability call. It includes `danger-full-access` so a consumer can resolve policy once before deciding whether to bypass confinement. Normal tool calls derive `workspaceRoot` from the calling session's immutable cwd; deployment configuration supplies the agentless fallback and shared additional write grants. Live Session registrations add effect-scoped directories to subsequent resolutions. In Cortex, `registerWritableRoot` is a first-party Host API only: no tool, model, or user-supplied path reaches it, grants are runtime-only (never recorded in or restored from the Session log, so resume and fork start without them), apply to one exact live Session, end when the registering context unloads, add nothing under `read-only`, and reject relative, missing, non-directory, and symlinked paths. The resolver preserves absolute execution-world spelling. Enforcing providers canonicalize the root where the files exist, so a cwd containing `symlink/..` identifies the directory where the paired subprocess provider actually runs.

```ts type-equiv
/**
 * The complete file-effect policy resolved for one capability call. The root
 * is carried even under modes that do not consume it so callers can resolve
 * policy once before choosing the enforcement path.
 */
interface SandboxExecutionPolicy {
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
```

`ctx.sandboxPolicy.resolve()` accepts the active session and, for an approved retry, an explicit mode. The service owns precedence and root fallback so bash and fs do not repeat it.

```ts type-equiv
/** Inputs that select the sandbox policy for one capability call. */
interface SandboxPolicyRequest {
  /** Calling session; its immutable cwd becomes the workspace boundary. */
  session?: Session
  /** Explicit approved mode override, which outranks session policy. */
  mode?: SandboxMode
}
```

Only a confined execution reaches `ctx.sandbox`; its provider policy narrows the mode while retaining the same root. This permits concurrent sessions, consumers, and one-shot escalated retries to ask the same provider for different boundaries without mutating provider state.

```ts type-equiv
/**
 * What one confined execution is allowed to touch — carried PER CALL, not
 * fixed on the provider: two consumers may confine under different policies
 * at the same instant (bash under `read-only` while a confined child agent
 * needs its state directory writable), and an approved escalated retry is a
 * new call with a wider policy. Defaulting/resolution is an explicit step at
 * the consumer boundary; the provider treats the policy as fully specified.
 */
interface SandboxPolicy extends SandboxExecutionPolicy {
  /** The file-effect mode this execution runs under. */
  mode: ConfinedSandboxMode
}
```

`readOnlyPaths` keeps a caller's own records inside a writable root read-only for one call. They are derived and held like the repository-metadata guard below; a relative path or a writable root itself raises `SANDBOX_INVALID_ROOT` before the command starts, and the [per-call read-only paths](../../packages/sandbox/sandbox/README.md#per-call-read-only-paths) rules give each backend's coverage.

## Repository-metadata guard

Host processes run `git` in the workspace outside any confinement, and git starts programs the repository's own settings name (`filter.<driver>.clean`, `diff.external`, `core.fsmonitor`, hooks). Under `workspace-write`, `gitGuardEntries(roots)` therefore lists the git paths confined children must not write: every git folder as a whole tree, `.git` pointer files, submodule `.git` entries, included settings files, the bare-repository names, and every folder on the way to them as an anchor that cannot be renamed, deleted or replaced. Confined git therefore cannot write the repository at all: `git add`, `commit` and `checkout` from a confined command need an approved escalation. The harness file tools refuse the same paths with `FS_SANDBOX_DENIED`. Name-matching backends (the filesystem fence, Seatbelt) also hold names that do not exist yet; object backends (bwrap, Windows ACL) hold existing entries and report `partial` for the gaps `gitGuardGaps` lists, which a workspace without a repository always has (its missing root `.git` and `HEAD`). `SandboxProvider.guardRepositoryMetadata(policy)` lets a host re-establish the guard right before its own git run and reports `full` or `partial`. The [guard rules](../../packages/sandbox/sandbox/README.md#repository-metadata-guard) give the complete entry list.

When a `workspace-write` call fails on a write inside a git folder, `repositoryGuardNotice(mode, output)` adds one line after the denial marker: the folder is read-only for sandboxed commands by the standing guard, not a broken file permission, so permissions must never be diagnosed or repaired for it. See [denied calls and escalation](../../packages/sandbox/sandbox/README.md#denied-calls-and-escalation).

<a id="wrapped-argv-and-classification-dialects"></a>

## Wrapped argv and classification dialects

`RunnerFailureRule` combines evidence that a runner failed before executing the command. A consumer requires a nonzero exit, the optional allowed-exit-code gate, and a case-insensitive fatal signature within one remaining stderr line. Case-insensitive exact full-line informational exclusions are removed first, so a benign runner notice cannot prove failure by itself. The matched line remains available as error detail; classification does not rewrite stderr.

```ts type-equiv
/**
 * Evidence that identifies a sandbox runner failing before it executes the
 * wrapped command. A consumer first applies {@link allowedExitCodes} when
 * present, removes {@link informationalLines} by case-insensitive exact line
 * equality, then matches {@link fatalSignatures} case-insensitively within
 * each remaining stderr line. Exit status alone never proves runner failure.
 */
interface RunnerFailureRule {
  /** Nonzero process exit codes on which this rule may match; omitted permits any nonzero exit. */
  allowedExitCodes?: readonly number[]
  /** Non-empty substrings identifying a fatal runner diagnostic on one stderr line. */
  fatalSignatures: readonly string[]
  /** Benign stderr lines excluded by exact full-line equality before fatal matching. */
  informationalLines?: readonly string[]
}
```

`ConfinedArgv` is what the consumer spawns. Besides the replacement argv, it carries the backend's enforcement fact and two orthogonal stderr classifiers. `denialSignatures` identify the confined command being blocked while the sandbox works correctly. `runnerFailureRules` identify the sandbox runner refusing or failing before it executes the command; consumers check these first and surface a sandbox infrastructure failure, never an ordinary task failure.

```ts type-equiv
/**
 * A {@link SandboxProvider.confine} result: the argv to spawn in place of
 * the caller's own, plus the enforcement completeness the selected backend
 * achieves for it.
 */
interface ConfinedArgv {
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
```

The [local provider](../../packages/sandbox/sandbox-local/README.md) owns operator configuration and maps its runner dialect into these rules. The [sandboxed bash consumer](../../packages/shell/bash-sandbox/README.md) owns spawn and result attribution.

## Provider and fail-closed errors

`await ctx.sandbox.confine(argv, policy, signal)` resolves policy paths and returns a `ConfinedArgv` from the execution world, or rejects with `SandboxUnavailableError` and code `SANDBOX_UNAVAILABLE` when no usable backend exists, or with `SandboxPreparationError` (`SANDBOX_PREPARATION_FAILED`, `SANDBOX_INVALID_TEMP_ROOT`) when the provider cannot prepare host state for the mode. The optional signal cancels resolution before launch. Consumers may also classify a failure while spawning or observing the returned argv; that attribution belongs to the consumer contract. Silent unconfined passthrough is never legal for a confined policy.

Provider selection, probing, caching, and backend-specific enforcement reports belong to the [local provider](../../packages/sandbox/sandbox-local/README.md).

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxsandbox--sandboxprovider-abstract-seam"></a>

### `ctx.sandbox` — `SandboxProvider` (abstract seam)

Abstract process-sandbox service. confine must return enforcing argv or fail closed at wrap or runner-execution time; silent unconfined passthrough is forbidden. Functional probes arbitrate multi-runner chains and may be skipped for a sole candidate, whose own refusal remains the fail-closed end.

```ts cordis-catalog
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
async guardRepositoryMetadata( policy: SandboxExecutionPolicy, signal?: AbortSignal, repositoryRoot?: string, ): Promise<SandboxEnforcement>
```

Source: [`packages/sandbox/sandbox/src/index.ts`](../../packages/sandbox/sandbox/src/index.ts)

<a id="ctxsandboxpolicy--sandboxpolicyservice"></a>

### `ctx.sandboxPolicy` — `SandboxPolicyService`

The sandbox-policy service (`ctx.sandboxPolicy`). Owns the deployment default mode, fallback workspace root, session-scoped directory grants, and request-time policy section. Tool layers call resolve for each execution so a session's mode log and immutable cwd travel together to every enforcing capability.

```ts cordis-catalog
/**
 * Resolve the complete policy for one capability call. An approved explicit
 * mode outranks the session's last `sandbox/mode` event, which outranks the
 * deployment default. A session cwd is its workspace-write boundary; the
 * configured root is the fallback for agentless calls and sessions without a
 * cwd. Configured extra roots and this Session's active registrations are
 * snapshotted together; existing operations and processes keep their policy.
 * @param request - optional session and approved mode override.
 * @returns the fully resolved per-call mode and absolute workspace root.
 * @throws `SandboxInvalidRootError` (`SANDBOX_INVALID_ROOT`) when the session's recorded cwd is
 *   relative or contains a NUL byte.
 */
resolve(request: SandboxPolicyRequest = {}): SandboxExecutionPolicy

/**
 * Permit writes under one directory in this Session's future workspace-write
 * operations. The calling context owns the effect; disposal removes only this
 * registration. Other grants to the directory remain effective. Existing
 * operations and persistent processes retain their resolved permissions.
 * Grants are runtime-only and must be registered again after resume or fork.
 * On Windows, only harness file tools honor extra grants; process permissions stay unchanged.
 * @param session - exact live Session receiving the grant; other Sessions and agentless calls are unaffected.
 * @param directory - absolute execution-world path; execution rejects missing, non-directory, or symlinked paths.
 * @returns the exact Cordis effect disposer for this registration.
 * @throws when the directory is relative or contains a NUL byte.
 */
registerWritableRoot(session: Session, directory: string): () => void

/**
 * Read the session override without applying the deployment default.
 * @param session - session whose log supplies the override.
 * @returns the last logged mode, or `undefined` without one.
 */
overrideOf(session: Session): SandboxMode | undefined
```

Types: [Session](session.md)

Source: [`packages/sandbox/sandbox-policy/src/index.ts`](../../packages/sandbox/sandbox-policy/src/index.ts)
<!-- END GENERATED cordis-surface -->
