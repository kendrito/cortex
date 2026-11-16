// The agentActivity fold (MASTER-PLAN E.2 A12, D.2): identity on no change, counters, the
// activity sentence from arguments only (never file contents), recent capped at 12, inherited
// events ignored, the turn's end, tokens kept off the wire, and the projection definition.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { validateActivity } from '../../src/contract/index.js'
import type { EventLike } from '../../src/host/internal.js'
import {
  ACTIVITY_KEY, IDLE_ACTIVITY, activityProjection, describeTool, foldActivity, initialActivity, normalizeActivity, redact, shortPath,
} from '../../src/host/agents/activity.js'
import type { ActivityState } from '../../src/host/agents/activity.js'

let seq = 0
const ev = (type: string, data: unknown = {}, time = 1_000 + seq): EventLike => ({ type, data, time, seq: ++seq })
const fold = (events: EventLike[], from: ActivityState = initialActivity()): ActivityState => events.reduce(foldActivity, from)
const call = (name: string, args: unknown, callId = `c${String(seq + 1)}`): EventLike => ev('tool/call', { turn: 1, step: 1, callId, name, arguments: JSON.stringify(args) })
const result = (callId: string): EventLike => ev('tool/result', { turn: 1, step: 1, message: { role: 'tool', toolCallId: callId, content: [] } })

test('a turn: running, steps and tool calls counted, the activity follows the current call, completed at the end', () => {
  const start = ev('turn/start', { turn: 1 })
  const s = fold([start, ev('step/start', { turn: 1, step: 1 }), call('read', { file_path: 'C:/Users/someone/repo/backfill/resume.py' }, 'k1')])
  assert.equal(s.view.status, 'running')
  assert.equal(s.view.steps, 1)
  assert.equal(s.view.toolCalls, 1)
  assert.deepEqual(s.view.current && { tool: s.view.current.tool, text: s.view.current.text }, { tool: 'read', text: 'Reading backfill/resume.py' })
  assert.equal(s.view.startedAt, start.time)
  const done = fold([result('k1'), ev('step/start', { turn: 1, step: 2 }), ev('turn/end', { turn: 1, reason: { kind: 'completed' } })], s)
  assert.equal(done.view.current, null)
  assert.equal(done.view.steps, 2)
  assert.equal(done.view.status, 'completed')
  assert.equal(typeof done.view.endedAt, 'number')
  assert.equal(done.view.recent.length, 1)
  assert.equal(validateActivity(done.view).ok, true)
})

test('identity: an event that changes nothing returns the same state, and the view keeps its identity when only tokens move', () => {
  const s = fold([ev('turn/start', { turn: 1 })])
  for (const type of ['user/message', 'request/header', 'compaction/end', 'subagent/catalog', 'plugin:aidlc/tick']) {
    assert.equal(foldActivity(s, ev(type, {})), s, type)
  }
  // A tool result for another call changes nothing.
  const busy = foldActivity(s, call('bash', { command: 'ls' }, 'mine'))
  assert.equal(foldActivity(busy, result('other')), busy)
  // Tokens: a new state object, the same view object (no frame for an invisible change).
  const counted = foldActivity(busy, ev('assistant/message', { turn: 1, step: 1, usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 900, cacheWriteTokens: 0 } }))
  assert.notEqual(counted, busy)
  assert.equal(counted.view, busy.view)
  assert.equal(counted.tokens, 1_020)
  // The same sample again changes nothing; a retried step replaces its sample.
  const again = foldActivity(counted, ev('assistant/message', { turn: 1, step: 1, usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 900, cacheWriteTokens: 0 } }))
  assert.equal(again, counted)
  const replaced = foldActivity(counted, ev('assistant/message', { turn: 1, step: 1, usage: { inputTokens: 10, outputTokens: 5 } }))
  assert.equal(replaced.tokens, 15)
  const retried = fold([ev('llm/retry-started', { turn: 1, step: 1, retryId: 'r', retry: 1 }), ev('assistant/message', { turn: 1, step: 1, usage: { inputTokens: 10, outputTokens: 5 } })], replaced)
  assert.equal(retried.tokens, 30, 'after a retry starts, the retried attempt adds to the total')
  // A usage sample inside the stream (v2 settlement) counts too.
  const streamed = foldActivity(initialActivity(), ev('assistant/attempt', { turn: 2, step: 1, stream: [{ type: 'chunk', chunk: { type: 'text', text: 'x' } }, { type: 'chunk', chunk: { type: 'usage', usage: { inputTokens: 7, outputTokens: 3 } } }] }))
  assert.equal(streamed.tokens, 10)
})

