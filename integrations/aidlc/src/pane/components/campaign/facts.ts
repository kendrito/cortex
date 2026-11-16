/**
 * Pure decisions of the campaign view (no React, no DOM), each unit-tested in test/pane-campaign:
 * the unit view's evidence list (FINAL-DESIGN 8.5; mockup detailHTML 'unit'), the unsafe budget meter,
 * the wafer's roving focus order and arrow-key step (mockup keydown handler on `button[data-cell]`) and
 * the same step over an expanded module lane's cells, when the index tier line shows,
 * which unit is selected, the module unit list (mockup detailHTML 'mod'), and the row comparator that
 * keeps a wafer row from re-rendering when only names outside it changed (D.1).
 */

import { UNIT_OF_CHAR } from '../../../contract/index.js'
import type { UnitEvidence, UnitState } from '../../../contract/index.js'
import { CAMP, CAMPAIGN } from '../../model/index.js'
import type { CampaignView, PaneView, SelectionView, UnitRowView, WaferRowView } from '../../model/index.js'

/* ------------------------------------------------------------------ cells */

/** The unit state of one character of the unit string (an unknown character draws as queued). */
export function cellState(ch: string): UnitState {
  return UNIT_OF_CHAR[ch] ?? 'queued'
}

/** The name of unit `index` for a cell's label: the known name, else "<module> unit <n>" (the model's word). */
export function cellName(names: Readonly<Record<number, string>>, module: string, index: number): string {
  return names[index] ?? CAMPAIGN.unnamed(module, index + 1)
}

/* ------------------------------------------------------------------ index tier */

/**
 * The index tier line of the campaign block (MASTER-PLAN B.3 "shown in the pane", F.2 L5 "tier shown"):
 * while the run is not approved, so before the plan (inventory, design) and with the plan written but
 * the design not approved yet (the model's `beforeApproval` sentence stands then). Once the run is
 * approved the block is the mockup's (evidence tiles, no tier line). Null without a recorded tier.
 */
export function indexTierLine(c: Pick<CampaignView, 'planned' | 'beforeApproval' | 'indexTier'>): string | null {
  if (!c.indexTier) return null
  return !c.planned || c.beforeApproval ? CAMP.indexTier(c.indexTier) : null
}

/* ------------------------------------------------------------------ wafer focus */

/** Arrow keys on a wafer cell (mockup: left and right one cell, up and down 20 cells in document order). */
export const WAFER_STEP: Readonly<Record<string, number>> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -20, ArrowDown: 20 }

/** Unit indexes of the wafer's cell buttons in document order (rows in module order, cells in plan order). */
export function waferOrder(rows: readonly WaferRowView[]): number[] {
  const out: number[] = []
  for (const r of rows) for (let i = 0; i < r.cells.length; i++) out.push(r.offset + i)
  return out
}

/**
 * The unit an arrow key moves the wafer focus to (mockup: position in document order plus the step,
 * clamped to the first and last cell). Null for a key that is not an arrow or an empty wafer.
 */
export function waferStep(order: readonly number[], current: number, key: string): number | null {
  const d = WAFER_STEP[key]
  if (d === undefined || order.length === 0) return null
  const at = order.indexOf(current)
  const i = Math.max(0, Math.min(order.length - 1, at + d))
  return order[i]!
}

/** The cell that holds the wafer's one tab stop: the focused unit when it is drawn, else the first cell. */
export function tabStop(order: readonly number[], focus: number): number | null {
  if (order.length === 0) return null
  return order.includes(focus) ? focus : order[0]!
}

/**
 * The arrow-key step over the contiguous cells `first` .. `first + count - 1` of an expanded module lane
 * (the wafer's keys: left and right one cell, up and down 20, clamped). Null for a key that is not an
 * arrow or no cells. A `current` outside the range counts from the first cell.
 */
export function rangeStep(first: number, count: number, current: number, key: string): number | null {
  const d = WAFER_STEP[key]
  if (d === undefined || count <= 0) return null
  const at = current >= first && current < first + count ? current - first : 0
  return first + Math.max(0, Math.min(count - 1, at + d))
}

/** The module lane cell that holds the lane's one tab stop: the focused unit when it is in range, else the first. */
export function rangeStop(first: number, count: number, focus: number): number | null {
  if (count <= 0) return null
  return focus >= first && focus < first + count ? focus : first
}

/* ------------------------------------------------------------------ selection */

/**
 * The unit whose cell is marked: the docked layer's when the layer is a unit view, else the inspector
 * selection's when that is a unit (mockup: `state.layer==='unit:'+i || state.sel==='unit:'+i`, so a docked
 * layer of another kind, such as the activity log, leaves the selection's mark in place).
 */
