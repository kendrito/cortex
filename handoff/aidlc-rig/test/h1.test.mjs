// Hand-off review round 1 (2026-11-15, H8-01 to H8-19): the rig on another machine. No owner path in lanes.json or
// RIG.md, folders resolved against the rig, a named error when the checkout is missing, the model route as one block,
// a preflight before a lane is taken, the dock chip with an empty live part, waits that end when the awaited state
// can no longer come, the disk check on the drives the run writes to, and any browser file name reaped.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { MODEL_DEFAULTS, RIG_ROOT, browserImage, laneConfig, laneTable, modelRoute, ownsProcess, resolveTable, tableProblem } from '../lib/lane.mjs'
import { dockChipFn, dockChipVerdict } from '../lib/probes.mjs'
import { DISK_MIN_GB, diskRows, driveOf, preflight, runEndCause, startArgs } from '../lib/scenario.mjs'
import { EARLY_END_HOLD_MS, approveUntil, earlyEnd } from '../scenarios/common.mjs'
import { meta as l8 } from '../scenarios/L08-rapid-updates.mjs'
import { meta as l10 } from '../scenarios/L10-themes-widths.mjs'
import { meta as l11 } from '../scenarios/L11-inapp-parity.mjs'
import { onSecondModel } from '../scenarios/L12-backport-smoke.mjs'
import { LIMIT_CARD, LIMIT_WAIT_MS, meta as l15 } from '../scenarios/L15-round-limit.mjs'
import { ROUTE_CHECK, routeVerdict } from '../scenarios/L19-packed-app.mjs'
import { isTargetEndpoint, normalizePayload } from '../config/plugins/openrouter-deepseek-replay-compat.mjs'

const src = rel => readFileSync(join(RIG_ROOT, rel), 'utf8').replace(/\r\n/gu, '\n')
const raw = JSON.parse(src('lanes.json'))

/* ------------------------------------------------------------------ H8-01 folders */

test('lanes.json ships no path of one machine: cortex and the lock folder are relative, workspaces come from the environment', () => {
  assert.equal(raw.cortex, '../cortex'); assert.equal(raw.buildDir, 'locks')
  assert.equal(raw.workspaces, undefined, 'the workspaces root is RIG_WORKSPACES, else the temp folder')
  for (const [k, v] of Object.entries(raw)) if (typeof v === 'string' && !/Comment$|^comment$/u.test(k)) assert.ok(!isAbsolute(v), `${k} is not an absolute path`)
  assert.doesNotMatch(src('lanes.json'), /[A-Za-z]:[\\/]Users/u)
})

test('resolveTable: relative folders against the rig root, the environment first, workspaces under the temp folder', () => {
  const rig = resolve('/x/rig')
  const t = resolveTable({ cortex: '../cortex', buildDir: 'locks', lanes: {} }, { rigRoot: rig, env: {}, tmp: resolve('/tmp') })
  assert.equal(t.cortex, resolve('/x/cortex')); assert.equal(t.buildDir, resolve('/x/rig/locks')); assert.equal(t.workspaces, resolve('/tmp/cortex-rig'))
  const e = resolveTable({ cortex: '../cortex', buildDir: 'locks' }, { rigRoot: rig, env: { RIG_CORTEX: resolve('/c'), RIG_LOCK_DIR: 'mylocks', RIG_WORKSPACES: resolve('/w') }, tmp: resolve('/tmp') })
  assert.equal(e.cortex, resolve('/c')); assert.equal(e.buildDir, resolve('/x/rig/mylocks')); assert.equal(e.workspaces, resolve('/w'))
  // an older table that still names an absolute workspaces folder is read
  assert.equal(resolveTable({ workspaces: resolve('/old/ws') }, { rigRoot: rig, env: {}, tmp: resolve('/tmp') }).workspaces, resolve('/old/ws'))
  // a table with nothing at all gets the shipped defaults
  const bare = resolveTable({}, { rigRoot: rig, env: {}, tmp: resolve('/tmp') })
  assert.equal(bare.cortex, resolve('/x/cortex')); assert.equal(bare.buildDir, resolve('/x/rig/locks'))
})

