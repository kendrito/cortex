// Round r4-r2 (2026-11-15): telling a model mistake from a real issue. Every check of a live scenario carries a hint
// of who has to act (lint), the hint follows the evidence where that is cheap (modelStepCause, runEndCause), rows are
// read from the foreground session only, and nothing can be started on a lane after its run ended.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { SEL, foregroundRowsFn, newestRow } from '../lib/app.mjs'
import { laneConfig, RIG_ROOT } from '../lib/lane.mjs'
import { callAt, callsOf, hasHint, unhinted } from '../lib/lint.mjs'
import { CAUSES, CLIENT_BUILD, SCENARIO_DIR, ScenarioRun, buildDuringRun, clientBuildTime, runEndCause } from '../lib/scenario.mjs'
import { modelStepCause } from '../scenarios/common.mjs'
import { scenarioFiles } from '../scenarios/run.mjs'

const src = rel => readFileSync(join(RIG_ROOT, rel), 'utf8').replace(/\r\n/gu, '\n')
const META = { id: 'LX', title: 't', proves: 'p', needs: [], minutes: 1, server: {} }

/* ------------------------------------------------------------------ the call-site reader */

test('callsOf: call sites and their top-level arguments, past strings, templates, regex literals and comments', () => {
  const code = [
    "r.check('a (b, c)', x > 1, `d ${f(1, 2)} e, ${'}'} )`, { on: 'model' })",
    '// r.check(\'in a comment\', true)',
    "const s = 'r.pending(\"in a string\", 1)'",
    'if (!r.check(NAME, /\\(|,|\\)/u.test(t), [1, 2].map(n => g(n, 3)))) return null',
    'r.pending(name,',
    '  `two lines, ${why}`, hint)',
    'other.check(1, 2)',
  ].join('\n')
  const calls = callsOf(code, 'r\\.check|r\\.pending')
  assert.deepEqual(calls.map(c => [c.name, c.line, c.args.length]), [['r.check', 1, 4], ['r.check', 4, 3], ['r.pending', 5, 3]])
  assert.equal(calls[0].args[0], "'a (b, c)'"); assert.equal(calls[0].args[3], "{ on: 'model' }")
  assert.equal(calls[1].args[1], '/\\(|,|\\)/u.test(t)', 'a regex literal with brackets and a comma is one argument')
  assert.equal(calls[2].args[2], 'hint')
  assert.equal(callAt('f(', 1), null, 'a call that never closes')
  assert.deepEqual(callAt('f()', 1).args, [])
  // a division is not a regex literal
  assert.deepEqual(callsOf('r.check(n, a / b > 2, c / d)', 'r\\.check')[0].args, ['n', 'a / b > 2', 'c / d'])
  // nested calls are found too
  assert.deepEqual(callsOf('if (!r.check(a, await waitPane(r, n, p, { on: \'model\' }), d, { on })) x()', 'r\\.check|waitPane').map(c => c.name), ['r.check', 'waitPane'])
})

test('hasHint and unhinted: what counts as a hint', () => {
  for (const ok of ["{ on: 'model' }", '{ on }', '{ timeout: 5, on }', 'hint', "{ on: ok ? 'model' : why.on }"]) assert.equal(hasHint(ok), true, ok)
  for (const no of [undefined, '', "''", '{ timeout: 5 }', 'done.text', 'x.on', 'position']) assert.equal(hasHint(no), false, String(no))
  const bad = unhinted([
    "r.check('one', ok)",
    "r.check('two', ok, 'detail')",
    "r.check('three', ok, 'detail', { on: 'product' })",
    "r.pending('four', 'why')",
    "r.pending('five', 'why', { on: 'script' })",
    "await waitPane(r, 'six', s => s.now, { timeout: 5 })",
    "await waitPane(r, 'seven', s => s.now, { on: 'model', timeout: 5 })",
    "await approveUntil(r, 'eight', s => s.now)",
    "export async function waitPane(r, name, pred, { timeout = 1, on } = {}) {}",
  ].join('\n'))
  assert.deepEqual(bad.map(b => b.line), [1, 2, 4, 6, 8], 'a detail is not a hint; a helper definition is not a call')
})

/* ------------------------------------------------------------------ the lint: no check without a hint */

