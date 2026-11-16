/**
 * Shared helpers of the pane shell suites (not a suite itself): deterministic timers for the scripted
 * source, a source at a scenario and step, a static render of the pane, and a jsdom window.
 */

import { renderToStaticMarkup } from 'react-dom/server'
import type { ActionResult, Approval, PaneActions, PaneInput, PaneSource, RepoConfig, RepoConfigValues, SetupPlan } from '../../src/contract/index.js'
import { createDevActions, DevSource, parseParams, type Timers } from '../../src/pane/dev/index.js'
import type { PaneUi } from '../../src/pane/model/index.js'
import { Pane } from '../../src/pane/components/shell/Pane.js'

/** Timers that never fire by themselves: `advance(ms)` runs what is due, in time order. */
export class FakeTimers implements Timers {
  t = 1_000_000
  private seq = 0
  private queue = new Map<number, { at: number; fn: () => void }>()
  now(): number { return this.t }
  setTimeout(fn: () => void, ms: number): unknown { const id = ++this.seq; this.queue.set(id, { at: this.t + Math.max(0, ms), fn }); return id }
  clearTimeout(h: unknown): void { this.queue.delete(h as number) }
  advance(ms: number): void {
    const end = this.t + ms
    for (;;) {
      let next: [number, { at: number; fn: () => void }] | undefined
      for (const e of this.queue) if (e[1].at <= end && (next === undefined || e[1].at < next[1].at)) next = e
      if (next === undefined) break
      this.queue.delete(next[0]); this.t = Math.max(this.t, next[1].at); next[1].fn()
    }
    this.t = end
  }
}

/** A scripted source at a scenario and step (mockup URL parameters), with timers that never fire. */
export function sourceAt(query: string, viewport = 1600): { source: DevSource; timers: FakeTimers; dispose: () => void } {
  const timers = new FakeTimers()
  const source = new DevSource({ params: parseParams(query, viewport), timers })
  return { source, timers, dispose: () => { source.dispose() } }
}

/** The first `at` of a live scenario whose Now card has `kind` (null when none up to `max`). */
export function stepWith(scn: 'general' | 'translation', pred: (input: PaneInput) => boolean, max = 80): number | null {
  for (let at = 1; at <= max; at++) {
    const s = sourceAt(`scn=${scn}&at=${String(at)}`)
    const ok = pred(s.source.get())
    s.dispose()
    if (ok) return at
  }
  return null
}

/** A fixed source: one input, never changes. */
export function fixedSource(input: PaneInput): PaneSource {
  return { get: () => input, subscribe: () => () => undefined }
}

export interface Calls { name: string; args: unknown[] }

/**
 * Actions that record every call and resolve at once. `config` is what `loadConfig` answers (absent: it
 * rejects, so the settings layer shows its read failure); `saveConfig` answers `{ ok: true, rev }`.
 */
export function spyActions(rev = 1, config?: () => RepoConfig): { actions: PaneActions; calls: Calls[] } {
  const calls: Calls[] = []
  const ok = (): Promise<ActionResult> => Promise.resolve({ ok: true, rev })
  const rec = <T,>(name: string, out: T) => (...args: unknown[]): T => { calls.push({ name, args }); return out }
  const plan: SetupPlan = { v: 1, kind: 'init', workspace: '/w', profile: 'standard', mode: 'assisted', agent: 'generic', count: 3, files: [{ path: 'aidlc/a.md', action: 'create' }, { path: 'aidlc/b.md', action: 'create' }, { path: 'docs/c.md', action: 'create' }], notes: [] }
  const actions: PaneActions = {
    approve: (a: Approval) => rec('approve', ok())(a),
    requestChanges: (a: Approval, note: string) => rec('requestChanges', ok())(a, note),
    answerInChat: () => rec('answerInChat', undefined)(),
    resumeRun: (o?: { continue?: boolean; raiseLimit?: boolean }) => rec('resumeRun', ok())(o),
    retryKit: () => rec('retryKit', ok())(),
    stopCampaign: () => rec('stopCampaign', ok())(),
    setup: (preview: boolean, choice?: RepoConfigValues) => rec<Promise<ActionResult | SetupPlan>>('setup', preview ? Promise.resolve(plan) : ok())(...(choice === undefined ? [preview] : [preview, choice])),
    loadConfig: () => rec<Promise<RepoConfig>>('loadConfig', config ? Promise.resolve(config()) : Promise.reject(new Error('not in this test')))(),
    saveConfig: (c: RepoConfig, v: RepoConfigValues) => rec('saveConfig', ok())(c, v),
    turnOn: () => rec('turnOn', undefined)(),
    openFile: (p: string) => rec('openFile', undefined)(p),
    openAgent: (id: string) => rec('openAgent', undefined)(id),
    fetchTask: () => Promise.reject(new Error('not in this test')),
    fetchDoc: () => Promise.resolve(''),
    fetchRequirement: () => Promise.reject(new Error('not in this test')),
    fetchUnit: () => Promise.reject(new Error('not in this test')),
  }
  return { actions, calls }
}

/**
 * Static markup of the pane for a scripted source (no effects run: what the first paint draws). `linger`
 * is the harness's `dev.linger` (the harness passes `DEMO_LINGER`); absent, the product windows apply.
 * `replay` passes the source's fast-forwarded steps as the harness does (`dev.replay`).
 */
export function renderPane(source: DevSource, initialUi: Partial<PaneUi> = {}, noRoute = false, linger?: { doneMs: number; failedMs: number }, replay = false): string {
  const actions = createDevActions(source)
  const dev = { chat: { get: () => source.getChat(), subscribe: (fn: () => void) => source.subscribeChat(fn), send: (t: string) => source.sendChat(t) }, clock: () => source.clock(), ui: { view: null, open: null, sel: null }, approveRoute: !noRoute }
  return renderToStaticMarkup(
    <Pane source={source} actions={actions} initialUi={initialUi} dev={{ ...dev, ...(linger ? { linger } : {}), ...(replay ? { replay: () => source.replay() } : {}) }} />,
  )
}

/** Count of `needle` in `hay`. */
export function count(hay: string, needle: string): number {
  let n = 0, i = 0
  for (;;) { i = hay.indexOf(needle, i); if (i < 0) return n; n++; i += needle.length }
}

export { installDom } from './jsdom.js'
