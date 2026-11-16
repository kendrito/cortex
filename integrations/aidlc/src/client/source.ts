/**
 * The real `PaneSource` one tab body hands its pane (MASTER-PLAN A.4 contract/pane.ts): the Session's feed
 * (shared by every tab body, title and badge of that Session) plus this body's own host flags (full
 * screen from the dock strip, visible, reduced motion).
 *
 * While the body is hidden (another Session in front, the dock collapsed, a different tab selected) the
 * source holds its notifications: the pane draws nothing new, and on return it gets one notification with
 * the current input (FINAL-DESIGN 11 item 8, MASTER-PLAN D.1 "Hidden tab"). The feed keeps reading, so the
 * input is current at once.
 */

import type { PaneInput, PaneSource } from '../contract/index.js'
import type { SessionFeed } from './feed.js'

export type HostFlags = PaneInput['host']

export class BodySource implements PaneSource {
  private host: HostFlags
  private input: PaneInput
  private readonly listeners = new Set<() => void>()
  private held = false
  private unsubscribeFeed: (() => void) | null = null

  constructor(private readonly feed: SessionFeed, host: HostFlags) {
    this.host = { ...host }
    this.input = this.compose()
  }

  get(): PaneInput { return this.input }

  subscribe(onChange: () => void): () => void {
    this.listeners.add(onChange)
    if (this.unsubscribeFeed === null) this.unsubscribeFeed = this.feed.subscribe(() => { this.onFeed() })
    // a change between the first get() and this subscription is not lost
    if (this.refresh()) queueMicrotask(() => { if (this.listeners.has(onChange)) onChange() })
    return () => {
      this.listeners.delete(onChange)
      if (this.listeners.size === 0 && this.unsubscribeFeed !== null) { this.unsubscribeFeed(); this.unsubscribeFeed = null }
    }
  }

  /** The body's host flags; a change notifies at once (the visible flip included), then a hidden body holds. */
  setHost(next: Partial<HostFlags>): void {
    const host = { ...this.host, ...next }
    if (host.fullscreen === this.host.fullscreen && host.visible === this.host.visible && host.reducedMotion === this.host.reducedMotion) return
    this.host = host
    this.held = false
    if (this.refresh(true)) this.notify()
  }

  private onFeed(): void {
    if (!this.host.visible) { this.held = true; return }
    if (this.refresh()) this.notify()
  }

  /** Recompose when the feed or the host flags changed; true when the input object changed. */
  private refresh(force = false): boolean {
    const s = this.feed.get()
    const cur = this.input
    if (!force && cur.snapshot === s.snapshot && cur.tree === s.tree && cur.session === s.session) return false
    const next = this.compose()
    if (next.snapshot === cur.snapshot && next.tree === cur.tree && next.session === cur.session && next.host === cur.host) return false
    this.input = next
    return true
  }

  private compose(): PaneInput {
    const s = this.feed.get()
    const host = this.input !== undefined && sameHost(this.input.host, this.host) ? this.input.host : { ...this.host }
    return { snapshot: s.snapshot, tree: s.tree, session: s.session, host }
  }

  private notify(): void {
    for (const fn of Array.from(this.listeners)) fn()
  }

  /** True while a change waits for the body to be visible again (tests). */
  get holding(): boolean { return this.held }
}

function sameHost(a: HostFlags, b: HostFlags): boolean {
  return a.fullscreen === b.fullscreen && a.visible === b.visible && a.reducedMotion === b.reducedMotion
}
