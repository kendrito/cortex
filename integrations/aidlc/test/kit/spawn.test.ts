// Environment scrub and the two spawners (MASTER-PLAN A.6 "Python": scrubbed environment; A.3 timeouts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve, sep } from 'node:path'
import { GIT_NO_FETCH_ENV, GIT_NO_TRANSPORT, KIT_PROJECT_VAR, PROBE_CWD, createKitRunner, gitHardeningEnv, kitEnv, kitProcessEnv, nodeSpawner, probeExec, processEnv, safeSearchPath, scrubEnv, subprocessSpawner } from '../../src/kit/index.js'
import type { SubprocessService } from '../../src/kit/index.js'
import { fakeSpawner } from './helpers.js'

const HOST_ENV = {
  Path: 'C:\\Windows;C:\\Python312', SystemRoot: 'C:\\Windows', TEMP: 'C:\\Temp', USERPROFILE: 'C:\\Users\\u', HOME: '/home/u', LANG: 'en_US.UTF-8',
  OPENROUTER_API_KEY: 'k1', GITHUB_TOKEN: 'k2', AWS_SECRET_ACCESS_KEY: 'k3', NPM_CONFIG__AUTH: 'k4', CORTEX_SESSION_SECRET: 'k5',
  PYTHONPATH: 'C:\\evil', PYTHONHOME: 'C:\\evil', PYTHONSTARTUP: 'C:\\evil\\start.py', PYTHONWARNINGS: 'error',
  GIT_DIR: 'C:\\other\\.git', GIT_WORK_TREE: 'C:\\other', GIT_CONFIG_PARAMETERS: "'core.hooksPath=x'",
  NODE_OPTIONS: '--require x', ELECTRON_RUN_AS_NODE: '1', AIDLC_KIT: 'C:\\k', SOMETHING_ELSE: 'x', EMPTY: undefined,
}

test('scrubEnv keeps only system, temp, home and locale entries (any case) and drops every secret', () => {
  const env = scrubEnv(HOST_ENV)
  assert.deepEqual(Object.keys(env).sort(), ['HOME', 'LANG', 'Path', 'SystemRoot', 'TEMP', 'USERPROFILE'])
  for (const value of Object.values(env)) assert.ok(!/^k\d$/u.test(value), 'no secret value')
})

test('kitEnv: project root variable, no bytecode, no user site, UTF-8, no colour, git never prompts', () => {
  assert.deepEqual(kitEnv('/w'), {
    [KIT_PROJECT_VAR]: '/w', PYTHONDONTWRITEBYTECODE: '1', PYTHONNOUSERSITE: '1', PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', NO_COLOR: '1', GIT_TERMINAL_PROMPT: '0',
  })
})

test('processEnv = scrubbed base + kit entries + extras, later names replace earlier ones whatever their case', () => {
  const env = processEnv({ ...HOST_ENV, pythonutf8: '0' }, '/w', { PATH: '/only/here', CI: '1' })
  assert.equal(env.PATH, '/only/here')
  assert.equal(env.Path, undefined, 'the mixed-case Path was replaced, not duplicated')
  assert.equal(env.CI, '1')
  assert.equal(env.PYTHONDONTWRITEBYTECODE, '1')
  assert.equal(env.OPENROUTER_API_KEY, undefined)
  assert.equal(env.PYTHONPATH, undefined)
  assert.equal(env.GIT_DIR, undefined)
})

test('safeSearchPath drops relative, drive-relative and workspace entries, keeps the base name, any case', () => {
  const win = safeSearchPath({ Path: 'C:\\Windows;.;;"C:\\Program Files\\Git\\cmd";\\tools;C:\\W\\Project\\node_modules\\.bin;c:\\w\\project;C:\\w\\projects\\bin;bin' }, 'C:\\w\\project', 'win32')
  assert.deepEqual(win, { name: 'Path', value: 'C:\\Windows;C:\\Program Files\\Git\\cmd;C:\\w\\projects\\bin' })
  const nix = safeSearchPath({ PATH: '/usr/bin::./bin:/home/u/repo/.venv/bin:/home/u/repo2/bin:/home/u/repo' }, '/home/u/repo', 'linux')
  assert.deepEqual(nix, { name: 'PATH', value: '/usr/bin:/home/u/repo2/bin' })
  assert.equal(safeSearchPath({ HOME: '/home/u' }, '/w', 'linux'), null)
})

