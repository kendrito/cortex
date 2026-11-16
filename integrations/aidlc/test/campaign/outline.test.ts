/**
 * Tier 4 outline scanners for JavaScript and TypeScript, Python and Go, and the brace fallback
 * for C++ and Rust. They must work with no grammar and no tool at all.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildIndex } from '../../src/campaign/indexer/ladder.js'
import { elideEmptyMacros, lex, mask } from '../../src/campaign/indexer/lexer.js'
import type { SymbolIndex } from '../../src/campaign/types.js'

const edgesOf = (idx: SymbolIndex): string[] => idx.edges.map(e => {
  const a = idx.definitions.find(d => d.id === e.from)!
  const b = idx.definitions.find(d => d.id === e.to)!
  return `${a.name}->${b.name}`
}).sort()

test('JavaScript outline: functions, arrows, classes, methods, constructors, imports and calls', async () => {
  const files = [
    { path: 'src/util.js', text: [
      'export function add(a, b) {',
      '  return a + b',
      '}',
      '',
      'export const twice = (x) => add(x, x)',
      '',
      'const nope = (a + b) * 2',
    ].join('\n') },
    { path: 'src/counter.js', text: [
      "import { add, twice } from './util.js'",
      "import * as u from './util.js'",
      '',
      'export class Counter {',
      '  constructor(start = 0) {',
      '    this.n = start',
      '  }',
      '  bump() {',
      '    this.n = add(this.n, 1) // a comment with call(1)',
      '    return this.report()',
      '  }',
      '  report() {',
      "    const text = `n=${twice(this.n)} and ${'f('})`",
      '    return u.add(text.length, 0)',
      '  }',
      '}',
      '',
      'export function make() {',
      '  return new Counter(1)',
      '}',
    ].join('\n') },
  ]
  const idx = await buildIndex(files, { treeSitter: null, typescript: null })
  assert.deepEqual(idx.tiers.map(t => [t.lang, t.tier]), [['javascript', 4]])
  const names = idx.definitions.map(d => `${d.file}:${d.start}-${d.end} ${d.container ?? ''}.${d.name}`)
  assert.deepEqual(names, [
    'src/counter.js:5-7 Counter.constructor',
    'src/counter.js:8-11 Counter.bump',
    'src/counter.js:12-15 Counter.report',
    'src/counter.js:18-20 .make',
    'src/util.js:1-3 .add',
    'src/util.js:5-5 .twice',
  ])
  assert.deepEqual(edgesOf(idx), ['bump->add', 'bump->report', 'make->constructor', 'report->add', 'report->twice', 'twice->add'])
})

test('Python outline: functions, classes, methods, nested functions, decorators and multi-line strings', async () => {
  const text = [
    'import os',
    'from .geometry import area as surface',
    '',
    'def helper(x, y=2):',
    '    """Docstring with def fake():',
    'still in the string',
    '"""',
    '    return x * y',
    '',
    'class Box:',
    '    def __init__(self, w, h):',
    '        self.w = w',
    '        self.h = h',
    '',
    '    @property',
    '    def size(self):',
    '        return helper(self.w, self.h)',
    '',
    '    def grow(self, k):',
    '        def scale(v):',
    '            return v * k',
    '        self.w = scale(self.w)',
    '        return self.size',
    '',
    'def main():',
    '    b = Box(1, 2)',
    '    return b.grow(3), surface(b)',
  ].join('\n')
  const geometry = { path: 'pkg/geometry.py', text: 'def area(b):\n    return b.w * b.h\n' }
  const idx = await buildIndex([{ path: 'pkg/box.py', text }, geometry], { treeSitter: null, typescript: null })
  const names = idx.definitions.map(d => `${d.file}:${d.start}-${d.end} ${d.container ?? ''}.${d.name}`)
  assert.deepEqual(names, [
    'pkg/box.py:4-8 .helper',
    'pkg/box.py:11-13 Box.__init__',
    'pkg/box.py:16-17 Box.size',
    'pkg/box.py:19-23 Box.grow',
    'pkg/box.py:20-21 .scale',
    'pkg/box.py:25-27 .main',
    'pkg/geometry.py:1-2 .area',
  ])
  assert.deepEqual(edgesOf(idx), ['grow->scale', 'main->__init__', 'main->area', 'main->grow', 'size->helper'])
  const helper = idx.definitions.find(d => d.name === 'helper')!
  assert.deepEqual(helper.arity, [1, 2])
})

test('Go outline: functions, methods with receivers, packages and calls', async () => {
  const text = [
    'package geo',
    '',
    'import "fmt"',
    '',
    'type Point struct{ X, Y float64 }',
    '',
    'func NewPoint(x, y float64) Point {',
    '\treturn Point{x, y}',
    '}',
    '',
    'func (p *Point) Scale(k float64) {',
    '\tp.X = mul(p.X, k)',
    '\tp.Y = mul(p.Y, k)',
    '}',
    '',
    'func mul(a, b float64) float64 { return a * b }',
    '',
    'func Show(p Point) string {',
    '\tq := NewPoint(p.X, p.Y)',
    '\tq.Scale(2)',
    '\treturn fmt.Sprintf("%v", q)',
    '}',
  ].join('\n')
  const idx = await buildIndex([{ path: 'geo/point.go', text }], { treeSitter: null, typescript: null })
  const names = idx.definitions.map(d => `${d.start}-${d.end} ${d.container ?? ''}.${d.name}`)
  assert.deepEqual(names, ['7-9 .NewPoint', '11-14 Point.Scale', '16-16 .mul', '18-22 .Show'])
  assert.deepEqual(edgesOf(idx), ['Scale->mul', 'Show->NewPoint', 'Show->Scale'])
})

test('C++ and Rust brace fallback (no grammar): definitions with ranges, so a campaign can still inventory', async () => {
  const cpp = { path: 'a.cpp', text: 'namespace n {\nstruct S {\n  int get() const { return v; }\n  int v;\n};\nint use(S s) {\n  return s.get();\n}\n}\n' }
  const rust = { path: 'src/lib.rs', text: 'pub struct P { x: i32 }\nimpl P {\n    pub fn get(&self) -> i32 {\n        self.x\n    }\n}\npub fn use_p(p: &P) -> i32 {\n    p.get()\n}\n' }
  const idx = await buildIndex([cpp, rust], { treeSitter: null, typescript: null })
  assert.ok(idx.tiers.every(t => t.tier === 4 && t.reason !== null), JSON.stringify(idx.tiers))
  const names = idx.definitions.map(d => `${d.file}:${d.start}-${d.end} ${d.container ?? ''}.${d.name}`)
  assert.deepEqual(names, ['a.cpp:3-3 S.get', 'a.cpp:6-8 .use', 'src/lib.rs:3-5 P.get', 'src/lib.rs:7-9 .use_p'])
  assert.deepEqual(edgesOf(idx), ['use->get', 'use_p->get'])
})

test('the lexer: strings, comments, raw strings, templates and regexes never leak calls; empty macros are elided in place', () => {
  const js = "const a = `x ${f(1)} y`; // g(2)\nconst r = /h\\(/g; const s = 'k(3)'\n"
  const masked = mask(js, lex(js, 'js'))
  assert.equal(masked.length, js.length)
  assert.ok(!/g\(2\)|k\(3\)|h\\\(/u.test(masked))
  const cpp = 'auto s = R"x(a(b)c)x"; /* p(1) */ int q = 0;\n#define MARK\nMARK\nint f();\n'
  const tokens = lex(cpp, 'c')
  assert.ok(tokens.some(t => t.k === 'str' && t.t === 'R"x(a(b)c)x"'))
  const elided = elideEmptyMacros(cpp, tokens)
  assert.equal(elided.length, cpp.length)
  assert.ok(elided.includes('\n    \nint f();'))
  const rust = "let c = 'a'; fn f<'a>(x: &'a str) {} let r = r#\"g(1)\"#;"
  assert.ok(lex(rust, 'rust').some(t => t.k === 'str' && t.t === 'r#"g(1)"#'))
})
