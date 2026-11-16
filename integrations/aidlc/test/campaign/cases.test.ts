/**
 * The overload, template, macro-heavy and header-pairing cases of B.3, one by one, on tree-sitter.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildIndex } from '../../src/campaign/indexer/ladder.js'
import { openTreeSitter } from '../../src/campaign/indexer/treesitter.js'
import type { SymbolIndex } from '../../src/campaign/types.js'
import { readCorpus } from './helpers.js'

async function index(only?: string[]): Promise<SymbolIndex> {
  const ts = await openTreeSitter()
  return buildIndex(readCorpus('cases', only), { treeSitter: ts, typescript: null })
}
const def = (idx: SymbolIndex, file: string, line: number) => {
  const d = idx.definitions.find(x => x.file === file && x.start === line)
  assert.ok(d !== undefined, `definition at ${file}:${line}; have ${idx.definitions.map(x => `${x.file}:${x.start} ${x.name}`).join(', ')}`)
  return d
}
const calls = (idx: SymbolIndex, file: string, line: number): string[] => {
  const from = def(idx, file, line).id
  return idx.edges.filter(e => e.from === from).map(e => { const t = idx.definitions.find(d => d.id === e.to)!; return `${t.file}:${t.start}` }).sort()
}

test('overloads: the argument types pick the overload; a virtual call reaches the static target and the override', async () => {
  const idx = await index(['overloads.cpp'])
  assert.deepEqual(idx.definitions.filter(d => d.name === 'area').map(d => d.start), [5, 6, 7])
  assert.deepEqual(calls(idx, 'overloads.cpp', 19), ['overloads.cpp:11', 'overloads.cpp:16', 'overloads.cpp:5', 'overloads.cpp:6', 'overloads.cpp:7'].sort())
  assert.deepEqual(calls(idx, 'overloads.cpp', 16), ['overloads.cpp:6'], 'area(s, s) has two arguments: the two-argument overload')
  assert.equal(def(idx, 'overloads.cpp', 16).container, 'Square')
  assert.equal(def(idx, 'overloads.cpp', 10).kind, 'destructor')
  assert.ok(idx.summary.overApproximateCalls >= 1, 'the virtual call has two candidates and is counted')
})

test('conversions: when no overload accepts the argument types as read, every viable overload keeps an edge', async () => {
  const idx = await index(['conversions.cpp'])
  assert.deepEqual(idx.definitions.filter(d => d.name === 'f').map(d => d.start), [2, 3])
  assert.deepEqual(calls(idx, 'conversions.cpp', 7), ['conversions.cpp:2', 'conversions.cpp:3'], 'an enum value: both overloads, never no edge')
  assert.deepEqual(calls(idx, 'conversions.cpp', 8), ['conversions.cpp:2', 'conversions.cpp:3'], 'a class with operator int(): both overloads')
  assert.ok(idx.summary.overApproximateCalls >= 2, 'both calls are counted as over-approximate')
})

test('templates: function and class templates are definitions with their template header; calls through them resolve', async () => {
  const idx = await index(['templates.cpp'])
  const twice = def(idx, 'templates.cpp', 1)
  assert.equal(twice.name, 'twice')
  assert.equal(twice.end, 2)
  assert.equal(twice.template, true)
  assert.equal(def(idx, 'templates.cpp', 7).template, true, 'a member of a class template is template code')
  assert.deepEqual(calls(idx, 'templates.cpp', 8), ['templates.cpp:1', 'templates.cpp:7'])
  assert.deepEqual(calls(idx, 'templates.cpp', 11), ['templates.cpp:1', 'templates.cpp:8'])
  assert.ok(idx.summary.templates >= 3)
})

test('macros: control-flow macros make a definition macro-heavy, a macro-written definition gets its real name, empty markers are elided', async () => {
  const idx = await index(['macros.cpp'])
  const risky = def(idx, 'macros.cpp', 8)
  assert.equal(risky.name, 'risky')
  assert.equal(risky.macroHeavy, true, 'CHECK expands to an if and a return')
  assert.equal(def(idx, 'macros.cpp', 13).macroHeavy, false, 'SQUARE is arithmetic only')
  const testCase = def(idx, 'macros.cpp', 17)
  assert.equal(testCase.name, 'case_one')
  assert.equal(testCase.macroDefined, 'TEST_CASE')
  assert.deepEqual(testCase.arity, [0, 0])
  assert.deepEqual(calls(idx, 'macros.cpp', 17), ['macros.cpp:13', 'macros.cpp:8'])
  assert.equal(idx.files.find(f => f.file === 'macros.cpp')?.parseErrors, 0, 'the empty PREFIX_CODE marker does not break the parse')
  assert.equal(idx.summary.macroHeavy, 1)
  assert.equal(idx.summary.macroDefined, 1)
})

test('headers: a header pairs with the source that defines what it declares; an undefined declaration is an external', async () => {
  const idx = await index(['pair/shape.h', 'pair/shape.cpp', 'pair/main.cpp'])
  assert.equal(idx.files.find(f => f.file === 'pair/shape.h')?.pairedWith, 'pair/shape.cpp')
  assert.equal(idx.files.find(f => f.file === 'pair/main.cpp')?.pairedWith, null)
  assert.deepEqual(idx.externals.map(e => e.qualified), ['geo::unused_helper'])
  assert.deepEqual(calls(idx, 'pair/shape.cpp', 7), ['pair/shape.cpp:5'], 'scaled calls area')
  assert.deepEqual(calls(idx, 'pair/shape.cpp', 9), ['pair/shape.cpp:5'], 'total reaches area through shapes[i]')
  assert.deepEqual(calls(idx, 'pair/main.cpp', 3), ['pair/shape.cpp:7', 'pair/shape.cpp:9'])
  assert.equal(def(idx, 'pair/shape.cpp', 5).container, 'Shape')
  assert.equal(def(idx, 'pair/shape.cpp', 5).qualified, 'geo::Shape::area')
  assert.equal(idx.summary.headersPaired, 1)
})
