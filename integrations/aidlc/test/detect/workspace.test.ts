import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { summarizeEntries } from '../../src/detect/index.js'
import { countNewlines, createSummaryCache, GIT_FIRST_PATH_SHARE, gitListCommand, gitListingAllowed, gitPaths, hasRepository, listWorkspacePaths, neverHooksDir, spreadOrder, summarizeWorkspace, tailMs, walkPaths } from '../../src/detect/scan.js'
import type { LineCount, PathListing } from '../../src/detect/scan.js'
import { countLines } from '../../src/campaign/util.js'
import { GIT_NO_FETCH_ENV } from '../../src/kit/constants.js'
import { fixtureA, fixtureB, fixtureC, fixtureD, fixtureE } from './fixtures/workspaces.js'

// ---------------------------------------------------------------------------------------------
// Pure aggregation

test('fixtures summarize as maps/translation.md section 4 describes them', () => {
  const a = fixtureA()
  assert.deepEqual(a.languages.map(language => [language.id, language.files, language.lines, language.estimated]), [['cpp', 312, 48_210, false]])
  assert.deepEqual(a.buildSystems, ['CMake'])
  assert.deepEqual(a.buildFiles, ['CMakeLists.txt'])
  assert.deepEqual(a.testFrameworks, ['GoogleTest'])
  const c = fixtureC()
  assert.deepEqual(c.languages.map(language => [language.id, language.files, language.lines]), [['javascript', 400, 30_000]])
  assert.deepEqual(c.testFrameworks, ['Jest'])
  assert.deepEqual(c.buildFiles, ['package.json'])
  assert.deepEqual(fixtureD().languages, [])
  assert.deepEqual(fixtureE().aidlc, { present: true, taskFiles: 3 })
})

test('headers go to C++ when C++ sources are at least as many as C sources, else to C', () => {
  const cpp = summarizeEntries([{ path: 'a.cpp', lines: 10 }, { path: 'a.h', lines: 5 }, { path: 'b.c', lines: 3 }])
  assert.deepEqual(cpp.languages.map(language => [language.id, language.files]), [['cpp', 2], ['c', 1]])
  const c = summarizeEntries([{ path: 'a.c', lines: 10 }, { path: 'b.c', lines: 10 }, { path: 'x.h', lines: 5 }, { path: 'y.cc', lines: 1 }])
  assert.deepEqual(c.languages.map(language => [language.id, language.files]), [['c', 3], ['cpp', 1]])
})

test('dependency and build-output folders are not counted; Windows separators are accepted', () => {
  const summary = summarizeEntries([
    { path: 'src\\main.rs', lines: 10 }, { path: 'node_modules/pkg/index.js', lines: 500 }, { path: 'target/debug/build.rs', lines: 9 },
    { path: './lib/util.rs', lines: 5 }, { path: 'vendor/thing.rs', lines: 2 },
  ])
  assert.deepEqual(summary.languages.map(language => [language.id, language.files, language.lines]), [['rust', 3, 17]])
  assert.equal(summary.paths, 3)
})

test('unread files are extrapolated from the read ones and marked estimated', () => {
  const summary = summarizeEntries([{ path: 'a.py', lines: 100 }, { path: 'b.py', lines: 300 }, { path: 'c.py' }, { path: 'd.py' }, { path: 'e.go' }])
  const python = summary.languages.find(language => language.id === 'python')
  assert.deepEqual(python, { id: 'python', name: 'Python', files: 4, lines: 800, estimated: true })
  const go = summary.languages.find(language => language.id === 'go')
  assert.deepEqual(go, { id: 'go', name: 'Go', files: 1, lines: 150, estimated: true })
  assert.deepEqual(summary.code, { files: 5, lines: 950, estimated: true })
})

test('project files, build systems and test frameworks are recognised by name only', () => {
  const summary = summarizeEntries([
    { path: 'Cargo.toml' }, { path: 'app/App.csproj' }, { path: 'ios/App.xcodeproj/project.pbxproj' }, { path: 'tsconfig.json' },
    { path: 'pkg/x_test.go' }, { path: 'tests/test_api.py' }, { path: 'web/a.spec.ts' }, { path: 'vitest.config.ts' },
  ], { dependencies: ['mocha', 'left-pad'] })
  assert.deepEqual(summary.buildFiles, ['*.csproj', '*.xcodeproj', 'Cargo.toml', 'tsconfig.json'])
  assert.deepEqual(summary.buildSystems, ['Cargo', 'MSBuild', 'Xcode'])
  assert.deepEqual(summary.testFrameworks, ['Go test', 'JavaScript tests', 'Mocha', 'Python tests', 'Vitest'])
})

