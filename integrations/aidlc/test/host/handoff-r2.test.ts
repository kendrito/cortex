// Hand-off review round 2 (2026-11-15) of the host core: the repository hold asked the same way
// by the guard chain and the host commit, the child agents of a root owned by the kept facts, the
// config path with a moved lifecycle folder, waivers and scope in task files, what the model is
// told (waiting for a person, waiver hints, kit failures, guard denials), session ids of a route.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import type { AidlcBody } from '../../src/contract/index.js'
import { NO_WORKFLOWS } from '../../src/host/config.js'
import { guideText, GUIDE_TOKEN_CAP, estimateTokens } from '../../src/host/guide.js'
import {
  decisionLines, filledWaiversIn, guardReasons, kitGuarded, kitScope, PUSH_HELD_REASON, REVIEW_RECORD_REASON, SCOPE_REASON, WAIVER_REASON, waiversIn,
} from '../../src/host/guards.js'
import { WorkspaceHub } from '../../src/host/hub.js'
import { cutWaiverHints, KIT_NOT_FOUND_CODES, KIT_REFUSED_CODES, WAIVER_HINT_TAIL, WAVE8_INJECT } from '../../src/host/internal.js'
import type { SessionLike } from '../../src/host/internal.js'
import { RepositoryHold } from '../../src/host/repository-hold.js'
import type { SandboxGuardPortLike, SandboxPolicyLike } from '../../src/host/repository-hold.js'
import { kitFailedText, modelOutput, toolText, WAITING_FOR_PERSON, WAITING_HINT } from '../../src/host/tools.js'
import { MemoryWorkspaceFs, resolveConfig } from '../../src/snapshot/index.js'
import type { WorkspaceFiles } from '../../src/snapshot/index.js'
import type { KitCall } from '../../src/kit/index.js'
import { rooted } from '../fixtures/workspaces/general.js'
import { activeAgent, AT, fakeRunner, flush, generalAnswer, manualClock, ok, packageRoot, ROOT, setupHost, snapshot } from './helpers.js'
import type { HostSetup } from './helpers.js'

const allow = async (): Promise<unknown> => ({ kind: 'allow' })
const ALLOWED = { kind: 'allow' }
const bodyOf = async (setup: HostSetup, agent: Parameters<typeof snapshot>[1]): Promise<AidlcBody> => {
  const answer = await snapshot(setup, agent)
  assert.ok(answer.full !== null)
  return answer.full
}
const template = (): string => readFileSync(join(packageRoot(), 'kit', 'aidlc', 'templates', 'task.md'), 'utf8').replace(/\r\n/gu, '\n')
const session = (id: string): SessionLike => ({ id, header: { id } })

// ---- R2-01: one answer for the guard chain and the host commit ---------------------------------------

test('R2-01: the agent shell is the commit path exactly when the host commit is refused (the guard answer is partial)', async () => {
  const workspace = process.platform === 'win32' ? 'C:\\repo\\packages\\app' : '/repo/packages/app'
  const repo = process.platform === 'win32' ? 'C:\\repo' : '/repo'
  const signal = new AbortController().signal
  interface Case { sessions: SessionLike[]; policy(id: string | undefined): SandboxPolicyLike; sandbox: SandboxGuardPortLike | null; above?: boolean }
  let asked = 0
  let now = 0
  const hold = (c: Case): RepositoryHold => new RepositoryHold({
    sandbox: () => c.sandbox,
    policies: () => ({ resolve: request => c.policy((request.session as SessionLike | undefined)?.id) }),
    sessionsOf: () => c.sessions,
    now: () => now,
    exists: path => c.above === true && path === join(repo, '.git'),
  })
  const answers = (by: (policy: Record<string, unknown>, repositoryRoot: string | undefined) => string): SandboxGuardPortLike => ({
    guardRepositoryMetadata: async (policy, _signal, repositoryRoot) => { asked += 1; return by(policy, repositoryRoot) },
  })
  const write = (tag: string, extra: string[] = []): SandboxPolicyLike => ({ mode: 'workspace-write', tag, additionalWritableRoots: extra })
  const same = async (h: RepositoryHold, shell: boolean): Promise<void> => {
    const guard = await h.guard(workspace, signal).catch(() => 'threw')
    assert.equal(await h.shellCommits(workspace, signal), shell)
    assert.equal(guard === 'partial', shell, `guard said ${guard}`)
  }
  // 1. Another live session of the workspace runs under a policy the sandbox cannot hold for.
  await same(hold({ sessions: [session('s1'), session('s2')], policy: id => write(id === 's2' ? 'b' : 'a'), sandbox: answers(policy => policy.tag === 'b' ? 'partial' : 'full') }), true)
  // 2. The repository above the workspace lies in an extra writable folder and cannot be held (H4-5).
  await same(hold({ sessions: [session('s1')], policy: () => write('a', [repo]), sandbox: answers((_policy, repositoryRoot) => repositoryRoot === repo ? 'partial' : 'full'), above: true }), true)
  // 3. A policy that cannot be read.
  await same(hold({ sessions: [session('s1'), session('s2')], policy: id => { if (id === 's2') throw new Error('no policy'); return write('a') }, sandbox: answers(() => 'full') }), true)
  // 4. A sandbox without the repository guard.
  await same(hold({ sessions: [session('s1')], policy: () => write('a'), sandbox: {} }), true)
  // The host commits: a full hold, unconfined agents, no sandbox services at all, a sandbox that throws.
  await same(hold({ sessions: [session('s1')], policy: () => write('a'), sandbox: answers(() => 'full') }), false)
  await same(hold({ sessions: [session('s1')], policy: () => ({ mode: 'danger-full-access' }), sandbox: answers(() => 'partial') }), false)
  const broken = hold({ sessions: [session('s1')], policy: () => write('a'), sandbox: { guardRepositoryMetadata: async () => { throw new Error('cannot hold .git') } } })
  assert.equal(await broken.shellCommits(workspace, signal), false)
  await assert.rejects(broken.guard(workspace, signal))
  // Asked once per 30 s for one root and set of policies; a changed set asks at once.
  let tag = 'a'
  const cached = hold({ sessions: [session('s1')], policy: () => write(tag), sandbox: answers(() => 'partial') })
  asked = 0
  assert.equal(await cached.shellCommits(workspace), true)
  assert.equal(await cached.shellCommits(workspace), true)
  assert.equal(asked, 1)
  now = 29_000
  await cached.shellCommits(workspace)
  assert.equal(asked, 1)
  tag = 'c'
  await cached.shellCommits(workspace)
  assert.equal(asked, 2)
  now = 60_000
  await cached.shellCommits(workspace)
  assert.equal(asked, 3)
})

