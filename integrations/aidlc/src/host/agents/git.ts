/**
 * Host-side git for the task tools (fix L1-aw1: a confined agent cannot write `.git`, so it can
 * never commit, and no task could close). The commit is made here, in the host process, never
 * through an agent shell, and only through the kit runner's safety path (src/kit/runner.ts):
 *   - the workspace's git settings are read first (`inspectWorkspaceGit`): a repository whose own
 *     config names a diff or filter program is refused before any git process starts, and the
 *     settings are read again after the last one (a change while git ran is reported, and the
 *     result is not used);
 *   - when the workspace holds a repository, the sandbox is asked to hold its git folders against
 *     the agent processes (`hold`, the runner's `guardRepository` rule): `full` means the settings
 *     read after it are the ones git will read; `partial` starts no git process (the agents can
 *     write `.git` there, so they commit with their own shell); `not-needed` means agent
 *     processes are unconfined by the person's choice or cannot write at all;
 *   - every process gets the hardened environment of src/kit/env.ts (no hooks, no monitor, no
 *     pager, a `PATH` without workspace entries, no host `GIT_*` names) and is pinned to the
 *     repository the reading saw (`GIT_DIR`, `GIT_COMMON_DIR`, `GIT_WORK_TREE`), so git never
 *     opens a repository that appears later. It runs in the folder of the running program,
 *     outside the workspace and outside every folder a confined agent may write;
 *   - signing, automatic maintenance and a guessed identity are switched off on the command line.
 * A workspace without a repository gets one from the host (`git init`, then `Initial commit`, a
 * subject the kit exempts), so the model never has to start it. A repository above the workspace
 * is used only when git itself accepts it for this user, and only the workspace folder is staged.
 * Nothing here pushes, fetches, merges, rebases, resets or checks out an existing branch: the only
 * writes are `init`, `checkout -b` of a new task branch, `add`, `rm --cached` of embedded
 * repositories it just staged, and `commit`.
 */

import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { NO_GIT_DIR, NO_HOOKS_DIR, createGitOwnerCheck, inspectWorkspaceGit, kitProcessEnv, reviewKeyFile, sameGitFolder } from '../../kit/index.js'
import type { GitConfigFs, GitInspection, GitOwnerCheck, GitPin, KitSpawner, RepositoryHold, SpawnResult } from '../../kit/index.js'
import type { SessionLike } from '../internal.js'

/**
 * Why nothing was committed:
 *   - `unsafe`: the repository's settings would start a program, or changed while git ran;
 *   - `unprotected`: the sandbox cannot hold this repository, so host git is not started (the
 *     agents can write `.git` there and commit with their own shell);
 *   - `unavailable`: git could not be started;
 *   - `identity`: git has no user.name / user.email;
 *   - `failed`: git ran and refused.
 */
export type GitProblem = 'unsafe' | 'unprotected' | 'unavailable' | 'identity' | 'failed'
export interface GitFail { ok: false; problem: GitProblem; message: string }

export interface GitCommitted {
  ok: true
  /** The new commit (12 hex characters), or null when there was nothing to commit. */
  sha: string | null
  /** The branch HEAD is on afterwards (null: detached). */
  branch: string | null
  /** The task branch this call started, if it did. */
  started: string | null
  /** True when the host created the repository in this call. */
  created: boolean
  /** Something the caller should pass on (a task branch that was not started, and why). */
  note: string | null
}

export interface CommitRequest {
  /** The whole subject line, for example `Task 12: add the CSV writer`. */
  subject: string
  /** Workspace-relative folders or files to stage; empty stages every change in the workspace. */
  paths: readonly string[]
  /** Start this task branch first, unless HEAD is on a branch of that task already. */
  branch?: { name: string; task: number } | null
}

/** What the task tools need from git (the suites pass a fake). */
export interface TaskGit {
  commit(workspace: string, session: SessionLike, request: CommitRequest): Promise<GitCommitted | GitFail>
  /**
   * The commit a completed task records: `sha` when it names a commit whose subject starts
   * `Task <id>:`, else the newest such commit reachable from HEAD, else null (also without a
   * repository).
   */
  taskCommit(workspace: string, session: SessionLike, id: number, sha?: string): Promise<{ ok: true; sha: string | null } | GitFail>
}