test('spreadOrder visits every path once, round-robin across lists, strided inside each', () => {
  const a = Array.from({ length: 10 }, (_, index) => `a${String(index)}`)
  const b = ['b0', 'b1']
  const order = spreadOrder([a, b])
  assert.equal(order.length, 12)
  assert.equal(new Set(order).size, 12)
  assert.deepEqual(order.slice(0, 4), ['a0', 'b0', 'a7', 'b1'])
})

test('countNewlines counts lines with and without a final newline', () => {
  assert.equal(countNewlines(Buffer.from('')), 0)
  assert.equal(countNewlines(Buffer.from('one')), 1)
  assert.equal(countNewlines(Buffer.from('one\ntwo\n')), 2)
  assert.equal(countNewlines(Buffer.from('one\r\ntwo')), 2)
  assert.equal(countNewlines(new Uint8Array([10, 10, 10])), 3)
})

test('detection counts lines exactly as the campaign inventory does (same rule, same numbers)', () => {
  // The inventory sums `countLines(text)` over the indexed files; the announcement must match it.
  for (const text of ['', 'one', 'one\n', 'one\ntwo', 'one\ntwo\n', 'one\r\ntwo\r\n', '\n\n\n', 'a\n\nb', 'x\r', 'tail\n\n']) {
    assert.equal(countNewlines(Buffer.from(text)), countLines(text), JSON.stringify(text))
  }
})

test('the root package: a manifest at the root and none below it', () => {
  assert.equal(summarizeEntries([{ path: 'package.json' }, { path: 'package-lock.json' }, { path: 'src/a.js', lines: 3 }]).rootPackage, 'package.json')
  assert.equal(fixtureB().rootPackage, 'pyproject.toml')
  assert.equal(fixtureC().rootPackage, 'package.json')
  assert.equal(fixtureA().rootPackage, null, 'CMakeLists.txt is a build file, not a package manifest')
  assert.equal(summarizeEntries([{ path: 'App.csproj' }, { path: 'Program.cs', lines: 9 }]).rootPackage, 'App.csproj')
  assert.equal(summarizeEntries([{ path: 'Gemfile' }, { path: 'app.rb', lines: 9 }]).rootPackage, null, 'a Gemfile lists dependencies, it does not make a package')
  // A monorepo: the root manifest is not one package.
  assert.equal(summarizeEntries([{ path: 'package.json' }, { path: 'packages/a/package.json' }]).rootPackage, null)
  assert.equal(summarizeEntries([{ path: 'Cargo.toml' }, { path: 'crates/core/Cargo.toml' }]).rootPackage, null)
  // Manifests in dependency folders do not count.
  assert.equal(summarizeEntries([{ path: 'package.json' }, { path: 'node_modules/left-pad/package.json' }]).rootPackage, 'package.json')
  // No manifest at the root.
  assert.equal(summarizeEntries([{ path: 'web/package.json' }, { path: 'web/a.js', lines: 3 }]).rootPackage, null)
  assert.equal(fixtureD().rootPackage, null)
  // A truncated listing may not have reached the nested manifests: absence is not proof.
  const cut = summarizeEntries([{ path: 'package.json' }, { path: 'src/a.js', lines: 3 }], { truncated: true })
  assert.equal(cut.truncated, true)
  assert.equal(cut.rootPackage, null, 'a listing cut at the path cap or the time limit never claims one package')
  assert.equal(summarizeEntries([{ path: 'Cargo.toml' }, { path: 'src/lib.rs', lines: 3 }], { truncated: true }).rootPackage, null)
  assert.equal(summarizeEntries([{ path: 'Cargo.toml' }, { path: 'src/lib.rs', lines: 3 }], { truncated: false }).rootPackage, 'Cargo.toml')
})

// ---------------------------------------------------------------------------------------------
// The scan, with injected listing and reading (budget tests)

/** 50,000 workspace paths across languages, directories and project files. */
function fiftyThousand(): string[] {
  const exts = ['.cpp', '.h', '.py', '.ts', '.js', '.rs', '.go', '.java', '.md', '.json', '.png', '.txt']
  const paths: string[] = ['CMakeLists.txt', 'package.json', 'pyproject.toml', 'Cargo.toml']
  for (let index = 0; paths.length < 50_000; index += 1) paths.push(`src/area${String(index % 97)}/part${String(index % 13)}/file${String(index)}${exts[index % exts.length] ?? '.txt'}`)
  return paths
}

