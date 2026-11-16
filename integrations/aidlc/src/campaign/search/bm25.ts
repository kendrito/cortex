/**
 * Campaign search (B.3): exact symbol lookup from the index, and a small BM25 index over the
 * identifiers, comments and string literals of each unit. Pure TypeScript, built at inventory,
 * stored under the campaign folder as JSON. No embeddings and no vector search in this version:
 * a local model adds 100 MB or more, a hosted one would send source code off the machine.
 */

import { lex } from '../indexer/lexer.js'
import type { Profile } from '../indexer/lexer.js'
import type { Definition, Lang, SymbolIndex, TypeDef } from '../types.js'

const STOP = new Set(['the', 'a', 'an', 'of', 'to', 'in', 'and', 'or', 'is', 'it', 'if', 'for', 'on', 'be', 'this', 'that', 'with', 'as', 'at', 'by', 'not', 'are', 'from', 'return', 'const', 'let', 'var', 'int', 'void', 'auto', 'self', 'fn', 'pub', 'def', 'func', 'std', 'mut', 'static', 'struct', 'class'])

/** Split identifiers into lower-case words: `parseJsonValue`, `parse_json_value` -> parse, json, value (and the whole word). */
export function terms(text: string): string[] {
  const out: string[] = []
  for (const raw of text.match(/[A-Za-z_][A-Za-z0-9_]*|\d+/gu) ?? []) {
    const whole = raw.toLowerCase().replace(/^_+|_+$/gu, '')
    const parts = raw.replace(/([a-z0-9])([A-Z])/gu, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/gu, '$1 $2').split(/[\s_]+/u).map(p => p.toLowerCase()).filter(p => p.length > 1)
    if (whole.length > 1 && !STOP.has(whole)) out.push(whole)
    if (parts.length > 1) for (const p of parts) if (!STOP.has(p)) out.push(p)
  }
  return out
}

const profileOf = (lang: Lang): Profile => (lang === 'python' ? 'python' : lang === 'rust' ? 'rust' : lang === 'go' ? 'go' : lang === 'javascript' || lang === 'typescript' ? 'js' : 'c')

/** The searchable text of a span: identifiers, comment words and string literal words. */
export function documentTerms(text: string, lang: Lang): string[] {
  const out: string[] = []
  for (const token of lex(text, profileOf(lang))) {
    if (token.k === 'id' || token.k === 'com' || token.k === 'str' || token.k === 'pp') out.push(...terms(token.t))
  }
  return out
}

export interface Bm25Index {
  v: 1
  k1: number; b: number
  docs: { id: string; len: number }[]
  avgLen: number
  postings: Record<string, [number, number][]>    // term -> [doc index, term frequency]
}

/** Build the index over documents (unit or definition id, text, language). */
export function buildBm25(documents: readonly { id: string; text: string; lang: Lang }[], k1 = 1.2, b = 0.75): Bm25Index {
  const docs: { id: string; len: number }[] = []
  const postings = new Map<string, [number, number][]>()
  let total = 0
  documents.forEach((doc, index) => {
    const words = documentTerms(doc.text, doc.lang)
    docs.push({ id: doc.id, len: words.length })
    total += words.length
    const tf = new Map<string, number>()
    for (const w of words) tf.set(w, (tf.get(w) ?? 0) + 1)
    for (const [term, n] of tf) {
      const list = postings.get(term) ?? []
      list.push([index, n])
      postings.set(term, list)
    }
  })
  const sorted: Record<string, [number, number][]> = {}
  for (const term of [...postings.keys()].sort()) sorted[term] = postings.get(term)!
  return { v: 1, k1, b, docs, avgLen: docs.length === 0 ? 0 : total / docs.length, postings: sorted }
}

/** Top hits for a free-text query. */
export function searchBm25(index: Bm25Index, query: string, limit = 10): { id: string; score: number }[] {
  const n = index.docs.length
  if (n === 0) return []
  const scores = new Map<number, number>()
  for (const term of new Set(terms(query))) {
    const list = index.postings[term]
    if (list === undefined) continue
    const idf = Math.log(1 + (n - list.length + 0.5) / (list.length + 0.5))
    for (const [doc, tf] of list) {
      const len = index.docs[doc]!.len
      const s = idf * (tf * (index.k1 + 1)) / (tf + index.k1 * (1 - index.b + index.b * (len / (index.avgLen || 1))))
      scores.set(doc, (scores.get(doc) ?? 0) + s)
    }
  }
  return [...scores.entries()]
    .sort((x, y) => y[1] - x[1] || x[0] - y[0])
    .slice(0, limit)
    .map(([doc, s]) => ({ id: index.docs[doc]!.id, score: Math.round(s * 1e6) / 1e6 }))
}

/** Exact symbol lookup: by simple name, or by a qualified suffix (`Json::parse`, `geo.area`). */
export function findSymbol(index: SymbolIndex, name: string): Definition[] {
  const parts = name.split(/::|\./u).filter(Boolean)
  const last = parts.at(-1)
  if (last === undefined) return []
  const suffix = parts.join('::')
  return index.definitions.filter(d => d.name === last && (parts.length === 1 || d.qualified.replace(/\./gu, '::').endsWith(suffix)))
}

/** Where a type is defined. */
export function findType(index: SymbolIndex, name: string): TypeDef[] {
  const last = name.split(/::|\./u).at(-1)
  return index.types.filter(t => t.name === last)
}

/** Who calls a definition (direct callers), from the call graph. */
export function callersOf(index: SymbolIndex, id: string): Definition[] {
  const from = new Set(index.edges.filter(e => e.to === id).map(e => e.from))
  return index.definitions.filter(d => from.has(d.id))
}

/** What a definition calls (direct callees). */
export function calleesOf(index: SymbolIndex, id: string): Definition[] {
  const to = new Set(index.edges.filter(e => e.from === id).map(e => e.to))
  return index.definitions.filter(d => to.has(d.id))
}
