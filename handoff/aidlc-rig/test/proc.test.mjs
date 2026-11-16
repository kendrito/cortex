// Hand-off review round 3 (R3-03): the number in a pid file, a lane state file or a lock counts only while the
// process behind it is still the one that was named. A pid file can outlive its process (a crash, a reboot) and
// Windows then gives the number to another program: the rig must never stop that program, and must never take it
// for a running lane or a live lock holder. Node side: lib/proc.mjs with an injected process reader. PowerShell
// side: stop.ps1 and lock.ps1 run on a copy of the scripts in a temp folder (their lane folders are then in that
// folder), against a real process that is neither a lane server nor a lock holder. No server, no browser, no key.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RIG_ROOT, readLaneState } from '../lib/lane.mjs'
import { acquireLock, holderState, lockText, parseLock, readLock } from '../lib/lock.mjs'
import { holderRuns, isLaneProxy, isLaneServer, isScenarioRun, laneServerRuns, pidAlive, readProcess, serverRuns } from '../lib/proc.mjs'

const win = process.platform === 'win32'
const SERVER = 'C:\\Program Files\\nodejs\\node.exe "C:\\team\\cortex\\apps\\cli\\lib\\bin.js" --profile web --host 127.0.0.1 --port 3091 --no-open'
const PROXY = '"C:\\Program Files\\nodejs\\node.exe" "C:\\team\\aidlc-rig\\faultproxy.mjs" --lane 2'
const RUNNER = 'node scenarios\\run.mjs L5 --lane 2 --evidence L5-first'
const OTHER = '"C:\\Program Files\\Editor\\editor.exe" C:\\notes.txt'
/** A process reader over a fixed table { pid: { commandLine, started } }. */
const reader = table => pid => (table[pid] ? { pid, name: 'x.exe', started: null, ...table[pid] } : null)

test('command lines: the lane server by its port, the fault proxy by its lane, a scenario run', () => {
  assert.equal(isLaneServer(SERVER, 3091), true)
  assert.equal(isLaneServer(SERVER, '3091'), true)
  assert.equal(isLaneServer(SERVER, 3092), false, 'the server of another lane')
  assert.equal(isLaneServer(SERVER.replace('3091', '30911'), 3091), false, 'a longer number is another port')
  assert.equal(isLaneServer('node C:/team/cortex/apps/cli/lib/bin.js --port=3091', 3091), true, 'forward slashes and = are read too')
  assert.equal(isLaneServer('node "C:\\team\\cortex\\apps\\cli\\lib\\bin.js" --port "3091"', 3091), true, 'a quoted value')
  assert.equal(isLaneServer(OTHER, 3091), false)
  assert.equal(isLaneServer('node other.js --port 3091', 3091), false, 'the port alone is not enough')
  assert.equal(isLaneServer('', 3091), false); assert.equal(isLaneServer(null, 3091), false); assert.equal(isLaneServer(SERVER, undefined), false)
  assert.equal(isLaneProxy(PROXY, 2), true)
  assert.equal(isLaneProxy(PROXY, 3), false, 'the proxy of another lane')
  assert.equal(isLaneProxy(SERVER, 2), false)
  assert.equal(isScenarioRun(RUNNER), true); assert.equal(isScenarioRun('node C:/rig/scenarios/run.mjs L1'), true)
  assert.equal(isScenarioRun(SERVER), false)
})

test('serverRuns and holderRuns judge the process behind the pid, not the number', () => {
  const read = reader({ 10: { commandLine: SERVER }, 11: { commandLine: OTHER }, 20: { commandLine: OTHER, started: 1000 }, 21: { commandLine: OTHER, started: 900000 }, 22: { commandLine: RUNNER }, 23: { commandLine: OTHER } })
  assert.equal(serverRuns(10, 3091, read), true)
  assert.equal(serverRuns(10, 3092, read), false)
  assert.equal(serverRuns(11, 3091, read), false, 'the pid runs, but it is another program')
  assert.equal(serverRuns(99, 3091, read), false, 'no such process')
  // a lock holder: started before the lock was taken
  assert.equal(holderRuns(20, 60000, read), true, 'started before the lock was taken: the holder')
  assert.equal(holderRuns(20, 1000, read), true); assert.equal(holderRuns(20, 0, read), true, 'within the five seconds of slack')
  assert.equal(holderRuns(21, 60000, read), false, 'started after the lock was taken: a later program with the same number')
  assert.equal(holderRuns(99, 60000, read), false)
  // a time that cannot be read: only a scenario run counts
  assert.equal(holderRuns(22, 60000, read), true); assert.equal(holderRuns(23, 60000, read), false)
  assert.equal(holderRuns(20, null, read), false, 'a lock without a time held by another program')
  assert.equal(holderRuns(22, null, read), true)
})

