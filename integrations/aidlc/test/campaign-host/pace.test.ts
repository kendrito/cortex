// Live scenario L5 w1 (2026-11-15): captures run ahead of the dependencies, the review return note
// starts with a defect, and a refused child spawn of a confined run is said in the result.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { NOTHING_VERIFIED_LEAD, realFindings } from '../../src/host/campaign/engine.js'
import { SCHEMAS } from '../../src/host/campaign/roles.js'
import { SPAWN_EPERM_PROBLEM, spawnProblem } from '../../src/host/campaign/tools.js'
import { defaultResponder, drain, rig, runningCampaign, settle, syntheticPlan } from './helpers.js'

/** f0 <- f1 <- f2 <- f3: one dependency level per unit, as the json11 chain of L5. */
function chain(n: number): ReturnType<typeof syntheticPlan> {
  const plan = syntheticPlan(n)
  const units = plan.units.map(u => {
    const m = /::f(\d+)$/u.exec(u.id)
    return m === null || m[1] === '0' ? u : { ...u, deps: [...u.deps, `src/mod0::f${Number(m[1]) - 1}`] }
  })
  return { ...plan, units }
}

test('L5 pace: free worker slots capture units ahead of their dependencies; translation stays behind them', async () => {
  let release: () => void = () => undefined
  const gate = new Promise<void>(resolve => { release = resolve })
  const r = rig({
    settings: { campaignWorkers: 4 },
    respond: (spec, n) => (spec.label === 'Translator: src/mod0::f0' ? gate.then(() => defaultResponder(spec, n)) : defaultResponder(spec, n)),
  })
  const run = await runningCampaign(r, chain(4), 'py->go')
  await run.startUnits(r.root)
  await settle(60)
  const labels = (): string[] => r.subagents.specs.map(s => s.label)
  // f0 is being translated; meanwhile the test authors of f1 to f3 started, and no other translator did.
  assert.ok(labels().includes('Translator: src/mod0::f0'))
  for (const i of [1, 2, 3]) assert.ok(labels().includes(`Test author: src/mod0::f${i}`), `capture of f${i} started ahead`)
  assert.deepEqual(labels().filter(l => l.startsWith('Translator') && l.includes('::f')), ['Translator: src/mod0::f0'])
  for (const i of [1, 2, 3]) assert.ok(['queued', 'captured'].includes(run.stateOf(`src/mod0::f${i}`)), `f${i} is not past captured`)
  assert.ok(r.subagents.maxLive <= 4)
  release()
  await drain(run, 3000)
  assert.ok(run.allSettled())
  for (const i of [0, 1, 2, 3]) {
    assert.equal(run.stateOf(`src/mod0::f${i}`), 'verified')
    assert.equal(labels().filter(l => l === `Test author: src/mod0::f${i}`).length, 1, `f${i} is captured once`)
  }
  // Translators still start in dependency order.
  assert.deepEqual(labels().filter(l => l.startsWith('Translator') && l.includes('::f')).map(l => l.slice(-2)), ['f0', 'f1', 'f2', 'f3'])
})

test('L5: a review return starts with a defect, never with a check that passed', async () => {
  assert.deepEqual(realFindings([
    'Harness validity - source: loads src/json11.cpp and runs parse_json. No finding.',
    'Idioms: none',
    'Mapping rule 3: the error path panics where the design asks for a Result.',
    'Unsafe: no issues found.',
    7, '  ',
    'The comment says no finding was expected here, but the loop skips the last element.',
  ]), ['Mapping rule 3: the error path panics where the design asks for a Result.', 'The comment says no finding was expected here, but the loop skips the last element.'])
  assert.deepEqual(realFindings('none'), [])
  assert.match(SCHEMAS.review.properties.findings.description, /Defects only/u)
  let reviews = 0
  const r = rig({
    respond: (spec, n) => (spec.label.startsWith('Idiom reviewer') && ++reviews === 1
      ? { stopReason: 'completed', output: [], structured: { ok: false, findings: ['Harness validity - source: fine. No finding.', 'Mapping rule 3: the error path panics.'] } }
      : defaultResponder(spec, n)),
  })
  const run = await runningCampaign(r, syntheticPlan(1), 'py->go')
  await run.startUnits(r.root)
  await drain(run, 2000)
  assert.equal(run.stateOf('src/mod0::f0'), 'verified')
  const retry = r.subagents.specs.filter(s => s.label === 'Translator: src/mod0::f0').at(-1)!.request.prompt[0]!.text
  assert.match(retry, /The review asked for:\n- Mapping rule 3/u)
  assert.doesNotMatch(retry, /No finding/u)
})

