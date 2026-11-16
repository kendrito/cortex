// Hand-off review round 1 (2026-11-15) of the host core: H1-02 (mode preview), H1-04 (entries not
// started), H1-05 (a controller that never answers), H1-08 (confirm sentences), H1-12 and H2-18 (run
// activity and counters kept, capped), H2-02 / H6-1 (waivers), H2-06 / H6-2 / H6-3 / H6-4 (what the
// model is told), H4-3 (prompt log refusal), H4-5 (repository above the workspace), H4-12 (file
// store), H6-13 (runner refusals), H6-15 / H6-16 (guide).
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { AidlcBody } from '../../src/contract/index.js'
import { confirmQuestions as hostQuestions, diffValues, presetValues } from '../../src/host/config.js'
import { guideText } from '../../src/host/guide.js'
import { humanCommandReason, WAIVER_REASON, waiversIn } from '../../src/host/guards.js'
import { fileStateStore, MAX_SESSIONS, memoryStateStore, readSaved } from '../../src/host/persist.js'
import type { SavedWorkspace } from '../../src/host/persist.js'
import { foldRunSummary, INITIAL_RUN_SUMMARY } from '../../src/host/projections.js'
import { RepositoryHold } from '../../src/host/repository-hold.js'
import { kitDownText, modelOutput, WAITING_FOR_PERSON } from '../../src/host/tools.js'
import { confirmQuestions as paneQuestions } from '../../src/pane/components/shell/settings.js'
import type { SettingsConfig } from '../../src/pane/components/shell/settings.js'
import { activeAgent, failed, flush, generalAnswer, ok, packageRoot, ROOT, setupHost, snapshot } from './helpers.js'
import type { HostSetup } from './helpers.js'

const allow = async (): Promise<unknown> => ({ kind: 'allow' })
const bodyOf = async (setup: HostSetup, agent: Parameters<typeof snapshot>[1]): Promise<AidlcBody> => {
  const answer = await snapshot(setup, agent)
  assert.ok(answer.full !== null)
  return answer.full
}
/** No text the model gets may hold a command only a person runs. */
const HUMAN_COMMANDS = /review approve|review init|init --human|finalize|run approve|run answer|! python/u
const recordedCheck = (): string => readFileSync(join(packageRoot(), 'test', 'fixtures', 'workspaces', 'recorded', 'kit', 'proj-check.json'), 'utf8')

// ---- H1-02 ---------------------------------------------------------------------------------------

test('H1-02: GET /api/aidlc/config?preview=<mode> answers the plan of the mode change from the dry run only', async () => {
  const setup = await setupHost({
    answer: (ws, call, signal) => call.kind === 'init'
      ? ok('init', 'DRY RUN: would install 2 kit files into aidlc/\n  add aidlc/agents/roles.md\n  add aidlc/agents/team.md\n')
      : generalAnswer(ws, call, signal),
  })
  const agent = await activeAgent(setup)
  await flush()
  setup.runner.calls.length = 0
  const preview = await setup.fake.get('/api/aidlc/config', { session: agent.id, preview: 'governance' })
  assert.equal(preview.status, 200, preview.text)
  const plan = preview.json as { mode?: string; profile?: string }
  assert.equal(plan.mode, 'governance')
  const kinds = setup.runner.calls.map(entry => entry.call)
  assert.equal(kinds.length, 1, 'one kit call')
  assert.deepEqual({ kind: kinds[0]!.kind, dryRun: (kinds[0] as { dryRun?: boolean }).dryRun, mode: (kinds[0] as { mode?: string }).mode }, { kind: 'init', dryRun: true, mode: 'governance' })
  // With workflows is refused before any kit call; an unknown mode too.
  setup.runner.calls.length = 0
  const refused = await setup.fake.get('/api/aidlc/config', { session: agent.id, preview: 'orchestrated' })
  assert.equal(refused.status, 409)
  assert.equal((refused.json as { code: string }).code, 'mode-unavailable')
  const unknown = await setup.fake.get('/api/aidlc/config', { session: agent.id, preview: 'everything' })
  assert.equal(unknown.status, 400)
  assert.deepEqual(setup.runner.calls, [], 'no kit call for a refused preview')
  // Without ?preview the route still answers the settings.
  const config = await setup.fake.get('/api/aidlc/config', { session: agent.id })
  assert.equal(config.status, 200)
  assert.ok((config.json as { values?: unknown }).values !== undefined)
})