test('kitProcessEnv: the review key and the hardening reach the kit whichever spawner; secrets of the host do not', () => {
  const base = { ...HOST_ENV }
  const own = kitProcessEnv({ base, ownsBaseEnv: false, workspace: 'C:\\w', hooksDir: 'C:\\k\\.none', platform: 'win32', reviewKey: 'f'.repeat(64) })
  assert.equal(own.env.AIDLC_REVIEW_KEY, 'f'.repeat(64))
  assert.equal(own.env.OPENROUTER_API_KEY, undefined)
  assert.equal(own.env.GIT_DIR, undefined)
  assert.equal(own.env.GIT_CONFIG_PARAMETERS, undefined)
  assert.equal(own.env.GIT_CONFIG_VALUE_1, 'C:\\k\\.none')
  assert.equal(own.env.NoDefaultCurrentDirectoryInExePath, '1')
  assert.deepEqual(own.unset, [])
  const service = kitProcessEnv({ base, ownsBaseEnv: true, workspace: 'C:\\w', hooksDir: 'C:\\k\\.none', platform: 'win32', reviewKey: 'f'.repeat(64) })
  assert.equal(service.env.AIDLC_REVIEW_KEY, 'f'.repeat(64))
  assert.equal(service.env.OPENROUTER_API_KEY, undefined, 'the service base is scrubbed by the service; nothing of the host is copied here')
  assert.deepEqual(service.unset.sort(), ['GIT_CONFIG_PARAMETERS', 'GIT_DIR', 'GIT_WORK_TREE'])
  assert.equal(service.env.Path, 'C:\\Windows;C:\\Python312')
})

// defects round 4, R4-1: the two entries that keep git from fetching are in every kit process,
// whichever spawner starts it, and a host value never replaces them. No model in this test.
test('kitProcessEnv: no fetch for both spawner kinds; host values of the two names never win', () => {
  const base = { ...HOST_ENV, GIT_ALLOW_PROTOCOL: 'file:ext:ssh', GIT_NO_LAZY_FETCH: '0', GIT_PROTOCOL_FROM_USER: '1' }
  for (const ownsBaseEnv of [false, true]) {
    for (const platform of ['win32', 'linux']) {
      const { env, unset } = kitProcessEnv({ base, ownsBaseEnv, workspace: platform === 'win32' ? 'C:\\w' : '/w', hooksDir: '/k/.none', platform, git: { pin: null, noGitDir: '/k/.no-git' } })
      const where = `${platform}, ${ownsBaseEnv ? 'subprocess service' : 'node spawner'}`
      assert.deepEqual(GIT_NO_FETCH_ENV, { GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: GIT_NO_TRANSPORT })
      assert.equal(env.GIT_NO_LAZY_FETCH, '1', where)
      assert.equal(env.GIT_ALLOW_PROTOCOL, GIT_NO_TRANSPORT, where)
      assert.equal(env.GIT_PROTOCOL_FROM_USER, undefined, where)
      // With the service, every other host GIT_ name is dropped by name; ours are sent, so they are not in the list.
      assert.deepEqual([...unset].sort(), ownsBaseEnv ? ['GIT_CONFIG_PARAMETERS', 'GIT_PROTOCOL_FROM_USER', 'GIT_WORK_TREE'] : [], where)
    }
  }
  // The token names no transport git knows, and is not empty (Windows cannot carry an empty variable).
  assert.ok(GIT_NO_TRANSPORT.length > 0)
  assert.ok(!['file', 'git', 'ssh', 'http', 'https', 'ext', 'ftp', 'ftps'].some(name => GIT_NO_TRANSPORT.split(':').includes(name)))
  assert.deepEqual(Object.keys(gitHardeningEnv('/k/.none', 'linux')).filter(name => name in GIT_NO_FETCH_ENV).sort(), ['GIT_ALLOW_PROTOCOL', 'GIT_NO_LAZY_FETCH'])
})