export interface HostGitOptions {
  spawner: KitSpawner
  /**
   * The sandbox's hold of the repository (see the module comment). The package binds the core's
   * one rule here (`host.guardRepository`: every live session of the workspace, `partial` for a
   * policy without a guard). Absent (suites only): the readings before and after are all there is.
   */
  hold?: (workspace: string, session: SessionLike, signal: AbortSignal) => Promise<RepositoryHold>
  baseEnv?: Record<string, string | undefined>
  /** Test-only environment entries (an identity, an empty global config). */
  extraEnv?: Record<string, string>
  platform?: string
  gitFs?: GitConfigFs
  home?: string
  /**
   * A folder outside every workspace that agent processes cannot write (default: the Cortex home's
   * `aidlc` folder, where the review key lives). The hooks folder and the "no repository" folder
   * git is pointed at are names under it that never exist.
   */
  safeDir?: string
  /**
   * The folders outside the workspace that agent processes of it may write (the sandbox policies'
   * extra writable roots, as the kit runner gets them). A repository above the workspace that lies
   * in one of them is read like the workspace's own: its config can be planted by an agent, so it
   * is scanned and held before any git process (hand-off H4-5). Must not throw. Absent: none.
   */
  writableRoots?: (workspace: string) => readonly string[]
  /**
   * Where git runs: never the workspace, and never a folder agent processes may write. Default:
   * the folder of the running program (the temp folder is writable for confined agents).
   */
  cwd?: string
  /** Per git process (default 120 s). */
  timeoutMs?: number
}

/** Settings forced on the command line (they win over the repository's and the person's config). */
export const GIT_FORCED_ARGS: readonly string[] = [
  '-c', 'commit.gpgsign=false',
  '-c', 'gc.auto=0',
  '-c', 'maintenance.auto=false',
  '-c', 'user.useConfigOnly=true',
  '-c', 'core.editor=true',
  '-c', 'core.quotePath=false',
  '-c', 'advice.detachedHead=false',
]

export const SHA_LENGTH = 12
const TIMEOUT_MS = 120_000
const OUT_CAP = 4 << 20
const ERR_CAP = 1 << 16

const tail = (text: string, lines = 4): string => text.split(/\r?\n/u).map(part => part.trim()).filter(part => part !== '').slice(-lines).join(' ').slice(0, 400)

/** True when `branch` is a kit task branch of task `id` (`f/task-12-slug`, any one-word prefix). */
export function isTaskBranch(branch: string, id: number): boolean {
  return new RegExp(`^[a-z]+/task-0*${String(id)}(?:-|$)`, 'u').test(branch)
}

/** The kit's branch prefix for a task type (standards 9.1): b, h, r, d, else f. */
export function branchPrefix(type: string | undefined): string {
  switch ((type ?? '').trim().toLowerCase()) {
    case 'bug fix': return 'b'
    case 'hotfix': return 'h'
    case 'refactor': return 'r'
    case 'documentation': return 'd'
    default: return 'f'
  }
}

/** `f/task-12-add-the-csv-writer` from the task file name (`task-12-add-the-csv-writer.md`). */
export function taskBranchName(type: string | undefined, id: number, fileName: string): string {
  const slug = fileName.replace(/\.md$/u, '').replace(/^task-\d+-?/u, '').replace(/[^a-z0-9-]/gu, '').slice(0, 48).replace(/-+$/u, '')
  return `${branchPrefix(type)}/task-${String(id)}${slug === '' ? '' : `-${slug}`}`
}

/** One line for a commit subject: no line breaks or control characters, at most `max` characters. */
export function subjectLine(text: string, max = 160): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u001f\u007f]+/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, max).trim()
}

type Run = (args: readonly string[], stdin?: string) => Promise<SpawnResult>

interface Opened {
  ok: true
  root: string
  pin: GitPin & { workTree: string }
  created: boolean
  git: Run
}

export class HostGit implements TaskGit {
  private readonly platform: string
  private readonly safeDir: string
  private readonly cwd: string
  /** The kit's owner question (one rule for the kit runner and this file; answers are remembered for a short time). */
  private readonly ownerCheck: GitOwnerCheck

  constructor(private readonly options: HostGitOptions) {
    this.platform = options.platform ?? process.platform
    this.safeDir = options.safeDir ?? dirname(reviewKeyFile())
    this.cwd = options.cwd ?? dirname(process.execPath)
    this.ownerCheck = createGitOwnerCheck({
      spawner: options.spawner, platform: this.platform,
      ...options.baseEnv === undefined ? {} : { baseEnv: options.baseEnv },
      ...options.extraEnv === undefined ? {} : { extraEnv: options.extraEnv },
    })
  }

  private inspect(root: string): GitInspection {
    return inspectWorkspaceGit(root, {
      ...this.options.gitFs === undefined ? {} : { fs: this.options.gitFs },
      home: this.options.home ?? homedir(), platform: this.platform,
      writableRoots: this.writableRoots(root),
    })
  }