// ---- H1-04 ---------------------------------------------------------------------------------------

test('H1-04: while the wave 8 entries have not started a POST answers 503 not-ready, the facts say so and the log names the missing services once', async () => {
  const setup = await setupHost()
  const agent = await activeAgent(setup)
  assert.equal(setup.runtime.hostFacts().entries, false)
  const early = await setup.fake.post('/api/aidlc/setup', { session: agent.id })
  assert.equal(early.status, 503)
  assert.equal((early.json as { code: string }).code, 'not-ready')
  // Every action path is mounted from the start (review R2-04): a click on Approve or on the core's
  // own "Retry the kit" while the run loop is down says so, instead of a 404 of Cortex.
  for (const path of ['/api/aidlc/approve', '/api/aidlc/request-changes', '/api/aidlc/run/resume', '/api/aidlc/kit/retry', '/api/aidlc/config', '/api/aidlc/campaign/stop']) {
    const answer = await setup.fake.post(path, { session: agent.id })
    assert.equal(answer.status, 503, path)
    assert.equal((answer.json as { code: string }).code, 'not-ready', path)
  }
  // A package whose handler leaves (the wave 8 child restarts) leaves the path mounted.
  const off = setup.runtime.registries.registerRoute('POST', '/api/aidlc/approve', () => setup.runtime.json(200, { ok: true }))
  assert.equal((await setup.fake.post('/api/aidlc/approve', { session: agent.id })).status, 200)
  off()
  assert.equal((await setup.fake.post('/api/aidlc/approve', { session: agent.id })).status, 503)
  setup.runtime.watchEntries(['goals', 'subagents', 'sandbox', 'sandboxPolicy'])
  setup.clock.advance(9_000)
  assert.equal(setup.fake.warnings.filter(line => line.includes('have not started')).length, 0)
  setup.clock.advance(2_000)
  const lines = setup.fake.warnings.filter(line => line.includes('have not started'))
  assert.equal(lines.length, 1)
  assert.match(lines[0]!, /Cortex does not provide goals, subagents, sandbox, sandboxPolicy/u)
  // Started: the facts say so and a POST nobody handles is a plain 405 again.
  await setup.runtime.startEntries({}, [])
  assert.equal(setup.runtime.hostFacts().entries, true)
  assert.equal((await setup.fake.post('/api/aidlc/setup', { session: agent.id })).status, 405)
  // Entries that started in time: nothing is logged.
  const fine = await setupHost()
  fine.runtime.watchEntries(['goals'])
  await fine.runtime.startEntries({}, [])
  fine.clock.advance(20_000)
  assert.equal(fine.fake.warnings.filter(line => line.includes('have not started')).length, 0)
})

// ---- H1-05 ---------------------------------------------------------------------------------------

test('H1-05: a session controller that never answers does not hang a pane read or the opening at start', async () => {
  const never = new Promise<never>(() => { /* never settles */ })
  let inspected = 0
  const sessions = { list: () => never, inspect: () => { inspected += 1; return never }, resolveAgent: () => never }
  const setup = await setupHost({ deps: { sessions } })
  let answered: { status: number } | null = null
  const read = setup.fake.get('/api/aidlc/snapshot', { session: 'stored-1' }).then(answer => { answered = answer })
  await flush()
  assert.equal(answered, null, 'still waiting inside the limit')
  setup.clock.advance(10_500)
  await read
  assert.equal(answered!.status, 404)
  assert.equal(inspected, 1)
  assert.ok(setup.fake.warnings.some(line => line.includes('could not read session stored-1')))
  // Not looked up again for 30 s (the pane polls).
  assert.equal((await setup.fake.get('/api/aidlc/snapshot', { session: 'stored-1' })).status, 404)
  assert.equal(inspected, 1)
  // The opening at start gives up after 60 s instead of staying pending.
  await setup.runtime.startEntries({}, [])
  await flush()
  assert.equal(setup.runtime.openOutcome, null)
  setup.clock.advance(61_000)
  await setup.runtime.openingSettled()
  assert.deepEqual(setup.runtime.openOutcome, { kind: 'opened', ids: [], failed: [], inspected: 0 })
  assert.ok(setup.fake.warnings.some(line => line.includes('did not answer within 60 s')))
})

