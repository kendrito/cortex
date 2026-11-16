// Round lw-L5-1 (2026-11-15): the fix list of live run L5 w1 (cortex-next/build/reports/L5-aw1.md).
// Scenario: the campaign design is read from the campaign folder (a search for "design" met the kit file
// aidlc/cli/verifiers/design_approval.py), the strip size is checked against the design scope, the approval click is
// judged within 30 s, the run is capped at 60 minutes, and a campaign that does not finish is sorted by evidence into
// product (units the engine parked before any role agent worked on them) or model (Flash 1017 worked and failed, or
// was still working). Rig: the lanes.json workspaces folder wins over an old lane state file, the dark icon is an app
// path, "0 of 0" is matched as whole text, and --evidence writes a run's pictures where the judges read them.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RIG_ROOT, insideTree, laneConfig, laneTable } from '../lib/lane.mjs'
import { APP_PATHS, BANNED, bannedHits, checksFn } from '../lib/probes.mjs'
import { ScenarioRun, evidenceDir, evidenceName, runCapMinutes } from '../lib/scenario.mjs'
import {
  ABSENT_MS, AGENTS_TITLE, APPROVAL_CLOSE_MS, ROWS_STALL_MS, absentVerdict, finishWaitStep, unitRows, COULD_NOT_START, DESIGN_APPROVAL_TITLE, FINISH_RESERVE_MS, PROVIDER_TITLE, STALL_MS, approvalVerdict, campaignDir, designApprovalUp, designFacts,
  finishVerdict, isAgentTag, junitFacts, linesAgree, meta, parkedUnits, parkedUnstarted, sizeIn, stripVerdict,
} from '../scenarios/L05-cpp-to-rust.mjs'

const src = rel => readFileSync(join(RIG_ROOT, rel), 'utf8').replace(/\r\n/gu, '\n')
const norm = p => p.replace(/\\/gu, '/').toLowerCase()

/** The design of L5 w1 (camp-62b315a19b8f), shortened. */
const DESIGN = [
  '# Campaign design: C++ to Rust', '', '## Scope', '',
  '1,301 lines in 3 files: 112 function-level definitions planned as 14 units in 1 module over 1 wave.', '',
  'Index: Parser (tree-sitter) (tier 2).', '', '## Behaviour policy', '', 'Exact: the translation keeps the original behaviour bug for bug.', '',
  '## Network', '', 'Builds and tests run with cargo. It may contact these hosts: index.crates.io, static.crates.io.', '',
].join('\n')
const CLOSED = { path: '/api/aidlc/approve', status: 409, ok: false, code: 'closed', message: 'This approval is no longer open.' }
const OK = { path: '/api/aidlc/approve', status: 200, ok: true, code: null, message: null }
const SCHEMA_NOTE = 'Needs a person or a stronger model: Test author could not start: unsupported JSON schema: schema.properties.pairs.minimum is not a supported keyword'
const line = (unit, from, to, extra = {}) => JSON.stringify({ ts: '2026-11-15T09:47:36.040Z', unit, from, to, actor: 'engine', attempt: 0, note: '', evidenceRef: null, ...extra })

/* ------------------------------------------------------------------ rig library */

test('the lanes.json workspaces folder wins over the lane state file (L5 w1: an old lane.json put the workspace in the rig)', () => {
  const t = laneTable()
  const old = { port: 3091, home: 'lanes/2/home', workspaces: 'lanes/2/workspaces' }   // what an older start.ps1 left in lanes/2/logs/lane.json
  const c = laneConfig(2, {}, old)
  assert.equal(norm(c.workspaces), norm(join(t.workspaces, 'lane2', 'workspaces')))
  assert.equal(insideTree(c.workspaces, RIG_ROOT), false)
  assert.equal(insideTree(c.workspaces, t.cortex), false)
  assert.equal(c.port, 3091, 'port and home still come from the state file')
  assert.equal(norm(laneConfig(2, { workspaces: 'C:/tmp/ws2' }, old).workspaces), 'c:/tmp/ws2', 'an explicit override still wins')
  // a table without the key (an older rig): the state file, then the lane root
  const bare = { ...t, workspaces: undefined }
  assert.equal(norm(laneConfig(2, {}, { workspaces: 'C:/tmp/state-ws' }, bare).workspaces), 'c:/tmp/state-ws')
  assert.equal(laneConfig(2, {}, null, bare).workspaces, join(RIG_ROOT, 'lanes', '2', 'workspaces'))
})