test('L5: a refused child spawn in a confined run is named in the problem field', () => {
  assert.equal(spawnProblem('Error: spawnSync C:/tools/g++.exe EPERM\n    at Object.spawnSync'), SPAWN_EPERM_PROBLEM)
  assert.equal(spawnProblem('', 'Error: spawn rustc EPERM'), SPAWN_EPERM_PROBLEM)
  assert.equal(spawnProblem('error[E0308]: mismatched types'), null)
  assert.match(SPAWN_EPERM_PROBLEM, /inherited stdio/u)
  assert.match(SPAWN_EPERM_PROBLEM, /file descriptors/u)
  // H3-8: a program path with a space, on either stream.
  assert.equal(spawnProblem('Error: spawnSync C:\\Users\\Jane Doe\\ws\\.cortex\\aidlc\\cache\\harness\\u1\\run.exe EPERM\n    at Object.spawnSync'), SPAWN_EPERM_PROBLEM)
  assert.equal(spawnProblem('', 'Error: spawn C:\\Program Files\\LLVM\\bin\\clang++.exe EPERM'), SPAWN_EPERM_PROBLEM)
  // H3-8: a Python harness reports the same refusal from subprocess.
  const python = 'Traceback (most recent call last):\n  File "C:\\Python312\\Lib\\subprocess.py", line 1538, in _execute_child\n    hp, ht, pid, tid = _winapi.CreateProcess(executable, args,\nPermissionError: [WinError 5] Access is denied\n'
  assert.equal(spawnProblem(python), SPAWN_EPERM_PROBLEM)
  assert.equal(spawnProblem('', python), SPAWN_EPERM_PROBLEM)
  // A PermissionError that does not come from starting a child (a file the harness may not write) is not this problem.
  assert.equal(spawnProblem('PermissionError: [WinError 5] Access is denied: out.txt'), null)
  assert.equal(spawnProblem('the EPERM of a spawn is mentioned in a sentence'), null)
  assert.match(SPAWN_EPERM_PROBLEM, /subprocess\.PIPE/u)
})

/** One decision round of the round driver, when one is due (a park asks for one before the engine claims again). */
async function turn(r: ReturnType<typeof rig>, run: Awaited<ReturnType<typeof runningCampaign>>): Promise<void> {
  await drain(run, 3000)
  r.goals.tick(r.root, () => r.host.commit(r.root.id, { type: 'user/message', data: { source: { kind: 'goal' }, content: [{ type: 'text', text: 'round' }] } }))
  await drain(run, 3000)
}

test('H3-4: a unit captured ahead whose dependency parks meanwhile waits for it and is never translated against its hole', async () => {
  let failing = true
  let release: () => void = () => undefined
  const gate = new Promise<void>(resolve => { release = resolve })
  const r = rig({
    settings: { campaignWorkers: 4 },
    respond: (spec, n) => {
      // The translator of f0 answers without a structured result (failed work) while it fails.
      if (failing && spec.label === 'Translator: src/mod0::f0') return { stopReason: 'completed', output: [] }
      // The capture of f1 runs ahead and ends only after f0 parked.
      if (failing && spec.label === 'Test author: src/mod0::f1') return gate.then(() => defaultResponder(spec, n))
      return defaultResponder(spec, n)
    },
  })
  const run = await runningCampaign(r, chain(2), 'py->go')
  await run.startUnits(r.root)
  for (let i = 0; i < 400 && run.stateOf('src/mod0::f0') !== 'parked'; i++) await settle(2)
  assert.equal(run.stateOf('src/mod0::f0'), 'parked')
  assert.ok(r.subagents.specs.some(s => s.label === 'Test author: src/mod0::f1'), 'the capture of f1 started ahead of f0')
  assert.notEqual(run.stateOf('src/mod0::f1'), 'parked', 'f1 is still in its capture')
  release()
  for (let i = 0; i < 20 && run.hostFields.stop === null; i++) await turn(r, run)
  assert.equal(run.stateOf('src/mod0::f1'), 'parked')
  assert.equal(run.fold!.units.get('src/mod0::f1')!.note, 'Waits for src/mod0::f0, which is parked')
  assert.equal(r.subagents.specs.filter(s => s.label === 'Translator: src/mod0::f1').length, 0, 'no translator for f1')
  assert.ok((run.hostFields.stop?.message ?? '').startsWith(NOTHING_VERIFIED_LEAD), run.hostFields.stop?.message ?? `no stop, stage ${run.stage}`)
  // Check again brings both back.
  failing = false
  assert.equal(await run.retryStop(), true)
  for (let i = 0; i < 20 && run.stateOf('src/mod0::f1') !== 'verified'; i++) await turn(r, run)
  assert.equal(run.stateOf('src/mod0::f0'), 'verified')
  assert.equal(run.stateOf('src/mod0::f1'), 'verified')
  run.detach()
})