test('a 50,000 path workspace is summarized within 1 s', async () => {
  const paths = fiftyThousand()
  const start = performance.now()
  const summary = await summarizeWorkspace('/fixture', {
    listPaths: async (): Promise<PathListing> => ({ paths, source: 'git', truncated: false }),
    countLines: async (path): Promise<LineCount> => ({ lines: 20 + (path.length % 50), estimated: false, bytes: 1000 }),
  })
  const elapsed = performance.now() - start
  console.log(`A06 measure: injected 50,000 path summary ${elapsed.toFixed(0)} ms (summary.elapsedMs ${String(summary.elapsedMs)})`)
  assert.ok(elapsed < 1000, `took ${elapsed.toFixed(0)} ms`)
  assert.equal(summary.paths, 50_000)
  assert.equal(summary.source, 'git')
  assert.ok(summary.elapsedMs <= 1000)
  assert.deepEqual(summary.buildSystems, ['CMake', 'Cargo', 'Python packaging', 'npm'])
  assert.equal(summary.languages.length, 7)
  // 49,996 generated paths, 8 of every 12 extensions are code: 4,166 full cycles of 8 plus 4.
  assert.equal(summary.code.files, 33_332)
})

test('slow reads stop at the budget and the rest is extrapolated', async () => {
  const paths = fiftyThousand()
  let clock = 0
  const summary = await summarizeWorkspace('/fixture', {
    budgetMs: 400,
    now: () => clock,
    listPaths: async (): Promise<PathListing> => { clock += 100; return { paths, source: 'walk', truncated: false } },
    countLines: async (): Promise<LineCount> => { clock += 1; return { lines: 40, estimated: false, bytes: 1600 } },
  })
  assert.ok(summary.elapsedMs <= 400, `elapsed ${String(summary.elapsedMs)}`)
  // A 50,000 path listing keeps a 150 ms tail: reads stop at 400 - 150 = 250 on the fake clock.
  assert.equal(tailMs(50_000), 150)
  assert.equal(summary.elapsedMs, 250)
  assert.ok(summary.languages.every(language => language.estimated), 'every language is marked estimated')
  assert.ok(summary.languages.every(language => language.lines === language.files * 40), 'unread files take the average of the read ones')
})

test('the aggregation tail scales with the listing and with a slow pre-pass', () => {
  assert.equal(tailMs(0), 25)
  assert.equal(tailMs(1000), 25)
  assert.equal(tailMs(25_000), 75)
  assert.equal(tailMs(50_000), 150)
  assert.equal(tailMs(50_000, 60), 240)
})

test('the path cap truncates the listing and says so', async () => {
  const summary = await summarizeWorkspace('/fixture', {
    maxPaths: 1000,
    listPaths: async (): Promise<PathListing> => ({ paths: fiftyThousand(), source: 'git', truncated: false }),
    countLines: async (): Promise<LineCount> => ({ lines: 1, estimated: false, bytes: 1 }),
  })
  assert.equal(summary.paths, 1000)
  assert.equal(summary.truncated, true)
})

test('a listing that throws gives an empty summary, never an exception', async () => {
  const summary = await summarizeWorkspace('/fixture', { listPaths: async () => { throw new Error('boom') } })
  assert.equal(summary.paths, 0)
  assert.equal(summary.truncated, true, 'a failed listing is not known, never an empty workspace')
  assert.deepEqual(summary.languages, [])
})

test('the cache is single-flight per root, expires and can be invalidated', async () => {
  let scans = 0
  let clock = 0
  const cache = createSummaryCache({
    maxAgeMs: 1000,
    now: () => clock,
    listPaths: async (): Promise<PathListing> => { scans += 1; return { paths: ['a.rs'], source: 'git', truncated: false } },
    countLines: async (): Promise<LineCount> => ({ lines: 1, estimated: false, bytes: 1 }),
  })
  const [one, two] = await Promise.all([cache.get('/w'), cache.get('/w')])
  assert.equal(one, two)
  assert.equal(scans, 1)
  clock = 999
  await cache.get('/w')
  assert.equal(scans, 1)
  clock = 1000
  await cache.get('/w')
  assert.equal(scans, 2)
  cache.invalidate('/w')
  await cache.get('/w')
  assert.equal(scans, 3)
  await cache.get('/other')
  cache.invalidate()
  await cache.get('/w')
  assert.equal(scans, 5)
})

// ---------------------------------------------------------------------------------------------
// The real disk: walk, git, line counts

function makeTree(): string {
  const root = mkdtempSync(join(tmpdir(), 'aidlc-detect-'))
  const write = (rel: string, text: string): void => {
    const path = join(root, rel)
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, text)
  }
  for (let index = 0; index < 30; index += 1) write(`src/net/file${String(index)}.cpp`, 'int a;\nint b;\nint c;\n')
  write('src/net/proto.h', 'struct P {};\n')
  write('CMakeLists.txt', 'project(x)\n')
  write('node_modules/dep/index.js', 'x\n'.repeat(1000))
  write('.hidden/secret.cpp', 'x\n')
  write('build/out.cpp', 'x\n')
  write('README.md', '# readme\n')
  write('big/huge.cpp', 'y\n'.repeat(200_000))
  return root
}