test('insideTree, and a scenario refuses a workspace inside the rig or the Cortex checkout', () => {
  assert.equal(insideTree('C:\\a\\B\\c', 'c:/a/b'), true)
  assert.equal(insideTree('c:/a/b/', 'C:\\a\\b'), true, 'the folder itself')
  assert.equal(insideTree('C:/a/bc', 'c:/a/b'), false, 'a sibling whose name starts the same')
  assert.equal(insideTree(join(RIG_ROOT, 'lanes', '2', 'workspaces', 'l5-json11'), RIG_ROOT), true)
  const cfg = laneConfig(4)
  const inRig = new ScenarioRun({ id: 'LX' }, { ...cfg, workspaces: join(RIG_ROOT, 'lanes', '4', 'workspaces') })
  assert.throws(() => inRig.workspace('never-made'), /is inside the rig/u)
  const inCortex = new ScenarioRun({ id: 'LX' }, { ...cfg, workspaces: join(cfg.cortex, 'tmp-ws') })
  assert.throws(() => inCortex.workspace('never-made'), /is inside the Cortex checkout/u)
})

test('both app icons and the manifest are app paths of the network allowlist', () => {
  assert.ok(APP_PATHS.includes('/favicon-dark.svg') && APP_PATHS.includes('/favicon.svg') && APP_PATHS.includes('/manifest.webmanifest'))
  // every icon and manifest the web app ships at its root
  const shipped = readdirSync(join(laneTable().cortex, 'apps', 'web', 'public')).filter(f => /^favicon[\w-]*\.svg$|\.webmanifest$/u.test(f))
  assert.ok(shipped.length >= 2)
  for (const f of shipped) assert.ok(APP_PATHS.includes(`/${f}`), `/${f} is an app path`)
  assert.equal(APP_PATHS.includes('/'), false)
})

test('banned words match as whole text: "0 of 0" is banned, "0 of 0.6k lines" is another figure', () => {
  const w = ['0 of 0']
  assert.deepEqual(bannedHits('Campaign 0 of 0.6k lines', w), [], 'the campaign block of L5 w1')
  assert.deepEqual(bannedHits('0 of 0,6k', w), [])
  assert.deepEqual(bannedHits('0 of 05 units', w), [], 'a digit follows')
  assert.deepEqual(bannedHits('10 of 0', w), [], 'a number runs into it')
  assert.deepEqual(bannedHits('1.0 of 0', w), [])
  assert.deepEqual(bannedHits('0 of 0', w), w)
  assert.deepEqual(bannedHits('Verified 0 of 0 units', w), w)
  assert.deepEqual(bannedHits('Done: 0 of 0. Next step', w), w, 'a point that ends a sentence is not part of a number')
  assert.deepEqual(bannedHits('0 of 0.6k lines, 0 of 0 units', w), w, 'a later whole match still counts')
  assert.deepEqual(bannedHits('(0 of 0)', w), w)
  // words without a digit at an end match anywhere, as before
  assert.deepEqual(bannedHits('Building the Rebuild', ['Build', 'Translate ']), ['Build'])
  assert.deepEqual(bannedHits('nothing here', BANNED), [])
  // the page function carries the helper and uses it
  const page = checksFn.toString()
  assert.ok(page.includes(bannedHits.toString()))
  assert.ok(page.includes('(a, hscrollCandidate, hscrollOffenders, bannedHits)'))
})

test('--evidence: a run writes its pictures to <rig>/shots/<name>, never mixed into an earlier attempt', () => {
  assert.equal(evidenceName('L5-aw1'), 'L5-aw1')
  for (const bad of ['', '../x', 'a/b', 'a\\b', '.hidden', 'x.', 'a b', undefined, 7]) assert.equal(evidenceName(bad), null, String(bad))
  const root = join('C:', 'rig')
  assert.equal(evidenceDir('L5-aw1', 'L5-lane2-t', { root, holds: () => false }), join(root, 'shots', 'L5-aw1'))
  assert.equal(evidenceDir('L5-aw1', 'L5-lane2-t', { root, holds: () => true }), join(root, 'shots', 'L5-aw1', 'L5-lane2-t'), 'an earlier attempt keeps its files apart')
  const cfg = laneConfig(2)
  const named = new ScenarioRun({ id: 'L5' }, cfg, { evidence: 'L5-zz-unit-test' })
  assert.equal(named.shotsDir, join(RIG_ROOT, 'shots', 'L5-zz-unit-test'))
  const plain = new ScenarioRun({ id: 'L5' }, cfg)
  assert.equal(plain.evidence, null)
  assert.ok(plain.shotsDir.startsWith(join(cfg.shots, 'L5-lane2-')), 'without the flag: the lane folder, as before')
  assert.equal(new ScenarioRun({ id: 'L5' }, cfg, { evidence: '../x' }).evidence, null)
  const run = src('scenarios/run.mjs')
  assert.match(run, /const evidence = take\('evidence'\) \?\? process\.env\.RIG_EVIDENCE/u)
  assert.match(run, /lockWaitMs: waitMin \* 60000, evidence \}/u)
  assert.match(src('lib/scenario.mjs'), /new ScenarioRun\(mod\.meta, cfg, \{ server, quick, evidence \}\)/u)
})

