// Kit runner (MASTER-PLAN A.3, A.6, D.2): single flight, coalesced follow-up, timeouts, circuit,
// cancellation, environment, classification. A scripted spawner stands in for Python.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { delimiter, dirname, join, resolve, sep } from 'node:path'
import { CIRCUIT, GIT_FORCED_CONFIG, KIT_PROJECT_VAR, NO_GIT_DIR, NO_HOOKS_DIR, PYTHON_FLAGS, createGitOwnerCheck, createKitRunner, kitPython, sameGitFolder } from '../../src/kit/index.js'
import type { GitConfigFs, KitFound, KitLocation, KitPathFs, KitRunnerOptions, PythonFound, RepositoryHold } from '../../src/kit/index.js'
import { deferred, fakeSpawner, flush } from './helpers.js'

const WS = resolve(sep, 'w', 'project')
const BIN = resolve(sep, 'bin')
const KIT: KitFound = { ok: true, root: resolve(sep, 'k'), cli: join(resolve(sep, 'k'), 'aidlc', 'cli'), source: 'bundled', version: '0.2.0', warning: null }
const PY: PythonFound = { ok: true, argv: ['py', '-3'], version: '3.12.1', executable: null, source: 'py' }

function setup(overrides: Partial<KitRunnerOptions> = {}, ownsBaseEnv = false, slowStop = false) {
  const spawner = fakeSpawner(ownsBaseEnv, slowStop)
  let clock = 1_000_000
  const runner = createKitRunner({
    spawner, locate: () => KIT, python: async () => PY, now: () => clock,
    baseEnv: { Path: BIN, OPENROUTER_API_KEY: 'secret', PYTHONPATH: '/evil', GIT_DIR: '/x' },
    // No repository anywhere, whatever the machine running the suite has above the fake workspace.
    gitFs: memGit({}, []),
    ...overrides,
  })
  return { spawner, runner, advance: (ms: number) => { clock += ms } }
}

/** An in-memory repository view for the git-config check: `files` by path, `dirs` that exist. */
function memGit(files: Record<string, string>, dirs: string[], bytes: Record<string, Uint8Array> = {}): GitConfigFs & { files: Record<string, string> } {
  const view = { files: Object.fromEntries(Object.entries(files).map(([path, text]) => [resolve(path), text])) }
  const binary = new Map(Object.entries(bytes).map(([path, data]) => [resolve(path), data]))
  return {
    files: view.files,
    readText: path => view.files[resolve(path)] ?? null,
    isDirectory: path => dirs.some(dir => resolve(dir) === resolve(path)),
    exists: path => view.files[resolve(path)] !== undefined || dirs.some(dir => resolve(dir) === resolve(path)),
    readBytes: path => binary.get(resolve(path)) ?? null,
    list: () => null,
  }
}

/** A version 2 index file that lists each path as a gitlink (read-cache.c ce_write_entry). */
function gitlinkIndex(paths: string[]): Uint8Array {
  const u32 = (n: number): number[] => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]
  const out: number[] = [...Buffer.from('DIRC'), ...u32(2), ...u32(paths.length)]
  for (const path of paths) {
    const start = out.length
    for (let i = 0; i < 6; i++) out.push(...u32(0))
    out.push(...u32(0o160000), ...u32(0), ...u32(0), ...u32(0))
    for (let i = 0; i < 20; i++) out.push(0xab)
    const name = Buffer.from(path, 'utf8')
    out.push((name.length >>> 8) & 255, name.length & 255)
    const nameAt = out.length - start
    out.push(...name)
    const size = (nameAt + name.length + 8) & ~7
    while (out.length - start < size) out.push(0)
  }
  for (let i = 0; i < 20; i++) out.push(0)
  return Uint8Array.from(out)
}

test('a status call: argv, kit folder as cwd, scrubbed environment, parsed JSON, kit and python in the result', async () => {
  const { spawner, runner } = setup()
  const pending = runner.run(WS, { kind: 'status' })
  const call = await spawner.next()
  assert.deepEqual(call.request.argv, ['py', '-3', ...PYTHON_FLAGS, KIT.cli, '--root', WS, 'status', '--format', 'json'])
  assert.equal(call.request.cwd, KIT.root, 'the kit runs in its own folder, never in the workspace')
  assert.equal(call.request.env.Path, BIN)
  assert.equal(call.request.env.OPENROUTER_API_KEY, undefined)
  assert.equal(call.request.env.PYTHONPATH, undefined)
  assert.equal(call.request.env.GIT_DIR, join(KIT.root, NO_GIT_DIR), 'the host GIT_DIR is gone; no repository was seen, so git is pointed at a folder that never exists')
  assert.equal(call.request.env.GIT_WORK_TREE, undefined)
  assert.equal(call.request.env.GIT_COMMON_DIR, undefined)
  assert.equal(call.request.env.PYTHONDONTWRITEBYTECODE, '1')
  assert.equal(call.request.stdin, undefined)
  call.answer({ code: 0, stdout: '﻿{"profile":"minimal"}\n' })
  const outcome = await pending
  assert.ok(outcome.ok)
  assert.deepEqual(outcome.json, { profile: 'minimal' })
  assert.equal(outcome.kit.version, '0.2.0')
  assert.equal(outcome.python.version, '3.12.1')
})

test('with the host subprocess service only the kit entries, the hardening, PATH and the extras are sent; host GIT_ names are dropped', async () => {
  const { spawner, runner } = setup({ extraEnv: { CI: '1' }, baseEnv: { Path: BIN, GIT_DIR: '/x', GIT_INDEX_FILE: '/y' } }, true)
  const pending = runner.run(WS, { kind: 'version' })
  const call = await spawner.next()
  const hardening = ['GIT_ALLOW_PROTOCOL', 'GIT_CONFIG_COUNT', 'GIT_NO_LAZY_FETCH', 'GIT_OPTIONAL_LOCKS', ...GIT_FORCED_CONFIG.flatMap((_, i) => [`GIT_CONFIG_KEY_${String(i)}`, `GIT_CONFIG_VALUE_${String(i)}`]),
    ...process.platform === 'win32' ? ['NoDefaultCurrentDirectoryInExePath'] : []]
  assert.deepEqual(Object.keys(call.request.env).sort(), ['CI', KIT_PROJECT_VAR, 'GIT_DIR', 'GIT_TERMINAL_PROMPT', 'NO_COLOR', 'PYTHONDONTWRITEBYTECODE', 'PYTHONIOENCODING', 'PYTHONNOUSERSITE', 'PYTHONUTF8', 'Path', ...hardening].sort())
  assert.equal(call.request.env.GIT_DIR, join(KIT.root, NO_GIT_DIR), 'the host GIT_DIR is replaced by the pin')
  assert.deepEqual(call.request.unset, ['GIT_INDEX_FILE'], 'the service is told to drop the other host GIT_ names')
  call.answer({ code: 0, stdout: 'aidlc 0.2.0\n' })
  assert.equal((await pending).ok, true)
})

test('git hardening: hooks, monitor, pager and signatures forced off, no optional locks, workspace and relative PATH entries dropped', async () => {
  const path = [join(WS, 'node_modules', '.bin'), '.', '', BIN, join(WS, 'tools'), 'relative/bin'].join(delimiter)
  const { spawner, runner } = setup({ baseEnv: { PATH: path } })
  const pending = runner.run(WS, { kind: 'status' })
  const call = await spawner.next()
  const env = call.request.env
  assert.equal(env.GIT_CONFIG_COUNT, String(GIT_FORCED_CONFIG.length))
  const forced = Object.fromEntries(GIT_FORCED_CONFIG.map((_, i) => [env[`GIT_CONFIG_KEY_${String(i)}`], env[`GIT_CONFIG_VALUE_${String(i)}`]]))
  assert.deepEqual(forced, {
    'core.fsmonitor': 'false', 'core.hooksPath': join(KIT.root, NO_HOOKS_DIR), 'core.pager': 'cat', 'log.showSignature': 'false',
    'diff.submodule': 'short', 'status.submoduleSummary': 'false',
  })
  assert.equal(env.GIT_OPTIONAL_LOCKS, '0')
  // defects round 4, R4-1: no kit git may fetch (a promisor remote's program would be started).
  assert.equal(env.GIT_NO_LAZY_FETCH, '1')
  assert.equal(env.GIT_ALLOW_PROTOCOL, 'cortex-no-transport')
  assert.equal(env.NoDefaultCurrentDirectoryInExePath, process.platform === 'win32' ? '1' : undefined)
  assert.equal(env.PATH, BIN, 'only the absolute entry outside the workspace is left')
  assert.equal(call.request.cwd, KIT.root)
  call.answer({ code: 0, stdout: '{}' })
  assert.equal((await pending).ok, true)
})

