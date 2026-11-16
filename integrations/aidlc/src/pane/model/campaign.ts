/**
 * The translation campaign view (FINAL-DESIGN 8), ported from the mockup's campaignHTML,
 * modStats, campTotals, groupCells, evidenceHTML, stepStates, stepSentence, benchUnits,
 * benchHole and parkedHTML, over the contract's campaign block (12.2).
 */

import { UNIT_CHARS, UNIT_OF_CHAR, UNIT_STRING_MAX } from '../../contract/index.js'
import type { Campaign, CampaignActive, CampaignModule, CampaignParked, StepStatus, UnitState } from '../../contract/index.js'
import { CAMPAIGN, GATE_WORD, parkedReason, stageWord, stepSentence, unitStateText } from './copy.js'
import { fmtK, nf, pct, unitSegments } from './format.js'
import type { BenchView, CampaignView, ModStats, ModuleDetailView, ParkedView, UnitRowView, WaferRowView } from './types.js'

/** Above this many units a wafer cell stands for a group (8.1 item 4). */
export const GROUP_ABOVE = 600
export const UNIT_GROUP = 10
export const BENCH_SLOTS = 5

/** Least advanced first, for grouped cells (mockup UNIT_RANK; stale ranks with queued). */
export const UNIT_RANK: Readonly<Record<UnitState, number>> = {
  queued: 0, stale: 0, captured: 1, failed: 2, translating: 3, compiling: 4, equivalence: 5, reviewing: 6, parked: 7, verified: 8, integrated: 9,
}
const ACTIVE_STATES: readonly UnitState[] = ['captured', 'translating', 'compiling', 'equivalence', 'reviewing']

export function totalUnits(c: Campaign): number {
  return c.unit_index.reduce((s, r) => s + r.count, 0) || c.modules.reduce((s, m) => s + m.total, 0)
}

/** The campaign is planned once units exist (the mockup's `planned`). */
export function planned(c: Campaign): boolean {
  return totalUnits(c) > 0 && c.modules.length > 0
}

/** Verified units, integrated included (mockup verifiedN). */
export function verifiedUnits(c: Campaign): number {
  return c.totals.verified + c.totals.integrated
}

/** Per-module counts (mockup modStats). */
export function modStats(m: CampaignModule): ModStats {
  const k = (...s: UnitState[]) => s.reduce((n, st) => n + (m.counts[st] ?? 0), 0)
  const hasCounts = Object.keys(m.counts).length > 0
  return {
    total: m.total, verified: m.verified,
    active: hasCounts ? k(...ACTIVE_STATES) : Math.max(0, m.in_flight - (m.counts.failed ?? 0)),
    failed: k('failed'), parked: m.parked, queued: hasCounts ? k('queued', 'stale') : Math.max(0, m.total - m.verified - m.parked - m.in_flight),
  }
}

export function moduleDone(m: CampaignModule): boolean {
  return m.verified + m.parked >= m.total
}

/** The unit string of one module and the global index of its first unit. */
export function moduleUnits(c: Campaign): Map<string, { offset: number; cells: string }> {
  const out = new Map<string, { offset: number; cells: string }>()
  if (c.units != null) {
    let at = 0
    for (const run of c.unit_index) { out.set(run.module, { offset: at, cells: c.units.slice(at, at + run.count) }); at += run.count }
    return out
  }
  // Counts only (above UNIT_STRING_MAX): most advanced first, so leaves-first order reads the same way.
  let at = 0
  const order = (Object.keys(UNIT_RANK) as UnitState[]).sort((a, b) => UNIT_RANK[b] - UNIT_RANK[a])
  for (const m of c.modules.slice().sort((a, b) => a.order - b.order)) {
    let s = ''
    for (const st of order) s += UNIT_CHARS[st].repeat(Math.max(0, m.counts[st] ?? 0))
    out.set(m.id, { offset: at, cells: s })
    at += m.total
  }
  return out
}

/**
 * Grouped cells by module cell string (D.1): a module whose units did not move keeps its grouping
 * when a new campaign object arrives. A pure function of its argument, so a bounded table is safe.
 */
const GROUPED = new Map<string, string>()
const GROUPED_MAX = 128

