/**
 * Import this first in a suite that mounts React into the DOM: it installs jsdom before React and
 * react-dom are evaluated, so react-dom sees a DOM when it starts.
 *
 * It also installs a test-only `MessageChannel` that holds no handle. React 18.3's `act()` queues its
 * work through Node's `setImmediate`, which it reaches with `module.require('timers')`; in the esbuild
 * bundle `module` is the CommonJS shim without `require`, so `act()` falls back to `new MessageChannel()`
 * and leaves `port1.onmessage` set. Node's real ports stay ref'd while they have a listener and are never
 * closed, so the test process would never exit. This channel delivers through `setImmediate` instead.
 */

import { installDom } from './jsdom.js'

type Listener = (e: { data: unknown }) => void

class ShimPort {
  onmessage: Listener | null = null
  other: ShimPort | null = null
  private readonly listeners = new Set<Listener>()
  private closed = false

  postMessage(data: unknown): void {
    const to = this.other
    if (!to || this.closed) return
    setImmediate(() => { to.deliver(data) })
  }

  deliver(data: unknown): void {
    if (this.closed) return
    const e = { data }
    this.onmessage?.(e)
    for (const fn of Array.from(this.listeners)) fn(e)
  }

  start(): void { /* delivery needs no start */ }
  close(): void { this.closed = true; this.onmessage = null; this.listeners.clear() }
  ref(): void { /* holds no handle */ }
  unref(): void { /* holds no handle */ }
  addEventListener(type: string, fn: Listener): void { if (type === 'message') this.listeners.add(fn) }
  removeEventListener(_type: string, fn: Listener): void { this.listeners.delete(fn) }
}

class ShimMessageChannel {
  readonly port1 = new ShimPort()
  readonly port2 = new ShimPort()
  constructor() { this.port1.other = this.port2; this.port2.other = this.port1 }
}

const g = globalThis as Record<string, unknown>
const savedChannel = Object.getOwnPropertyDescriptor(g, 'MessageChannel')
Object.defineProperty(g, 'MessageChannel', { value: ShimMessageChannel, configurable: true, writable: true })

const dom = installDom()

export const env = {
  window: dom.window,
  cleanup: (): void => {
    dom.cleanup()
    if (savedChannel) Object.defineProperty(g, 'MessageChannel', savedChannel); else delete g.MessageChannel
  },
}