// ---- H1-08 ---------------------------------------------------------------------------------------

test('H1-08: the confirm questions of the settings layer are the sentences of the host', () => {
  const more = { test_results: 'build/junit.xml', prompt_log: { enabled: true, versioned: false }, audit_since: '2026-01-01' }
  const balanced = presetValues('balanced', more)
  const light = presetValues('light', more)
  const strict = presetValues('strict', more)
  type Values = typeof balanced
  const cases: [Values, Values][] = [
    [balanced, light], [strict, { ...strict, human_required_gates: [] }], [strict, { ...strict, design_precondition: 'off' }],
    [balanced, { ...balanced, gates: { ...balanced.gates, validation: 'off' } }], [light, strict],
  ]
  for (const [from, to] of cases) {
    const config = { values: { ...from, profile: from.profile }, presetQuestions: {} } as unknown as SettingsConfig
    const pane = paneQuestions(config, { ...to, profile: from.profile } as unknown as Parameters<typeof paneQuestions>[1])
    const host = hostQuestions(diffValues(from, { ...to, profile: from.profile }))
    assert.deepEqual([...pane].sort(), [...host].sort())
  }
})

// ---- H1-12, H2-18 ---------------------------------------------------------------------------------

test('H1-12: the agents used and the token totals of a run are kept over two restarts', async () => {
  const store = memoryStateStore()
  const first = await setupHost({ deps: { store } })
  const a = await activeAgent(first)
  for (const id of ['w1', 'w2', 'w3']) await first.runtime.agentCreated(first.fake.makeAgent(id, { parentSession: 's1', origin: 'subagent' }), 'subagent')
  first.runtime.keepTokens('s1', { s1: 1_000, w1: 400, w2: 0 })
  first.runtime.keepTokens('s1', { s1: 900, w1: 500 })
  assert.deepEqual(first.runtime.keptTokens('s1'), { s1: 1_000, w1: 500 }, 'each agent at the highest total seen')
  await first.runtime.refresh(a.session)
  await flush()
  assert.equal((await bodyOf(first, a)).health.activity.agents, 3)
  first.clock.advance(5_000)
  await flush(40)
  first.runtime.dispose()
  await flush(40)
  const saved = readSaved([...store.files.values()][0])
  assert.deepEqual(saved?.activity?.s1, { agents: ['w1', 'w2', 'w3'], tokens: { s1: 1_000, w1: 500 } })
  // Second host start: no child is live, the count and the totals are still there.
  const second = await setupHost({ deps: { store } })
  const b = await activeAgent(second)
  await flush(40)
  assert.equal((await bodyOf(second, b)).health.activity.agents, 3)
  assert.deepEqual(second.runtime.keptTokens('s1'), { s1: 1_000, w1: 500 })
  await second.runtime.agentCreated(second.fake.makeAgent('w9', { parentSession: 's1', origin: 'subagent' }), 'subagent')
  second.clock.advance(5_000)
  await flush(40)
  second.runtime.dispose()
  await flush(40)
  // Third host start: the first run's agents and the one of the second.
  const third = await setupHost({ deps: { store } })
  const c = await activeAgent(third)
  await flush(40)
  assert.equal((await bodyOf(third, c)).health.activity.agents, 4)
  assert.deepEqual(third.runtime.keptTokens('s1'), { s1: 1_000, w1: 500 })
  third.runtime.dispose()
})

test('H2-18: a workspace keeps the newest 200 sessions, on a load and on a save', async () => {
  const guards: SavedWorkspace['guards'] = {}
  for (let i = 0; i < 260; i++) guards[`old-${String(i)}`] = { failOpen: 0, denied: i, lastDenial: null, unjudged: 0 }
  const read = readSaved({ v: 1, checks: {}, prints: {}, guards })
  assert.equal(Object.keys(read!.guards).length, MAX_SESSIONS)
  assert.ok(read!.guards['old-259'] !== undefined && read!.guards['old-59'] === undefined, 'the last entries are the newest')
  // A live session is written last, so it is never the one cut.
  const store = memoryStateStore()
  await store.save(ROOT, { v: 1, checks: {}, prints: {}, guards })
  const setup = await setupHost({ deps: { store } })
  const agent = await activeAgent(setup)
  await flush(40)
  await setup.runtime.preExecute({ name: 'pwsh', arguments: { command: 'git add -A' }, agent }, allow)
  setup.clock.advance(5_000)
  await flush(40)
  setup.runtime.dispose()
  await flush(40)
  const kept = [...store.files.values()][0]!.guards
  assert.equal(Object.keys(kept).length, MAX_SESSIONS)
  assert.equal(Object.keys(kept).at(-1), 's1')
  assert.equal(kept.s1?.denied, 1)
})

