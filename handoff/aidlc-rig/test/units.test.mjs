import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { RIGHT, SCENARIO_ALIASES, SCENARIO_KEYS, SEL, scenarioUrl } from '../lib/app.mjs'
import { arm, decide, OFF } from '../lib/fault.mjs'
import { hideToken, waitServerUrl } from '../lib/browser.mjs'
import {
  BANNED, JUMP_SEL, PANE, PARITY_DIR, T, animationsArgs, animationsFn, checksArgs, checksFn, consistArgs, consistFn, jumpArgs, jumpStartFn, jumpStopFn,
  quietArgs, quietFn, truncArgs, truncFn,
} from '../lib/probes.mjs'

test('scenarioUrl: aidlcScenario plus the mockup parameters, token and stale parameters dropped', () => {
  const u = new URL(scenarioUrl('http://127.0.0.1:3091/s/abc?token=SECRET&at=3&keep=1', 'translation', { at: 20, mode: 'full', noroute: true, rm: false }))
  assert.equal(u.searchParams.get('aidlcScenario'), 'translation')
  assert.equal(u.searchParams.get('at'), '20')
  assert.equal(u.searchParams.get('mode'), 'full')
  assert.equal(u.searchParams.get('noroute'), '1')
  assert.equal(u.searchParams.has('rm'), false)
  assert.equal(u.searchParams.has('token'), false)
  assert.equal(u.searchParams.get('keep'), '1')
  assert.equal(u.pathname, '/s/abc')
  assert.throws(() => scenarioUrl('http://x/', 'general', { bogus: 1 }), /unknown scenario parameter/u)
  assert.ok(SCENARIO_KEYS.includes('aidlcScenario'))
  // params.ts reads scn/scenario/state before aidlcScenario and step as at: a leftover alias must never survive
  const v = new URL(scenarioUrl('http://127.0.0.1:3091/?scn=kit&scenario=off&state=held&step=40&keep=2', 'general', { at: 27 }))
  for (const k of SCENARIO_ALIASES) assert.equal(v.searchParams.has(k), false, `${k} dropped`)
  assert.deepEqual(SCENARIO_ALIASES, ['scn', 'scenario', 'state', 'step'])
  assert.equal(v.searchParams.get('aidlcScenario'), 'general'); assert.equal(v.searchParams.get('at'), '27'); assert.equal(v.searchParams.get('keep'), '2')
})

test('every right-sidebar selector is scoped to the visible session (hidden retained sessions are never hit)', () => {
  assert.equal(RIGHT, '[data-sidebar-right-session]:not([hidden]):not([hidden] *)')
  for (const k of ['pane', 'paneLandmark', 'body', 'devBody', 'rightOpen', 'rightPanel', 'rightToggle', 'guideEntry', 'tabTitle', 'resizeHandle', 'miniChat']) {
    assert.ok(SEL[k].startsWith(`${RIGHT} `), `SEL.${k} is scoped: ${SEL[k]}`)
  }
  assert.ok(SEL.rightMode('fullscreen').startsWith(`${RIGHT} `))
  assert.equal(PANE, SEL.pane)
  assert.equal(SEL.aidlcKitPath, 'input[data-testid="aidlc-kitPath"]')
  assert.equal(SEL.aidlcEnabled, 'input[data-testid="aidlc-enabled"]')
  // every page function gets the scoped root
  for (const a of [jumpArgs(), truncArgs(), consistArgs(), checksArgs(), quietArgs(), animationsArgs()]) assert.equal(a.pane, PANE)
  assert.equal(quietArgs({ ms: 10, hidden: true }).hidden, true); assert.equal(animationsArgs(50).ms, 50)
  // the self-agreement probe looks only inside the root (it used to query the whole document)
  assert.doesNotMatch(consistFn.toString(), /document\.querySelectorAll|document\.querySelector\(a\.(?!pane)/u)
})

test('fault proxy decisions', () => {
  assert.deepEqual(decide(OFF), { action: 'forward', next: OFF })
  const a = arm({ mode: 'status', status: 500, count: 2 })
  const d1 = decide(a); assert.equal(d1.action, 'status'); assert.equal(d1.status, 500); assert.equal(d1.next.count, 1)
  const d2 = decide(d1.next); assert.equal(d2.action, 'status'); assert.deepEqual(d2.next, OFF)
  assert.equal(decide(d2.next).action, 'forward')
  assert.equal(decide(arm({ mode: 'hang' })).action, 'hang')
  assert.deepEqual(arm({ mode: 'off' }), OFF)
  assert.throws(() => arm({ mode: 'status', status: 200 }), /400-599/u)
  assert.throws(() => arm({ mode: 'explode' }), /mode/u)
})

test('tokens never reach logs', () => {
  assert.equal(hideToken('http://127.0.0.1:3090/?token=abc123&x=1'), 'http://127.0.0.1:3090/?token=<hidden>&x=1')
  assert.equal(hideToken('see http://h/#token=zz end'), 'see http://h/#token=<hidden> end')
})

test('in-app probes stay in sync with the parity probes (owner A04)', () => {
  const jump = readFileSync(join(PARITY_DIR, 'jump.cjs'), 'utf8').replace(/\r\n/gu, '\n')
  assert.equal(JUMP_SEL, /const SEL = '([^']+)'/u.exec(jump)?.[1], 'JUMP_SEL is a verbatim copy of parity/jump.cjs SEL')
  assert.ok(Array.isArray(BANNED) && BANNED.length >= 4 && BANNED.every(w => typeof w === 'string' && w.length > 0), 'the banned list is read from parity/checks.cjs')
  assert.ok(BANNED.includes('0 of 0'))
  assert.equal(T('#r-nodes .mn'), '[data-aidlc-id="r-nodes"] .aidlc-mn')
  assert.equal(T('.camp .big b'), '.aidlc-camp .aidlc-big b')
})

