// Adversarial round 2 fixes of the host core (A10): the review key on every host kit process
// (defects/pass-1-r2.md R2-5), approval nonces kept per workspace (defects/pass-2-r2.md R2-5), and
// the run start passed to the body builder (defects/pass-4-r2.md N1).
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createReviewKeySource } from '../../src/kit/index.js'
import type { ReviewKeyFs } from '../../src/kit/index.js'
import { makeNonces } from '../../src/host/runtime.js'
import { PLAN, taskFile, taskPath, TASK_SPECS } from '../fixtures/workspaces/general.js'
import { activeAgent, flush, liveOf, ROOT, setupHost, snapshot } from './helpers.js'

// ---- R2-5 (pass 1): the review key ------------------------------------------------------------

const KEY = 'a1'.repeat(32)
const KEY_FILE = '/home/someone/.cortex/aidlc/review.key'

/** A host subprocess service that records each spawn and answers with a small JSON object. */
function recordingSubprocess() {
  const spawns: { argv: string[]; env: Record<string, string | undefined> }[] = []
  const service = {
    resolveExecutable: async (name: string): Promise<string> => name,
    spawn(options: { argv: string[]; env: Record<string, string | undefined> }) {
      spawns.push({ argv: options.argv, env: options.env })
      const text = '{"profile":"standard"}'
      return {
        done: Promise.resolve({ exitCode: 0, signal: null }),
        collected: { stdout: { readFrom: () => ({ text }) }, stderr: { readFrom: () => ({ text: '' }) } },
      }
    },
  }
  return { spawns, service }
}

/** A key file system in memory: `text` is the file (null: none yet). */
function memoryKeyFs(text: string | null): ReviewKeyFs & { files: Map<string, string> } {
  const files = new Map<string, string>()
  if (text !== null) files.set(KEY_FILE, text)
  return {
    files,
    read: path => files.get(path) ?? null,
    create: (path, value) => { if (files.has(path)) return false; files.set(path, value); return true },
  }
}

/** A host whose kit runner is the real one (over a recording subprocess service). */
async function realRunnerHost(reviewKey?: ReturnType<typeof createReviewKeySource>) {
  const setup = await setupHost({ deps: { runner: undefined, ...reviewKey === undefined ? {} : { reviewKey } } })
  const sub = recordingSubprocess()
  // The runtime built its spawner over this same service object.
  Object.assign(setup.fake.ctx.subprocess as object, sub.service)
  return { setup, sub }
}

test('R2-5: every kit process the host starts carries the review key, so the kit refuses records an agent sealed itself', async () => {
  const keys = memoryKeyFs(`${KEY}\n`)
  const { setup, sub } = await realRunnerHost(createReviewKeySource({ file: KEY_FILE, fs: keys }))
  const outcome = await setup.runtime.kit(ROOT, { kind: 'status' })
  assert.ok(outcome.ok, outcome.ok ? '' : outcome.reason.message)
  assert.equal(sub.spawns.length, 1)
  assert.equal(sub.spawns[0]!.env.AIDLC_REVIEW_KEY, KEY)
  // A guard process gets it too (every kit process, not only status).
  await setup.runtime.kit(ROOT, { kind: 'guard', which: 'guard', payload: '{}' })
  assert.equal(sub.spawns.length, 2)
  assert.equal(sub.spawns[1]!.env.AIDLC_REVIEW_KEY, KEY)
  // The key is never part of the command line.
  assert.ok(sub.spawns.every(spawn => !spawn.argv.join(' ').includes(KEY)))
})

test('R2-5: a damaged review key file starts no kit process and answers kit-review-key', async () => {
  const keys = memoryKeyFs('not a key\n')
  const { setup, sub } = await realRunnerHost(createReviewKeySource({ file: KEY_FILE, fs: keys }))
  const outcome = await setup.runtime.kit(ROOT, { kind: 'status' })
  assert.equal(outcome.ok, false)
  assert.equal(outcome.ok ? null : outcome.reason.code, 'kit-review-key')
  assert.equal(sub.spawns.length, 0, 'no spawn without a usable key')
  assert.equal(keys.files.get(KEY_FILE), 'not a key\n', 'the damaged file is never rewritten')
})

test('R2-5: without a key source the host makes and uses the installation key under the Cortex home', async () => {
  const home = mkdtempSync(join(tmpdir(), 'aidlc-key-'))
  const before = process.env.CORTEX_HOME
  try {
    process.env.CORTEX_HOME = home
    const { setup, sub } = await realRunnerHost()
    if (before === undefined) delete process.env.CORTEX_HOME
    else process.env.CORTEX_HOME = before
    await setup.runtime.kit(ROOT, { kind: 'status' })
    const made = readFileSync(join(home, 'aidlc', 'review.key'), 'utf8').trim()
    assert.match(made, /^[0-9a-f]{64}$/u)
    assert.equal(sub.spawns.length, 1)
    assert.equal(sub.spawns[0]!.env.AIDLC_REVIEW_KEY, made)
  } finally {
    if (before === undefined) delete process.env.CORTEX_HOME
    else process.env.CORTEX_HOME = before
    rmSync(home, { recursive: true, force: true })
  }
})

// ---- R2-5 (pass 2): nonces per workspace ------------------------------------------------------

