/** Git working-tree snapshots, tree diffs, and ignore checks through the subprocess capability. */
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import type { SubprocessRuntime } from '@cortex/subprocess'
import { parseNumstat, type NumstatEntry } from './numstat.ts'
import { canonicalPath, isInside, toPosix } from './paths.ts'

/** Milliseconds a git child gets to exit after termination starts; a fixed lifecycle constant. */
const TERMINATE_GRACE_MS = 2_000
/** Retained stderr tail for diagnostics. */
const STDERR_TAIL_BYTES = 16 * 1024

/**
 * A directory no hook can live in: a path below the running executable file never exists, so git finds no
 * repository hook there whatever the repository configures.
 */
const NO_HOOKS_PATH = join(process.execPath, '.cortex-no-git-hooks')

/**
 * Settings placed in front of every command; the command line outranks the repository, user, and system
 * files. They switch off the programs a repository can name for git to start on an index refresh: the
 * file-system monitor hook, the virtual-filesystem hook of some git builds, and every hook directory.
 */
const HARDENING_ARGS: readonly string[] = [
  '-c', 'core.fsmonitor=false',
  '-c', 'core.untrackedCache=false',
  '-c', `core.hooksPath=${NO_HOOKS_PATH}`,
  '-c', 'core.virtualFilesystem=',
]

/**
 * Environment every command runs under, applied after the per-command entries so none of them can be replaced.
 * No transport is allowed and a partial clone never fetches a missing object, so a snapshot stays off the network.
 */
const HARDENING_ENV: Readonly<Record<string, string>> = {
  // The subprocess credential scrub removes ambient GIT_CONFIG_KEY_n entries.
  GIT_CONFIG_COUNT: '0',
  GIT_TERMINAL_PROMPT: '0',
  GIT_OPTIONAL_LOCKS: '0',
  GIT_NO_LAZY_FETCH: '1',
  GIT_ALLOW_PROTOCOL: 'cortex-no-transport',
  LC_ALL: 'C',
  // Windows otherwise searches the working directory, which the agent writes, for a program git starts by name.
  ...process.platform === 'win32' ? { NoDefaultCurrentDirectoryInExePath: '1' } : {},
}

/**
 * The repository configures a program git would start on the Host during a snapshot, outside the sandbox
 * the agent commands run in. No snapshot is taken while it does.
 */
export class UnsafeRepositoryError extends Error {
  override readonly name = 'UnsafeRepositoryError'
}

/** Settled git command facts; a nonzero exit is a result, not an exception. */
export interface GitRunResult {
  exitCode: number | null
  stdout: string
  stderr: string
  /** True when stdout exceeded the output cap and lost its head. */
  truncated: boolean
}

/** Per-command spawn facts. */
export interface GitRunOptions {
  cwd: string
  env?: Readonly<Record<string, string>> | undefined
  stdin?: string | undefined
  /** In-memory stdout cap for this command, replacing the runner's `outputMaxBytes`. */
  maxBytes?: number | undefined
  signal: AbortSignal
}

/** Bounds every git command runs under. */
export interface GitLimits {
  /** Milliseconds before a command is terminated. */
  timeoutMs: number
  /** In-memory stdout cap in bytes. */
  outputMaxBytes: number
}

/** Runs one resolved git executable with scrubbed environment, timeout, and bounded output. */
export class GitRunner {
  constructor(
    private readonly subprocess: SubprocessRuntime,
    private readonly executable: string,
    private readonly limits: GitLimits,
  ) {}

  /**
   * Run `git <args>` to completion.
   * @param args - git arguments; never shell-interpreted.
   * @param options - working directory, extra environment, stdin data, and cancellation.
   * @returns exit facts and collected output.
   * @throws when the command times out, is aborted, or cannot spawn.
   */
  async run(args: readonly string[], options: GitRunOptions): Promise<GitRunResult> {
    const timeout = AbortSignal.timeout(this.limits.timeoutMs)
    const signal = AbortSignal.any([options.signal, timeout])
    const handle = this.subprocess.spawn({
      argv: [this.executable, ...HARDENING_ARGS, ...args],
      cwd: options.cwd,
      stdio: {
        stdin: options.stdin === undefined ? 'ignore' : { data: options.stdin },
        stdout: { maxBytes: options.maxBytes ?? this.limits.outputMaxBytes },
        stderr: { maxBytes: STDERR_TAIL_BYTES },
      },
      graceMs: TERMINATE_GRACE_MS,
      signal,
      env: { ...options.env, ...HARDENING_ENV },
    })
    const outcome = await handle.done
    if (signal.aborted) {
      throw new Error(`git ${args.join(' ')} ${timeout.aborted ? `timed out after ${this.limits.timeoutMs}ms` : 'was aborted'}`)
    }
    /* v8 ignore start -- collect-mode stdio always yields both readers. */
    const stdout = handle.collected.stdout?.readFrom(0) ?? { text: '', lossy: false }
    const stderr = handle.collected.stderr?.readFrom(0).text ?? ''
    /* v8 ignore stop */
    return { exitCode: outcome.exitCode, stdout: stdout.text, stderr, truncated: stdout.lossy }
  }
}

