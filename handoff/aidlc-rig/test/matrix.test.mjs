import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import vm from 'node:vm'
import { scenarioUrl, SCENARIO_ALIASES, SCENARIO_KEYS } from '../lib/app.mjs'
import { DEFAULT_PW, MATRIX, chatFactsExpr, counterpartTarget, evalStepExpr, inApp, parityMatrix, selectShots } from '../lib/matrix.mjs'
import { PARITY_DIR } from '../lib/probes.mjs'

/** parity/shots.cjs's own matrix(), evaluated in a sandbox (its main block launches a browser, so it is never run). */
function shotsMatrix() {
  const src = readFileSync(join(PARITY_DIR, 'shots.cjs'), 'utf8')
  const start = src.indexOf('function matrix()')
  const end = src.indexOf('\n(async () =>', start)
  assert.ok(start >= 0 && end > start, 'shots.cjs still defines function matrix() before its main block')
  const ctx = vm.createContext({ MATRIX: structuredClone(MATRIX) })
  vm.runInContext(`${src.slice(start, end)}\nglobalThis.__m = matrix();`, ctx)
  return JSON.parse(JSON.stringify(ctx.__m))
}

test('L11 takes every entry of parity/shots.cjs matrix() (names, queries, sizes, scroll, steps, theme, motion, only, facts)', () => {
  const theirs = shotsMatrix()
  const ours = JSON.parse(JSON.stringify(parityMatrix()))
  assert.deepEqual(ours.map(s => s.name), theirs.map(s => s.name), 'same picture names in the same order')
  assert.deepEqual(ours, theirs, 'every field of every entry is the same')
  for (const set of ['headline', 'states', 'widths', 'fold', 'interactions', 'chat', 'settings']) assert.ok(ours.some(s => s.set === set), `set ${set} present`)
  for (const name of ['chat-squeezed-1440x700', 'chat-squeezed-1100x800', 'chat-sheet-open', 'chat-jump', 'chat-rundot', 'chat-stream', 'chat-grow', 'chat-grow-up', 'chat-grow-7', 'chat-overflow-27-1100', 'chat-overflow-31', 'settings-boot', 'settings-confirm', 'loading-failed-docked', 'request-changes-docked', 'request-changes-sent', 'campaign-stopped', 'rm-full', 'rm-docked', 'kit-full-dark', 'finished-docked-dark', 'tasks14-1100', 'general-27-docked-380-dark', 'translation-30-full-1440x900', 'blocked-gate']) {
    assert.ok(ours.some(s => s.name === name), `${name} in the matrix`)
  }
  assert.equal(new Set(ours.map(s => s.name)).size, ours.length, 'picture names are unique')
  // the options L11 acts on
  const one = n => ours.find(s => s.name === n)
  assert.equal(one('chat-stream').freeze, true)
  // a deviation is one number or a list of numbers (DEVIATIONS.md entries); L11 copies it to pairs.json as it is
  assert.deepEqual(one('chat-grow').deviation, [64, 80]); assert.deepEqual(one('chat-grow-7').deviation, [64, 80])
  assert.equal(one('chat-queued').deviation, 80)
  for (const n of ['chat-collapsed', 'chat-queued', 'chat-sheet-open', 'chat-overflow-31']) assert.equal(one(n).facts, 'chat', `${n} records the chat facts`)
  assert.ok(ours.filter(s => s.set === 'settings').every(s => s.only === 'harness'), 'every settings picture is harness only')
  // harness only = the settings set plus the two tool-permission pictures (shots.cjs, DEVIATIONS.md row 97)
  const PERMISSION = ['permission-docked', 'permission-full']
  assert.deepEqual(ours.filter(s => s.set !== 'settings' && s.only !== undefined).map(s => [s.name, s.set, s.only]), PERMISSION.map(n => [n, 'states', 'harness']), 'beside the settings set, only the two permission pictures are harness only')
  const kinds = new Set(ours.flatMap(s => (s.steps ?? []).map(st => st[0])))
  for (const k of kinds) assert.ok(['click', 'fill', 'press', 'wait', 'waitFor', 'eval'].includes(k), `L11 runs step kind ${k}`)
})

test("harness-only shots pair with the harness picture, the rest with the mockup", () => {
  assert.equal(counterpartTarget(parityMatrix().find(s => s.name === 'settings-boot')), 'harness')
  assert.equal(counterpartTarget(parityMatrix().find(s => s.name === 'permission-docked')), 'harness')
  assert.equal(counterpartTarget(parityMatrix().find(s => s.name === 'docked-light')), 'mockup')
  const set = inApp(parityMatrix().find(s => s.name === 'settings-full-dark'))
  assert.deepEqual(set, { scn: 'finished', params: { cfg: 'custom', mode: 'full', theme: 'dark' }, full: true, pw: null, rm: false, dark: true })
  assert.equal(inApp(parityMatrix().find(s => s.name === 'settings-boot')).scn, 'settings')
  assert.equal(inApp(parityMatrix().find(s => s.name === 'chat-sheet-open')).full, true)
})

