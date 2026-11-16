/**
 * Shared helpers of the campaign view suites (not a suite itself): views derived from the contract
 * fixtures (the mockup's 214-unit C++ to Rust campaign) and from large campaigns (1,800 and 2,400 units),
 * pane commands that record what the components ask for, and a provider to render a component alone.
 */

import type { ReactNode } from 'react'
import type { Campaign, CampaignActive, CampaignModule, PaneActions, PaneInput, UnitEvidence, UnitState } from '../../src/contract/index.js'
import { UNIT_CHARS } from '../../src/contract/index.js'
import { PaneCommandsContext, type PaneCommands } from '../../src/pane/components/shell/context.js'
import { DEFAULT_UI, derive, type ModelMemo, type PaneUi, type PaneView } from '../../src/pane/model/index.js'
import { AT, paneInput, translationSnapshot } from '../fixtures/contract/snapshots.js'
import { spyActions } from '../pane-shell/helpers.js'

export const NOW = Date.parse(AT) + 60_000

/**
 * The session's model label in these suites: a neutral word, unlike the evidence record's
 * `model-label-1` (the unit view shows the session's label over the record's, FINAL-DESIGN 5.8).
 */
export const SESSION_MODEL = 'model-label-session'

/** A pane input around the fixture translation snapshot, with an optional edit of its campaign block. */
export function translationInput(edit?: (c: Campaign) => void, fullscreen = false): PaneInput {
  const snap = translationSnapshot()
  if (edit) edit(snap.campaign!)
  const input = paneInput(snap, fullscreen)
  return { ...input, session: { ...input.session, modelLabel: SESSION_MODEL } }
}

/** The view of an input (docked at 420 px unless the ui says otherwise). */
export function viewOf(input: PaneInput, ui: Partial<PaneUi> = {}, memo?: ModelMemo | null): { view: PaneView; memo: ModelMemo } {
  return derive(input, { paneWidth: input.host.fullscreen ? 1440 : 420, ...ui }, NOW, memo ?? null)
}

const BIG_MODULES = ['geom', 'index', 'poly', 'mesh', 'io', 'simplify', 'cli']

/**
 * A campaign of `n` units over seven modules (units=1800 variant of C.2): earlier modules further along,
 * a few units in flight, one parked. Above UNIT_STRING_MAX the unit string is null and only counts go.
 */
export function bigCampaign(n: number, withString = n <= 2000): Campaign {
  const per = BIG_MODULES.map((_, m) => Math.floor(n / BIG_MODULES.length) + (m < n % BIG_MODULES.length ? 1 : 0))
  const states: UnitState[][] = per.map((count, m) => Array.from({ length: count }, (_, i): UnitState => {
    if (m < 2) return i % 9 === 0 ? 'integrated' : 'verified'
    const h = Math.floor(count / 2)
    if (m === 2) return i < h ? 'verified' : i < h + 3 ? 'compiling' : i === h + 3 ? 'failed' : 'queued'
    if (m === 3) return i < 2 ? 'equivalence' : i === 2 ? 'reviewing' : 'queued'
    if (m === 5 && i === 0) return 'parked'
    return 'queued'
  }))
  const flat = states.flat()
  const k = (list: UnitState[], ...s: UnitState[]) => list.filter(x => s.includes(x)).length
  const modules: CampaignModule[] = BIG_MODULES.map((id, m) => {
    const list = states[m]!
    const counts: Partial<Record<UnitState, number>> = {}
    for (const s of list) counts[s] = (counts[s] ?? 0) + 1
    return { id, name: id, order: m, total: list.length, verified: k(list, 'verified', 'integrated'), parked: k(list, 'parked'), in_flight: k(list, 'captured', 'translating', 'compiling', 'equivalence', 'reviewing', 'failed'), counts }
  })
  let at = 0
  const offsets = per.map(c => { const o = at; at += c; return o })
  const active: CampaignActive[] = []
  states.forEach((list, m) => list.forEach((s, i) => {
    if (!['captured', 'translating', 'compiling', 'equivalence', 'reviewing', 'failed'].includes(s)) return
    const index = offsets[m]! + i
    const name = `${BIG_MODULES[m]!}::unit_${String(i)}`
    active.push({ id: name, index, name, module: BIG_MODULES[m]!, step: s, state_by_step: ['pass', s === 'compiling' ? 'running' : 'pass', s === 'failed' ? 'fail' : 'pending', 'pending', 'pending'], agent: null, attempt: 1, round: s === 'compiling' ? 1 : null, pairs: 100, message: s === 'failed' ? 'Not equivalent: input 3, expected 1, got 2' : null })
  }))
  const parkIndex = offsets[5]!
  return {
    id: 'camp-big', stage: 'running', pair: { from: 'C++', to: 'Rust' }, files: 2_400, loc: { total: 410_000, verified: 150_000 }, eta_minutes: 300,
    totals: { queued: k(flat, 'queued'), captured: k(flat, 'captured'), in_progress: k(flat, 'translating', 'compiling', 'equivalence', 'reviewing'), verified: k(flat, 'verified'), integrated: k(flat, 'integrated'), parked: k(flat, 'parked'), failed: k(flat, 'failed'), stale: 0 },
    modules,
    units: withString ? flat.map(s => UNIT_CHARS[s]).join('') : null,
    unit_index: BIG_MODULES.map((module, m) => ({ module, count: per[m]! })),
    active,
    parked: [{ id: 'simplify::unit_0', index: parkIndex, name: 'simplify::unit_0', module: 'simplify', reason: 'Recursion depth differs on 3 inputs', bridge: 'FFI stub' }],
    evidence: { golden: { matched: 90_000, total: 90_000 }, mismatches: [], fuzz_seconds: 3_600, coverage_src: 71, tests_carried: 1_900, lint: { tool: 'clippy', warnings: 0 }, },
    unsafe: { budget: 8, used: 1, justified: 1 },
    index_tier: { tier: 2, label: 'tree-sitter' }, live_verified: true, as_of: AT,
  }
}