/**
 * Reject a failed command with its stderr.
 * @param result - settled command facts.
 * @param what - command description for the error message.
 * @returns the same result when it exited zero.
 */
function ok(result: GitRunResult, what: string): GitRunResult {
  if (result.exitCode !== 0) throw new Error(`${what} failed: ${result.stderr.trim()}`)
  return result
}

/** The repository enclosing a Session working directory and the private directory its snapshots write to. */
export interface GitWorkspace {
  /** Repository top-level directory, the root every diff path is relative to. */
  root: string
  /** Absolute git directory holding the repository's index. */
  gitDir: string
  /** Private directory holding the snapshot object store and each snapshot's scratch index. */
  scratch: string
  /** Environment that routes object writes to the private store and object reads through the repository's store. */
  env: Readonly<Record<string, string>>
  /** Work-tree paths a snapshot must skip: the private directory when a temporary root lies inside the work tree. */
  excludes: readonly string[]
}

/** Whether a filesystem error names a missing path. */
function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ENOENT'
}

/**
 * Locate the repository enclosing a working directory and prepare the private
 * directory its snapshots write to. The repository's own object store is
 * attached read-only as an alternate, so snapshots read committed content from
 * it and write nothing into it. A private directory that lies inside the work
 * tree, as a temporary root under the workspace does, is excluded from every
 * snapshot. A directory outside any repository yields null; any other git
 * failure throws.
 * @param git - command runner.
 * @param cwd - absolute Session working directory.
 * @param scratch - yields the private directory for snapshot objects and scratch indexes; called only for a located repository.
 * @param signal - cancellation.
 * @returns the repository, or null when the directory is not inside one.
 */
export async function locateGitWorkspace(
  git: GitRunner, cwd: string, scratch: () => Promise<string>, signal: AbortSignal,
): Promise<GitWorkspace | null> {
  const found = await git.run(['rev-parse', '--show-toplevel', '--absolute-git-dir', '--git-path', 'objects'], { cwd, signal })
  if (found.exitCode === 128 && /not a git repository/i.test(found.stderr)) return null
  const lines = ok(found, 'git rev-parse').stdout.split('\n').map(line => resolve(cwd, line))
  const [root, gitDir, repositoryObjects] = lines as [string, string, string]
  // git reports the canonical root; compare the private directory in the same spelling.
  const directory = await canonicalPath(await scratch())
  const objects = join(directory, 'objects')
  await mkdir(objects, { recursive: true })
  const excludes = isInside(root, directory) ? [toPosix(relative(root, directory))] : []
  const env = { GIT_OBJECT_DIRECTORY: objects, GIT_ALTERNATE_OBJECT_DIRECTORIES: repositoryObjects }
  return { root, gitDir, scratch: directory, env, excludes }
}

/** One configured content-filter program and the configuration scope that names it. */
export interface FilterProgram {
  /** The scope name git reports: `system`, `global`, `local`, `worktree`, or `command`. */
  scope: string
  /** Configuration key, `filter.<driver>.clean`, `.smudge`, or `.process`. */
  key: string
  /** The command line git would start. */
  value: string
}

/** The command lines `git lfs install` writes, in their current and earlier spellings, by configuration key. */
const STANDARD_LFS_FILTERS: Readonly<Record<string, readonly string[]>> = {
  'filter.lfs.clean': ['git-lfs clean -- %f', 'git-lfs clean %f'],
  'filter.lfs.smudge': ['git-lfs smudge -- %f', 'git-lfs smudge %f', 'git-lfs smudge --skip -- %f', 'git-lfs smudge --skip %f'],
  'filter.lfs.process': ['git-lfs filter-process', 'git-lfs filter-process --skip'],
}

/** Scopes outside the repository: the Host and user files, and the command line of this runner. */
const HOST_SCOPES: ReadonlySet<string> = new Set(['system', 'global', 'command'])

/**
 * Whether a filter program may run during a snapshot: one the Host or the user configured, or the standard
 * git-lfs command line. Anything else a repository names is a program of the repository's choosing.
 */