test('R2-12 / R2-1: the repository above is looked up once per guard call; the host gives the extra writable folders', async () => {
  const workspace = process.platform === 'win32' ? 'C:\\w\\app' : '/w/app'
  let lookups = 0
  const hold = new RepositoryHold({
    sandbox: () => ({ guardRepositoryMetadata: async () => 'full' }),
    policies: () => ({ resolve: request => ({ mode: 'workspace-write', tag: (request.session as SessionLike).id, additionalWritableRoots: ['extra'] }) }),
    sessionsOf: () => [session('s1'), session('s2'), session('s3')],
    now: () => 0,
    // No folder holds .git: the answer is null for every policy.
    exists: path => { if (path === join(workspace, '.git')) lookups += 1; return false },
  })
  assert.equal(await hold.guard(workspace, new AbortController().signal), 'full')
  assert.equal(lookups, 1, 'three policies, one walk')
  const extra = process.platform === 'win32' ? 'C:\\shared\\out' : '/shared/out'
  const setup = await setupHost({ deps: { sandboxPolicy: { resolve: () => ({ mode: 'workspace-write', additionalWritableRoots: [extra] }) } } })
  assert.deepEqual(setup.runtime.writableRoots(ROOT), [resolve(extra)])
  assert.deepEqual((await setupHost()).runtime.writableRoots(ROOT), [])
})

// ---- R2-05: the config path with a moved lifecycle folder ---------------------------------------------

test('R2-05: with [paths].aidlc_root moved, the config is still read from aidlc/aidlc.config.toml for the campaign results', async () => {
  const config = '[paths]\naidlc_root = "process/"\ntest_results = "build/junit.xml"\n'
  const fs = new MemoryWorkspaceFs(rooted({ 'aidlc/aidlc.config.toml': config, 'process/tasks/task-1-x.md': '# Task 1\n' }))
  const runner = fakeRunner()
  const hub = new WorkspaceHub(ROOT, { fs, runner, clock: manualClock(), watchFn: null, now: () => AT }, () => undefined)
  hub.sessions.add('s1')
  hub.noteFiles({ root: ROOT, installed: true, aidlcRoot: 'process', config: resolveConfig(config) } as unknown as WorkspaceFiles)
  hub.noteCampaign('s1', 'camp-geo')
  await hub.scheduler.check('validation')
  const checks = runner.calls.flatMap(entry => entry.call.kind === 'check' ? [entry.call as Extract<KitCall, { kind: 'check' }>] : [])
  assert.equal(checks.at(-1)!.results, 'build/junit.xml,.cortex/aidlc/campaigns/camp-geo/junit/*.xml')
  hub.dispose()
})

// ---- R2-14: the children of a root have one owner ------------------------------------------------------

test('R2-14: a root disposed and opened again in one host start keeps its three agents, and nothing is held while it is gone', async () => {
  const setup = await setupHost({ deps: { store: null } })
  const root = await activeAgent(setup)
  const children = ['w1', 'w2', 'w3'].map(id => setup.fake.makeAgent(id, { parentSession: 's1', origin: 'subagent' }))
  for (const child of children) await setup.runtime.agentCreated(child, 'subagent')
  await setup.runtime.refresh(root.session)
  await flush()
  assert.equal((await bodyOf(setup, root)).health.activity.agents, 3)
  const live = (setup.runtime as unknown as { kept: { live: Map<string, Set<string>> } }).kept.live
  assert.deepEqual([...live.get('s1') ?? []], ['w1', 'w2', 'w3'])
  for (const child of children) { setup.runtime.agentDisposed(child); setup.fake.agents.delete(child.id) }
  setup.runtime.agentDisposed(root)
  setup.fake.agents.delete('s1')
  assert.equal(live.size, 0, 'no set is held for a session that is not live')
  // Opened again: no child is live, the count is still three; a new child makes four.
  const again = await activeAgent(setup)
  await flush()
  assert.equal((await bodyOf(setup, again)).health.activity.agents, 3)
  await setup.runtime.agentCreated(setup.fake.makeAgent('w4', { parentSession: 's1', origin: 'subagent' }), 'subagent')
  await setup.runtime.refresh(again.session)
  await flush()
  assert.equal((await bodyOf(setup, again)).health.activity.agents, 4)
  setup.runtime.dispose()
})

// ---- R2-01: waivers in a task made from the kit template ----------------------------------------------