test('laneTable gives absolute folders; a lane lock file sits in the lock folder; the temp folder is the default workspaces root', () => {
  const t = laneTable()
  for (const k of ['cortex', 'buildDir', 'workspaces']) assert.ok(isAbsolute(t[k]), `${k} is absolute`)
  assert.equal(laneConfig(2).lockFile, join(t.buildDir, 'RIG-2.lock'))
  if (!process.env.RIG_CORTEX) assert.equal(t.cortex, resolve(RIG_ROOT, '..', 'cortex'))
  if (!process.env.RIG_LOCK_DIR) assert.equal(t.buildDir, join(RIG_ROOT, 'locks'))
  if (!process.env.RIG_WORKSPACES) assert.equal(t.workspaces, resolve(tmpdir(), 'cortex-rig'))
  // a table handed to laneConfig with relative folders is resolved too
  const c = laneConfig(1, {}, null, { ...raw, workspaces: undefined })
  assert.equal(c.cortex, resolve(RIG_ROOT, '..', 'cortex')); assert.equal(c.lockFile, join(RIG_ROOT, 'locks', 'RIG.lock'))
})

test('a missing checkout or parity library is a named error that says what to set, never a bare ENOENT', () => {
  const t = { cortex: resolve('/x/cortex') }
  const bin = join(t.cortex, 'apps', 'cli', 'lib', 'bin.js'); const parity = join(resolve('/x'), 'cortex-next', 'parity', 'lib.cjs')
  const noBin = tableProblem(t, () => false)
  assert.match(noBin, /Cortex checkout is not at .* or is not built/u); assert.ok(noBin.includes(bin)); assert.match(noBin, /RIG_CORTEX/u)
  const noParity = tableProblem(t, p => p === bin)
  assert.ok(noParity.includes(parity)); assert.match(noParity, /cortex-next folder beside the Cortex checkout/u)
  assert.equal(tableProblem(t, () => true), null)
  assert.match(src('lib/lane.mjs'), /if \(problem\) throw Object\.assign\(new Error\(problem\), \{ name: 'RigSetupError' \}\)/u)
  assert.equal(runEndCause(Object.assign(new Error(noBin), { name: 'RigSetupError' })), 'env')
})

test('lane.ps1 resolves the same folders as lib/lane.mjs', () => {
  const ps = src('lane.ps1')
  assert.match(ps, /\$env:RIG_CORTEX/u); assert.match(ps, /\$env:RIG_LOCK_DIR/u); assert.match(ps, /\$env:RIG_WORKSPACES/u)
  assert.match(ps, /\$tmp = if \(\$env:TEMP\) \{ \$env:TEMP \} elseif \(\$env:TMP\) \{ \$env:TMP \}/u, "the temp folder in the order of Node's os.tmpdir()")
  assert.match(ps, /LockFile {5}= Join-Path \$lockDir \$row\.lock/u); assert.match(ps, /Cortex {7}= \$cortex/u)
  assert.doesNotMatch(ps, /\$table\.buildDir \$row|\$table\.cortex\r?\n/u)
  assert.match(src('lock.ps1'), /New-Item -ItemType Directory -Force -Path \(Split-Path -Parent \$L\.LockFile\)/u)
  assert.match(src('lib/lock.mjs'), /mkdirSync\(dirname\(cfg\.lockFile\), \{ recursive: true \}\)/u)
})

test('RIG.md names no folder of one machine', () => {
  const md = src('RIG.md')
  assert.doesNotMatch(md, /[A-Za-z]:[\\/]Users[\\/]/u)
  assert.doesNotMatch(md, /do-x20/u)
})

/* ------------------------------------------------------------------ H8-05 model route */

