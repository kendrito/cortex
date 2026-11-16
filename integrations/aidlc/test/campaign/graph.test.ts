import { test } from 'node:test'
import assert from 'node:assert/strict'
import { condense, leavesFirst, levels, stronglyConnected } from '../../src/campaign/graph.js'

test('cycles collapse into one component; components carry their dependencies both ways', () => {
  // a -> b -> c -> b (b and c are mutually recursive), a -> d
  const { components, of } = condense(['a', 'b', 'c', 'd'], [['a', 'b'], ['b', 'c'], ['c', 'b'], ['a', 'd']])
  assert.equal(components.length, 3)
  assert.equal(of.get('b'), of.get('c'))
  const bc = components[of.get('b')!]!
  assert.deepEqual(bc.members, ['b', 'c'])
  const a = components[of.get('a')!]!
  assert.deepEqual(a.deps.sort(), [of.get('b'), of.get('d')].sort())
  assert.deepEqual(bc.dependents, [of.get('a')])
  const self = stronglyConnected(['x'], [['x', 'x']])
  assert.deepEqual(self, [['x']], 'a self-call is one component')
})

test('leaves first, then the tie rules: tested, lower complexity, more dependents, stable key', () => {
  // leaves: l1 (untested, cyclo 5), l2 (tested, cyclo 9), l3 (untested, cyclo 5, two dependents), l4 (untested, cyclo 1)
  const nodes = ['top', 'mid', 'l1', 'l2', 'l3', 'l4']
  const edges: [string, string][] = [['top', 'mid'], ['mid', 'l1'], ['mid', 'l2'], ['mid', 'l3'], ['top', 'l3'], ['top', 'l4']]
  const { components, of } = condense(nodes, edges)
  const info: Record<string, { tested: boolean; complexity: number }> = {
    top: { tested: false, complexity: 1 }, mid: { tested: false, complexity: 1 },
    l1: { tested: false, complexity: 5 }, l2: { tested: true, complexity: 9 }, l3: { tested: false, complexity: 5 }, l4: { tested: false, complexity: 1 },
  }
  const order = leavesFirst(components, c => ({ ...info[c.members[0]!]!, key: c.members[0]! })).map(id => components[id]!.members[0])
  assert.deepEqual(order, ['l2', 'l4', 'l3', 'l1', 'mid', 'top'])
  for (const [from, to] of edges) assert.ok(order.indexOf(to) < order.indexOf(from), `${to} before ${from}`)
  const level = levels(components, leavesFirst(components, c => ({ ...info[c.members[0]!]!, key: c.members[0]! })))
  assert.equal(level[of.get('top')!], 2)
  assert.equal(level[of.get('l1')!], 0)
})

test('the same graph always gives the same order, whatever the input edge order', () => {
  const nodes = Array.from({ length: 60 }, (_, i) => `n${i}`)
  const edges: [string, string][] = []
  for (let i = 0; i < 60; i++) for (let j = 0; j < 3; j++) { const k = (i * 7 + j * 13) % 60; if (k !== i) edges.push([`n${i}`, `n${k}`]) }
  const run = (es: [string, string][]): string[] => {
    const { components } = condense(nodes, es)
    return leavesFirst(components, c => ({ tested: false, complexity: c.members.length, key: c.members[0]! })).map(id => components[id]!.members.join('+'))
  }
  const once = run(edges)
  assert.deepEqual(run([...edges].reverse()), once)
  assert.equal(once.join('|').split(/\||\+/u).length, 60, 'every node is placed exactly once')
})

test('a 20,000-deep call chain does not overflow the stack', () => {
  const n = 20_000
  const nodes = Array.from({ length: n }, (_, i) => `f${i}`)
  const edges: [string, string][] = nodes.slice(1).map((name, i) => [name, `f${i}`])
  const { components } = condense(nodes, edges)
  const order = leavesFirst(components, c => ({ tested: false, complexity: 1, key: c.members[0]! }))
  assert.equal(order.length, n)
  assert.equal(components[order[0]!]!.members[0], 'f0')
  assert.equal(components[order[n - 1]!]!.members[0], `f${n - 1}`)
})