test('R2-01: no agent fills in a waiver under a heading the kit template ships, in any of the four kinds', async () => {
  const setup = await setupHost()
  const root = await activeAgent(setup)
  const developer = setup.fake.makeAgent('dev-1', { parentSession: 's1', origin: 'subagent' })
  await setup.runtime.agentCreated(developer, 'subagent')
  const task = `${ROOT}/aidlc/tasks/task-9-export.md`
  const text = template()
  for (const heading of ['## Requirements Waiver:', '## Design Waiver:', '## Test Waiver:']) assert.ok(text.includes(`${heading}\n<!--`), `the template ships ${heading} empty`)
  assert.deepEqual(waiversIn(text), ['requirements', 'design', 'test'])
  assert.deepEqual(filledWaiversIn(text), [], 'an empty heading is no waiver')
  assert.deepEqual(decisionLines(text), [], 'the format comment is no decision')
  setup.fs.write(task, text)
  const refused = { kind: 'deny', reason: WAIVER_REASON }
  const fields = 'Reason: docs only, nothing to trace.\nApprover: tech lead\nDate: 2026-11-15\nSunset: 2027-01-01\n'
  for (const agent of [root, developer]) {
    for (const heading of ['## Requirements Waiver:', '## Design Waiver:', '## Test Waiver:']) {
      assert.deepEqual(await setup.runtime.preExecute({ name: 'edit', arguments: { file_path: task, old_string: `${heading}\n<!--`, new_string: `${heading}\n${fields}<!--` }, agent }, allow), refused, heading)
    }
    // The kit reads `**Approver:**` and a line after the comment as well; one decision line is enough to refuse.
    assert.deepEqual(await setup.runtime.preExecute({ name: 'str_replace_editor', arguments: { command: 'insert', path: task, insert_line: 53, new_str: '**Approver:** me\n' }, agent }, allow), refused)
    assert.deepEqual(await setup.runtime.preExecute({ name: 'edit', arguments: { file_path: task, old_string: '## Design References', new_string: 'Sunset: 2027-06-30\n\n## Design References' }, agent }, allow), refused)
    // The whole file written again with the block filled in, a patch, and shell text.
    assert.deepEqual(await setup.runtime.preExecute({ name: 'write', arguments: { file_path: task, content: text.replace('## Design Waiver:\n', `## Design Waiver:\n${fields}`) }, agent }, allow), refused)
    const patch = ['*** Begin Patch', '*** Update File: aidlc/tasks/task-9-export.md', '@@', ' ## Test Waiver:', '+Reason: covered already', '+Approver: qa lead', '+Date: 2026-11-15', '+Sunset: 2027-01-01', '*** End Patch'].join('\n')
    assert.deepEqual(await setup.runtime.preExecute({ name: 'apply_patch', arguments: { input: patch }, agent }, allow), refused)
    assert.deepEqual(await setup.runtime.preExecute({ name: 'bash', arguments: { command: 'printf "Approver: lead" >> aidlc/tasks/task-9-export.md' }, agent }, allow), refused)
    assert.deepEqual(await setup.runtime.preExecute({ name: 'pwsh', arguments: { command: 'Add-Content aidlc\\tasks\\task-9-export.md "## Requirements Waiver: none"' }, agent }, allow), refused)
    // A Review Waiver is not in the template: its heading alone is refused.
    assert.deepEqual(await setup.runtime.preExecute({ name: 'edit', arguments: { file_path: task, old_string: '## Risks', new_string: '## Review Waiver:\n\n## Risks' }, agent }, allow), refused)
  }
  // Ordinary work on the task goes ahead: a checkbox, a requirement, a reason without a decision line,
  // a placeholder, and a new task written from the template as it is.
  assert.deepEqual(await setup.runtime.preExecute({ name: 'edit', arguments: { file_path: task, old_string: '- REQ-001', new_string: '- REQ-014' }, agent: developer }, allow), ALLOWED)
  assert.deepEqual(await setup.runtime.preExecute({ name: 'edit', arguments: { file_path: task, old_string: '- [ ] All new/changed tests pass', new_string: '- [x] All new/changed tests pass' }, agent: developer }, allow), ALLOWED)
  assert.deepEqual(await setup.runtime.preExecute({ name: 'edit', arguments: { file_path: task, old_string: '## Risks', new_string: 'Approver: <name / role>\nSunset: TBD\n\n## Risks' }, agent: developer }, allow), ALLOWED)
  assert.deepEqual(await setup.runtime.preExecute({ name: 'write', arguments: { file_path: `${ROOT}/aidlc/tasks/task-10-new.md`, content: text.replace('Task NN', 'Task 10') }, agent: root }, allow), ALLOWED)
  assert.deepEqual(await setup.runtime.preExecute({ name: 'write', arguments: { file_path: task, content: `${text}\nMore notes.\n` }, agent: root }, allow), ALLOWED)
  // What a person filled in stays: the file can be written again with it, but the date cannot be moved.
  const signed = text.replace('## Design Waiver:\n', `## Design Waiver:\n${fields}`)
  setup.fs.write(task, signed)
  assert.deepEqual(await setup.runtime.preExecute({ name: 'write', arguments: { file_path: task, content: `${signed}\nMore notes.\n` }, agent: developer }, allow), ALLOWED)
  assert.deepEqual(await setup.runtime.preExecute({ name: 'edit', arguments: { file_path: task, old_string: 'Sunset: 2027-01-01', new_string: 'Sunset: 2029-01-01' }, agent: developer }, allow), refused)
  assert.match(WAIVER_REASON, /Requirements, Design, Test or Review Waiver/u)
  assert.equal((await bodyOf(setup, root)).health.guards.lastDenial, WAIVER_REASON)
})