test('the model route is one block of lanes.json, read by every place that names the provider', () => {
  // the live file: the six keys are set and the route parses. Its values are the team's own (RIG.md "Another route
  // to the same model"), so nothing here compares them with the shipped route
  for (const k of Object.keys(MODEL_DEFAULTS)) assert.ok(typeof raw.model?.[k] === 'string' && raw.model[k].trim() !== '', `lanes.json "model".${k} is set`)
  assert.doesNotThrow(() => modelRoute(raw))
  // the route maths, on a literal table
  const m = modelRoute({ model: { providerId: 'openrouter', displayName: 'OpenRouter', baseURL: 'https://openrouter.ai/api/v1', apiKeyEnv: 'OPENROUTER_API_KEY', id: 'deepseek/deepseek-v4.1-flash-1017', secondId: 'deepseek/deepseek-v4.1-flash' } })
  assert.deepEqual([m.origin, m.host, m.port, m.protocol, m.basePath], ['https://openrouter.ai', 'openrouter.ai', 443, 'https:', '/api/v1'])
  assert.deepEqual(modelRoute({}).id, MODEL_DEFAULTS.id, 'a table without the block gets the shipped route')
  const other = modelRoute({ model: { baseURL: 'http://gateway.internal:8080/v1/', apiKeyEnv: 'GATEWAY_KEY', providerId: 'gateway' } })
  assert.deepEqual([other.host, other.port, other.protocol, other.basePath, other.id], ['gateway.internal', 8080, 'http:', '/v1', MODEL_DEFAULTS.id])
  assert.throws(() => modelRoute({ model: { baseURL: 'ftp://x/y' } }), /http or https/u)
  assert.throws(() => modelRoute({ model: { apiKeyEnv: 'MY KEY' } }), /environment variable name/u)
  assert.equal(laneConfig(1).model.id, raw.model.id)
  // the template carries tokens, not the provider
  const yml = src('config/cordis.patch.yml')
  for (const tok of ['__PROVIDER__:', "displayName: '__PROVIDER_NAME__'", 'apiKeyEnv: __APIKEYENV__', '- id: __MODEL__', '- id: __SECOND_MODEL__', 'provider: __PROVIDER__', 'model: __MODEL__', 'baseURL: __BASEURL__']) assert.ok(yml.includes(tok), tok)
  assert.doesNotMatch(yml.replace(/^#.*$/gmu, '').replaceAll('openrouter-deepseek-replay-compat', ''), /openrouter|OPENROUTER_API_KEY|deepseek\/deepseek/u)
  const start = src('start.ps1')
  for (const tok of ['__PROVIDER_NAME__', '__PROVIDER__', '__APIKEYENV__', '__SECOND_MODEL__', '__MODEL__']) assert.ok(start.includes(`Replace('${tok}'`), `start.ps1 fills ${tok}`)
  assert.ok(start.indexOf("Replace('__PROVIDER_NAME__'") < start.indexOf("Replace('__PROVIDER__'"), 'the longer token is filled first')
  assert.ok(start.indexOf("Replace('__SECOND_MODEL__'") < start.indexOf("Replace('__MODEL__'"), 'the longer token is filled first')
  assert.doesNotMatch(start.replace(/<#[\s\S]*?#>/u, ''), /openrouter\.ai|OPENROUTER_API_KEY/u, 'start.ps1 names no provider outside its header')
  assert.match(start, /\$env:RIG_MODEL_ID = \$M\.id/u); assert.match(start, /\$env:RIG_MODEL_ENDPOINT = "\$modelBase\/chat\/completions"/u)
  const proxy = src('faultproxy.mjs')
  assert.match(proxy, /const ROUTE = cfg\.model/u); assert.match(proxy, /host: ROUTE\.host, port: ROUTE\.port/u)
  assert.doesNotMatch(proxy.replace(/^\/\/.*$/gmu, '').replaceAll('openrouter-deepseek-replay-compat', ''), /openrouter/u)
})

test('the replay fix follows the model route (model id and endpoint), with the shipped route as the default', () => {
  const chain = model => ({ model, tools: [{}], messages: [{ role: 'assistant', tool_calls: [{}] }] })
  const shipped = chain('deepseek/deepseek-v4.1-flash-1017')
  if (!process.env.RIG_MODEL_ID) assert.notEqual(normalizePayload(shipped), shipped, 'the shipped model is fixed by default')
  const other = chain('gateway/deepseek-v4.1-flash-1017')
  assert.equal(normalizePayload(other, 'deepseek/deepseek-v4.1-flash-1017'), other, 'another model id is left alone')
  assert.equal(normalizePayload(other, 'gateway/deepseek-v4.1-flash-1017').messages[0].reasoning_content, ' ')
  assert.equal(isTargetEndpoint('https://openrouter.ai/api/v1/chat/completions', 'https://openrouter.ai/api/v1/chat/completions'), true)
  assert.equal(isTargetEndpoint('http://gateway.internal:8080/v1/chat/completions', 'http://gateway.internal:8080/v1/chat/completions'), true)
  assert.equal(isTargetEndpoint('https://openrouter.ai/api/v1/chat/completions', 'http://gateway.internal:8080/v1/chat/completions'), false)
  assert.equal(isTargetEndpoint('https://openrouter.ai/api/v1/models', 'https://openrouter.ai/api/v1/chat/completions'), false)
})

test('L12 reads the second model id from the route', () => {
  assert.equal(onSecondModel('deepseek/deepseek-v4.1-flash'), true)
  assert.equal(onSecondModel('deepseek/deepseek-v4.1-flash-1017'), false, 'the first model is not the second')
  assert.equal(onSecondModel('gateway/deepseek-v4.1-flash', 'deepseek/deepseek-v4.1-flash'), true, 'another route to the same model')
  assert.equal(onSecondModel('other/model', 'gw/second-model'), false); assert.equal(onSecondModel('gw/second-model', 'gw/second-model'), true)
  assert.match(src('scenarios/L12-backport-smoke.mjs'), /onSecondModel\(m, r\.cfg\.model\?\.secondId\)/u)
})

/* ------------------------------------------------------------------ H8-18 no model key for the scripted scenarios */

test('L8, L10 and L11 start with -NoModel; start.ps1 then asks for no key', () => {
  for (const m of [l8, l10, l11]) { assert.equal(m.server.noModel, true, m.id); assert.ok(startArgs(1, m.server).includes('-NoModel'), m.id) }
  assert.ok(!startArgs(1, { devScenarios: true }).includes('-NoModel'))
  const start = src('start.ps1')
  assert.match(start, /\[switch\]\$NoModel/u)
  assert.match(start, /if \(\$keyMissing -and -not \$NoModel\) \{ throw "\$\(\$M\.apiKeyEnv\) is not set in this environment/u)
  assert.equal(runEndCause(new Error('start.ps1 lane 2 failed (exit 1): MY_KEY is not set in this environment (the model key; lanes.json model.apiKeyEnv names the variable).')), 'env')
})

/* ------------------------------------------------------------------ H8-03 preflight */

test('preflight: every miss is one failed check that says what to install or set, and a full machine has none', () => {
  const cfg = { cortex: resolve('/x/cortex'), model: { apiKeyEnv: 'MY_KEY' } }
  const all = { python: () => null, git: () => null, playwright: () => null, exists: () => true, env: { MY_KEY: 'k' } }
  const meta = { id: 'L1', server: {} }
  assert.deepEqual(preflight(cfg, meta, all).filter(c => !c.ok), [])
  assert.equal(preflight(cfg, meta, all).length, 8)
  const none = { python: () => '"python -c import zstandard" failed: ModuleNotFoundError: No module named zstandard', git: () => '"git --version" failed: ENOENT', playwright: () => 'playwright cannot be resolved', exists: () => false, env: {} }
  const bad = preflight(cfg, meta, none)
  assert.equal(bad.filter(c => !c.ok).length, 8)
  const by = re => bad.find(c => re.test(c.name))
  assert.match(by(/zstandard/u).detail, /No module named zstandard\. Install it with ".* -m pip install zstandard", or set RIG_PYTHON/u)
  assert.match(by(/browser/u).detail, /RIG_BROWSER/u)
  assert.match(by(/Cortex CLI/u).detail, /bin\.js is missing/u)
  assert.match(by(/pane client/u).detail, /client\.js is missing/u)
  // R2-14: the dev probe is a preflight miss like the others (NOTRUN, exit 5), not a FAIL after the preflight
  assert.match(by(/dev probe/u).detail, /probe-network\.mjs is missing: run "node scripts\/build-dev\.mjs" in cortex\/integrations\/aidlc first/u)
  assert.equal(runEndCause(new Error(by(/dev probe/u).detail)), 'env')
  assert.match(by(/model key/u).name, /MY_KEY/u); assert.match(by(/model key/u).detail, /MY_KEY is empty/u)
  assert.doesNotMatch(JSON.stringify(preflight(cfg, meta, all)), /"k"/u, 'the key value is never in a check')
  // a scripted scenario needs no key; the packed-app scenario starts no lane server or lane browser
  assert.equal(preflight(cfg, { server: { noModel: true } }, { ...all, env: {} }).every(c => c.ok), true)
  const manual = preflight(cfg, { manual: true, server: {} }, none)
  assert.equal(manual.length, 4, 'Python, git, Playwright and the model key')
  assert.equal(manual.some(c => /browser is installed|Cortex CLI|pane client|dev probe/u.test(c.name)), false)
  // it runs before the lane lock is taken, ends the run as NOTRUN and starts nothing; records() uses the same Python
  const sc = src('lib/scenario.mjs')
  assert.ok(sc.indexOf('const missing = preflight(cfg, mod.meta)') > 0 && sc.indexOf('const missing = preflight(cfg, mod.meta)') < sc.indexOf('await acquireLock(cfg'))
  assert.match(sc, /for \(const c of missing\) r\.check\(c\.name, false, c\.detail, \{ on: 'env' \}\)/u)
  assert.match(sc, /spawnSync\(PYTHON, args,/u); assert.match(sc, /export const PYTHON = process\.env\.RIG_PYTHON \|\| 'python'/u)
})

/* ------------------------------------------------------------------ H8-17 disk */

test('the disk check measures the drives of the rig and of the workspaces folder and names the drive', () => {
  const rig = process.platform === 'win32' ? 'D:\\rig' : '/mnt/d/rig'; const ws = process.platform === 'win32' ? 'E:\\tmp\\cortex-rig\\lane1\\workspaces' : '/tmp/cortex-rig/lane1/workspaces'
  const rows = diskRows({ workspaces: ws }, { rigRoot: rig, free: d => (d === rig ? 50 : 2.5) })
  if (process.platform === 'win32') {
    assert.deepEqual(rows, [{ drive: 'D:\\', holds: 'the rig', gb: 50, low: false }, { drive: 'E:\\', holds: 'the workspaces', gb: 2.5, low: true }])
    assert.equal(driveOf('c:\\Users\\x'), 'C:\\')
  }
  const same = diskRows({ workspaces: join(rig, 'ws') }, { rigRoot: rig, free: () => DISK_MIN_GB })
  assert.equal(same.length, 1); assert.equal(same[0].holds, 'the rig and the workspaces'); assert.equal(same[0].low, false, 'exactly the minimum is enough')
  assert.equal(diskRows({ workspaces: ws }, { rigRoot: rig, free: () => null }).some(d => d.low), false, 'an unreadable drive is not called low')
  const real = diskRows(laneConfig(1))
  assert.ok(real.length >= 1 && real.every(d => d.gb === null || d.gb >= 0))
  assert.doesNotMatch(src('lib/scenario.mjs'), /Get-PSDrive C/u); assert.doesNotMatch(src('start.ps1'), /Get-PSDrive C/u)
  assert.match(src('start.ps1'), /diskLow: only \$free GB free on \$root/u)
})

/* ------------------------------------------------------------------ H8-19 another browser */

test('the lane browser is reaped by its own file name (RIG_BROWSER), not only as msedge.exe', () => {
  assert.equal(browserImage(undefined), 'msedge.exe')
  assert.equal(browserImage('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'), 'chrome.exe')
  assert.equal(browserImage('C:/Tools/Chromium/Chrome.EXE'), 'chrome.exe')
  const one = laneConfig(1), two = laneConfig(2)
  const cl = p => `"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --remote-debugging-port=9333 --user-data-dir=${p} --headless=new`
  assert.equal(ownsProcess(one, 'chrome.exe', cl(one.profile), 'chrome.exe'), true)
  assert.equal(ownsProcess(one, 'Chrome.exe', cl(one.profile), 'chrome.exe'), true, 'the process list may spell the name in another case')
  assert.equal(ownsProcess(two, 'chrome.exe', cl(one.profile), 'chrome.exe'), false, 'never another lane')
  assert.equal(ownsProcess(one, 'chrome.exe', cl(one.profile), 'msedge.exe'), false, 'only the browser the lane was started with')
  assert.equal(ownsProcess(one, 'chrome.exe', 'chrome.exe --profile-directory=Default', 'chrome.exe'), false, "the person's own browser")
  const br = src('lib/browser.mjs')
  assert.match(br, /const image = browserImage\(EDGE\)/u); assert.match(br, /Name='\$\{image\}' or Name='node\.exe'/u)
  assert.doesNotMatch(br, /Name='msedge\.exe'/u)
})

/* ------------------------------------------------------------------ H8-02 dock chip with an empty live part */

/** A page stand-in for dockChipFn: a dock tab whose title holds the chip `<span>AIDLC</span><i/><span.aidlc-live>live</span>`. */
function chipPage({ live = '', label = 'AIDLC', titleRight = 300, labelRight = 250, liveRight = 262, hasLive = true, clipped = false } = {}) {
  const text = (textContent, right) => ({ nodeType: 3, textContent, right })
  const el = (kids, extra = {}) => ({ nodeType: 1, kids, get textContent() { return kids.map(k => k.textContent).join('') }, ...extra })
  const liveEl = el(live === null ? [] : [text(live, liveRight)])
  const chip = el([el([text(label, labelRight)]), el([]), ...(hasLive ? [liveEl] : [])])
  const title = { getBoundingClientRect: () => ({ width: 120, right: titleRight }), hasAttribute: () => false }
  const tab = { hasAttribute: n => clipped && n === 'data-dockkit-tab-clipped' }
  chip.closest = sel => (sel === '[data-dockkit-tab-title]' ? title : tab)
  chip.querySelector = sel => (sel === '.aidlc-live' && hasLive ? liveEl : null)
  const walk = root => { const out = []; const go = n => { for (const k of n.kids ?? []) { if (k.nodeType === 3) out.push(k); else go(k) } }; go(root); return out }
  return {
    querySelector: () => ({ querySelector: () => chip }),
    createTreeWalker: root => { const nodes = walk(root); let i = 0; return { nextNode: () => nodes[i++] ?? null } },
    createRange: () => { let node = null; return { selectNodeContents: n => { node = n }, getBoundingClientRect: () => ({ right: node.right }) } },
  }
}
function readChip(page) {
  const saved = globalThis.document
  globalThis.document = page
  try { return dockChipFn({ right: '[data-right]' }) } finally { globalThis.document = saved }
}

test('dockChipFn: an empty live part (off, not set up, the settings layer) is measured on the chip label and passes', () => {
  // the seven false FAILs of L11 (reports/L11-lane1-2026-11-15T17-28-28.md): the live span is there and holds no text
  const empty = readChip(chipPage({ live: '' }))
  assert.deepEqual(empty, { present: true, shown: true, clipped: false, room: 50, text: 'AIDLC', suffix: '' })
  assert.deepEqual(dockChipVerdict(empty), { ok: true, failed: [], detail: '"AIDLC": not clipped, last text ends 50 px before the title edge (need 30)' })
  // white space only, and a live span with no text node at all, read the same
  assert.equal(readChip(chipPage({ live: '  \n ' })).room, 50)
  assert.equal(readChip(chipPage({ live: null })).room, 50)
  // a live part with text is still measured on that text
  const full = readChip(chipPage({ live: '0/6' }))
  assert.deepEqual([full.room, full.text, full.suffix], [38, 'AIDLC 0/6', '0/6'])
  // a chip label that really runs under the close fade still fails on room
  assert.deepEqual(dockChipVerdict(readChip(chipPage({ live: '', labelRight: 290 }))).failed, ['room'])
  // the room is null only when the chip has no text at all
  assert.equal(readChip(chipPage({ live: '', label: ' ' })).room, null)
  // no live part: the chip itself is walked and the suffix is null, as before
  const plain = readChip(chipPage({ hasLive: false }))
  assert.deepEqual([plain.room, plain.suffix, plain.text], [50, null, 'AIDLC'])
})

/* ------------------------------------------------------------------ H8-14 waits that end early */

test('earlyEnd: done at once; another pause or a question after the hold; the awaited pause never', () => {
  let t = 0
  const limit = s => /Round limit reached/u.test(s.now?.text ?? '')
  const e = earlyEnd({ awaited: limit, now: () => t })
  assert.equal(e({ now: { kind: 'working', text: 'Developer is working' } }), null)
  assert.equal(e({ now: null }), null)
  assert.equal(e({ now: { kind: 'paused', text: 'Round limit reached (6 rounds)' } }), null, 'the pause the scenario waits for')
  assert.equal(e({ now: { kind: 'paused', text: 'Paused by you' } }), null, 'held for less than the hold')
  t = EARLY_END_HOLD_MS - 1; assert.equal(e({ now: { kind: 'paused', text: 'Paused by you' } }), null)
  t = EARLY_END_HOLD_MS; assert.match(e({ now: { kind: 'paused', text: 'Paused by you' } }), /^the run paused for another reason and stayed paused for 60 s \("Paused by you"\)$/u)
  // a card that went away starts the hold again
  const f = earlyEnd({ now: () => t })
  t = 0; assert.equal(f({ now: { kind: 'question', text: 'Which database?' } }), null)
  t = 50000; assert.equal(f({ now: { kind: 'working', text: 'x' } }), null)
  t = 70000; assert.equal(f({ now: { kind: 'question', text: 'Which database?' } }), null, 'the hold started again')
  t = 70000 + EARLY_END_HOLD_MS; assert.match(f({ now: { kind: 'question', text: 'Which database?' } }), /^the run asked a question and waited 60 s/u)
  assert.equal(earlyEnd()({ now: { kind: 'done', text: 'Finished' } }), 'the run finished')
})

test('approveUntil with stopWhen: a run that finished ends the wait at once as PENDING "not exercised", never a pass or an hour of waiting', async () => {
  const done = { present: true, screen: 'pane', text: 'Finished', now: { kind: 'done', text: 'Finished', buttons: [] } }
  const r = { page: { evaluate: async () => done }, checks: [], notes: [], meta: { id: 'L15' } }
  r.check = (name, ok, detail = '', hint = {}) => { r.checks.push({ name, ok: !!ok, detail, on: hint.on }) }
  r.pending = (name, why, hint = {}) => { r.checks.push({ name, ok: false, pending: true, detail: why, on: hint.on }) }
  r.note = x => r.notes.push(x)
  const early = earlyEnd({ awaited: s => LIMIT_CARD.test(s.now?.text ?? '') })
  const t0 = Date.now()
  const res = await approveUntil(r, 'Round limit reached card', s => s.now?.kind === 'paused' && LIMIT_CARD.test(s.now.text), { on: 'model', timeout: LIMIT_WAIT_MS, every: 10, stopWhen: s => { const why = early(s); return why ? `the run ended before round 6: ${why}` : null } })
  assert.ok(Date.now() - t0 < 5000, 'at once, not the wait of the scenario')
  assert.equal(res.state, null); assert.equal(res.stopped, 'the run ended before round 6: the run finished')
  assert.deepEqual(r.checks, [{ name: 'Round limit reached card', ok: false, pending: true, detail: 'not exercised: the run ended before round 6: the run finished (0 design approvals clicked on the way)', on: 'model' }])
  // without stopWhen the wait still runs to its own timeout and fails with the caller's hint
  const r2 = { ...r, checks: [] }; r2.check = (name, ok, detail = '', hint = {}) => { r2.checks.push({ name, ok: !!ok, on: hint.on }) }
  const plain = await approveUntil(r2, 'never', () => false, { on: 'model', timeout: 60, every: 10 })
  assert.equal(plain.state, null); assert.deepEqual(r2.checks, [{ name: 'never', ok: false, on: 'model' }])
})

test('L15 is capped, and L15, L17 and L3 stop their long waits when the run can no longer reach the state', () => {
  assert.equal(l15.maxMinutes, 45); assert.ok(LIMIT_WAIT_MS < l15.maxMinutes * 60000)
  const s15 = src('scenarios/L15-round-limit.mjs')
  assert.match(s15, /stopWhen: s => \{ const why = early\(s\); return why \? `the run ended before round 6: \$\{why\}` : null \}/u)
  assert.doesNotMatch(s15, /timeout: 3600000/u)
  assert.match(src('scenarios/L17-fork-resume.mjs'), /timeout: 2700000, stopWhen: s =>/u)
  const s3 = src('scenarios/L03-restart.mjs')
  assert.match(s3, /const over = running\.length === 0 \? early\(/u); assert.match(s3, /no task could be caught mid-run: \$\{mid1\.ended\}/u)
})

/* ------------------------------------------------------------------ H8-13 the packed app */

test('L19: the model route of the packed app is checked before the prompt, the console is watched or pending, the link handler opt-out is passed', () => {
  assert.equal(routeVerdict('Select model, current DeepSeek: DeepSeek V4.1 Flash 1017, reasoning effort low').ok, true)
  assert.equal(routeVerdict('Select model, current DeepSeek: DeepSeek V4.1 Flash 1017').ok, true)
  const other = routeVerdict('Select model, current DeepSeek: DeepSeek V4.1 Flash')
  assert.equal(other.ok, false); assert.match(other.detail, /the picker names DeepSeek: DeepSeek V4\.1 Flash; expected the rendered profile model/u)
  assert.match(routeVerdict(null).detail, /^no model picker in the app window/u)
  assert.match(routeVerdict('Select model').detail, /the picker names no model/u)
  const s = src('scenarios/L19-packed-app.mjs')
  assert.ok(s.indexOf('r.check(ROUTE_CHECK, route.ok, route.detail, { on: \'env\' })') > 0, ROUTE_CHECK)
  assert.ok(s.indexOf('r.check(ROUTE_CHECK') < s.indexOf('const t = await prompt(r,'), 'before the prompt')
  assert.match(s, /if \(!route\.ok\) \{ [^\n]*return \}/u, 'no prompt on another route')
  assert.match(s, /CORTEX_DESKTOP_SKIP_PROTOCOL_CLIENT: '1'/u)
  assert.match(s, /await r\.watchConsole\(\)/u)
  const sc = src('lib/scenario.mjs')
  assert.match(sc, /this\.consoleUnwatched = meta\.manual \? /u)
  assert.match(sc, /if \(r\.consoleUnwatched && errs\.length === 0\) r\.pending\('no browser console errors', r\.consoleUnwatched, \{ on: 'script' \}\)/u)
})

/* ------------------------------------------------------------------ H8-15 leftovers */

test('the rig tree holds no leftover of a dead run and no workspace inside it', () => {
  for (const rel of ['workspaces', 'empty-kit', 'lanes/2/workspaces', 'lanes/3/workspaces', 'lanes/2/empty-kit', 'lanes/3/empty-kit', 'lanes/3/cortex-rig.pid', 'lanes/3/browser-profile', 'logs/l6-rootreq.py', 'logs/rig-gitconfig']) {
    assert.equal(existsSync(join(RIG_ROOT, rel)), false, `${rel} is gone`)
  }
})

/* ------------------------------------------------------------------ H1-15 the host seam mirror */

/** The text of `export interface NAME { ... }` or `export type NAME = ...` (one line) in `text`, without `export`. */
function declaration(text, name, exported) {
  const m = new RegExp(`^${exported ? 'export ' : ''}(interface|type) ${name}\\b`, 'mu').exec(text)
  assert.ok(m, `${name} is declared`)
  if (m[1] === 'type') return text.slice(m.index, text.indexOf('\n', m.index)).replace(/^export /u, '')
  let depth = 0
  for (let i = text.indexOf('{', m.index); i < text.length; i++) {
    if (text[i] === '{') depth++
    else if (text[i] === '}' && --depth === 0) return text.slice(m.index, i + 1).replace(/^export /u, '')
  }
  assert.fail(`${name}: no closing brace`)
}
const plain = s => s.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/^\s*\/\/.*$/gmu, '').replace(/\s+/gu, ' ').trim()

test('the host seam mirror: the interfaces copied into apps/cli/tests/aidlc-host-seam.types.ts equal the integration sources', () => {
  const cortex = laneTable().cortex
  const seam = readFileSync(join(cortex, 'apps', 'cli', 'tests', 'aidlc-host-seam.types.ts'), 'utf8').replace(/\r\n/gu, '\n')
  const rows = [...seam.matchAll(/^\/\/ mirror of (integrations\/aidlc\/src\/host\/[\w/.-]+): (.+)$/gmu)]
  assert.deepEqual(rows.map(r => r[1].split('/host/')[1]), ['internal.ts', 'open.ts', 'loop/ports.ts', 'campaign/ports.ts'])
  let n = 0
  for (const [, rel, names] of rows) {
    const source = readFileSync(join(cortex, ...rel.split('/')), 'utf8').replace(/\r\n/gu, '\n')
    for (const name of names.split(', ')) {
      assert.equal(plain(declaration(seam, name, false)), plain(declaration(source, name, true)), `${name} of ${rel} is copied word for word`)
      n++
    }
  }
  assert.equal(n, 23)
  // the goal types are declared twice in the integration (loop and campaign ports): the one copy stands for both
  const campaign = readFileSync(join(cortex, 'integrations', 'aidlc', 'src', 'host', 'campaign', 'ports.ts'), 'utf8').replace(/\r\n/gu, '\n')
  for (const name of ['GoalPhase', 'GoalBlock', 'GoalRefLike', 'GoalViewLike']) assert.equal(plain(declaration(seam, name, false)), plain(declaration(campaign, name, true)), `${name} of campaign/ports.ts`)
  // nothing is imported from the integration (the host project is composite), and every real service comes from the Context
  assert.doesNotMatch(seam, /from '[^']*integrations\/aidlc/u)
  for (const svc of ['goals', 'subagents', 'sandbox', 'sandboxPolicy', 'sessionController', 'sessionProjections', 'connection', 'agents', 'llm']) assert.ok(seam.includes(`Context['${svc}']`), `${svc} is checked against the real service`)
  assert.match(seam, /Fits<'tools\/pre-execute', keyof Events>/u)
  // R2-07: every event the plugin listens to, the payload keys it reads, and the services it calls with no interface
  const listened = new Set()
  for (const f of ['index.ts', 'loop/wire.ts', 'agents/index.ts', 'campaign/index.ts']) {
    const host = readFileSync(join(cortex, 'integrations', 'aidlc', 'src', 'host', ...f.split('/')), 'utf8')
    for (const m of host.matchAll(/\bon\('([a-z-]+\/[a-z/-]+)'/gu)) listened.add(m[1])
  }
  assert.deepEqual([...listened].sort(), ['agent/created', 'agent/disposed', 'agent/error', 'agent/inbox/inserted', 'agent/status', 'agent/turn-stopping', 'goal/activation-changed', 'session/event', 'tools/pre-execute'])
  for (const name of listened) assert.ok(seam.includes(`'${name}'`), `the seam checks the event ${name}`)
  for (const name of ['agent/created', 'agent/disposed', 'goal/activation-changed', 'agent/error', 'agent/turn-stopping', 'agent/status', 'agent/inbox/inserted']) assert.ok(seam.includes(`Payload<'${name}'>>`), `the payload keys of ${name} are checked`)
  assert.match(seam, /\| 'llm' \| 'commands' \| 'settings',\n {2}keyof Context/u)
  for (const call of ["Context['agents']['list']", "Context['workingDirectory']", "snapshot(session: never, keys: never)", 'stateOf(session: never): unknown; readerFor(session: never): () => unknown; dispose(): Promise<void>',
    'guardRepositoryMetadata(policy: never, signal?: AbortSignal, repositoryRoot?: string)', "Parameters<Controller['prompt']>[0]", "Context['systemPrompt']['section']", "Parameters<Commands['register']>[0]",
    'resolveExecutable(command: string', "Parameters<Subprocess['spawn']>[0]", "Context['settings']['configure']"]) assert.ok(seam.includes(call), `the seam checks ${call}`)
})