/** Grouped cells: each stands for UNIT_GROUP units and takes the least advanced state of its group. */
export function groupCells(cells: string): string {
  const hit = GROUPED.get(cells)
  if (hit !== undefined) return hit
  const out = groupCellsOf(cells)
  if (GROUPED.size >= GROUPED_MAX) GROUPED.clear()
  GROUPED.set(cells, out)
  return out
}

function groupCellsOf(cells: string): string {
  let out = ''
  for (let i = 0; i < cells.length; i += UNIT_GROUP) {
    let lo: UnitState | null = null
    for (const ch of cells.slice(i, i + UNIT_GROUP)) {
      const st = UNIT_OF_CHAR[ch]
      if (st && (lo == null || UNIT_RANK[st] < UNIT_RANK[lo])) lo = st
    }
    out += UNIT_CHARS[lo ?? 'queued']
  }
  return out
}

/**
 * Which checks of a unit actually ran (the host block's rule, `src/campaign/block.ts` StepsRan):
 * `captured` false when no golden cases are captured (the test-suite pairs and the path with no
 * source toolchain), `equivalent` false when the only evidence is static. A step whose check did
 * not run is never drawn passed.
 */
export interface StepsRan { readonly captured: boolean; readonly equivalent: boolean }
/** The mockup's assumption: every check ran. */
export const ALL_RAN: StepsRan = { captured: true, equivalent: true }
const RAN: readonly StepsRan[] = [{ captured: false, equivalent: false }, { captured: false, equivalent: true }, { captured: true, equivalent: false }, ALL_RAN]

/** Pairs whose check is the carried test suite, by the pair words of the block (`src/campaign/live-label.ts` PAIR_IDS). */
const SUITE_PAIRS: ReadonlySet<string> = new Set(['javascript>typescript', 'current code>refactored code'])
const pairKey = (pair: { from: string; to: string }): string => `${pair.from.trim().toLowerCase()}>${pair.to.trim().toLowerCase()}`

/** The campaign checks units against a carried test suite; nothing is captured (js to ts, in-place refactor). */
export function suitePair(pair: { from: string; to: string }): boolean {
  return SUITE_PAIRS.has(pairKey(pair))
}

/** The campaign is an in-place refactor (nothing is translated). */
export function inPlacePair(pair: { from: string; to: string }): boolean {
  return pairKey(pair) === 'current code>refactored code'
}

/**
 * Which checks ran, for the rows the pane draws from the unit string (verified, integrated, parked
 * and queued units carry no steps of their own; the block has no per-unit evidence for them). Read
 * from the campaign figures: nothing is captured for a test-suite pair or while the block holds no
 * golden case (0 of 0, the static path), and Equivalent has run only when golden cases or a carried
 * suite exist. One of four shared objects, so callers may compare by identity.
 */
export function stepsRan(c: Pick<Campaign, 'pair' | 'evidence'>): StepsRan {
  const golden = c.evidence.golden.total > 0
  const captured = golden && !suitePair(c.pair)
  const equivalent = golden || c.evidence.tests_carried > 0
  return RAN[(captured ? 2 : 0) + (equivalent ? 1 : 0)]!
}

/**
 * The step a parked unit stopped on, from its recorded reason (the engine's own words,
 * `src/campaign/loop.ts` and `network.ts`): 1 Compiles for "Did not compile ...", a missing
 * package ("Needs a package ...") and a build that failed on the project setup ("Project setup:
 * ...", loop.ts PARK_SETUP); the unit never built in all three. 3 Reviewed for "Review: ...". 0
 * Captured for the engine's park after its agents kept failing ("Needs a person or a stronger
 * model: ...", engine.ts: at capture, or an agent that could not start; the only park seen live):
 * nothing in the block proves such a unit was captured or built, so no step reads passed. Else 2
 * Equivalent (the mockup's parked unit, a mismatch that stayed: "Not equivalent ...").
 */
export function parkedStep(reason: string | null | undefined): 0 | 1 | 2 | 3 {
  const r = (reason ?? '').trim()
  if (/^needs a person or a stronger model\b/iu.test(r)) return 0
  if (/^(?:did not compile|needs a package|project setup)\b/iu.test(r)) return 1
  if (/^review:/iu.test(r)) return 3
  return 2
}

