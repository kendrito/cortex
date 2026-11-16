/**
 * Fixed values of the kit layer (MASTER-PLAN A.3 failure handling, A.6). One place, so a test can
 * pin them and the host reads the same numbers it reports.
 */

/**
 * The only agent adapter Cortex ever installs. The kit's own default is another adapter, so every
 * kit call that takes `--agent` passes this value (src/kit/args.ts builds it; the runner refuses an
 * `init` without it; test/kit/args.test.ts scans the sources for any other use).
 */
export const KIT_AGENT = 'generic' as const

/** The adapter value a Cortex-written handoff carries (one of the kit's three accepted values). */
export const HANDOFF_ADAPTER = KIT_AGENT

/** Lowest Python the kit runs on (`requires-python = ">=3.11"`, `tomllib`). */
export const PYTHON_MIN: readonly [number, number] = [3, 11]

/** Flags every kit process gets: isolated, no site hooks, no bytecode, UTF-8 streams. */
export const PYTHON_FLAGS: readonly string[] = ['-I', '-S', '-B', '-X', 'utf8']

/**
 * Timeouts per call kind, in milliseconds (A.3: status and resume 30 s, per-gate check 120 s, init
 * 180 s; A.8b settings: `resolve --check` 30 s, `migrate --to` 60 s).
 */
export const KIT_TIMEOUTS = {
  version: 15_000,
  status: 30_000,
  resume: 30_000,
  checkGate: 120_000,
  checkFull: 180_000,
  init: 180_000,
  initPreview: 60_000,
  upgradePreview: 60_000,
  upgrade: 180_000,
  guard: 20_000,
  log: 15_000,
  review: 30_000,
  resolve: 30_000,
  migrate: 60_000,
  human: 60_000,
  pythonProbe: 15_000,
} as const

/** Three failures in a row open the circuit for 60 s; "Retry the kit" closes it at once. */
export const CIRCUIT = { failures: 3, openMs: 60_000 } as const

/** Output kept per stream; the rest is dropped and the outcome says so. */
export const OUTPUT_CAPS = { stdout: 1 << 20, stderr: 1 << 18 } as const

/** Time a killed process gets to exit before the spawner gives up waiting on it. */
export const KILL_GRACE_MS = 2_000

/**
 * The kit reads its project root from this variable when `--root` is absent (the kit's own
 * name for it). Cortex always passes `--root` and sets the variable too, as the kit's logger
 * reads only the variable.
 */
export const KIT_PROJECT_VAR = 'CLAUDE_PROJECT_DIR'

/**
 * The folder, beside the kit and never created, that kit processes get as git's hooks folder
 * (`core.hooksPath`): no repository hook can run during a kit call (env.ts `gitHardeningEnv`).
 */
export const NO_HOOKS_DIR = '.cortex-no-git-hooks'

/**
 * The folder, beside the kit and never created, that kit processes get as `GIT_DIR` when the
 * workspace had no repository at the pre-run scan: git then finds no repository at all, whatever
 * appears in the workspace while the kit runs (env.ts `gitPinEnv`).
 */
export const NO_GIT_DIR = '.cortex-no-git-dir'

/**
 * The value kit processes and the workspace listing get as `GIT_ALLOW_PROTOCOL`: a token that names
 * no transport. It replaces every `protocol.*.allow` of the repository config, so any fetch dies in
 * git's transport check before a program is started (every git since 2.6). Never empty: Windows
 * cannot carry an empty variable.
 */
export const GIT_NO_TRANSPORT = 'cortex-no-transport'

/**
 * No git that Cortex starts in a workspace may fetch (defects round 4, R4-1). A repository whose
 * config names a promisor remote (`extensions.partialClone`, `remote.<name>.promisor`) with an
 * `uploadpack` program and that misses one object makes any reading command (`git status`,
 * `git diff`, `git ls-files`) fetch the object, and the transport starts that program through the
 * shell. `GIT_NO_LAZY_FETCH=1` turns the fetch off in the git versions that know it (2.39.4+,
 * 2.44.1+, 2.45+); `GIT_ALLOW_PROTOCOL` closes it in every version, and every git that git starts
 * (the fetch itself, a status inside a submodule) inherits it. None of the kit's git calls and
 * none of the listing's needs a transport. One constant for the kit runner (env.ts `gitHardeningEnv`)
 * and the workspace listing (detect/scan.ts `gitListCommand`).
 */
export const GIT_NO_FETCH_ENV: Readonly<Record<'GIT_NO_LAZY_FETCH' | 'GIT_ALLOW_PROTOCOL', string>> = {
  GIT_NO_LAZY_FETCH: '1',
  GIT_ALLOW_PROTOCOL: GIT_NO_TRANSPORT,
}

/**
 * Before a repository above the workspace whose owner is not known is pinned, the runner asks git
 * whether it accepts it (git's ownership rule, safe.directory): how long that question may take,
 * and how long an answer is reused per git dir.
 */
export const GIT_OWNER_CHECK = { timeoutMs: 10_000, cacheMs: 60_000 } as const