test('the real process reader names this process, and no process for a dead or bad pid', { skip: !win }, () => {
  const me = readProcess(process.pid)
  assert.equal(me?.pid, process.pid)
  assert.match(me.name, /^node(\.exe)?$/iu)
  assert.match(me.commandLine, /proc\.test\.mjs|--test/u)
  assert.ok(Number.isFinite(me.started) && me.started <= Date.now() && me.started > Date.now() - 24 * 3600000, `started ${me.started}`)
  assert.equal(readProcess(0), null); assert.equal(readProcess(Number.NaN), null); assert.equal(readProcess(4194300), null)
  assert.equal(serverRuns(process.pid, 3091), false, 'this test process is no lane server')
  assert.equal(holderRuns(process.pid, Date.now()), true, 'it was started before now')
  assert.equal(holderRuns(process.pid, me.started - 60000), false, 'a lock taken a minute before this process started is not its lock')
})

const tempLane = () => {
  const dir = mkdtempSync(join(tmpdir(), 'rig-proc-'))
  mkdirSync(join(dir, 'logs'), { recursive: true })
  return { dir, cfg: { lane: 2, port: 3091, pidFile: join(dir, 'cortex-rig.pid'), laneState: join(dir, 'logs', 'lane.json'), lockFile: join(dir, 'locks', 'RIG-2.lock') } }
}

