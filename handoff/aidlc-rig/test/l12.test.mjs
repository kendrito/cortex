// L12 helpers (requests/A23.md items 19-21): the context fill, the compaction verdict, the model picker parsing, and
// the bounded fallbacks of openPane. Pure, no browser and no server.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { RIG_ROOT } from '../lib/lane.mjs'
import { currentModelOf, MODEL_TRIGGER, neutralText, OFF_GRACE_MS, OPEN_STEP_MS, SETUP_URL, SETUP_WAIT_MS, settleStep, setupFromBody, setupVerdict } from '../lib/app.mjs'
import { installedReply as fromCommon, SETUP_CHECK, toolResultVerdict } from '../scenarios/common.mjs'
import { codesRe, compactionAfter, FILLER_DIR, fillerFiles, installedReply, meta, READ_CAP, SECOND_MODEL } from '../scenarios/L12-backport-smoke.mjs'

test('fillerFiles: deterministic, each file whole within one read call, codes only on the last line', () => {
  const a = fillerFiles(1234), b = fillerFiles(1234), c = fillerFiles(98765)
  assert.deepEqual(a, b)
  assert.notDeepEqual(a.map(f => f.code), c.map(f => f.code))
  assert.equal(a.length, 6)
  assert.equal(FILLER_DIR, 'ledger')
  assert.equal(new Set(a.map(f => f.code)).size, a.length)
  let total = 0
  for (const [i, f] of a.entries()) {
    assert.equal(f.name, `part-${i + 1}.txt`)
    const bytes = Buffer.byteLength(f.text, 'utf8'); total += bytes
    assert.ok(bytes < READ_CAP, `${f.name} is ${bytes} bytes, over the read cap`)
    const lines = f.text.trimEnd().split('\n')
    assert.ok(lines.length < 2000, `${f.name} has ${lines.length} lines (read limit 2000)`)
    assert.equal(lines.at(-1), `END CODE ${f.code}`)
    assert.match(f.code, /^Q[A-Z2-9]{7}$/u)
    assert.equal(f.text.indexOf(f.code), f.text.lastIndexOf(f.code), 'the code appears once')
    for (const other of a) assert.ok(other === f || !f.text.includes(other.code), 'no other code in the body')
  }
  // about 60k estimated tokens (chars / 4) in all: steps 1-3 (about 69k) plus this is over the second route's ~106k
  assert.ok(total / 4 > 50000 && total / 4 < 75000, `fill is ${Math.round(total / 4)} estimated tokens`)
})

test('codesRe needs every code, in file order', () => {
  const f = fillerFiles(7, { files: 3, bytes: 2000 })
  const [x, y, z] = f.map(e => e.code)
  assert.ok(codesRe(f).test(`The codes are ${x} ${y} ${z}.`))
  assert.ok(codesRe(f).test(`${x}\n${y}\n${z}`))
  assert.ok(!codesRe(f).test(`${x} ${z} ${y}`))
  assert.ok(!codesRe(f).test(`${x} ${y}`))
  assert.ok(!codesRe(f).test('Read each of these 3 files ... END CODE <code>'))
})

test('compactionAfter: prune or a completed compaction after the switch; errors and earlier records named', () => {
  const t = 1000
  assert.equal(compactionAfter(null, t), null)
  assert.deepEqual(compactionAfter([], t).ok, false)
  const prune = { type: 'compaction/prune', time: t + 5, data: { shadowedTokenCount: 52000 } }
  const r1 = compactionAfter([prune], t)
  assert.equal(r1.ok, true); assert.match(r1.detail, /1 prune \(52000 tokens shadowed\)/u)
  const before = { type: 'compaction/prune', time: t - 1, data: { shadowedTokenCount: 9 } }
  const r2 = compactionAfter([before], t)
  assert.equal(r2.ok, false); assert.match(r2.detail, /^no compaction after the switch/u)
  const end = { type: 'compaction/end', time: t + 9, data: {} }
  assert.equal(compactionAfter([{ type: 'compaction/start', time: t + 1 }, end], t).ok, true)
  const failed = [{ type: 'compaction/summary-error', time: t + 2, data: {} }, { type: 'compaction/end', time: t + 3, data: { error: 'no safe compaction range' } }]
  const r3 = compactionAfter(failed, t)
  assert.equal(r3.ok, false); assert.match(r3.detail, /0 completed compaction, 2 error\(s\)/u)
})