function isTrustedFilter({ scope, key, value }: FilterProgram): boolean {
  return HOST_SCOPES.has(scope) || (STANDARD_LFS_FILTERS[key]?.includes(value) ?? false)
}

/**
 * The content-filter programs in effect for a repository, with the scope that configures each. `git add`
 * starts a `clean` or `process` program for every file whose attributes select its driver.
 * @param git - command runner.
 * @param workspace - addressed repository.
 * @param signal - cancellation.
 * @returns every configured filter program; empty when none is configured.
 * @throws {@link UnsafeRepositoryError} when this git cannot report scopes (before 2.26) or the listing is incomplete.
 */
export async function repositoryFilterPrograms(git: GitRunner, workspace: GitWorkspace, signal: AbortSignal): Promise<FilterProgram[]> {
  const result = await git.run(
    ['config', '--show-scope', '--null', '--get-regexp', '^filter[.].*[.](clean|smudge|process)$'],
    { cwd: workspace.root, env: workspace.env, signal },
  )
  // Exit code 1 reports that no key matched.
  if (result.exitCode === 1) return []
  // Exit code 129 is the usage error: this git has no `--show-scope`, so a repository entry cannot be told apart.
  if (result.exitCode === 129) {
    throw new UnsafeRepositoryError(`git in ${workspace.root} cannot report configuration scopes (git 2.26 or later is required), so its filter programs cannot be checked`)
  }
  ok(result, 'git config')
  if (result.truncated) throw new UnsafeRepositoryError(`the filter configuration of ${workspace.root} exceeded the output cap, so its filter programs cannot be checked`)
  // Each entry is `<scope> NUL <key> LF <value> NUL`; a key without a value has no line feed.
  const fields = result.stdout.split(String.fromCharCode(0))
  const programs: FilterProgram[] = []
  for (let at = 0; at + 1 < fields.length; at += 2) {
    const entry = fields[at + 1] as string
    const feed = entry.indexOf(String.fromCharCode(10))
    programs.push({
      scope: fields[at] as string,
      key: feed < 0 ? entry : entry.slice(0, feed),
      value: feed < 0 ? '' : entry.slice(feed + 1),
    })
  }
  return programs
}

/**
 * Write the complete work tree, including untracked and modified files but
 * not ignored ones, as a tree object through a private index seeded from the
 * repository's index. New blobs and the tree land in the private object store;
 * the repository's index, object store, work tree, and refs stay unchanged,
 * and an in-progress merge keeps its unmerged entries. A repository that
 * configures its own content-filter program is refused before git reads a
 * single file, because `git add` would start that program on the Host.
 * @param git - command runner.
 * @param workspace - addressed repository.
 * @param signal - cancellation.
 * @returns the tree object id.
 * @throws {@link UnsafeRepositoryError} when the repository configures a filter program other than standard git-lfs.
 */