export function selectedUnit(view: Pick<PaneView, 'layer' | 'inspector'>): number | null {
  const l = view.layer?.view
  if (l && l.kind === 'unit') return l.index
  const s = view.inspector.selection
  return s && s.kind === 'unit' ? s.index : null
}

/**
 * The unit the wafer's tab stop follows: only a full-screen selection (mockup `open()` sets `waferFocus`
 * in full screen only; a docked layer leaves it where it was).
 */
export function followedUnit(view: Pick<PaneView, 'inspector' | 'mode' | 'lanesLayout'>): number | null {
  if (view.mode !== 'full' || view.lanesLayout) return null
  const s = view.inspector.selection
  return s && s.kind === 'unit' ? s.index : null
}

/** Equal names for unit indexes in [from, to) (a wafer row redraws only when its own labels change). */
export function sameNamesInRange(a: Readonly<Record<number, string>>, b: Readonly<Record<number, string>>, from: number, to: number): boolean {
  if (a === b) return true
  const inRange = (k: string): boolean => { const i = Number(k); return i >= from && i < to }
  for (const k of Object.keys(a)) if (inRange(k) && a[Number(k)] !== b[Number(k)]) return false
  for (const k of Object.keys(b)) if (inRange(k) && !(Number(k) in a)) return false
  return true
}

/* ------------------------------------------------------------------ evidence tiles */

/** Segments of the unsafe budget meter drawn at most (a larger budget is drawn to scale). */
export const BUDGET_SEGMENTS_MAX = 40

/** The unsafe budget meter (8.1 item 5): one segment per block, used ones on; to scale above 40 blocks. */
export function budgetCells(budget: number, used: number): boolean[] {
  const b = Math.max(0, Math.floor(budget))
  const u = Math.max(0, Math.min(b, Math.floor(used)))
  if (b <= BUDGET_SEGMENTS_MAX) return Array.from({ length: b }, (_, i) => i < u)
  const n = BUDGET_SEGMENTS_MAX
  const on = u === 0 ? 0 : Math.max(1, Math.round(u / b * n))
  return Array.from({ length: n }, (_, i) => i < on)
}

/* ------------------------------------------------------------------ unit view */

const DONE: readonly UnitState[] = ['verified', 'integrated']
const EQ_OK: readonly UnitState[] = ['reviewing', 'verified', 'integrated']

export interface UnitFact {
  key: 'golden' | 'nullCheck' | 'fuzz' | 'coverage' | 'lint' | 'unsafe' | 'attempts' | 'agent' | 'model' | 'target'
  label: string
  value: string
  tone: 'bad' | null
  /** The target file: the value is a link that opens it. */
  path: string | null
  /** The value is a model label or path (code face). */
  code: boolean
}

/**
 * The null check fact (N11): did the golden harness prove that it runs the translated code (it must fail
 * before the translation exists). Null when the record does not carry the field (`UnitEvidence.null_check`
 * is optional): nothing is drawn then, never a guess. The words are the model's (`CAMP.nullCheck`).
 */
export function nullCheckFact(ev: UnitEvidence): UnitFact | null {
  const word = ev.null_check
  if (word === undefined) return null
  const value: string | undefined = CAMP.nullCheck.value[word]
  // a word the contract does not know (the validator refuses it; this is the last guard) draws nothing
  if (value === undefined) return null
  return { key: 'nullCheck', label: CAMP.nullCheck.label, value, tone: null, path: null, code: false }
}

export interface UnitFactsInput {
  state: UnitState
  agent: string | null
  /** The session's model label (FINAL-DESIGN 5.8), when the view carries it. */
  model: string | null
  /** The target's linter as the campaign names it ("Clippy"), or null. */
  lintTool: string | null
}

/**
 * The unit view's evidence heading and definition list (8.5). The level is the record's own and only
 * from a record of the unit's current state (`ev.state === u.state`); otherwise the heading reads
 * "Evidence: not read yet" (`CAMPAIGN.evidenceUnread`). Before the unit's evidence record has arrived the list keeps
 * its nine rows: values the state already settles are words ("Not compared yet"), the rest a dash, so the
 * record fills in place without moving the rows. A record of an earlier state still fills the rows (they
 * never blank while the new one is fetched), but never the level. A record that carries the null check
 * adds one row under the golden pairs (`nullCheckFact`); a record without it keeps the nine.
 * `failed`: the read of the record for the unit's current state failed; with no record of that state the
 * heading then says so (`CAMPAIGN.evidenceFailed`) instead of "not read yet", which would never change.
 */