test('no check of a live scenario is left without a hint, directly or through a helper default', async () => {
  const scripted = []
  for (const f of scenarioFiles()) {
    const m = await import(pathToFileURL(join(SCENARIO_DIR, f)).href)
    if (m.meta.defaultOn !== undefined) {
      // L8, L10 and L11 are scripted and run no model: whatever fails there is the product (or the rig) and never
      // the model. L18 sends two prompts: its model-dependent checks carry their own hint (asserted below)
      assert.equal(m.meta.defaultOn, 'product', `${f} meta.defaultOn`)
      scripted.push(m.meta.id)
      continue
    }
    const bad = unhinted(src(`scenarios/${f}`))
    assert.deepEqual(bad, [], `${f}: ${bad.length} check(s) without a hint, the first at line ${bad[0]?.line}: ${bad[0]?.call}`)
  }
  assert.deepEqual(scripted, ['L8', 'L10', 'L11', 'L18'], 'the scripted scenarios, and only they, rely on meta.defaultOn')
  // L18 runs the model twice: the checks that depend on what it did never fall to the product default
  const l18src = src('scenarios/L18-unknown-records.mjs')
  const l18 = callsOf(l18src, 'r\\.check')
  for (const name of ['the answer shows in the transcript', 'the session opens with its transcript intact', 'the next turn finishes']) {
    const call = l18.find(c => c.args[0].includes(name))
    assert.ok(call, `L18 check "${name}"`)
    assert.equal(hasHint(call.args[3]), true, `L18 "${name}" carries its own hint`)
  }
  assert.match(l18src, /r\.check\('the next turn finishes', t >= 0, '', \{ on: 'model' \}\)/u)
  assert.equal((l18src.match(/answered \? '' : unanswered, \{ on: answered \? 'product' : 'model' \}\)/gu) ?? []).length, 2, 'both transcript checks follow the q1 answer')
  assert.match(l18src, /const answered = await said\(r, /u)
  // the shared helpers: every check they record is hinted (a default, or the caller's `on`)
  const common = src('scenarios/common.mjs')
  assert.deepEqual(unhinted(common, { helpers: [] }), [])
  assert.deepEqual(unhinted(src('lib/scenario.mjs'), { helpers: [] }), [])
  for (const helper of ['probeNow', 'jumpProbe', 'resultsOk']) assert.match(common, new RegExp(`export async function ${helper}\\([^)]*\\bon = 'product'`, 'u'), `${helper} defaults to product`)
  assert.match(common, /export function guardPayloadCheck\(r, name, \{[^}]*\bon = 'product' \}\)/u)
  for (const helper of ['waitPane', 'approveUntil']) assert.match(common, new RegExp(`export async function ${helper}\\(r, name, \\w+, \\{[^}]*\\bon \\} = \\{\\}\\)`, 'u'), `${helper} takes the caller's hint`)
  assert.match(src('lib/scenario.mjs'), /async checkNoRootTokens\(name, \{[^}]*\bon = 'product' \}\)/u)
  // every hint written as a literal is one of the four causes
  for (const f of [...scenarioFiles().map(x => `scenarios/${x}`), 'scenarios/common.mjs', 'lib/scenario.mjs']) {
    for (const m of src(f).matchAll(/\bon: '([^']*)'/gu)) assert.ok(CAUSES.includes(m[1]), `${f}: unknown cause "${m[1]}"`)
  }
})

test('ScenarioRun: a check without its own hint takes the scenario default', () => {
  const live = new ScenarioRun(META, laneConfig(2))
  live.check('a', false, 'x'); live.pending('b', 'y'); live.check('c', false, 'x', { on: 'model' })
  assert.deepEqual(live.checks.map(c => c.on ?? null), [null, null, 'model'])
  const scripted = new ScenarioRun({ ...META, defaultOn: 'product' }, laneConfig(2))
  scripted.check('a', false, 'x'); scripted.pending('b', 'y'); scripted.check('c', false, 'x', { on: 'script' }); scripted.check('d', true)
  assert.deepEqual(scripted.checks.map(c => c.on), ['product', 'product', 'script', 'product'])
})

/* ------------------------------------------------------------------ hints that follow the evidence */