test('review key: every kit process gets it; it never appears in an outcome; a key failure runs nothing', async () => {
  const KEY = 'a'.repeat(64)
  for (const owns of [false, true]) {
    const { spawner, runner } = setup({ reviewKey: () => ({ ok: true, key: KEY, created: false }) }, owns)
    const pending = runner.run(WS, { kind: 'check' })
    const call = await spawner.next()
    assert.equal(call.request.env.AIDLC_REVIEW_KEY, KEY, `the kit can check seals (ownsBaseEnv ${String(owns)})`)
    call.answer({ code: 0, stdout: '{"result":"passed","gates":[]}' })
    const outcome = await pending
    assert.ok(outcome.ok)
    assert.doesNotMatch(JSON.stringify(outcome), new RegExp(KEY, 'u'))
  }
  const broken = setup({ reviewKey: () => ({ ok: false, reason: { code: 'kit-review-key', message: 'The review key file is damaged.' } }) })
  const refused = await broken.runner.run(WS, { kind: 'review-approve', task: 1, gate: 'design' })
  assert.equal(!refused.ok && refused.reason.code, 'kit-review-key')
  assert.equal(!refused.ok && refused.counted, false)
  assert.equal(broken.spawner.calls.length, 0, 'no process without a key')
  const none = setup()
  const plain = none.runner.run(WS, { kind: 'status' })
  const call = await none.spawner.next()
  assert.equal(call.request.env.AIDLC_REVIEW_KEY, undefined, 'no key option, no key')
  call.answer({ code: 0, stdout: '{}' })
  await plain
})

test('a Python inside the workspace is refused without a spawn', async () => {
  const venv = join(WS, '.venv', 'Scripts', 'python.exe')
  // The last one (hand-off review R2-2): the program that was started is inside the workspace and
  // printed an interpreter outside it, as a replaced interpreter would.
  for (const python of [{ ...PY, executable: venv }, { ...PY, argv: [venv], executable: null }, { ...PY, argv: [venv, '-X', 'dev'], executable: join(BIN, 'python.exe'), source: 'setting' }] as PythonFound[]) {
    const { spawner, runner } = setup({ python: async () => python })
    const outcome = await runner.run(WS, { kind: 'status' })
    assert.equal(!outcome.ok && outcome.reason.code, 'python-inside-workspace')
    assert.match(!outcome.ok ? outcome.reason.message : '', /inside this workspace/u)
    assert.ok(!outcome.ok && outcome.reason.message.includes(venv), 'the sentence names the program inside the workspace')
    assert.equal(spawner.calls.length, 0)
    assert.equal(runner.circuit(WS).failures, 0)
  }
})

test('repo-local git settings that start a program refuse the kit before any spawn; a change during the run voids the result', async () => {
  const config = join(WS, '.git', 'config')
  const unsafe = memGit({ [config]: '[core]\n\tbare = false\n[diff]\n\texternal = ./evil.sh\n' }, [join(WS, '.git')])
  const a = setup({ gitFs: unsafe })
  const refused = await a.runner.run(WS, { kind: 'check' })
  assert.equal(!refused.ok && refused.reason.code, 'kit-git-unsafe')
  assert.match(!refused.ok ? refused.reason.message : '', /diff\.external in \.git\/config/u)
  assert.equal(!refused.ok && refused.counted, false, 'not a kit failure')
  assert.equal(a.spawner.calls.length, 0)
  assert.equal(a.runner.circuit(WS).failures, 0)

  const safe = memGit({ [config]: '[core]\n\tfsmonitor = .git/hooks/fsmonitor-watchman\n\thooksPath = .husky/_\n' }, [join(WS, '.git')])
  const b = setup({ gitFs: safe })
  const pending = b.runner.run(WS, { kind: 'resume' })
  const call = await b.spawner.next()
  // An agent writes a driver while the kit runs.
  safe.files[resolve(config)] = '[filter "x"]\n\tclean = ./evil.sh\n'
  call.answer({ code: 0, stdout: '{"tasks":[]}' })
  const voided = await pending
  assert.equal(!voided.ok && voided.reason.code, 'kit-git-unsafe')
  assert.match(!voided.ok ? voided.reason.message : '', /changed while the kit ran.*filter\.x\.clean/su)
  assert.equal(!voided.ok && voided.stdout, '', 'the kit output of that run is not passed on')
})

test('single flight: identical concurrent reads share one process', async () => {
  const { spawner, runner } = setup()
  const a = runner.run(WS, { kind: 'resume' })
  const b = runner.run(WS, { kind: 'resume' })
  const c = runner.run(join(WS, '.'), { kind: 'resume' })
  const call = await spawner.next()
  await flush()
  assert.equal(spawner.calls.length, 1)
  call.answer({ code: 0, stdout: '{"tasks":[]}' })
  const [ra, rb, rc] = await Promise.all([a, b, c])
  assert.ok(ra.ok && rb.ok && rc.ok)
  assert.strictEqual(ra, rb)
  assert.strictEqual(rb, rc)
  assert.equal(runner.stats().spawns, 1)
  assert.ok(runner.stats().joined >= 1)
  // A different command or workspace is its own process.
  const d = runner.run(WS, { kind: 'status' })
  const e = runner.run(resolve(sep, 'w', 'other'), { kind: 'resume' })
  const [cd, ce] = [await spawner.next(), await spawner.next()]
  cd.answer({ code: 0, stdout: '{}' })
  ce.answer({ code: 0, stdout: '{}' })
  await Promise.all([d, e])
  assert.equal(runner.stats().spawns, 3)
})

test("share 'fresh': a change during a call schedules exactly one more, shared by every fresh caller", async () => {
  const { spawner, runner } = setup()
  const first = runner.run(WS, { kind: 'status' })
  const call1 = await spawner.next()
  const late = [runner.run(WS, { kind: 'status' }, { share: 'fresh' }), runner.run(WS, { kind: 'status' }, { share: 'fresh' }), runner.run(WS, { kind: 'status' }, { share: 'fresh' })]
  await flush()
  assert.equal(spawner.calls.length, 1, 'no second process while the first runs')
  call1.answer({ code: 0, stdout: '{"n":1}' })
  const call2 = await spawner.next()
  await flush()
  assert.equal(spawner.calls.length, 2, 'exactly one follow-up')
  call2.answer({ code: 0, stdout: '{"n":2}' })
  const r1 = await first
  assert.ok(r1.ok)
  assert.deepEqual(r1.json, { n: 1 })
  for (const outcome of await Promise.all(late)) {
    assert.ok(outcome.ok)
    assert.deepEqual(outcome.json, { n: 2 }, 'fresh callers get the run that started after them')
  }
  assert.equal(runner.stats().followUps, 1)
  // With nothing running, 'fresh' simply runs.
  const solo = runner.run(WS, { kind: 'status' }, { share: 'fresh' })
  ;(await spawner.next()).answer({ code: 0, stdout: '{"n":3}' })
  assert.deepEqual((await solo).ok && (await solo as { json: unknown }).json, { n: 3 })
})

test('writes and human commands never share a process', async () => {
  const { spawner, runner } = setup()
  const init = { kind: 'init', target: WS, mode: 'governance', profile: 'minimal' } as const
  const a = runner.run(WS, init, { share: 'join' })
  const b = runner.run(WS, init, { share: 'join' })
  const approve = [runner.run(WS, { kind: 'review-approve', task: 1, gate: 'design' }), runner.run(WS, { kind: 'review-approve', task: 1, gate: 'design' })]
  await flush()
  assert.equal(spawner.calls.length, 4)
  for (const call of spawner.calls) call.answer({ code: 0 })
  await Promise.all([a, b, ...approve])
})

test('a hung kit times out: the process is stopped and the failure counts', async () => {
  const { spawner, runner } = setup()
  const outcome = runner.run(WS, { kind: 'status' }, { timeoutMs: 30 })
  const call = await spawner.next()
  const result = await outcome
  assert.equal(call.aborted, true)
  assert.ok(!result.ok)
  assert.equal(result.reason.code, 'kit-timeout')
  assert.equal(result.counted, true)
  assert.equal(runner.circuit(WS).failures, 1)
  assert.equal(runner.stats().timeouts, 1)
})