/* ------------------------------------------------------------------ L5: the design, the strip, the approval */

test('L5 is capped at 120 minutes (L5-aw1: the real loop took about 62) and its finish wait fits the cap', () => {
  assert.equal(meta.maxMinutes, 120)
  assert.equal(runCapMinutes(meta, laneConfig(2)), 120)
  assert.ok(FINISH_RESERVE_MS >= 3 * 60000 && FINISH_RESERVE_MS < meta.maxMinutes * 60000)
  const l05 = src('scenarios/L05-cpp-to-rust.mjs')
  assert.doesNotMatch(l05, /timeout: 6 \* 3600000/u, 'no six hour wait is left')
  assert.match(l05, /const budget = Math\.max\(60000, meta\.maxMinutes \* 60000 - \(waitFrom - r\.t0\) - FINISH_RESERVE_MS\)/u)
  assert.match(l05, /\}, \{ timeout: budget, every: 15000 \}\)/u)
})

test('the design is read from the campaign folder, never from a file that only has "design" in its name', () => {
  const ws = mkdtempSync(join(tmpdir(), 'rig-l05-'))
  try {
    assert.equal(campaignDir(ws), null, 'no campaign yet')
    // the kit file the old search returned
    mkdirSync(join(ws, 'aidlc', 'cli', 'verifiers'), { recursive: true })
    writeFileSync(join(ws, 'aidlc', 'cli', 'verifiers', 'design_approval.py'), '# Network\n')
    assert.equal(campaignDir(ws), null)
    const camp = join(ws, '.cortex', 'aidlc', 'campaigns', 'camp-62b315a19b8f')
    mkdirSync(join(camp, 'junit'), { recursive: true })
    mkdirSync(join(ws, '.cortex', 'aidlc', 'campaigns', 'empty-folder'), { recursive: true })
    writeFileSync(join(camp, 'design.md'), DESIGN)
    assert.equal(campaignDir(ws), camp)
    assert.equal(junitFacts(camp), null, 'no JUnit file yet')
    writeFileSync(join(camp, 'junit', 'json11.xml'), '<?xml version="1.0"?>\n<testsuite name="json11" tests="14" failures="2" errors="0">\n</testsuite>\n')
    assert.deepEqual(junitFacts(camp), { file: join(camp, 'junit', 'json11.xml'), tests: 14, failures: 2, errors: 0 })
  } finally { rmSync(ws, { recursive: true, force: true }) }
  const l05 = src('scenarios/L05-cpp-to-rust.mjs')
  assert.doesNotMatch(l05, /findFile\(join\(ws, 'docs'\)|findFile\(join\(ws, 'aidlc'\)/u)
  assert.match(l05, /const design = camp \? join\(camp, 'design\.md'\) : null/u)
})

test('designFacts: the Network section and the size of the Scope section', () => {
  assert.deepEqual(designFacts(DESIGN), { network: true, scope: { lines: 1301, files: 3 } })
  assert.deepEqual(designFacts(DESIGN.replaceAll('\n', '\r\n')), { network: true, scope: { lines: 1301, files: 3 } })
  assert.equal(designFacts(DESIGN.replace('## Network', '## Networking plans')).network, false, 'the heading itself')
  assert.equal(designFacts(DESIGN.replace('## Network', 'Network')).network, false)
  assert.equal(designFacts('## Scope\n\nTo be written.\n\n## Other\n\n9 lines in 2 files\n').scope, null, 'a size outside the Scope section is not the scope')
  assert.deepEqual(designFacts(null), { network: false, scope: null })
  assert.deepEqual(sizeIn('Translation campaign detected: C++ to Rust, 48,210 lines in 312 files.'), { lines: 48210, files: 312 })
  assert.deepEqual(sizeIn('1 line in 1 file'), { lines: 1, files: 1 })
  assert.equal(sizeIn('606 lines to translate in 3 files'), null, 'the campaign block is another, labelled figure')
})

test('stripVerdict: never "0 lines in 0 files", and the size of the design scope', () => {
  const zero = stripVerdict('Translation campaign detected: C++ to Rust, 0 lines in 0 files.', DESIGN)
  assert.equal(zero.ok, false); assert.match(zero.detail, /a size of zero; the design scope is 1301 lines in 3 files/u)
  assert.equal(stripVerdict('Translation campaign detected: C++ to Rust, 0 lines in 0 files.', null).ok, false, 'zero fails with no design to compare')
  assert.equal(stripVerdict('Translation campaign detected: C++ to Rust, 1,301 lines in 3 files.', DESIGN).ok, true)
  assert.equal(stripVerdict('Translation campaign detected: C++ to Rust, 1,298 lines in 3 files.', DESIGN).ok, true, 'two counting rules for the same files')
  assert.equal(stripVerdict('Translation campaign detected: C++ to Rust, 606 lines in 3 files.', DESIGN).ok, false, 'another figure under the same label')
  assert.equal(stripVerdict('Translation campaign detected: C++ to Rust, 1,301 lines in 2 files.', DESIGN).ok, false)
  const none = stripVerdict('Translation campaign detected: C++ to Rust.', DESIGN)
  assert.equal(none.ok, false); assert.equal(none.pending, undefined); assert.match(none.detail, /no size, although the design scope is/u)
  assert.equal(stripVerdict(null, DESIGN).ok, false)
  const noDesign = stripVerdict('Translation campaign detected: C++ to Rust, 1,301 lines in 3 files.', null)
  assert.equal(noDesign.pending, true, 'nothing to compare with is pending, never passed')
  assert.equal(linesAgree(1301, 1240), true); assert.equal(linesAgree(1301, 1200), false); assert.equal(linesAgree(10, 12), true); assert.equal(linesAgree(10, 13), false)
})

test('approvalVerdict: a refusal or a card that stays fails at once, hinted product in the scenario', () => {
  // L5 w1: 409 closed, the card stayed
  const w1 = approvalVerdict({ answers: [CLOSED], closed: false, approved: false })
  assert.equal(w1.ok, false)
  assert.match(w1.detail, /answered 409 closed; the approval card was still up after 30 s; campaign\.json design\.approved=false; refused: This approval is no longer open\./u)
  assert.equal(approvalVerdict({ answers: [OK], closed: true, approved: true }).ok, true)
  assert.equal(approvalVerdict({ answers: [OK], closed: false }).ok, false, 'accepted by the host but the card stays')
  assert.equal(approvalVerdict({ answers: [CLOSED], closed: true }).ok, false, 'a refusal fails even when the card went')
  assert.equal(approvalVerdict({ answers: [CLOSED, OK], closed: true }).ok, false, 'no 4xx on the approve route at all')
  assert.equal(approvalVerdict({ answers: [{ path: '/api/aidlc/setup', status: 409, ok: false }, OK], closed: true }).ok, true, 'only the approve route counts')
  assert.equal(approvalVerdict({ answers: [], closed: true }).ok, true)
  assert.equal(APPROVAL_CLOSE_MS, 30000)
  const l05 = src('scenarios/L05-cpp-to-rust.mjs')
  assert.match(l05, /r\.check\('"Approve design" is accepted[^\n]*av\.ok, av\.detail, \{ on: 'product' \}\)\n  if \(!av\.ok\) \{[^\n]*return \}/u, 'the run ends at a failed approval')
  assert.match(l05, /\{ timeout: APPROVAL_CLOSE_MS, every: 1000 \}/u)
})

test('designApprovalUp: the card is judged, not the button label (the pane relabels the button "Approving" while the card is up)', () => {
  // r2: after a 2xx answer the button reads "Approving" for up to 10 s; the old label test read that as closed
  assert.equal(designApprovalUp({ kind: 'approval', buttons: ['Approving', 'Request changes'] }), true, 'still up while the click is in flight')
  assert.equal(designApprovalUp({ kind: 'approval', buttons: ['Approve design', 'Request changes'] }), true)
  assert.equal(designApprovalUp({ kind: 'approval', text: `${DESIGN_APPROVAL_TITLE} Translation starts once you approve`, buttons: ['Approving'] }), true)
  assert.equal(designApprovalUp({ kind: 'working' }), false, 'closed')
  assert.equal(designApprovalUp({ kind: 'working', text: DESIGN_APPROVAL_TITLE }), false)
  assert.equal(designApprovalUp({ kind: 'approval', text: 'Unit json11::dump is ready for your review', buttons: ['Approve'] }), false, 'another approval is not the design approval')
  assert.equal(designApprovalUp(null), false); assert.equal(designApprovalUp(undefined), false)
  // so "the host said yes but the card stays" can be seen live
  assert.equal(approvalVerdict({ answers: [OK], closed: !designApprovalUp({ kind: 'approval', buttons: ['Approving', 'Request changes'] }) }).ok, false)
  const l05 = src('scenarios/L05-cpp-to-rust.mjs')
  assert.match(l05, /return s\.present && !designApprovalUp\(s\.now\) \? s : null \}, \{ timeout: APPROVAL_CLOSE_MS, every: 1000 \}/u)
  assert.doesNotMatch(l05, /buttons \?\? \[\]\)\.includes\('Approve design'\)/u, 'no label test is left')
})

/* ------------------------------------------------------------------ L5: a campaign that does not finish */

/** The unit records of L5 w1 as the campaign wrote them (camp-62b315a19b8f, 21 lines, copied from the kept workspace). */
const W1_UNITS = readFileSync(join(RIG_ROOT, 'test', 'fixtures', 'l5-w1-units.jsonl'), 'utf8')
const NO_PAIRS = 'Needs a person or a stronger model: Test author returned no golden pairs'
const TRANSLATOR_NOTE = 'Translator could not start: unsupported JSON schema: schema.properties.unsafe.minimum is not a supported keyword'

test('parkedUnits: the last transition of every unit, parked ones kept with their interruption notes', () => {
  const log = [
    line('json11::dump', 'captured', 'translating', { actor: 'engine:translate', attempt: 1 }),
    line('json11::dump', 'translating', 'captured', { attempt: 1, note: 'Interrupted: Translator returned no result' }),
    line('json11::dump', 'captured', 'translating', { actor: 'engine:translate', attempt: 3 }),
    line('json11::dump', 'translating', 'parked', { attempt: 3, note: 'three failed\n attempts' }),
    line('json11::parse', 'queued', 'parked', { note: SCHEMA_NOTE }),
    line('json11::equal', 'captured', 'translating', { actor: 'engine:translate', attempt: 1 }),
    line('json11::equal', 'translating', 'verified', { actor: 'agent-41', attempt: 1 }),
    line('json11::once', 'queued', 'parked'), line('json11::once', 'parked', 'queued', { actor: 'orchestrator' }),   // parked, then taken up again
    '{"unit":"json11::half', '',
  ].join('\n')
  const p = parkedUnits(log)
  assert.deepEqual(p.map(x => x.unit), ['json11::dump', 'json11::parse'])
  assert.equal(p[0].note, 'three failed attempts'); assert.equal(p[0].attempt, 3)
  assert.deepEqual(p[0].notes, ['Interrupted: Translator returned no result', 'three failed attempts'])
  assert.deepEqual(p[1].notes, [SCHEMA_NOTE])
  assert.equal(parkedUnstarted(p[0]), false); assert.equal(parkedUnstarted(p[1]), true)
  assert.deepEqual(parkedUnits(null), [])
})

test('parkedUnstarted: only the engine wording "<Role> could not start:" in every note proves that no agent ran', () => {
  assert.match(SCHEMA_NOTE, COULD_NOT_START); assert.match(`Interrupted: ${TRANSLATOR_NOTE}`, COULD_NOT_START)
  assert.doesNotMatch(NO_PAIRS, COULD_NOT_START); assert.doesNotMatch('the test run could not start', COULD_NOT_START)
  const park = (from, attempt, notes) => ({ unit: 'u', from, actor: 'engine', attempt, note: notes.at(-1), notes })
  // from translating at attempt 3, and still never started (L5 w1 json11::(skeleton))
  assert.equal(parkedUnstarted(park('translating', 3, [`Interrupted: ${TRANSLATOR_NOTE}`, `Interrupted: ${TRANSLATOR_NOTE}`, `Needs a person or a stronger model: ${TRANSLATOR_NOTE}`])), true)
  // from the queue at attempt 0, and worked on: the Test author ran and failed (it works on queued units)
  assert.equal(parkedUnstarted(park('queued', 0, [NO_PAIRS])), false)
  assert.equal(parkedUnstarted(park('queued', 0, ['depends on a parked unit'])), false)
  assert.equal(parkedUnstarted(park('queued', 0, [''])), false, 'no reason recorded proves nothing')
  // one run that did start, then a start that failed: worked on
  assert.equal(parkedUnstarted(park('translating', 3, ['Interrupted: Translator returned no result', `Needs a person or a stronger model: ${TRANSLATOR_NOTE}`])), false)
  assert.equal(parkedUnstarted({ unit: 'u', note: SCHEMA_NOTE }), true, 'a record without notes is read by its park note')
  assert.equal(isAgentTag({ type: 'plugin:aidlc/agent', data: { op: 'tag', agentId: '7' } }), true)
  assert.equal(isAgentTag({ type: 'plugin:aidlc/agent', op: 'tag' }), true)
  assert.equal(isAgentTag({ type: 'plugin:aidlc/agent', data: { op: 'done' } }), false); assert.equal(isAgentTag(null), false)
})

test('finishVerdict replays L5 w1: 15 units parked and no role agent ever started is the product, never the model', () => {
  const parked = parkedUnits(W1_UNITS)
  assert.equal(W1_UNITS.trim().split('\n').length, 21)
  assert.equal(parked.length, 15)
  const skeleton = parked.find(p => p.unit === 'json11::(skeleton)')
  assert.deepEqual([skeleton.from, skeleton.attempt, skeleton.actor, skeleton.notes.length], ['translating', 3, 'engine', 3], 'queued -> captured -> translating three times, never started')
  assert.equal(parked.filter(p => p.from === 'queued' && p.attempt === 0).length, 14)
  assert.equal(parked.every(parkedUnstarted), true, 'all 15 never started')
  const totals = { queued: 0, captured: 0, in_progress: 0, verified: 0, integrated: 0, parked: 15, failed: 0, stale: 0 }
  const w1 = finishVerdict({ totals, parked, card: { kind: 'question', text: 'How should we unblock the port?' }, minutes: 7, agents: 0 })
  assert.equal(w1.on, 'product')
  assert.match(w1.detail, /^all 15 parked units were parked before any role agent could start; the Now card stayed "question" for 5 min/u)
  assert.match(w1.detail, /units: parked 15; 0 role agents started since the approval \(agent tags in the session log\)/u)
  assert.match(w1.detail, /15 of 15 parked units never had a role agent start: Needs a person or a stronger model: Translator could not start: unsupported JSON schema/u)
  assert.doesNotMatch(w1.detail, /parked after a role agent worked/u)
  // the notes alone decide it when the log was not counted or could not be read, and that is said
  assert.equal(finishVerdict({ totals, parked, minutes: 7 }).on, 'product')
  const blindLog = finishVerdict({ totals, parked, minutes: 7, agents: null })
  assert.equal(blindLog.on, 'product'); assert.match(blindLog.detail, /the session log could not be read, so how many role agents started is not known/u)
})

test('finishVerdict: units a role agent worked on and that were parked are the model, also when parked from the queue at attempt 0', () => {
  // the opposite of L5 w1: the Test author RAN on every queued unit and failed three times (same from, attempt and actor)
  const units = Array.from({ length: 14 }, (_, i) => line(`json11::u${i}`, 'queued', 'parked', { note: NO_PAIRS })).join('\n')
  const parked = parkedUnits(units)
  const m = finishVerdict({ totals: { parked: 14 }, parked, card: { kind: 'question', text: 'How should we unblock the port?' }, minutes: 30, agents: 42 })
  assert.equal(m.on, 'model')
  assert.match(m.detail, /42 role agents started since the approval/u)
  assert.match(m.detail, /14 of 14 parked after a role agent worked on them: Needs a person or a stronger model: Test author returned no golden pairs/u)
  assert.doesNotMatch(m.detail, /never had a role agent start/u)
  // a log that cannot be read is said, never guessed: the notes still say the model worked
  const unread = finishVerdict({ totals: { parked: 14 }, parked, minutes: 30, agents: null })
  assert.equal(unread.on, 'model'); assert.match(unread.detail, /the session log could not be read/u)
  // zero tagged agents with parked units: no model request of a role agent was made, whatever the notes say
  const none = finishVerdict({ totals: { parked: 14 }, parked, minutes: 30, agents: 0 })
  assert.equal(none.on, 'product')
  assert.match(none.detail, /^14 units are parked and no role agent started at all, whatever their notes say; /u)
  assert.match(none.detail, /0 role agents started since the approval/u)
  // mixed: both counts and one reason of each kind, hinted model for the judge
  const mixed = parkedUnits([
    line('a', 'translating', 'parked', { attempt: 3, note: 'differential test still fails' }),
    line('b', 'queued', 'parked', { note: SCHEMA_NOTE }),
    line('c', 'queued', 'parked', { note: SCHEMA_NOTE }),
  ].join('\n'))
  const mx = finishVerdict({ totals: { verified: 11, parked: 3 }, parked: mixed, card: { kind: 'problem', text: 'The evidence does not pass G-VAL yet' }, minutes: 41, agents: 1 })
  assert.equal(mx.on, 'model')
  assert.match(mx.detail, /1 role agent started since the approval/u)
  assert.match(mx.detail, /2 of 3 parked units never had a role agent start: Needs a person or a stronger model: Test author could not start: [^;]*; 1 of 3 parked after a role agent worked on them: differential test still fails$/u)
  // still working when the time ran out
  const slow = finishVerdict({ totals: { queued: 3, in_progress: 2, verified: 9 }, parked: [], card: null, minutes: 48.6 })
  assert.equal(slow.on, 'model')
  assert.equal(slow.detail, 'no finish card within 49 min; units: queued 3, in_progress 2, verified 9')
  assert.equal(finishVerdict({ totals: { queued: 14 }, parked: [], minutes: 48, agents: 0 }).on, 'model', 'nothing parked and no agent yet: the orchestrator had not got the units going')
  // nothing readable: the model hint, with that said
  const blind = finishVerdict({ totals: null, parked: [], card: null, minutes: 50 })
  assert.equal(blind.on, 'model'); assert.match(blind.detail, /summary\.json not readable/u)
  assert.equal(STALL_MS, 5 * 60000)
})

test('finishVerdict: a card that stalls the wait is sorted by the card itself (the engine raises problem cards, not the model)', () => {
  const totals = { queued: 4, verified: 10 }
  const at = card => finishVerdict({ totals, parked: [], card, minutes: 12, agents: 10 })
  // the provider is failing: the machine's side
  const env = at({ kind: 'problem', text: `${PROVIDER_TITLE} No new unit starts until it answers again` })
  assert.equal(env.on, 'env'); assert.match(env.detail, /^the engine stopped on a failing model provider/u); assert.match(env.detail, /the Now card stayed "problem" for 5 min/u)
  // no role agent can be started: the product
  const agents = at({ kind: 'problem', text: `${AGENTS_TITLE} unsupported JSON schema` })
  assert.equal(agents.on, 'product'); assert.match(agents.detail, /^the engine could not start its role agents/u)
  // the design approval card is still up (or came back): the product
  const appr = at({ kind: 'approval', text: `${DESIGN_APPROVAL_TITLE} Translation starts once you approve` })
  assert.equal(appr.on, 'product'); assert.match(appr.detail, /^the design approval card is still up after an accepted approval/u)
  // a question the model raised: the model, with the card text
  const q = at({ kind: 'question', text: 'Which crate should carry the parser?' })
  assert.equal(q.on, 'model'); assert.match(q.detail, /^the Now card stayed "question" for 5 min with nobody to answer it \(Which crate should carry the parser\?\)/u)
  // every other card stays model: another problem card, another approval
  assert.equal(at({ kind: 'problem', text: 'The evidence does not pass G-VAL yet' }).on, 'model')
  assert.equal(at({ kind: 'approval', text: 'Unit json11::dump is ready for your review' }).on, 'model')
  // ... unless the unit evidence says product
  assert.equal(finishVerdict({ totals: { parked: 15 }, parked: parkedUnits(W1_UNITS), card: { kind: 'problem', text: 'Units cannot be translated' }, minutes: 7, agents: 0 }).on, 'product')
  // the provider card wins over parked units: nothing is parked for a provider failure, and it is what stops the run now
  assert.equal(finishVerdict({ totals: { parked: 15 }, parked: parkedUnits(W1_UNITS), card: { kind: 'problem', text: PROVIDER_TITLE }, minutes: 7, agents: 0 }).on, 'env')
  // the scenario counts the agent tags since the approval click, takes the hint from the evidence and does not judge
  // the consequences a second time
  const l05 = src('scenarios/L05-cpp-to-rust.mjs')
  assert.match(l05, /const approveAt = Date\.now\(\)\n  await click\(r, 'Approve design'\)/u)
  assert.match(l05, /const tags = await aidlcRecords\(r, 'agent', \{ since: approveAt, sid: sid \?\? undefined \}\)\.catch\(\(\) => null\)\n    const agents = Array\.isArray\(tags\) \? tags\.filter\(isAgentTag\)\.length : null/u)
  assert.match(l05, /minutes: \(Date\.now\(\) - waitFrom\) \/ 60000, agents, stallMinutes, absent \}\)/u)
  assert.match(l05, /r\.check\(FINISH, false, fv\.detail, \{ on: fv\.on \}\)/u)
  assert.match(l05, /for \(const name of \[JUNIT, VERIFIED\]\) r\.pending\(name, 'not reached: the campaign did not finish', \{ on: finishOn \}\)/u)
})

