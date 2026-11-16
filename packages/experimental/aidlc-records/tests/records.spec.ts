/** Validation, the 16 KiB cap, the writer service, the validated reader and the catalog entries. */

import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Context } from '@cortex/cordis'
import SessionStore, { appendPluginRecord, SessionId } from '@cortex/session'
import type { SessionEvent } from '@cortex/session'
import { collectPluginRecords } from '../../../../scripts/plugin-record-catalog.ts'
import AidlcRecords, {
  AIDLC_RECORD_CAPS, AIDLC_RECORD_MAX_BYTES, AIDLC_RECORD_TYPES, AidlcRecordError, aidlcRecordBytes, checkAidlcAgentTag,
  checkAidlcDetect, checkAidlcRecord, readAidlcRecord,
} from '../src/index.ts'
import type { AidlcAgentTag, AidlcDetect } from '../src/index.ts'

const TAG: AidlcAgentTag = {
  agentId: 'child-1', role: 'python-developer', display: 'Python developer', glyph: 'code', station: 'task:41',
  gate: 'implementation', attempt: 1, retryOf: null, handoffFrom: null, unit: null,
}
const DETECT: AidlcDetect = {
  kind: 'translation', pair: { from: 'C++', to: 'Rust' }, lines: 48_210, files: 312, score: 0.86,
  signals: ['You asked to port the code from one language to another.'], reversible: true,
  at: '2026-11-13T10:00:00Z', stopped: false,
}
const VALID: Record<string, unknown> = {
  'plugin:aidlc/activate': { on: true, by: 'user', reason: null },
  'plugin:aidlc/run': { id: 'run-1', kind: 'translation', state: 'waiting_human', phase: 'approval', goal: null, note: 'Design approval' },
  'plugin:aidlc/agent': { op: 'tag', agentId: 'child-1', tag: TAG, from: 'root' },
  'plugin:aidlc/detect': DETECT,
  'plugin:aidlc/tick': { rev: 7, blocks: ['tasks', 'health'] },
}

const reason = (type: string, data: unknown): string | undefined => {
  const result = checkAidlcRecord(type, data)
  return result.ok ? undefined : result.reason
}

