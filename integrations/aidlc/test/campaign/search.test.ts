/**
 * Search (BM25 and exact symbol lookup), tier 1 (a language server over a fake transport) and
 * tier 3 (recorded universal-ctags output).
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildIndex } from '../../src/campaign/indexer/ladder.js'
import { ctagsArgv, ctagsUsable, outlineFromCtags, parseCtags } from '../../src/campaign/indexer/ctags.js'
import { FrameDecoder, frame, indexWithLsp, lspArgv } from '../../src/campaign/indexer/lsp.js'
import type { LspTransport } from '../../src/campaign/indexer/lsp.js'
import { resolveOutline } from '../../src/campaign/indexer/outline.js'
import { buildBm25, callersOf, calleesOf, findSymbol, findType, searchBm25, terms } from '../../src/campaign/search/bm25.js'

test('terms split identifiers the way people search for them', () => {
  assert.deepEqual(terms('parseJsonValue'), ['parsejsonvalue', 'parse', 'json', 'value'])
  assert.deepEqual(terms('encode_utf8'), ['encode_utf8', 'encode', 'utf8'])
  assert.deepEqual(terms('HTTPServer'), ['httpserver', 'http', 'server'])
  assert.deepEqual(terms('the and of'), [])
})

test('BM25 ranks the unit that talks about the query first; the index survives JSON', () => {
  const docs = [
    { id: 'u1', lang: 'cpp' as const, text: '// parse a JSON number\nJson parse_number() { return strtod(str); }' },
    { id: 'u2', lang: 'cpp' as const, text: '// write the value\nvoid dump(const string &out) { out += "null"; }' },
    { id: 'u3', lang: 'cpp' as const, text: 'bool is_number() const { return type() == NUMBER; }' },
  ]
  const index = buildBm25(docs)
  const hits = searchBm25(index, 'parse number')
  assert.equal(hits[0]!.id, 'u1')
  assert.ok(hits.some(h => h.id === 'u3'))
  assert.ok(!hits.some(h => h.id === 'u2'))
  assert.deepEqual(searchBm25(JSON.parse(JSON.stringify(index)), 'parse number'), hits)
  assert.deepEqual(searchBm25(index, 'nothing matches this'), [])
  assert.equal(searchBm25(index, 'null')[0]!.id, 'u2', 'string literals are searchable')
})

test('symbol lookup, type lookup, callers and callees from the index', async () => {
  const files = [{ path: 'src/geo.js', text: 'export class Poly {\n  area() { return cross(1, 2) }\n}\nexport function cross(a, b) { return a * b }\nexport function use(p) { return p.area() + cross(3, 4) }\n' }]
  const idx = await buildIndex(files, { treeSitter: null, typescript: null })
  const cross = findSymbol(idx, 'cross')
  assert.equal(cross.length, 1)
  assert.equal(findSymbol(idx, 'Poly.area')[0]?.name, 'area')
  assert.equal(findType(idx, 'Poly')[0]?.start, 1)
  assert.deepEqual(callersOf(idx, cross[0]!.id).map(d => d.name).sort(), ['area', 'use'])
  assert.deepEqual(calleesOf(idx, findSymbol(idx, 'use')[0]!.id).map(d => d.name).sort(), ['area', 'cross'])
})

/** A fake language server: answers from a scripted symbol table. */
function fakeServer(script: { symbols: Record<string, unknown[]>; outgoing: Record<string, unknown[]>; silent?: string[] }): { transport: LspTransport; seen: string[] } {
  const seen: string[] = []
  let handler: ((m: unknown) => void) | null = null
  const transport: LspTransport = {
    send: (message: object) => {
      const m = message as { id?: number; method?: string; params?: { textDocument?: { uri: string }; item?: { name: string } } }
      if (m.method !== undefined) seen.push(m.method)
      if (m.id === undefined || m.method === undefined) return
      if (script.silent?.includes(m.method)) return
      let result: unknown = null
      if (m.method === 'initialize') result = { capabilities: { callHierarchyProvider: true, documentSymbolProvider: true } }
      if (m.method === 'textDocument/documentSymbol') result = script.symbols[m.params!.textDocument!.uri] ?? []
      if (m.method === 'textDocument/prepareCallHierarchy') {
        const uri = m.params!.textDocument!.uri
        const pos = (m.params as unknown as { position: { line: number } }).position
        const sym = (script.symbols[uri] as { name: string; selectionRange: { start: { line: number } }; range: unknown; kind: number }[]).find(s => s.selectionRange.start.line === pos.line)
        result = sym === undefined ? [] : [{ name: sym.name, kind: sym.kind, uri, range: sym.range, selectionRange: sym.selectionRange }]
      }
      if (m.method === 'callHierarchy/outgoingCalls') result = script.outgoing[m.params!.item!.name] ?? []
      const id = m.id
      queueMicrotask(() => handler?.({ jsonrpc: '2.0', id, result }))
    },
    onMessage: h => { handler = h },
    close: () => { handler = null },
  }
  return { transport, seen }
}
const range = (l0: number, c0: number, l1: number, c1: number) => ({ start: { line: l0, character: c0 }, end: { line: l1, character: c1 } })