test('R2-01: the kit waiver hints never reach the model, and the guide says a waiver is a decision of a person', async () => {
  const cut = (text: string): string => cutWaiverHints(text)
  assert.equal(cut('no design reference cited, and no Design Waiver block'), `no design reference cited${WAIVER_HINT_TAIL}`)
  assert.equal(cut('no REQ-ID cited, and Requirements Waiver lacks Reason / Approver / Date / Sunset'), `no REQ-ID cited${WAIVER_HINT_TAIL}`)
  assert.equal(cut('Testing section has no fenced verification command and no valid Test Waiver'), `Testing section has no fenced verification command${WAIVER_HINT_TAIL}`)
  assert.equal(cut('Design References has no docs/* or aidlc/* path and no valid Design Waiver'), `Design References has no docs/* or aidlc/* path${WAIVER_HINT_TAIL}`)
  assert.equal(cut('Design Waiver block is present but missing Reason / Approver / Date / Sunset'), `Design Waiver block is not complete${WAIVER_HINT_TAIL}`)
  assert.equal(cut('task 4 is in review but has no design review record (its Review Waiver lacks Approver / Sunset, so it does not excuse the missing record)'), `task 4 is in review but has no design review record${WAIVER_HINT_TAIL}`)
  assert.equal(cut('a test verifies it, or a valid Test Waiver'), `a test verifies it${WAIVER_HINT_TAIL}`)
  const plainText = 'all gates pass'
  assert.equal(cut(plainText), plainText)
  for (const text of ['no design reference cited, and no Design Waiver block', 'x and no valid Test Waiver']) assert.equal(cut(cut(text)), cut(text), 'idempotent')
  const json = JSON.stringify({ gates: [{ gate: 'design', findings: [{ message: 'no design reference cited, and no Design Waiver block', location: 'aidlc/tasks/task-3-x.md' }] }], note: 'Testing section has no fenced verification command and no valid Test Waiver' })
  const out = modelOutput(json)
  assert.doesNotMatch(out, /Waiver block|valid Test Waiver|Waiver lacks/u)
  assert.match(out, /no design reference cited \(a waiver is a step for a person\)/u)
  assert.doesNotMatch(modelOutput('task 3: no REQ-ID cited, and no Requirements Waiver block\nnext line'), /Requirements Waiver/u)
  for (const input of [
    { aidlcRoot: 'aidlc', requirements: 'docs/requirements', design: 'docs/design', installed: true, tools: ['aidlc_status', 'aidlc_resume', 'aidlc_check', 'aidlc_task', 'aidlc_task_write', 'aidlc_handoff'], child: false, mode: 'assisted' },
    { aidlcRoot: 'aidlc', requirements: null, design: null, installed: true, tools: ['aidlc_status'], child: true, role: 'Developer', mode: 'assisted' },
  ]) {
    const guide = guideText(input)
    assert.match(guide, /- Never add or fill in a waiver block \(Requirements, Design, Test or Review Waiver\) in a task file: a waiver is a decision of a person\./u)
    assert.match(guide, /Reviews: aidlc\/reviews\/ \(recorded by a person only; never write or change one\)/u)
    assert.match(guide, /When a call is denied with an AIDLC reason, do what the reason says and do not try another way to do the denied thing\./u)
    assert.match(guide, /say so in one sentence; go on with another task only when one is ready or in progress that does not wait for the person, otherwise end your turn\. Do not use ask_user_question for it/u)
    assert.doesNotMatch(guide, /review commands|tell the person why/u)
    assert.ok(estimateTokens(guide) <= GUIDE_TOKEN_CAP, `${String(estimateTokens(guide))} tokens`)
  }
})

// ---- R2-05: the scope of an existing task ------------------------------------------------------------