const node = process.execPath
const run = (argv: string[], extra: { stdin?: string; env?: Record<string, string>; maxStdout?: number; signal?: AbortSignal } = {}) =>
  nodeSpawner().run({
    argv, cwd: process.cwd(), env: extra.env ?? { ...scrubEnv(process.env), A02_GIVEN: 'yes' }, signal: extra.signal ?? new AbortController().signal,
    maxStdout: extra.maxStdout ?? 1 << 20, maxStderr: 1 << 16, ...extra.stdin === undefined ? {} : { stdin: extra.stdin },
  })

test('node spawner: argv without a shell, stdin, exit code, only the given environment', async () => {
  process.env.A02_HOST_ONLY = 'leak'
  try {
    const result = await run([node, '-e', `let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{process.stdout.write(JSON.stringify({s,given:process.env.A02_GIVEN,host:process.env.A02_HOST_ONLY??null,arg:process.argv[1]}));process.exit(3)})`, 'a b; echo $HOME'], { stdin: 'héllo' })
    assert.equal(result.code, 3)
    assert.deepEqual(JSON.parse(result.stdout), { s: 'héllo', given: 'yes', host: null, arg: 'a b; echo $HOME' })
    assert.equal(result.truncated, false)
  } finally {
    delete process.env.A02_HOST_ONLY
  }
})

test('node spawner: output over the cap is cut and flagged', async () => {
  const result = await run([node, '-e', 'process.stdout.write("x".repeat(100000))'], { maxStdout: 1000 })
  assert.equal(result.code, 0)
  assert.equal(result.stdout.length, 1000)
  assert.equal(result.truncated, true)
})

test('node spawner: an abort stops a hung process quickly', async () => {
  const controller = new AbortController()
  const started = Date.now()
  const pending = run([node, '-e', 'setInterval(()=>{},1000)'], { signal: controller.signal })
  setTimeout(() => controller.abort(), 100)
  const result = await pending
  assert.equal(result.code, null)
  assert.equal(result.error, 'stopped')
  assert.ok(Date.now() - started < 5000, 'stopped within the grace time')
})

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}
const gone = async (pid: number, ms: number): Promise<boolean> => {
  const until = Date.now() + ms
  while (Date.now() < until) {
    if (!alive(pid)) return true
    await new Promise(resolvePromise => setTimeout(resolvePromise, 50))
  }
  return !alive(pid)
}

test('node spawner on win32: an abort stops the process tree (by pid), not just the first process', async () => {
  const pids: number[] = []
  const controller = new AbortController()
  const spawner = nodeSpawner({ platform: 'win32', killTree: pid => { pids.push(pid); try { process.kill(pid) } catch { /* already gone */ } } })
  const pending = spawner.run({
    argv: [node, '-e', 'setInterval(()=>{},1000)'], cwd: process.cwd(), env: scrubEnv(process.env),
    signal: controller.signal, maxStdout: 1024, maxStderr: 1024,
  })
  setTimeout(() => controller.abort(), 100)
  const result = await pending
  assert.equal(pids.length, 1, 'the tree stop ran once, with the child pid')
  assert.ok((pids[0] ?? 0) > 0)
  assert.equal(result.code, null)
  assert.equal(result.error, 'stopped')
})

