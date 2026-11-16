// Confine-then-spawn (B.4, Q8), the build lock, runner-failure classification, workspace-local
// caches and the toolchain probe.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { ADAPTER_IDS, adapterFor } from '../../src/campaign/index.js'
import { insideWorkspace } from '../../src/host/campaign/roles.js'
import { BuildLock, ConfinedRunner, TargetMutex, classifyRunnerFailure } from '../../src/host/campaign/spawn.js'
import { PROBE_ENV, probeToolchain, versionOf } from '../../src/host/campaign/toolchain.js'
import { RUNNER, ROOT, fakeSpawner, inner, runnerKit, settle } from './helpers.js'

const session = (id = 'child-1') => ({ id, header: { id, origin: 'subagent', parentSession: 's1' } })

test("the spawned argv is the confined one, with the calling child's policy, unless the mode is danger-full-access", async () => {
  const kit = runnerKit()
  const out = await kit.runner.run({ argv: ['cargo', 'check', '--frozen'], cwd: ROOT, env: { CARGO_HOME: join(ROOT, '.cortex/aidlc/cache/cargo') }, session: session('child-7') })
  assert.equal(out.infrastructure, null)
  assert.equal(kit.confined.length, 1)
  assert.equal(kit.confined[0]!.policy.sessionId, 'child-7', 'the policy is resolved for the calling child')
  assert.deepEqual(kit.confined[0]!.argv, ['C:/bin/cargo.exe', 'check', '--frozen'], 'the program is resolved before it is confined')
  assert.deepEqual(kit.spawner.requests[0]!.argv, [RUNNER, '--profile', 'workspace-write', '--', 'C:/bin/cargo.exe', 'check', '--frozen'])
  assert.deepEqual(out.spawned, kit.spawner.requests[0]!.argv)

  kit.modes.set('child-8', 'read-only')
  await kit.runner.run({ argv: ['cargo', 'test'], cwd: ROOT, env: {}, session: session('child-8') })
  assert.equal(kit.spawner.requests[1]!.argv[2], 'read-only')

  kit.modes.set('child-9', 'danger-full-access')
  const free = await kit.runner.run({ argv: ['cargo', 'build'], cwd: ROOT, env: {}, session: session('child-9') })
  assert.equal(kit.confined.length, 2, 'danger-full-access is not confined')
  assert.deepEqual(kit.spawner.requests[2]!.argv, ['C:/bin/cargo.exe', 'build'])
  assert.equal(free.mode, 'danger-full-access')
})

test('without a sandbox a confined mode fails closed: nothing is spawned unconfined', async () => {
  const spawner = fakeSpawner()
  const runner = new ConfinedRunner({ sandbox: null, policy: { resolve: () => ({ mode: 'workspace-write', workspaceRoot: ROOT }) }, spawner })
  const out = await runner.run({ argv: ['npm', 'test'], cwd: ROOT, env: {}, session: session() })
  assert.match(out.infrastructure ?? '', /not run unconfined/u)
  assert.equal(spawner.requests.length, 0)
  const noPolicy = new ConfinedRunner({ sandbox: null, policy: null, spawner })
  assert.match((await noPolicy.run({ argv: ['npm', 'test'], cwd: ROOT, env: {}, session: session() })).infrastructure ?? '', /cannot be confined/u)
  assert.equal(spawner.requests.length, 0)
})

test('a sandbox runner failure is told apart from a build failure', async () => {
  const kit = runnerKit(req => (inner(req.argv).includes('broken') ? { code: 1, stderr: 'info line\nERROR: runner could not start the token\n' } : { code: 101, stderr: 'error[E0308]: mismatched types' }))
  const runnerFailed = await kit.runner.run({ argv: ['cargo', 'broken'], cwd: ROOT, env: {}, session: session() })
  assert.match(runnerFailed.infrastructure ?? '', /sandbox runner failed/u)
  const buildFailed = await kit.runner.run({ argv: ['cargo', 'check'], cwd: ROOT, env: {}, session: session() })
  assert.equal(buildFailed.infrastructure, null)
  assert.equal(buildFailed.code, 101)
  // The classifier mirrors @cortex/sandbox: nonzero exit, exit-code gate, informational lines excluded.
  const rules = [{ allowedExitCodes: [3], fatalSignatures: ['fatal x'], informationalLines: ['fatal x (informational)'] }]
  assert.equal(classifyRunnerFailure(0, 'fatal x', rules), null)
  assert.equal(classifyRunnerFailure(null, 'fatal x', rules), null)
  assert.equal(classifyRunnerFailure(2, 'fatal x', rules), null)
  assert.equal(classifyRunnerFailure(3, 'FATAL X (informational)', rules), null)
  assert.equal(classifyRunnerFailure(3, 'a\nFatal X here', rules), 'Fatal X here')
  assert.equal(classifyRunnerFailure(3, 'anything', [{ fatalSignatures: ['  '] }]), null)
})