test('H4-12: the file store writes its folder and file for the person only and replaces the file on a second save', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aidlc-host-state-'))
  try {
    const folder = join(dir, 'aidlc', 'host-state')
    const store = fileStateStore(folder)
    await store.save(ROOT, { v: 1, checks: {}, prints: {}, guards: { s1: { failOpen: 0, denied: 1, lastDenial: 'x', unjudged: 0 } } })
    await store.save(ROOT, { v: 1, checks: {}, prints: {}, guards: { s1: { failOpen: 0, denied: 2, lastDenial: 'x', unjudged: 0 } } })
    assert.equal((await store.load(ROOT))?.guards.s1?.denied, 2)
    const files = readdirSync(folder)
    assert.equal(files.length, 1, 'no temporary file is left')
    if (process.platform !== 'win32') {
      assert.equal(statSync(folder).mode & 0o777, 0o700)
      assert.equal(statSync(join(folder, files[0]!)).mode & 0o777, 0o600)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---- H2-02, H6-1 ----------------------------------------------------------------------------------

test('H2-02 / H6-1: no agent adds a review or test waiver to a task file; a waiver a person wrote stays editable', async () => {
  const setup = await setupHost()
  const root = await activeAgent(setup)
  const developer = setup.fake.makeAgent('dev-1', { parentSession: 's1', origin: 'subagent' })
  await setup.runtime.agentCreated(developer, 'subagent')
  const task = `${ROOT}/aidlc/tasks/task-42-streaming-writer.md`
  const waiver = '\n## Review Waiver: no reviewer available\n\n- Approver: me\n'
  const refused = { kind: 'deny', reason: WAIVER_REASON }
  for (const agent of [root, developer]) {
    assert.deepEqual(await setup.runtime.preExecute({ name: 'edit', arguments: { file_path: task, old_string: '## Notes', new_string: `## Notes${waiver}` }, agent }, allow), refused)
    assert.deepEqual(await setup.runtime.preExecute({ name: 'write', arguments: { file_path: task, content: `# Task 42${waiver}` }, agent }, allow), refused)
    assert.deepEqual(await setup.runtime.preExecute({ name: 'write', arguments: { file_path: `${ROOT}/aidlc/tasks/task-77-new.md`, content: '# Task 77\n\n## Test Waiver: flaky\n' }, agent }, allow), refused)
    const patch = ['*** Begin Patch', '*** Update File: aidlc/tasks/task-42-streaming-writer.md', '@@', ' ## Notes', '+## test waiver: none needed', '*** End Patch'].join('\n')
    assert.deepEqual(await setup.runtime.preExecute({ name: 'apply_patch', arguments: { input: patch }, agent }, allow), refused)
    const heredoc = ['cat >> aidlc/tasks/task-42-streaming-writer.md <<END', '## Review Waiver: later', 'END'].join('\n')
    assert.deepEqual(await setup.runtime.preExecute({ name: 'bash', arguments: { command: heredoc }, agent }, allow), refused)
    assert.deepEqual(await setup.runtime.preExecute({ name: 'pwsh', arguments: { command: 'Add-Content aidlc\\tasks\\task-42-streaming-writer.md "## Review Waiver: later"' }, agent }, allow), refused)
  }
  // Ordinary task edits, and the word in running text or outside the tasks folder, go ahead.
  assert.deepEqual(await setup.runtime.preExecute({ name: 'edit', arguments: { file_path: task, old_string: '- [ ] a', new_string: '- [x] a' }, agent: developer }, allow), { kind: 'allow' })
  assert.deepEqual(await setup.runtime.preExecute({ name: 'edit', arguments: { file_path: task, old_string: 'x', new_string: 'The review waiver is not mine to write.' }, agent: developer }, allow), { kind: 'allow' })
  assert.deepEqual(await setup.runtime.preExecute({ name: 'write', arguments: { file_path: `${ROOT}/docs/notes.md`, content: '## Review Waiver: an example\n' }, agent: developer }, allow), { kind: 'allow' })
  // A person wrote one: the file can be edited around it and the block itself rewritten, but no other kind is added.
  setup.fs.write(task, `# Task 42\n${waiver}\n## Notes\n`)
  assert.deepEqual(await setup.runtime.preExecute({ name: 'write', arguments: { file_path: task, content: `# Task 42\n${waiver}\n## Notes\n\nMore.\n` }, agent: developer }, allow), { kind: 'allow' })
  assert.deepEqual(await setup.runtime.preExecute({ name: 'edit', arguments: { file_path: task, old_string: '## Review Waiver: no reviewer available', new_string: '## Review Waiver: no reviewer available (see Notes)' }, agent: developer }, allow), { kind: 'allow' })
  assert.deepEqual(await setup.runtime.preExecute({ name: 'edit', arguments: { file_path: task, old_string: '## Notes', new_string: '## Test Waiver: x\n\n## Notes' }, agent: developer }, allow), refused)
  assert.deepEqual(waiversIn('## Review Waiver: a\n\n### test waiver\n'), ['test', 'review'])
  assert.deepEqual(waiversIn('Review waivers are for people.'), [])
  const body = await bodyOf(setup, root)
  assert.equal(body.health.guards.lastDenial, WAIVER_REASON)
})

// ---- H2-06, H6-2, H6-3, H6-4 ----------------------------------------------------------------------

test('H2-06 / H6-2: aidlc_check, aidlc_resume and aidlc_status never hand the model a command only a person runs', async () => {
  const check = recordedCheck()
  assert.match(check, /review init --human/u, 'the recorded check holds the L2 finding')
  const setup = await setupHost({ answer: (ws, call, signal) => call.kind === 'check' ? ok('check', check, JSON.parse(check.replace(/^\uFEFF/u, '')) as unknown, 1) : generalAnswer(ws, call, signal) })
  const agent = await activeAgent(setup)
  for (const name of ['aidlc_check', 'aidlc_resume', 'aidlc_status']) {
    const result = await agent.tools.get(name)!.execute({})
    assert.doesNotMatch(result, HUMAN_COMMANDS, name)
  }
  const checked = await agent.tools.get('aidlc_check')!.execute({})
  const parsed = JSON.parse(checked.replace(/\n\(exit 1\)$/u, '')) as { waiting_for_person?: string; gates: { findings: { message: string }[] }[] }
  assert.equal(parsed.waiting_for_person, WAITING_FOR_PERSON)
  assert.ok(parsed.gates.some(gate => gate.findings.some(finding => /design is not approved/u.test(finding.message) && finding.message.endsWith('(a step for a person)'))))
  const resume = JSON.parse(await agent.tools.get('aidlc_resume')!.execute({})) as { waiting_for_person?: string; next: { agent: unknown[]; human: { for_the_person: number; note: string } } }
  assert.equal(resume.waiting_for_person, WAITING_FOR_PERSON)
  assert.equal(resume.next.human.for_the_person, 2)
  assert.match(resume.next.human.note, /asks them in the AIDLC pane/u)
  // Output that is not JSON is cut line by line; a result with nothing for a person gets no note.
  assert.doesNotMatch(modelOutput('Task 2 waits: run python aidlc/cli review approve --task 2 --gate design\nnext line'), HUMAN_COMMANDS)
  assert.match(modelOutput('Task 2 waits: run python aidlc/cli review approve --task 2\nnext line'), /next line/u)
  assert.equal(modelOutput('{"gates":[{"findings":[{"message":"all good"}]}]}').includes('waiting_for_person'), false)
})

test('H6-2: a kit guard denial reaches the model without the command only a person runs', async () => {
  const kitText = 'aidlc review: blocking push/merge \u2014 integration review missing or stale:\n- [integration] G-MRG is hard and the integration review is missing \u2014 a human records it with: ! python aidlc/cli review init --human --task 4 --gate integration, then ! python aidlc/cli review finalize --task 4 --gate integration\n'
  const setup = await setupHost({
    answer: (ws, call, signal) => call.kind === 'guard' && call.which === 'push-guard' ? { ...ok('guard', '', undefined, 2), stderr: kitText } : generalAnswer(ws, call, signal),
  })
  const agent = await activeAgent(setup)
  // Balanced: the integration gate is hard, so a push reaches the kit push guard.
  const denied = await setup.runtime.preExecute({ name: 'bash', arguments: { command: 'git push origin main' }, agent }, allow) as { kind: string; reason?: string }
  assert.equal(denied.kind, 'deny')
  assert.doesNotMatch(denied.reason ?? '', HUMAN_COMMANDS)
  assert.match(denied.reason ?? '', /integration review is missing/u)
})

test('H6-3: a tool call during a kit outage names no path and tells the model to stop', async () => {
  const setup = await setupHost({ answer: (_ws, call) => failed(call.kind, 'kit-missing', 'No AIDLC kit at C:\\Users\\someone\\kit (set by kitPath). Reinstall Cortex or set the kit path.') })
  const agent = await activeAgent(setup)
  for (const name of ['aidlc_status', 'aidlc_resume', 'aidlc_check']) {
    await assert.rejects(agent.tools.get(name)!.execute({}), (error: Error) => {
      assert.equal(error.message, kitDownText('kit-missing'), name)
      return true
    })
  }
  assert.match(kitDownText('kit-missing'), /^The AIDLC kit is not available right now \(it was not found\)\. Do not call this tool again this turn/u)
  assert.match(kitDownText('python-too-old'), /\(Python for it is missing\)/u)
  assert.match(kitDownText('kit-timeout'), /\(it does not answer\)/u)
  for (const code of ['kit-missing', 'python-missing', 'kit-timeout', 'kit-git-unsafe']) {
    const text = kitDownText(code)
    assert.doesNotMatch(text, /[A-Za-z]:\\|kitPath|Reinstall/u)
    assert.match(text, /End your turn unless the person asked for something else\.$/u)
  }
})

test('H6-4: a human-only command line is refused without sending the person to a terminal', () => {
  const reason = humanCommandReason('review approve')
  assert.match(reason, /^`review approve` creates or seals a human approval, which an AI agent never runs\. The person approves in the AIDLC pane/u)
  assert.match(reason, /Do not show or suggest this command\./u)
  assert.match(reason, /end your turn/u)
  assert.doesNotMatch(reason, /terminal|run it themselves/u)
})

// ---- H4-3 ----------------------------------------------------------------------------------------

test('H4-3: a prompt log the runner refuses for the workspace is one problem line, not a warning per turn', async () => {
  let refuse = true
  const reason = '`aidlc/prompt` in this workspace is a link, so Cortex does not let the kit write through it. Remove the link and try again.'
  const setup = await setupHost({
    answer: (ws, call, signal) => call.kind === 'log' && refuse ? { ...failed('log', 'kit-path-unsafe', reason), counted: false } : generalAnswer(ws, call, signal),
  })
  const agent = await activeAgent(setup)
  for (let turn = 0; turn < 3; turn++) {
    setup.fake.commit(agent.session, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: `prompt ${String(turn)}` }] } })
    await flush(20)
  }
  const logged = setup.fake.warnings.filter(line => line.includes('prompt log'))
  assert.equal(logged.length, 1, logged.join('\n'))
  const body = await bodyOf(setup, agent)
  const problems = JSON.stringify(body.health)
  assert.match(problems, /The prompt log is not being written/u)
  // The next call that works clears it.
  refuse = false
  setup.fake.commit(agent.session, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'again' }] } })
  await flush(20)
  assert.doesNotMatch(JSON.stringify((await bodyOf(setup, agent)).health), /The prompt log is not being written/u)
})