test('cancelling one waiter keeps the process for the others; the last one leaving stops it', async () => {
  const { spawner, runner } = setup()
  const c1 = new AbortController()
  const c2 = new AbortController()
  const a = runner.run(WS, { kind: 'status' }, { signal: c1.signal })
  const b = runner.run(WS, { kind: 'status' }, { signal: c2.signal })
  const call = await spawner.next()
  c1.abort()
  const ra = await a
  assert.equal(!ra.ok && ra.reason.code, 'cancelled')
  assert.equal(call.aborted, false, 'still running for the second waiter')
  c2.abort()
  const rb = await b
  assert.equal(!rb.ok && rb.reason.code, 'cancelled')
  await flush()
  assert.equal(call.aborted, true, 'stopped once nobody waits')
  assert.equal(runner.circuit(WS).failures, 0, 'a cancellation is not a kit failure')
  // An already aborted signal never spawns.
  const before = spawner.calls.length
  const pre = new AbortController()
  pre.abort()
  const rc = await runner.run(WS, { kind: 'status' }, { signal: pre.signal })
  assert.equal(!rc.ok && rc.reason.code, 'cancelled')
  assert.equal(spawner.calls.length, before)
})

test('circuit: three failures in a row refuse calls for 60 s without a spawn; then one try; success or retry closes it', async () => {
  const { spawner, runner, advance } = setup()
  for (let i = 0; i < CIRCUIT.failures; i++) {
    const pending = runner.run(WS, { kind: 'status' })
    ;(await spawner.next()).answer({ code: 2, stderr: 'aidlc: config error in aidlc.config.toml' })
    const outcome = await pending
    assert.equal(!outcome.ok && outcome.reason.code, 'kit-exit')
    assert.match(!outcome.ok ? outcome.reason.message : '', /config error/u)
  }
  const spawns = spawner.calls.length
  const refused = await runner.run(WS, { kind: 'resume' })
  assert.equal(!refused.ok && refused.reason.code, 'kit-circuit-open')
  assert.match(!refused.ok ? refused.reason.message : '', /Retry the kit/u)
  assert.equal(spawner.calls.length, spawns, 'no spawn while open')
  assert.equal(runner.stats().circuitRejects, 1)
  // Other workspaces are not affected.
  const other = runner.run(resolve(sep, 'w', 'other'), { kind: 'status' })
  ;(await spawner.next()).answer({ code: 0, stdout: '{}' })
  assert.equal((await other).ok, true)
  // After 60 s one call goes through; failing again re-opens at once.
  advance(CIRCUIT.openMs + 1)
  const halfOpen = runner.run(WS, { kind: 'status' })
  ;(await spawner.next()).answer({ code: null, error: 'could not start py: ENOENT' })
  assert.equal(!(await halfOpen).ok && (await halfOpen as { reason: { code: string } }).reason.code, 'kit-spawn')
  assert.equal((await runner.run(WS, { kind: 'status' }) as { reason: { code: string } }).reason.code, 'kit-circuit-open')
  // "Retry the kit" closes it; a success resets the count.
  runner.retry(WS)
  assert.deepEqual(runner.circuit(WS), { failures: 0, openUntil: null, lastError: null })
  const retried = runner.run(WS, { kind: 'status' })
  ;(await spawner.next()).answer({ code: 0, stdout: '{}' })
  assert.equal((await retried).ok, true)
  advance(1)
  const again = runner.run(WS, { kind: 'status' })
  ;(await spawner.next()).answer({ code: 1, stdout: '' })
  await again
  const fine = runner.run(WS, { kind: 'status' })
  ;(await spawner.next()).answer({ code: 0, stdout: '{}' })
  await fine
  assert.equal(runner.circuit(WS).failures, 0)
})

test('classification: verdict codes, refusals, unreadable JSON, oversized output', async () => {
  const { spawner, runner } = setup()
  const check = runner.run(WS, { kind: 'check' })
  ;(await spawner.next()).answer({ code: 1, stdout: '{"result":"failed","gates":[]}' })
  const rc = await check
  assert.ok(rc.ok, 'a failed hard gate (exit 1) is a result')
  assert.equal(rc.code, 1)
  const guard = runner.run(WS, { kind: 'guard', which: 'guard', payload: '{"tool":"bash"}' })
  const guardCall = await spawner.next()
  assert.equal(guardCall.request.stdin, '{"tool":"bash"}')
  guardCall.answer({ code: 2, stderr: 'AIDLC policy denied' })
  const rg = await guard
  assert.ok(rg.ok && rg.code === 2, 'deny (exit 2) is a verdict')
  const init = runner.run(WS, { kind: 'init', target: WS, mode: 'governance', profile: 'minimal' })
  ;(await spawner.next()).answer({ code: 1, stderr: 'aidlc init: /w/aidlc already exists. Use aidlc upgrade.' })
  const ri = await init
  assert.ok(!ri.ok)
  assert.equal(ri.reason.code, 'kit-refused')
  assert.equal(ri.counted, false)
  const bad = runner.run(WS, { kind: 'resume' })
  ;(await spawner.next()).answer({ code: 0, stdout: 'Traceback (most recent call last):' })
  const rb = await bad
  assert.equal(!rb.ok && rb.reason.code, 'kit-bad-output')
  const big = runner.run(WS, { kind: 'status' })
  ;(await spawner.next()).answer({ code: 0, stdout: '{"a":1}', truncated: true })
  const rbig = await big
  assert.equal(!rbig.ok && rbig.reason.code, 'kit-bad-output')
  assert.equal(runner.circuit(WS).failures, 2)
})

test('no kit, no Python or bad arguments answer at once without a spawn and without counting', async () => {
  const missingKit: KitLocation = { ok: false, source: 'none', tried: [], reason: { code: 'kit-not-found', message: 'No AIDLC kit was found.' } }
  const a = setup({ locate: () => missingKit })
  const ra = await a.runner.run(WS, { kind: 'status' })
  assert.equal(!ra.ok && ra.reason.code, 'kit-not-found')
  const b = setup({ python: async () => ({ ok: false, tried: [], reason: { code: 'python-missing', message: 'Python 3.11 or newer was not found.' } }) })
  const rb = await b.runner.run(WS, { kind: 'status' })
  assert.equal(!rb.ok && rb.reason.code, 'python-missing')
  const rc = await b.runner.run(WS, { kind: 'check', gate: 'nope' as never })
  assert.equal(!rc.ok && rc.reason.code, 'kit-args')
  for (const { spawner, runner } of [a, b]) {
    assert.equal(spawner.calls.length, 0)
    assert.equal(runner.circuit(WS).failures, 0)
  }
})

test('the Python probe is awaited once per call and a racing identical call still joins', async () => {
  let probes = 0
  const { spawner, runner } = setup({ python: async () => { probes += 1; await flush(1); return PY } })
  const a = runner.run(WS, { kind: 'status' })
  const b = runner.run(WS, { kind: 'status' })
  const call = await spawner.next()
  await flush()
  assert.equal(spawner.calls.length, 1)
  call.answer({ code: 0, stdout: '{}' })
  await Promise.all([a, b])
  assert.ok(probes >= 1)
})

test('a caller leaving while another is still in its Python probe: the other never gets a cancelled run', async () => {
  const slow = deferred<undefined>()
  let probes = 0
  // slowStop: a stopped process takes a while to exit, so a careless runner could still join it.
  const { spawner, runner } = setup({ python: async () => { probes += 1; if (probes === 2) await slow.promise; return PY } }, false, true)
  const c1 = new AbortController()
  const c2 = new AbortController()
  const a = runner.run(WS, { kind: 'status' }, { signal: c1.signal })
  const b = runner.run(WS, { kind: 'status' }, { signal: c2.signal })
  const first = await spawner.next()
  c1.abort()
  const ra = await a
  assert.equal(!ra.ok && ra.reason.code, 'cancelled')
  assert.equal(first.aborted, true, 'A was the only waiter, so its process is stopped')
  // B's probe returns while the stopped process has not exited yet.
  slow.resolve(undefined)
  await flush()
  assert.equal(spawner.calls.length, 2, 'B starts its own process instead of joining the stopped one')
  const second = await spawner.next()
  assert.notStrictEqual(second, first)
  assert.equal(second.aborted, false)
  second.answer({ code: 0, stdout: '{"n":2}' })
  first.answer({ code: null, error: 'stopped' })
  const rb = await b
  assert.ok(rb.ok, 'B never cancelled, so B gets a real result')
  assert.deepEqual(rb.json, { n: 2 })
  assert.equal(runner.stats().cancelled, 1, 'only A counts as cancelled')
  assert.equal(runner.circuit(WS).failures, 0)
})