test('tier 1: definitions and call edges from a language server (fake server, framing included)', async () => {
  const text = 'int helper(int x) {\n  return x;\n}\nint run() {\n  return helper(1);\n}\nint decl();\n'
  const uri = 'file:///ws/src/a.cpp'
  const symbols = {
    [uri]: [
      { name: 'helper', kind: 12, range: range(0, 0, 2, 1), selectionRange: range(0, 4, 0, 10) },
      { name: 'run', kind: 12, range: range(3, 0, 5, 1), selectionRange: range(3, 4, 3, 7) },
      { name: 'decl', kind: 12, range: range(6, 0, 6, 11), selectionRange: range(6, 4, 6, 8) },
    ],
  }
  const outgoing = { run: [{ to: { name: 'helper', kind: 12, uri, range: range(0, 0, 2, 1), selectionRange: range(0, 4, 0, 10) }, fromRanges: [range(4, 9, 4, 15)] }] }
  const server = fakeServer({ symbols, outgoing })
  const result = await indexWithLsp(server.transport, [{ path: 'src/a.cpp', text }], { rootUri: 'file:///ws', timeoutMs: 2000 })
  assert.deepEqual(result.definitions.map(d => `${d.name}:${d.start}-${d.end}`), ['helper:1-3', 'run:4-6'], 'the prototype is not a definition')
  assert.deepEqual(result.edges.map(e => [e.from, e.to, e.line]), [['src/a.cpp#4:run', 'src/a.cpp#1:helper', 5]])
  assert.ok(server.seen.includes('shutdown') && server.seen.includes('exit'))
  const decoder = new FrameDecoder()
  const framed = frame({ jsonrpc: '2.0', id: 1, result: 'é' })
  const half = Math.floor(framed.length / 2)
  assert.deepEqual(decoder.push(framed.slice(0, half)), [])
  assert.deepEqual(decoder.push(framed.slice(half) + frame({ jsonrpc: '2.0', id: 2 })), [{ jsonrpc: '2.0', id: 1, result: 'é' }, { jsonrpc: '2.0', id: 2 }])
  assert.equal(lspArgv('cpp', null), null, 'clangd needs compile_commands.json')
  assert.ok(lspArgv('cpp', 'build')?.includes('--compile-commands-dir=build'))
})

test('tier 1: a server that does not answer makes the ladder fall back, with the reason recorded', async () => {
  const silent = fakeServer({ symbols: {}, outgoing: {}, silent: ['initialize'] })
  const idx = await buildIndex([{ path: 'a.go', text: 'package a\n\nfunc F() int { return 1 }\n' }], {
    treeSitter: null, typescript: null, rootUri: 'file:///ws', lspTimeoutMs: 50, lsp: { go: async () => silent.transport },
  })
  assert.equal(idx.tiers[0]!.tier, 4)
  assert.match(idx.tiers[0]!.reason ?? '', /language server failed: initialize timed out/u)
  assert.equal(idx.definitions.length, 1)
})

test('tier 3: recorded universal-ctags output gives definitions; calls are read lexically', () => {
  const recorded = [
    '{"_type": "tag", "name": "area", "path": "geo.py", "pattern": "/^def area(w, h):$/", "line": 1, "end": 2, "kind": "function", "signature": "(w, h)"}',
    '{"_type": "tag", "name": "Box", "path": "geo.py", "line": 4, "end": 6, "kind": "class"}',
    '{"_type": "tag", "name": "size", "path": "geo.py", "line": 5, "end": 6, "kind": "member", "scope": "Box", "scopeKind": "class", "signature": "(self)"}',
    'not a tag line',
  ].join('\n')
  const tags = parseCtags(recorded)
  assert.equal(tags.length, 3)
  const text = 'def area(w, h):\n    return w * h\n\nclass Box:\n    def size(self):\n        return area(self.w, self.h)\n'
  const outline = outlineFromCtags(tags, [{ path: 'geo.py', text }])
  const result = resolveOutline(outline)
  assert.deepEqual(result.definitions.map(d => `${d.container ?? ''}.${d.name}:${d.start}-${d.end}`), ['.area:1-2', 'Box.size:5-6'])
  assert.deepEqual(result.edges.length, 1)
  assert.ok(ctagsArgv(['geo.py'], ['python']).includes('--output-format=json'))
  assert.equal(ctagsUsable('Universal Ctags 6.1.0, Copyright (C) 2015-2023 Universal Ctags Team\nOptional compiled features: +wildcards, +regex, +json'), true)
  assert.equal(ctagsUsable('Exuberant Ctags 5.8'), false)
})
