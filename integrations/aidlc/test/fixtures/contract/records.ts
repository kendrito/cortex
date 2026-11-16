/**
 * Record fixtures: one valid payload per type, extra valid variants, and invalid payloads. The
 * parity test runs the contract validator and the records package validator over all of them.
 */

import type { AgentTag, AidlcRecords, AidlcRecordType } from '../../../src/contract/index.js'

export const TAG: AgentTag = {
  agentId: 'child-1', role: 'python-developer', display: 'Python developer', glyph: 'code', station: 'task:41',
  gate: 'implementation', attempt: 1, retryOf: null, handoffFrom: null, unit: null,
}

export const VALID_RECORDS: { [K in AidlcRecordType]: AidlcRecords[K] } = {
  'plugin:aidlc/activate': { on: true, by: 'auto', reason: 'The request asks for a planned, multi-step feature.' },
  'plugin:aidlc/run': { id: 'run-1', kind: 'general', state: 'running', phase: 'intake', goal: 'goal-1', note: null },
  'plugin:aidlc/agent': { op: 'tag', agentId: 'child-1', tag: TAG, from: 'root' },
  'plugin:aidlc/detect': {
    kind: 'translation', pair: { from: 'C++', to: 'Rust' }, lines: 48_210, files: 312, score: 0.86,
    signals: ['You asked to port the code from one language to another.'], reversible: true, at: '2026-11-13T10:00:00.000Z', stopped: false,
  },
  'plugin:aidlc/tick': { rev: 1, blocks: ['tasks', 'now'] },
}