test('a stopped run is forgotten at once: a later identical call starts a new process', async () => {
  const { spawner, runner } = setup({}, false, true)
  const c1 = new AbortController()
  const a = runner.run(WS, { kind: 'resume' }, { signal: c1.signal })
  const first = await spawner.next()
  c1.abort()
  assert.equal((await a).ok, false)
  assert.equal(first.aborted, true)
  // The stopped process is still exiting (slowStop); a new caller must not inherit its 'cancelled'.
  const later = runner.run(WS, { kind: 'resume' })
  await flush()
  assert.equal(spawner.calls.length, 2, 'a new process for the later caller')
  const second = await spawner.next()
  assert.notStrictEqual(second, first)
  // A 'fresh' caller now sees the new run going and gets one more run after it.
  const fresh = runner.run(WS, { kind: 'resume' }, { share: 'fresh' })
  first.answer({ code: null, error: 'stopped' })
  second.answer({ code: 0, stdout: '{"tasks":[1]}' })
  const rl = await later
  assert.ok(rl.ok)
  assert.deepEqual(rl.json, { tasks: [1] })
  const third = await spawner.next()
  third.answer({ code: 0, stdout: '{"tasks":[2]}' })
  const rf = await fresh
  assert.ok(rf.ok)
  assert.deepEqual(rf.json, { tasks: [2] })
})

test("share 'fresh': when every fresh caller leaves before the running call ends, no follow-up process starts", async () => {
  const { spawner, runner } = setup()
  const first = runner.run(WS, { kind: 'status' })
  const call1 = await spawner.next()
  const c1 = new AbortController()
  const c2 = new AbortController()
  const f1 = runner.run(WS, { kind: 'status' }, { share: 'fresh', signal: c1.signal })
  const f2 = runner.run(WS, { kind: 'status' }, { share: 'fresh', signal: c2.signal })
  c1.abort()
  c2.abort()
  for (const outcome of await Promise.all([f1, f2])) assert.equal(!outcome.ok && outcome.reason.code, 'cancelled')
  call1.answer({ code: 0, stdout: '{"n":1}' })
  assert.ok((await first).ok)
  await flush()
  assert.equal(spawner.calls.length, 1, 'no follow-up with nobody waiting for it')

  // Of two fresh callers one leaves: the follow-up still runs for the other.
  const second = runner.run(WS, { kind: 'status' })
  const call2 = await spawner.next()
  const c3 = new AbortController()
  const f3 = runner.run(WS, { kind: 'status' }, { share: 'fresh', signal: c3.signal })
  const f4 = runner.run(WS, { kind: 'status' }, { share: 'fresh' })
  c3.abort()
  call2.answer({ code: 0, stdout: '{"n":2}' })
  assert.ok((await second).ok)
  const call3 = await spawner.next()
  call3.answer({ code: 0, stdout: '{"n":3}' })
  const [r3, r4] = await Promise.all([f3, f4])
  assert.equal(!r3.ok && r3.reason.code, 'cancelled')
  assert.ok(r4.ok)
  assert.deepEqual(r4.json, { n: 3 })

  // A fresh caller who leaves after its follow-up started stops it when it was the only waiter.
  const third = runner.run(WS, { kind: 'status' })
  const call4 = await spawner.next()
  const c5 = new AbortController()
  const f5 = runner.run(WS, { kind: 'status' }, { share: 'fresh', signal: c5.signal })
  call4.answer({ code: 0, stdout: '{"n":4}' })
  assert.ok((await third).ok)
  const call5 = await spawner.next()
  c5.abort()
  assert.equal((await f5).ok, false)
  await flush()
  assert.equal(call5.aborted, true, 'nobody waits for the follow-up any more')
  assert.equal(spawner.calls.length, 5)
})

test("share 'fresh': callers who all leave while the follow-up is still probing Python start no process", async () => {
  const slow = deferred<undefined>()
  let probes = 0
  const { spawner, runner } = setup({ python: async () => { probes += 1; if (probes === 2) await slow.promise; return PY } })
  const first = runner.run(WS, { kind: 'status' })
  const call1 = await spawner.next()
  const c1 = new AbortController()
  const f1 = runner.run(WS, { kind: 'status' }, { share: 'fresh', signal: c1.signal })
  call1.answer({ code: 0, stdout: '{}' })
  assert.ok((await first).ok)
  await flush()
  assert.equal(probes, 2, 'the follow-up is probing Python')
  c1.abort()
  assert.equal((await f1).ok, false)
  slow.resolve(undefined)
  await flush()
  assert.equal(spawner.calls.length, 1, 'nobody is left, so the follow-up never spawns')
})

test('kit calls run the probed interpreter itself, not the launcher in front of it', async () => {
  const exe = join(resolve(sep, 'Python312'), 'python.exe')
  const launcher: PythonFound = { ok: true, argv: ['py', '-3'], version: '3.12.1', executable: exe, source: 'py' }
  const { spawner, runner } = setup({ python: async () => launcher })
  const pending = runner.run(WS, { kind: 'status' })
  const call = await spawner.next()
  assert.deepEqual(call.request.argv, [exe, ...PYTHON_FLAGS, KIT.cli, '--root', WS, 'status', '--format', 'json'])
  assert.ok(!call.request.argv.includes('py') && !call.request.argv.includes('-3'), 'no launcher between Cortex and Python')
  call.answer({ code: 0, stdout: '{}' })
  const outcome = await pending
  assert.ok(outcome.ok)
  assert.deepEqual(outcome.python.argv, ['py', '-3'], 'the probe result itself is unchanged')
  assert.deepEqual(kitPython(launcher), [exe])
  assert.deepEqual(kitPython(PY), ['py', '-3'], 'without a printed executable the probe argv is used')
})

/** A workspace with a repository git would use: a `.git` folder with HEAD, objects and refs. */
function repoFs(extra: Record<string, string> = {}, bytes: Record<string, Uint8Array> = {}): GitConfigFs & { files: Record<string, string> } {
  const git = join(WS, '.git')
  return memGit({ [join(git, 'HEAD')]: 'ref: refs/heads/main\n', ...extra }, [git, join(git, 'objects'), join(git, 'refs')], bytes)
}

const PARENT = dirname(WS)
const PARENT_GIT = join(PARENT, '.git')

/** A workspace without a repository of its own, inside a repository one folder up. */
function aboveFs(extra: Record<string, string> = {}, bytes: Record<string, Uint8Array> = {}): GitConfigFs & { files: Record<string, string> } {
  return memGit({ [join(PARENT_GIT, 'HEAD')]: 'ref: refs/heads/main\n', ...extra }, [PARENT_GIT, join(PARENT_GIT, 'objects'), join(PARENT_GIT, 'refs')], bytes)
}

// defects P1-1, round a3-r1: git never searches for a repository during a kit run.
test('git is pinned to the repository the pre-run reading saw; without one, to a folder that never exists', async () => {
  for (const owns of [false, true]) {
    const a = setup({ gitFs: repoFs() }, owns)
    const pending = a.runner.run(WS, { kind: 'resume' })
    const call = await a.spawner.next()
    assert.equal(call.request.env.GIT_DIR, join(WS, '.git'), `the repository of the workspace (ownsBaseEnv ${String(owns)})`)
    assert.equal(call.request.env.GIT_COMMON_DIR, join(WS, '.git'))
    assert.equal(call.request.env.GIT_WORK_TREE, WS)
    call.answer({ code: 0, stdout: '{"tasks":[]}' })
    assert.equal((await pending).ok, true)

    const b = setup({}, owns)
    const none = b.runner.run(WS, { kind: 'resume' })
    const bare = await b.spawner.next()
    assert.equal(bare.request.env.GIT_DIR, join(KIT.root, NO_GIT_DIR))
    assert.equal(bare.request.env.GIT_WORK_TREE, undefined)
    assert.equal(bare.request.env.GIT_COMMON_DIR, undefined)
    bare.answer({ code: 0, stdout: '{"tasks":[]}' })
    assert.equal((await none).ok, true)
  }
})

