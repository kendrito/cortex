import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyPatch, validateBody, validatePatch } from '../../src/contract/index.js'
import type { AidlcBody, AidlcSnapshot, Requirement, Task } from '../../src/contract/index.js'
import { deepEqual, diffBodies, diffList, reuse } from '../../src/snapshot/index.js'
import { generalSnapshot, requirement, task } from '../fixtures/contract/snapshots.js'

function bodyOf(snapshot: AidlcSnapshot): AidlcBody {
  const { session: _session, run: _run, detect: _detect, team: _team, ...body } = snapshot
  return body
}

test('diffList: upserts only changed or new items, removals, and an order only when needed', () => {
  const a = { id: 1, v: 'a' }
  const b = { id: 2, v: 'b' }
  const c = { id: 3, v: 'c' }
  assert.deepEqual(diffList([a, b, c], [a, b, c], x => x.id), { upsert: [], remove: [], order: null })
  assert.deepEqual(diffList([a, b, c], [a, { id: 2, v: 'B' }, c], x => x.id), { upsert: [{ id: 2, v: 'B' }], remove: [], order: null })
  assert.deepEqual(diffList([a, b, c], [a, c], x => x.id), { upsert: [], remove: [2], order: null })
  assert.deepEqual(diffList([a, b], [a, b, c], x => x.id), { upsert: [c], remove: [], order: null })
  assert.deepEqual(diffList([a, b, c], [c, a, b], x => x.id), { upsert: [], remove: [], order: [3, 1, 2] })
  assert.deepEqual(diffList([a, c], [a, b, c], x => x.id), { upsert: [b], remove: [], order: [1, 2, 3] })
})

test('unchanged bodies give no patch; only `at` and `rev` differing is no change', () => {
  const body = bodyOf(generalSnapshot())
  assert.equal(diffBodies(body, { ...structuredClone(body), at: '2026-11-13T15:00:00.000Z' }), null)
})

test('a whole-block change is one `set` entry and one block name', () => {
  const prev = bodyOf(generalSnapshot())
  const next = structuredClone(prev)
  next.health.guards.denied = 3
  next.done_count = 2
  const diff = diffBodies(prev, next)!
  assert.deepEqual(Object.keys(diff.patch.set!).sort(), ['done_count', 'health'])
  assert.deepEqual(diff.blocks, ['tasks', 'health'])
  assert.equal(diff.patch.tasks, undefined)
  assert.equal(diff.patch.requirements, undefined)
})

/** Seeded generator (mulberry32). */
function rng(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

test('property: 2,000 random edits; the patch validates, applies to prev, gives next (requirements: same set), and is minimal', () => {
  const random = rng(7)
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!
  let prev: AidlcBody = bodyOf(generalSnapshot())
  for (let i = 0; i < 2000; i++) {
    const next: AidlcBody = structuredClone(prev)
    const edits = 1 + Math.floor(random() * 3)
    for (let e = 0; e < edits; e++) {
      const tasks = next.tasks
      const r = random()
      if (r < 0.15 && tasks !== null && tasks.length > 0) tasks[Math.floor(random() * tasks.length)]!.title = `Title ${String(i)}`
      else if (r < 0.25 && tasks !== null && tasks.length > 1) tasks.splice(Math.floor(random() * tasks.length), 1)
      else if (r < 0.35 && tasks !== null) tasks.push(task(100 + Math.floor(random() * 300)))
      else if (r < 0.42 && tasks !== null && tasks.length > 1) tasks.reverse()
      else if (r < 0.47) next.tasks = random() < 0.5 ? null : []
      else if (r < 0.52 && next.tasks === null) next.tasks = [task(41), task(42)]
      else if (r < 0.6 && next.requirements !== null) next.requirements.push(requirement(Math.floor(random() * 9), pick(['passed', 'failed'] as const)))
      else if (r < 0.66 && next.requirements !== null && next.requirements.length > 0) next.requirements.splice(Math.floor(random() * next.requirements.length), 1)
      else if (r < 0.7) next.requirements = random() < 0.5 ? null : [requirement(0)]
      else if (r < 0.8) next.health.activity.events += 1
      else if (r < 0.85) next.now = null
      else if (r < 0.9) next.plan = next.plan === null ? null : { ...next.plan, title: `Plan ${String(i)}` }
      else if (tasks !== null && tasks.length > 0) tasks[0]!.gates[3]!.status = pick(['pass', 'fail', 'running'] as const)
    }
    // Ids must stay unique, as the builder guarantees.
    if (next.tasks !== null) next.tasks = next.tasks.filter((t, k, list) => list.findIndex(other => other.id === t.id) === k)
    if (next.requirements !== null) next.requirements = next.requirements.filter((q, k, list) => list.findIndex(other => other.id === q.id) === k)
    const diff = diffBodies(prev, next)
    if (diff === null) {
      assert.equal(deepEqual({ ...prev, at: '', rev: 0 }, { ...next, at: '', rev: 0 }) || requirementsSameSet(prev, next), true, `step ${String(i)}`)
      continue
    }
    const checked = validatePatch(diff.patch)
    assert.deepEqual(checked.ok ? [] : checked.problems, [], `step ${String(i)}`)
    const applied = applyPatch(prev, diff.patch)
    assert.deepEqual(applied.tasks, next.tasks, `tasks at step ${String(i)}`)
    assert.equal(requirementsSameSet(applied, next), true, `requirements at step ${String(i)}`)
    for (const key of ['workspace', 'kit', 'config', 'now', 'plan', 'approvals', 'health', 'done_count', 'tasks_omitted', 'campaign'] as const) {
      assert.deepEqual(applied[key], next[key], `${key} at step ${String(i)}`)
    }
    // Minimal: no upserted task or requirement equals its previous version.
    for (const item of diff.patch.tasks?.upsert ?? []) {
      const before = prev.tasks?.find((t: Task) => t.id === item.id)
      assert.equal(before !== undefined && deepEqual(before, item), false, `task ${String(item.id)} upserted unchanged`)
    }
    for (const item of diff.patch.requirements?.upsert ?? []) {
      const before = prev.requirements?.find((q: Requirement) => q.id === item.id)
      assert.equal(before !== undefined && deepEqual(before, item), false, `requirement ${item.id} upserted unchanged`)
    }
    assert.equal(validateBody(applied).ok, true)
    prev = applied
  }
})

function requirementsSameSet(a: AidlcBody, b: AidlcBody): boolean {
  if (a.requirements === null || b.requirements === null) return a.requirements === b.requirements
  const key = (list: Requirement[]): Requirement[] => [...list].sort((x, y) => (x.id < y.id ? -1 : 1))
  return deepEqual(key(a.requirements), key(b.requirements))
}

test('reuse: equal parts keep the previous objects; changed parts are new; arrays match by id', () => {
  const prev = bodyOf(generalSnapshot())
  const next = structuredClone(prev)
  next.tasks![2]!.title = 'Changed'
  next.tasks!.reverse()
  const merged = reuse(prev, next)
  assert.equal(merged.health, prev.health)
  assert.equal(merged.plan, prev.plan)
  const changed = merged.tasks!.find(t => t.id === 43)!
  assert.notEqual(changed, prev.tasks![2])
  assert.equal(changed.gates, prev.tasks![2]!.gates)
  assert.equal(merged.tasks!.find(t => t.id === 41), prev.tasks![0])
  assert.deepEqual(merged, next)
  assert.equal(reuse(prev, structuredClone(prev)), prev)
})