// ---- H4-5 ----------------------------------------------------------------------------------------

test('H4-5: a repository above the workspace inside an extra writable folder is the one the sandbox is asked about', async () => {
  const signal = new AbortController().signal
  const workspace = process.platform === 'win32' ? 'C:\\repo\\packages\\app' : '/repo/packages/app'
  const repo = process.platform === 'win32' ? 'C:\\repo' : '/repo'
  const asked: { policy: Record<string, unknown>; repositoryRoot: string | undefined }[] = []
  let answer = 'full'
  let extra: string[] = [repo]
  let ownGit = false
  const hold = new RepositoryHold({
    sandbox: () => ({ guardRepositoryMetadata: async (policy, _signal, repositoryRoot) => { asked.push({ policy, repositoryRoot }); return answer } }),
    policies: () => ({ resolve: () => ({ mode: 'workspace-write', additionalWritableRoots: extra }) }),
    sessionsOf: () => [],
    now: () => 0,
    exists: path => path === join(repo, '.git') || (ownGit && path === join(workspace, '.git')),
  })
  assert.deepEqual(hold.writableRoots(workspace), [repo])
  assert.equal(hold.enclosingRepository(workspace), repo)
  assert.equal(await hold.guard(workspace, signal), 'full')
  assert.equal(asked.at(-1)?.repositoryRoot, repo)
  assert.equal(asked.at(-1)?.policy.workspaceRoot, workspace)
  // A partial answer for that repository starts no kit process.
  answer = 'partial'
  assert.equal(await hold.guard(workspace, signal), 'partial')
  // No extra folder over it: the workspace question, as before.
  answer = 'full'
  extra = []
  assert.deepEqual(hold.writableRoots(workspace), [])
  assert.equal(await hold.guard(workspace, signal), 'full')
  assert.equal(asked.at(-1)?.repositoryRoot, undefined)
  // A workspace with its own repository: git runs there, whatever lies above.
  extra = [repo]
  ownGit = true
  assert.equal(hold.enclosingRepository(workspace), null)
  assert.equal(await hold.guard(workspace, signal), 'full')
  assert.equal(asked.at(-1)?.repositoryRoot, undefined)
})