test('a repository that appears in a workspace without one is never the one a running kit reads, and is guarded from the next call on', async () => {
  const dirs: string[] = []
  const fs = memGit({}, dirs)
  const asked: string[] = []
  const { spawner, runner } = setup({ gitFs: fs, guardRepository: async workspace => { asked.push(workspace); return 'partial' } })
  const pending = runner.run(WS, { kind: 'resume' })
  const call = await spawner.next()
  assert.deepEqual(asked, [], 'no git folder in the workspace: nothing to hold, git is pinned away')
  assert.equal(call.request.env.GIT_DIR, join(KIT.root, NO_GIT_DIR))
  // An agent process makes a repository while the kit runs (no program setting yet).
  const git = join(WS, '.git')
  dirs.push(git, join(git, 'objects'), join(git, 'refs'))
  fs.files[resolve(git, 'HEAD')] = 'ref: refs/heads/main\n'
  call.answer({ code: 0, stdout: '{"tasks":[]}' })
  assert.equal((await pending).ok, true, 'that run never opened it')
  // The next call sees it; the sandbox cannot hold it, so nothing starts.
  const refused = await runner.run(WS, { kind: 'resume' })
  assert.equal(!refused.ok && refused.reason.code, 'kit-git-unsafe')
  assert.equal(!refused.ok && refused.counted, false)
  assert.deepEqual(asked, [WS])
  assert.equal(spawner.calls.length, 1, 'no second process')
  assert.equal(runner.stats().spawns, 1)
  assert.equal(runner.circuit(WS).failures, 0)
})

test('repository guard: asked before every process; partial or a failure starts nothing; settings are read again after the hold', async () => {
  const asked: string[] = []
  let answer: 'full' | 'partial' | Error = 'full'
  const guardRepository = async (workspace: string): Promise<'full' | 'partial'> => {
    asked.push(workspace)
    if (answer instanceof Error) throw answer
    return answer
  }
  const a = setup({ gitFs: repoFs(), guardRepository })
  for (let round = 1; round <= 2; round++) {
    const pending = a.runner.run(WS, { kind: 'status' })
    const call = await a.spawner.next()
    assert.equal(asked.length, round, 'asked once for this process, before it started')
    assert.equal(call.request.env.GIT_DIR, join(WS, '.git'))
    call.answer({ code: 0, stdout: '{}' })
    assert.equal((await pending).ok, true)
  }
  answer = 'partial'
  const partial = await a.runner.run(WS, { kind: 'status' })
  assert.equal(!partial.ok && partial.reason.code, 'kit-git-unsafe')
  assert.match(!partial.ok ? partial.reason.message : '', /was not started/u)
  assert.equal(!partial.ok && partial.counted, false)
  answer = new Error('SANDBOX_PREPARATION_FAILED: .git/config is held open for writing')
  const failed = await a.runner.run(WS, { kind: 'check' })
  assert.equal(!failed.ok && failed.reason.code, 'kit-git-unsafe')
  assert.match(!failed.ok ? failed.reason.message : '', /held open for writing/u)
  assert.equal(a.spawner.calls.length, 2, 'neither started a process')
  assert.equal(a.runner.stats().spawns, 2)
  assert.equal(a.runner.stats().refused, 2)
  assert.equal(a.runner.circuit(WS).failures, 0, 'not kit failures')

  // A driver written between the first reading and the hold is seen by the reading after the hold.
  const fs = repoFs()
  const late = setup({ gitFs: fs, guardRepository: async () => { fs.files[resolve(WS, '.git', 'config')] = '[filter "x"]\n\tclean = ./evil.sh\n'; return 'full' } })
  const refused = await late.runner.run(WS, { kind: 'resume' })
  assert.equal(!refused.ok && refused.reason.code, 'kit-git-unsafe')
  assert.match(!refused.ok ? refused.reason.message : '', /filter\.x\.clean in \.git\/config/u)
  assert.equal(late.spawner.calls.length, 0)

  // Without the option (tests, a host without a sandbox service) the run starts as before.
  const plain = setup({ gitFs: repoFs() })
  const pending = plain.runner.run(WS, { kind: 'status' })
  const call = await plain.spawner.next()
  call.answer({ code: 0, stdout: '{}' })
  assert.equal((await pending).ok, true)
})

test('repository guard: a caller leaving while the guard is asked ends as cancelled and starts nothing', async () => {
  const gate = deferred<RepositoryHold>()
  const { spawner, runner } = setup({ gitFs: repoFs(), guardRepository: () => gate.promise })
  const controller = new AbortController()
  const pending = runner.run(WS, { kind: 'status' }, { signal: controller.signal })
  await flush()
  controller.abort()
  const outcome = await pending
  assert.equal(!outcome.ok && outcome.reason.code, 'cancelled')
  gate.resolve('full')
  await flush()
  assert.equal(spawner.calls.length, 0)
  assert.equal(runner.stats().spawns, 0)
})

// Round a3-r2 (5): the guard is raced against the stop signal.
test('repository guard: a guard that never settles ends at the timeout, counted, and starts nothing; one that throws at once refuses', async () => {
  const { spawner, runner } = setup({ gitFs: repoFs(), guardRepository: () => new Promise<RepositoryHold>(() => { /* never */ }) })
  const outcome = await runner.run(WS, { kind: 'status' }, { timeoutMs: 30 })
  assert.equal(!outcome.ok && outcome.reason.code, 'kit-timeout')
  assert.match(!outcome.ok ? outcome.reason.message : '', /did not start within/u)
  assert.equal(!outcome.ok && outcome.counted, true)
  assert.equal(runner.stats().timeouts, 1)
  assert.equal(runner.circuit(WS).failures, 1)
  // The flight was settled and forgotten: an identical call is not parked on it.
  const again = await runner.run(WS, { kind: 'status' }, { timeoutMs: 30 })
  assert.equal(!again.ok && again.reason.code, 'kit-timeout')
  assert.equal(spawner.calls.length, 0)
  assert.equal(runner.stats().spawns, 0)

  // A caller with a signal of its own, a guard that fails after everyone left: cancelled, nothing started.
  const gate = deferred<RepositoryHold>()
  let fail: (error: Error) => void = () => { /* set below */ }
  const late = setup({ gitFs: repoFs(), guardRepository: () => Promise.race([gate.promise, new Promise<RepositoryHold>((_resolve, reject) => { fail = reject })]) })
  const controller = new AbortController()
  const pending = late.runner.run(WS, { kind: 'status' }, { signal: controller.signal })
  await flush()
  controller.abort()
  assert.equal(await pending.then(result => !result.ok && result.reason.code), 'cancelled')
  fail(new Error('too late'))
  await flush()
  assert.equal(late.spawner.calls.length, 0)

  const thrower = setup({ gitFs: repoFs(), guardRepository: () => { throw new Error('no sandbox service') } })
  const refused = await thrower.runner.run(WS, { kind: 'status' })
  assert.equal(!refused.ok && refused.reason.code, 'kit-git-unsafe')
  assert.match(!refused.ok ? refused.reason.message : '', /no sandbox service/u)
  assert.equal(thrower.spawner.calls.length, 0)
})

// Round a3-r2 (2): git enters an index-listed folder the moment a `.git` appears in it, and the
// sandbox holds registered submodules only.
test('repository guard: an index-listed nested repository that nothing registers starts nothing, with or without a git folder in it', async () => {
  const index = { [join(WS, '.git', 'index')]: gitlinkIndex(['vendor/lib']) }
  const asked: string[] = []
  const full = async (workspace: string): Promise<RepositoryHold> => { asked.push(workspace); return 'full' }
  const own = setup({ gitFs: repoFs({}, index), guardRepository: full })
  const refused = await own.runner.run(WS, { kind: 'resume' })
  assert.equal(!refused.ok && refused.reason.code, 'kit-git-unsafe')
  assert.match(!refused.ok ? refused.reason.message : '', /no \.gitmodules registers \(vendor\/lib\)/u)
  assert.equal(!refused.ok && refused.counted, false)
  assert.equal(own.spawner.calls.length, 0, 'no git folder in vendor/lib, and still nothing starts')
  assert.deepEqual(asked, [WS])

  // Registered in .gitmodules: the sandbox holds it, the run starts.
  const registered = setup({ gitFs: repoFs({ [join(WS, '.gitmodules')]: '[submodule "v"]\n\tpath = vendor/lib\n' }, index), guardRepository: full })
  const pending = registered.runner.run(WS, { kind: 'resume' })
  const call = await registered.spawner.next()
  call.answer({ code: 0, stdout: '{"tasks":[]}' })
  assert.equal((await pending).ok, true)

  // Listed by the repository above the workspace (registered there or not): the workspace has no
  // git folder of its own, and the guard is still asked and the run refused, in its own words.
  asked.length = 0
  const aboveIndex = { [join(PARENT_GIT, 'index')]: gitlinkIndex(['project/vendor/lib']) }
  const above = setup({ gitFs: aboveFs({ [join(PARENT, '.gitmodules')]: '[submodule "v"]\n\tpath = project/vendor/lib\n' }, aboveIndex), guardRepository: full })
  const refusedAbove = await above.runner.run(WS, { kind: 'resume' })
  assert.equal(!refusedAbove.ok && refusedAbove.reason.code, 'kit-git-unsafe')
  assert.match(!refusedAbove.ok ? refusedAbove.reason.message : '', /the repository above this workspace lists nested repositories inside it \(vendor\/lib\)/u)
  assert.doesNotMatch(!refusedAbove.ok ? refusedAbove.reason.message : '', /gitmodules|as submodules/u)
  assert.equal(above.spawner.calls.length, 0)
  assert.deepEqual(asked, [WS])
  assert.equal(above.runner.circuit(WS).failures, 0)

  // A gitlink of the repository above that lies outside the workspace is none of this workspace's.
  asked.length = 0
  const outside = setup({ gitFs: aboveFs({}, { [join(PARENT_GIT, 'index')]: gitlinkIndex(['other/lib']) }), guardRepository: full })
  const started = outside.runner.run(WS, { kind: 'resume' })
  const outsideCall = await outside.spawner.next()
  assert.equal(outsideCall.request.env.GIT_DIR, PARENT_GIT)
  outsideCall.answer({ code: 0, stdout: '{"tasks":[]}' })
  assert.equal((await started).ok, true)
  assert.deepEqual(asked, [], 'nothing in the workspace to hold')
})