test('laneServerRuns and readLaneState: a stale pid file or state whose number another program has is not a running lane', () => {
  const { dir, cfg } = tempLane()
  try {
    assert.equal(laneServerRuns(cfg, reader({})), false, 'no pid file')
    writeFileSync(cfg.pidFile, '4242\r\n')
    assert.equal(laneServerRuns(cfg, reader({ 4242: { commandLine: SERVER } })), true)
    assert.equal(laneServerRuns(cfg, reader({ 4242: { commandLine: OTHER } })), false, 'the number was given to another program')
    assert.equal(laneServerRuns(cfg, reader({ 4242: { commandLine: SERVER.replace('3091', '3092') } })), false, 'the server of another lane')
    // a start with -Port: the lane state names the port for this very pid
    writeFileSync(cfg.laneState, '\uFEFF' + JSON.stringify({ lane: 2, port: 3391, home: 'C:/t/home', pid: 4242 }))
    assert.equal(laneServerRuns(cfg, reader({ 4242: { commandLine: SERVER.replace('3091', '3391') } })), true)
    assert.equal(laneServerRuns(cfg, reader({ 4242: { commandLine: SERVER } })), false, 'the state says 3391 for this pid')
    assert.equal(readLaneState(cfg, { readProc: reader({ 4242: { commandLine: SERVER.replace('3091', '3391') } }) })?.port, 3391)
    assert.equal(readLaneState(cfg, { readProc: reader({ 4242: { commandLine: OTHER } }) }), null)
    // the state of an older pid does not change the port the pid file's server is checked on
    writeFileSync(cfg.laneState, JSON.stringify({ lane: 2, port: 3391, pid: 1 }))
    assert.equal(laneServerRuns(cfg, reader({ 4242: { commandLine: SERVER } })), true)
    writeFileSync(cfg.pidFile, 'not a number')
    assert.equal(laneServerRuns(cfg, reader({})), false)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a lock whose pid now belongs to another program is gone; a lock by hand is live only while the lane server runs', async () => {
  const { dir, cfg } = tempLane()
  try {
    mkdirSync(join(dir, 'locks'), { recursive: true })
    const taken = Date.UTC(2026, 10, 15, 6, 0, 0)
    // the holder itself: started before the lock was taken
    writeFileSync(cfg.lockFile, lockText({ label: 'L5', lane: 2, port: 3091, pid: 500, now: taken }))
    assert.equal(readLock(cfg, { readProc: reader({ 500: { commandLine: RUNNER, started: taken - 3000 } }) }).state, 'live')
    // after a reboot the number 500 is another program, started later
    const reused = reader({ 500: { commandLine: OTHER, started: taken + 3600000 } })
    assert.equal(readLock(cfg, { readProc: reused }).state, 'gone')
    assert.equal(readLock(cfg, { readProc: reader({}) }).state, 'gone', 'no such process')
    // even another scenario run that got the number later is not this lock's holder
    assert.equal(readLock(cfg, { readProc: reader({ 500: { commandLine: RUNNER, started: taken + 3600000 } }) }).state, 'gone')
    // holderState hands the lock to the rule, so the rule can read its time
    const seen = []
    assert.equal(holderState(parseLock(readFileSync(cfg.lockFile, 'utf8')), { alive: (pid, lock) => { seen.push([pid, lock.taken]); return true } }), 'live')
    assert.deepEqual(seen, [[500, taken]])
    // a run takes the lane over from the reused number without waiting
    const got = await acquireLock(cfg, 'L9', { pid: 777, readProc: reused, sleep: async () => { throw new Error('must not wait for a holder that is gone') } })
    assert.equal(got.ok, true); assert.match(got.tookOver, /L5, pid 500/u)
    assert.equal(parseLock(readFileSync(cfg.lockFile, 'utf8')).pid, 777)
    // a lock by hand (no pid), older than the grace: live only while the lane's own server runs
    const old = new Date(Date.now() - 30 * 60000).toISOString()
    writeFileSync(cfg.lockFile, `label=by hand\nlane=2\nport=3091\ntaken=${old}\n`)
    writeFileSync(cfg.pidFile, '4242')
    assert.equal(readLock(cfg, { readProc: reader({ 4242: { commandLine: SERVER } }) }).state, 'live')
    assert.equal(readLock(cfg, { readProc: reader({ 4242: { commandLine: OTHER } }) }).state, 'gone', 'the pid file is stale: its number is another program')
    assert.equal(readLock(cfg, { readProc: reader({}) }).state, 'gone')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

/* ------------------------------------------------------------------ the PowerShell side, on a copy of the scripts */

/** A copy of the rig's PowerShell scripts and lane table in a temp folder: every lane folder is then in that folder. */
function rigCopy() {
  const dir = mkdtempSync(join(tmpdir(), 'rig-copy-'))
  for (const f of ['lane.ps1', 'stop.ps1', 'lock.ps1', 'lanes.json']) copyFileSync(join(RIG_ROOT, f), join(dir, f))
  return dir
}
const run = (script, args, env = {}) => {
  const r = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, ...args], { encoding: 'utf8', timeout: 120000, windowsHide: true, env: { ...process.env, RIG_LOCK_DIR: '', ...env } })
  return { status: r.status, out: `${r.stdout}${r.stderr}` }
}
/** A real process that is neither a lane server nor a fault proxy nor a lock holder (it only waits). */
const bystander = () => spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true })

test('stop.ps1 never stops a program that only has the number of a stale pid file', { skip: !win }, async () => {
  const dir = rigCopy()
  const other = bystander()
  try {
    await new Promise(r => setTimeout(r, 300))
    const lane = join(dir, 'lanes', '4'); mkdirSync(lane, { recursive: true })
    writeFileSync(join(lane, 'cortex-rig.pid'), `${other.pid}\r\n`)
    writeFileSync(join(lane, 'proxy.pid'), `${other.pid}\r\n`)
    const stale = run(join(dir, 'stop.ps1'), ['-Lane', '4'])
    assert.equal(stale.status, 0, stale.out)
    assert.match(stale.out, /Lane 4: stale pid file, removed \(server PID \d+ is now another program; nothing was stopped\)\./u)
    assert.match(stale.out, /Lane 4: stale pid file, removed \(fault proxy PID \d+ is now another program; nothing was stopped\)\./u)
    assert.doesNotMatch(stale.out, /stopped (server|fault proxy) process tree/u)
    assert.equal(existsSync(join(lane, 'cortex-rig.pid')), false); assert.equal(existsSync(join(lane, 'proxy.pid')), false)
    assert.equal(other.exitCode, null, 'the other program was not stopped'); assert.equal(pidAlive(other.pid), true)
    // a pid that no longer runs, and no pid file at all
    writeFileSync(join(lane, 'cortex-rig.pid'), '4194300')
    assert.match(run(join(dir, 'stop.ps1'), ['-Lane', '4']).out, /Lane 4: server PID 4194300 was not running\./u)
    assert.match(run(join(dir, 'stop.ps1'), ['-Lane', '4']).out, /Lane 4: no pid file; nothing to stop\./u)
  } finally { other.kill(); rmSync(dir, { recursive: true, force: true }) }
})

