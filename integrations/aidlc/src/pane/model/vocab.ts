/**
 * The shared vocabulary of FINAL-DESIGN section 4: gates in lifecycle order, plan-track phases,
 * role display names and glyphs (ported from the mockup's GATES, PHASES_ALL and ROLES tables).
 * Names are fixed here: the pane never renames a phase, whatever a kit config calls it.
 */

import { GATE_TABLE } from '../../contract/index.js'
import type { AgentGlyph, AidlcSnapshot, GateId, GateKey, GateMode } from '../../contract/index.js'

export interface GateInfo { key: GateKey; id: GateId; abbr: string; name: string; index: number }

/** The eight gates, lifecycle order, with the design's names ("Deploy readiness", never "Deploy"). */
export const GATES: readonly GateInfo[] = GATE_TABLE.map((gate, index) => ({ key: gate.key, id: gate.id, abbr: gate.abbr, name: gate.label, index }))
export const GATE_BY_KEY: Readonly<Record<GateKey, GateInfo>> = Object.fromEntries(GATES.map(gate => [gate.key, gate])) as Record<GateKey, GateInfo>

/** Gate modes when the workspace config is unavailable (the mockup's hard flags, the kit's standard profile). */
export const DEFAULT_MODES: Readonly<Record<GateKey, GateMode>> = {
  intake: 'hard', design: 'soft', planning: 'hard', implementation: 'hard',
  validation: 'soft', integration: 'hard', deployment: 'soft', audit: 'hard',
}

/** The mode of each gate from the snapshot's config, falling back to the defaults. */
export function gateModes(snapshot: AidlcSnapshot | null): Record<GateKey, GateMode> {
  const out: Record<GateKey, GateMode> = { ...DEFAULT_MODES }
  for (const def of snapshot?.config?.gates ?? []) out[def.key] = def.state
  return out
}

export interface PhaseDef {
  key: GateKey | 'approval'
  name: string          // the track label ("Deploy" only here)
  full: string          // the name everywhere else ("Deploy readiness")
  gate: GateKey | null
  gateId: GateId | null
  human: boolean
}

export const PHASES_ALL: readonly PhaseDef[] = [
  { key: 'intake', name: 'Intake', full: 'Intake', gate: 'intake', gateId: 'G-REQ', human: false },
  { key: 'design', name: 'Design', full: 'Design', gate: 'design', gateId: 'G-DES', human: false },
  { key: 'approval', name: 'Approval', full: 'Approval', gate: null, gateId: null, human: true },
  { key: 'planning', name: 'Planning', full: 'Planning', gate: 'planning', gateId: 'G-PLN', human: false },
  { key: 'implementation', name: 'Implementation', full: 'Implementation', gate: 'implementation', gateId: 'G-IMP', human: false },
  { key: 'validation', name: 'Validation', full: 'Validation', gate: 'validation', gateId: 'G-VAL', human: false },
  { key: 'integration', name: 'Integration', full: 'Integration', gate: 'integration', gateId: 'G-MRG', human: false },
  { key: 'deployment', name: 'Deploy', full: 'Deploy readiness', gate: 'deployment', gateId: 'G-DEP', human: false },
  { key: 'audit', name: 'Audit', full: 'Audit', gate: 'audit', gateId: 'G-AUD', human: false },
]

/**
 * The phases drawn in the track. The Approval diamond exists only when the workspace requires a
 * design approval (`design_approval` is `status` or `record`); with no config it is left out.
 */
export function phasesFor(snapshot: AidlcSnapshot | null): readonly PhaseDef[] {
  const approval = snapshot?.config?.design_approval
  const withApproval = approval === 'status' || approval === 'record'
  return withApproval ? PHASES_ALL : PHASES_ALL.filter(phase => !phase.human)
}

/** Display names and glyphs of the AIDLC agent spec ids the mockup knows (FINAL-DESIGN 4.4). */
export const ROLES: Readonly<Record<string, readonly [string, AgentGlyph]>> = {
  'planner': ['Planner', 'plan'], 'test-author': ['Test author', 'test'], 'tester': ['Tester', 'test'],
  'python-developer': ['Python developer', 'code'], 'database-developer': ['Database developer', 'data'],
  'integrator': ['Integrator', 'integrate'], 'correctness-reviewer': ['Correctness reviewer', 'review'], 'security-reviewer': ['Security reviewer', 'security'],
  'test-reviewer': ['Test reviewer', 'review'], 'failure-classifier': ['Failure classifier', 'review'],
  'indexer': ['Indexer', 'data'], 'translator': ['Translator', 'translate'], 'verifier': ['Equivalence verifier', 'test'], 'reviewer': ['Idiom reviewer', 'review'],
}

/** "python-developer" to "Python developer" for a spec id the table does not know. */
export function humanizeRole(role: string): string {
  const words = role.replace(/[-_]+/gu, ' ').trim()
  return words ? words[0]!.toUpperCase() + words.slice(1) : role
}

/** Display name for a role: the tag's display name, the registry, the table, then the spec id humanized. */
export function roleName(role: string, display?: string | null, registry?: readonly { id: string; name: string }[]): string {
  if (display) return display
  const fromRegistry = registry?.find(entry => entry.id === role)?.name
  if (fromRegistry) return fromRegistry
  return ROLES[role]?.[0] ?? humanizeRole(role)
}

/** Glyph family for a role (code when unknown). */
export function roleGlyph(role: string, glyph?: AgentGlyph | null): AgentGlyph {
  return glyph ?? ROLES[role]?.[1] ?? 'code'
}

/** A station id ("task:42", "module:poly") split into its kind and id; null for staff. */
export function parseStation(station: string | null | undefined): { kind: 'task'; id: number } | { kind: 'module'; id: string } | null {
  if (!station) return null
  if (station.startsWith('task:')) {
    const id = Number(station.slice(5))
    return Number.isFinite(id) ? { kind: 'task', id } : null
  }
  if (station.startsWith('module:')) return { kind: 'module', id: station.slice(7) }
  return null
}

/** "Task 42" or "module poly" (mockup stationName). */
export function stationName(station: string | null | undefined): string {
  const s = parseStation(station)
  if (!s) return ''
  return s.kind === 'task' ? `Task ${String(s.id)}` : `module ${s.id}`
}
