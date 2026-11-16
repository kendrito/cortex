import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { laneConfig, RIG_ROOT } from '../lib/lane.mjs'
import { SCENARIO_DIR, startArgs } from '../lib/scenario.mjs'
import { findScenario, scenarioFiles } from '../scenarios/run.mjs'

test('one script per live scenario L1 to L19 (MASTER-PLAN F.2)', async () => {
  const files = scenarioFiles()
  assert.deepEqual(files.map(f => Number(f.slice(1, 3))), Array.from({ length: 19 }, (_, i) => i + 1))
  for (const f of files) {
    const m = await import(pathToFileURL(join(SCENARIO_DIR, f)).href)
    assert.equal(m.meta.id, `L${Number(f.slice(1, 3))}`, f)
    assert.equal(typeof m.run, 'function', f)
    for (const k of ['title', 'proves']) assert.ok(typeof m.meta[k] === 'string' && m.meta[k].length > 10, `${f} meta.${k}`)
    assert.ok(Array.isArray(m.meta.needs), `${f} meta.needs`)
    assert.ok(m.meta.minutes > 0, `${f} meta.minutes`)
    const server = typeof m.meta.server === 'function' ? m.meta.server(laneConfig(3)) : m.meta.server
    assert.equal(typeof server, 'object', `${f} meta.server`)
    // scenarios never pin a lane, a port or a home: the runner gives them the lane's
    const src = readFileSync(join(SCENARIO_DIR, f), 'utf8').replace(/\r\n/gu, '\n')
    assert.doesNotMatch(src, /\b30(8|9)\d\b|\b933\d\b|RIG(-\d)?\.lock/u, `${f} hard-codes a lane value`)
  }
  assert.equal(findScenario('L5'), files[4]); assert.equal(findScenario('19'), files[18]); assert.equal(findScenario('L20'), null)
})

test('start.ps1 arguments from scenario options', () => {
  const a = startArgs(2, { fresh: true, wipe: true, kitPath: 'C:/k', devScenarios: true, aidlc: { maxRounds: 6 }, faultProxy: true, hidePython: true, extraPatch: 'C:/x.yml', renderOnly: true, profileName: 'desktop', secondModelWindow: 200000, secondModelMaxTokens: 4096 })
  const at = f => a[a.indexOf(f) + 1]
  assert.equal(at('-SecondModelWindow'), '200000'); assert.equal(at('-SecondModelMaxTokens'), '4096')
  assert.ok(!startArgs(1, {}).includes('-SecondModelWindow'), 'start.ps1 defaults apply when not given')
  assert.equal(at('-Lane'), '2'); assert.equal(at('-KitPath'), 'C:/k'); assert.equal(at('-AidlcJson'), '{"maxRounds":6}'); assert.equal(at('-ExtraPatch'), 'C:/x.yml'); assert.equal(at('-ProfileName'), 'desktop')
  for (const f of ['-Fresh', '-WipeWorkspaces', '-DevScenarios', '-FaultProxy', '-HidePython', '-RenderOnly']) assert.ok(a.includes(f), f)
  assert.ok(!startArgs(1, {}).includes('-Fresh'))
})

test('start.ps1 -RenderOnly renders the lane profile from the template (no server)', { skip: process.platform !== 'win32' }, () => {
  const home = mkdtempSync(join(tmpdir(), 'rig-render-'))
  try {
    const args = [...startArgs(3, { home, kitPath: 'C:/nowhere/kit', devScenarios: true, aidlc: { autoStart: 'suggest', maxRounds: 6 }, faultProxy: true, renderOnly: true })]
    // the template needs the key variable of the lane's model route to exist (lanes.json "model".apiKeyEnv); this
    // placeholder is never used for a request
    const route = laneConfig(3).model
    const r = spawnSync('powershell', args, { encoding: 'utf8', env: { ...process.env, [route.apiKeyEnv]: 'render-test-placeholder' } })
    assert.equal(r.status, 0, r.stderr || r.stdout)
    const yml = readFileSync(join(home, 'profiles', 'web', 'cordis.patch.yml'), 'utf8')
    assert.doesNotMatch(yml, /__[A-Z_]+__/u, 'every token filled')
    assert.ok(yml.includes(`baseURL: http://127.0.0.1:${laneConfig(3).proxy}${route.basePath}\n`) || yml.includes(`baseURL: http://127.0.0.1:${laneConfig(3).proxy}${route.basePath}\r\n`), `the fault proxy with the base path of the route (${route.basePath})`)
    const docs = laneConfig(3).workspaces.replaceAll('\\', '/')
    assert.ok(yml.includes(`documentsDirectory: '${docs}'`), `documentsDirectory is the lane's workspaces (${docs})`)
    assert.match(yml, /- id: aidlc\n {2}config:\n {4}enabled: true\n {4}kitPath: 'C:\/nowhere\/kit'\n {4}devScenarios: true\n {4}autoStart: 'suggest'\n {4}maxRounds: 6\n/u)
    assert.ok(existsSync(join(home, 'profiles', 'web', 'plugins', 'openrouter-deepseek-replay-compat.mjs')))
    assert.doesNotMatch(yml, /render-test-placeholder/u, 'no key value in the profile')
    // the second route (L12 model switch) keeps its provider block and gets the default window (requests/A23.md items 20, 22)
    const esc = s => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
    assert.match(yml, new RegExp(`- id: ${esc(route.secondId)}\\r?\\n {12}name: '[^'\\n]+'\\r?\\n(?: {12}#.*\\r?\\n)* {12}contextWindow: 180000\\r?\\n {12}maxTokens: 8192\\r?\\n`, 'u'))
    assert.equal((yml.match(/- id: llm-pi-ai/gu) ?? []).length, 1, 'one llm-pi-ai row')
  } finally { rmSync(home, { recursive: true, force: true }) }
})

