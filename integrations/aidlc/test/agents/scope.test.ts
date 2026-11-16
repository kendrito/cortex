// The write-scope engine (MASTER-PLAN E.2 A12, B.4): globs, workspace-relative paths over the
// caller's root, the governing root and git worktrees, links that lead out, and enforcement in the
// core's pre-execute pipeline for tagged children (general roles here, a campaign-style provider
// through the same engine).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { WriteCall, WriteScopeProvider } from '../../src/host/internal.js'
import { globMatch, inScope, judgeScope, relativeWrite } from '../../src/host/agents/scope.js'
import { ROOT } from '../fixtures/workspaces/general.js'
import { MemoryAgentFs, activeAgent, setupAgents, tagOf } from './helpers.js'

test('globs: ** any segments, * and ? in one segment, {a,b}, exact paths, dir/** holds dir; ! excludes', () => {
  const yes: [string, string][] = [
    ['**', ''], ['**', 'a/b/c.py'], ['src/**', 'src'], ['src/**', 'src/a/b.py'], ['**/*.env', 'x.env'], ['**/*.env', 'a/b/x.env'],
    ['**/secrets/**', 'a/secrets/k.txt'], ['**/secrets/**', 'secrets'], ['**/*.test.*', 'web/a.test.tsx'], ['**/test_*.py', 'tests/unit/test_x.py'],
    ['aidlc/task-tracker.md', 'aidlc/task-tracker.md'], ['src/{a,b}/*.py', 'src/b/x.py'], ['src/?.py', 'src/x.py'], ['**/__tests__/**', 'web/x/__tests__/a.ts'],
  ]
  const no: [string, string][] = [
    ['src/**', 'srcx/a.py'], ['*.py', 'a/b.py'], ['src/?.py', 'src/xy.py'], ['aidlc/task-tracker.md', 'aidlc/task-tracker.md.bak'], ['**/*.env', 'a.envx'],
    ['src/{a,b}/*.py', 'src/c/x.py'], ['tests/**', 'xtests/a.py'],
  ]
  for (const [glob, path] of yes) assert.equal(globMatch(glob, path, false), true, `${glob} ~ ${path}`)
  for (const [glob, path] of no) assert.equal(globMatch(glob, path, false), false, `${glob} !~ ${path}`)
  assert.equal(globMatch('SRC/**', 'src/a.py', true), true, 'case-blind on Windows')
  assert.equal(globMatch('SRC/**', 'src/a.py', false), false)
  assert.equal(inScope(['**', '!aidlc/reviews/**', '!**/*.env'], 'src/a.py', false), true)
  assert.equal(inScope(['**', '!aidlc/reviews/**', '!**/*.env'], 'aidlc/reviews/r.md', false), false)
  assert.equal(inScope(['**', '!aidlc/reviews/**', '!**/*.env'], 'conf/prod.env', false), false)
  assert.equal(inScope([], 'anything', false), false)
  assert.equal(inScope(['!a/**'], 'b', false), false, 'exclusions alone allow nothing')
})