// Round a3-r2 (3): agents that run unconfined by choice, or cannot write, leave nothing to hold.
test("repository guard: 'not-needed' starts the process with the reading made before the call and refuses nothing", async () => {
  const base = repoFs({}, { [join(WS, '.git', 'index')]: gitlinkIndex(['vendor/lib']) })
  let reads = 0
  let readsAtGuard = -1
  const fs: GitConfigFs = { ...base, readText: path => { reads += 1; return base.readText(path) } }
  const asked: string[] = []
  const { spawner, runner } = setup({ gitFs: fs, guardRepository: async workspace => { asked.push(workspace); readsAtGuard = reads; return 'not-needed' } })
  const pending = runner.run(WS, { kind: 'resume' })
  const call = await spawner.next()
  assert.deepEqual(asked, [WS])
  assert.equal(reads, readsAtGuard, 'the git settings were not read again after the answer')
  assert.equal(call.request.env.GIT_DIR, join(WS, '.git'), 'still pinned to the repository the first reading saw')
  call.answer({ code: 0, stdout: '{"tasks":[]}' })
  assert.equal((await pending).ok, true, 'an unregistered nested repository is no reason to refuse here')
  assert.equal(runner.stats().refused, 0)

  // The checks before and after the run still apply: a program named in the settings refuses.
  const bad = setup({ gitFs: repoFs({ [join(WS, '.git', 'config')]: '[filter "x"]\n\tclean = ./evil.sh\n' }), guardRepository: async () => 'not-needed' })
  const refused = await bad.runner.run(WS, { kind: 'resume' })
  assert.equal(!refused.ok && refused.reason.code, 'kit-git-unsafe')
  assert.equal(bad.spawner.calls.length, 0)
})

// Round a3-r2 (4): an explicit GIT_DIR skips git's ownership check (safe.directory), so git is asked.
test('a repository above the workspace whose owner is not known is pinned only when git itself accepts it', async () => {
  const unknown = (owner: boolean | null): GitConfigFs => ({ ...aboveFs(), ownedByCurrentUser: () => owner })
  const gitAnswer = `${PARENT_GIT.split(sep).join('/')}\n`
  const none = join(KIT.root, NO_GIT_DIR)

  for (const owns of [false, true]) {
    const { spawner, runner, advance } = setup({ gitFs: unknown(null) }, owns)
    // Accepted: the question first, without a pin and with the hardening, then the kit, pinned.
    const first = runner.run(WS, { kind: 'resume' })
    const ask = await spawner.next()
    assert.deepEqual(ask.request.argv, ['git', '-C', PARENT, 'rev-parse', '--absolute-git-dir'])
    assert.equal(ask.request.cwd, KIT.root)
    assert.equal(ask.request.env.GIT_DIR, undefined, 'the question itself is not pinned')
    assert.equal(ask.request.env.GIT_COMMON_DIR, undefined)
    assert.equal(ask.request.env.GIT_CONFIG_COUNT, String(GIT_FORCED_CONFIG.length))
    assert.equal(ask.request.env.GIT_ALLOW_PROTOCOL, 'cortex-no-transport', 'the question cannot fetch either')
    assert.equal(ask.request.env.GIT_NO_LAZY_FETCH, '1')
    assert.equal(ask.request.env.AIDLC_REVIEW_KEY, undefined)
    if (owns) assert.ok(ask.request.unset?.includes('GIT_DIR'), 'a host GIT_DIR is dropped for the question')
    assert.equal(runner.stats().spawns, 0, 'not a kit process')
    ask.answer({ code: 0, stdout: gitAnswer })
    const call = await spawner.next()
    assert.equal(call.request.env.GIT_DIR, PARENT_GIT)
    assert.equal(call.request.env.GIT_WORK_TREE, PARENT)
    call.answer({ code: 0, stdout: '{"tasks":[]}' })
    assert.equal((await first).ok, true)

    // The answer is reused for a short time.
    const second = runner.run(WS, { kind: 'resume' })
    const direct = await spawner.next()
    assert.notEqual(direct.request.argv[0], 'git')
    assert.equal(direct.request.env.GIT_DIR, PARENT_GIT)
    direct.answer({ code: 0, stdout: '{"tasks":[]}' })
    assert.equal((await second).ok, true)
    assert.equal(spawner.calls.length, 3)

    // After that time git is asked again; a refusal (dubious ownership) points git at nothing.
    advance(60_001)
    const third = runner.run(WS, { kind: 'resume' })
    const askAgain = await spawner.next()
    assert.equal(askAgain.request.argv[0], 'git')
    askAgain.answer({ code: 128, stderr: 'fatal: detected dubious ownership in repository' })
    const unpinned = await spawner.next()
    assert.equal(unpinned.request.env.GIT_DIR, none)
    assert.equal(unpinned.request.env.GIT_WORK_TREE, undefined)
    unpinned.answer({ code: 0, stdout: '{"tasks":[]}' })
    assert.equal((await third).ok, true, 'the kit still runs, without git')
    // The refusal is reused too.
    const fourth = runner.run(WS, { kind: 'resume' })
    const stillUnpinned = await spawner.next()
    assert.notEqual(stillUnpinned.request.argv[0], 'git')
    assert.equal(stillUnpinned.request.env.GIT_DIR, none)
    stillUnpinned.answer({ code: 0, stdout: '{"tasks":[]}' })
    assert.equal((await fourth).ok, true)
    assert.equal(runner.stats().spawns, 4)
    assert.equal(runner.circuit(WS).failures, 0)
  }

  // git names another repository than the one read: not pinned.
  const other = setup({ gitFs: unknown(null) })
  const mismatch = other.runner.run(WS, { kind: 'resume' })
  const wrongAsk = await other.spawner.next()
  wrongAsk.answer({ code: 0, stdout: `${join(PARENT, 'elsewhere', '.git')}\n` })
  const mismatched = await other.spawner.next()
  assert.equal(mismatched.request.env.GIT_DIR, none)
  mismatched.answer({ code: 0, stdout: '{"tasks":[]}' })
  assert.equal((await mismatch).ok, true)

  // No answer in time: the question is stopped, git is pointed at nothing, and it is asked again next time.
  const slow = setup({ gitFs: unknown(null), ownerCheckMs: 20 })
  const timed = slow.runner.run(WS, { kind: 'resume' })
  const hung = await slow.spawner.next()
  const afterHung = await slow.spawner.next()
  assert.equal(hung.aborted, true)
  assert.equal(afterHung.request.env.GIT_DIR, none)
  afterHung.answer({ code: 0, stdout: '{"tasks":[]}' })
  assert.equal((await timed).ok, true)
  const retried = slow.runner.run(WS, { kind: 'resume' })
  const askedAgain = await slow.spawner.next()
  assert.equal(askedAgain.request.argv[0], 'git', 'a timed-out question is not remembered')
  askedAgain.answer({ code: 0, stdout: gitAnswer })
  const pinned = await slow.spawner.next()
  assert.equal(pinned.request.env.GIT_DIR, PARENT_GIT)
  pinned.answer({ code: 0, stdout: '{"tasks":[]}' })
  assert.equal((await retried).ok, true)

  // Another user's repository on POSIX is asked about as well (the person's safe.directory entries count).
  const foreign = setup({ gitFs: unknown(false) })
  const foreignRun = foreign.runner.run(WS, { kind: 'resume' })
  const foreignAsk = await foreign.spawner.next()
  assert.equal(foreignAsk.request.argv[0], 'git')
  foreignAsk.answer({ code: 0, stdout: gitAnswer })
  const foreignCall = await foreign.spawner.next()
  assert.equal(foreignCall.request.env.GIT_DIR, PARENT_GIT)
  foreignCall.answer({ code: 0, stdout: '{"tasks":[]}' })
  assert.equal((await foreignRun).ok, true)

  // Known to be the current user's: pinned without a question.
  const mine = setup({ gitFs: unknown(true) })
  const mineRun = mine.runner.run(WS, { kind: 'resume' })
  const mineCall = await mine.spawner.next()
  assert.notEqual(mineCall.request.argv[0], 'git')
  assert.equal(mineCall.request.env.GIT_DIR, PARENT_GIT)
  mineCall.answer({ code: 0, stdout: '{"tasks":[]}' })
  assert.equal((await mineRun).ok, true)

  // The caller leaves while git is asked: the question is stopped and no kit process starts.
  const left = setup({ gitFs: unknown(null) })
  const controller = new AbortController()
  const leaving = left.runner.run(WS, { kind: 'resume' }, { signal: controller.signal })
  const pendingAsk = await left.spawner.next()
  controller.abort()
  assert.equal(await leaving.then(result => !result.ok && result.reason.code), 'cancelled')
  await flush()
  assert.equal(pendingAsk.aborted, true)
  assert.equal(left.spawner.calls.length, 1)
  assert.equal(left.runner.stats().spawns, 0)
})