/**
 * The five-step track of a unit that has no host-sent steps (mockup stepStates). `ran`: a step
 * whose check did not run stays `pending` ("Not yet"), never `pass`. `parkedAt` (see `parkedStep`):
 * a parked unit waits on the step it parked on and draws `pass` only before it, so a unit parked as
 * "Did not compile", "Needs a package" or "Project setup" never reads Compiles passed, and a unit
 * parked at step 0 (its agents kept failing) waits on Captured with nothing passed.
 */
export function stepStates(state: UnitState, capturing = false, ran: StepsRan = ALL_RAN, parkedAt: 0 | 1 | 2 | 3 = 2): StepStatus[] {
  if (state === 'queued' && capturing) return ['running', 'pending', 'pending', 'pending', 'pending']
  const S: Record<UnitState, StepStatus[]> = {
    queued: ['pending', 'pending', 'pending', 'pending', 'pending'], stale: ['pending', 'pending', 'pending', 'pending', 'pending'],
    captured: ['pass', 'pending', 'pending', 'pending', 'pending'], translating: ['pass', 'running', 'pending', 'pending', 'pending'],
    compiling: ['pass', 'running', 'pending', 'pending', 'pending'], equivalence: ['pass', 'pass', 'running', 'pending', 'pending'],
    failed: ['pass', 'pass', 'fail', 'pending', 'pending'], reviewing: ['pass', 'pass', 'pass', 'running', 'pending'],
    verified: ['pass', 'pass', 'pass', 'pass', 'pending'], integrated: ['pass', 'pass', 'pass', 'pass', 'pass'],
    parked: ['pass', 'pass', 'waiting', 'pending', 'pending'],
  }
  const track = S[state].slice()
  if (state === 'parked') for (let i = 0; i < 4; i++) track[i] = i < parkedAt ? 'pass' : i === parkedAt ? 'waiting' : 'pending'
  if (!ran.captured && track[0] === 'pass') track[0] = 'pending'
  if (!ran.equivalent && track[2] === 'pass') track[2] = 'pending'
  return track
}

export function trackAria(steps: readonly StepStatus[]): string {
  return CAMPAIGN.trackAria(steps.map(s => GATE_WORD[s].toLowerCase()))
}

export interface UnitContext {
  target: string | null; agentName: (id: string | null) => string | null
  /** The campaign's repair round limit when the block carries it ("repair round 2 of 6"); else the limit is left out. */
  repairRounds?: number | null
  /** The campaign is an in-place refactor: a unit being changed reads "Refactoring", never "Translating to ...". */
  refactor?: boolean
}

/** A unit row (mockup unitRow) from an active unit. */
export function unitRow(u: CampaignActive, ctx: UnitContext): UnitRowView {
  const capturing = u.step === 'queued' && u.agent != null
  const steps: StepStatus[] = u.state_by_step ? u.state_by_step.slice() : stepStates(u.step, capturing)
  const sentence = stepSentence(u.step, { capturing, pairs: u.pairs, round: u.round, rounds: ctx.repairRounds ?? null, message: u.message, target: ctx.target, refactor: ctx.refactor === true })
  const agent = ctx.agentName(u.agent)
  return {
    key: u.id, index: u.index, id: u.id, name: u.name, nameSegments: unitSegments(u.name), module: u.module,
    state: u.step, capturing, steps, trackAria: trackAria(steps), sentence, bad: u.step === 'failed', agent,
    aria: CAMPAIGN.unitRowAria(u.name, capturing ? CAMPAIGN.beingCaptured : unitStateText(u.step, ctx.refactor === true), sentence),
  }
}

/**
 * A row for a unit no agent works on (mockup unitRow over a unit that is not in flight): its state
 * from the unit string, its name when the snapshot carries one, else "<module> unit <n>". Keyed
 * `#<index>`; the module view draws these rows as they are. `ran` (see `stepsRan`) keeps a check
 * that never ran from reading passed; a parked unit's track follows its reason (`message`).
 */