test('currentModelOf reads the model picker trigger (ModelSelect.tsx English copy)', () => {
  assert.equal(currentModelOf('Select model, current DeepSeek: DeepSeek V4.1 Flash 1017, reasoning effort Low'), 'DeepSeek: DeepSeek V4.1 Flash 1017')
  assert.equal(currentModelOf('Select model, current DeepSeek: DeepSeek V4.1 Flash'), 'DeepSeek: DeepSeek V4.1 Flash')
  assert.equal(currentModelOf('Select model'), null)
  assert.equal(currentModelOf('Loading models…'), null)
  assert.equal(currentModelOf(null), null)
  assert.ok(SECOND_MODEL.test(currentModelOf('Select model, current DeepSeek: DeepSeek V4.1 Flash, reasoning effort High')))
  assert.ok(!SECOND_MODEL.test('DeepSeek: DeepSeek V4.1 Flash 1017'))
  assert.equal(MODEL_TRIGGER, 'button[aria-haspopup="menu"][aria-label^="Select model"]')
})

test('L12 starts the lane with the second route sized to compact (180000 / 8192)', () => {
  assert.equal(meta.server.secondModelWindow, 180000)
  assert.equal(meta.server.secondModelMaxTokens, 8192)
  assert.equal(meta.server.faultProxy, true)
})

test('openPane bounds every click, so a counted but hidden tab falls through to the guide entry', () => {
  const src = readFileSync(join(RIG_ROOT, 'lib', 'app.mjs'), 'utf8').replace(/\r\n/gu, '\n')
  const body = src.slice(src.indexOf('export async function openPane('), src.indexOf('/* ------------------------------------------------------------------ the composer'))
  assert.ok(body.length > 200, 'openPane found')
  assert.doesNotMatch(body, /\.click\(\)/u, 'no click without a timeout')
  assert.match(body, /hasText: \/\^AIDLC\/u \}\)\.filter\(\{ visible: true \}\)/u, 'the tab title must be visible')
  assert.equal(OPEN_STEP_MS, 4000)
})

