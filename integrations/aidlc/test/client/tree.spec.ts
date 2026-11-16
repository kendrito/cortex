/**
 * The live agent tree joined in the client (MASTER-PLAN A.3 "Live agent tree", A.4 AgentNode, D.1): edges
 * from the parent's catalog, status and activity from each child's own `agentActivity`, tokens, model,
 * role tags; a tag with no catalog row yet is drawn at once; an activity-only change re-creates only that
 * agent's node; activity text changes at most once per 250 ms per agent; children the client holds
 * nothing for are reported once for a projections read.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { validateNode } from '../../src/contract/index.js'
import type { AgentActivity, AgentTag, AidlcLive } from '../../src/contract/index.js'
import type { ListState, ProjectionRow, SessionRow } from '../../src/client/ctx.js'
import { ACTIVITY_THROTTLE_MS, TreeBuilder } from '../../src/client/tree.js'
import { snapshotAt, split } from './helpers.js'

const base = split(snapshotAt('scn=general&at=24')).live
const T0 = 1_700_000_000_000

function tag(agentId: string, role = 'developer', display = 'Developer'): AgentTag {
  return { agentId, role, display, glyph: 'code', station: 'task:41', gate: null, attempt: 1, retryOf: null, handoffFrom: null, unit: null }
}
function live(tags: AgentTag[]): AidlcLive {
  return { ...base, team: { live: tags, history: [], edges: [], registry: [] } }
}
function act(status: AgentActivity['status'], text: string | null, extra: Partial<AgentActivity> = {}): AgentActivity {
  return { v: 1, status, current: text === null ? null : { tool: 'read', text, since: T0 }, steps: 3, toolCalls: 2, startedAt: T0 - 5000, endedAt: null, lastError: null, recent: [], ...extra }
}
function row(values: Record<string, unknown>): ProjectionRow { return { state: 'ready', values } }

function list(children: Record<string, Record<string, unknown>>, rootValues: Record<string, unknown> = {}, catalog = Object.keys(children)): ListState {
  const projectionsBySession: Record<string, ProjectionRow> = { root: row({ ...rootValues, subagentCatalog: catalog.map((id, i) => ({ id, createdAt: T0 - 1000 + i, mode: 'one-shot', label: `child ${id}` })) }) }
  const byId: Record<string, SessionRow> = { root: { displayTitle: 'Root' } }
  for (const [id, v] of Object.entries(children)) { projectionsBySession[id] = row(v); byId[id] = { displayTitle: id, parentId: 'root', origin: 'subagent' } }
  return { byId, projectionsBySession }
}
const META = { running: true, modelLabel: 'flash' }

describe('the join', () => {
  it('builds root and children from the catalog, activity, tokens, model and tags', () => {
    const b = new TreeBuilder('root')
    const l = list({
      a: { agentActivity: act('running', 'Reading src/a.ts'), tokenUsage: { uncachedInputTokens: 100, outputTokens: 20, cacheReadTokens: 900, cacheWriteTokens: 5 }, modelSelection: { next: { model: 'flash-1017' }, lastUsed: null } },
      b: { agentActivity: act('completed', null, { endedAt: T0 - 10 }) },
    })
    const { tree, missing } = b.build(l, live([tag('a')]), META, T0)
    assert.ok(tree)
    assert.equal(tree.id, 'root'); assert.equal(tree.depth, 0); assert.equal(tree.status, 'running'); assert.equal(tree.model, 'flash')
    assert.deepEqual(tree.children.map(c => c.id), ['a', 'b'])
    const [a, c] = tree.children
    assert.equal(a!.status, 'running'); assert.equal(a!.activity?.text, 'Reading src/a.ts'); assert.equal(a!.tokens, 1025); assert.equal(a!.model, 'flash-1017')
    assert.equal(a!.tag?.role, 'developer'); assert.equal(a!.label, 'Developer'); assert.equal(a!.parentId, 'root'); assert.equal(a!.depth, 1)
    assert.equal(c!.status, 'completed'); assert.equal(c!.endedAt, T0 - 10); assert.equal(c!.label, 'child b')
    assert.deepEqual(missing, [])
    const v = validateNode(tree)
    assert.ok(v.ok, v.ok ? '' : v.problems.join('; '))
  })

  it('external rows and rows that name another parent are not children', () => {
    const b = new TreeBuilder('root')
    const l = list({ a: { agentActivity: act('running', 'x') }, e: {} })
    const ext: ListState = {
      byId: { ...l.byId, moved: { parentId: 'elsewhere' } },
      projectionsBySession: { ...l.projectionsBySession, root: row({ subagentCatalog: [{ id: 'a', createdAt: 1, mode: 'one-shot' }, { id: 'e', createdAt: 2, mode: 'external' }, { id: 'moved', createdAt: 3, mode: 'one-shot' }] }) },
    }
    const { tree } = b.build(ext, live([]), META, T0)
    assert.deepEqual(tree!.children.map(c => c.id), ['a'])
  })

  it('a tag the catalog does not show yet is drawn at once as provisioning', () => {
    const b = new TreeBuilder('root')
    const { tree } = b.build(list({}), live([tag('new-1', 'tester', 'Test author')]), META, T0)
    assert.deepEqual(tree!.children.map(c => [c.id, c.status, c.label]), [['new-1', 'provisioning', 'Test author']])
  })

  it('the root waits while its children work and it is idle', () => {
    const b = new TreeBuilder('root')
    const { tree } = b.build(list({ a: { agentActivity: act('running', 'x') } }, { agentActivity: act('idle', null) }), live([]), { running: false, modelLabel: null }, T0)
    assert.equal(tree!.status, 'waiting')
  })

  it('an interrupted turn is passed on as interrupted, for the root and for a child, with no activity left (L3-av1)', () => {
    const b = new TreeBuilder('root')
    const team = live([tag('a')])
    // the turn runs: both work and say what they do
    const running = list({ a: { agentActivity: act('running', 'Editing parser.rs') } }, { agentActivity: act('running', 'Reading the process flow') })
    const before = b.build(running, team, META, T0).tree!
    assert.deepEqual([before.status, before.children[0]!.status], ['running', 'running'])
    // turn/end interrupted: the fold clears the current activity and sets the end time
    const ended = { endedAt: T0 + 900 }
    const stopped = list({ a: { agentActivity: act('interrupted', null, ended) } }, { agentActivity: act('interrupted', null, ended) })
    // the list row can still say running for a moment (or for long, L3-av1): the committed activity wins
    const after = b.build(stopped, team, { running: true, modelLabel: 'flash' }, T0 + 1000).tree!
    assert.equal(after.status, 'interrupted', 'the root never reads running or waiting after an interrupted turn')
    assert.equal(after.activity, null, 'no activity sentence is left on the root')
    assert.equal(after.endedAt, T0 + 900)
    assert.equal(after.children[0]!.status, 'interrupted')
    assert.equal(after.children[0]!.activity, null)
    // and it stays so on later builds with nothing new
    const later = b.build(stopped, team, { running: true, modelLabel: 'flash' }, T0 + 60_000).tree!
    assert.equal(later, after, 'the same tree object while nothing changes')
  })

  it('without an activity projection the status falls back to the list and the timing', () => {
    const b = new TreeBuilder('root')
    const l = list({ run: {}, ok: { subagentTiming: { settledMs: 5, lastTurnCompleted: true } }, bad: { subagentTiming: { settledMs: 5, lastTurnCompleted: false } } })
    const rows = { ...l.byId, run: { ...l.byId.run, running: true } }
    const { tree } = b.build({ ...l, byId: rows }, live([]), META, T0)
    assert.deepEqual(tree!.children.map(c => c.status), ['running', 'completed', 'failed'])
  })

  it('children the client holds nothing for are reported for one read', () => {
    const b = new TreeBuilder('root')
    const l = list({ a: {} }, {}, ['a', 'ghost'])
    const { missing, tree } = b.build(l, live([]), META, T0)
    assert.deepEqual(missing, ['ghost'])
    assert.equal(tree!.children[1]!.status, 'provisioning')
  })
})

describe('identity (D.1: an activity-only frame re-renders only that agent)', () => {
  it('an unchanged build returns the very same tree', () => {
    const b = new TreeBuilder('root')
    const l = list({ a: { agentActivity: act('running', 'x') }, b: { agentActivity: act('running', 'y') } })
    const lv = live([tag('a'), tag('b')])
    const first = b.build(l, lv, META, T0).tree
    const again = b.build({ ...l, projectionsBySession: { ...l.projectionsBySession } }, lv, META, T0 + 1000).tree
    assert.equal(again, first)
  })

  it('a change of one child replaces that child, the root and the children list, and keeps the sibling', () => {
    const b = new TreeBuilder('root')
    const l = list({ a: { agentActivity: act('running', 'x') }, b: { agentActivity: act('running', 'y') } })
    const lv = live([tag('a'), tag('b')])
    const first = b.build(l, lv, META, T0).tree!
    const l2 = { ...l, projectionsBySession: { ...l.projectionsBySession, a: row({ agentActivity: act('running', 'x2', { steps: 9 }) }) } }
    const next = b.build(l2, lv, META, T0 + 1000).tree!
    assert.notEqual(next, first)
    assert.notEqual(next.children[0], first.children[0])
    assert.equal(next.children[1], first.children[1], 'the sibling keeps its identity')
  })
})

describe('activity throttle (250 ms per agent, latest wins)', () => {
  it('holds a change inside 250 ms, says when it is due, then shows the latest', () => {
    const b = new TreeBuilder('root')
    const lv = live([tag('a')])
    const at = (text: string): ListState => list({ a: { agentActivity: act('running', text) } })
    assert.equal(b.build(at('one'), lv, META, T0).tree!.children[0]!.activity?.text, 'one')
    const r2 = b.build(at('two'), lv, META, T0 + 100)
    assert.equal(r2.tree!.children[0]!.activity?.text, 'one', 'held')
    assert.equal(r2.dueAt, T0 + ACTIVITY_THROTTLE_MS)
    const r3 = b.build(at('three'), lv, META, T0 + 200)
    assert.equal(r3.tree!.children[0]!.activity?.text, 'one')
    const r4 = b.build(at('three'), lv, META, T0 + ACTIVITY_THROTTLE_MS)
    assert.equal(r4.tree!.children[0]!.activity?.text, 'three', 'the latest, not the one in between')
    assert.equal(r4.dueAt, null)
  })

  it('agents are throttled independently', () => {
    const b = new TreeBuilder('root')
    const lv = live([tag('a'), tag('b')])
    b.build(list({ a: { agentActivity: act('running', 'a1') }, b: { agentActivity: act('running', 'b1') } }), lv, META, T0)
    const r = b.build(list({ a: { agentActivity: act('running', 'a2') }, b: { agentActivity: act('running', 'b1') } }), lv, META, T0 + 300)
    assert.equal(r.tree!.children[0]!.activity?.text, 'a2')
    assert.equal(r.tree!.children[1]!.activity?.text, 'b1')
  })

  it('caps the activity sentence at 120 characters', () => {
    const b = new TreeBuilder('root')
    const long = 'x'.repeat(300)
    const t = b.build(list({ a: { agentActivity: act('running', long) } }), live([]), META, T0).tree!
    assert.equal(t.children[0]!.activity!.text.length, 120)
  })
})
