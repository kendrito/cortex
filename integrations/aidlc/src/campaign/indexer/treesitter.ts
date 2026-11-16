/**
 * Tier 2 of the indexer ladder (B.3): the vendored web-tree-sitter runtime and the C, C++ and Rust
 * grammars, loaded from disk. Every byte is read with `fs` and handed to the runtime as a buffer,
 * so no URL, `fetch` or network path is ever taken (the runtime's browser paths stay unreached).
 * The runtime is initialised once per process; grammars are cached.
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { Lang } from '../types.js'

/** The parts of a web-tree-sitter node the extractors use. */
export interface TsNode {
  readonly type: string
  readonly text: string
  readonly startIndex: number
  readonly endIndex: number
  readonly startPosition: { row: number; column: number }
  readonly endPosition: { row: number; column: number }
  readonly isNamed: boolean
  readonly isError: boolean
  readonly isMissing: boolean
  readonly hasError: boolean
  readonly parent: TsNode | null
  readonly namedChildren: (TsNode | null)[]
  readonly children: (TsNode | null)[]
  childForFieldName(name: string): TsNode | null
  childrenForFieldName(name: string): (TsNode | null)[]
}
export interface TsTree { readonly rootNode: TsNode; delete(): void }
export interface TsParser { setLanguage(language: unknown): TsParser; parse(text: string): TsTree | null; delete(): void }
interface TsModule {
  Parser: { init(options?: Record<string, unknown>): Promise<void>; new (): TsParser }
  Language: { load(input: Uint8Array): Promise<unknown> }
}

/** Grammar files per language (C headers are read with the C++ grammar, see lang.ts). */
export const GRAMMAR_FILES: Readonly<Partial<Record<Lang, string>>> = {
  c: 'tree-sitter-c.wasm',
  cpp: 'tree-sitter-cpp.wasm',
  rust: 'tree-sitter-rust.wasm',
}

/**
 * The vendored folder: an explicit path, else the first `vendor/tree-sitter/VENDORED.json` found
 * walking up from this module (source tree, `lib/`, the test cache and a packed install all sit
 * below the integration root). An `app.asar` segment is replaced by `app.asar.unpacked`.
 */
export function vendorDir(explicit?: string): string | null {
  const unpack = (path: string): string => path.replace(/([\\/])app\.asar([\\/])/u, '$1app.asar.unpacked$2')
  if (explicit !== undefined) return existsSync(join(explicit, 'VENDORED.json')) ? unpack(explicit) : null
  let dir = dirname(fileURLToPath(import.meta.url))
  for (let i = 0; i < 8; i++) {
    const candidate = join(dir, 'vendor', 'tree-sitter')
    if (existsSync(join(unpack(candidate), 'VENDORED.json'))) return unpack(candidate)
    const up = resolve(dir, '..')
    if (up === dir) break
    dir = up
  }
  return null
}

export interface TreeSitter {
  readonly dir: string
  /** A parser for a language, or null when its grammar is not vendored or failed to load. */
  parser(lang: Lang): Promise<TsParser | null>
  /** Languages whose grammar loaded. */
  loaded(): Lang[]
}

let shared: { dir: string; module: Promise<TsModule> } | null = null
const languages = new Map<string, Promise<unknown | null>>()

async function loadModule(dir: string): Promise<TsModule> {
  // A computed URL keeps bundlers from inlining the Emscripten loader; Node imports it from disk.
  const mod = (await import(pathToFileURL(join(dir, 'web-tree-sitter.js')).href)) as Partial<TsModule> & { default?: Partial<TsModule> }
  const api = (mod.Parser !== undefined ? mod : mod.default) as TsModule | undefined
  if (api === undefined || api.Parser === undefined || api.Language === undefined) throw new Error('web-tree-sitter: Parser or Language missing from the vendored runtime')
  const wasmBinary = readFileSync(join(dir, 'web-tree-sitter.wasm'))
  await api.Parser.init({
    wasmBinary,
    locateFile: (name: string) => join(dir, name), // only a fallback path on disk; never a URL
  })
  return api
}

/**
 * Open the vendored tree-sitter. Throws when the folder is missing (the ladder then falls to the
 * next tier and records why).
 */
export async function openTreeSitter(options: { dir?: string } = {}): Promise<TreeSitter> {
  const dir = vendorDir(options.dir)
  if (dir === null) throw new Error('tree-sitter is not vendored (vendor/tree-sitter/VENDORED.json not found)')
  if (shared === null || shared.dir !== dir) shared = { dir, module: loadModule(dir) }
  const module = await shared.module
  const loadedLangs = new Set<Lang>()
  const language = (lang: Lang): Promise<unknown | null> => {
    const file = GRAMMAR_FILES[lang]
    if (file === undefined) return Promise.resolve(null)
    const key = join(dir, file)
    let pending = languages.get(key)
    if (pending === undefined) {
      pending = existsSync(key) ? module.Language.load(new Uint8Array(readFileSync(key))).catch(() => null) : Promise.resolve(null)
      languages.set(key, pending)
    }
    return pending
  }
  return {
    dir,
    async parser(lang) {
      const grammar = await language(lang)
      if (grammar === null) return null
      const parser = new module.Parser()
      parser.setLanguage(grammar)
      loadedLangs.add(lang)
      return parser
    },
    loaded: () => [...loadedLangs],
  }
}

/** Parse a text, run `fn` on the root and free the tree. */
export function withTree<T>(parser: TsParser, text: string, fn: (root: TsNode) => T): T {
  const tree = parser.parse(text)
  if (tree === null) throw new Error('tree-sitter returned no tree')
  try {
    return fn(tree.rootNode)
  } finally {
    tree.delete()
  }
}

/** Named children without nulls. */
export function kids(node: TsNode): TsNode[] {
  const out: TsNode[] = []
  for (const child of node.namedChildren) if (child !== null) out.push(child)
  return out
}

/** Pre-order walk over named descendants; `enter` returning false skips a subtree. */
export function walk(node: TsNode, enter: (node: TsNode) => boolean | void): void {
  const stack: TsNode[] = [node]
  while (stack.length > 0) {
    const current = stack.pop()!
    if (enter(current) === false) continue
    const children = current.namedChildren
    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i]
      if (child !== null && child !== undefined) stack.push(child)
    }
  }
}

/** Count error and missing nodes below a node. */
export function errorCount(node: TsNode): number {
  if (!node.hasError) return 0
  let n = 0
  const stack: TsNode[] = [node]
  while (stack.length > 0) {
    const current = stack.pop()!
    if (current.isError || current.isMissing) n++
    if (!current.hasError) continue
    for (const child of current.children) if (child !== null && child !== undefined && (child.hasError || child.isMissing)) stack.push(child)
  }
  return n
}