/** [type, payload, valid] triples; validity is the same for both validators. Valid cases also seed the mutation test. */
export const RECORD_CASES: [string, unknown, boolean][] = [
  ...Object.entries(VALID_RECORDS).map(([type, data]): [string, unknown, boolean] => [type, data, true]),
  ['plugin:aidlc/run', { ...VALID_RECORDS['plugin:aidlc/run'], state: 'paused', note: 'Paused by a person.', code: 'person' }, true],
  ['plugin:aidlc/run', { ...VALID_RECORDS['plugin:aidlc/run'], code: 'x'.repeat(80) }, true],
  ['plugin:aidlc/run', { ...VALID_RECORDS['plugin:aidlc/run'], code: '' }, false],
  ['plugin:aidlc/run', { ...VALID_RECORDS['plugin:aidlc/run'], code: 'x'.repeat(81) }, false],
  ['plugin:aidlc/run', { ...VALID_RECORDS['plugin:aidlc/run'], code: null }, false],
  ['plugin:aidlc/run', { ...VALID_RECORDS['plugin:aidlc/run'], code: 7 }, false],
  ['plugin:aidlc/agent', { op: 'end', agentId: 'a', outcome: 'failed' }, true],
  ['plugin:aidlc/agent', { op: 'end', agentId: 'a', outcome: 'moved' }, true],
  ['plugin:aidlc/agent', { op: 'move', agentId: 'a', to: null }, true],
  ['plugin:aidlc/agent', { op: 'move', agentId: 'a', to: 'module:geom' }, true],
  ['plugin:aidlc/agent', { op: 'handoff', agentId: 'a', from: 'b' }, true],
  ['plugin:aidlc/agent', { op: 'tag', agentId: 'child-1', tag: { ...TAG, future: 1 }, extra: true }, true],
  ['plugin:aidlc/detect', { ...VALID_RECORDS['plugin:aidlc/detect'], pair: null, kind: 'general', score: 0, newer: 'field' }, true],
  ['plugin:aidlc/detect', { ...VALID_RECORDS['plugin:aidlc/detect'], pair: { from: 'C', to: 'Rust', note: 'x' } }, true],
  ['plugin:aidlc/run', { ...VALID_RECORDS['plugin:aidlc/run'], phase: 'approval', state: 'waiting_human' }, true],
  ['plugin:aidlc/run', { ...VALID_RECORDS['plugin:aidlc/run'], phase: null, kind: 'translation', state: 'cancelled' }, true],
  ['plugin:aidlc/tick', { rev: 0, blocks: [] }, true],
  ['plugin:aidlc/activate', { on: false, by: 'user', reason: null }, true],

  ['plugin:aidlc/unknown', {}, false],
  ['plugin:aidlc/tick', null, false],
  ['plugin:aidlc/tick', [], false],
  ['plugin:aidlc/tick', 'tick', false],
  ['plugin:aidlc/activate', { on: 'yes', by: 'user', reason: null }, false],
  ['plugin:aidlc/activate', { on: true, by: 'model', reason: null }, false],
  ['plugin:aidlc/activate', { on: true, by: 'user' }, false],
  ['plugin:aidlc/activate', { on: true, by: 'user', reason: 'x'.repeat(401) }, false],
  ['plugin:aidlc/run', { ...VALID_RECORDS['plugin:aidlc/run'], id: '' }, false],
  ['plugin:aidlc/run', { ...VALID_RECORDS['plugin:aidlc/run'], kind: 'refactor' }, false],
  ['plugin:aidlc/run', { ...VALID_RECORDS['plugin:aidlc/run'], state: 'idle' }, false],
  ['plugin:aidlc/run', { ...VALID_RECORDS['plugin:aidlc/run'], phase: 'G-IMP' }, false],
  ['plugin:aidlc/run', { ...VALID_RECORDS['plugin:aidlc/run'], goal: 3 }, false],
  ['plugin:aidlc/agent', { op: 'spawn', agentId: 'a' }, false],
  ['plugin:aidlc/agent', { op: 'end', agentId: '', outcome: 'done' }, false],
  ['plugin:aidlc/agent', { op: 'tag', agentId: 'a', tag: TAG }, false],
  ['plugin:aidlc/agent', { op: 'tag', agentId: 'a' }, false],
  ['plugin:aidlc/agent', { op: 'end', agentId: 'a' }, false],
  ['plugin:aidlc/agent', { op: 'move', agentId: 'a' }, false],
  ['plugin:aidlc/agent', { op: 'handoff', agentId: 'a' }, false],
  ['plugin:aidlc/agent', { op: 'handoff', agentId: 'a', from: '' }, false],
  ['plugin:aidlc/agent', { op: 'end', agentId: 'a', outcome: 'ok' }, false],
  ['plugin:aidlc/agent', { op: 'move', agentId: 'a', to: 4 }, false],
  ['plugin:aidlc/agent', { op: 'tag', agentId: 'child-1', tag: { ...TAG, attempt: 0 } }, false],
  ['plugin:aidlc/agent', { op: 'tag', agentId: 'child-1', tag: { ...TAG, glyph: 'robot' } }, false],
  ['plugin:aidlc/agent', { op: 'tag', agentId: 'child-1', tag: { ...TAG, gate: 'G-IMP' } }, false],
  ['plugin:aidlc/agent', { op: 'tag', agentId: 'child-1', tag: { ...TAG, display: '' } }, false],
  // Nullable ids are null or non-empty: an empty string is never "no agent", "no station" or "no goal".
  ['plugin:aidlc/agent', { op: 'tag', agentId: 'child-1', tag: { ...TAG, station: '' } }, false],
  ['plugin:aidlc/agent', { op: 'tag', agentId: 'child-1', tag: { ...TAG, retryOf: '' } }, false],
  ['plugin:aidlc/agent', { op: 'tag', agentId: 'child-1', tag: { ...TAG, handoffFrom: '' } }, false],
  ['plugin:aidlc/agent', { op: 'tag', agentId: 'child-1', tag: { ...TAG, unit: '' } }, false],
  ['plugin:aidlc/agent', { op: 'move', agentId: 'a', to: '' }, false],
  ['plugin:aidlc/run', { ...VALID_RECORDS['plugin:aidlc/run'], goal: '' }, false],
  ['plugin:aidlc/agent', { op: 'tag', agentId: 'child-1', tag: { ...TAG, station: 'x', retryOf: 'd0', handoffFrom: 'p1', unit: 'u' } }, true],
  ['plugin:aidlc/detect', { ...VALID_RECORDS['plugin:aidlc/detect'], score: 1.2 }, false],
  ['plugin:aidlc/detect', { ...VALID_RECORDS['plugin:aidlc/detect'], score: Number.NaN }, false],
  ['plugin:aidlc/detect', { ...VALID_RECORDS['plugin:aidlc/detect'], at: '2026-11-13 10:00' }, false],
  ['plugin:aidlc/detect', { ...VALID_RECORDS['plugin:aidlc/detect'], pair: { from: 'C++' } }, false],
  ['plugin:aidlc/detect', { ...VALID_RECORDS['plugin:aidlc/detect'], signals: Array.from({ length: 13 }, () => 's') }, false],
  ['plugin:aidlc/detect', { ...VALID_RECORDS['plugin:aidlc/detect'], lines: -1 }, false],
  ['plugin:aidlc/tick', { rev: -1, blocks: [] }, false],
  ['plugin:aidlc/tick', { rev: 1, blocks: ['body'] }, false],
  ['plugin:aidlc/tick', { rev: 1, blocks: ['now', 'now'] }, false],
  // Over 16 KiB in UTF-8 bytes while under it in UTF-16 code units.
  ['plugin:aidlc/run', { ...VALID_RECORDS['plugin:aidlc/run'], note: '€'.repeat(5_600) }, false],
]