test('node spawner: on a Windows host the real tree stop also ends a grandchild (Python behind a launcher, a git child)', async () => {
  const controller = new AbortController()
  const script = "const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});process.stdout.write(String(c.pid)+'\\n');setInterval(()=>{},1000)"
  const pending = run([node, '-e', script], { signal: controller.signal })
  setTimeout(() => controller.abort(), 1500)
  const result = await pending
  const grandchild = Number.parseInt(result.stdout.trim(), 10)
  assert.ok(Number.isInteger(grandchild) && grandchild > 0, 'the grandchild printed its pid')
  try {
    // Elsewhere the default stop is the plain kill, which leaves a grandchild by design; only the Windows path is asserted.
    if (process.platform === 'win32') assert.equal(await gone(grandchild, 5000), true, 'taskkill /T stopped the grandchild too')
  } finally {
    if (alive(grandchild)) {
      try { process.kill(grandchild) } catch { /* already gone */ }
    }
  }
})

test('node spawner: a missing program is an error result, never a throw', async () => {
  const result = await run(['aidlc-no-such-program-a02'])
  assert.equal(result.code, null)
  assert.match(result.error ?? '', /could not start/u)
})

test('subprocess spawner: resolves the program, maps stdio caps and stdin, reads the collected output, terminates', async () => {
  const seen: unknown[] = []
  let terminated = false
  const service: SubprocessService = {
    resolveExecutable: async name => `/resolved/${name}`,
    spawn(options) {
      seen.push(options)
      return {
        done: Promise.resolve({ exitCode: 0, signal: null }),
        collected: { stdout: { readFrom: () => ({ text: '{"ok":1}' }) }, stderr: { readFrom: () => ({ text: '' }) } },
        terminate() { terminated = true },
        waitForExit: async () => undefined,
      }
    },
  }
  const spawner = subprocessSpawner(service)
  assert.equal(spawner.ownsBaseEnv, true)
  const result = await spawner.run({ argv: ['python', '-I', 'cli'], cwd: '/w', env: { A: '1' }, stdin: 'in', signal: new AbortController().signal, maxStdout: 10, maxStderr: 5 })
  assert.equal(result.code, 0)
  assert.equal(result.stdout, '{"ok":1}')
  assert.equal(terminated, true)
  const options = seen[0] as { argv: string[]; cwd: string; env: Record<string, string>; graceMs: number; stdio: unknown }
  assert.deepEqual(options.argv, ['/resolved/python', '-I', 'cli'])
  assert.deepEqual(options.env, { A: '1' })
  assert.deepEqual(options.stdio, { stdin: { data: 'in' }, stdout: { maxBytes: 10 }, stderr: { maxBytes: 5 } })
  // Names to drop from the service base travel as tombstones, overridden by any explicit entry.
  await spawner.run({ argv: ['python'], cwd: '/w', env: { A: '1', GIT_CONFIG_COUNT: '4' }, unset: ['GIT_DIR', 'GIT_WORK_TREE'], signal: new AbortController().signal, maxStdout: 10, maxStderr: 5 })
  const tombstoned = (seen[1] as { env: Record<string, string | undefined> }).env
  assert.deepEqual(Object.keys(tombstoned).sort(), ['A', 'GIT_CONFIG_COUNT', 'GIT_DIR', 'GIT_WORK_TREE'])
  assert.equal(tombstoned.GIT_DIR, undefined)
  assert.equal(tombstoned.GIT_WORK_TREE, undefined)
  assert.equal(tombstoned.A, '1')
  const missing = await subprocessSpawner({ resolveExecutable: async () => { throw new Error('ENOENT') }, spawn: () => { throw new Error('unused') } })
    .run({ argv: ['python'], cwd: '/w', env: {}, signal: new AbortController().signal, maxStdout: 1, maxStderr: 1 })
  assert.equal(missing.code, null)
  assert.match(missing.error ?? '', /could not find python/u)
})