test('the activity sentence comes from arguments only: no file contents, no results, short paths, secrets masked, 120 characters', () => {
  const secret = 'SUPER-SECRET-FILE-BODY with a password=hunter2'
  assert.equal(describeTool('write', { file_path: '/home/alex/project/src/app.py', content: secret }), 'Writing src/app.py')
  assert.equal(describeTool('edit', { file_path: 'C:\\Users\\alex\\repo\\a\\b.ts', old_string: secret, new_string: secret }), 'Editing a/b.ts')
  assert.equal(describeTool('apply_patch', { input: `*** Begin Patch\n*** Update File: src/export/writer.py\n@@\n-${secret}\n+x\n*** End Patch` }), 'Editing export/writer.py')
  assert.equal(describeTool('apply_patch', { input: '*** Begin Patch\n*** Add File: a.py\n+x\n*** Add File: b.py\n+y\n*** End Patch' }), 'Patching 2 files')
  assert.equal(describeTool('bash', { command: 'pytest tests/export -q', description: 'Running pytest tests/export -q' }), 'Running pytest tests/export -q')
  assert.equal(describeTool('bash', { command: 'API_KEY=sk-123456 curl -H "Authorization: Bearer abcdefghijkl" https://u:pw@host/x' }), 'Running API_KEY=… curl -H "Authorization: Bearer …" https://u:…@host/x')
  assert.equal(describeTool('aidlc_check', { gate: 'G-PLN' }), 'Checking Planning')
  assert.equal(describeTool('aidlc_task_write', { op: 'status', id: 42, status: 'in_progress' }), 'Setting Task 42 to in progress')
  assert.equal(describeTool('aidlc_handoff', { task: 42 }), 'Writing the handoff for Task 42')
  assert.equal(describeTool('job_output', { job_id: 'j1', wait: true }), 'Waiting for a background job')
  assert.equal(describeTool('some_tool', {}), 'Using some tool')
  const long = describeTool('subagent', { description: 'x'.repeat(400) })
  assert.equal(long.length, 120)
  assert.ok(long.endsWith('…'))
  // Malformed or still-streaming arguments describe the call by name.
  const s = foldActivity(initialActivity(), ev('tool/call', { turn: 1, step: 1, callId: 'k', name: 'read', arguments: '{"file_pa' }))
  assert.equal(s.view.current?.text, 'Reading')
  assert.equal(shortPath('/a/b/c/d.txt'), 'c/d.txt')
  assert.equal(redact('TOKEN=abc ls'), 'TOKEN=… ls')
  // Nothing of the secret reached the state.
  const after = fold([ev('turn/start', { turn: 1 }), call('write', { file_path: 'src/app.py', content: secret })])
  assert.doesNotMatch(JSON.stringify(after), /SUPER-SECRET|hunter2/u)
})

test('recent keeps the last 12 entries, newest last, and a repeated sentence is one entry', () => {
  let s = fold([ev('turn/start', { turn: 1 })])
  for (let i = 0; i < 20; i++) s = foldActivity(s, call('read', { file_path: `src/f${String(i)}.py` }))
  s = foldActivity(s, call('read', { file_path: 'src/f19.py' }))
  assert.equal(s.view.recent.length, 12)
  assert.equal(s.view.recent[11]!.text, 'Reading src/f19.py')
  assert.equal(s.view.recent[0]!.text, 'Reading src/f8.py')
  assert.equal(s.view.toolCalls, 21)
})