/** A pane input around a large campaign. */
export function bigInput(n: number, withString = n <= 2000, fullscreen = false): PaneInput {
  return translationInput(c => { Object.assign(c, bigCampaign(n, withString)) }, fullscreen)
}

/** Evidence of a unit as the host's lazy route would send it. */
export function evidence(over: Partial<UnitEvidence> = {}): UnitEvidence {
  return {
    v: 1, id: 'poly::clip_ring', name: 'poly::clip_ring', module: 'poly', state: 'failed', level: 'static',
    tests: { carried: 4, generated: 0, passed: 4, failed: 0 }, golden: { matched: 214, total: 217 }, coverage_src: null, fuzz_seconds: 0,
    mismatches: [{ input: 'input 217', expected: '-0.0', got: '0.0' }], compile_rounds: 2, lint_warnings: 0, unsafe: { blocks: 0, justified: 0 },
    attempts: 2, model: 'model-label-1', tokens: 0, duration_ms: 0, source_hash: null, source_files: ['src/poly/clip_ring.cpp'], target_files: ['src/poly/clip_ring.rs'],
    network: [], as_of: AT, ...over,
  }
}

export interface Recorder {
  cmds: PaneCommands
  opened: string[]
  ui: Partial<PaneUi>[]
  files: string[]
  fetched: string[]
}

/**
 * Pane commands that record opens, ui patches, opened files and evidence fetches. `ui` is what the
 * shell's interface state holds (`ui()`; for example the wafer's `waferFocus` kept across a remount).
 */
export function recorder(input: PaneInput = translationInput(), fetchUnit?: (id: string) => Promise<UnitEvidence>, ui: Partial<PaneUi> = {}): Recorder {
  const opened: string[] = []
  const patches: Partial<PaneUi>[] = []
  const state: PaneUi = { ...DEFAULT_UI, ...ui }
  const files: string[] = []
  const fetched: string[] = []
  const spy = spyActions()
  const actions: PaneActions = {
    ...spy.actions,
    openFile: (p: string) => { files.push(p) },
    fetchUnit: (id: string) => { fetched.push(id); return fetchUnit ? fetchUnit(id) : Promise.reject(new Error('no evidence in this test')) },
  }
  const cmds: PaneCommands = {
    actions,
    setUi: p => { patches.push(typeof p === 'function' ? p(state) : p) },
    open: t => { opened.push(t) },
    act: () => undefined,
    toast: () => undefined,
    input: () => input,
    ui: () => state,
    now: () => NOW,
  }
  return { cmds, opened, ui: patches, files, fetched }
}

/** Renders `children` with the pane's commands. */
export function Provide({ cmds, children }: { cmds: PaneCommands; children: ReactNode }) {
  return <PaneCommandsContext.Provider value={cmds}>{children}</PaneCommandsContext.Provider>
}

/** Every class attribute value in `html` and whether each class is a pane class. */
export function foreignClasses(html: string): string[] {
  const out: string[] = []
  for (const m of html.matchAll(/class="([^"]*)"/gu)) for (const c of m[1]!.split(/\s+/u)) if (c && !c.startsWith('aidlc-')) out.push(c)
  return out
}

export const BANNED = /\b(Claude|Anthropic|OpenAI|ChatGPT|Gemini|DeepSeek|Copilot)\b/u

export { count, sourceAt, stepWith } from '../pane-shell/helpers.js'