test('R2-5: one approval id in two projects has two nonces; approving in one leaves the other usable', () => {
  let n = 0
  const nonces = makeNonces(() => `nonce-${String(++n)}`)
  const a = 'C:/work/alpha'
  const b = 'C:/work/beta'
  const na = nonces.of('design:2', a)
  const nb = nonces.of('design:2', b)
  assert.notEqual(na, nb)
  assert.equal(nonces.of('design:2', `${a}/`), na, 'any spelling of the root')
  assert.equal(nonces.verify('design:2', na, a), true)
  assert.equal(nonces.verify('design:2', na, b), false, 'a nonce of one project is refused in the other')
  const rotated = nonces.rotate('design:2', a)
  assert.equal(nonces.verify('design:2', na, a), false, 'used once')
  assert.equal(nonces.verify('design:2', rotated, a), true)
  assert.equal(nonces.of('design:2', b), nb, 'the other project keeps its nonce')
  assert.equal(nonces.verify('design:2', nb, b), true)
  nonces.drop('design:2', a)
  assert.equal(nonces.verify('design:2', rotated, a), false)
  assert.equal(nonces.verify('design:2', nb, b), true, 'closing it in one project keeps the other open')
  // Every call names its project (R3-06): rotating or dropping in one never reaches the other.
  const again = nonces.of('design:2', a)
  assert.notEqual(again, rotated, 'a fresh one after a drop')
  nonces.rotate('design:2', a)
  assert.equal(nonces.verify('design:2', again, a), false)
  assert.equal(nonces.verify('design:2', nb, b), true)
  nonces.drop('design:2', b)
  assert.equal(nonces.verify('design:2', nb, b), false)
  assert.equal(nonces.verify('design:2', nonces.of('design:2', b), b), true)
  assert.equal(nonces.verify('unknown', 'nonce-1', a), false)
  assert.equal(nonces.verify('design:2', 7 as unknown as string, b), false)
})

test('R2-5: body approvals carry the nonce of their own workspace; a use of the same id elsewhere does not change it', async () => {
  const setup = await setupHost()
  const agent = await activeAgent(setup)
  const body = (await snapshot(setup, agent)).full!
  const design = body.approvals.find(approval => approval.id.startsWith('design:'))
  assert.ok(design !== undefined, 'the fixture has an open design approval')
  const root = setup.runtime.rootOf(agent.session)
  assert.equal(design.nonce, setup.runtime.nonces.of(design.id, root))
  assert.equal(setup.runtime.nonces.verify(design.id, design.nonce, root), true)
  assert.equal(setup.runtime.nonces.verify(design.id, design.nonce, 'C:/work/other'), false)
  setup.runtime.nonces.of(design.id, 'C:/work/other')
  setup.runtime.nonces.rotate(design.id, 'C:/work/other')
  setup.runtime.nonces.drop(design.id, 'C:/work/other')
  setup.runtime.rebuild(agent.session)
  await flush()
  assert.equal(setup.runtime.body(agent.session)!.approvals.find(approval => approval.id === design.id)?.nonce, design.nonce)
})

// ---- N1 (pass 4): the run start ---------------------------------------------------------------

test('N1: a run whose plan and tasks move to done after it started keeps its plan and complete tasks', async () => {
  const setup = await setupHost()
  const agent = await activeAgent(setup)
  setup.runtime.append(agent.session, 'plugin:aidlc/run', { id: 'run-1', kind: 'general', state: 'running', phase: 'implementation', goal: null, note: null })
  await flush()
  const started = liveOf(setup, agent).run!.started_at
  // The orchestrator closes every task of the plan and archives the plan, after the run started.
  setup.fs.advanceTo(Date.parse(started) + 60_000)
  const at = (rel: string): string => `${ROOT}/${rel}`
  const planned = TASK_SPECS.filter(spec => spec.id <= 46)
  for (const spec of planned) {
    setup.fs.remove(at(taskPath(spec)))
    setup.fs.write(at(taskPath(spec).replace('aidlc/tasks/', 'aidlc/tasks/done/')), taskFile({ ...spec, status: 'complete (commit 1f3a9c2, 2026-11-13)' }))
  }
  setup.fs.remove(at('aidlc/plans/plan-old-draft.md'))
  setup.fs.remove(at('aidlc/plans/plan-export-v2.md'))
  setup.fs.write(at('aidlc/plans/done/plan-export-v2.md'), PLAN.replace(/\nactive\n/u, '\ncomplete (2026-11-13)\n'))
  setup.runtime.append(agent.session, 'plugin:aidlc/run', { id: 'run-1', kind: 'general', state: 'finished', phase: null, goal: null, note: null })
  await setup.runtime.refresh(agent.session)
  await flush()
  const body = setup.runtime.body(agent.session)!
  assert.ok(body.plan !== null, 'the archived plan of this run is still shown')
  assert.match(body.plan.file, /plan-export-v2\.md$/u)
  assert.equal(body.plan.progress.complete, body.plan.progress.members)
  const ids = (body.tasks ?? []).map(task => task.id)
  assert.deepEqual(ids.slice(0, planned.length), planned.map(spec => spec.id))
  assert.ok((body.tasks ?? []).slice(0, planned.length).every(task => task.status === 'complete'))
})