test('the bounded walk skips dot, dependency and output folders and counts lines exactly', async () => {
  const root = makeTree()
  try {
    const summary = await summarizeWorkspace(root, { useGit: false, maxFileBytes: 64 * 1024 })
    assert.equal(summary.source, 'walk')
    assert.equal(summary.truncated, false)
    const cpp = summary.languages.find(language => language.id === 'cpp')
    // 30 files of 3 lines, one header of 1 line, and one file over the read cap estimated from its size.
    assert.equal(cpp?.files, 32)
    assert.equal(cpp?.estimated, true)
    assert.ok(cpp !== undefined && cpp.lines >= 91 + 10_000 && cpp.lines <= 91 + 20_000, String(cpp?.lines))
    assert.deepEqual(summary.buildSystems, ['CMake'])
    assert.ok(!summary.languages.some(language => language.id === 'javascript'), 'node_modules is skipped')
    const exact = await summarizeWorkspace(root, { useGit: false })
    assert.equal(exact.languages.find(language => language.id === 'cpp')?.lines, 91 + 200_000)
    const capped = await walkPaths(root, { maxPaths: 5, deadline: Number.POSITIVE_INFINITY, now: () => 0 })
    assert.equal(capped.paths.length, 5)
    assert.equal(capped.truncated, true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

const hasGit = spawnSync('git', ['--version'], { windowsHide: true }).status === 0

test('git ls-files lists tracked and untracked files but not ignored ones', { skip: hasGit ? false : 'git is not installed' }, async () => {
  const root = makeTree()
  try {
    const init = spawnSync('git', ['init', '-q'], { cwd: root, windowsHide: true })
    assert.equal(init.status, 0)
    writeFileSync(join(root, '.gitignore'), 'big/\n')
    const listing = await listWorkspacePaths(root, { maxPaths: 50_000, deadline: performance.now() + 5000, now: () => performance.now() })
    assert.equal(listing.source, 'git')
    assert.ok(listing.paths.includes('src/net/file0.cpp'))
    assert.ok(listing.paths.includes('.gitignore'))
    assert.ok(!listing.paths.some(path => path.startsWith('big/')), 'ignored files are not listed')
    const summary = await summarizeWorkspace(root, { budgetMs: 5000 })
    assert.equal(summary.source, 'git')
    assert.equal(summary.languages.find(language => language.id === 'cpp')?.files, 31)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// R3-2: the listing is a host process outside the kit runner, so it carries its own git hardening.

test('the git listing forces the monitor, untracked cache and hooks off and drops the host GIT_* names', () => {
  const root = join(tmpdir(), 'aidlc-detect-cmd', 'ws')
  const inside = join(root, 'node_modules', '.bin')
  const outside = join(tmpdir(), 'aidlc-detect-cmd', 'bin')
  const delimiter = process.platform === 'win32' ? ';' : ':'
  const base: Record<string, string | undefined> = {
    Path: [inside, outside, '', '.'].join(delimiter),
    HOME: 'home',
    GIT_DIR: 'elsewhere', git_work_tree: 'elsewhere', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.fsmonitor', GIT_CONFIG_VALUE_0: 'evil',
    GIT_EXTERNAL_DIFF: 'evil', GIT_SSH_COMMAND: 'evil', GIT_OPTIONAL_LOCKS: '1', GIT_CONFIG_GLOBAL: 'evil', DROPPED: undefined,
    GIT_ALLOW_PROTOCOL: 'file:ext:ssh', GIT_NO_LAZY_FETCH: '0',
    OPENROUTER_API_KEY: 'k', DEEPSEEK_KEY: 'k', GITHUB_TOKEN: 't', npm_config_token: 't', AWS_SECRET_ACCESS_KEY: 's', MY_PASSWORD: 'p',
    NODE_OPTIONS: '--require x', SYSTEMROOT: 'sysroot',
  }
  const hooks = neverHooksDir()
  const command = gitListCommand(root, base)
  assert.deepEqual(command.args, [
    '-c', 'core.quotepath=off', '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', '-c', `core.hooksPath=${hooks}`,
    '-c', 'core.virtualFilesystem=',
    'ls-files', '-z', '--cached', '--others', '--exclude-standard',
  ])
  assert.ok(hooks.startsWith(process.execPath) && hooks.length > process.execPath.length, 'the hooks folder is a path below a file, so it cannot exist')
  assert.equal(existsSync(hooks), false)
  const gitNames = Object.keys(command.env).filter(name => name.toUpperCase().startsWith('GIT_')).sort()
  assert.deepEqual(gitNames, ['GIT_ALLOW_PROTOCOL', 'GIT_CEILING_DIRECTORIES', 'GIT_NO_LAZY_FETCH', 'GIT_OPTIONAL_LOCKS', 'GIT_TERMINAL_PROMPT'])
  // No lazy fetch: the host values are replaced, and the allowed "protocol" is a fixed token that is no transport.
  assert.equal(command.env.GIT_NO_LAZY_FETCH, '1')
  assert.equal(command.env.GIT_ALLOW_PROTOCOL, 'cortex-no-transport')
  assert.deepEqual(GIT_NO_FETCH_ENV, { GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'cortex-no-transport' }, 'the listing and the kit runner share one constant')
  assert.ok(!['file', 'git', 'ssh', 'http', 'https', 'ext', 'ftp', 'ftps'].includes(command.env.GIT_ALLOW_PROTOCOL))
  assert.equal(command.env.GIT_OPTIONAL_LOCKS, '0')
  assert.equal(command.env.GIT_TERMINAL_PROMPT, '0')
  assert.equal(command.env.GIT_CEILING_DIRECTORIES, dirname(resolve(root)), 'discovery is pinned: git never looks above the workspace')
  assert.equal(command.env.HOME, 'home')
  // R2-3: the environment starts from the kit's scrubbed base, so no host key or token reaches git.
  assert.deepEqual(Object.keys(command.env).filter(name => /KEY|TOKEN|SECRET|PASSW/iu.test(name)), [])
  assert.equal('NODE_OPTIONS' in command.env, false, 'only the entries a git needs to start are copied')
  assert.equal(command.env.SYSTEMROOT, 'sysroot')
  assert.equal('DROPPED' in command.env, false)
  assert.equal(command.env.Path, outside, 'PATH entries inside the workspace and relative ones are dropped')
  assert.equal(gitListCommand(root, base, 'win32').env.NoDefaultCurrentDirectoryInExePath, '1')
  assert.equal('NoDefaultCurrentDirectoryInExePath' in gitListCommand(root, base, 'linux').env, false)
})

// R3-3: agents can also write the extra writable folders of the session, so no git is looked up there.
test('a PATH entry inside an extra writable folder is not in the listing environment', () => {
  const repo = join(tmpdir(), 'aidlc-detect-extra', 'repo')
  const root = join(repo, 'packages', 'app')
  const planted = join(repo, 'node_modules', '.bin')
  const other = join(tmpdir(), 'aidlc-detect-extra', 'other', 'bin')
  const outside = join(tmpdir(), 'aidlc-detect-extra', 'bin')
  const delimiter = process.platform === 'win32' ? ';' : ':'
  const base: Record<string, string | undefined> = { Path: [planted, join(root, 'bin'), other, outside].join(delimiter) }
  const hooks = neverHooksDir()
  assert.equal(gitListCommand(root, base).env.Path, [planted, other, outside].join(delimiter), 'without the list only the workspace entry is dropped')
  assert.equal(gitListCommand(root, base, process.platform, hooks, [repo]).env.Path, [other, outside].join(delimiter))
  assert.equal(gitListCommand(root, base, process.platform, hooks, [repo, dirname(other)]).env.Path, outside)
  assert.equal(gitListCommand(root, {}, process.platform, hooks, [repo]).env.Path, undefined, 'no PATH in the base, none added')
})

test('a workspace without a repository at its root is walked and git is not started', { skip: hasGit ? false : 'git is not installed' }, async () => {
  // A repository one level up, with the workspace as a plain sub-folder of it.
  const outer = mkdtempSync(join(tmpdir(), 'aidlc-detect-outer-'))
  try {
    assert.equal(spawnSync('git', ['init', '-q'], { cwd: outer, windowsHide: true }).status, 0)
    writeFileSync(join(outer, 'outer.txt'), 'x\n')
    const root = join(outer, 'ws')
    mkdirSync(join(root, 'src'), { recursive: true })
    writeFileSync(join(root, 'src', 'a.cpp'), 'int a;\n')
    const limits = { maxPaths: 50_000, deadline: performance.now() + 5000, now: () => performance.now() }
    assert.equal(await hasRepository(root), false)
    assert.equal(await hasRepository(outer), true)
    assert.equal(await gitPaths(root, limits), null, 'no git call without a repository at the root')
    const listing = await listWorkspacePaths(root, limits)
    assert.equal(listing.source, 'walk')
    assert.deepEqual(listing.paths, ['src/a.cpp'])
    // A planted, empty `.git` folder does not make git adopt the repository above the workspace.
    mkdirSync(join(root, '.git'))
    const planted = await listWorkspacePaths(root, { ...limits, deadline: performance.now() + 5000 })
    assert.equal(planted.source, 'walk')
    assert.deepEqual(planted.paths, ['src/a.cpp'])
  } finally {
    rmSync(outer, { recursive: true, force: true })
  }
})

test('a repository-local monitor program is not started by the listing', { skip: hasGit ? false : 'git is not installed' }, async () => {
  const root = makeTree()
  const markerDir = mkdtempSync(join(tmpdir(), 'aidlc-detect-marker-'))
  const marker = join(markerDir, 'ran.txt')
  const git = (...args: string[]) => spawnSync('git', args, { cwd: root, windowsHide: true, encoding: 'utf8' })
  try {
    assert.equal(git('init', '-q').status, 0)
    // The marker program: git runs the configured monitor through its shell, with the query arguments appended.
    const program = `echo ran > "${marker.replace(/\\/gu, '/')}"`
    assert.equal(git('config', 'core.fsmonitor', program).status, 0)
    assert.equal(git('config', 'core.untrackedCache', 'true').status, 0)
    git('update-index', '--force-untracked-cache')
    rmSync(marker, { force: true })
    // Control: an unhardened git starts the marker in this repository (the old listing command first).
    const controls: string[][] = [
      ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
      ['status', '--porcelain'],
    ]
    let fired = false
    for (const control of controls) {
      git(...control)
      if (existsSync(marker)) { fired = true; break }
    }
    assert.ok(fired, 'control: the marker monitor runs under an unhardened git, so the check below means something')
    rmSync(marker, { force: true })

    const limits = { maxPaths: 50_000, deadline: performance.now() + 10_000, now: () => performance.now() }
    const listing = await gitPaths(root, limits)
    assert.equal(listing?.source, 'git')
    assert.ok(listing?.paths.includes('src/net/file0.cpp'))
    assert.equal(existsSync(marker), false, 'the listing started the repository monitor program')
    const summary = await summarizeWorkspace(root, { budgetMs: 5000 })
    assert.equal(summary.source, 'git')
    assert.equal(existsSync(marker), false, 'the summary started the repository monitor program')
    // The same hardened command run directly, and with status: the forced settings are what stop it.
    const command = gitListCommand(root)
    const direct = spawnSync('git', command.args, { cwd: root, windowsHide: true, env: command.env })
    assert.equal(direct.status, 0)
    assert.equal(existsSync(marker), false)
    const forced = command.args.slice(0, command.args.indexOf('ls-files'))
    assert.equal(spawnSync('git', [...forced, 'status', '--porcelain'], { cwd: root, windowsHide: true, env: command.env }).status, 0)
    assert.equal(existsSync(marker), false, 'the forced settings keep the monitor off for any git command')
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(markerDir, { recursive: true, force: true })
  }
})

// R2-3: a repository whose settings name a program is never read by git; the walk lists it.
test('a repository that sets a hook or filter program is listed by the walk with no git process', { skip: hasGit ? false : 'git is not installed' }, async () => {
  for (const [key, value] of [['core.virtualfilesystem', 'hook-program'], ['filter.x.clean', 'clean-program']] as const) {
    const root = makeTree()
    try {
      const git = (...args: string[]) => spawnSync('git', args, { cwd: root, windowsHide: true, encoding: 'utf8', timeout: 30_000 })
      assert.equal(git('init', '-q').status, 0)
      const limits = () => ({ maxPaths: 50_000, deadline: performance.now() + 10_000, now: () => performance.now() })
      assert.equal(await gitListingAllowed(root), true, `setup: a plain repository is listed by git (${key})`)
      assert.equal((await gitPaths(root, limits()))?.source, 'git')
      assert.equal(git('config', key, value).status, 0, `setup: git config ${key}`)
      assert.equal(await gitListingAllowed(root), false, `${key} must keep git out of the repository`)
      assert.equal(await gitPaths(root, limits()), null, `${key}: git was started`)
      const listing = await listWorkspacePaths(root, limits())
      assert.equal(listing.source, 'walk')
      assert.ok(listing.paths.includes('src/net/file0.cpp'))
      assert.equal((await summarizeWorkspace(root, { budgetMs: 5000 })).source, 'walk')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
})

// A planted partial-clone repository: the ignore file is read from the index, its object is missing, and an
// unhardened git fetches it through the remote upload-pack program. No model is involved in this test.
// Failure sorting: only the control assertion failing is a script defect of this test on that git version;
// a marker after any hardened call is a product bug.
test('a planted promisor remote program is not started by the listing (no lazy fetch)', { skip: hasGit ? false : 'git is not installed' }, async () => {
  const root = makeTree()
  const markerDir = mkdtempSync(join(tmpdir(), 'aidlc-detect-fetch-'))
  const marker = join(markerDir, 'ran.txt')
  const git = (...args: string[]) => spawnSync('git', args, { cwd: root, windowsHide: true, encoding: 'utf8', timeout: 30_000 })
  try {
    assert.equal(git('init', '-q').status, 0)
    writeFileSync(join(root, '.gitignore'), 'big/\n')
    assert.equal(git('add', '.gitignore').status, 0)
    const oid = git('rev-parse', ':.gitignore').stdout.trim()
    assert.match(oid, /^[0-9a-f]{40,64}$/u, 'setup: the staged ignore file has an object id')
    assert.equal(git('update-index', '--skip-worktree', '.gitignore').status, 0)
    rmSync(join(root, '.gitignore'), { force: true })
    // The blob is a loose object (just added, never packed); loose objects are read-only files.
    const loose = join(root, '.git', 'objects', oid.slice(0, 2), oid.slice(2))
    assert.ok(existsSync(loose), 'setup: the ignore blob is a loose object')
    chmodSync(loose, 0o666)
    rmSync(loose, { force: true })
    assert.equal(existsSync(loose), false, 'setup: the ignore blob is gone')
    // The marker program: git runs the remote upload-pack line through its shell, with the remote path appended.
    const program = `echo ran > "${marker.replace(/\\/gu, '/')}"`
    assert.equal(git('config', 'remote.origin.url', root.replace(/\\/gu, '/')).status, 0)
    assert.equal(git('config', 'remote.origin.promisor', 'true').status, 0)
    assert.equal(git('config', 'extensions.partialClone', 'origin').status, 0)
    assert.equal(git('config', 'protocol.file.allow', 'always').status, 0)
    assert.equal(git('config', 'remote.origin.uploadpack', program).status, 0)

    // Control: the old, unhardened listing command starts the marker in this repository.
    rmSync(marker, { force: true })
    git('ls-files', '-z', '--cached', '--others', '--exclude-standard')
    assert.ok(existsSync(marker), 'control: the upload-pack marker runs under an unhardened git, so the checks below mean something')
    rmSync(marker, { force: true })

    const limits = () => ({ maxPaths: 50_000, deadline: performance.now() + 10_000, now: () => performance.now() })
    await gitPaths(root, limits())
    assert.equal(existsSync(marker), false, 'the listing fetched a missing object and started the remote program')
    await summarizeWorkspace(root, { budgetMs: 5000 })
    assert.equal(existsSync(marker), false, 'the summary fetched a missing object and started the remote program')
    // The same hardened command run directly (its exit status is not part of the check: git may refuse the repository).
    const command = gitListCommand(root)
    spawnSync('git', command.args, { cwd: root, windowsHide: true, env: command.env, timeout: 30_000 })
    assert.equal(existsSync(marker), false, 'the hardened command fetched a missing object and started the remote program')
    // Detection still gets a listing of the workspace, from git or from the walk.
    const listing = await listWorkspacePaths(root, limits())
    assert.ok(listing.source === 'git' || listing.source === 'walk')
    assert.ok(listing.paths.includes('src/net/file0.cpp'))
    assert.equal(existsSync(marker), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(markerDir, { recursive: true, force: true })
  }
})

// Opt-in (AIDLC_DETECT_BIG=1): 50,000 real files on disk. Off by default to spare a nearly full drive.
test('50,000 real files on disk within the budget', { skip: process.env.AIDLC_DETECT_BIG === '1' ? false : 'set AIDLC_DETECT_BIG=1 to run' }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'aidlc-detect-big-'))
  try {
    for (let dir = 0; dir < 100; dir += 1) {
      const path = join(root, `src${String(dir)}`)
      mkdirSync(path)
      for (let file = 0; file < 500; file += 1) writeFileSync(join(path, `f${String(file)}.cpp`), 'int x;\n')
    }
    const start = performance.now()
    const summary = await summarizeWorkspace(root, { useGit: false })
    const elapsed = performance.now() - start
    console.log(`A06 measure: real-disk 50,000 file summary ${elapsed.toFixed(0)} ms (summary.elapsedMs ${String(summary.elapsedMs)})`)
    assert.ok(elapsed < 1000, `took ${elapsed.toFixed(0)} ms`)
    assert.ok(summary.elapsedMs <= 1000, `summary.elapsedMs ${String(summary.elapsedMs)}`)
    assert.ok(summary.paths > 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------------------------
// L5-aw1: an empty listing must say whether the workspace is empty or the scan ran out of time.

test('a scan that ran out of time before its first path is marked truncated, an empty workspace is not', async () => {
  let clock = 0
  const late = await summarizeWorkspace('/fixture', {
    now: () => clock,
    listPaths: async (): Promise<PathListing> => { clock = 800; return { paths: [], source: 'walk', truncated: false } },
  })
  assert.equal(late.paths, 0)
  assert.equal(late.code.files, 0)
  assert.equal(late.truncated, true, 'the listing used up its time: not known')
  assert.equal(late.rootPackage, null)
  clock = 0
  const empty = await summarizeWorkspace('/fixture', {
    now: () => clock,
    listPaths: async (): Promise<PathListing> => { clock = 5; return { paths: [], source: 'walk', truncated: false } },
  })
  assert.equal(empty.paths, 0)
  assert.equal(empty.truncated, false, 'a listing that finished in time with no files is an empty workspace')
})

test('the walk marks a passed deadline and an unreadable root, and leaves a real empty folder unmarked', async () => {
  const root = makeTree()
  const bare = mkdtempSync(join(tmpdir(), 'aidlc-detect-empty-'))
  try {
    const now = (): number => performance.now()
    const passed = await walkPaths(root, { maxPaths: 50_000, deadline: 0, now })
    assert.deepEqual(passed.paths, [])
    assert.equal(passed.truncated, true)
    const listed = await listWorkspacePaths(root, { maxPaths: 50_000, deadline: 0, now, useGit: false })
    assert.deepEqual(listed.paths, [])
    assert.equal(listed.truncated, true)
    const missing = await walkPaths(join(bare, 'not-there'), { maxPaths: 50_000, deadline: Number.POSITIVE_INFINITY, now })
    assert.deepEqual(missing.paths, [])
    assert.equal(missing.truncated, true, 'a root that cannot be read is not an empty workspace')
    const none = await walkPaths(bare, { maxPaths: 50_000, deadline: Number.POSITIVE_INFINITY, now })
    assert.deepEqual(none.paths, [])
    assert.equal(none.truncated, false)
    const summary = await summarizeWorkspace(bare, { useGit: false })
    assert.equal(summary.paths, 0)
    assert.equal(summary.truncated, false)
    assert.equal((await summarizeWorkspace(join(bare, 'not-there'), { useGit: false })).truncated, true)
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(bare, { recursive: true, force: true })
  }
})

test('a git that prints no path in its share of the time is dropped so the walk can list the workspace', { skip: hasGit ? false : 'git is not installed' }, async () => {
  const root = makeTree()
  try {
    assert.equal(spawnSync('git', ['init', '-q'], { cwd: root, windowsHide: true }).status, 0, 'setup: git init')
    const now = (): number => performance.now()
    // The first-path limit is already over: git cannot have printed anything, so the listing gives up on it.
    const early = await gitPaths(root, { maxPaths: 50_000, deadline: now() + 5000, now, firstPathBy: now() })
    assert.equal(early, null)
    // With a normal limit the same repository is listed by git.
    const listing = await gitPaths(root, { maxPaths: 50_000, deadline: now() + 5000, now, firstPathBy: now() + 4000 })
    assert.equal(listing?.source, 'git')
    assert.ok(listing?.paths.includes('src/net/file0.cpp'))
    const whole = await gitPaths(root, { maxPaths: 50_000, deadline: Number.POSITIVE_INFINITY, now })
    assert.equal(whole?.truncated, false, 'an unlimited deadline does not cut the listing short')
    assert.ok(GIT_FIRST_PATH_SHARE > 0 && GIT_FIRST_PATH_SHARE < 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the cache never reuses a scan that learned nothing', async () => {
  let scans = 0
  const cache = createSummaryCache({
    maxAgeMs: 60_000,
    now: () => 0,
    listPaths: async (): Promise<PathListing> => {
      scans += 1
      return scans === 1 ? { paths: [], source: 'walk', truncated: true } : { paths: ['a.rs'], source: 'git', truncated: false }
    },
    countLines: async (): Promise<LineCount> => ({ lines: 1, estimated: false, bytes: 1 }),
  })
  const first = await cache.get('/w')
  assert.equal(first.paths, 0)
  assert.equal(first.truncated, true)
  const second = await cache.get('/w')
  assert.equal(scans, 2, 'the empty truncated summary was not kept')
  assert.equal(second.paths, 1)
  await cache.get('/w')
  assert.equal(scans, 2, 'a real summary is kept as before')
})