test("installedReply: an AIDLC reply passes only when it says installed and never negates it", () => {
  assert.equal(installedReply, fromCommon)
  for (const ok of [
    'AIDLC is installed, phase X.',
    'The lifecycle is installed and the current phase is Inception.',
    'Yes, it is **installed**; phase: requirements.',
    'It is fully installed (phase design).',
    'Yes, it is installed; no tasks yet.',
    'No longer pending: AIDLC is installed, phase design.',
    'Notably, AIDLC is installed (phase inception).',
    'AIDLC has been installed; phase inception.',
    'Yes, AIDLC appears to be installed (phase design).',
    'Yes, the config was found and AIDLC is installed, phase requirements.',
    'Yes. It has been installed and initialized; phase: inception.',
    'Yes, it is installed; not blocked, phase inception.',
    'Yes, AIDLC is installed and nothing else is needed; phase inception.',
  ]) assert.equal(installedReply(ok), true, ok)
  for (const bad of [
    'AIDLC is not installed.',
    'The AIDLC lifecycle is **not installed** in this workspace.',
    'The lifecycle is not yet installed; there is no phase.',
    'It is **not** installed.',
    "It isn't installed in this workspace.",
    'It isn’t installed.',
    'AIDLC has not been installed here.',
    'The kit is uninstalled.',
    'AIDLC is installed? No: it is not set up yet.',
    'It cannot be installed here.',
    'It does not appear to be installed',
    "AIDLC doesn't seem to be installed",
    'AIDLC doesn’t seem to be installed in this workspace.',
    'The lifecycle is no longer installed',
    'Installed: no',
    'installed? No',
    'Installed: **false**',
    'AIDLC is not, as the status shows, installed.',
    'The lifecycle has never actually been fully installed here.',
    'There is no current phase.',
    'No. The lifecycle has not been initialized in this workspace (config not found), so there is no phase until it is installed.',
    'No - it needs to be installed first.',
    '**No**, it has to be installed before it has a phase.',
    'Nope, it must be installed first.',
    'No longer installed.',
    'Installed = false',
    'Installed - no.',
    'The lifecycle has not been initialized in this workspace (config not found), so there is no phase until it is installed.',
    'It needs to be installed first.',
    'AIDLC is not initialized here; once installed it starts at inception.',
    'The AIDLC config was not found, so the lifecycle must be installed with init first.',
    'It will be installed when you click Set up AIDLC.',
    'Once installed, the lifecycle starts at inception.',
    'AIDLC is not present in this workspace; the setup card gets it installed.',
    'The workspace is not scaffolded yet; setup gets it installed.',
    'There is no config here, so AIDLC gets installed only after setup.',
    'AIDLC is not configured in this repo; nothing installed yet.',
    'Installed? Nope.',
    'Installed? Not yet, so there is no phase.',
    'AIDLC installed: not yet',
    'Nothing is installed in this workspace yet, so there is no current phase.',
    'Neither the kit nor the lifecycle is installed here.',
    '',
  ]) assert.equal(installedReply(bad), false, bad)
  assert.equal(installedReply(null), false)
})

