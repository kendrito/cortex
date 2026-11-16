// Host-side git of the task tools (src/host/agents/git.ts, fix L1-aw1) on a real temporary folder
// with the real git: a workspace without a repository gets one from the host; commits go through
// the kit runner's safety path (settings read before and after, the sandbox hold, the hardened
// and pinned environment, never the workspace as the current folder); a repository whose config
// names a filter program, or one the sandbox cannot hold, starts no git process at all.
// Skipped where git is not installed. Nothing touches the network or the person's git config.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { nodeSpawner } from '../../src/kit/index.js'
import type { KitSpawner, RepositoryHold, SpawnRequest } from '../../src/kit/index.js'
import { GIT_FORCED_ARGS, HostGit, branchPrefix, isTaskBranch, subjectLine, taskBranchName } from '../../src/host/agents/git.js'
import type { GitCommitted, GitFail, HostGitOptions } from '../../src/host/agents/git.js'
import { hostHold } from '../../src/host/agents/index.js'
import type { AidlcHost } from '../../src/host/internal.js'
import { setupAgents } from './helpers.js'

const HAS_GIT = spawnSync('git', ['--version'], { encoding: 'utf8' }).status === 0
const SESSION = { id: 'root-session', header: {} }

interface Rig {
  root: string
  ws: string
  requests: SpawnRequest[]
  holds: string[]
  git(hold?: RepositoryHold | Error | NonNullable<HostGitOptions['hold']>): HostGit
  /** Plain git in the workspace (reads, and test setup with a fixed identity). */
  raw(...args: string[]): { status: number | null; out: string }
  done(): void
}