  /** The extra writable folders of the workspace's agents; a port that throws counts as none here (the hold still decides). */
  private writableRoots(root: string): readonly string[] {
    try { return this.options.writableRoots?.(root) ?? [] } catch { return [] }
  }

  /** One git process: hardened environment, pinned to `pin` (undefined: git looks itself, for `init`). */
  private async exec(root: string, pin: GitPin | undefined, args: readonly string[], stdin?: string): Promise<SpawnResult> {
    // The extra writable folders too: a PATH entry inside one is never searched for git (R3-3).
    const { env, unset } = kitProcessEnv({
      writableRoots: this.writableRoots(root),
      base: this.options.baseEnv ?? process.env, ownsBaseEnv: this.options.spawner.ownsBaseEnv, workspace: root, platform: this.platform,
      hooksDir: join(this.safeDir, NO_HOOKS_DIR),
      ...pin === undefined ? {} : { git: { pin, noGitDir: join(this.safeDir, NO_GIT_DIR) } },
      ...this.options.extraEnv === undefined ? {} : { extra: this.options.extraEnv },
    })
    const controller = new AbortController()
    const timer = setTimeout(() => { controller.abort() }, this.options.timeoutMs ?? TIMEOUT_MS)
    try {
      return await this.options.spawner.run({
        argv: ['git', ...GIT_FORCED_ARGS, ...args], cwd: this.cwd, env,
        ...unset.length === 0 ? {} : { unset },
        ...stdin === undefined ? {} : { stdin },
        signal: controller.signal, maxStdout: OUT_CAP, maxStderr: ERR_CAP,
      })
    } catch (error) {
      return { code: null, signal: null, stdout: '', stderr: '', truncated: false, error: String(error) }
    } finally {
      clearTimeout(timer)
    }
  }

  private refused(what: string, result: SpawnResult): GitFail {
    if (result.code === null) {
      return { ok: false, problem: 'unavailable', message: `git could not be started or did not finish (${tail(result.error ?? 'no exit code', 2)}), so nothing was committed.` }
    }
    return { ok: false, problem: 'failed', message: `git could not ${what}: ${tail(result.stderr) || tail(result.stdout) || `exit code ${String(result.code)}`}` }
  }

  /**
   * Read the settings, create the repository when asked and there is none, hold it, read again,
   * and give a runner pinned to what was read. `none` when there is no repository and none was asked for.
   */
  private async open(workspace: string, session: SessionLike, create: boolean): Promise<Opened | GitFail | { ok: 'none' }> {
    const root = resolve(workspace)
    const unsafe = (message: string): GitFail => ({ ok: false, problem: 'unsafe', message })
    let seen = this.inspect(root)
    if (!seen.scan.ok) return unsafe(seen.scan.reason.message)
    let created = false
    if (seen.pin === null && seen.unverified === null) {
      if (!create) return { ok: 'none' }
      // No repository git would use: the host starts one (never the model's shell).
      const made = await this.exec(root, undefined, ['init', '-q', '--', root])
      if (made.code !== 0) return this.refused('create the repository', made)
      created = true
      seen = this.inspect(root)
      if (!seen.scan.ok) return unsafe(seen.scan.reason.message)
      if (seen.pin === null || seen.pin.enclosing || seen.pin.workTree === null || !sameGitFolder(seen.pin.workTree, root, this.platform)) {
        return unsafe('Cortex created a git repository in this workspace, but git would not use it as the repository of the workspace. Nothing was committed.')
      }
    }
    if (seen.owned || seen.unregistered.length > 0) {
      let held: RepositoryHold
      const controller = new AbortController()
      const timer = setTimeout(() => { controller.abort() }, this.options.timeoutMs ?? TIMEOUT_MS)
      try {
        const ask = this.options.hold
        held = ask === undefined ? 'not-needed' : await Promise.race([
          ask(root, session, controller.signal),
          new Promise<never>((_resolve, reject) => { controller.signal.addEventListener('abort', () => { reject(new Error('the sandbox did not answer in time')) }, { once: true }) }),
        ])
      } catch (error) {
        return unsafe(`Cortex could not protect the git settings of this repository before committing (${tail(error instanceof Error ? error.message : String(error), 2)}). Nothing was committed. Try again in a moment.`)
      } finally {
        clearTimeout(timer)
      }
      if (held === 'full') {
        seen = this.inspect(root)
        if (!seen.scan.ok) return unsafe(seen.scan.reason.message)
        if (seen.unregistered.length > 0) {
          const list = `${seen.unregistered.slice(0, 3).join(', ')}${seen.unregistered.length > 3 ? ` and ${String(seen.unregistered.length - 3)} more` : ''}`
          return unsafe(`Nothing was committed: this repository lists nested repositories that no .gitmodules registers (${list}), and the sandbox does not protect their git settings. The person registers them as submodules or removes them from the index (git rm --cached <path>).`)
        }
      } else if (held !== 'not-needed') {
        return { ok: false, problem: 'unprotected', message: 'The host cannot commit here: the sandbox on this system cannot keep agent processes away from the git settings of this repository.' }
      }
    }
    let pin = seen.pin
    if (pin === null && seen.unverified !== null) {
      // A repository above the workspace whose owner is not known: git decides (safe.directory).
      const accepted = await this.ownerCheck({ target: seen.unverified, workspace: root, cwd: this.cwd, hooksDir: join(this.safeDir, NO_HOOKS_DIR), writableRoots: this.writableRoots(root) }, new AbortController().signal)
      if (accepted) pin = seen.unverified
    }
    if (pin === null) {
      return { ok: false, problem: 'failed', message: 'The git repository above this workspace is not one git accepts for this user (safe.directory), so nothing was committed there.' }
    }
    const workTree = pin.workTree
    if (workTree === null) return { ok: false, problem: 'failed', message: 'The repository of this workspace is bare (it has no work tree), so there is nothing to commit.' }
    const pinned = { ...pin, workTree }
    return { ok: true, root, pin: pinned, created, git: (args, stdin) => this.exec(root, pinned, args, stdin) }
  }