test('start.ps1 -RenderOnly: a workspaces folder with an apostrophe in its path still renders valid YAML (R3-13)', { skip: process.platform !== 'win32' }, () => {
  // the default workspaces root is the temp folder, which holds the Windows user name (O'Brien)
  const base = mkdtempSync(join(tmpdir(), 'rig-apos-'))
  try {
    const home = join(base, 'home')
    const root = join(base, "O'Brien", 'cortex-rig')
    const r = spawnSync('powershell', startArgs(3, { home, renderOnly: true, noModel: true }), { encoding: 'utf8', env: { ...process.env, RIG_WORKSPACES: root } })
    assert.equal(r.status, 0, r.stderr || r.stdout)
    const yml = readFileSync(join(home, 'profiles', 'web', 'cordis.patch.yml'), 'utf8')
    const docs = join(root, 'lane3', 'workspaces').replaceAll('\\', '/')
    assert.ok(docs.includes("O'Brien"))
    // a single-quoted YAML scalar doubles the apostrophe; an undoubled one would end the scalar early
    assert.ok(yml.includes(`documentsDirectory: '${docs.replaceAll("'", "''")}'\n`) || yml.includes(`documentsDirectory: '${docs.replaceAll("'", "''")}'\r\n`), 'the apostrophe is doubled')
    assert.ok(!yml.includes(`documentsDirectory: '${docs}'`), 'never the raw path')
    assert.match(src_start(), /Replace\('__DOCUMENTS__', \$L\.Workspaces\.Replace\('\\', '\/'\)\.Replace\("'", "''"\)\)/u)
  } finally { rmSync(base, { recursive: true, force: true }) }
})
function src_start() { return readFileSync(join(RIG_ROOT, 'start.ps1'), 'utf8') }

test('scenarios reach the pane and the right sidebar only through the scoped helpers (no hidden-session hits)', () => {
  for (const f of [...scenarioFiles(), 'common.mjs']) {
    const src = readFileSync(join(SCENARIO_DIR, f), 'utf8').replace(/\r\n/gu, '\n')
    assert.doesNotMatch(src, /\[data-sidebar-right-/u, `${f}: right-sidebar selectors belong in lib/app.mjs SEL (scoped to the visible session)`)
    assert.doesNotMatch(src, /document\.querySelectorAll\(/u, `${f}: whole-document queries can hit a hidden session; start from the pane root`)
    // L18 asserts that NO pane exists anywhere after the integration is disabled: the one unscoped use allowed
    if (!f.startsWith('L18-')) assert.doesNotMatch(src, /['"`]\.aidlc-root/u, `${f}: use PANE (the foreground pane) instead of .aidlc-root`)
    assert.doesNotMatch(src, /page\.url\(\)\)[^\n]*searchParams\.delete\('token'\)/u, `${f}: sessions have no URL; bring a session back with backToSession/selectSession`)
  }
})

test('model answers are read from the session log, never from the transcript that holds the prompt', () => {
  for (const f of scenarioFiles()) {
    const src = readFileSync(join(SCENARIO_DIR, f), 'utf8').replace(/\r\n/gu, '\n')
    // the tokens the old checks looked for in the transcript, all of which were part of their own prompts
    for (const token of ['STILL OK', 'STEERED', 'AFTER FAILURE', 'RECORDS WRITTEN', 'STILL WORKS']) assert.equal(src.includes(token), false, `${f} checks "${token}", which its prompt contains`)
    assert.doesNotMatch(src, /\/aidlc_status\|installed\/iu\.test\(await transcript/u, `${f}: aidlc_status is proven by the tool call in the log`)
  }
})
