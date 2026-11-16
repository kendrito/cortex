/**
 * The `campaign` block of the snapshot (FINAL-DESIGN 12.2, contract/campaign.ts), built from the
 * plan, the folded ledger, the evidence records and the host's live worker table. The rules are
 * the mockup's (`campTotals`, `modStats`, `inFlightUnits`, `stepStates`, `groupCells`), ported:
 * - in flight: every unit in an active step (captured, translating, compiling, equivalence,
 *   reviewing, failed) plus a queued unit a worker is capturing;
 * - verified counts include integrated; the five-step track follows `stepStates`, except that a
 *   step whose check did not run is never drawn passing (R2-9): Captured only after a capture,
 *   Equivalent only when the unit's evidence is stronger than static;
 * - the unit string runs module by module (the wafer's rows), plan order inside a module;
 * - above UNIT_STRING_MAX units the string is null and per-module counts carry the wafer.
 * Skeleton units are not cells of the wafer; they are reported through the Now card.
 */

import type { Campaign, CampaignActive, CampaignModule, CampaignParked, CampaignStage, StepStatus, UnitState } from '../contract/campaign.js'
import { CAMPAIGN_CAPS, UNIT_CHARS, UNIT_STATES, UNIT_STRING_MAX } from '../contract/campaign.js'
import { clip } from '../snapshot/text.js'
import type { EvidenceRecord } from './evidence.js'
import { evidenceLevel } from './evidence.js'
import { mismatchNote } from './loop.js'
import type { Fold } from './ledger.js'
import type { PlanDraft, PlanUnit } from './plan.js'
import { totalsOf } from './summary.js'
import { pushTo } from './util.js'

export const ACTIVE_STATES: ReadonlySet<UnitState> = new Set<UnitState>(['captured', 'translating', 'compiling', 'equivalence', 'reviewing', 'failed'])

type Track = [StepStatus, StepStatus, StepStatus, StepStatus, StepStatus]

/**
 * Which checks of a unit actually ran (R2-9). `captured`: golden cases were captured (false for
 * the test-suite pairs, whose carried suite is the check, and on the B.6 no-source-toolchain path).
 * `equivalent`: the unit's equivalence evidence is stronger than `static` (false on the static path,
 * golden 0 of 0, and for a test-suite unit no carried test reaches).
 */
export interface StepsRan { captured: boolean; equivalent: boolean }
/** The mockup's assumption: every check ran. */
export const ALL_RAN: Readonly<StepsRan> = { captured: true, equivalent: true }

/**
 * The mockup's `stepStates`: Captured, Compiles, Equivalent, Reviewed, Integrated. A step whose
 * check did not run (`ran`) is never drawn `pass`: it stays `pending` ("Not yet"), so the track
 * never claims a capture or an equivalence check that did not happen. A running, failed or
 * waiting step is drawn as the mockup draws it.
 */
export function stepStates(state: UnitState, capturing: boolean, ran: Readonly<StepsRan> = ALL_RAN): Track {
  const track = mockupSteps(state, capturing)
  if (!ran.captured && track[0] === 'pass') track[0] = 'pending'
  if (!ran.equivalent && track[2] === 'pass') track[2] = 'pending'
  return track
}

function mockupSteps(state: UnitState, capturing: boolean): Track {
  if (state === 'queued' && capturing) return ['running', 'pending', 'pending', 'pending', 'pending']
  switch (state) {
    case 'captured': return ['pass', 'pending', 'pending', 'pending', 'pending']
    case 'translating': case 'compiling': return ['pass', 'running', 'pending', 'pending', 'pending']
    case 'equivalence': return ['pass', 'pass', 'running', 'pending', 'pending']
    case 'failed': return ['pass', 'pass', 'fail', 'pending', 'pending']
    case 'reviewing': return ['pass', 'pass', 'pass', 'running', 'pending']
    case 'verified': return ['pass', 'pass', 'pass', 'pass', 'pending']
    case 'integrated': return ['pass', 'pass', 'pass', 'pass', 'pass']
    case 'parked': return ['pass', 'pass', 'waiting', 'pending', 'pending']
    default: return ['pending', 'pending', 'pending', 'pending', 'pending']
  }
}