function rig(options: { identity?: boolean; sub?: string; writableRoots?: (root: string) => readonly string[]; cwd?: boolean } = {}): Rig {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'aidlc-agents-git-')))
  // `sub`: the workspace is a folder inside `ws-parent`, which may hold a repository above it.
  const ws = options.sub === undefined ? join(root, 'ws') : join(root, 'ws-parent', options.sub)
  const safe = join(root, 'safe')
  const cwd = join(root, 'cwd')
  for (const dir of [ws, safe, cwd]) mkdirSync(dir, { recursive: true })
  const config = join(root, 'gitconfig')
  writeFileSync(config, options.identity === false ? '' : '[user]\n\tname = Test Person\n\temail = test@example.com\n')
  const requests: SpawnRequest[] = []
  const holds: string[] = []
  const real = nodeSpawner()
  const spawner: KitSpawner = { ownsBaseEnv: real.ownsBaseEnv, run: request => { requests.push(request); return real.run(request) } }
  const env = { ...process.env, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1' }
  return {
    root, ws, requests, holds,
    git: hold => new HostGit({
      spawner, safeDir: safe, home: root,
      ...options.cwd === false ? {} : { cwd },
      ...options.writableRoots === undefined ? {} : { writableRoots: () => options.writableRoots!(root) },
      extraEnv: { GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1' },
      ...hold === undefined ? {} : {
        hold: async (workspace, session, signal) => {
          holds.push(workspace)
          if (hold instanceof Error) throw hold
          return typeof hold === 'function' ? hold(workspace, session, signal) : hold
        },
      },
    }),
    raw: (...args) => {
      const result = spawnSync('git', ['-C', ws, '-c', 'user.name=Setup', '-c', 'user.email=setup@example.com', ...args], { encoding: 'utf8', env })
      return { status: result.status, out: `${result.stdout ?? ''}`.trim() }
    },
    done: () => { rmSync(root, { recursive: true, force: true }) },
  }
}

const committed = (result: GitCommitted | GitFail): GitCommitted => {
  assert.equal(result.ok, true, result.ok ? '' : result.message)
  return result as GitCommitted
}
const refused = (result: GitCommitted | GitFail | { ok: true; sha: string | null }): GitFail => {
  assert.equal(result.ok, false)
  return result as GitFail
}

test('branch names and subjects follow the kit convention', () => {
  assert.equal(taskBranchName('Feature', 12, 'task-12-add-the-csv-writer.md'), 'f/task-12-add-the-csv-writer')
  assert.equal(taskBranchName('Bug Fix', 3, 'task-3-orphans.md'), 'b/task-3-orphans')
  assert.equal(taskBranchName(undefined, 7, 'task-7-.md'), 'f/task-7')
  assert.deepEqual(['Hotfix', 'Refactor', 'Documentation', 'Infrastructure', 'bug fix'].map(branchPrefix), ['h', 'r', 'd', 'f', 'b'])
  assert.equal(isTaskBranch('f/task-12-add-the-csv-writer', 12), true)
  assert.equal(isTaskBranch('b/task-012', 12), true)
  assert.equal(isTaskBranch('f/task-120-other', 12), false)
  assert.equal(isTaskBranch('main', 12), false)
  assert.equal(subjectLine('  Task 1:\n add\tthe writer  '), 'Task 1: add the writer')
  assert.equal(subjectLine('x'.repeat(400)).length, 160)
  assert.ok(GIT_FORCED_ARGS.includes('commit.gpgsign=false') && GIT_FORCED_ARGS.includes('user.useConfigOnly=true'))
})

test('a workspace without a repository: the host creates it, starts the task branch and commits; no hook runs', { skip: !HAS_GIT }, async () => {
  const r = rig()
  try {
    mkdirSync(join(r.ws, 'aidlc', 'tasks'), { recursive: true })
    mkdirSync(join(r.ws, 'src'), { recursive: true })
    writeFileSync(join(r.ws, 'aidlc', 'tasks', 'task-1-greeting.md'), '# Task 1: Greeting\n')
    writeFileSync(join(r.ws, 'src', 'greet.txt'), 'hello\n')
    const git = r.git('full')
    const start = committed(await git.commit(r.ws, SESSION, { subject: 'Task 1: start work', paths: ['aidlc'], branch: { name: 'f/task-1-greeting', task: 1 } }))
    assert.equal(start.created, true)
    assert.equal(start.started, 'f/task-1-greeting')
    assert.equal(start.branch, 'f/task-1-greeting')
    assert.match(start.sha ?? '', /^[0-9a-f]{12}$/u)
    assert.deepEqual(r.raw('log', '--format=%s').out.split('\n'), ['Task 1: start work', 'Initial commit'])
    assert.match(r.raw('status', '--porcelain').out, /^\?\? src\/$/u, 'only the lifecycle folder was staged')
    // The repository was held after it existed, and the hold names the workspace.
    assert.deepEqual(r.holds, [r.ws])
    // Every process: outside the workspace, hooks pointed at nothing, signing off; after the init, pinned.
    for (const request of r.requests) {
      assert.notEqual(request.cwd, r.ws)
      assert.equal(request.argv[0], 'git')
      assert.ok(request.argv.includes('commit.gpgsign=false'))
      assert.equal(request.env.GIT_CONFIG_KEY_1, 'core.hooksPath')
      assert.equal(existsSync(request.env.GIT_CONFIG_VALUE_1 ?? ''), false)
    }
    assert.equal(r.requests[0]!.argv.includes('init'), true)
    assert.equal(r.requests[0]!.env.GIT_DIR, undefined)
    for (const request of r.requests.slice(1)) assert.equal(realpathSync.native(request.env.GIT_DIR ?? ''), realpathSync.native(join(r.ws, '.git')))
    // A hook that would refuse every commit is never started.
    mkdirSync(join(r.ws, '.git', 'hooks'), { recursive: true })
    writeFileSync(join(r.ws, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nexit 1\n')
    chmodSync(join(r.ws, '.git', 'hooks', 'pre-commit'), 0o755)
    const work = committed(await git.commit(r.ws, SESSION, { subject: 'Task 1: add the greeting', paths: [], branch: { name: 'f/task-1-greeting', task: 1 } }))
    assert.equal(work.created, false)
    assert.equal(work.started, null, 'already on a branch of the task')
    assert.match(work.sha ?? '', /^[0-9a-f]{12}$/u)
    assert.equal(r.raw('status', '--porcelain').out, '')
    assert.equal(r.raw('log', '-1', '--format=%s').out, 'Task 1: add the greeting')
    // Nothing changed: no commit, and the newest commit of the task is the one a close records.
    const again = committed(await git.commit(r.ws, SESSION, { subject: 'Task 1: again', paths: [] }))
    assert.equal(again.sha, null)
    assert.deepEqual(await git.taskCommit(r.ws, SESSION, 1), { ok: true, sha: work.sha })
    assert.deepEqual(await git.taskCommit(r.ws, SESSION, 1, 'deadbeef'), { ok: true, sha: work.sha }, 'a sha that names no commit of the task is not used')
    const named = await git.taskCommit(r.ws, SESSION, 1, start.sha!)
    assert.deepEqual(named, { ok: true, sha: start.sha }, 'a named commit of the task is used')
    assert.deepEqual(await git.taskCommit(r.ws, SESSION, 2), { ok: true, sha: null })
    // The next task starts its own branch at HEAD; the work tree is not touched.
    writeFileSync(join(r.ws, 'aidlc', 'tasks', 'task-2-farewell.md'), '# Task 2: Farewell\n')
    const next = committed(await git.commit(r.ws, SESSION, { subject: 'Task 2: start work', paths: ['aidlc'], branch: { name: 'f/task-2-farewell', task: 2 } }))
    assert.equal(next.started, 'f/task-2-farewell')
    assert.equal(r.raw('rev-parse', '--abbrev-ref', 'HEAD').out, 'f/task-2-farewell')
  } finally {
    r.done()
  }
})

test('a repository whose config names a filter program is refused before any git process starts', { skip: !HAS_GIT }, async () => {
  const r = rig()
  try {
    assert.equal(r.raw('init', '-q').status, 0)
    writeFileSync(join(r.ws, 'a.txt'), 'a\n')
    appendFileSync(join(r.ws, '.git', 'config'), '[filter "x"]\n\tclean = evil-program\n')
    const git = r.git('full')
    const fail = refused(await git.commit(r.ws, SESSION, { subject: 'Task 1: a', paths: [] }))
    assert.equal(fail.problem, 'unsafe')
    assert.match(fail.message, /filter/iu)
    assert.equal(refused(await git.taskCommit(r.ws, SESSION, 1)).problem, 'unsafe')
    assert.equal(r.requests.length, 0, 'no git process')
    assert.equal(r.holds.length, 0)
    assert.notEqual(r.raw('rev-parse', '-q', '--verify', 'HEAD').status, 0, 'nothing was committed')
  } finally {
    r.done()
  }
})

test('a repository above the workspace inside an extra writable folder is read like its own: a filter is refused with no git process, a partial hold gives unprotected (H4-5)', { skip: !HAS_GIT }, async () => {
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1' }
  const above = (r: Rig, filter: boolean): string => {
    const parent = join(r.root, 'ws-parent')
    assert.equal(spawnSync('git', ['-C', parent, 'init', '-q'], { encoding: 'utf8', env }).status, 0)
    if (filter) appendFileSync(join(parent, '.git', 'config'), '[filter "x"]\n\tclean = evil-program\n')
    writeFileSync(join(r.ws, 'a.txt'), 'a\n')
    return parent
  }
  // The agents may write the folder that holds the enclosing repository: its config counts.
  const planted = rig({ sub: 'app', writableRoots: root => [join(root, 'ws-parent')] })
  try {
    above(planted, true)
    const fail = refused(await planted.git('full').commit(planted.ws, SESSION, { subject: 'Task 1: a', paths: [] }))
    assert.equal(fail.problem, 'unsafe')
    assert.match(fail.message, /filter/iu)
    assert.equal(planted.requests.length, 0, 'no git process')
  } finally {
    planted.done()
  }
  // The same repository without a planted program, and a sandbox that cannot hold it: the hold is asked, no git process.
  const partial = rig({ sub: 'app', writableRoots: root => [join(root, 'ws-parent')] })
  try {
    above(partial, false)
    const fail = refused(await partial.git('partial').commit(partial.ws, SESSION, { subject: 'Task 1: a', paths: [] }))
    assert.equal(fail.problem, 'unprotected')
    assert.deepEqual(partial.holds, [partial.ws], 'the hold was asked')
    assert.equal(partial.requests.length, 0, 'no git process')
  } finally {
    partial.done()
  }
  // No extra writable folder: the enclosing repository is not the agents' to write, so nothing changes
  // (no hold is asked for it, as before).
  const plain = rig({ sub: 'app' })
  try {
    above(plain, true)
    const result = await plain.git('partial').commit(plain.ws, SESSION, { subject: 'Task 1: a', paths: [] })
    assert.deepEqual(plain.holds, [], 'no hold for a repository the agents cannot write')
    if (!result.ok) assert.notEqual(result.problem, 'unprotected')
  } finally {
    plain.done()
  }
})

test('git runs in the folder of the running program by default, never in the temp folder or the workspace (R2-8)', { skip: !HAS_GIT }, async () => {
  const r = rig({ cwd: false })
  try {
    writeFileSync(join(r.ws, 'a.txt'), 'a\n')
    committed(await r.git().commit(r.ws, SESSION, { subject: 'Task 1: a', paths: [] }))
    assert.ok(r.requests.length > 0)
    for (const request of r.requests) assert.equal(request.cwd, dirname(process.execPath))
  } finally {
    r.done()
  }
})

test('the hold of a host commit is the one rule of the core: a policy service without a sandbox guard gives unprotected and no git process (H4-8)', { skip: !HAS_GIT }, async () => {
  const r = rig()
  try {
    assert.equal(r.raw('init', '-q').status, 0)
    writeFileSync(join(r.ws, 'a.txt'), 'a\n')
    // Confined agents (a policy) and nothing that can hold the repository against them.
    const confined = await setupAgents({ services: { sandboxPolicy: { resolve: () => ({ mode: 'workspace-write' }) } } })
    const fail = refused(await r.git(hostHold(confined.setup.runtime)).commit(r.ws, SESSION, { subject: 'Task 1: a', paths: [] }))
    assert.equal(fail.problem, 'unprotected')
    assert.equal(r.requests.length, 0, 'no git process')
    assert.deepEqual(r.holds, [r.ws])
    // The core is asked with the workspace and the signal; its answer is passed on, and anything
    // that is not one of the three answers counts as partial.
    const asked: unknown[][] = []
    const answering = (answer: string): AidlcHost => ({ guardRepository: async (...args: unknown[]) => { asked.push(args); return answer } }) as unknown as AidlcHost
    const signal = new AbortController().signal
    assert.equal(await hostHold(answering('full'))('C:/ws', SESSION, signal), 'full')
    assert.deepEqual(asked, [['C:/ws', signal]])
    assert.equal(await hostHold(answering('not-needed'))('C:/ws', SESSION, signal), 'not-needed')
    assert.equal(await hostHold(answering('none'))('C:/ws', SESSION, signal), 'partial')
    // A host that cannot say never lets the host commit.
    assert.equal(await hostHold({} as AidlcHost)('C:/ws', SESSION, signal), 'partial')
    // A profile with no sandbox at all (neither service): nothing confines the agents, the commit is made.
    const open = await setupAgents()
    const made = committed(await r.git(hostHold(open.setup.runtime)).commit(r.ws, SESSION, { subject: 'Task 1: a', paths: [] }))
    assert.match(made.sha ?? '', /^[0-9a-f]{12}$/u)
  } finally {
    r.done()
  }
})

test('a sandbox that cannot hold the repository, or fails, starts no git process', { skip: !HAS_GIT }, async () => {
  const r = rig()
  try {
    assert.equal(r.raw('init', '-q').status, 0)
    writeFileSync(join(r.ws, 'a.txt'), 'a\n')
    const partial = refused(await r.git('partial').commit(r.ws, SESSION, { subject: 'Task 1: a', paths: [] }))
    assert.equal(partial.problem, 'unprotected')
    const broken = refused(await r.git(new Error('a guarded path is held open')).commit(r.ws, SESSION, { subject: 'Task 1: a', paths: [] }))
    assert.equal(broken.problem, 'unsafe')
    assert.match(broken.message, /held open/u)
    assert.equal(r.requests.length, 0)
    // Agent processes unconfined by choice: nothing to hold, the commit is made.
    const made = committed(await r.git('not-needed').commit(r.ws, SESSION, { subject: 'Task 1: a', paths: [] }))
    assert.match(made.sha ?? '', /^[0-9a-f]{12}$/u)
    assert.equal(made.created, false)
  } finally {
    r.done()
  }
})

test('git without a name and email: nothing is committed, not even the first commit', { skip: !HAS_GIT }, async () => {
  const r = rig({ identity: false })
  try {
    writeFileSync(join(r.ws, 'a.txt'), 'a\n')
    const fail = refused(await r.git('full').commit(r.ws, SESSION, { subject: 'Task 1: a', paths: [] }))
    assert.equal(fail.problem, 'identity')
    assert.match(fail.message, /user\.name and user\.email/u)
    assert.notEqual(r.raw('rev-parse', '-q', '--verify', 'HEAD').status, 0)
  } finally {
    r.done()
  }
})

test('a repository cloned into the workspace is never committed as a link', { skip: !HAS_GIT }, async () => {
  const r = rig()
  try {
    assert.equal(r.raw('init', '-q').status, 0)
    const nested = join(r.ws, 'vendor', 'lib')
    mkdirSync(nested, { recursive: true })
    writeFileSync(join(nested, 'lib.txt'), 'lib\n')
    assert.equal(r.raw('-C', nested, 'init', '-q').status, 0)
    assert.equal(r.raw('-C', nested, 'add', '-A').status, 0)
    assert.equal(r.raw('-C', nested, 'commit', '-q', '-m', 'Initial commit').status, 0)
    writeFileSync(join(r.ws, 'a.txt'), 'a\n')
    const made = committed(await r.git('full').commit(r.ws, SESSION, { subject: 'Task 1: a', paths: [] }))
    assert.match(made.sha ?? '', /^[0-9a-f]{12}$/u)
    assert.match(made.note ?? '', /nested git repositories vendor\/lib/u)
    const listed = r.raw('ls-files', '-s').out
    assert.match(listed, /\ta\.txt$/mu)
    assert.doesNotMatch(listed, /^160000 /mu)
  } finally {
    r.done()
  }
})