test('subprocess spawner: output the host service cut at the cap is flagged, and the runner says it was too large', async () => {
  const service = (stdout: { text: string; lossy?: boolean; nextOffset?: number }, stderr: { text: string } = { text: '' }): SubprocessService => ({
    spawn: () => ({
      done: Promise.resolve({ exitCode: 0, signal: null }),
      collected: { stdout: { readFrom: () => stdout }, stderr: { readFrom: () => stderr } },
    }),
  })
  const request = { argv: ['python'], cwd: '/w', env: {}, signal: new AbortController().signal, maxStdout: 10, maxStderr: 10 }
  assert.equal((await subprocessSpawner(service({ text: '{"a":1}', nextOffset: 7 })).run(request)).truncated, false)
  assert.equal((await subprocessSpawner(service({ text: '{"a":"xxxx' })).run(request)).truncated, true, 'the kept text fills the cap')
  assert.equal((await subprocessSpawner(service({ text: 'xx"}', lossy: true })).run(request)).truncated, true, 'the service lost the head of the stream')
  assert.equal((await subprocessSpawner(service({ text: 'xx"}', nextOffset: 50 })).run(request)).truncated, true, 'more bytes were written than kept')
  assert.equal((await subprocessSpawner(service({ text: '{}' }, { text: 'e'.repeat(10) })).run(request)).truncated, true, 'stderr at its cap counts too')

  const runner = createKitRunner({
    spawner: subprocessSpawner(service({ text: '{"a":"xxxx' })), caps: { stdout: 10, stderr: 10 },
    locate: () => ({ ok: true, root: '/k', cli: '/k/aidlc/cli', source: 'bundled', version: '0.2.0', warning: null }),
    python: async () => ({ ok: true, argv: ['python'], version: '3.12.1', executable: null, source: 'python' }),
  })
  const outcome = await runner.run('/w', { kind: 'status' })
  assert.equal(!outcome.ok && outcome.reason.code, 'kit-bad-output')
  assert.match(!outcome.ok ? outcome.reason.message : '', /output was too large/u)
})

// Hand-off review R2-8: never the temp folder (confined agent processes may write it, and on
// Windows the current folder is searched for the libraries of the child).
test('probeExec: the folder of the host program as cwd, scrubbed base only, a timeout', async () => {
  const spawner = fakeSpawner()
  const exec = probeExec(spawner, { Path: '/bin', OPENROUTER_API_KEY: 'k' })
  const pending = exec(['python', '-c', 'x'], 50)
  const call = await spawner.next()
  assert.deepEqual(call.request.env, { Path: '/bin', PYTHONUTF8: '1' })
  assert.equal(call.request.cwd, dirname(process.execPath))
  assert.equal(call.request.cwd, PROBE_CWD)
  assert.notEqual(resolve(call.request.cwd).toLowerCase(), resolve(tmpdir()).toLowerCase(), 'not the temp folder')
  const result = await pending
  assert.equal(call.aborted, true, 'the probe timed out and stopped the process')
  assert.equal(result.code, null)
})

// Hand-off review H4-2: the program lookup uses the cleaned PATH of the request, never the host one.
// No model in these tests: a failure is a product bug.
test('subprocess spawner: a bare program is looked up with the environment of the request (its cleaned PATH)', async () => {
  const lookups: { name: string; env: unknown; signal: unknown }[] = []
  const service: SubprocessService = {
    resolveExecutable: async (name, env, signal) => { lookups.push({ name, env, signal }); return `/resolved/${name}` },
    spawn: () => ({ done: Promise.resolve({ exitCode: 0, signal: null }), collected: {} }),
  }
  const controller = new AbortController()
  const env = { Path: '/usr/bin', GIT_DIR: '/k/.cortex-no-git-dir' }
  await subprocessSpawner(service).run({ argv: ['git', 'status'], cwd: '/k', env, unset: ['GIT_INDEX_FILE'], signal: controller.signal, maxStdout: 10, maxStderr: 10 })
  assert.equal(lookups.length, 1)
  assert.equal(lookups[0]?.name, 'git')
  assert.deepEqual(lookups[0]?.env, env, 'the second argument of the service is the environment: the PATH searched is the cleaned one')
  assert.equal(lookups[0]?.signal, controller.signal)

  // End to end with the runner: git and Python are both searched on the PATH without workspace entries.
  const ws = resolve(sep, 'w', 'project')
  const bin = resolve(sep, 'bin')
  const seen: { name: string; path: string | undefined }[] = []
  const recording: SubprocessService = {
    resolveExecutable: async (name, lookupEnv) => { seen.push({ name, path: lookupEnv?.Path }); return name },
    spawn: () => ({ done: Promise.resolve({ exitCode: 0, signal: null }), collected: { stdout: { readFrom: () => ({ text: '{}' }) } } }),
  }
  const runner = createKitRunner({
    spawner: subprocessSpawner(recording),
    baseEnv: { Path: [join(ws, 'node_modules', '.bin'), 'node_modules/.bin', '.', bin].join(delimiter) },
    locate: () => ({ ok: true, root: resolve(sep, 'k'), cli: join(resolve(sep, 'k'), 'aidlc', 'cli'), source: 'bundled', version: '0.2.0', warning: null }),
    python: async () => ({ ok: true, argv: ['python'], version: '3.12.1', executable: null, source: 'python' }),
    gitFs: { readText: () => null, isDirectory: () => false, exists: () => false, readBytes: () => null, list: () => null },
  })
  assert.equal((await runner.run(ws, { kind: 'status' })).ok, true)
  assert.deepEqual(seen, [{ name: 'python', path: bin }])
})