export function unitFacts(u: UnitFactsInput, ev: UnitEvidence | null, failed = false): { level: string; heading: string; facts: UnitFact[] } {
  const level = ev !== null && ev.state === u.state ? CAMPAIGN.evidenceLevel[ev.level] : failed ? CAMPAIGN.evidenceFailed : CAMPAIGN.evidenceUnread
  const tool = u.lintTool ?? CAMP.lintTool
  const fuzzed = ev !== null && ev.level === 'differential+fuzz'
  const done = DONE.includes(u.state) || fuzzed
  const eqOk = EQ_OK.includes(u.state)
  const f = (key: Exclude<UnitFact['key'], 'nullCheck'>, value: string, extra: Partial<UnitFact> = {}): UnitFact =>
    ({ key, label: CAMP.facts[key], value, tone: null, path: null, code: false, ...extra })
  const dash = CAMP.pending
  if (!ev) {
    return {
      level, heading: CAMPAIGN.evidenceTitle(level),
      facts: [
        f('golden', eqOk || u.state === 'failed' ? dash : CAMP.notCompared),
        f('fuzz', DONE.includes(u.state) ? dash : CAMP.notRun),
        f('coverage', eqOk ? dash : CAMP.notMeasured),
        f('lint', DONE.includes(u.state) ? dash : CAMP.notRun),
        f('unsafe', dash),
        f('attempts', dash),
        f('agent', u.agent ?? CAMP.noAgent),
        f('model', u.model ?? dash, { code: u.model != null }),
        f('target', dash),
      ],
    }
  }
  const g = ev.golden
  const target = ev.target_files[0] ?? null
  const model = u.model ?? ev.model
  const nullCheck = nullCheckFact(ev)
  return {
    level, heading: CAMPAIGN.evidenceTitle(level),
    facts: [
      g.total > 0 ? f('golden', CAMP.match(g.matched, g.total), { tone: g.matched < g.total ? 'bad' : null }) : f('golden', CAMP.notCompared),
      ...(nullCheck ? [nullCheck] : []),
      f('fuzz', ev.fuzz_seconds > 0 ? CAMP.fuzz(ev.fuzz_seconds, null, fuzzed ? 0 : null) : CAMP.notRun),
      f('coverage', ev.coverage_src != null ? CAMP.coverage(Math.round(ev.coverage_src)) : CAMP.notMeasured),
      // A null figure is "not run" / "not measured", never a made-up "clean" or "None" (contract pane.ts UnitEvidence).
      f('lint', done ? (ev.lint_warnings === null ? CAMP.notRun : ev.lint_warnings ? CAMP.lintWarnings(ev.lint_warnings) : CAMP.lintClean(tool)) : CAMP.notRun),
      f('unsafe', ev.unsafe === null ? CAMP.notMeasured : ev.unsafe.blocks > 0 ? CAMP.unsafe(ev.unsafe.blocks, ev.unsafe.justified) : CAMP.none),
      f('attempts', CAMP.attempts(Math.max(1, ev.attempts), ev.compile_rounds)),
      f('agent', u.agent ?? CAMP.noAgent),
      f('model', model ?? dash, { code: model != null }),
      target ? f('target', target, { path: target, code: true }) : f('target', dash),
    ],
  }
}

/** The id the unit's evidence is fetched by: the contract id of an active or parked unit, else its index. */
export function evidenceId(sel: { unitId: string | null; index: number }): string {
  return sel.unitId ?? String(sel.index)
}

/* ------------------------------------------------------------------ module unit list */

type ModSelection = Extract<SelectionView, { kind: 'mod' }>

/** The module id of a module selection ("mod:poly" or "modlist:poly"). */
export function moduleIdOf(sel: Pick<ModSelection, 'key'>): string {
  const i = sel.key.indexOf(':')
  return i < 0 ? sel.key : sel.key.slice(i + 1)
}

/**
 * The rows of the module view (mockup detailHTML 'mod': every unit of the module, in plan order). The
 * model's selection carries every unit of the module (A03: active rows with their agent, the rest from
 * the unit string, parked ones with their reason), also above 600 units. Only with the unit string
 * withheld (counts only, above 2,000 units) does it hold just the active and parked units: then
 * `complete` is false and the view adds the grouped strip of the module's counts.
 */
export function moduleRows(sel: Pick<ModSelection, 'units' | 'stats'>): { rows: UnitRowView[]; complete: boolean } {
  return { rows: sel.units, complete: sel.units.length >= sel.stats.total }
}