  /** The reading after the last git process: a change while git ran voids the result. */
  private changed(root: string): GitFail | null {
    const after = this.inspect(root).scan
    return after.ok ? null : { ok: false, problem: 'unsafe', message: `The git settings of this repository changed while Cortex committed. ${after.reason.message}` }
  }

  /** Pathspecs from the top of the work tree for workspace-relative paths (the whole workspace when empty). */
  private specs(opened: Opened, paths: readonly string[]): string[] | null {
    const base = relative(opened.pin.workTree, opened.root).split(/[\\/]/u).filter(part => part !== '')
    if (base.includes('..') || isAbsolute(relative(opened.pin.workTree, opened.root))) return null
    const out: string[] = []
    for (const path of paths.length === 0 ? [''] : paths) {
      const parts = path.split(/[\\/]/u).filter(part => part !== '' && part !== '.')
      if (parts.includes('..')) return null
      const full = [...base, ...parts].join('/')
      out.push(full === '' ? ':(top)' : `:(top,literal)${full}`)
    }
    return out
  }

  async commit(workspace: string, session: SessionLike, request: CommitRequest): Promise<GitCommitted | GitFail> {
    const subject = subjectLine(request.subject)
    if (subject === '') return { ok: false, problem: 'failed', message: 'A commit needs a subject.' }
    const opened = await this.open(workspace, session, true)
    if (opened.ok !== true) return opened.ok === 'none' ? { ok: false, problem: 'failed', message: 'This workspace has no git repository.' } : opened
    const result = await this.commitIn(opened, subject, request)
    return this.changed(opened.root) ?? result
  }