test('probeExec: the search path of the probe replaces the PATH of the base, for both spawner kinds', async () => {
  const node = fakeSpawner()
  const pendingNode = probeExec(node, { PATH: '/ws/node_modules/.bin:/bin', OPENROUTER_API_KEY: 'k' })(['python', '-c', 'x'], 50, { name: 'PATH', value: '/bin' })
  const nodeCall = await node.next()
  assert.deepEqual(nodeCall.request.env, { PATH: '/bin', PYTHONUTF8: '1' })
  nodeCall.answer({ code: 0, stdout: '3.12.0\n' })
  assert.equal((await pendingNode).code, 0)

  // Another spelling of the name in the base is replaced, not kept beside it.
  const mixed = fakeSpawner()
  const pendingMixed = probeExec(mixed, { Path: '/ws/bin' })(['python'], 50, { name: 'PATH', value: '/bin' })
  const mixedCall = await mixed.next()
  assert.deepEqual(mixedCall.request.env, { PATH: '/bin', PYTHONUTF8: '1' })
  mixedCall.answer({ code: 0 })
  await pendingMixed

  const service = fakeSpawner(true)
  const pendingService = probeExec(service, { PATH: '/ws/node_modules/.bin:/bin' })(['python'], 50, { name: 'PATH', value: '/bin' })
  const serviceCall = await service.next()
  assert.deepEqual(serviceCall.request.env, { PATH: '/bin', PYTHONUTF8: '1' }, 'the service base is overlaid with the cleaned PATH')
  serviceCall.answer({ code: 0 })
  await pendingService

  // Without a search path (no workspace) nothing is added for the service, as before.
  const plain = fakeSpawner(true)
  const pendingPlain = probeExec(plain, { PATH: '/bin' })(['python'], 50)
  const plainCall = await plain.next()
  assert.deepEqual(plainCall.request.env, { PYTHONUTF8: '1' })
  plainCall.answer({ code: 0 })
  await pendingPlain
})

// Hand-off review R3-3: a folder outside the workspace that its agents may write is their ground
// too. A `git` or `python` planted in one of its PATH folders is never the one the host starts.
test('safeSearchPath drops the entries inside an extra writable folder as well', () => {
  const win = safeSearchPath(
    { Path: 'C:\\Windows;C:\\Repo\\node_modules\\.bin;c:\\repo;C:\\repository\\bin;D:\\shared\\tools\\bin;C:\\w\\project\\bin' },
    'C:\\w\\project', 'win32', ['C:\\repo', 'D:\\Shared\\', ''],
  )
  assert.deepEqual(win, { name: 'Path', value: 'C:\\Windows;C:\\repository\\bin' })
  const nix = safeSearchPath({ PATH: '/usr/bin:/srv/repo/node_modules/.bin:/srv/repo2/bin:/home/u/ws/bin:/srv/Repo/bin' }, '/home/u/ws', 'linux', ['/srv/repo'])
  assert.deepEqual(nix, { name: 'PATH', value: '/usr/bin:/srv/repo2/bin:/srv/Repo/bin' })
  // No extra folder: as before.
  assert.deepEqual(safeSearchPath({ PATH: '/usr/bin:/srv/repo/bin' }, '/home/u/ws', 'linux'), { name: 'PATH', value: '/usr/bin:/srv/repo/bin' })
})

