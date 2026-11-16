/**
 * (Copy of test/pane-shell/jsdom.ts, so the chat suites do not depend on another package's test files.)
 * A jsdom window installed as the globals React and the motion engine need. No React import here, so a
 * suite can install the DOM before React is first evaluated (dom-env.ts).
 */

import { createRequire } from 'node:module'

export function installDom(): { window: Window & typeof globalThis; cleanup: () => void } {
  // loaded at run time from the checkout's node_modules (never bundled)
  const req = createRequire(import.meta.url)
  const { JSDOM } = req('jsdom') as { JSDOM: new (html: string, opts?: Record<string, unknown>) => { window: Window & typeof globalThis } }
  const dom = new JSDOM('<!doctype html><html><head></head><body><div id="body" style="position:relative;width:420px;height:800px"></div></body></html>', { pretendToBeVisual: true })
  const g = globalThis as Record<string, unknown>
  const w = dom.window as unknown as Record<string, unknown>
  const classes = new Set(['HTMLElement', 'Element', 'Node', 'Event', 'CustomEvent', 'KeyboardEvent', 'MouseEvent'])
  const keys = ['window', 'document', 'navigator', ...classes, 'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle']
  const saved = new Map<string, PropertyDescriptor | undefined>()
  for (const k of keys) {
    saved.set(k, Object.getOwnPropertyDescriptor(g, k))
    const v = w[k]
    Object.defineProperty(g, k, { value: typeof v === 'function' && !classes.has(k) ? (v as (...a: unknown[]) => unknown).bind(dom.window) : v, configurable: true, writable: true })
  }
  g.IS_REACT_ACT_ENVIRONMENT = true
  return {
    window: dom.window,
    cleanup: () => {
      for (const [k, d] of saved) { if (d) Object.defineProperty(g, k, d); else delete g[k] }
      dom.window.close()
    },
  }
}