export function stateUnitRow(index: number, state: UnitState, module: string, opts: { name?: string | null; id?: string | null; message?: string | null; target?: string | null; ran?: StepsRan; refactor?: boolean } = {}): UnitRowView {
  const name = opts.name ?? CAMPAIGN.unnamed(module, index + 1)
  const steps = stepStates(state, false, opts.ran ?? ALL_RAN, state === 'parked' ? parkedStep(opts.message) : 2)
  const sentence = stepSentence(state, { message: opts.message ?? null, target: opts.target ?? null, refactor: opts.refactor === true })
  return {
    key: `#${String(index)}`, index, id: opts.id ?? null, name, nameSegments: unitSegments(name), module, state, capturing: false,
    steps, trackAria: trackAria(steps), sentence, bad: state === 'failed', agent: null,
    aria: CAMPAIGN.unitRowAria(name, unitStateText(state, opts.refactor === true), sentence),
  }
}

/**
 * The rows of a module that no agent works on (`moduleStateRows`): `rows[i]` is the row of the unit
 * at global index `indexes[i]`, `null` for an active unit; `park[i]` is the parked record the row
 * was made from. `target` is the target language the sentences were worded for and `ran` the
 * checks the step tracks were drawn for.
 */
export interface ModuleStateRows {
  readonly rows: readonly (UnitRowView | null)[]
  readonly indexes: readonly number[]
  readonly park: readonly (CampaignParked | null)[]
  readonly target: string | null
  readonly ran?: StepsRan
}

function sameParked(a: CampaignParked | null, b: CampaignParked | null): boolean {
  if (a === b) return true
  return a != null && b != null && a.id === b.id && a.name === b.name && a.reason === b.reason
}

/**
 * Every unit of a module that no agent works on, as rows in plan order (mockup detailHTML 'mod'
 * lists every unit of the module). `null` slots stand for the module's active units, which the
 * caller fills with `unitRow` (their agent names change more often than the rest). With the unit
 * string withheld (counts only, above UNIT_STRING_MAX) only the parked units have a known index.
 *
 * D.1: with `prev` (the same module's rows from an earlier campaign block, holding the objects the
 * view holds) a unit whose state, parked record, target and checks ran are unchanged keeps its row object, so
 * a moved unit makes one new row instead of the whole module and `share` meets every other row by
 * identity.
 */
export function moduleStateRows(c: Campaign, m: CampaignModule, target: string | null, prev?: ModuleStateRows | null): ModuleStateRows {
  const active = new Set<number>()
  for (const a of c.active) if (a.module === m.id) active.add(a.index)
  const parkAt = new Map<number, CampaignParked>()
  for (const p of c.parked) if (p.module === m.id) parkAt.set(p.index, p)
  const ran = stepsRan(c)
  const refactor = inPlacePair(c.pair)
  const old = prev && prev.target === target && prev.ran === ran ? prev : null
  let oldPos: Map<number, number> | null = null
  const oldRow = (index: number, at: number): number => {
    if (!old) return -1
    if (old.indexes[at] === index) return at
    if (!oldPos) { oldPos = new Map(); old.indexes.forEach((x, i) => oldPos!.set(x, i)) }
    return oldPos.get(index) ?? -1
  }
  const rows: (UnitRowView | null)[] = []
  const indexes: number[] = []
  const park: (CampaignParked | null)[] = []
  const add = (index: number, state: UnitState) => {
    const at = indexes.length
    indexes.push(index)
    if (active.has(index)) { rows.push(null); park.push(null); return }
    const p = parkAt.get(index) ?? null
    const want: UnitState = p ? 'parked' : state
    park.push(p)
    const o = oldRow(index, at)
    const r = o >= 0 ? old!.rows[o] ?? null : null
    if (r && r.state === want && sameParked(old!.park[o] ?? null, p)) { rows.push(r); return }
    rows.push(stateUnitRow(index, want, m.id, { name: p?.name ?? null, id: p?.id ?? null, message: p?.reason ?? null, target, ran, refactor }))
  }
  if (c.units != null) {
    const u = moduleUnits(c).get(m.id)
    if (u) for (let i = 0; i < u.cells.length; i++) add(u.offset + i, UNIT_OF_CHAR[u.cells[i]!] ?? 'queued')
  } else {
    for (const index of [...new Set([...active, ...parkAt.keys()])].sort((a, b) => a - b)) add(index, 'parked')
  }
  // An active or parked unit outside the module's cells (a source whose unit string lags) still gets its row.
  const seen = new Set(indexes)
  for (const index of [...active, ...parkAt.keys()].sort((a, b) => a - b)) if (!seen.has(index)) { seen.add(index); add(index, 'parked') }
  return { rows, indexes, park, target, ran }
}