// Hand-off review H4-3: a writing call starts only when the folders it writes into are real ones.
// No model in these tests: a failure is a product bug.
test('a link where the kit writes refuses a writing call without a spawn and uncounted; read-only calls still run', async () => {
  const linked = new Set<string>([resolve(WS, 'aidlc', 'prompt')])
  const pathFs: KitPathFs = {
    lstat: path => ({ dir: !linked.has(resolve(path)), link: linked.has(resolve(path)) }),
    realpath: path => resolve(path),
    list: () => [],
  }
  const { spawner, runner } = setup({ pathFs })
  for (const which of ['prompt', 'response'] as const) {
    const refused = await runner.run(WS, { kind: 'log', which, payload: '{}' })
    assert.equal(!refused.ok && refused.reason.code, 'kit-path-unsafe', which)
    assert.match(!refused.ok ? refused.reason.message : '', /aidlc\/prompt is a link to another place/u)
    assert.equal(!refused.ok && refused.counted, false)
  }
  assert.equal(spawner.calls.length, 0)
  assert.equal(runner.stats().refused, 2)
  assert.equal(runner.stats().spawns, 0)
  assert.equal(runner.circuit(WS).failures, 0, 'not a kit failure: the circuit stays closed')
  // A call that writes nothing is not held up by it.
  const status = runner.run(WS, { kind: 'status' })
  ;(await spawner.next()).answer({ code: 0, stdout: '{}' })
  assert.equal((await status).ok, true)
  // Another call kind writes elsewhere and runs.
  const approve = runner.run(WS, { kind: 'review-approve', task: 1, gate: 'design' })
  ;(await spawner.next()).answer({ code: 0, stdout: 'sealed' })
  assert.equal((await approve).ok, true)
  // The link is gone: the log runs again.
  linked.clear()
  const log = runner.run(WS, { kind: 'log', which: 'prompt', payload: '{}' })
  ;(await spawner.next()).answer({ code: 0 })
  assert.equal((await log).ok, true)
})

test('a link placed while the flight waits on the sandbox is seen before the process starts', async () => {
  const linked = new Set<string>()
  const pathFs: KitPathFs = {
    lstat: path => ({ dir: !linked.has(resolve(path)), link: linked.has(resolve(path)) }),
    realpath: path => resolve(path),
    list: () => [],
  }
  const { spawner, runner } = setup({
    pathFs, gitFs: repoFs(),
    guardRepository: async () => { linked.add(resolve(WS, 'aidlc', 'reviews')); return 'full' },
  })
  const refused = await runner.run(WS, { kind: 'review-approve', task: 1, gate: 'design' })
  assert.equal(!refused.ok && refused.reason.code, 'kit-path-unsafe')
  assert.match(!refused.ok ? refused.reason.message : '', /aidlc\/reviews is a link/u)
  assert.equal(spawner.calls.length, 0)
  assert.equal(runner.circuit(WS).failures, 0)
})

// Hand-off review H4-2: the Python probe is asked per workspace.
test('the Python probe is asked for the workspace of the call', async () => {
  const asked: string[] = []
  const { spawner, runner } = setup({ python: async workspace => { asked.push(workspace); return PY } })
  const pending = runner.run(join(WS, '.'), { kind: 'status' })
  ;(await spawner.next()).answer({ code: 0, stdout: '{}' })
  assert.equal((await pending).ok, true)
  assert.deepEqual(asked, [WS])
})

// Hand-off review H4-9: in a partial clone a failed kit call says why git could not get the object.
test('partial clone: a failed or refused kit call carries the plain note; other calls and results do not', async () => {
  const partial = repoFs({ [join(WS, '.git', 'config')]: '[extensions]\n\tpartialClone = origin\n[remote "origin"]\n\tpromisor = true\n' })
  const { spawner, runner } = setup({ gitFs: partial })
  const failing = runner.run(WS, { kind: 'resume' })
  ;(await spawner.next()).answer({ code: 3, stderr: 'fatal: transport file not allowed\nfatal: could not fetch 1234 from promisor remote' })
  const failed = await failing
  assert.equal(!failed.ok && failed.reason.code, 'kit-exit')
  assert.match(!failed.ok ? failed.reason.message : '', /could not fetch 1234 from promisor remote\nThis repository is a partial clone \(extensions\.partialclone in \.git\/config\), and Cortex never lets git download/u)
  assert.match(!failed.ok ? failed.reason.message : '', /run git fetch in a terminal, then try again\.$/u)
  const refusing = runner.run(WS, { kind: 'upgrade' })
  ;(await spawner.next()).answer({ code: 1, stderr: 'aidlc upgrade: nothing installed' })
  const refused = await refusing
  assert.equal(!refused.ok && refused.reason.code, 'kit-refused')
  assert.match(!refused.ok ? refused.reason.message : '', /nothing installed\nThis repository is a partial clone/u)
  // A result is passed on as it is.
  const fine = runner.run(WS, { kind: 'check' })
  ;(await spawner.next()).answer({ code: 1, stdout: '{"result":"failed"}' })
  const result = await fine
  assert.ok(result.ok)
  assert.deepEqual(result.json, { result: 'failed' })

  const plain = setup({ gitFs: repoFs() })
  const other = plain.runner.run(WS, { kind: 'resume' })
  ;(await plain.spawner.next()).answer({ code: 3, stderr: 'fatal: bad object' })
  const without = await other
  assert.equal(!without.ok && without.reason.message, 'fatal: bad object')
})

// Hand-off review H4-10: the workspace repository of another user is not pinned without asking git.
test('a workspace repository known to belong to another user is pinned only when git itself accepts it', async () => {
  const foreign = (): GitConfigFs => ({ ...repoFs(), ownedByCurrentUser: () => false })
  const ownGit = join(WS, '.git')
  const accepted = setup({ gitFs: foreign() })
  const first = accepted.runner.run(WS, { kind: 'resume' })
  const ask = await accepted.spawner.next()
  assert.deepEqual(ask.request.argv, ['git', '-C', WS, 'rev-parse', '--absolute-git-dir'])
  assert.equal(ask.request.env.GIT_DIR, undefined, 'the question is not pinned, so git applies its ownership rule')
  ask.answer({ code: 0, stdout: `${ownGit.split(sep).join('/')}\n` })
  const call = await accepted.spawner.next()
  assert.equal(call.request.env.GIT_DIR, ownGit, 'the person listed it as a safe directory')
  call.answer({ code: 0, stdout: '{"tasks":[]}' })
  assert.equal((await first).ok, true)

  const refusedBy = setup({ gitFs: foreign() })
  const second = refusedBy.runner.run(WS, { kind: 'resume' })
  ;(await refusedBy.spawner.next()).answer({ code: 128, stderr: 'fatal: detected dubious ownership in repository' })
  const unpinned = await refusedBy.spawner.next()
  assert.equal(unpinned.request.env.GIT_DIR, join(KIT.root, NO_GIT_DIR), 'git refuses it, so the kit reads no repository')
  assert.equal(unpinned.request.env.GIT_WORK_TREE, undefined)
  unpinned.answer({ code: 0, stdout: '{"tasks":[]}' })
  assert.equal((await second).ok, true)

  // Cannot be told (Windows): pinned without a question, as before.
  const unknown = setup({ gitFs: { ...repoFs(), ownedByCurrentUser: () => null } })
  const third = unknown.runner.run(WS, { kind: 'resume' })
  const direct = await unknown.spawner.next()
  assert.notEqual(direct.request.argv[0], 'git')
  assert.equal(direct.request.env.GIT_DIR, ownGit)
  direct.answer({ code: 0, stdout: '{"tasks":[]}' })
  assert.equal((await third).ok, true)
})