export interface BlockInput {
  id: string
  stage: CampaignStage
  pair: { from: string; to: string }
  files: number
  plan: PlanDraft
  fold: Fold
  evidence: ReadonlyMap<string, EvidenceRecord>
  live: ReadonlyMap<string, string>          // unit -> agent id working it right now (capture included)
  unsafeBudget: number
  indexTier: { tier: 1 | 2 | 3 | 4; label: string } | null
  liveVerified: boolean
  lintTool: string | null
  bridge: string | null                      // "FFI stub" for C++ to Rust
  eta: number | null
  at: string
  /**
   * The carried test suite's size (the campaign-level figure the host measured once), shown as
   * "carried tests". When absent, the largest per-unit figure stands in: every unit that ran the
   * suite stores the same whole-suite count, so a sum over units would count the suite once per unit.
   */
  suiteTests?: number | null
  /**
   * Whether this campaign captures golden cases (R2-9): the host knows it as
   * `adapter.harness !== 'test-suite' && the source toolchain is present`. False: Captured is never
   * drawn running or passing. Absent: a unit counts as captured once its evidence holds golden
   * cases (the engine stores the case count at the end of a capture), so an unknown capture is
   * drawn "Not yet", never "Passed".
   */
  captures?: boolean | null
  /**
   * Whether the engine measured unsafe blocks and lint warnings at least once (A13 request 19:
   * `campaign.json host.measured`). False: `unsafe.used` and `evidence.lint.warnings` are null, which
   * the pane shows as "not measured yet", never 0. Absent: the figures are summed as before.
   */
  measured?: { unsafe: boolean; lint: boolean } | null
}

/** Which checks ran for one unit (see `StepsRan`), from the campaign flag and the unit's evidence. */
export function stepsRan(state: UnitState, ev: EvidenceRecord | undefined, captures: boolean | null | undefined): StepsRan {
  return {
    captured: captures ?? (ev !== undefined && ev.golden.total > 0),
    equivalent: ev !== undefined && evidenceLevel(ev, state) !== 'static',
  }
}


/** Body units in wafer order: modules in plan module order, plan order inside each. */
export function waferOrder(plan: PlanDraft): PlanUnit[] {
  const byModule = new Map<string, PlanUnit[]>()
  for (const unit of plan.units) if (unit.kind === 'body') pushTo(byModule, unit.module, unit)
  return plan.modules.flatMap(m => (byModule.get(m.id) ?? []).sort((a, b) => a.order - b.order))
}