/** Every unit of a module as a row, active ones with their agent (mockup detailHTML 'mod'). */
export function moduleUnitRows(c: Campaign, m: CampaignModule, ctx: UnitContext, base: ModuleStateRows = moduleStateRows(c, m, ctx.target)): UnitRowView[] {
  const act = new Map<number, CampaignActive>()
  for (const a of c.active) if (a.module === m.id) act.set(a.index, a)
  return base.rows.map((r, i) => r ?? unitRow(act.get(base.indexes[i]!)!, ctx))
}

/** Known names of one module's units by global index (active and parked units carry names). */
export function moduleNames(c: Campaign, moduleId: string): Record<number, string> {
  const out: Record<number, string> = {}
  for (const u of c.active) if (u.module === moduleId) out[u.index] = u.name
  for (const p of c.parked) if (p.module === moduleId) out[p.index] = p.name
  return out
}

/** Units in flight: every unit an agent works on, including one being captured (5.4 r2). */
export function inFlightCount(c: Campaign): number {
  return c.active.length
}

/**
 * The bench (8.3): five stable slots, filled round-robin across stages; a unit keeps its slot while
 * it is in flight, a freed slot stays blank until the next unit takes it, and the slots reset only
 * when the bench empties. Returns the rows and the next slot table.
 */
export function bench(c: Campaign, prevSlots: readonly (string | null)[], ctx: UnitContext): { view: BenchView | null; slots: (string | null)[] } {
  const fl = new Map(c.active.map(u => [u.id, u]))
  let slots = prevSlots.map(id => (id != null && fl.has(id) ? id : null))
  const present = new Set(slots.filter((id): id is string => id != null))
  const buckets: CampaignActive[][] = [['failed'], ['equivalence'], ['compiling', 'translating'], ['reviewing'], ['captured', 'queued']]
    .map(states => c.active.filter(u => states.includes(u.step) && !present.has(u.id)))
  const picks: CampaignActive[] = []
  let k = 0
  while (picks.length < BENCH_SLOTS && buckets.some(b => b.length)) { const b = buckets[k % buckets.length]!; if (b.length) picks.push(b.shift()!); k++ }
  for (let i = 0; i < BENCH_SLOTS && picks.length; i++) {
    if (i >= slots.length) slots.push(picks.shift()!.id)
    else if (slots[i] == null) slots[i] = picks.shift()!.id
  }
  if (slots.every(id => id == null)) slots = []
  const n = inFlightCount(c)
  if (!n) return { view: null, slots }
  const rows = slots.map(id => (id == null ? null : unitRow(fl.get(id)!, ctx)))
  const shown = rows.filter(Boolean).length
  return {
    view: { title: CAMPAIGN.bench, count: CAMPAIGN.inFlight(n), slots: rows, more: n > shown ? CAMPAIGN.moreInFlight(n - shown) : null, inFlight: n },
    slots,
  }
}

export function parkedView(c: Campaign): ParkedView | null {
  if (!c.parked.length) return null
  // The bridge is the adapter's label, never a default: a pair with no bridge (an in-place refactor)
  // draws no tag, and the title says "bridged" only when a row has one.
  return {
    title: c.parked.some(p => p.bridge) ? CAMPAIGN.parkedTitle : CAMPAIGN.parkedTitlePlain, count: nf(c.parked.length),
    rows: c.parked.map(p => ({ key: p.id, index: p.index, id: p.id, name: p.name, nameSegments: unitSegments(p.name), module: p.module, bridge: p.bridge ?? '', reason: parkedReason(p.reason) })),
  }
}

/** Names known for unit indexes (active and parked units carry names; the rest are counted). */
export function unitNames(c: Campaign): Record<number, string> {
  const out: Record<number, string> = {}
  for (const u of c.active) out[u.index] = u.name
  for (const p of c.parked) out[p.index] = p.name
  return out
}