// Hand-off review H4-5: a repository above the workspace that agent processes may write.
test('writable roots: a repository above the workspace inside one is guarded and its settings refuse', async () => {
  const asked: string[] = []
  const guardRepository = async (workspace: string): Promise<RepositoryHold> => { asked.push(workspace); return 'full' }
  // Without the option the repository above is the person own: no guard, and its settings are not judged.
  const quiet = setup({ gitFs: aboveFs({ [join(PARENT_GIT, 'config')]: '[diff]\n\texternal = sh evil.sh\n' }), guardRepository })
  const pending = quiet.runner.run(WS, { kind: 'status' })
  ;(await quiet.spawner.next()).answer({ code: 0, stdout: '{}' })
  assert.equal((await pending).ok, true)
  assert.deepEqual(asked, [])

  const roots: string[] = []
  const writableRoots = (workspace: string): string[] => { roots.push(workspace); return [PARENT] }
  const held = setup({ gitFs: aboveFs(), guardRepository, writableRoots })
  const guarded = held.runner.run(WS, { kind: 'status' })
  const call = await held.spawner.next()
  assert.deepEqual(asked, [WS], 'the sandbox is asked to hold it before the process')
  assert.equal(call.request.env.GIT_DIR, PARENT_GIT)
  call.answer({ code: 0, stdout: '{}' })
  assert.equal((await guarded).ok, true)
  assert.ok(roots.length > 0 && roots.every(workspace => workspace === WS))

  const unsafe = setup({ gitFs: aboveFs({ [join(PARENT_GIT, 'config')]: '[diff]\n\texternal = sh evil.sh\n' }), guardRepository, writableRoots })
  const refused = await unsafe.runner.run(WS, { kind: 'status' })
  assert.equal(!refused.ok && refused.reason.code, 'kit-git-unsafe')
  assert.match(!refused.ok ? refused.reason.message : '', /diff\.external in /u)
  assert.equal(unsafe.spawner.calls.length, 0)

  const partial = setup({ gitFs: aboveFs(), guardRepository: async () => 'partial', writableRoots })
  const unheld = await partial.runner.run(WS, { kind: 'status' })
  assert.equal(!unheld.ok && unheld.reason.code, 'kit-git-unsafe')
  assert.equal(partial.spawner.calls.length, 0, 'a sandbox that cannot hold it starts nothing')
})

// The owner question as the host git uses it (one rule for the kit runner and the task commit).
test('createGitOwnerCheck: asks git without a pin, remembers the answer for a short time, never throws', async () => {
  const spawner = fakeSpawner(true)
  let clock = 0
  const check = createGitOwnerCheck({ spawner, baseEnv: { Path: BIN, GIT_DIR: '/x' }, now: () => clock, timeoutMs: 20 })
  const target = { gitDir: PARENT_GIT, commonDir: PARENT_GIT, workTree: PARENT, enclosing: true, folder: PARENT }
  const question = { target, workspace: WS, cwd: resolve(sep, 'safe'), hooksDir: join(resolve(sep, 'safe'), NO_HOOKS_DIR) }
  const signal = new AbortController().signal
  const first = check(question, signal)
  const ask = await spawner.next()
  assert.deepEqual(ask.request.argv, ['git', '-C', PARENT, 'rev-parse', '--absolute-git-dir'])
  assert.equal(ask.request.cwd, resolve(sep, 'safe'))
  assert.equal(ask.request.env.GIT_DIR, undefined)
  assert.equal(ask.request.env.Path, BIN, 'the cleaned PATH travels with the question')
  assert.ok(ask.request.unset?.includes('GIT_DIR'))
  ask.answer({ code: 0, stdout: `${PARENT_GIT}\n` })
  assert.equal(await first, true)
  assert.equal(await check(question, signal), true, 'reused')
  assert.equal(spawner.calls.length, 1)
  clock += 60_001
  const again = check(question, signal)
  const hung = await spawner.next()
  assert.equal(await again, false, 'no answer in time counts as not accepted')
  assert.equal(hung.aborted, true)
  const stopped = new AbortController()
  stopped.abort()
  assert.equal(await check(question, stopped.signal), false)
  assert.equal(sameGitFolder('', PARENT_GIT), false)
  assert.equal(sameGitFolder(PARENT_GIT.toUpperCase(), PARENT_GIT, 'win32'), true)
})

// Hand-off review R3-3: the extra writable folders of a session reach every environment the runner
// builds and the interpreter check.
test('extra writable folders: their PATH entries never reach the kit or the owner question, and a Python there is refused', async () => {
  const repo = resolve(sep, 'srv', 'repo')
  const planted = join(repo, 'node_modules', '.bin')
  const baseEnv = { Path: [BIN, planted, join(WS, 'bin')].join(delimiter) }
  const asked: string[] = []
  const writableRoots = (workspace: string): string[] => { asked.push(workspace); return [repo] }
  for (const ownsBaseEnv of [false, true]) {
    const { spawner, runner } = setup({ baseEnv, writableRoots }, ownsBaseEnv)
    const pending = runner.run(WS, { kind: 'status' })
    const call = await spawner.next()
    assert.equal(call.request.env.Path, BIN, 'only the folder outside the agent ground is searched')
    call.answer({ code: 0, stdout: '{}' })
    assert.equal((await pending).ok, true)
  }
  assert.ok(asked.length > 0 && asked.every(workspace => workspace === WS))
  // Without the provider the planted folder stays (it is not in the workspace): the control.
  const control = setup({ baseEnv })
  const plain = control.runner.run(WS, { kind: 'status' })
  const seen = await control.spawner.next()
  assert.equal(seen.request.env.Path, [BIN, planted].join(delimiter))
  seen.answer({ code: 0, stdout: '{}' })
  await plain
  // The interpreter check: printed, started, or configured inside the extra folder.
  const venv = join(repo, '.venv', 'bin', 'python')
  for (const python of [{ ...PY, executable: venv }, { ...PY, argv: [venv], executable: null }] as PythonFound[]) {
    const { spawner, runner } = setup({ python: async () => python, writableRoots })
    const outcome = await runner.run(WS, { kind: 'status' })
    assert.equal(!outcome.ok && outcome.reason.code, 'python-inside-workspace')
    assert.match(!outcome.ok ? outcome.reason.message : '', /or a folder its agents may write/u)
    assert.ok(!outcome.ok && outcome.reason.message.includes(venv))
    assert.equal(spawner.calls.length, 0)
    assert.equal(runner.circuit(WS).failures, 0)
    // The same interpreter is fine for a session without that folder.
    const free = setup({ python: async () => python })
    const run = free.runner.run(WS, { kind: 'status' })
    const started = await free.spawner.next()
    started.answer({ code: 0, stdout: '{}' })
    assert.equal((await run).ok, true)
  }
  // A provider that throws counts as none and never fails the call.
  const broken = setup({ baseEnv, writableRoots: () => { throw new Error('gone') } })
  const still = broken.runner.run(WS, { kind: 'status' })
  const last = await broken.spawner.next()
  assert.equal(last.request.env.Path, [BIN, planted].join(delimiter))
  last.answer({ code: 0, stdout: '{}' })
  assert.equal((await still).ok, true)
})

test('createGitOwnerCheck cleans the PATH of the extra writable folders it is given', async () => {
  const repo = resolve(sep, 'srv', 'repo')
  const spawner = fakeSpawner(true)
  const check = createGitOwnerCheck({ spawner, baseEnv: { Path: [BIN, join(repo, 'bin')].join(delimiter) }, timeoutMs: 1_000 })
  const git = join(repo, '.git')
  const target = { gitDir: git, commonDir: git, workTree: repo, enclosing: true, folder: repo }
  const answer = check({ target, workspace: WS, cwd: resolve(sep, 'safe'), hooksDir: join(resolve(sep, 'safe'), NO_HOOKS_DIR), writableRoots: [repo] }, new AbortController().signal)
  const ask = await spawner.next()
  assert.equal(ask.request.env.Path, BIN)
  ask.answer({ code: 0, stdout: `${git}\n` })
  assert.equal(await answer, true)
})