describe('checkAidlcRecord', () => {
  it('accepts one valid payload of each type and reports its size', () => {
    for (const type of AIDLC_RECORD_TYPES) {
      expect(checkAidlcRecord(type, VALID[type])).toEqual({ ok: true, type, bytes: aidlcRecordBytes(VALID[type]) })
    }
  })

  it('accepts each agent operation with its required field, and tolerates unknown extra fields', () => {
    for (const data of [
      { op: 'end', agentId: 'a', outcome: 'done' },
      { op: 'end', agentId: 'a', outcome: 'failed' },
      { op: 'end', agentId: 'a', outcome: 'moved' },
      { op: 'move', agentId: 'a', to: null },
      { op: 'move', agentId: 'a', to: 'module:geom' },
      { op: 'handoff', agentId: 'a', from: 'b' },
      { op: 'tag', agentId: 'child-1', tag: TAG, future: { anything: 1 } },
    ]) expect(reason('plugin:aidlc/agent', data)).toBeUndefined()
    expect(reason('plugin:aidlc/detect', { ...DETECT, pair: null, kind: 'general', score: 0 })).toBeUndefined()
    expect(reason('plugin:aidlc/run', { ...(VALID['plugin:aidlc/run'] as object), phase: null })).toBeUndefined()
    expect(reason('plugin:aidlc/run', { ...(VALID['plugin:aidlc/run'] as object), phase: 'audit' })).toBeUndefined()
  })

  it.each([
    ['unknown type', 'plugin:aidlc/other', {}, 'unknown AIDLC record type'],
    ['non-JSON payload', 'plugin:aidlc/tick', undefined, 'not JSON-serializable'],
    ['cyclic payload', 'plugin:aidlc/tick', (() => { const o: Record<string, unknown> = {}; o.self = o; return o })(), 'not JSON-serializable'],
    ['array payload', 'plugin:aidlc/tick', [], 'must be an object'],
    ['activate.on', 'plugin:aidlc/activate', { on: 'yes', by: 'user', reason: null }, 'on must be'],
    ['activate.by', 'plugin:aidlc/activate', { on: true, by: 'model', reason: null }, 'by must be'],
    ['activate.reason', 'plugin:aidlc/activate', { on: true, by: 'user', reason: 'x'.repeat(401) }, 'reason must be'],
    ['run.id', 'plugin:aidlc/run', { id: '', kind: 'general', state: 'running', phase: null, goal: null, note: null }, 'id must be'],
    ['run.kind', 'plugin:aidlc/run', { id: 'r', kind: 'refactor', state: 'running', phase: null, goal: null, note: null }, 'kind must be'],
    ['run.state', 'plugin:aidlc/run', { id: 'r', kind: 'general', state: 'idle', phase: null, goal: null, note: null }, 'state is not'],
    ['run.phase', 'plugin:aidlc/run', { id: 'r', kind: 'general', state: 'running', phase: 'review', goal: null, note: null }, 'phase must be'],
    ['run.goal', 'plugin:aidlc/run', { id: 'r', kind: 'general', state: 'running', phase: null, goal: 3, note: null }, 'goal must be'],
    ['run.note', 'plugin:aidlc/run', { id: 'r', kind: 'general', state: 'running', phase: null, goal: null }, 'note must be'],
    ['agent.op', 'plugin:aidlc/agent', { op: 'spawn', agentId: 'a' }, 'op is not'],
    ['agent.agentId', 'plugin:aidlc/agent', { op: 'end', agentId: '', outcome: 'done' }, 'agentId must be'],
    ['agent.tag', 'plugin:aidlc/agent', { op: 'tag', agentId: 'a', tag: 'planner' }, 'tag must be an object'],
    ['agent.tag mismatch', 'plugin:aidlc/agent', { op: 'tag', agentId: 'a', tag: TAG }, 'tag.agentId must equal agentId'],
    ['agent.outcome', 'plugin:aidlc/agent', { op: 'end', agentId: 'a', outcome: 'ok' }, 'outcome must be'],
    ['agent.to', 'plugin:aidlc/agent', { op: 'move', agentId: 'a', to: 4 }, 'to must be'],
    ['agent.to empty', 'plugin:aidlc/agent', { op: 'move', agentId: 'a', to: '' }, 'to must be a non-empty string or null'],
    ['run.goal empty', 'plugin:aidlc/run', { id: 'r', kind: 'general', state: 'running', phase: null, goal: '', note: null }, 'goal must be a non-empty string or null'],
    ['agent.from', 'plugin:aidlc/agent', { op: 'handoff', agentId: 'a', from: '' }, 'from must be'],
    ['tag without tag', 'plugin:aidlc/agent', { op: 'tag', agentId: 'a' }, 'needs a tag'],
    ['end without outcome', 'plugin:aidlc/agent', { op: 'end', agentId: 'a' }, 'needs an outcome'],
    ['move without to', 'plugin:aidlc/agent', { op: 'move', agentId: 'a' }, 'needs a destination'],
    ['handoff without from', 'plugin:aidlc/agent', { op: 'handoff', agentId: 'a' }, 'needs a source'],
    ['tick.rev', 'plugin:aidlc/tick', { rev: -1, blocks: [] }, 'rev must be'],
    ['tick.rev fraction', 'plugin:aidlc/tick', { rev: 1.5, blocks: [] }, 'rev must be'],
    ['tick.blocks name', 'plugin:aidlc/tick', { rev: 1, blocks: ['body'] }, 'blocks must'],
    ['tick.blocks repeat', 'plugin:aidlc/tick', { rev: 1, blocks: ['now', 'now'] }, 'blocks must'],
    ['tick.blocks type', 'plugin:aidlc/tick', { rev: 1, blocks: 'now' }, 'blocks must'],
  ])('rejects %s', (_name, type, data, message) => {
    expect(reason(type, data)).toContain(message)
  })

  it.each([
    ['not an object', null, 'tag must be an object'],
    ['agentId', { ...TAG, agentId: 1 }, 'tag.agentId'],
    ['role', { ...TAG, role: '' }, 'tag.role'],
    ['display', { ...TAG, display: 'x'.repeat(AIDLC_RECORD_CAPS.name + 1) }, 'tag.display'],
    ['glyph', { ...TAG, glyph: 'robot' }, 'tag.glyph'],
    ['station', { ...TAG, station: 42 }, 'tag.station'],
    ['gate', { ...TAG, gate: 'G-IMP' }, 'tag.gate'],
    ['attempt', { ...TAG, attempt: 0 }, 'tag.attempt'],
    ['retryOf', { ...TAG, retryOf: 1 }, 'tag.retryOf'],
    ['handoffFrom', { ...TAG, handoffFrom: false }, 'tag.handoffFrom'],
    ['unit', { ...TAG, unit: 'x'.repeat(AIDLC_RECORD_CAPS.id + 1) }, 'tag.unit'],
    ['empty station', { ...TAG, station: '' }, 'tag.station must be a non-empty string or null'],
    ['empty retryOf', { ...TAG, retryOf: '' }, 'tag.retryOf must be a non-empty string or null'],
    ['empty handoffFrom', { ...TAG, handoffFrom: '' }, 'tag.handoffFrom must be a non-empty string or null'],
    ['empty unit', { ...TAG, unit: '' }, 'tag.unit must be a non-empty string or null'],
  ])('rejects an agent tag with a bad %s', (_name, tag, message) => {
    expect(checkAidlcAgentTag(tag)).toContain(message)
    expect(checkAidlcAgentTag({ ...TAG, gate: null })).toBeUndefined()
  })

  it.each([
    ['not an object', [], 'detect must be an object'],
    ['kind', { ...DETECT, kind: 'port' }, 'detect.kind'],
    ['pair', { ...DETECT, pair: { from: 'C++' } }, 'detect.pair'],
    ['lines', { ...DETECT, lines: -1 }, 'detect.lines'],
    ['files', { ...DETECT, files: 1.5 }, 'detect.files'],
    ['score', { ...DETECT, score: 1.2 }, 'detect.score'],
    ['score type', { ...DETECT, score: '0.9' }, 'detect.score'],
    ['signals count', { ...DETECT, signals: Array.from({ length: 13 }, () => 'x') }, 'detect.signals'],
    ['signals item', { ...DETECT, signals: [3] }, 'detect.signals'],
    ['reversible', { ...DETECT, reversible: 'yes' }, 'detect.reversible'],
    ['at', { ...DETECT, at: '2026-11-13 10:00' }, 'detect.at'],
    ['stopped', { ...DETECT, stopped: null }, 'detect.stopped'],
  ])('rejects a detection with a bad %s', (_name, detect, message) => {
    expect(checkAidlcDetect(detect)).toContain(message)
  })

  it('refuses a payload over 16 KiB counted in UTF-8 bytes', () => {
    // Three-byte characters: under the cap in UTF-16 code units, over it in bytes.
    const note = '€'.repeat(5_600)
    const data = { id: 'r', kind: 'general', state: 'running', phase: null, goal: null, note }
    expect(JSON.stringify(data).length).toBeLessThan(AIDLC_RECORD_MAX_BYTES)
    expect(reason('plugin:aidlc/run', data)).toContain('over the 16384 byte cap')
    expect(aidlcRecordBytes({ a: '€' })).toBe(11)
  })
})