test('a build that runs past its deadline is stopped and reported as timed out', async () => {
  const spawner = fakeSpawner()
  spawner.run = req => new Promise(resolve => {
    req.signal.addEventListener('abort', () => resolve({ code: null, signal: null, stdout: '', stderr: '', truncated: false, error: 'stopped' }), { once: true })
  })
  const kit = runnerKit()
  const runner = new ConfinedRunner({ sandbox: { confine: async argv => ({ argv: [...argv] }) }, policy: { resolve: () => ({ mode: 'workspace-write', workspaceRoot: ROOT }) }, spawner })
  void kit
  const out = await runner.run({ argv: ['C:/bin/go.exe', 'build'], cwd: ROOT, env: {}, session: session(), timeoutMs: 5 })
  assert.equal(out.timedOut, true)
  assert.equal(out.code, null)
  assert.equal(out.infrastructure, null, "a timeout is the build's, not the runner's")
})

test('the build lock runs one build at a time per target folder, in arrival order; other folders run alongside', async () => {
  const lock = new BuildLock()
  let active = 0
  let most = 0
  const order: string[] = []
  const job = (name: string) => async () => {
    active++
    most = Math.max(most, active)
    order.push(`start ${name}`)
    await settle(3)
    order.push(`end ${name}`)
    active--
    return name
  }
  const a = lock.run(join(ROOT, 'rust'), job('a'))
  const b = lock.run(join(ROOT, 'rust', '.'), job('b'))
  const c = lock.run(join(ROOT, 'rust') + '/', job('c'))
  assert.equal(lock.busy(join(ROOT, 'rust')), true)
  assert.deepEqual(await Promise.all([a, b, c]), ['a', 'b', 'c'])
  assert.equal(most, 1)
  assert.deepEqual(order, ['start a', 'end a', 'start b', 'end b', 'start c', 'end c'])
  assert.equal(lock.busy(join(ROOT, 'rust')), false)
  // A failing build releases the lock for the next one.
  const failing = lock.run(join(ROOT, 'go'), async () => { throw new Error('boom') })
  const after = lock.run(join(ROOT, 'go'), async () => 'next')
  await assert.rejects(failing)
  assert.equal(await after, 'next')
  // Two folders: both start before either ends.
  const seen: string[] = []
  await Promise.all([
    lock.run(join(ROOT, 'x'), async () => { seen.push('x'); await settle(2); seen.push('x done') }),
    lock.run(join(ROOT, 'y'), async () => { seen.push('y'); await settle(2); seen.push('y done') }),
  ])
  assert.deepEqual(seen.slice(0, 2).sort(), ['x', 'y'])
})

test('every adapter points its tool caches inside the workspace', () => {
  for (const id of ADAPTER_IDS) {
    const adapter = adapterFor(id, ['Cargo.toml'])
    for (const [name, value] of Object.entries(adapter.cacheEnv(ROOT))) {
      if (!/[\\/]/u.test(value)) continue
      assert.notEqual(insideWorkspace(ROOT, value), null, `${id} ${name}=${value} lies outside the workspace`)
    }
  }
})

test('the toolchain probe runs each tool inside the confinement; a project-local tool is probed from the target root', async () => {
  const kit = runnerKit(req => {
    const argv = inner(req.argv)
    if (argv[0]!.includes('node')) return { stdout: 'v22.19.0\n' }
    if (argv.includes('tsc')) return { stdout: 'Version 5.9.3\n' }
    if (argv[0]!.includes('npm')) return { stdout: '10.9.0\n' }
    return { code: 1, stderr: 'not found' }
  })
  const adapter = adapterFor('js->ts')
  const report = await probeToolchain({ adapter, runner: kit.runner, session: { id: 's1', header: { id: 's1' } }, workspace: ROOT, targetRoot: 'web' })
  assert.equal(report.ok, true)
  assert.deepEqual(report.present.map(p => p.name).sort(), ['node', 'npm', 'tsc'])
  // A07 request 34: an optional tool this version does not use (c8) may or may not be listed.
  assert.deepEqual(report.missing.map(m => m.name).filter(name => name !== 'c8'), [], 'no tool the campaign uses is missing')
  const tsc = kit.spawner.requests.find(req => inner(req.argv).includes('tsc'))!
  assert.equal(tsc.cwd, join(ROOT, 'web'))
  assert.ok(kit.spawner.requests.every(req => req.argv[0] === RUNNER), 'every probe confined')
  const cpp = await probeToolchain({ adapter: adapterFor('cpp->rust'), runner: kit.runner, session: { id: 's1', header: { id: 's1' } }, workspace: ROOT, targetRoot: 'rust' })
  assert.equal(cpp.ok, false)
  assert.ok(cpp.missing.some(m => m.name === 'cargo' && m.role === 'target'))
  assert.equal(versionOf('cargo 1.82.0 (8f40fc59f 2024-08-21)'), '1.82.0')
  assert.equal(versionOf('nothing here'), null)
})