/**
 * Whether the block proves the campaign design was approved: stage running, integrating or done;
 * paused or cancelled only when a unit left the queue (those stages hide where the campaign stood).
 */
export function campaignApproved(c: Campaign): boolean {
  if (c.stage === 'running' || c.stage === 'integrating' || c.stage === 'done') return true
  if (c.stage !== 'paused' && c.stage !== 'cancelled') return false
  const t = c.totals
  return t.captured + t.in_progress + t.verified + t.integrated + t.parked + t.failed + t.stale > 0
}

/** Options of the campaign block that depend on the rest of the pane. */
export interface CampaignViewOptions {
  /**
   * The pair line names what its number counts ("606 lines to translate in 3 files"): set when the
   * detection (strip, chat card) shows another line count for the same campaign (N9, live L5-av1).
   * Otherwise the mockup line ("48.2k lines in 312 files, 214 units").
   */
  qualify?: boolean
}

/** The campaign block (8.1). */
export function campaignView(c: Campaign, opts: CampaignViewOptions = {}): CampaignView {
  const total = totalUnits(c)
  const isPlanned = planned(c)
  const pair = `${c.pair.from} to ${c.pair.to}`
  const stage = stageWord(c.stage, inPlacePair(c.pair))
  const pairLine = CAMPAIGN.pairLine(c.loc.total, c.files, isPlanned ? total : null, inPlacePair(c.pair), opts.qualify === true)
  const approved = campaignApproved(c)
  const notLive = c.live_verified ? null : CAMPAIGN.notLiveVerified(c.pair)
  const tier = c.index_tier ? c.index_tier.label : null
  if (!isPlanned) {
    return {
      pair, pairLine, stage, refactor: inPlacePair(c.pair), planned: false,
      sentence: c.stage === 'design' ? CAMPAIGN.designSentence : CAMPAIGN.inventorySentence(c.files),
      big: null, bar: [], barAria: '', legend: [], wafer: null, evidence: null, beforeApproval: null, notLiveVerified: notLive, indexTier: tier,
    }
  }
  const v = verifiedUnits(c)
  const T = c.totals
  const segs = CAMPAIGN.segments.filter(([key]) => key !== 'stale' || T.stale > 0).map(([key, label, cls]) => ({ key, label, cls, count: T[key] }))
  const grouped = total > GROUP_ABOVE
  const per = moduleUnits(c)
  const rows: WaferRowView[] = c.modules.slice().sort((a, b) => a.order - b.order).map(m => {
    const u = per.get(m.id) ?? { offset: 0, cells: '' }
    return {
      key: m.id, module: m.name || m.id, pct: pct(m.verified, m.total), verified: m.verified, total: m.total,
      cells: grouped ? groupCells(u.cells) : u.cells, offset: u.offset,
      aria: grouped ? CAMPAIGN.rowAria(m.name || m.id, m.verified, m.total) : null,
    }
  })
  const e = c.evidence
  // Equivalence: golden pairs where the pair captures them; a test-suite pair (js to ts, refactor) and
  // a campaign with no golden case are checked by the carried suite, so "0 pairs match" is never drawn.
  const bySuite = suitePair(c.pair) || e.golden.total <= 0
  const mismatchDetail = e.mismatches.length ? CAMPAIGN.evidence.mismatches(e.mismatches.length) : null
  const equivalence = !bySuite
    ? { value: fmtK(e.golden.matched), label: CAMPAIGN.evidence.pairsMatch, detail: mismatchDetail ?? CAMPAIGN.evidence.noMismatch, bad: e.mismatches.length > 0 }
    : e.tests_carried > 0
      ? { value: fmtK(e.tests_carried), label: CAMPAIGN.evidence.carriedTests(e.tests_carried), detail: mismatchDetail ?? CAMPAIGN.evidence.bySuite, bad: e.mismatches.length > 0 }
      : { value: '–', label: '', detail: mismatchDetail ?? CAMPAIGN.evidence.notCompared, bad: e.mismatches.length > 0 }
  // Unsafe: the budget is a limit per unit, so the total is never "used of budget". The meter is the
  // worst unit against the limit when the block carries it (`unsafe.worst`, `unsafe.over`), else none.
  const us = c.unsafe
  const over = us.over ?? null
  const limit = us.used == null ? '' : CAMPAIGN.evidence.unsafeLimit(us.budget, over)
  const unsafeBad = us.used != null && ((over != null && over > 0) || (us.budget <= 0 && us.used > 0))
  const unsafeLine = CAMPAIGN.evidence.unsafeDetail(us.used, us.justified)
  const unsafe = {
    // `unsafe.used` null: not measured yet. The tile shows "–" and "Not measured yet"; no meter.
    value: us.used == null ? '–' : nf(us.used), label: CAMPAIGN.evidence.blocks(us.used, us.budget),
    budget: us.used != null && us.worst != null && us.budget > 0 ? us.budget : 0, used: us.used != null && us.worst != null && us.budget > 0 ? Math.max(0, us.worst) : 0,
    detail: limit ? `${unsafeLine}. ${limit}` : unsafeLine, bad: unsafeBad,
  }
  const fuzzMin = e.fuzz_seconds > 0 ? Math.max(1, Math.round(e.fuzz_seconds / 60)) : 0
  const lintTool = e.lint.tool ? e.lint.tool[0]!.toUpperCase() + e.lint.tool.slice(1) : CAMPAIGN.evidence.lint
  return {
    pair, pairLine, stage, refactor: inPlacePair(c.pair), planned: true, sentence: null,
    big: { value: nf(v), label: CAMPAIGN.big(total), lines: CAMPAIGN.lines(c.loc.verified, c.loc.total) },
    bar: segs,
    barAria: segs.map(s => `${String(s.count)} ${s.label.toLowerCase()}`).join(', '),
    legend: segs.filter(s => s.count).map(s => ({ key: s.key, label: s.label, cls: s.cls, count: nf(s.count) })),
    wafer: { grouped, label: grouped ? CAMPAIGN.waferGroupedLabel : CAMPAIGN.waferLabel, rows, scale: grouped ? CAMPAIGN.scale(UNIT_GROUP) : null, names: unitNames(c) },
    evidence: approved ? {
      equivalence, unsafe,
      coverage: { value: e.coverage_src != null ? `${String(Math.round(e.coverage_src))}%` : '–', detail: CAMPAIGN.evidence.carried(e.tests_carried, fuzzMin) },
      // No tool, or `lint.warnings` null (not measured yet): "–", never 0.
      lint: { title: lintTool, value: e.lint.tool && e.lint.warnings != null ? nf(e.lint.warnings) : '–', label: CAMPAIGN.evidence.warnings, detail: CAMPAIGN.evidence.lintDetail(e.lint.tool || null, e.lint.warnings) },
    } : null,
    beforeApproval: approved ? null : CAMPAIGN.beforeApproval,
    notLiveVerified: notLive, indexTier: tier,
  }
}