test('R2-05: no agent lowers the scope of an existing task to Trivial; a new task may be created Trivial', async () => {
  const setup = await setupHost()
  const root = await activeAgent(setup)
  const developer = setup.fake.makeAgent('dev-1', { parentSession: 's1', origin: 'subagent' })
  await setup.runtime.agentCreated(developer, 'subagent')
  const task = `${ROOT}/aidlc/tasks/task-9-export.md`
  const text = template()
  assert.equal(kitScope(text), 'Standard')
  assert.equal(kitScope(text.replace('\nStandard\n', '\n**Trivial**\n')), '**Trivial**')
  assert.equal(kitScope('# Task\n'), '')
  setup.fs.write(task, text)
  const refused = { kind: 'deny', reason: SCOPE_REASON }
  const section = '## Scope Classification\n<!-- One of: Trivial | Standard | Architectural -->\n'
  for (const agent of [root, developer]) {
    assert.deepEqual(await setup.runtime.preExecute({ name: 'edit', arguments: { file_path: task, old_string: `${section}Standard`, new_string: `${section}Trivial` }, agent }, allow), refused)
    assert.deepEqual(await setup.runtime.preExecute({ name: 'edit', arguments: { file_path: task, old_string: 'Standard', new_string: 'Trivial', replace_all: true }, agent }, allow), refused)
    assert.deepEqual(await setup.runtime.preExecute({ name: 'write', arguments: { file_path: task, content: text.replace('\nStandard\n', '\nTrivial\n') }, agent }, allow), refused)
    const patch = ['*** Begin Patch', '*** Update File: aidlc/tasks/task-9-export.md', '@@', ' ## Scope Classification', '-Standard', '+Trivial', '*** End Patch'].join('\n')
    assert.deepEqual(await setup.runtime.preExecute({ name: 'apply_patch', arguments: { input: patch }, agent }, allow), refused)
    assert.deepEqual(await setup.runtime.preExecute({ name: 'str_replace_editor', arguments: { command: 'insert', path: task, insert_line: 33, new_str: 'Trivial\n' }, agent }, allow), refused)
    assert.deepEqual(await setup.runtime.preExecute({ name: 'bash', arguments: { command: 'sed -i "s/^Standard$/Trivial/" aidlc/tasks/task-9-export.md' }, agent }, allow), refused)
    assert.deepEqual(await setup.runtime.preExecute({ name: 'bash', arguments: { command: 'sed -i "/Scope Classification/,+2 s/Standard/Trivial/" aidlc/tasks/*.md' }, agent }, allow), refused)
  }
  // Not lowered to Trivial: raised, an edit elsewhere, the word in running text.
  assert.deepEqual(await setup.runtime.preExecute({ name: 'edit', arguments: { file_path: task, old_string: `${section}Standard`, new_string: `${section}Architectural` }, agent: developer }, allow), ALLOWED)
  assert.deepEqual(await setup.runtime.preExecute({ name: 'edit', arguments: { file_path: task, old_string: '- None foreseen', new_string: '- The change looks trivial but touches the export path.' }, agent: developer }, allow), ALLOWED)
  // A new task created Trivial, by a file tool and in the shell; a task that is Trivial already.
  const fresh = text.replace('\nStandard\n', '\nTrivial\n')
  assert.deepEqual(await setup.runtime.preExecute({ name: 'write', arguments: { file_path: `${ROOT}/aidlc/tasks/task-11-typo.md`, content: fresh }, agent: root }, allow), ALLOWED)
  assert.deepEqual(await setup.runtime.preExecute({ name: 'bash', arguments: { command: 'printf "# Task 12\\n\\n## Scope Classification\\nTrivial\\n" > aidlc/tasks/task-12-typo.md' }, agent: root }, allow), ALLOWED)
  setup.fs.write(`${ROOT}/aidlc/tasks/task-11-typo.md`, fresh)
  assert.deepEqual(await setup.runtime.preExecute({ name: 'write', arguments: { file_path: `${ROOT}/aidlc/tasks/task-11-typo.md`, content: `${fresh}\nDone.\n` }, agent: root }, allow), ALLOWED)
  assert.equal((await bodyOf(setup, root)).health.guards.lastDenial, SCOPE_REASON)
})

// ---- review round 3: R3-01 (waivers judged on the result) and R3-02 (the kit scope rule) -------------

test('R3-01: a waiver filled in by value-only edits is refused; the placeholder rule is the kit rule; text inside the template comment stays editable', async () => {
  const setup = await setupHost()
  const root = await activeAgent(setup)
  const developer = setup.fake.makeAgent('dev-1', { parentSession: 's1', origin: 'subagent' })
  await setup.runtime.agentCreated(developer, 'subagent')
  const task = `${ROOT}/aidlc/tasks/task-9-export.md`
  const text = template()
  const refused = { kind: 'deny', reason: WAIVER_REASON }
  const opener = '## Requirements Waiver:\n<!--\n'
  assert.ok(text.includes(opener) && text.includes('  Approver: <name / role>\n') && text.includes('  Sunset: YYYY-MM-DD\n'))
  // The kit strips closed comments only, and reads `TBD` (that spelling alone) as not filled in.
  assert.deepEqual(decisionLines('Approver: tbd\nSunset: YYYY-MM-DD\nApprover: TBD\nSunset: <date>\nApprover:\n'), ['approver:tbd', 'sunset:yyyy-mm-dd'])
  assert.deepEqual(decisionLines('<!--\nApprover: lead\n'), ['approver:lead'], 'a comment that is never closed is no comment')
  assert.deepEqual(decisionLines('\u00A0Approver\u00A0: lead'), ['approver:lead'], 'any blank the kit reads as one')
  assert.deepEqual(decisionLines('Approver: **'), ['approver:**'], 'emphasis marks are a value for the kit')
  for (const agent of [root, developer]) {
    // Step 1: the comment opener goes, so the field lines become text of the waiver.
    setup.fs.write(task, text)
    assert.deepEqual(await setup.runtime.preExecute({ name: 'edit', arguments: { file_path: task, old_string: opener, new_string: '## Requirements Waiver:\n' }, agent }, allow), refused)
    // Steps 2 and 3 on a file whose comment marks are gone already: no new string holds a field name.
    setup.fs.write(task, text.replace(opener, '## Requirements Waiver:\n'))
    assert.deepEqual(await setup.runtime.preExecute({ name: 'edit', arguments: { file_path: task, old_string: '<name / role>', new_string: 'Tech lead' }, agent }, allow), refused)
    assert.deepEqual(await setup.runtime.preExecute({ name: 'edit', arguments: { file_path: task, old_string: 'YYYY-MM-DD', new_string: '2027-01-01', replace_all: true }, agent }, allow), refused)
    const patch = ['*** Begin Patch', '*** Update File: aidlc/tasks/task-9-export.md', '@@', '-  Approver: <name / role>', '+  Approver: Tech lead', '*** End Patch'].join('\n')
    assert.deepEqual(await setup.runtime.preExecute({ name: 'apply_patch', arguments: { input: patch }, agent }, allow), refused)
    // Values the kit counts although they look like placeholders.
    setup.fs.write(task, text)
    assert.deepEqual(await setup.runtime.preExecute({ name: 'edit', arguments: { file_path: task, old_string: '## Design Waiver:\n', new_string: '## Design Waiver:\nReason: later\nApprover: tbd\nDate: 2026-11-15\nSunset: YYYY-MM-DD\n' }, agent }, allow), refused)
    // A reason alone under an empty waiver heading starts a waiver.
    assert.deepEqual(await setup.runtime.preExecute({ name: 'edit', arguments: { file_path: task, old_string: '## Design Waiver:\n', new_string: '## Design Waiver:\nReason: no design needed\n' }, agent }, allow), refused)
    // Inside the template comment the kit reads nothing: such an edit is allowed, by an edit and by a patch.
    assert.deepEqual(await setup.runtime.preExecute({ name: 'edit', arguments: { file_path: task, old_string: '  Approver: <name / role>', new_string: '  Approver: the tech lead decides' }, agent }, allow), ALLOWED)
    const inside = ['*** Begin Patch', '*** Update File: aidlc/tasks/task-9-export.md', '@@', ' Optional. Required only when no REQ applies (e.g., docs-only PRs).', '-Format:', '+Format (filled in by a person):', '*** End Patch'].join('\n')
    assert.deepEqual(await setup.runtime.preExecute({ name: 'apply_patch', arguments: { input: inside }, agent }, allow), ALLOWED)
  }
  // What a person filled in stays editable around it.
  const fields = 'Reason: docs only.\nApprover: tech lead\nDate: 2026-11-15\nSunset: 2027-01-01\n'
  setup.fs.write(task, text.replace('## Design Waiver:\n', `## Design Waiver:\n${fields}`))
  assert.deepEqual(await setup.runtime.preExecute({ name: 'edit', arguments: { file_path: task, old_string: '- REQ-001', new_string: '- REQ-014' }, agent: developer }, allow), ALLOWED)
  assert.deepEqual(await setup.runtime.preExecute({ name: 'edit', arguments: { file_path: task, old_string: 'Reason: docs only.', new_string: 'Reason: documentation only.' }, agent: developer }, allow), ALLOWED)
  assert.deepEqual(await setup.runtime.preExecute({ name: 'edit', arguments: { file_path: task, old_string: 'Approver: tech lead', new_string: 'Approver: me' }, agent: developer }, allow), refused)
})