test('version probes carry the no-fetch switches: a go.mod or rust-toolchain.toml pin cannot download a toolchain before approval', async () => {
  assert.deepEqual(PROBE_ENV, { GOTOOLCHAIN: 'local', GOTELEMETRY: 'off', RUSTUP_AUTO_INSTALL: '0' })
  for (const id of ['cpp->rust', 'py->go', 'js->ts'] as const) {
    const kit = runnerKit(() => ({ stdout: '1.0.0' }))
    await probeToolchain({ adapter: adapterFor(id), runner: kit.runner, session: { id: 's1', header: { id: 's1' } }, workspace: ROOT, targetRoot: id === 'cpp->rust' ? 'rust' : id === 'py->go' ? 'go' : '.' })
    assert.ok(kit.spawner.requests.length > 0)
    for (const req of kit.spawner.requests) {
      assert.equal(req.env.GOTOOLCHAIN, 'local', `${id}: ${inner(req.argv).join(' ')}`)
      assert.equal(req.env.GOTELEMETRY, 'off')
      assert.equal(req.env.RUSTUP_AUTO_INSTALL, '0')
    }
  }
})

test('a cancelled call never spawns; a cancel mid-run stops the command', async () => {
  const kit = runnerKit()
  const done = new AbortController()
  done.abort()
  const out = await kit.runner.run({ argv: ['cargo', 'check'], cwd: ROOT, env: {}, session: session(), signal: done.signal })
  assert.match(out.infrastructure ?? '', /cancelled/u)
  assert.equal(kit.spawner.requests.length, 0)
  const later = new AbortController()
  let seen: AbortSignal | undefined
  const slow = runnerKit()
  slow.spawner.run = async req => { seen = req.signal; await new Promise<void>(resolve => req.signal?.addEventListener('abort', () => resolve(), { once: true })); return { code: null, signal: null, stdout: '', stderr: '', truncated: false, error: 'stopped' } }
  const running = slow.runner.run({ argv: ['cargo', 'check'], cwd: ROOT, env: {}, session: session(), signal: later.signal })
  await settle(3)
  later.abort()
  const stopped = await running
  assert.equal(seen?.aborted, true, 'the spawn got the cancel')
  assert.equal(stopped.code, null)
})

test('target mutex: a unit takes all of its files or waits; release wakes the waiter; clear lets a stopped waiter give up', async () => {
  const mutex = new TargetMutex()
  await mutex.acquire('a', ['rust/src/geom.rs'])
  await mutex.acquire('a', ['rust/src/geom.rs'], () => undefined)
  assert.equal(mutex.holder('rust/src/geom.rs'), 'a')
  assert.equal(mutex.busy(['rust/src/geom.rs'], 'b'), true)
  assert.equal(mutex.busy(['rust/src/geom.rs'], 'a'), false)
  const order: string[] = []
  const b = mutex.acquire('b', ['rust/src/geom.rs', 'rust/src/io.rs']).then(() => order.push('b'))
  await mutex.acquire('c', ['rust/src/io.rs'])
  order.push('c')
  await settle(3)
  assert.deepEqual(order, ['c'], 'b waits: it never holds io.rs alone while geom.rs is taken')
  mutex.release('a')
  await settle(3)
  assert.deepEqual(order, ['c'], 'b still waits for io.rs')
  mutex.release('c')
  await b
  assert.deepEqual(order, ['c', 'b'])
  let stopped = false
  const d = mutex.acquire('d', ['rust/src/io.rs'], () => { if (stopped) throw new Error('stopped') })
  stopped = true
  mutex.clear()
  await assert.rejects(d, /stopped/u)
})
