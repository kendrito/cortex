/**
 * Shared helpers of the mini chat suites (not a suite itself): a scripted source at a scenario and step
 * (the chat fixture), the derived view, a static host, a fake session input (the main composer's shared
 * draft, with the input machine's commit rules), and a small mounted pane that wires the chat the way
 * `Pane.tsx` does (requests/A21.md item 1): `useMiniChat`, `MiniChatContext`, and either the full-screen
 * frame (`FullShell` with the chat in its slot) or the narrow sheet box.
 */

import { act, useSyncExternalStore, type ReactElement } from 'react'
import { FullShell } from '../../src/pane/components/shell/FullShell.js'
import { PaneCommandsContext, type PaneCommands } from '../../src/pane/components/shell/context.js'
import { MiniChat, MiniChatContext, useMiniChat, type MiniChatFeed, type MiniChatHost, type MiniChatSendResult, type MiniChatWiring } from '../../src/pane/chat/index.js'
import type { InputActionsLike, InputStateLike } from '../../src/pane/chat/send.js'
import { DevSource, parseParams, type DevChatHost, type Timers } from '../../src/pane/dev/index.js'
import { derive, type PaneView } from '../../src/pane/model/index.js'
import { MotionEngine } from '../../src/pane/motion/engine.js'
import type { FrameHost } from '../../src/pane/motion/clock.js'
import { MotionContext } from '../../src/pane/motion/react.js'
import { cx } from '../../src/pane/styles/cls.js'
import { env } from './dom-env.js'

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

export interface At { source: DevSource; timers: FakeTimers; chat: DevChatHost; view: () => PaneView; dispose: () => void }

/** The scripted source at a query (mockup URL parameters) with timers that run only on `advance`. */
export function sourceAt(query: string, opts: { approvalRow?: boolean; width?: number } = {}): At {
  const timers = new FakeTimers()
  const source = new DevSource({ params: parseParams(query, 1600), timers, chat: { approvalRow: opts.approvalRow === true } })
  const chat: DevChatHost = { get: () => source.getChat(), subscribe: fn => source.subscribeChat(fn), send: t => source.sendChat(t) }
  const view = (): PaneView => derive(source.get(), { paneWidth: opts.width ?? 1440 }, source.clock(), null).view
  return { source, timers, chat, view, dispose: () => { source.dispose() } }
}

/** A host with a fixed feed that the test changes by hand; records every send. */
export class StaticHost implements MiniChatHost {
  approvalRows: boolean
  /** true: like the fixture (a send answers an open question); false: like the app's live host. */
  answersQuestions: boolean
  feed: MiniChatFeed | null
  sent: string[] = []
  opened = 0
  result: MiniChatSendResult = { ok: true, queued: false }
  private fns = new Set<() => void>()
  private focus = new Set<() => void>()
  constructor(feed: MiniChatFeed | null, approvalRows = true, answersQuestions = true) { this.feed = feed; this.approvalRows = approvalRows; this.answersQuestions = answersQuestions }
  get = (): MiniChatFeed | null => this.feed
  subscribe = (fn: () => void): (() => void) => { this.fns.add(fn); return () => { this.fns.delete(fn) } }
  send(text: string): MiniChatSendResult { this.sent.push(text); return this.result }
  openInChat(): void { this.opened++ }
  onFocusRequest(fn: () => void): () => void { this.focus.add(fn); return () => { this.focus.delete(fn) } }
  set(feed: MiniChatFeed | null): void { this.feed = feed; for (const fn of [...this.fns]) fn() }
  requestFocus(): void { for (const fn of [...this.focus]) fn() }
}

/**
 * The main composer's per-session input, as the input machine behaves (ui-conversation facade/machine):
 * a plain draft is sent at once (mode 'queue', the facade's fixed `submit`) and its committed text cleared
 * synchronously; a "/command" goes to adjudication; while a command is claimed, Enter runs the claim with
 * the draft's arguments (machine `onEnter`); `setDraft` replaces the editor document, chips included
 * (`occurrences` are gone); attachments leave with the next send. Also the input shell's single-slot
 * bindings, which the mini chat must never take.
 */
