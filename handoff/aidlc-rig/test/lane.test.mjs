import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { laneConfig, laneFromArgs, laneTable, ownsProcess, readLaneState, RESERVED_PORT, RIG_ROOT } from '../lib/lane.mjs'

test('the three scenario lanes have their own port, CDP port, proxy port, folders and lock', () => {
  const t = laneTable()
  const [a, b, c] = [1, 2, 3].map(n => laneConfig(n))
  assert.deepEqual([a.port, b.port, c.port], [3090, 3091, 3092])
  assert.deepEqual([a.cdp, b.cdp, c.cdp], [9333, 9334, 9335])
  assert.equal(new Set([a.proxy, b.proxy, c.proxy]).size, 3)
  assert.equal(a.root, RIG_ROOT)
  assert.equal(b.root, join(RIG_ROOT, 'lanes', '2'))
  assert.equal(a.home, join(RIG_ROOT, 'home'))
  assert.equal(c.profile, join(RIG_ROOT, 'lanes', '3', 'browser-profile'))
  assert.equal(a.lockFile, join(t.buildDir, 'RIG.lock'))
  assert.equal(b.lockFile, join(t.buildDir, 'RIG-2.lock'))
  assert.equal(c.lockFile, join(t.buildDir, 'RIG-3.lock'))
  for (const k of ['home', 'profile', 'workspaces', 'logs', 'pidFile', 'stdoutLog', 'consoleLog', 'laneState']) {
    assert.equal(new Set([a[k], b[k], c[k]]).size, 3, `${k} differs per lane`)
  }
})

test('overrides and the lane state file', () => {
  const o = laneConfig(2, { port: 3191, home: 'C:/tmp/h2', profile: 'C:/tmp/p2' })
  assert.equal(o.port, 3191); assert.equal(o.home, 'C:/tmp/h2'); assert.equal(o.profile, 'C:/tmp/p2')
  const s = laneConfig(2, {}, { port: 3291, home: 'C:/tmp/state-home', proxy: null })
  assert.equal(s.port, 3291); assert.equal(s.home, 'C:/tmp/state-home'); assert.equal(s.proxy, 4092)
  assert.equal(laneConfig(2, { port: 3391 }, { port: 3291 }).port, 3391, 'a flag wins over the state file')
})

test('a stale lane state file never wins over the lane table (R2-01: a copied rig, or a home left by -HomeDir)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rig-lane-'))
  try {
    const table = laneConfig(3)
    const cfg = { ...table, laneState: join(dir, 'lane.json') }
    // what another machine, or an older start with -HomeDir, left behind: its server process is long gone
    writeFileSync(cfg.laneState, JSON.stringify({ lane: 3, port: 3392, home: 'D:\\first-machine\\aidlc-rig\\lanes\\3\\home', pid: 19036, started: '2026-11-15T17:28:30Z' }))
    const stale = readLaneState(cfg, { alive: () => false })
    assert.equal(stale, null)
    const resolved = laneConfig(3, {}, stale)
    assert.equal(resolved.home, table.home); assert.equal(resolved.port, table.port)
    // while that server runs, its port and home are the lane's (drive.mjs after start.ps1 -Port)
    const live = readLaneState(cfg, { alive: pid => pid === 19036 })
    assert.equal(laneConfig(3, {}, live).port, 3392)
    assert.equal(laneConfig(3, { port: 3999 }, live).port, 3999, 'a flag still wins over a live state')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('refuses the reserved port and unknown lanes', () => {
  assert.equal(RESERVED_PORT, 3080)
  assert.throws(() => laneConfig(1, { port: 3080 }), /^Error: Port 3080 is reserved for a Cortex a person runs on this machine beside the rig; the rig never uses it\.$/u)
  assert.throws(() => laneConfig(5), /unknown lane/u)   // lane 4 is the short-check lane (test/r4.test.mjs)
})

test('laneFromArgs consumes its flags and reads the environment', () => {
  const argv = ['open', '--lane', '3', '--width', '800']
  const cfg = laneFromArgs(argv, {})
  assert.equal(cfg.lane, 3)
  assert.deepEqual(argv, ['open', '--width', '800'])
  assert.equal(laneFromArgs([], { RIG_LANE: '2' }).lane, 2)
  assert.equal(laneFromArgs(['--port', '3999'], { RIG_LANE: '2' }).port, 3999)
})

test('process ownership is per lane (reaping never touches another lane)', () => {
  const one = laneConfig(1), two = laneConfig(2)
  const edge = p => `"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --remote-debugging-port=9334 --user-data-dir=${p} --headless=new`
  assert.equal(ownsProcess(two, 'msedge.exe', edge(two.profile)), true)
  assert.equal(ownsProcess(one, 'msedge.exe', edge(two.profile)), false)
  assert.equal(ownsProcess(two, 'msedge.exe', edge(one.profile)), false)
  assert.equal(ownsProcess(one, 'msedge.exe', `msedge.exe --type=renderer --user-data-dir="${one.profile}" --lang=en`), true)
  assert.equal(ownsProcess(one, 'msedge.exe', 'msedge.exe --profile-directory=Default'), false, "the owner's own Edge")
  const col = n => `node.exe C:\\rig\\drive.mjs _collector --lane ${n} --profile x`
  assert.equal(ownsProcess(two, 'node.exe', col(2)), true)
  assert.equal(ownsProcess(one, 'node.exe', col(2)), false)
  assert.equal(ownsProcess(one, 'node.exe', 'node.exe C:\\Users\\x\\server.js --lane 1'), false)
})