test('paths: inside a base, through a link that leads out, in a git worktree of the repository, or outside', async () => {
  const fs = new MemoryAgentFs({
    [`${ROOT}/src/app.py`]: 'x',
    'C:/elsewhere/lib.py': 'y',
    'C:/work/invoices-wt/.git': 'gitdir: C:/work/invoices/.git/worktrees/wt\n',
    'C:/work/invoices-wt/src/app.py': 'x',
    'C:/work/other-repo/.git': 'gitdir: C:/work/other/.git/worktrees/z\n',
  })
  fs.links.set(`${ROOT}/vendor`, 'C:/elsewhere')
  assert.equal(await relativeWrite(fs, `${ROOT}/src/new.py`, [ROOT], ROOT, true), 'src/new.py')
  assert.equal(await relativeWrite(fs, `${ROOT}/vendor/lib.py`, [ROOT], ROOT, true), null, 'a link that leads out of the workspace is outside')
  assert.equal(await relativeWrite(fs, 'C:/work/invoices-wt/src/b.py', [ROOT], ROOT, true), 'src/b.py', 'a worktree of the repository is the workspace')
  assert.equal(await relativeWrite(fs, 'C:/work/other-repo/src/b.py', [ROOT], ROOT, true), null, 'a worktree of another repository is not')
  assert.equal(await relativeWrite(fs, 'C:/tmp/x.py', [ROOT], ROOT, true), null)
  assert.equal(await relativeWrite(fs, ROOT, [ROOT], ROOT, true), '', 'the workspace root itself (an unparseable patch)')
  // The workspace opened through a link (junction, symlink or subst drive): git wrote the
  // worktree's gitdir as the real path, so the raw root alone would never match it.
  fs.links.set('C:/link/invoices', ROOT)
  assert.equal(await relativeWrite(fs, 'C:/work/invoices-wt/src/b.py', ['C:/link/invoices'], 'C:/link/invoices', true), 'src/b.py', 'a worktree of the repository opened through a link')
  assert.equal(await relativeWrite(fs, 'C:/work/other-repo/src/b.py', ['C:/link/invoices'], 'C:/link/invoices', true), null, 'another repository stays outside through the link too')
  assert.equal(await relativeWrite(fs, 'C:/link/invoices/src/c.py', ['C:/link/invoices'], 'C:/link/invoices', true), 'src/c.py', 'the linked root itself')
  // A gitdir written through the link while the root is known by its real path.
  fs.files.set('c:/work/invoices/.git/worktrees/wt2/head', 'ref: refs/heads/wt2\n')
  fs.files.set('c:/work/invoices-wt2/.git', 'gitdir: C:/link/invoices/.git/worktrees/wt2\n')
  fs.files.set('c:/work/invoices-wt2/src/app.py', 'x')
  assert.equal(await relativeWrite(fs, 'C:/work/invoices-wt2/src/d.py', [ROOT], ROOT, true), 'src/d.py', 'a gitdir named through a link is judged by where it leads')
  const verdict = await judgeScope(fs, { role: 'test-author', display: 'Test author', writes: 'test files', scopes: ['tests/**'], paths: [`${ROOT}/tests/a.py`, `${ROOT}/src/a.py`], bases: [ROOT], repoRoot: ROOT }, true)
  assert.deepEqual(verdict, { deny: 'The Test author agent may write only test files; src/a.py is outside that scope.' })
  const nothing = await judgeScope(fs, { role: 'tester', display: 'Tester', writes: 'nothing', scopes: [], paths: [`${ROOT}/x.md`], bases: [ROOT], repoRoot: ROOT }, true)
  assert.match(nothing!.deny, /changes no files/u)
  const outside = await judgeScope(fs, { role: 'developer', display: 'Developer', writes: 'code', scopes: ['**'], paths: ['C:/tmp/x.py'], bases: [ROOT], repoRoot: ROOT }, true)
  assert.match(outside!.deny, /only inside the workspace/u)
})