test('page functions are self-contained (they are serialised into the page)', () => {
  for (const fn of [jumpStartFn, jumpStopFn, truncFn, consistFn, checksFn, quietFn, animationsFn]) {
    const src = fn.toString()
    assert.doesNotThrow(() => new Function(`return (${src})`), fn.name)
    for (const outer of ['T(', 'PANE', 'RIGHT', 'SEL.', 'JUMP_SEL', 'BANNED', 'laneTable', 'parity']) assert.equal(src.includes(outer), false, `${fn.name} uses ${outer} from the module`)
    if (fn !== jumpStopFn) assert.match(src, /querySelector\(a\.pane\)/u, `${fn.name} starts from the scoped root a.pane`)
  }
})

test('waitServerUrl: waits for the login URL line instead of reading the log once', async () => {
  const cfg = { lane: 4, stdoutLog: 'lanes/4/logs/cortex.stdout.log' }
  const clock = () => { const c = { slept: [], sleep: async ms => { c.slept.push(ms) } }; return c }
  // the line is there at once: no wait
  let c = clock()
  assert.equal(await waitServerUrl(cfg, { sleep: c.sleep, read: () => 'ready\nhttp://127.0.0.1:3093/?token=abc\n' }), 'http://127.0.0.1:3093/?token=abc')
  assert.deepEqual(c.slept, [])
  // the line appears on a later read (the race of start.ps1: the port listens first): resolves
  c = clock()
  const reads = ['', 'starting\n', 'starting\nhttp://127.0.0.1:3093/?tok', 'starting\nhttp://127.0.0.1:3093/?token=abc\nmore\n']
  let n = 0
  assert.equal(await waitServerUrl(cfg, { sleep: c.sleep, read: () => reads[Math.min(n++, reads.length - 1)] }), 'http://127.0.0.1:3093/?token=abc', 'a line still being written is not taken')
  assert.deepEqual(c.slept, [250, 250, 250])
  // never appears: the named error after the timeout, counted on the injected sleep
  c = clock()
  await assert.rejects(waitServerUrl(cfg, { timeout: 20000, every: 250, sleep: c.sleep, read: () => 'no address here\n' }), /^Error: No server URL in lanes\/4\/logs\/cortex\.stdout\.log after 20 s; run start\.ps1 -Lane 4 first$/u)
  assert.equal(c.slept.length, 80); assert.equal(c.slept.reduce((a, b) => a + b, 0), 20000)
  // a log that ends without a line break is still read at the end of the wait
  c = clock()
  assert.equal(await waitServerUrl(cfg, { timeout: 500, sleep: c.sleep, read: () => 'http://127.0.0.1:3093/?token=abc' }), 'http://127.0.0.1:3093/?token=abc')
  assert.deepEqual(c.slept, [250, 250])
  // a missing log file is an empty read, not a crash
  await assert.rejects(waitServerUrl({ lane: 4, stdoutLog: 'lanes/4/logs/no-such-file.log' }, { timeout: 0, sleep: async () => {} }), /No server URL in /u)
  const launchSrc = readFileSync(new URL('../lib/browser.mjs', import.meta.url), 'utf8')
  assert.match(launchSrc, /const target = url \?\? await waitServerUrl\(cfg\)/u, 'launch waits for the line')
})