test('lock.ps1: a lock whose pid is a program started after it was taken reads as gone and is taken over', { skip: !win }, async () => {
  const dir = rigCopy()
  const other = bystander()
  try {
    await new Promise(r => setTimeout(r, 300))
    const locks = join(dir, 'locks'); mkdirSync(locks, { recursive: true })
    const file = join(locks, 'RIG-4.lock')
    const lane = join(dir, 'lanes', '4'); mkdirSync(lane, { recursive: true })
    // taken an hour ago by a process with this number; the program that has the number now started a moment ago
    writeFileSync(file, lockText({ label: 'an old run', lane: 4, port: 3093, pid: other.pid, now: Date.now() - 3600000 }))
    assert.match(run(join(dir, 'lock.ps1'), ['-Lane', '4']).out, /Lane 4 is held \(holder gone\):/u)
    // the same number in a lock taken after that program started: it is the holder
    writeFileSync(file, lockText({ label: 'a live holder', lane: 4, port: 3093, pid: other.pid, now: Date.now() + 60000 }))
    assert.match(run(join(dir, 'lock.ps1'), ['-Lane', '4']).out, /Lane 4 is held \(holder live\):/u)
    const busy = run(join(dir, 'lock.ps1'), ['-Lane', '4', '-Label', 'second'])
    assert.equal(busy.status, 2, busy.out)
    // a lock by hand, 30 minutes old, with a stale server pid file whose number is that other program: gone, taken over
    writeFileSync(file, `label=by hand\nlane=4\nport=3093\ntaken=${new Date(Date.now() - 30 * 60000).toISOString()}\n`)
    writeFileSync(join(lane, 'cortex-rig.pid'), String(other.pid))
    const took = run(join(dir, 'lock.ps1'), ['-Lane', '4', '-Label', 'next run'])
    assert.equal(took.status, 0, took.out)
    assert.match(took.out, /the lock holder is gone; taking the lane over/u)
    assert.equal(parseLock(readFileSync(file, 'utf8')).label, 'next run')
    assert.equal(other.exitCode, null, 'lock.ps1 never stops anything')
  } finally { other.kill(); rmSync(dir, { recursive: true, force: true }) }
})

test('both sides use the one rule: no script trusts a bare pid any more', () => {
  const src = rel => readFileSync(join(RIG_ROOT, rel), 'utf8').replace(/\r\n/gu, '\n')
  for (const f of ['stop.ps1', 'start.ps1', 'lock.ps1']) assert.doesNotMatch(src(f), /Get-Process -Id/u, `${f} asks whose process it is (lane.ps1), not only whether the number runs`)
  assert.match(src('stop.ps1'), /if \(\$id -gt 0 -and \(Test-RigLanePid -L \$L -Id \$id -Kind \$kind\)\) \{\s+& taskkill\.exe/u, 'taskkill only after the check')
  assert.equal((src('stop.ps1').match(/taskkill/gu) ?? []).length, 1)
  assert.match(src('start.ps1'), /Test-RigLanePid -L \$L -Id \$old -Kind server\)\) \{ throw "Lane \$Lane already running/u)
  assert.match(src('lock.ps1'), /Test-RigLanePid -L \$L -Id \$sp -Kind server/u); assert.match(src('lock.ps1'), /Test-RigHolderPid -Id \$holder/u)
  assert.doesNotMatch(src('lib/lock.mjs'), /process\.kill|pidAlive/u, 'lib/lock.mjs judges holders through lib/proc.mjs')
  assert.match(src('lib/lane.mjs'), /serverRuns\(pid, Number\(state\.port \?\? cfg\.port\), readProc\)/u)
})