// Hand-off review R3-7: the same folder under another spelling (a junction, a subst drive, a
// linked folder) is still the workspace.
test('safeSearchPath judges an entry by the place it really is, and falls back to the spelling', () => {
  // The workspace is opened as /tmp/ws; PATH names it through its real place and through a link.
  const links: Record<string, string> = { '/tmp/ws': '/private/tmp/ws', '/links/tools': '/private/tmp/ws/tools', '/links/extra/bin': '/data/extra/bin', '/mnt/extra': '/data/extra' }
  const realpath = (path: string): string => {
    if (path.startsWith('/gone')) throw new Error('ENOENT')
    for (const [from, to] of Object.entries(links)) if (path === from || path.startsWith(`${from}/`)) return to + path.slice(from.length)
    return path
  }
  const base = { PATH: '/usr/bin:/private/tmp/ws/node_modules/.bin:/links/tools:/tmp/ws/bin:/links/extra/bin:/gone/bin:/private/tmp/ws2/bin' }
  assert.deepEqual(safeSearchPath(base, '/tmp/ws', 'linux', ['/mnt/extra'], realpath), { name: 'PATH', value: '/usr/bin:/gone/bin:/private/tmp/ws2/bin' })
  // Spellings only (no link followed): the three linked entries stay, which is the hole R3-7 closed.
  assert.deepEqual(safeSearchPath(base, '/tmp/ws', 'linux', ['/mnt/extra'], path => path), { name: 'PATH', value: '/usr/bin:/private/tmp/ws/node_modules/.bin:/links/tools:/links/extra/bin:/gone/bin:/private/tmp/ws2/bin' })
  // A realpath that always fails judges everything as written and never throws.
  assert.deepEqual(safeSearchPath(base, '/tmp/ws', 'linux', [], () => { throw new Error('EACCES') }), { name: 'PATH', value: '/usr/bin:/private/tmp/ws/node_modules/.bin:/links/tools:/links/extra/bin:/gone/bin:/private/tmp/ws2/bin' })
  // Windows: a subst drive for the workspace, compared without case.
  const subst = (path: string): string => /^w:/iu.test(path) ? `C:\\Users\\me\\Project${path.slice(2)}` : path
  assert.deepEqual(
    safeSearchPath({ Path: 'C:\\Windows;C:\\users\\ME\\project\\node_modules\\.bin;W:\\tools' }, 'W:\\', 'win32', [], subst),
    { name: 'Path', value: 'C:\\Windows' },
  )
})

test('kitProcessEnv takes the extra writable folders and the link reader to the PATH it sends', () => {
  const repo = resolve(sep, 'srv', 'repo')
  const linked = resolve(sep, 'links', 'bin')
  const keep = resolve(sep, 'usr', 'bin')
  const base = { PATH: [keep, join(repo, 'node_modules', '.bin'), linked].join(delimiter) }
  const options = { base, workspace: resolve(sep, 'w', 'project'), hooksDir: resolve(sep, 'k', 'no-hooks') }
  for (const ownsBaseEnv of [false, true]) {
    const plain = kitProcessEnv({ ...options, ownsBaseEnv, realpath: path => path })
    assert.equal(plain.env.PATH, base.PATH)
    const cleaned = kitProcessEnv({ ...options, ownsBaseEnv, writableRoots: [repo], realpath: path => path === linked ? join(repo, 'bin') : path })
    assert.equal(cleaned.env.PATH, keep, 'the planted folders are gone for either spawner')
  }
})