describe('ctx.aidlcRecords', () => {
  async function mount(): Promise<Context> {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(AidlcRecords)
    return ctx
  }

  it('appends a validated ignorable record and reads it back', async () => {
    const ctx = await mount()
    const session = ctx.sessions.create(SessionId('aidlc-write'))
    const seq = ctx.aidlcRecords.append(session, 'plugin:aidlc/tick', { rev: 3, blocks: ['now'] })
    const committed: unknown[] = []
    ctx.on('session/event', (_session, event) => { committed.push(ctx.aidlcRecords.read(event)) })
    ctx.aidlcRecords.append(session, 'plugin:aidlc/activate', { on: true, by: 'user', reason: null })
    expect(seq).toBe(0)
    expect(committed).toEqual([{ type: 'plugin:aidlc/activate', seq: 1, time: expect.any(Number) as number, data: { on: true, by: 'user', reason: null } }])
    await ctx.fiber.dispose()
  })

  it('refuses an invalid or oversized payload and leaves the log unchanged', async () => {
    const ctx = await mount()
    const session = ctx.sessions.create(SessionId('aidlc-refuse'))
    // @ts-expect-error -- a caller outside the type system can pass a malformed payload.
    expect(() => ctx.aidlcRecords.append(session, 'plugin:aidlc/tick', { rev: 'one', blocks: [] }))
      .toThrow(AidlcRecordError)
    expect(() => ctx.aidlcRecords.append(session, 'plugin:aidlc/run', {
      id: 'r', kind: 'general', state: 'running', phase: null, goal: null, note: 'x'.repeat(AIDLC_RECORD_MAX_BYTES),
    })).toThrow('AIDLC record refused: plugin:aidlc/run:')
    expect(session.seq).toBe(0)
    const error = new AidlcRecordError('plugin:aidlc/tick', 'why')
    expect([error.name, error.type, error.reason]).toEqual(['AidlcRecordError', 'plugin:aidlc/tick', 'why'])
    await ctx.fiber.dispose()
  })
})

describe('readAidlcRecord', () => {
  it('skips ordinary events, other plugin records, and stored AIDLC payloads that fail validation', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    const events: SessionEvent[] = []
    ctx.on('session/event', (_session, event) => { events.push(event) })
    const session = ctx.sessions.create(SessionId('aidlc-read'))
    session.append('turn/start', { turn: 1 })
    // @ts-expect-error -- another package's record, undeclared in this test's map.
    appendPluginRecord(session, 'plugin:other/entry', { rev: 1, blocks: [] })
    // An older build wrote a malformed tick; readers skip it instead of trusting it.
    // @ts-expect-error -- simulate a stored payload outside the declared shape.
    appendPluginRecord(session, 'plugin:aidlc/tick', { rev: 'one' })
    appendPluginRecord(session, 'plugin:aidlc/detect', DETECT)
    expect(events.map(event => readAidlcRecord(event)?.type)).toEqual([undefined, undefined, undefined, 'plugin:aidlc/detect'])
    await ctx.fiber.dispose()
  })
})

describe('plugin record catalog', () => {
  // Scans the whole checkout: about 5.6 s on a cold run, over vitest's 5 s default.
  it('lists the five AIDLC records under this package', { timeout: 30_000 }, () => {
    const records = collectPluginRecords(resolve(import.meta.dirname, '../../../..'))
      .filter(record => record.name.startsWith('plugin:aidlc/'))
    expect(records.map(record => record.name).sort()).toEqual([...AIDLC_RECORD_TYPES].sort())
    expect(new Set(records.map(record => record.owner))).toEqual(new Set(['@cortex/experimental-aidlc']))
    expect(records.every(record => record.doc.length > 0 && record.source === 'packages/experimental/aidlc-records/src/index.ts')).toBe(true)
  })
})