test('todo, compaction and retry give transient sentences; ends map to completed, interrupted and failed', () => {
  const todo = fold([ev('turn/start', { turn: 1 }), ev('todo/write', { todos: [{ content: 'Wire the flag', status: 'in_progress' }, { content: 'Docs', status: 'pending' }] })])
  assert.equal(todo.view.current?.text, 'Wire the flag')
  const busy = foldActivity(todo, call('bash', { description: 'Run tests' }, 'b'))
  assert.equal(foldActivity(busy, ev('todo/write', { todos: [{ content: 'Other', status: 'in_progress' }] })), busy, 'a call in flight keeps its sentence')
  const compact = foldActivity(todo, ev('compaction/start', { compactionId: 'x', turn: 1 }))
  assert.equal(compact.view.current?.text, 'Compacting the conversation')
  assert.equal(foldActivity(compact, ev('compaction/end', { compactionId: 'x', turn: 1 })).view.current, null)
  const retry = foldActivity(todo, ev('llm/retry-started', { turn: 1, step: 1 }))
  assert.equal(retry.view.current?.text, 'Retrying after a provider error')
  const end = (reason: unknown) => foldActivity(todo, ev('turn/end', { turn: 1, reason }))
  assert.equal(end({ kind: 'aborted', reason: 'user' }).view.status, 'interrupted')
  assert.equal(end({ kind: 'interrupted' }).view.status, 'interrupted')
  const failed = end({ kind: 'error', error: { message: 'Provider returned 500', code: 'UNKNOWN' } })
  assert.equal(failed.view.status, 'failed')
  assert.equal(failed.view.lastError, 'Provider returned 500')
  assert.equal(end({ kind: 'max-tokens' }).view.status, 'failed')
  assert.equal(end({ kind: 'blocked' }).view.status, 'failed')
  assert.equal(end({ kind: 'forked' }), todo, "a fork-seed closer is not this session's end")
  // A new turn clears the error and runs again.
  const next = foldActivity(failed, ev('turn/start', { turn: 2 }))
  assert.equal(next.view.status, 'running')
  assert.equal(next.view.lastError, null)
  assert.equal(next.view.startedAt, failed.view.startedAt)
})

test('events a fork or seed inherited are ignored', () => {
  seq = 0
  const start = activityProjection.init({}, 3)
  const s = fold([ev('turn/start', { turn: 1 }), call('read', { file_path: 'x' }), ev('turn/end', { turn: 1, reason: { kind: 'completed' } }), ev('turn/start', { turn: 2 })], start)
  assert.equal(s.view.toolCalls, 0)
  assert.equal(s.view.status, 'running')
})

test('the projection definition: key, version, summary false, the view is the contract shape, stored states normalize', () => {
  assert.equal(activityProjection.key, ACTIVITY_KEY)
  assert.equal(activityProjection.key, 'agentActivity')
  assert.equal(activityProjection.stateVersion, 1)
  assert.equal(activityProjection.wire?.summary, false)
  const s = fold([ev('turn/start', { turn: 1 }), call('grep', { pattern: 'x' })])
  const view = activityProjection.wire!.view(s)
  assert.equal(view, s.view)
  assert.deepEqual(Object.keys(view as object).sort(), ['current', 'endedAt', 'lastError', 'recent', 'startedAt', 'status', 'steps', 'toolCalls', 'v'])
  assert.equal(activityProjection.wire!.viewSchema.parse(view), view)
  assert.throws(() => activityProjection.wire!.viewSchema.parse({ ...s.view, extra: 1 }))
  // A valid stored state is kept as it is; junk is rebuilt, never thrown.
  const stored = JSON.parse(JSON.stringify(s)) as ActivityState
  const parsed = activityProjection.stateSchema.parse(stored)
  assert.equal(parsed, stored)
  assert.deepEqual(normalizeActivity(null), initialActivity())
  assert.deepEqual(normalizeActivity({ view: { v: 9 }, tokens: -1 }).view, IDLE_ACTIVITY)
  assert.equal(normalizeActivity({ view: { v: 9 }, tokens: -1 }).tokens, 0)
})
