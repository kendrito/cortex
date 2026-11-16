/**
 * A test-only React DevTools global hook that counts renders (MASTER-PLAN D.1 "components re-rendered by
 * an activity-only frame"). Import it FIRST in a suite, before anything that loads react-dom: react-dom
 * looks for `__REACT_DEVTOOLS_GLOBAL_HOOK__` once, when it loads, and then hands every commit to
 * `onCommitFiberRoot`.
 *
 * A commit is read the way the DevTools read it: from the root, a fiber's children are visited only when
 * they were reconciled in this commit (the child pointer differs from the previous version's; a subtree
 * React bailed out of keeps the same child object), and a component counts as rendered when its fiber
 * carries React's `PerformedWork` flag (set when its function ran; a fiber cloned for a bail-out has it
 * cleared). Nothing here leaves the process.
 */

/** The fields of a React 18 fiber this hook reads. */
export interface Fiber {
  tag: number
  type: unknown
  flags: number
  child: Fiber | null
  sibling: Fiber | null
  return: Fiber | null
  alternate: Fiber | null
  memoizedProps: unknown
}

export interface Rendered { name: string; fiber: Fiber }

/** React 18 `PerformedWork` (ReactFiberFlags). */
const PERFORMED_WORK = 1
/** Function, class, indeterminate, forwardRef and simple memo components (ReactWorkTags). Tag 14 (memo with a
 * wrapper fiber) is left out: its inner component has its own fiber, which is the one counted. */
const COMPONENT_TAGS: ReadonlySet<number> = new Set([0, 1, 2, 11, 15])

let sink: Rendered[] | null = null
let injected = false

/** The component's name (esbuild may suffix a digit to a renamed function: dropped). */
export function fiberName(f: Fiber): string | null {
  type Named = { displayName?: string; name?: string }
  const t: unknown = f.type
  let fn: Named | null = null
  if (typeof t === 'function') fn = t as Named
  else if (t !== null && typeof t === 'object') {
    const o = t as { type?: unknown; render?: unknown }
    if (typeof o.type === 'function') fn = o.type as Named
    else if (typeof o.render === 'function') fn = o.render as Named
  }
  const name = fn?.displayName ?? fn?.name ?? null
  return name ? name.replace(/\d+$/u, '') : null
}

function walk(next: Fiber, out: Rendered[]): void {
  if (COMPONENT_TAGS.has(next.tag) && (next.flags & PERFORMED_WORK) !== 0) {
    const name = fiberName(next)
    if (name) out.push({ name, fiber: next })
  }
  const prev = next.alternate
  if (prev !== null && prev.child === next.child) return // React bailed out of this subtree
  for (let c = next.child; c !== null; c = c.sibling) walk(c, out)
}

const g = globalThis as Record<string, unknown>
if (g.__REACT_DEVTOOLS_GLOBAL_HOOK__ === undefined) {
  g.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    isDisabled: false,
    supportsFiber: true,
    renderers: new Map(),
    inject: (): number => { injected = true; return 1 },
    onCommitFiberRoot: (_id: number, root: { current: Fiber }): void => { if (sink) walk(root.current, sink) },
    onCommitFiberUnmount: (): void => { /* not counted */ },
    onPostCommitFiberRoot: (): void => { /* not counted */ },
    // present, so react-dom counts the hook as found and prints no "Download the React DevTools" hint
    checkDCE: (): void => { /* nothing to check in a test bundle */ },
  }
}

/** True once react-dom has injected itself into the hook (the hook was installed before it loaded). */
export function hookInjected(): boolean { return injected }

/** Starts collecting the components rendered by every commit until `stop()`, which returns them. */
export function recordRenders(): { stop: () => Rendered[] } {
  const out: Rendered[] = []
  sink = out
  return { stop: () => { if (sink === out) sink = null; return out } }
}

/** The nearest fiber named `name` from `f` up (itself included), or null. */
export function closest(f: Fiber, name: string): Fiber | null {
  for (let x: Fiber | null = f; x !== null; x = x.return) if (COMPONENT_TAGS.has(x.tag) && fiberName(x) === name) return x
  return null
}