export class FakeInput {
  state: InputStateLike & { draft: string; attachmentIds: string[]; phase: string; occurrences: unknown[]; queue: { id: string; content: { type: string; text: string }[]; source?: unknown }[] }
  sent: { text: string; attachments: string[]; mode: string }[] = []
  /** Claims run by Enter: `name:args`. */
  claimRuns: string[] = []
  calls: string[] = []
  readonly shell = { mirror: 'main', filePicker: 'main' }
  private claimName = ''
  private fns = new Set<() => void>()
  constructor(draft = '') { this.state = { draft, attachmentIds: [], phase: 'plain', occurrences: [], queue: [] } }
  private enter(mode: string): void {
    const d = this.state.draft
    if (this.state.phase === 'adjudicating' || this.state.phase === 'submitting') return
    if (this.state.phase === 'claimed') { this.claimRuns.push(`${this.claimName}:${d}`); this.patch({ phase: 'submitting' }); return }
    if (d.trim() === '') return
    if (d.trim().startsWith('/')) { this.patch({ phase: 'adjudicating' }); return }
    this.sent.push({ text: d.trim(), attachments: [...this.state.attachmentIds], mode })
    this.patch({ draft: '', attachmentIds: [] })
  }
  readonly actions: InputActionsLike & { bindMirror: () => void; bindFilePicker: () => void; addAttachments: () => boolean } = {
    setDraft: (t: string) => { this.calls.push(`setDraft:${t}`); this.patch({ draft: t, occurrences: [] }) },
    submit: () => { this.calls.push('submit'); this.enter('queue') },
    bindMirror: () => { this.calls.push('bindMirror'); this.shell.mirror = 'mini' },
    bindFilePicker: () => { this.calls.push('bindFilePicker'); this.shell.filePicker = 'mini' },
    addAttachments: () => { this.calls.push('addAttachments'); return true },
  }
  /** The input face with the requested mode entry (requests/A21.md item 10). */
  withSubmitAs(): InputActionsLike {
    return { ...this.actions, submitAs: (mode: 'queue' | 'steer') => { this.calls.push(`submitAs:${mode}`); this.enter(mode) } }
  }
  /** The person's own "/name" in the main composer was claimed by a command (adjudication outcome `claim`). */
  claim(name: string): void { this.claimName = name; this.patch({ phase: 'claimed' }) }
  patch(p: Partial<FakeInput['state']>): void { this.state = { ...this.state, ...p }; for (const fn of [...this.fns]) fn() }
  /** `useInput` over this store. */
  readonly useInput = <S,>(sel: (s: InputStateLike) => S): S => useStoreSel(this, sel)
  subscribe = (fn: () => void): (() => void) => { this.fns.add(fn); return () => { this.fns.delete(fn) } }
  get = (): InputStateLike => this.state
}

function useStoreSel<S>(store: { subscribe(fn: () => void): () => void; get(): InputStateLike }, sel: (s: InputStateLike) => S): S {
  return useSyncExternalStore(store.subscribe, () => sel(store.get()), () => sel(store.get()))
}

/* ------------------------------------------------------------------ mounting */

export class FakeFrames implements FrameHost {
  t = 0
  private seq = 0
  private cbs = new Map<number, (t: number) => void>()
  now(): number { return this.t }
  raf(cb: (t: number) => void): number { const id = ++this.seq; this.cbs.set(id, cb); return id }
  caf(id: number): void { this.cbs.delete(id) }
  tick(ms = 1000 / 60): void { this.t += ms; const all = [...this.cbs.values()]; this.cbs.clear(); for (const cb of all) cb(this.t) }
}

const noop = (): void => undefined
export const CMDS = { actions: {}, setUi: noop, open: noop, act: noop, toast: noop, input: () => null, ui: () => null, now: () => 0 } as unknown as PaneCommands

export interface Probe { wiring: MiniChatWiring | null; squeezes: [boolean, boolean][] }

/**
 * The chat wired as the pane wires it. `full`: the full-screen right column (FullShell with the chat in its
 * slot, fitRight live); `box`: the right column's chat box alone (no fitRight, so jsdom's zero heights never
 * squeeze it); `sheet`: the narrow full-screen bottom sheet (Docked's box); `none`: no chat at all (Docked
 * outside full screen, which has no mini chat), with the pane's wiring still in place.
 */
export function ChatPane({ view, host, devChat, sessionId, engine, mode, probe, extra, visible = true }: { view: PaneView; host?: MiniChatHost | null; devChat?: DevChatHost | null; sessionId: string; engine: MotionEngine; mode: 'full' | 'box' | 'sheet' | 'none'; probe?: Probe; extra?: ReactElement | null; visible?: boolean }): ReactElement {
  const w = useMiniChat({ gate: engine.gate, sessionId, chat: host ?? null, devChat: devChat ?? null, visible })
  if (probe) probe.wiring = w
  const onSqueeze = (sq: boolean, cf: boolean): void => { probe?.squeezes.push([sq, cf]); w.onSqueeze(sq, cf) }
  let body: ReactElement | null
  if (mode === 'none') body = null
  else if (mode === 'sheet') body = <div className={cx('mchat sheet', w.sheetMin && 'min')} data-aidlc-id="r-chat" role="region" aria-label="Mini chat"><MiniChat view={view} sheet /></div>
  else if (mode === 'box') body = <div className={cx('mchat')} data-aidlc-id="r-chat" role="region" aria-label="Mini chat"><MiniChat view={view} sheet={false} /></div>
  else body = <FullShell view={view} drawer={false} paneWidth={1440} chatState={w.chatState} onSqueeze={onSqueeze} chat={<MiniChat view={view} sheet={false} />} />
  return (
    <MotionContext.Provider value={engine}>
      <PaneCommandsContext.Provider value={CMDS}>
        <MiniChatContext.Provider value={w.context}>
          <div className={cx('root')}>
            {mode !== 'full' && <section data-aidlc-id="r-now"><button type="button" id="now-primary">Approve</button></section>}
            {body}
            {extra}
          </div>
        </MiniChatContext.Provider>
      </PaneCommandsContext.Provider>
    </MotionContext.Provider>
  )
}