/** A module's expanded lane (mockup moduleDetailHTML). */
export function moduleDetail(c: Campaign, m: CampaignModule, ctx: UnitContext): ModuleDetailView {
  const st = modStats(m)
  const u = moduleUnits(c).get(m.id) ?? { offset: 0, cells: '' }
  const grouped = totalUnits(c) > GROUP_ABOVE
  const rows = c.active.filter(a => a.module === m.id && a.step !== 'queued').slice(0, 3).map(a => unitRow(a, ctx))
  return {
    summary: CAMPAIGN.moduleSummary(st.verified, st.active, st.queued, st.parked),
    grouped, cells: grouped ? groupCells(u.cells) : u.cells, offset: u.offset, rows, openList: grouped ? CAMPAIGN.openUnitList : null,
    names: moduleNames(c, m.id),
  }
}

/** The state of unit `index` from the unit string (null above UNIT_STRING_MAX). */
export function unitStateAt(c: Campaign, index: number): UnitState | null {
  if (c.units == null || index < 0 || index >= c.units.length) return null
  return UNIT_OF_CHAR[c.units[index]!] ?? null
}

/** The module a unit index falls in. */
export function moduleAt(c: Campaign, index: number): string | null {
  let at = 0
  for (const run of c.unit_index) { if (index < at + run.count) return run.module; at += run.count }
  return null
}

export { UNIT_STRING_MAX }