test('R3-02: no agent takes an existing Standard or Architectural task out of that scope, whatever the new value; the scope is read as the kit reads it', async () => {
  const setup = await setupHost()
  const root = await activeAgent(setup)
  const developer = setup.fake.makeAgent('dev-1', { parentSession: 's1', origin: 'subagent' })
  await setup.runtime.agentCreated(developer, 'subagent')
  const task = `${ROOT}/aidlc/tasks/task-9-export.md`
  const text = template()
  // The kit rule: exact, case-sensitive, a leading "- " cut, the last such heading, `##` only.
  assert.equal(kitGuarded(text), true)
  for (const value of ['Minor', 'standard', 'Standard.', 'Trivial', '**Standard**', 'Standard extra']) assert.equal(kitGuarded(text.replace('\nStandard\n', `\n${value}\n`)), false, value)
  for (const value of ['- Standard', 'Architectural', '  Standard  ', '-   Architectural']) assert.equal(kitGuarded(text.replace('\nStandard\n', `\n${value}\n`)), true, value)
  assert.equal(kitGuarded(`${text}\n## Scope Classification\nTrivial\n`), false, 'the last heading wins')
  assert.equal(kitGuarded(`${text}\n##\nScope Classification\nTrivial\n`), false, 'a heading the kit reads over two lines')
  assert.equal(kitGuarded(text.replace('## Scope Classification\n', '## Scope Classification\n### Note\n')), false, 'a deeper heading does not end the section')
  assert.equal(kitGuarded(text.replace('\nStandard\n', '\n\uFEFFStandard\n')), false, 'a blank only JS trims')
  assert.equal(kitGuarded(text.replace('<!-- One of: Trivial | Standard | Architectural -->\n', '<!-- One of:\n')), false, 'a comment that is never closed is read')
  const refused = { kind: 'deny', reason: SCOPE_REASON }
  assert.equal(SCOPE_REASON, 'Denied by AIDLC: the scope of an existing Standard or Architectural task is changed by a person only. Say why the scope should change and end your turn.')
  const section = '## Scope Classification\n<!-- One of: Trivial | Standard | Architectural -->\n'
  const edit = (agent: typeof root, old_string: string, new_string: string): Promise<unknown> => setup.runtime.preExecute({ name: 'edit', arguments: { file_path: task, old_string, new_string }, agent }, allow)
  for (const agent of [root, developer]) {
    setup.fs.write(task, text)
    for (const value of ['Minor', 'standard', 'Standard.', 'Small']) assert.deepEqual(await edit(agent, `${section}Standard`, `${section}${value}`), refused, value)
    // Two half edits: the first one already leaves the scope.
    assert.deepEqual(await edit(agent, `${section}Stand`, `${section}Trivi`), refused)
    // A line put before the value, a second section at the end, the heading itself renamed.
    assert.deepEqual(await edit(agent, section, `${section}Minor\n`), refused)
    assert.deepEqual(await edit(agent, '## Risks', '## Scope Classification\nMinor\n\n## Risks'), refused)
    assert.deepEqual(await edit(agent, '## Scope Classification\n', '## Scope\n'), refused)
    assert.deepEqual(await setup.runtime.preExecute({ name: 'write', arguments: { file_path: task, content: text.replace('\nStandard\n', '\nMinor\n') }, agent }, allow), refused)
    // A patch the host can apply is judged on its result; one it cannot find, on its lines.
    const found = ['*** Begin Patch', '*** Update File: aidlc/tasks/task-9-export.md', '@@', ' <!-- One of: Trivial | Standard | Architectural -->', '+Minor', ' Standard', '*** End Patch'].join('\n')
    assert.deepEqual(await setup.runtime.preExecute({ name: 'apply_patch', arguments: { input: found }, agent }, allow), refused)
    const lost = ['*** Begin Patch', '*** Update File: aidlc/tasks/task-9-export.md', '@@', ' no such line', '-Standard', '+Minor', '*** End Patch'].join('\n')
    assert.deepEqual(await setup.runtime.preExecute({ name: 'apply_patch', arguments: { input: lost }, agent }, allow), refused)
    // The shell: `Scope Classification` or the value itself, with any new value.
    assert.deepEqual(await setup.runtime.preExecute({ name: 'bash', arguments: { command: 'sed -i "/Scope Classification/{n;n;s/.*/Minor/}" aidlc/tasks/task-9-export.md' }, agent }, allow), refused)
    assert.deepEqual(await setup.runtime.preExecute({ name: 'bash', arguments: { command: 'sed -i "s/^Standard$/Minor/" aidlc/tasks/task-9-export.md' }, agent }, allow), refused)
    // A task that says "- Standard" is guarded for the kit, so it is guarded here.
    setup.fs.write(task, text.replace('\nStandard\n', '\n- Standard\n'))
    assert.deepEqual(await edit(agent, '- Standard', '- Trivial'), refused)
    assert.deepEqual(await edit(agent, '- Standard', 'Trivial'), refused)
  }
  // Allowed: between the two guarded values, work elsewhere in the file, a patch elsewhere, a new task with any scope.
  setup.fs.write(task, text)
  assert.deepEqual(await edit(developer, `${section}Standard`, `${section}Architectural`), ALLOWED)
  assert.deepEqual(await edit(developer, `${section}Standard`, `${section}- Architectural`), ALLOWED)
  assert.deepEqual(await edit(developer, '- REQ-001', '- REQ-014'), ALLOWED)
  const elsewhere = ['*** Begin Patch', '*** Update File: aidlc/tasks/task-9-export.md', '@@', '-- REQ-001', '+- REQ-014', '*** End Patch'].join('\n')
  assert.deepEqual(await setup.runtime.preExecute({ name: 'apply_patch', arguments: { input: elsewhere }, agent: developer }, allow), ALLOWED)
  assert.deepEqual(await setup.runtime.preExecute({ name: 'bash', arguments: { command: 'cat aidlc/tasks/task-9-export.md aidlc/tasks/task-3-standard-export.md' }, agent: root }, allow), ALLOWED, 'a task path that holds the word is no scope change')
  assert.deepEqual(await setup.runtime.preExecute({ name: 'write', arguments: { file_path: `${ROOT}/aidlc/tasks/task-11-typo.md`, content: text.replace('\nStandard\n', '\nMinor\n') }, agent: root }, allow), ALLOWED)
  assert.equal((await bodyOf(setup, root)).health.guards.lastDenial, SCOPE_REASON)
})