test('finishVerdict: a host-refused start (the agents card, nothing parked, no agent tagged) is the product', () => {
  // engine.ts startActivation: CampaignStop("agents", startRefusedText(...)); no unit is parked on this path
  const card = { kind: 'problem', text: `${AGENTS_TITLE} Cortex could not start the translator (invalid_request): unsupported JSON schema. No model was asked and no unit was translated, attempted or parked. Check again once Cortex is updated.` }
  for (const agents of [0, null, undefined]) {
    const v = finishVerdict({ totals: { queued: 15 }, parked: [], card, minutes: 6, agents })
    assert.equal(v.on, 'product', `agents ${agents}`)
    assert.match(v.detail, /^the engine could not start its role agents/u)
    assert.match(v.detail, /Cortex could not start the translator/u)
  }
})

test('the card titles and the "could not start" wording are the ones the campaign host writes', t => {
  const host = join(laneConfig(1).cortex, 'integrations', 'aidlc', 'src', 'host', 'campaign')
  if (!existsSync(join(host, 'now.ts')) || !existsSync(join(host, 'engine.ts'))) { t.skip('the Cortex checkout is not beside the rig'); return }
  const now = readFileSync(join(host, 'now.ts'), 'utf8'), engine = readFileSync(join(host, 'engine.ts'), 'utf8')
  for (const title of [DESIGN_APPROVAL_TITLE, PROVIDER_TITLE, AGENTS_TITLE]) assert.ok(now.includes(`'${title}'`), title)
  // a start the provider refused keeps the `<Role> could not start:` wording (ProviderFailure: retried, then the
  // provider card); a start the HOST refused stops the campaign with the agents card and parks nothing
  assert.ok(engine.includes('throw new ProviderFailure(`${info.display} could not start: ${message}`)'))
  assert.ok(engine.includes("throw new CampaignStop('agents', startRefusedText(info.display, code, message))"))
  assert.match(engine, /return clip\(`Cortex could not start the \$\{display\.toLowerCase\(\)\}/u)
  assert.match(engine, /op: 'tag', agentId,/u)
})

/* ------------------------------------------------------------------ round lw-L5-1-r1 (L5-aw1): the finish wait */

test('L5-aw1 finish wait: no new unit row for 12 min ends it, a card stall and the finish card as before', () => {
  assert.equal(ROWS_STALL_MS, 12 * 60000); assert.equal(ABSENT_MS, 60000)
  assert.equal(unitRows('{"unit":"a"}\n\n{"unit":"b"}\n'), 2); assert.equal(unitRows(null), 0)
  const working = { present: true, now: { kind: 'working', text: '' } }
  const st = { idleSince: null, rows: 3, rowAt: 0, absentSince: null, reloaded: false }
  assert.equal(finishWaitStep(st, { ...working, rows: 3 }, 11 * 60000), null)
  assert.equal(finishWaitStep(st, { ...working, rows: 4 }, 11.5 * 60000), null, 'a new row restarts the clock')
  assert.equal(finishWaitStep(st, { ...working, rows: 4 }, 23 * 60000), null)
  assert.equal(finishWaitStep(st, { ...working, rows: 4 }, 23.5 * 60000), 'stall')
  assert.equal(finishWaitStep(st, { present: true, now: { kind: 'done' }, rows: 4 }, 23.5 * 60000), 'done')
  const q = { idleSince: null, rows: 0, rowAt: 0, absentSince: null, reloaded: false }
  assert.equal(finishWaitStep(q, { present: true, now: { kind: 'question' }, rows: 0 }, 1000), null)
  assert.equal(finishWaitStep(q, { present: true, now: { kind: 'question' }, rows: 0 }, 1000 + STALL_MS), 'card')
  const v = finishVerdict({ totals: { queued: 2, verified: 12 }, parked: [], minutes: 40, agents: 30, stallMinutes: 12.2 })
  assert.equal(v.on, 'model'); assert.match(v.detail, /units\.jsonl got no new row for 12 min/u)
})

test('L5-aw1 finish wait: a pane gone for 60 s gets one reload, then the wait ends at once (env after a client rebuild, else product)', () => {
  const st = { idleSince: null, rows: 5, rowAt: 0, absentSince: null, reloaded: false }
  const gone = { present: false, rows: 5 }
  assert.equal(finishWaitStep(st, gone, 15000), null)
  assert.equal(finishWaitStep(st, gone, 60000), null)
  assert.equal(finishWaitStep(st, gone, 75000), 'reload')
  st.reloaded = true
  assert.equal(finishWaitStep(st, gone, 90000), 'absent', 'never 41 more minutes on a dead page')
  // the reload brought it back: the caller clears absentSince; a second loss ends the wait without another reload
  st.absentSince = null
  assert.equal(finishWaitStep(st, { present: true, now: { kind: 'working' }, rows: 5 }, 100000), null)
  assert.equal(finishWaitStep(st, gone, 110000), null)
  assert.equal(finishWaitStep(st, gone, 170000), 'absent')
  const load = Date.UTC(2026, 10, 15, 16, 38, 40)
  const env = absentVerdict({ timeOrigin: load, built: Date.UTC(2026, 10, 15, 16, 52, 40) })
  assert.equal(env.on, 'env'); assert.match(env.detail, /rebuilt under the run/u)
  assert.equal(absentVerdict({ timeOrigin: load, built: load - 180000 }).on, 'product')
  assert.equal(absentVerdict({ timeOrigin: null, built: load }).on, 'product')
  const fv = finishVerdict({ totals: { verified: 12 }, parked: [], minutes: 15, agents: null, absent: env })
  assert.equal(fv.on, 'env'); assert.match(fv.detail, /stayed absent after one page reload/u)
  const l05 = src('scenarios/L05-cpp-to-rust.mjs')
  assert.match(l05, /  await click\(r, .Approve design.\)\n  \/\/[^\n]*\n  const sid = await sessionId\(r\.page\)\.catch\(\(\) => null\)\n/u, 'the session id is read at the approval')
  assert.ok(l05.indexOf('reloaded once before the last picture') < l05.indexOf("r.shot(done ? '04-finished' : '04-not-finished')"), 'the last picture comes after the reload')
})