test('modelStepCause: no model request since the question is not the model', () => {
  // L4 "the session is never blocked by the broken kit": no answer AND no request means the turn never ran,
  // which is exactly a session blocked by the kit
  assert.deepEqual(modelStepCause({ requests: 0, input: 0, output: 0, cacheRead: 0 }), { on: 'product', requests: 0, detail: '0 model requests since the question: the turn never ran' })
  const wrong = modelStepCause({ requests: 3, input: 9000, output: 40, cacheRead: 0 })
  assert.deepEqual([wrong.on, wrong.requests], ['model', 3]); assert.match(wrong.detail, /^3 model request\(s\) since the question/u)
  assert.equal(modelStepCause({ requests: 1 }).on, 'model')
  for (const unreadable of [null, undefined, {}, { requests: '2' }]) assert.deepEqual([modelStepCause(unreadable).on, modelStepCause(unreadable).requests], ['script', null])
  // the three users: L4's answer check, L13's "exercised", and said / called
  const l4 = src('scenarios/L04-kit-broken.mjs')
  assert.match(l4, /const why = answered === true \? null : modelStepCause\(await r\.modelRequests\(\{ from: ts, sid \}\)\)/u)
  assert.match(l4, /\$\{why\.detail\}`, \{ on: answered === true \? 'product' : why\.on \}\)/u, 'the request count is in the detail and decides the hint')
  assert.doesNotMatch(l4, /on: answered === true \? 'product' : 'model'/u)
  const l13 = src('scenarios/L13-apply-patch.mjs')
  assert.match(l13, /const why = hit \? null : modelStepCause\(await r\.modelRequests\(\{ from: since, sid \}\)\)/u)
  assert.equal((l13.match(/= await exercised\(r, 'case \d'/gu) ?? []).length, 4)
  assert.equal((l13.match(/\{ since: s\d, sid \}\)/gu) ?? []).length, 4, 'every case passes the time of its own prompt')
  const common = src('scenarios/common.mjs')
  assert.equal((common.match(/modelStepCause\(await r\.modelRequests\(\{ from: since, sid \}\)\)/gu) ?? []).length, 2, 'said and called')
  // L7: no borderline request captured is the product, a captured one with the wrong verdict is the model
  const l7 = src('scenarios/L07-detection.mjs')
  assert.match(l7, /else if \(v\.verdict !== 'ok'\) r\.check\(DECIDE, false, `not exercised: \$\{v\.detail\}`, \{ on: 'product' \}\)\n\s+else r\.check\(DECIDE, [^\n]+, \{ on: 'model' \}\)/u)
})

test('runEndCause: why a scenario did not run to its end', () => {
  assert.equal(runEndCause(new Error('stopped at the run cap of 20 min (lane 4 is the short-check lane: short targeted checks only)')), 'script')
  assert.equal(runEndCause(new Error('locator.click: Timeout 30000ms exceeded.')), 'script')
  assert.equal(runEndCause(new Error('neither the composer nor a question/plan card showed within 60 s, so "x" could not be sent')), 'script')
  assert.equal(runEndCause(new TypeError('Cannot read properties of null')), 'script')
  assert.equal(runEndCause(new Error('the run has ended: startServer refused')), 'script')
  assert.equal(runEndCause(Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })), 'env')
  assert.equal(runEndCause(new Error('listen EADDRINUSE: address already in use 127.0.0.1:3093')), 'env')
  assert.equal(runEndCause(new Error('diskLow: 2.1 GB free on C:')), 'env')
  assert.equal(runEndCause(new Error('start.ps1 lane 2 failed (exit 1): the port never listened')), 'product', 'the lane server did not come up')
  // the machine refusals of start.ps1 itself, wrapped the way ps() throws them, are the machine; a server that dies is not
  const ps = tail => new Error(`start.ps1 lane 4 failed (exit 1): At start.ps1:49 char:3 ${tail}`)
  assert.equal(runEndCause(ps('Port 3093 is already in use.')), 'env')
  assert.equal(runEndCause(ps('Proxy port 4094 is already in use.')), 'env')
  assert.equal(runEndCause(ps('Lane 4 already running (PID 4242). Run .\\stop.ps1 -Lane 4 first.')), 'env')
  assert.equal(runEndCause(ps('OPENROUTER_API_KEY is not set in this environment.')), 'env')
  assert.equal(runEndCause(ps('Cortex exited early (code 1). See lanes/4/logs/cortex.stderr.log and lanes/4/logs/cortex.stdout.log')), 'product')
  assert.equal(runEndCause(ps('Port 3093 not listening after 90 s. See lanes/4/logs/cortex.stderr.log')), 'product')
  assert.equal(runEndCause(undefined), 'script')
  // the dev build is missing (lib/probes.mjs networkChecker): the machine, never the script
  assert.equal(runEndCause(new Error('C:\\w\\cortex\\integrations\\aidlc\\.cache\\dev\\probe-network.mjs is missing: run "node scripts/build-dev.mjs" in cortex/integrations/aidlc first')), 'env')
  assert.equal(runEndCause(new Error('scroll box .rail is missing')), 'script', 'only the build file text is env')
  const scen = src('lib/scenario.mjs')
  assert.match(scen, /r\.check\('scenario ran to the end', false, [^\n]+, \{ on: rebuilt \? 'env' : runEndCause\(e\) \}\)/u)
  assert.match(scen, /const rebuilt = buildDuringRun\(clientBuildTime\(\), r\.t0\)/u)
  assert.match(scen, /r\.check\('disk', false, [^\n]+, \{ on: 'env' \}\)/u)
})

test('buildDuringRun: a client build that is missing or was written under the run makes the run env', () => {
  const t0 = Date.UTC(2026, 10, 15, 9, 0, 0)
  assert.equal(buildDuringRun(t0 + 43000, t0), 'integrations/aidlc was rebuilt during this run (lib/client.js written 2026-11-15T09:00:43.000Z): re-run before judging any failure of this run')
  assert.equal(buildDuringRun(null, t0), 'integrations/aidlc was rebuilt during this run (lib/client.js missing): re-run before judging any failure of this run')
  assert.equal(buildDuringRun(t0 - 3600000, t0), null, 'a build older than the run says nothing')
  assert.equal(buildDuringRun(t0, t0), null, 'written at the very start is not during')
  // the hint of the end row, the way runScenario picks it: an ordinary selector timeout stays the script
  const hint = (mtime, e) => (buildDuringRun(mtime, t0) ? 'env' : runEndCause(e))
  const timeout = new Error('locator.click: Timeout 30000ms exceeded.')
  assert.equal(hint(t0 - 1, timeout), 'script')
  assert.equal(hint(t0 + 1, timeout), 'env')
  assert.equal(hint(null, timeout), 'env')
  assert.equal(clientBuildTime(join(RIG_ROOT, 'no-such-folder', 'client.js')), null)
  assert.equal(typeof clientBuildTime(join(RIG_ROOT, 'lib', 'scenario.mjs')), 'number')
  assert.match(CLIENT_BUILD, /integrations[\\/]aidlc[\\/]lib[\\/]client\.js$/u)
})

/* ------------------------------------------------------------------ nothing starts on a lane after its run ended */

test('a run that has ended refuses to start the server or the browser again', async () => {
  const r = new ScenarioRun(META, laneConfig(4))
  r.assertRunning('startServer')   // a live run: no throw
  r.ended = true
  assert.throws(() => r.startServer({ fresh: true }), /the run has ended: startServer refused/u)
  await assert.rejects(r.restartServer(), /the run has ended: restartServer refused/u)
  await assert.rejects(r.openBrowser(), /the run has ended: openBrowser refused/u)
  assert.equal(r.server, null, 'nothing was started')
  const scen = src('lib/scenario.mjs')
  const fin = scen.slice(scen.indexOf('  } finally {\n    if (watchdog) clearTimeout(watchdog)'))
  assert.ok(fin.indexOf('r.ended = true') > 0 && fin.indexOf('r.ended = true') < fin.indexOf('await r.closeBrowser()'), 'set before the final stop')
  assert.ok(fin.indexOf('r.stopServer()') < fin.indexOf('releaseLock(cfg)'), 'the lock is released only after the final stop')
  // restartServer refuses BEFORE it stops anything, so a late restart cannot even close the browser of a new holder
  assert.match(scen, /async restartServer\(o = \{\}\) \{\n\s+this\.assertRunning\('restartServer'\)\n\s+await this\.closeBrowser\(\)/u)
})

/* ------------------------------------------------------------------ rows of the foreground session only */

test('foregroundRowsFn: a row in a hidden session is not returned', () => {
  const rect = (left, right) => ({ left, right, top: 0, bottom: 10, width: right - left, height: 10 })
  const row = (text, o = {}) => ({ textContent: text, innerText: o.inner ?? text, getClientRects: () => (o.hidden ? [] : [1]), getBoundingClientRect: () => rect(o.left ?? 10, o.right ?? 90), getAttribute: n => (n === 'data-state' ? o.state ?? null : null) })
  const column = (rows, o = {}) => ({ getClientRects: () => (o.hidden ? [] : [1]), getBoundingClientRect: () => rect(0, 100), querySelectorAll: sel => rows.filter(x => x.sel === sel).map(x => x.el) })
  // the background session is first in the document, as RightbarRoot and the conversation list keep it
  const background = column([{ sel: SEL.contextRow, el: row('AIDLC could plan this request (background)', { hidden: true }) }, { sel: SEL.toolRow('apply_patch'), el: row('old patch', { hidden: true, state: 'done' }) }], { hidden: true })
  const foreground = column([
    { sel: SEL.contextRow, el: row('Translation   campaign detected: JavaScript to TypeScript') },
    { sel: SEL.contextRow, el: row('inside a closed fold', { hidden: true }) },
    { sel: SEL.toolRow('apply_patch'), el: row('apply_patch a.js b.js', { state: 'done' }) },
    { sel: SEL.toolRow('apply_patch'), el: row('raw', { state: 'error', inner: 'apply_patch review.md   b.js', left: 10, right: 140 }) },
  ])
  const g = globalThis; const saved = g.document
  g.document = { querySelectorAll: sel => (sel === SEL.centerCol ? [background, foreground] : (() => { throw new Error(`whole-document query for ${sel}`) })()) }
  try {
    const ctx = foregroundRowsFn({ root: SEL.centerCol, sel: SEL.contextRow })
    assert.deepEqual(ctx.rows.map(x => [x.text, x.visible]), [['Translation campaign detected: JavaScript to TypeScript', true], ['inside a closed fold', false]])
    assert.ok(!JSON.stringify(ctx).includes('background'), 'nothing of the hidden session')
    const tools = foregroundRowsFn({ root: SEL.centerCol, sel: SEL.toolRow('apply_patch'), inner: true })
    assert.deepEqual(tools.rows.map(x => x.text), ['apply_patch a.js b.js', 'apply_patch review.md b.js'], 'the rendered text, never the hidden session row')
    assert.deepEqual(newestRow(tools), { state: 'error', text: 'apply_patch review.md b.js', inside: false, rows: 2 }, 'the newest visible row, and whether it lies inside the column')
    assert.equal(newestRow({ box: [0, 100], rows: [tools.rows[0]] }).inside, true)
    assert.equal(newestRow(null), null)
    // no conversation column drawn at all (a global panel is open): null, never the hidden rows
    g.document = { querySelectorAll: () => [background] }
    assert.equal(foregroundRowsFn({ root: SEL.centerCol, sel: SEL.contextRow }), null)
  } finally { g.document = saved }
  // the scenarios reach these rows only through lib/app.mjs
  assert.match(src('scenarios/common.mjs'), /export const noticeRows = async r => \(await contextRows\(r\.page\)\)\.filter\(x => x\.visible\)\.map\(x => x\.text\)/u)
  assert.match(src('scenarios/L07-detection.mjs'), /const rowsMatching = async \(r, re\) => \(await contextRows\(r\.page\)\)\.filter\(x => re\.test\(x\.text\)\)/u)
  const l13 = src('scenarios/L13-apply-patch.mjs')
  assert.match(l13, /const patchRow = r => toolRow\(r\.page, 'apply_patch'\)/u)
  assert.match(l13, /await startBoardWatch\(r\.page\); try \{ await prompt\(r, text, opts\) \} finally \{ watched\.last = await stopBoardWatch\(r\.page\) \}/u)
  // the board sampler reads the one card that is drawn
  assert.match(src('lib/app.mjs'), /const el = \[\.\.\.document\.querySelectorAll\(sel\)\]\.find\(e => e\.getClientRects\(\)\.length > 0\)\n\s+if \(!el\) return/u)
})