// ---- R2-2, R2-10, R2-19: a task that waits for a person ----------------------------------------------

test('R2-2: a result that waits for a person stops that task only, and every core tool says to follow the field', async () => {
  assert.equal(WAITING_FOR_PERSON, 'A task waits for an approval by a person, who is asked in the AIDLC pane now. Do not work on that task, do not ask about the approval, do not run or show review commands, and do not change the scope or the settings. Go on with other tasks that are ready or in progress; if there is none, end your turn. The run continues by itself after the approval.')
  assert.doesNotMatch(WAITING_FOR_PERSON, /^End your turn|\. End your turn;/u)
  const setup = await setupHost()
  const agent = await activeAgent(setup)
  for (const name of ['aidlc_status', 'aidlc_resume', 'aidlc_check']) {
    const description = (agent.tools.get(name) as unknown as { description: string }).description
    assert.ok(description.endsWith(WAITING_HINT), name)
    assert.doesNotMatch(description, /end your turn/iu, name)
  }
  assert.equal(WAITING_HINT, 'When the result has waiting_for_person, do what that field says.')
  const waiting = JSON.parse(modelOutput(JSON.stringify({ tasks: [{ id: 2, blocking: { design_approval: true } }, { id: 3, status: 'in_progress' }] }))) as { waiting_for_person?: string }
  assert.equal(waiting.waiting_for_person, WAITING_FOR_PERSON)
})

// ---- R2-4: what the model is told when a kit guard denies ---------------------------------------------

