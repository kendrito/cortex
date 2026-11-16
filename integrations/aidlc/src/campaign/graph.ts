/**
 * Dependency graph of the plan stage (B.2): strongly connected groups collapsed into one node
 * (mutual recursion is one unit), then a topological order with leaves first (a callee before its
 * callers). Ties are broken by: tested first, lower complexity first, more dependents first
 * (unblocks more), then a stable key, so the same index always gives the same order.
 * Edges point from the dependent to its dependency (caller to callee). Iterative throughout, so
 * deep call chains cannot overflow the stack.
 */

import { Heap, cmp } from './util.js'

/** Tarjan's algorithm, iterative. Components come out in reverse topological order of the condensation. */
export function stronglyConnected(nodes: readonly string[], edges: readonly (readonly [string, string])[]): string[][] {
  const adj = new Map<string, string[]>()
  for (const n of nodes) adj.set(n, [])
  for (const [a, b] of edges) if (adj.has(a) && adj.has(b)) adj.get(a)!.push(b)
  const index = new Map<string, number>()
  const low = new Map<string, number>()
  const onStack = new Set<string>()
  const stack: string[] = []
  const out: string[][] = []
  let counter = 0
  for (const start of nodes) {
    if (index.has(start)) continue
    const work: { node: string; next: number }[] = [{ node: start, next: 0 }]
    index.set(start, counter); low.set(start, counter); counter++
    stack.push(start); onStack.add(start)
    while (work.length > 0) {
      const frame = work[work.length - 1]!
      const succ = adj.get(frame.node)!
      if (frame.next < succ.length) {
        const w = succ[frame.next++]!
        if (!index.has(w)) {
          index.set(w, counter); low.set(w, counter); counter++
          stack.push(w); onStack.add(w)
          work.push({ node: w, next: 0 })
        } else if (onStack.has(w)) {
          low.set(frame.node, Math.min(low.get(frame.node)!, index.get(w)!))
        }
        continue
      }
      work.pop()
      const parent = work[work.length - 1]
      if (parent !== undefined) low.set(parent.node, Math.min(low.get(parent.node)!, low.get(frame.node)!))
      if (low.get(frame.node) === index.get(frame.node)) {
        const comp: string[] = []
        for (;;) {
          const w = stack.pop()!
          onStack.delete(w)
          comp.push(w)
          if (w === frame.node) break
        }
        out.push(comp)
      }
    }
  }
  return out
}

export interface Component {
  id: number
  members: string[]          // node ids in input order
  deps: number[]             // components this one depends on
  dependents: number[]       // components that depend on this one
}

/** Collapse strongly connected groups; component ids are stable in input order of their first member. */
export function condense(nodes: readonly string[], edges: readonly (readonly [string, string])[]): { components: Component[]; of: Map<string, number> } {
  const order = new Map(nodes.map((n, i) => [n, i]))
  const comps = stronglyConnected(nodes, edges)
    .map(members => members.sort((a, b) => order.get(a)! - order.get(b)!))
    .sort((a, b) => order.get(a[0]!)! - order.get(b[0]!)!)
  const of = new Map<string, number>()
  const components: Component[] = comps.map((members, id) => { for (const m of members) of.set(m, id); return { id, members, deps: [], dependents: [] } })
  const seen = new Set<string>()
  for (const [a, b] of edges) {
    const ca = of.get(a)
    const cb = of.get(b)
    if (ca === undefined || cb === undefined || ca === cb) continue
    const key = `${ca}:${cb}`
    if (seen.has(key)) continue
    seen.add(key)
    components[ca]!.deps.push(cb)
    components[cb]!.dependents.push(ca)
  }
  return { components, of }
}

export interface Rank { tested: boolean; complexity: number; key: string }

/** Topological order of components, leaves first, with the tie rules. */
export function leavesFirst(components: readonly Component[], rank: (c: Component) => Rank): number[] {
  const remaining = components.map(c => c.deps.length)
  const ranks = components.map(rank)
  const before = (a: number, b: number): boolean => {
    const x = ranks[a]!
    const y = ranks[b]!
    if (x.tested !== y.tested) return x.tested
    if (x.complexity !== y.complexity) return x.complexity < y.complexity
    const dx = components[a]!.dependents.length
    const dy = components[b]!.dependents.length
    if (dx !== dy) return dx > dy
    const k = cmp(x.key, y.key)
    return k !== 0 ? k < 0 : a < b
  }
  const ready = new Heap<number>(before)
  components.forEach((c, i) => { if (remaining[i] === 0) ready.push(i) })
  const out: number[] = []
  while (ready.size > 0) {
    const next = ready.pop()!
    out.push(next)
    for (const dep of components[next]!.dependents) {
      const left = (remaining[dep] ?? 0) - 1
      remaining[dep] = left
      if (left === 0) ready.push(dep)
    }
  }
  return out
}

/** Longest-path level of each component in the condensation (leaves are level 0): the plan's waves. */
export function levels(components: readonly Component[], order: readonly number[]): number[] {
  const level = components.map(() => 0)
  for (const id of order) for (const dep of components[id]!.deps) level[id] = Math.max(level[id]!, level[dep]! + 1)
  return level
}