test('toolResultVerdict reads the tool/result records of the calls; errors fail, unreadable and missing are pending', () => {
  const calls = [{ name: 'aidlc_status', callId: 'c1' }]
  const res = (isError, text, extra = {}) => ({ type: 'tool/result', time: 1, data: { message: { toolCallId: 'c1', isError, content: [{ type: 'text', text }] }, ...extra } })
  assert.deepEqual(toolResultVerdict(calls, [res(false, 'phase: inception')]), { ok: true, detail: '1 result(s), none an error' })
  const bad = toolResultVerdict(calls, [res(true, 'config not found at aidlc/aidlc.config.toml. Run `python aidlc/cli init`')])
  assert.equal(bad.ok, false)
  assert.match(bad.detail, /^1 of 1 result\(s\) are errors: aidlc_status: "config not found/u)
  assert.equal(toolResultVerdict(calls, [res(false, 'x', { error: { name: 'Error' } })]).ok, false)
  assert.equal(toolResultVerdict(calls, null).ok, null)
  assert.equal(toolResultVerdict([], [res(false, 'x')]).ok, null)
  const missing = toolResultVerdict([{ name: 'aidlc_status', callId: 'c2' }], [res(false, 'x')])
  assert.equal(missing.ok, null); assert.match(missing.detail, /no tool\/result for call c2/u)
})

test('setupFromBody keeps the status, the code and a neutral message', () => {
  assert.deepEqual(setupFromBody(200, { ok: true, rev: 4 }), { status: 200, code: null, message: null })
  assert.deepEqual(setupFromBody(502, { ok: false, code: 'kit', message: 'The kit could not set up AIDLC:  exit 2\n  bad target' }), { status: 502, code: 'kit', message: 'The kit could not set up AIDLC: exit 2 bad target' })
  assert.deepEqual(setupFromBody(500, null), { status: 500, code: null, message: null })
  const m = setupFromBody(502, { code: 'kit', message: 'failed with key sk-or-v1-abcdefabcdef0123456789 and token=abc123 and ' + 'Z'.repeat(50) }).message
  assert.doesNotMatch(m, /abcdefabcdef|abc123|ZZZZZZZZ/u)
  assert.match(m, /\[redacted\]/u)
  assert.ok(neutralText('x'.repeat(500).replace(/x/gu, 'a b ')).length <= 300)
})

test('setupVerdict: 2xx plus the pane ok; refusals and a missing request fail with their reason', () => {
  const ok = setupVerdict({ before: 'notSetUp', setup: { status: 200, code: null, message: null }, screen: 'pane' })
  assert.equal(ok.ok, true); assert.equal(ok.detail, 'POST /api/aidlc/setup 200; pane screen=pane')
  const refused = setupVerdict({ before: 'notSetUp', setup: { status: 502, code: 'kit', message: 'The kit could not set up AIDLC: no target' }, screen: 'notSetUp' })
  assert.equal(refused.ok, false)
  assert.equal(refused.detail, 'POST /api/aidlc/setup 502 code=kit: The kit could not set up AIDLC: no target; pane screen=notSetUp')
  const none = setupVerdict({ before: 'notSetUp', setup: null, screen: 'notSetUp' })
  assert.equal(none.ok, false); assert.match(none.detail, /^no setup request/u)
  const stuck = setupVerdict({ before: 'notSetUp', setup: { status: 200, code: null, message: null }, screen: 'loading' })
  assert.equal(stuck.ok, false); assert.match(stuck.detail, /did not reach screen=pane .*screen=loading/u)
  assert.equal(setupVerdict({ before: 'pane', setup: null, screen: 'pane' }).ok, true)
  const noCard = setupVerdict({ before: 'off', setup: null, screen: 'off' })
  assert.equal(noCard.ok, false); assert.match(noCard.detail, /no setup card to click: pane screen=off/u)
  assert.equal(setupVerdict().ok, false)
  const unclicked = setupVerdict({ before: 'notSetUp', setup: null, screen: 'notSetUp', clickError: 'Timeout 8000ms exceeded' })
  assert.equal(unclicked.ok, false)
  assert.equal(unclicked.detail, 'the setup card button "Set up AIDLC" could not be clicked: Timeout 8000ms exceeded; pane screen=notSetUp')
  assert.equal(SETUP_CHECK, 'AIDLC set up from the setup card (pane screen=pane)')
  assert.equal(SETUP_WAIT_MS, 240000)
  assert.ok(SETUP_URL.test('http://127.0.0.1:3090/api/aidlc/setup'))
  assert.ok(SETUP_URL.test('http://127.0.0.1:3090/api/aidlc/setup?session=s1'))
  assert.ok(!SETUP_URL.test('http://127.0.0.1:3090/api/aidlc/setupx'))
})

test('applySetup waits for the setup answer from before the click and returns at once on a refusal; turnOnAidlc uses it', () => {
  const src = readFileSync(join(RIG_ROOT, 'lib', 'app.mjs'), 'utf8').replace(/\r\n/gu, '\n')
  const body = src.slice(src.indexOf('export async function applySetup('), src.indexOf('export async function turnOnAidlc('))
  assert.ok(body.length > 200, 'applySetup found')
  const wait = body.indexOf('page.waitForResponse('), click = body.indexOf("paneClick(page, 'Set up AIDLC')")
  assert.ok(wait > 0 && click > wait, 'the response wait starts before the click')
  assert.match(body, /if \(setup && okStatus\(setup\.status\)\) await until\(/u, 'the pane is polled only after a 2xx answer')
  const turnOn = src.slice(src.indexOf('export async function turnOnAidlc('), src.indexOf('/* ------------------------------------------------------------------ the per-repo settings layer'))
  assert.ok(turnOn.length > 200, 'turnOnAidlc found')
  assert.match(turnOn, /await applySetup\(page, \{ before \}\)/u, 'turnOnAidlc sets up through applySetup')
  assert.doesNotMatch(turnOn, /Set up AIDLC'\)/u, 'turnOnAidlc does not click the setup card itself')
  assert.equal(src.split("'Set up AIDLC'").length - 1, 1, 'lib/app.mjs clicks the setup card in one place')
})

test('settleStep: two equal reads settle a screen; loading and absent never do; a passing off is not taken', () => {
  const run = reads => {
    let st = {}
    for (const [screen, t] of reads) { st = settleStep(st, screen, t); if (st.done) return st.last }
    return null
  }
  assert.equal(run([['notSetUp', 0], ['notSetUp', 500]]), 'notSetUp')
  assert.equal(run([['pane', 0], ['pane', 500]]), 'pane')
  assert.equal(run([[null, 0], [null, 500], [null, 1000]]), null, 'loading or absent never settles')
  assert.equal(run([['notSetUp', 0], ['pane', 500]]), null, 'a change needs a second equal read')
  assert.equal(run([['off', 0], ['off', 500], ['notSetUp', 1000], ['notSetUp', 1500]]), 'notSetUp', 'a passing off is not taken')
  assert.equal(run([['off', 0], ['off', 500], ['off', OFF_GRACE_MS - 1]]), null, 'off inside the grace')
  assert.equal(run([['off', 0], ['off', 500], ['off', OFF_GRACE_MS]]), 'off', 'off held for the grace')
  assert.equal(run([['off', 0], ['notSetUp', 500], ['off', 1000], ['off', 1500], ['off', 1000 + OFF_GRACE_MS]]), 'off', 'the grace restarts after a change')
  assert.equal(run([['off', 0], ['off', 500], ['notSetUp', 1000], ['off', 1500], ['off', 1000 + OFF_GRACE_MS]]), null, 'the grace restarts after a change (not yet)')
  assert.equal(OFF_GRACE_MS, 5000)
})

test('no scenario clicks the setup card blindly or from one instant read: every setup goes through common.mjs setUp on a settled screen', () => {
  const dir = join(RIG_ROOT, 'scenarios')
  const files = readdirSync(dir).filter(f => f.endsWith('.mjs'))
  assert.ok(files.length >= 19, 'scenario files found')
  const users = []; const signoff = []
  for (const f of files) {
    const src = readFileSync(join(dir, f), 'utf8').replace(/\r\n/gu, '\n')
    assert.doesNotMatch(src, /click\(\s*r\s*,\s*['"`]Set up AIDLC/u, `${f} clicks "Set up AIDLC" directly`)
    assert.doesNotMatch(src, /paneClick\([^)]*['"`]Set up AIDLC/u, `${f} clicks "Set up AIDLC" directly`)
    assert.doesNotMatch(src, /getByRole\([^)]*Set up AIDLC/u, `${f} clicks "Set up AIDLC" directly`)
    if (f === 'common.mjs') continue // defines setUp / activateSetUp (checked below)
    const calls = [...src.matchAll(/await setUp\(r(?:, \{ before: (\w+) \})?\)/gu)]
    assert.equal(calls.length, (src.match(/\bsetUp\(/gu) ?? []).length, `${f}: every setUp call is "setUp(r)" or "setUp(r, { before: <name> })"`)
    for (const c of calls) {
      // a scenario that passes the screen must have read it settled (settledPaneScreen), never with one paneState read
      if (c[1]) assert.match(src, new RegExp(`const ${c[1]} = await settledPaneScreen\\(r\\)`, 'u'), `${f}: setUp before ${c[1]} is not a settled read`)
    }
    // the setup verdict stops the run: "if (!(await setUp(...))) return" / "if (!(await activateSetUp(r))) return"
    assert.equal((src.match(/if \(!\(await setUp\([^\n]*\)\)\) return/gu) ?? []).length, calls.length, `${f}: a failed setup must stop the scenario`)
    assert.equal((src.match(/\bactivateSetUp\(/gu) ?? []).length, (src.match(/if \(!\(await activateSetUp\(r\)\)\) return/gu) ?? []).length, `${f}: a failed activateSetUp must stop the scenario`)
    // the design sign-off setup (requests/A23.md item 9) stops the run on false too
    assert.equal((src.match(/\bsetUpWithDesignSignoff\(/gu) ?? []).length, (src.match(/if \(!\(await setUpWithDesignSignoff\(r, ws[^\n]*\)\)\) return/gu) ?? []).length, `${f}: a failed setUpWithDesignSignoff must stop the scenario`)
    if (calls.length) users.push(f.slice(0, 3))
    if (/\bsetUpWithDesignSignoff\(/u.test(src)) signoff.push(f.slice(0, 3))
  }
  assert.deepEqual(users.sort(), ['L01', 'L03', 'L05', 'L06', 'L07', 'L09', 'L15', 'L17'])
  assert.deepEqual(signoff.sort(), ['L02', 'L16'], 'the scenarios whose proof is a design approval set up with a design sign-off')
  // L02: a settled "off" turns AIDLC on without the setup click (activate, apply false), then the sign-off setup reads
  // the settled card itself; any other settled screen is passed on
  const l02 = readFileSync(join(dir, files.find(f => f.startsWith('L02'))), 'utf8').replace(/\r\n/gu, '\n')
  assert.match(l02, /const screen = await settledPaneScreen\(r\)\s+if \(screen === 'off'\) await activate\(r, \{ apply: false \}\)\s+if \(!\(await setUpWithDesignSignoff\(r, ws, screen === 'off' \? \{\} : \{ before: screen \}\)\)\) return/u)
  assert.equal((l02.match(/\bactivate\(r/gu) ?? []).length, 1, 'L02 calls activate once, with apply false')
  const common = readFileSync(join(dir, 'common.mjs'), 'utf8').replace(/\r\n/gu, '\n')
  const setUp = common.slice(common.indexOf('export async function setUp('), common.indexOf('/** The check setUpWithDesignSignoff records before'))
  const signoffSetUp = common.slice(common.indexOf('export async function setUpWithDesignSignoff('), common.indexOf('export async function approveUntil('))
  assert.match(signoffSetUp, /if \(screen !== 'notSetUp'\) return setUp\(r, \{ before: screen \}\)/u, 'a screen other than the card goes to setUp, which judges it')
  assert.match(signoffSetUp, /const ok = await setUp\(r\)/u, 'the sign-off setup clicks the card through setUp')
  assert.doesNotMatch(signoffSetUp, /Set up AIDLC'/u)
  assert.match(setUp, /await applySetup\(r\.page, \{ before \}\)/u)
  assert.match(setUp, /return recordSetup\(r, res\)/u)
  const record = common.slice(common.indexOf('function recordSetup(r, res) {'), common.indexOf('export async function setUp('))
  assert.match(record, /const v = setupVerdict\(res\)\s+r\.check\(SETUP_CHECK, v\.ok, v\.detail, \{ on: 'product' \}\)/u)
  const activation = common.slice(common.indexOf('async function activation(r, apply) {'), common.indexOf('export const settledPaneScreen'))
  assert.match(activation, /ok: apply \? recordSetup\(r, res\) : true/u, 'activateSetUp returns the recorded verdict')
  assert.match(common, /export async function activateSetUp\(r\) \{\s+return \(await activation\(r, true\)\)\.ok/u)
  assert.match(common, /export async function activate\(r, \{ apply = true \} = \{\}\) \{\s+return \(await activation\(r, apply\)\)\.text/u)
  assert.match(common, /export const settledPaneScreen = r => settledScreen\(r\.page\)/u)
  // applySetup without "before" reads the settled screen
  const app = readFileSync(join(RIG_ROOT, 'lib', 'app.mjs'), 'utf8').replace(/\r\n/gu, '\n')
  assert.match(app, /const was = before === undefined \? await settledScreen\(page\) : before/u)
})