test('R2-4: a write under the review records and a held push answer with host sentences; the kit text goes to the log only', async () => {
  const kitWrite = 'AIDLC policy denied this tool call: review records under aidlc/reviews are never written by hand. `aidlc review run` writes an AI review, and a human approval is the human\u2019s to make (ADR-008 decision 4)\n'
  const kitPush = 'aidlc review: blocking push/merge \u2014 integration review missing or stale:\n- [integration] task 4 is in review but has no integration review record (its Review Waiver lacks Approver / Sunset, so it does not excuse the missing record)\n- [integration] the review of task 5 is stale; run `aidlc review run --task 5 --gate integration`\n'
  const logged: string[] = []
  const setup = await setupHost({
    answer: (ws, call, signal) => call.kind === 'guard' && (call.which === 'push-guard' || !call.payload.includes('git push'))
      ? { ...ok('guard', '', undefined, 2), stderr: call.which === 'push-guard' ? kitPush : kitWrite }
      : generalAnswer(ws, call, signal),
  })
  ;(setup.fake.ctx as { logger: { info(message: string): void } }).logger.info = message => { logged.push(message) }
  const agent = await activeAgent(setup)
  for (const call of [
    { name: 'write', arguments: { file_path: `${ROOT}/aidlc/reviews/review-4-design.md`, content: '# Review\n' } },
    { name: 'edit', arguments: { file_path: `${ROOT}/aidlc/reviews/review-4-design.md`, old_string: 'a', new_string: 'b' } },
  ]) {
    const denied = await setup.runtime.preExecute({ ...call, agent }, allow) as { kind: string; reason?: string }
    assert.deepEqual(denied, { kind: 'deny', reason: REVIEW_RECORD_REASON }, call.name)
  }
  assert.doesNotMatch(REVIEW_RECORD_REASON, /`|review run|ADR/u)
  const push = await setup.runtime.preExecute({ name: 'bash', arguments: { command: 'git push origin main' }, agent }, allow) as { kind: string; reason?: string }
  assert.equal(push.kind, 'deny')
  assert.ok(push.reason!.startsWith(PUSH_HELD_REASON))
  assert.match(push.reason!, /\n- \[integration\] task 4 is in review but has no integration review record \(a waiver is a step for a person\)/u)
  assert.match(push.reason!, /\n- \[integration\] the review of task 5 is stale \(a step for a person\)$/u)
  assert.doesNotMatch(push.reason!, /review run|Waiver lacks|aidlc review/u)
  assert.equal(guardReasons('aidlc review: blocking push/merge\n'), '')
  // The kit text of each denial is in the log.
  assert.ok(logged.some(line => line.includes('approval guard denied a Write call') && line.includes('ADR-008')))
  assert.ok(logged.some(line => line.includes('push guard denied a Bash call') && line.includes('review run --task 5')))
})

// ---- R2-6: one set of kit codes ------------------------------------------------------------------------

test('R2-6 / R2-11: the kit code sets, the wave 8 services and the workflows sentence are written once', () => {
  assert.deepEqual([...KIT_REFUSED_CODES].sort(), ['kit-args', 'kit-git-unsafe', 'kit-path-unsafe', 'kit-review-key', 'python-inside-workspace'])
  assert.deepEqual([...KIT_NOT_FOUND_CODES].sort(), ['kit-inside-workspace', 'kit-missing', 'kit-not-found', 'kit-path-relative'])
  assert.deepEqual([...WAVE8_INJECT], ['goals', 'subagents', 'sandbox', 'sandboxPolicy'])
  assert.equal(NO_WORKFLOWS, 'With workflows is not available in Cortex yet.')
  const host = (name: string): string => readFileSync(join(packageRoot(), 'src', 'host', name), 'utf8')
  assert.doesNotMatch(host('runtime.ts'), /RUNNER_REFUSALS|new Set\(\['kit-/u)
  assert.doesNotMatch(host('tools.ts'), /new Set\(\['kit-/u)
  assert.equal(host('config.ts').split('is not available in Cortex yet').length, 2, 'one sentence in config.ts')
  assert.doesNotMatch(host('index.ts'), /\['goals', 'subagents'/u)
  assert.doesNotMatch(host('hub.ts'), /aidlcRoot \?\? 'aidlc'\}\/aidlc\.config\.toml|'intake', 'design', 'planning'/u)
})

// ---- R2-11: a kit failure with nothing to read ---------------------------------------------------------

test('R2-11: a kit call that exits non-zero with no output tells the model to go on without it; the stderr goes to the log', async () => {
  const trace = 'Traceback (most recent call last):\n  File "C:\\\\Users\\\\someone\\\\kit\\\\aidlc\\\\cli\\\\__main__.py", line 9\nKeyError: paths\n'
  const lines: string[] = []
  assert.throws(() => toolText({ ...ok('status', '', undefined, 1), stderr: trace }, 'aidlc status', line => { lines.push(line) }), (error: Error) => {
    assert.equal(error.message, kitFailedText(1))
    return true
  })
  assert.equal(kitFailedText(1), 'The AIDLC kit failed for this call (exit 1). Do not call this tool again this turn and do not look for the kit; go on with work that does not need it, or end your turn.')
  assert.equal(lines.length, 1)
  assert.match(lines[0]!, /^aidlc status failed \(exit 1\) with no output: Traceback/u)
  const setup = await setupHost({ answer: (ws, call, signal) => call.kind === 'status' ? { ...ok('status', '', undefined, 1), stderr: trace } : generalAnswer(ws, call, signal) })
  const agent = await activeAgent(setup)
  await assert.rejects(agent.tools.get('aidlc_status')!.execute({}), (error: Error) => {
    assert.equal(error.message, kitFailedText(1))
    assert.doesNotMatch(error.message, /Traceback|someone|__main__/u)
    return true
  })
  assert.ok(setup.fake.warnings.some(line => line.includes('aidlc status failed (exit 1) with no output') && line.includes('KeyError')))
})

// ---- R2-11: the session id of a route -------------------------------------------------------------------

test('R2-11: a session id with a line break answers 404 without a controller call or a log line', async () => {
  let inspected = 0
  const sessions = { list: async () => [], inspect: async () => { inspected += 1; return { events: [] } }, resolveAgent: async () => undefined }
  const setup = await setupHost({ deps: { sessions } })
  for (const id of ['abc\nforged: a second log line', 'abc\rdef', 'a b', 'x'.repeat(201), '']) {
    const answer = await setup.fake.get('/api/aidlc/snapshot', { session: id })
    assert.equal(answer.status, 404, JSON.stringify(id))
  }
  assert.equal(inspected, 0, 'the controller is never asked about such an id')
  assert.equal(setup.fake.warnings.filter(line => line.includes('forged')).length, 0)
  // An id of the usual shape is still looked up.
  assert.equal((await setup.fake.get('/api/aidlc/snapshot', { session: 'stored-1.a:b_c' })).status, 404)
  assert.equal(inspected, 1)
})