  private async commitIn(opened: Opened, subject: string, request: CommitRequest): Promise<GitCommitted | GitFail> {
    const { git } = opened
    const specs = this.specs(opened, request.paths)
    if (specs === null) return { ok: false, problem: 'failed', message: 'A path to commit lies outside the workspace.' }
    // Who commits: never a guessed identity (user.useConfigOnly is forced).
    const identity = await git(['var', 'GIT_COMMITTER_IDENT'])
    if (identity.code === null) return this.refused('run', identity)
    if (identity.code !== 0) {
      return { ok: false, problem: 'identity', message: 'git has no user.name and user.email, so nothing was committed. The person sets them (git config --global user.name and user.email).' }
    }
    const head = await git(['rev-parse', '-q', '--verify', 'HEAD^{commit}'])
    if (head.code === null) return this.refused('run', head)
    if (head.code !== 0) {
      // No commit yet: the kit exempts this subject, and task branches get a base.
      const first = await git(['commit', '-q', '--no-verify', '--allow-empty', '--cleanup=whitespace', '-F', '-'], 'Initial commit\n')
      if (first.code !== 0) return this.refused('make the first commit', first)
    }
    const current = await git(['symbolic-ref', '--short', '-q', 'HEAD'])
    let branch = current.code === 0 && current.stdout.trim() !== '' ? current.stdout.trim() : null
    let started: string | null = null
    let note: string | null = null
    const wanted = request.branch ?? null
    if (wanted !== null && /^[a-z]+\/task-\d+[a-z0-9-]*$/u.test(wanted.name) && (branch === null || !isTaskBranch(branch, wanted.task))) {
      if (branch === null) {
        note = 'HEAD is detached, so no task branch was started; the commit is on the detached HEAD.'
      } else {
        const exists = await git(['show-ref', '--verify', '--quiet', `refs/heads/${wanted.name}`])
        if (exists.code === 0) {
          note = `The branch ${wanted.name} exists already and is not checked out; the work stays on ${branch}.`
        } else {
          // A new branch at HEAD: the work tree is not touched.
          const made = await git(['checkout', '-q', '-b', wanted.name])
          if (made.code === 0) { started = wanted.name; branch = wanted.name } else note = `The branch ${wanted.name} could not be started (${tail(made.stderr, 2) || 'git refused'}); the work stays on ${branch}.`
        }
      }
    }
    const add = await git(['add', '-A', '--', ...specs])
    if (add.code !== 0) return this.refused('stage the changes', add)
    // A repository an agent cloned into the workspace is never committed as a link: the kit and the
    // sandbox refuse a repository that lists nested repositories nothing registers.
    const raw = await git(['diff', '--cached', '--raw', '--no-renames', '--no-ext-diff', '--no-textconv', '--diff-filter=A', '-z'])
    if (raw.code === 0 && !raw.truncated) {
      const parts = raw.stdout.split('\0')
      const links: string[] = []
      for (let i = 0; i + 1 < parts.length; i += 2) {
        if ((parts[i] ?? '').split(' ')[1] === '160000' && parts[i + 1] !== '') links.push(parts[i + 1] as string)
      }
      if (links.length > 0) {
        const dropped = await git(['rm', '--cached', '-q', '--', ...links.slice(0, 200).map(path => `:(top,literal)${path}`)])
        if (dropped.code !== 0 || links.length > 200) return this.refused('leave out the nested repositories in the workspace', dropped)
        note = `${note === null ? '' : `${note} `}Not committed: the nested git repositories ${links.slice(0, 3).join(', ')}${links.length > 3 ? ` and ${String(links.length - 3)} more` : ''}.`
      }
    }
    const staged = await git(['diff', '--cached', '--quiet', '--no-ext-diff', '--no-textconv'])
    if (staged.code === 0) return { ok: true, sha: null, branch, started, created: opened.created, note }
    if (staged.code !== 1) return this.refused('read what is staged', staged)
    const done = await git(['commit', '-q', '--no-verify', '--cleanup=whitespace', '-F', '-'], `${subject}\n`)
    if (done.code !== 0) return this.refused('commit', done)
    const sha = await git(['rev-parse', '--verify', 'HEAD^{commit}'])
    const hex = sha.stdout.trim().toLowerCase()
    if (sha.code !== 0 || !/^[0-9a-f]{40,64}$/u.test(hex)) return this.refused('read the new commit', sha)
    return { ok: true, sha: hex.slice(0, SHA_LENGTH), branch, started, created: opened.created, note }
  }

  async taskCommit(workspace: string, session: SessionLike, id: number, sha?: string): Promise<{ ok: true; sha: string | null } | GitFail> {
    const opened = await this.open(workspace, session, false)
    if (opened.ok === 'none') return { ok: true, sha: null }
    if (opened.ok !== true) return opened
    const own = new RegExp(`^Task\\s+0*${String(id)}:`, 'u')
    let found: string | null = null
    const given = (sha ?? '').trim().toLowerCase()
    if (/^[0-9a-f]{7,64}$/u.test(given)) {
      const named = await opened.git(['log', '-1', '--no-show-signature', '--format=%H%x09%s', `${given}^{commit}`, '--'])
      const [hex, ...rest] = named.stdout.trim().split('\t')
      if (named.code === 0 && hex !== undefined && /^[0-9a-f]{40,64}$/u.test(hex) && own.test(rest.join('\t'))) found = hex.slice(0, Math.max(SHA_LENGTH, Math.min(given.length, 40)))
    }
    if (found === null) {
      const last = await opened.git(['log', '-1', '--no-show-signature', '--format=%H', '-E', `--grep=^Task +0*${String(id)}:`, 'HEAD', '--'])
      if (last.code === null) return this.refused('run', last)
      const hex = last.stdout.trim().toLowerCase()
      if (last.code === 0 && /^[0-9a-f]{40,64}$/u.test(hex)) found = hex.slice(0, SHA_LENGTH)
    }
    return this.changed(opened.root) ?? { ok: true, sha: found }
  }
}
