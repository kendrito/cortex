// The contract's record shapes and validator against the records package that declares them in
// PluginRecordMap (packages/experimental/aidlc-records/src/payloads.ts, which has no imports). The
// type checks below run in `npm run typecheck`; the value checks run here.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  AGENT_GLYPHS, BODY_BLOCKS, GATE_KEYS, RECORD_CAPS, RECORD_MAX_BYTES, RECORD_TYPES, RUN_STATES, validateRecord,
} from '../../src/contract/index.js'
import type { AgentTag, AidlcRecords, BodyBlock, Detect, GateKey, RunState } from '../../src/contract/index.js'
import {
  AIDLC_AGENT_GLYPHS, AIDLC_BODY_BLOCKS, AIDLC_GATE_KEYS, AIDLC_RECORD_CAPS, AIDLC_RECORD_MAX_BYTES, AIDLC_RECORD_TYPES, AIDLC_RUN_STATES,
  checkAidlcRecord,
} from '../../../../packages/experimental/aidlc-records/src/payloads.js'
import type {
  AidlcAgentTag, AidlcBodyBlock, AidlcDetect, AidlcGateKey, AidlcRecordPayloads, AidlcRunState,
} from '../../../../packages/experimental/aidlc-records/src/payloads.js'
import { RECORD_CASES, VALID_RECORDS } from '../fixtures/contract/records.js'

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
const typesMatch: [
  Same<AidlcRecords['plugin:aidlc/activate'], AidlcRecordPayloads['plugin:aidlc/activate']>,
  Same<AidlcRecords['plugin:aidlc/run'], AidlcRecordPayloads['plugin:aidlc/run']>,
  Same<AidlcRecords['plugin:aidlc/agent'], AidlcRecordPayloads['plugin:aidlc/agent']>,
  Same<AidlcRecords['plugin:aidlc/detect'], AidlcRecordPayloads['plugin:aidlc/detect']>,
  Same<AidlcRecords['plugin:aidlc/tick'], AidlcRecordPayloads['plugin:aidlc/tick']>,
  Same<keyof AidlcRecords, keyof AidlcRecordPayloads>,
  Same<AgentTag, AidlcAgentTag>, Same<Detect, AidlcDetect>, Same<GateKey, AidlcGateKey>, Same<RunState, AidlcRunState>,
  Same<BodyBlock, AidlcBodyBlock>,
] = [true, true, true, true, true, true, true, true, true, true, true]

test('record types, caps and enumerations are identical in both places', () => {
  assert.ok(typesMatch.every(Boolean))
  assert.deepEqual([...RECORD_TYPES], [...AIDLC_RECORD_TYPES])
  assert.equal(RECORD_MAX_BYTES, AIDLC_RECORD_MAX_BYTES)
  assert.deepEqual({ ...RECORD_CAPS }, { ...AIDLC_RECORD_CAPS })
  assert.deepEqual([...BODY_BLOCKS], [...AIDLC_BODY_BLOCKS])
  assert.deepEqual([...GATE_KEYS], [...AIDLC_GATE_KEYS])
  assert.deepEqual([...RUN_STATES], [...AIDLC_RUN_STATES])
  assert.deepEqual([...AGENT_GLYPHS], [...AIDLC_AGENT_GLYPHS])
})

test('both validators agree on every fixture case', () => {
  for (const [type, data, expected] of RECORD_CASES) {
    const ours = validateRecord(type, data)
    const theirs = checkAidlcRecord(type, data)
    const label = `${type} ${JSON.stringify(data)?.slice(0, 120) ?? String(data)}`
    assert.equal(ours.ok, expected, `contract: ${label} ${ours.ok ? '' : ours.problems.join('; ')}`)
    assert.equal(theirs.ok, expected, `records package: ${label} ${theirs.ok ? '' : theirs.reason}`)
    if (ours.ok && theirs.ok) assert.equal(ours.bytes, theirs.bytes)
  }
})

/** Seeded generator (mulberry32), so a failure reproduces. */
function mulberry(seed: number): () => number {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
}

const SAMPLES: unknown[] = [
  null, true, false, 0, 1, 2, -1, 1.5, 0.5, Number.MAX_SAFE_INTEGER + 2, '', 'x', 'auto', 'user', 'tag', 'end', 'move', 'handoff',
  'done', 'failed', 'moved', 'running', 'paused', 'approval', 'design', 'intake', 'G-DES', 'code', 'translation', 'general', 'now', 'tasks',
  '2026-11-13T10:00:00Z', '2026-11-13', 'x'.repeat(81), 'x'.repeat(201), 'x'.repeat(401), [], ['now'], ['now', 'now'], ['x'], {}, { from: 'a', to: 'b' },
]

function mutate(value: unknown, random: () => number, depth = 0): unknown {
  if (typeof value !== 'object' || value === null || depth > 2) return SAMPLES[Math.floor(random() * SAMPLES.length)]
  if (Array.isArray(value)) {
    const copy = value.slice()
    if (copy.length > 0 && random() < 0.5) copy[Math.floor(random() * copy.length)] = mutate(copy[0], random, depth + 1)
    else copy.push(SAMPLES[Math.floor(random() * SAMPLES.length)])
    return copy
  }
  const copy: Record<string, unknown> = { ...value }
  const keys = Object.keys(copy)
  const key = keys[Math.floor(random() * keys.length)]!
  const roll = random()
  if (roll < 0.2) delete copy[key]
  else if (roll < 0.3) copy[`extra${String(depth)}`] = SAMPLES[Math.floor(random() * SAMPLES.length)]
  else copy[key] = mutate(copy[key], random, depth + 1)
  return copy
}

test('both validators agree on 5,000 seeded mutations of valid payloads', () => {
  const random = mulberry(20_261_113)
  // Every valid fixture case seeds mutations, so optional and filled fields (`to`, `from`, tag ids)
  // are mutated too, including to the empty string in SAMPLES.
  const bases = RECORD_CASES.filter(([type, , valid]) => valid && type in VALID_RECORDS) as [keyof AidlcRecords, unknown, boolean][]
  let accepted = 0
  for (let i = 0; i < 5_000; i++) {
    const [type, base] = bases[i % bases.length]!
    let data: unknown = base
    const rounds = 1 + Math.floor(random() * 3)
    for (let r = 0; r < rounds; r++) data = mutate(data, random)
    const ours = validateRecord(type, data).ok
    const theirs = checkAidlcRecord(type, data).ok
    assert.equal(ours, theirs, `disagreement on ${type} ${JSON.stringify(data)}`)
    if (ours) accepted++
  }
  // Both outcomes occur, so the comparison is not vacuous.
  assert.ok(accepted > 100 && accepted < 4_900, `accepted ${String(accepted)} of 5,000`)
})
