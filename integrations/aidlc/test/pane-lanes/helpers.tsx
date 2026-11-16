/**
 * Shared helpers of the lanes suites (not a suite itself): the scripted source at a scenario and step,
 * the derived view, a stub of the pane's commands for components rendered on their own, and a static
 * render of a component inside that context. `chainedAt`/`findChainedStep` derive a step with the memo
 * of the step before, for what the model remembers across steps (the handoff tag).
 */

import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ActionResult, PaneActions, PaneInput, SetupPlan, TaskDetail as TaskDetailPayload } from '../../src/contract/index.js'
import { DevSource, parseParams, type Timers } from '../../src/pane/dev/index.js'
import { DEFAULT_UI, derive, type PaneUi, type PaneView } from '../../src/pane/model/index.js'
import { PaneCommandsContext, type PaneCommands } from '../../src/pane/components/shell/context.js'

/** Timers that never fire by themselves (the scripted run holds at its step). */
export class StillTimers implements Timers {
  t = 1_000_000
  private seq = 0
  now(): number { return this.t }
  setTimeout(): unknown { return ++this.seq }
  clearTimeout(): void { /* nothing is queued */ }
}

export interface At { input: PaneInput; clock: number; source: DevSource }

/** The scripted source at a query (mockup URL parameters); dispose with `at.source.dispose()`. */
export function sourceAt(query: string): At {
  const source = new DevSource({ params: parseParams(query, 1600), timers: new StillTimers() })
  return { input: source.get(), clock: source.clock(), source }
}

/** The input and view at a query, with interface state (a docked pane of 420 px by default). */
export function viewAt(query: string, ui: Partial<PaneUi> = {}): { input: PaneInput; view: PaneView; clock: number } {
  const at = sourceAt(query)
  const view = derive(at.input, { ...DEFAULT_UI, paneWidth: 420, ...ui }, at.clock, null).view
  at.source.dispose()
  return { input: at.input, view, clock: at.clock }
}

/** The first step of a scenario (1 to `max`) whose docked view satisfies `pred`; null when none does. */
export function findStep(scn: string, pred: (v: PaneView) => boolean, extra = '', max = 80): number | null {
  for (let step = 1; step <= max; step++) {
    const { view } = viewAt(`scn=${scn}&at=${String(step)}${extra}`)
    if (pred(view)) return step
  }
  return null
}

export interface Chained { step: number; input: PaneInput; view: PaneView; clock: number }

/**
 * The view at `step` as a live pane sees it: one source built at `step - 1` and derived there (the memo
 * kept), then moved one step with `source.step()` and derived again with that memo. `viewAt` derives with
 * no memo, so every view is a first run, and a first run ages what the model remembers across steps (the
 * handoff tag of a first run is already two revisions old, model/agents.ts). Null past the script's end.
 */
export function chainedAt(scn: string, step: number, extra = '', ui: Partial<PaneUi> = {}): Chained | null {
  const source = new DevSource({ params: parseParams(`scn=${scn}&at=${String(step - 1)}${extra}`, 1600), timers: new StillTimers() })
  try {
    if (source.player.run === null || source.player.atEnd) return null
    const full = { ...DEFAULT_UI, paneWidth: 420, ...ui }
    const memo = derive(source.get(), full, source.clock(), null).memo
    // a run held at an approval on step - 1 goes on as the auto-approve does
    if (source.player.waiting) source.player.approve()
    source.step()
    const input = source.get(), clock = source.clock()
    return { step, input, view: derive(input, full, clock, memo).view, clock }
  } finally { source.dispose() }
}

/** The first step (1 to `max`) whose chained view (`chainedAt`) satisfies `pred`; null when none does. */
export function findChainedStep(scn: string, pred: (v: PaneView) => boolean, extra = '', max = 80): Chained | null {
  for (let step = 1; step <= max; step++) {
    const at = chainedAt(scn, step, extra)
    if (at === null) return null
    if (pred(at.view)) return at
  }
  return null
}

export interface Recorded { name: string; args: unknown[] }

/** Contract actions that record every call; `fetchTask` answers with `task` (or rejects without one). */
export function recordingActions(task?: TaskDetailPayload): { actions: PaneActions; calls: Recorded[] } {
  const calls: Recorded[] = []
  const ok = (): Promise<ActionResult> => Promise.resolve({ ok: true, rev: 1 })
  const plan: SetupPlan = { v: 1, kind: 'init', workspace: '/w', profile: 'standard', mode: 'assisted', agent: 'generic', count: 0, files: [], notes: [] }
  const rec = (name: string, ...args: unknown[]): void => { calls.push({ name, args }) }
  const actions: PaneActions = {
    approve: a => { rec('approve', a); return ok() },
    requestChanges: (a, n) => { rec('requestChanges', a, n); return ok() },
    answerInChat: () => { rec('answerInChat') },
    resumeRun: o => { rec('resumeRun', o); return ok() },
    retryKit: () => { rec('retryKit'); return ok() },
    stopCampaign: () => { rec('stopCampaign'); return ok() },
    setup: p => { rec('setup', p); const done: ActionResult = { ok: true, rev: 1 }; return Promise.resolve<ActionResult | SetupPlan>(p ? plan : done) },
    turnOn: () => { rec('turnOn') },
    loadConfig: () => { rec('loadConfig'); return Promise.reject(new Error('not in this test')) },
    saveConfig: (c, v) => { rec('saveConfig', c, v); return ok() },
    openFile: p => { rec('openFile', p) },
    openAgent: id => { rec('openAgent', id) },
    fetchTask: id => { rec('fetchTask', id); return task ? Promise.resolve(task) : Promise.reject(new Error('no task here')) },
    fetchDoc: () => Promise.resolve(''),
    fetchRequirement: () => Promise.reject(new Error('not in this test')),
    fetchUnit: () => Promise.reject(new Error('not in this test')),
  }
  return { actions, calls }
}

/** The pane's commands for a component rendered on its own: records open, act, toast and every ui patch. */
export function stubCommands(actions: PaneActions, ui: PaneUi = DEFAULT_UI): { commands: PaneCommands; log: Recorded[]; ui: () => PaneUi } {
  const log: Recorded[] = []
  let cur = ui
  const commands: PaneCommands = {
    actions,
    setUi: patch => { const p = typeof patch === 'function' ? patch(cur) : patch; cur = { ...cur, ...p }; log.push({ name: 'setUi', args: [p] }) },
    open: t => { log.push({ name: 'open', args: [t] }) },
    act: (id, extra) => { log.push({ name: 'act', args: [id, extra] }) },
    toast: m => { log.push({ name: 'toast', args: [m] }) },
    input: () => { throw new Error('not in this test') },
    ui: () => cur,
    now: () => 0,
  }
  return { commands, log, ui: () => cur }
}

/** Static markup of `node` inside the pane's command context (no effects run). */
export function renderWith(node: ReactNode, commands?: PaneCommands): string {
  const c = commands ?? stubCommands(recordingActions().actions).commands
  return renderToStaticMarkup(<PaneCommandsContext.Provider value={c}>{node}</PaneCommandsContext.Provider>)
}

/** A detached element holding `html`, for querying static markup (needs the jsdom globals of dom-env). */
export function parse(html: string): HTMLElement {
  const div = document.createElement('div')
  div.innerHTML = html
  return div
}

/** Count of `needle` in `hay`. */
export function count(hay: string, needle: string): number {
  let n = 0, i = 0
  for (;;) { i = hay.indexOf(needle, i); if (i < 0) return n; n++; i += needle.length }
}