export async function snapshotTree(git: GitRunner, workspace: GitWorkspace, signal: AbortSignal): Promise<string> {
  const untrusted = (await repositoryFilterPrograms(git, workspace, signal)).filter(program => !isTrustedFilter(program))
  if (untrusted.length > 0) {
    const keys = [...new Set(untrusted.map(program => program.key))].join(', ')
    throw new UnsafeRepositoryError(`the repository at ${workspace.root} configures its own filter program (${keys})`)
  }
  const scratch = await mkdtemp(join(workspace.scratch, 'index-'))
  try {
    const index = join(scratch, 'index')
    // A repository without an index yet (fresh `git init`) starts from scratch.
    await copyFile(join(workspace.gitDir, 'index'), index).catch((error: unknown) => {
      if (!isMissing(error)) throw error
    })
    const env = { ...workspace.env, GIT_INDEX_FILE: index }
    // `--ignore-errors` skips unreadable files and reports them through exit code 1; the index is still complete.
    const pathspec = workspace.excludes.length === 0 ? [] : ['--', '.', ...workspace.excludes.map(path => `:(exclude)${path}`)]
    const added = await git.run(['add', '--all', '--ignore-errors', ...pathspec], { cwd: workspace.root, env, signal })
    /* v8 ignore next -- git reports a skipped unreadable file only on hosts whose permissions the tests can revoke. */
    if (added.exitCode !== 1) ok(added, `git add in ${workspace.root}`)
    return ok(await git.run(['write-tree'], { cwd: workspace.root, env, signal }), 'git write-tree').stdout.trim()
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

/** A blob one snapshot tree holds at a path. */
export interface TreeBlob {
  oid: string
  /** Object size in bytes. */
  size: number
}

/**
 * The blob a snapshot tree holds at one path.
 * @param git - command runner.
 * @param workspace - addressed repository.
 * @param tree - snapshot tree id.
 * @param path - slash-separated path relative to the repository root.
 * @param signal - cancellation.
 * @returns the blob, or null when the tree holds nothing at the path or holds a gitlink or tree there.
 */
export async function treeBlob(
  git: GitRunner, workspace: GitWorkspace, tree: string, path: string, signal: AbortSignal,
): Promise<TreeBlob | null> {
  // The path is a pathspec; literal matching keeps `*`, `?`, and `[` in a file name from selecting another entry.
  const result = ok(await git.run(['ls-tree', '-z', '-l', tree, '--', path], {
    cwd: workspace.root, env: { ...workspace.env, GIT_LITERAL_PATHSPECS: '1' }, signal,
  }), 'git ls-tree')
  const entry = result.stdout.split('\0')[0] as string
  const match = /^\d+ (\S+) ([0-9a-f]+) +(\d+)\t/.exec(entry)
  if (match === null || match[1] !== 'blob') return null
  return { oid: match[2] as string, size: Number(match[3]) }
}

/**
 * The text of one blob whose size {@link treeBlob} reported within the cap.
 * @param git - command runner.
 * @param workspace - addressed repository.
 * @param oid - blob id.
 * @param maxBytes - inclusive byte cap the caller checked the blob's size against.
 * @param signal - cancellation.
 * @returns the blob decoded as UTF-8.
 */
export async function blobText(
  git: GitRunner, workspace: GitWorkspace, oid: string, maxBytes: number, signal: AbortSignal,
): Promise<string> {
  const result = ok(await git.run(['cat-file', 'blob', oid], { cwd: workspace.root, env: workspace.env, maxBytes, signal }), 'git cat-file')
  /* v8 ignore next -- callers size the blob with treeBlob first; a blob is immutable, so the cap cannot be exceeded here. */
  if (result.truncated) throw new Error(`blob ${oid} exceeds ${maxBytes} bytes`)
  return result.stdout
}

/**
 * Per-file line counts between two snapshot trees, with renames detected.
 * @param git - command runner.
 * @param workspace - addressed repository.
 * @param before - turn-start tree id.
 * @param after - turn-end tree id.
 * @param signal - cancellation.
 * @returns changed files relative to the repository root.
 * @throws when git fails or the output exceeded the cap.
 */
export async function diffTrees(
  git: GitRunner, workspace: GitWorkspace, before: string, after: string, signal: AbortSignal,
): Promise<NumstatEntry[]> {
  if (before === after) return []
  const result = ok(await git.run(['diff-tree', '-r', '-M', '-z', '--numstat', before, after], {
    cwd: workspace.root, env: workspace.env, signal,
  }), 'git diff-tree')
  if (result.truncated) throw new Error('git diff-tree output exceeded the configured cap')
  return parseNumstat(result.stdout)
}

/**
 * Work-tree directories the index records as gitlinks: nested repositories and
 * submodules, whose contents snapshots never descend into and `check-ignore`
 * refuses to classify.
 * @param git - command runner.
 * @param workspace - addressed repository.
 * @param signal - cancellation.
 * @returns slash-separated gitlink paths relative to the repository root.
 */
export async function gitlinkPaths(git: GitRunner, workspace: GitWorkspace, signal: AbortSignal): Promise<Set<string>> {
  const result = ok(await git.run(['ls-files', '-z', '--stage'], { cwd: workspace.root, env: workspace.env, signal }), 'git ls-files')
  const links = new Set<string>()
  for (const entry of result.stdout.split('\0')) {
    if (entry.startsWith('160000 ')) links.add(entry.slice(entry.indexOf('\t') + 1))
  }
  return links
}

/**
 * The subset of work-tree paths that the repository ignores. Tracked files
 * are never reported, so a tracked file matching an ignore pattern still
 * counts as covered by snapshots.
 * @param git - command runner.
 * @param workspace - addressed repository.
 * @param paths - slash-separated paths relative to the repository root.
 * @param signal - cancellation.
 * @returns the ignored members of `paths`.
 */
export async function ignoredPaths(
  git: GitRunner, workspace: GitWorkspace, paths: readonly string[], signal: AbortSignal,
): Promise<Set<string>> {
  if (paths.length === 0) return new Set()
  const result = await git.run(['check-ignore', '-z', '--stdin'], {
    cwd: workspace.root, env: workspace.env, stdin: `${paths.join('\0')}\0`, signal,
  })
  if (result.exitCode === 1) return new Set()
  return new Set(ok(result, 'git check-ignore').stdout.split('\0').filter(path => path !== ''))
}
