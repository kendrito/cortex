/**
 * Durable records, the folded live state, and the body fetch protocol (MASTER-PLAN A.4, A.5).
 *
 * The five records are plugin records (ignorable, each at most 16 KiB), declared in PluginRecordMap
 * by `@cortex/experimental-aidlc` (folder packages/experimental/aidlc-records) and appended only
 * through `ctx.aidlcRecords`. The shapes here are an identical copy of that package's
 * `src/payloads.ts`; test/contract/parity.test.ts keeps the two in step.
 */

import type { CampaignPatch } from './campaign.js'
import type { AgentTag, AidlcSnapshot, Detect, GateKey, Iso, Requirement, RunState, Task } from './snapshot.js'

export type BodyBlock = 'workspace' | 'kit' | 'config' | 'now' | 'plan' | 'requirements' | 'tasks' | 'approvals' | 'campaign' | 'health'
export const BODY_BLOCKS: readonly BodyBlock[] = ['workspace', 'kit', 'config', 'now', 'plan', 'requirements', 'tasks', 'approvals', 'campaign', 'health']

/**
 * `plugin:aidlc/run` `code` (optional, at most RECORD_CAPS.name characters): the machine-read reason of the
 * change (why a run paused, stopped or was taken over). Readers use `code` first and fall back to the wording
 * of `note` only for records written before the field existed; `note` is words for people.
 */
export interface AidlcRecords {
  'plugin:aidlc/activate': { on: boolean; by: 'user' | 'auto'; reason: string | null }
  'plugin:aidlc/run':      { id: string; kind: 'general' | 'translation'; state: RunState; phase: GateKey | 'approval' | null; goal: string | null; note: string | null; code?: string }
  'plugin:aidlc/agent':    { op: 'tag' | 'end' | 'move' | 'handoff'; tag?: AgentTag; agentId: string; outcome?: 'done' | 'failed' | 'moved'; to?: string | null; from?: string }
  'plugin:aidlc/detect':   Detect
  'plugin:aidlc/tick':     { rev: number; blocks: BodyBlock[] }      // "the body changed"; data is fetched, not logged
}
export type AidlcRecordType = keyof AidlcRecords
export const RECORD_TYPES: readonly AidlcRecordType[] = ['plugin:aidlc/activate', 'plugin:aidlc/run', 'plugin:aidlc/agent', 'plugin:aidlc/detect', 'plugin:aidlc/tick']
/** Largest serialized payload of one record, in UTF-8 bytes. */
export const RECORD_MAX_BYTES = 16_384
/** Length caps of record strings; equal to AIDLC_RECORD_CAPS in the records package. */
export const RECORD_CAPS = { id: 200, name: 80, note: 400, signal: 200, signals: 12, language: 40 } as const

/** The agent id that stands for the Session's own (root) agent in team edges. */
export const ROOT_AGENT = 'root'

// projection 'aidlc' (root session), stateVersion 2, wire summary: false. The view is the state.
export interface AidlcLive {
  v: 2; active: boolean; mode: 'auto' | 'manual'; started: boolean
  campaign: 'translation' | 'refactor' | null
  run: AidlcSnapshot['run']; detect: Detect | null; team: AidlcSnapshot['team']
  rev: number                                            // newest body revision announced by a tick
  pending: { commandId: string; wanted: boolean } | null // a legacy `/aidlc on|off` waiting for its command/done
  skipped: number                                        // AIDLC records whose payload failed validation
}
// AidlcSnapshot (above) = AidlcLive fields (session, run, detect, team) + the fetched body (every other block).
// The real PaneSource composes the two; the pane and the fake source only ever see AidlcSnapshot.

// GET /api/aidlc/snapshot?session=<id>&since=<rev|-1>  ->  SnapshotResponse
export interface SnapshotResponse { epoch: string; rev: number; full: AidlcBody | null; patches: SnapshotPatch[] }
export type AidlcBody = Omit<AidlcSnapshot, 'session' | 'run' | 'detect' | 'team'>
/** Body keys a patch replaces whole through `set`. */
export type SettableBodyKey = Exclude<keyof AidlcBody, 'v' | 'rev' | 'at' | 'tasks' | 'requirements' | 'campaign'>
export const SETTABLE_BODY_KEYS: readonly SettableBodyKey[] = ['workspace', 'kit', 'config', 'now', 'plan', 'tasks_omitted', 'done_count', 'approvals', 'health']

export interface SnapshotPatch {
  v: 1; rev: number; base: number; at: Iso
  set?: Partial<Pick<AidlcBody, SettableBodyKey>>        // whole-block replace
  tasks?: { order?: number[]; upsert?: Task[]; remove?: number[] } | null
  requirements?: { upsert?: Requirement[]; remove?: string[] } | null
  campaign?: CampaignPatch | null                        // totals, modules upsert, units run-length edits, active, parked, evidence
}
/** Patches the host keeps in its ring (A.3). */
export const PATCH_RING = 32