test("eval steps and chat facts look only inside the foreground pane, with mockup selectors translated", () => {
  const seen = []
  const pane = { querySelector: s => { seen.push(s); return { scrollTop: 5, dispatchEvent() {} } }, querySelectorAll: s => { seen.push(s); return [] } }
  const doc = { querySelector: s => (s === '#root .aidlc-root' ? pane : null) }
  const ctx = vm.createContext({ document: doc, Event: class { constructor(t) { this.type = t } } })
  const top = parityMatrix().find(s => s.name === 'chat-jump').steps.find(st => st[0] === 'eval')[1]
  vm.runInContext(evalStepExpr('#root .aidlc-root', top), ctx)
  assert.deepEqual(seen, ['[data-aidlc-id="mc-b"]'])
  assert.throws(() => vm.runInContext(evalStepExpr('#other', top), ctx), /pane missing/u)
  // the chat facts read the pane too (nothing found there = nulls, not the whole document)
  const empty = vm.createContext({ document: { querySelector: s => (s === '#p' ? { querySelector: () => null } : null) } })
  const facts = vm.runInContext(chatFactsExpr('#p'), empty)
  assert.equal(facts.rchat, null); assert.equal(facts.list, null); assert.equal(facts.caret, false)
  // the result comes from the vm realm (its own Object prototype): compare the content, not the prototype
  assert.deepEqual(JSON.parse(JSON.stringify(vm.runInContext(chatFactsExpr('#none'), empty))), { error: 'pane missing' })
})

test("every URL parameter the app dev source reads is a scenario key or an alias", { skip: !existsSync(join(PARITY_DIR, '..', '..', 'cortex', 'integrations', 'aidlc', 'src', 'pane', 'dev', 'params.ts')) }, () => {
  const src = readFileSync(join(PARITY_DIR, '..', '..', 'cortex', 'integrations', 'aidlc', 'src', 'pane', 'dev', 'params.ts'), 'utf8')
  const body = src.slice(src.indexOf('export function parseParams'), src.indexOf('export function formatParams'))
  const names = new Set([...body.matchAll(/get\(([^)]*)\)/gu)].flatMap(m => [...m[1].matchAll(/'([^']+)'/gu)].map(x => x[1])))
  assert.ok(names.has('cfg') && names.has('layer') && names.has('at'), 'params.ts parse found')
  for (const n of names) assert.ok(SCENARIO_KEYS.includes(n) || SCENARIO_ALIASES.includes(n), `${n} is known to the rig`)
})

test('matrix entries become app parameters: docked 420 when no pw, reduced motion and dark carried', () => {
  const by = n => inApp(parityMatrix().find(s => s.name === n))
  assert.deepEqual(by('docked-light'), { scn: 'general', params: { at: '31', speed: '0.5' }, full: false, pw: DEFAULT_PW, rm: false, dark: false })
  assert.equal(by('general-27-docked-380').pw, 380)
  assert.equal(by('full-light').full, true); assert.equal(by('full-light').pw, null)
  assert.equal(by('rm-docked').rm, true); assert.equal(by('rm-docked').pw, 420)
  assert.equal(by('kit-full-dark').dark, true); assert.equal(by('kit-full-dark').scn, 'kit')
  // every parameter the matrix uses is one the app's scenario URL accepts
  for (const s of parityMatrix()) {
    const a = inApp(s)
    assert.ok(a.scn, `${s.name} names a scenario`)
    for (const k of Object.keys(a.params)) assert.ok(SCENARIO_KEYS.includes(k), `${s.name}: ${k} is a scenario key`)
    const u = new URL(scenarioUrl('http://127.0.0.1:1/?scn=held&state=x&step=9', a.scn, a.params))
    assert.equal(u.searchParams.get('aidlcScenario'), a.scn)
    for (const alias of ['scn', 'scenario', 'state', 'step']) assert.equal(u.searchParams.has(alias), false, `${alias} dropped`)
  }
  assert.ok(selectShots('headline').every(s => s.set === 'headline'))
  assert.equal(selectShots('headline').length, 6)
  assert.equal(selectShots('all').length, parityMatrix().length)
  assert.deepEqual(selectShots('states,widths', 'tasks14').map(s => s.name), ['tasks14-full', 'tasks14-1100'])
})