export function buildCampaignBlock(input: BlockInput): Campaign {
  const units = waferOrder(input.plan)
  const stateOf = (u: PlanUnit): UnitState => input.fold.units.get(u.id)?.state ?? 'queued'
  const inFlight = (u: PlanUnit, s: UnitState): boolean => ACTIVE_STATES.has(s) || (s === 'queued' && input.live.has(u.id))
  const byState = Object.fromEntries(UNIT_STATES.map(s => [s, 0])) as Record<UnitState, number>
  let locTotal = 0
  let locVerified = 0
  const modules: CampaignModule[] = []
  const moduleIndex = new Map<string, CampaignModule>()
  for (const m of input.plan.modules) {
    const entry: CampaignModule = { id: m.id, name: clip(m.name, 200), order: m.order, total: 0, verified: 0, parked: 0, in_flight: 0, counts: {} }
    modules.push(entry)
    moduleIndex.set(m.id, entry)
  }
  let chars = ''
  const unitIndex: { module: string; count: number }[] = []
  const active: (CampaignActive & { bucket: number })[] = []
  const parked: CampaignParked[] = []
  const mismatches: { unit: string; summary: string }[] = []
  let goldenMatched = 0
  let goldenTotal = 0
  let fuzz = 0
  let carried = 0
  let lint = 0
  let unsafeUsed = 0
  let unsafeJustified = 0
  let covWeighted = 0
  let covLines = 0
  units.forEach((unit, index) => {
    const s = stateOf(unit)
    const rec = input.fold.units.get(unit.id)
    const ev = input.evidence.get(unit.id)
    byState[s]++
    locTotal += unit.lines
    const done = s === 'verified' || s === 'integrated'
    if (done) locVerified += unit.lines
    chars += UNIT_CHARS[s]
    const last = unitIndex.at(-1)
    if (last !== undefined && last.module === unit.module) last.count++
    else unitIndex.push({ module: unit.module, count: 1 })
    const mod = moduleIndex.get(unit.module)
    if (mod !== undefined) {
      mod.total++
      if (done) mod.verified++
      if (s === 'parked') mod.parked++
      if (inFlight(unit, s)) mod.in_flight++
      mod.counts[s] = (mod.counts[s] ?? 0) + 1
    }
    if (ev !== undefined) {
      goldenMatched += ev.golden.matched
      goldenTotal += ev.golden.total
      fuzz += ev.fuzz.seconds
      carried = Math.max(carried, ev.tests.carried)
      lint += ev.lint.warnings ?? 0
      // a unit whose static check has not run (unsafe null) adds nothing
      if (done && ev.unsafe !== null) { unsafeUsed += ev.unsafe.blocks; unsafeJustified += ev.unsafe.justified }
      if (ev.coverageSrc !== null) { covWeighted += ev.coverageSrc * Math.max(1, unit.lines); covLines += Math.max(1, unit.lines) }
    }
    if (inFlight(unit, s)) {
      const capturing = s === 'queued' && input.captures !== false
      const agent = input.live.get(unit.id) ?? rec?.actor ?? null
      const bucket = s === 'failed' ? 0 : s === 'equivalence' ? 1 : s === 'compiling' || s === 'translating' ? 2 : s === 'reviewing' ? 3 : 4
      active.push({
        bucket, id: unit.id, index, name: clip(unit.name, 200), module: unit.module, step: s, state_by_step: stepStates(s, capturing, stepsRan(s, ev, input.captures)),
        agent: agent === null ? null : clip(agent, 200), attempt: Math.max(0, rec?.attempt ?? 0), round: s === 'compiling' ? (rec?.round ?? 1) : null,
        pairs: ev !== undefined && ev.golden.total > 0 ? ev.golden.total : null,
        message: s === 'failed' || s === 'parked' ? clip(rec?.note ?? 'Not equivalent', 400) : null,
      })
    }
    if (s === 'failed') {
      const m = ev?.mismatches[0]
      const summary = rec?.note ?? mismatchNote(m ?? null)
      mismatches.push({ unit: unit.id, summary: clip(summary, 400) })
    }
    if (s === 'parked') parked.push({ id: unit.id, index, name: clip(unit.name, 200), module: unit.module, reason: clip(rec?.note ?? 'Parked', 400), bridge: input.bridge })
  })
  // the bench shows the pipeline: keep every stage represented when more than the cap is in flight
  const picked: typeof active = []
  if (active.length <= CAMPAIGN_CAPS.active) picked.push(...active)
  else {
    const buckets = [0, 1, 2, 3, 4].map(b => active.filter(a => a.bucket === b))
    for (let k = 0; picked.length < CAMPAIGN_CAPS.active && buckets.some(b => b.length > 0); k++) {
      const b = buckets[k % buckets.length]!
      const next = b.shift()
      if (next !== undefined) picked.push(next)
    }
    picked.sort((a, b) => a.index - b.index)
  }
  const tooMany = units.length > UNIT_STRING_MAX
  return {
    id: input.id,
    stage: input.stage,
    pair: { from: clip(input.pair.from, 40), to: clip(input.pair.to, 40) },
    files: input.files,
    loc: { total: locTotal, verified: locVerified },
    eta_minutes: input.stage === 'running' ? input.eta : null,
    totals: totalsOf(byState),
    modules: modules.slice(0, CAMPAIGN_CAPS.modules),
    units: tooMany ? null : chars,
    unit_index: unitIndex.slice(0, CAMPAIGN_CAPS.modules),
    active: picked.map(({ bucket: _bucket, ...rest }) => rest),
    parked: parked.slice(0, CAMPAIGN_CAPS.parked),
    evidence: {
      golden: { matched: goldenMatched, total: goldenTotal },
      mismatches: mismatches.slice(0, CAMPAIGN_CAPS.mismatches),
      fuzz_seconds: Math.round(fuzz),
      coverage_src: covLines === 0 ? null : Math.min(100, Math.round(covWeighted / covLines)),
      tests_carried: Math.max(0, Math.round(input.suiteTests ?? carried)),
      lint: { tool: input.lintTool, warnings: input.measured?.lint === false ? null : lint },
    },
    unsafe: { budget: input.unsafeBudget, used: input.measured?.unsafe === false ? null : unsafeUsed, justified: unsafeJustified },
    index_tier: input.indexTier,
    live_verified: input.liveVerified,
    as_of: input.at,
  }
}