/* ------------------------------------------------------------------ the chat's markup, every drawn state */

/**
 * Every distinct state of the chat's markup drawn in this suite: the outer HTML of each `r-chat` box,
 * recorded after every batch of DOM changes (a MutationObserver) and once more right before unmount. Each
 * suite file runs in its own process, so this holds that file's renders only. `assertChatClasses` checks
 * them all (the pane-shell suite's "only pane classes" rule, applied to the chat itself).
 */
export const chatRenders = new Set<string>()

function recordChat(host: HTMLElement): void {
  for (const box of Array.from(host.querySelectorAll('[data-aidlc-id="r-chat"]'))) chatRenders.add(box.outerHTML)
}

/** Records the chat drawn under `host` from now on; the returned function records the last state and stops. */
export function watchChat(host: HTMLElement): () => void {
  recordChat(host)
  const mo = new env.window.MutationObserver(() => { recordChat(host) })
  mo.observe(host, { subtree: true, childList: true, attributes: true, characterData: true })
  return () => { mo.takeRecords(); recordChat(host); mo.disconnect() }
}

/**
 * Every `class` attribute in the recorded chat markup is non-empty and every name in it carries the pane
 * prefix (React writes `class=""` for an empty `className`; the mockup writes no attribute). Returns the
 * number of renders checked.
 */
export function assertChatClasses(renders: Iterable<string> = chatRenders): number {
  let n = 0
  for (const h of renders) {
    n++
    for (const m of h.matchAll(/\sclass="([^"]*)"/gu)) {
      const value = m[1]!
      const at = m.index ?? 0
      if (value === '') throw new Error(`an empty class attribute in the chat: ${h.slice(Math.max(0, at - 80), at + 40)}`)
      for (const c of value.split(' ')) if (!c.startsWith('aidlc-')) throw new Error(`class "${c}" in "${value}" is not a pane class`)
    }
  }
  return n
}

export interface Mounted {
  host: HTMLElement
  engine: MotionEngine
  frames: FakeFrames
  probe: Probe
  render(el: ReactElement): Promise<void>
  q<T extends Element = HTMLElement>(id: string): T
  qa(sel: string): HTMLElement[]
  unmount(): Promise<void>
}

/** A React root in the jsdom document; the motion engine is reduced (everything lands at once) unless asked. */
export async function mount(el: (m: { engine: MotionEngine; probe: Probe }) => ReactElement, opts: { live?: boolean } = {}): Promise<Mounted> {
  const { createRoot } = await import('react-dom/client')
  const frames = new FakeFrames()
  const engine = new MotionEngine({ frames, reduced: () => opts.live !== true })
  const probe: Probe = { wiring: null, squeezes: [] }
  const doc = env.window.document
  const host = doc.createElement('div'); doc.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => { root.render(el({ engine, probe })) })
  engine.arm()
  const stopWatch = watchChat(host)
  return {
    host, engine, frames, probe,
    render: async (next: ReactElement) => { await act(async () => { root.render(next) }) },
    q: <T extends Element = HTMLElement>(id: string): T => { const n = host.querySelector<T>(`[data-aidlc-id="${id}"]`); if (!n) throw new Error(`no [data-aidlc-id="${id}"]`); return n },
    qa: (sel: string) => Array.from(host.querySelectorAll<HTMLElement>(sel)),
    unmount: async () => { stopWatch(); await act(async () => { root.unmount() }); host.remove(); engine.dispose() },
  }
}

/** Types into a React-controlled textarea the way the browser does (value setter, then an input event). */
export async function typeInto(t: HTMLTextAreaElement, value: string): Promise<void> {
  const setter = Object.getOwnPropertyDescriptor(env.window.HTMLTextAreaElement.prototype, 'value')!.set!
  await act(async () => { setter.call(t, value); t.dispatchEvent(new env.window.Event('input', { bubbles: true })) })
}

export async function key(t: HTMLElement, k: string, init: { shiftKey?: boolean } = {}): Promise<KeyboardEvent> {
  const e = new env.window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })
  await act(async () => { t.dispatchEvent(e) })
  return e
}

export async function click(el: Element): Promise<void> {
  await act(async () => { (el as HTMLElement).click() })
}

/** A minimal feed in the fixture's shapes. */
export function feed(items: MiniChatFeed['items'], last = 'Last line'): MiniChatFeed { return { last, items } }