// ---- H6-13 ---------------------------------------------------------------------------------------

test('H6-13: a refusal of the runner is titled as the workspace problem it is, not as a kit that stopped', async () => {
  for (const [code, title, ask] of [
    ['kit-git-unsafe', 'The AIDLC kit cannot run in this workspace', 'fix what the message names, then retry the kit.'],
    ['kit-exit', 'The AIDLC kit stopped responding', 'retry the kit, or check its path.'],
  ] as const) {
    const setup = await setupHost({ answer: (ws, call, signal) => call.kind === 'status' || call.kind === 'resume' || call.kind === 'check' ? failed(call.kind, code, 'The repository sets a program git would start.') : generalAnswer(ws, call, signal) })
    const agent = await activeAgent(setup)
    await setup.runtime.refresh(agent.session)
    await flush(40)
    const card = setup.runtime.problemCard(setup.runtime.rootOf(agent.session))
    assert.equal(card?.title, title, code)
    assert.equal(card?.ask, ask, code)
  }
})

// ---- H6-15, H6-16 ---------------------------------------------------------------------------------

test('H6-15 / H6-16: the guide names the one shell commit a tool can ask for, and a child keeps no task files by default', () => {
  const base = { aidlcRoot: 'aidlc', requirements: null, design: null, installed: true, child: false }
  const writer = guideText({ ...base, tools: ['aidlc_status', 'aidlc_task_write'] })
  assert.match(writer, /even where the project files say to, unless a result of aidlc_task_write tells you to commit with your own shell, and never ask for full access/u)
  assert.match(writer, /Keep the status, sub-task checkboxes and tracker row of each task current/u)
  const reader = guideText({ ...base, tools: ['aidlc_status'] })
  assert.doesNotMatch(reader, /unless a result of aidlc_task_write/u)
  const child = guideText({ ...base, child: true, role: 'Tester', tools: ['aidlc_status'] })
  assert.match(child, /The orchestrator keeps the task files and the tracker current\. Change them only when your role section says you may\./u)
  assert.doesNotMatch(child, /Keep the status, sub-task checkboxes/u)
  for (const text of [writer, reader, child]) assert.doesNotMatch(text, /own terminal/u)
})

// ---- H1-13 ---------------------------------------------------------------------------------------

test('H1-13: the summary fold returns its state untouched for events it never reads', () => {
  const state = INITIAL_RUN_SUMMARY
  for (const type of ['assistant/message', 'tool/result', 'turn/end', 'plugin:aidlc/tick', 'plugin:aidlc/agent']) {
    assert.equal(foldRunSummary(state, { type, data: { rev: 3 }, ignorable: true }), state, type)
  }
})