test('enforced in pre-execute: each general role is held to its scope; the root and untagged children are not', async () => {
  const s = await setupAgents()
  s.fs.files.set('c:/work/invoices-wt/.git', 'gitdir: C:/work/invoices/.git/worktrees/wt\n')
  const root = await activeAgent(s.setup)
  const dev = await s.delegate(root, 'dev', 'python-developer: Task 42 streaming writer')
  const tests = await s.delegate(root, 'tst', 'test-author: Task 42 parity tests')
  const review = await s.delegate(root, 'rev', 'correctness-reviewer: Task 42 review')
  const plan = await s.delegate(root, 'pln', 'planner: Task 44 plan the rate limit')
  const free = await s.child(root, 'free')
  assert.equal(tagOf(s, root.session, 'dev')?.role, 'python-developer')
  const run = async (agent: typeof root, name: string, args: unknown): Promise<string> => {
    const decision = await s.setup.runtime.preExecute({ name, arguments: args, agent }, async () => ({ kind: 'allow' }))
    const result = decision as { kind: string; reason?: string }
    return result.kind === 'deny' ? `deny: ${result.reason ?? ''}` : result.kind
  }
  const write = (agent: typeof root, path: string) => run(agent, 'write', { file_path: path, content: 'x' })
  // Developer: code anywhere, not the lifecycle records or secrets, inside a worktree too.
  assert.equal(await write(dev, `${ROOT}/src/export/writer.py`), 'allow')
  assert.equal(await write(dev, `${ROOT}/aidlc/tasks/task-99-new.md`), "allow", "a task file that is not on disk yet; an existing Standard task keeps its scope (guards.ts SCOPE_REASON)")
  assert.match(await write(dev, `${ROOT}/aidlc/plans/plan-export.md`), /^deny: The Python developer agent may write only code/u)
  assert.match(await write(dev, `${ROOT}/aidlc/agent-handoffs/task-42.json`), /^deny/u)
  assert.match(await write(dev, `${ROOT}/config/.env`), /^deny/u)
  assert.equal(await write(dev, 'C:/work/invoices-wt/src/export/writer.py'), 'allow', 'a worktree of the repository')
  assert.match(await write(dev, 'C:/work/scratch/x.py'), /^deny: The Python developer agent writes only inside the workspace/u)
  // Test author: tests only (also in a worktree).
  assert.equal(await write(tests, `${ROOT}/tests/export/test_parity.py`), 'allow')
  assert.equal(await write(tests, 'C:/work/invoices-wt/tests/test_x.py'), 'allow')
  assert.match(await write(tests, `${ROOT}/src/export/writer.py`), /^deny: The Test author agent may write only test files; src\/export\/writer\.py is outside/u)
  // Reviewer: nothing; any write in a multi-file patch denies the whole call.
  assert.match(await write(review, `${ROOT}/src/a.py`), /changes no files/u)
  assert.match(await run(review, 'apply_patch', { input: '*** Begin Patch\n*** Add File: notes.md\n+x\n*** End Patch' }), /^deny/u)
  assert.match(await run(dev, 'apply_patch', { input: '*** Begin Patch\n*** Add File: src/a.py\n+x\n*** Add File: aidlc/plans/p.md\n+y\n*** End Patch' }), /^deny/u)
  assert.equal(await run(review, 'read', { file_path: `${ROOT}/src/a.py` }), 'allow', 'reads are not judged')
  assert.equal(await run(review, 'bash', { command: 'pytest -q' }), 'allow', "shell text is the kit guard's, not the scope engine's")
  // Planner: lifecycle tasks and docs.
  assert.equal(await write(plan, `${ROOT}/aidlc/tasks/task-48-x.md`), 'allow')
  assert.equal(await write(plan, `${ROOT}/docs/requirements/export.md`), 'allow')
  assert.match(await write(plan, `${ROOT}/src/a.py`), /^deny/u)
  // The orchestrator and an untagged child have no role rule.
  assert.equal(await write(root, `${ROOT}/aidlc/plans/plan-export.md`), 'allow')
  assert.equal(await write(free, `${ROOT}/aidlc/plans/plan-export.md`), 'allow')
  const health = s.setup.runtime.body(root.session)!.health.guards
  assert.ok(health.denied >= 8)
})

test("the engine enforces another provider's role table (a campaign-style provider registered after it)", async () => {
  const s = await setupAgents()
  const root = await activeAgent(s.setup)
  const child = await s.child(root, 'tr1')
  s.setup.runtime.append(root.session, 'plugin:aidlc/agent', {
    op: 'tag', agentId: 'tr1',
    tag: { agentId: 'tr1', role: 'campaign-translator', display: 'Translator', glyph: 'translate', station: 'module:geo', gate: 'implementation', attempt: 1, retryOf: null, handoffFrom: null, unit: 'u1' },
  })
  const provider: WriteScopeProvider = { id: 'campaign-stub', scopes: (role: string) => (role === 'campaign-translator' ? ['target/src/geo/**'] : undefined) }
  s.setup.runtime.registries.registerWriteScope(provider)
  const seen: (readonly string[] | undefined)[] = []
  const call = { role: 'campaign-translator', governing: root.session, agent: child } as unknown as WriteCall
  seen.push(s.setup.runtime.registries.scopesFor('campaign-translator', call))
  assert.deepEqual(seen, [['target/src/geo/**']], 'the general table has no rule for it, the campaign provider answers')
  const run = async (path: string) => (await s.setup.runtime.preExecute({ name: 'write', arguments: { file_path: path, content: 'x' }, agent: child }, async () => ({ kind: 'allow' }))) as { kind: string; reason?: string }
  assert.equal((await run(`${ROOT}/target/src/geo/point.rs`)).kind, 'allow')
  const denied = await run(`${ROOT}/src/geo/point.cpp`)
  assert.equal(denied.kind, 'deny')
  assert.match(denied.reason ?? '', /The Translator agent may write only what its role allows; src\/geo\/point\.cpp is outside/u)
})
