/**
 * Tier 1 of the ladder: a language server (clangd for C and C++ with `compile_commands.json`,
 * rust-analyzer, gopls, pyright and others when on PATH). The engine speaks JSON-RPC over an
 * injected transport; the host spawns the server inside the session's confinement and wires its
 * stdio. Definitions come from `textDocument/documentSymbol` (a symbol whose range ends in a
 * closing brace or spans more than its own line is a definition), call edges from
 * `textDocument/prepareCallHierarchy` and `callHierarchy/outgoingCalls`. Every request has a
 * deadline; a server that does not answer makes the ladder fall back to the next tier.
 */

import { isTestPath, langOf } from '../lang.js'
import type { CallEdge, Definition, DefKind, Lang, SourceFile, TypeDef } from '../types.js'
import { codeLines, lineStarts, sha256 } from '../util.js'

export interface LspTransport {
  send(message: object): void
  onMessage(handler: (message: unknown) => void): void
  close(): void
}

/** One framed JSON-RPC message for a stdio transport. */
export function frame(message: object): string {
  const body = JSON.stringify(message)
  return `Content-Length: ${Buffer.byteLength(body, 'utf8')}\r\n\r\n${body}`
}

/** Splits a byte stream into JSON-RPC messages (Content-Length framing). */
export class FrameDecoder {
  private buffer = Buffer.alloc(0)
  push(chunk: Uint8Array | string): unknown[] {
    this.buffer = Buffer.concat([this.buffer, typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk)])
    const out: unknown[] = []
    for (;;) {
      const headerEnd = this.buffer.indexOf('\r\n\r\n')
      if (headerEnd < 0) break
      const header = this.buffer.subarray(0, headerEnd).toString('ascii')
      const m = /Content-Length:\s*(\d+)/iu.exec(header)
      if (m === null) { this.buffer = this.buffer.subarray(headerEnd + 4); continue }
      const length = Number(m[1])
      if (this.buffer.length < headerEnd + 4 + length) break
      const body = this.buffer.subarray(headerEnd + 4, headerEnd + 4 + length).toString('utf8')
      this.buffer = this.buffer.subarray(headerEnd + 4 + length)
      try { out.push(JSON.parse(body)) } catch { /* a broken message is dropped */ }
    }
    return out
  }
}

/** Argument lists for the servers the ladder knows. */
export function lspArgv(lang: Lang, compileCommandsDir: string | null): string[] | null {
  switch (lang) {
    case 'c': case 'cpp': return compileCommandsDir === null ? null : ['clangd', `--compile-commands-dir=${compileCommandsDir}`, '--background-index=false', '--log=error', '--pch-storage=memory']
    case 'rust': return ['rust-analyzer']
    case 'go': return ['gopls']
    case 'python': return ['pyright-langserver', '--stdio']
    default: return null
  }
}

interface Position { line: number; character: number }
interface Range { start: Position; end: Position }
interface DocumentSymbol { name: string; kind: number; range: Range; selectionRange: Range; children?: DocumentSymbol[]; location?: { uri: string; range: Range }; containerName?: string }
interface CallItem { name: string; kind: number; uri: string; range: Range; selectionRange: Range }

const FUNCTION_KINDS: Readonly<Record<number, DefKind>> = { 6: 'method', 9: 'constructor', 12: 'function', 25: 'operator' }
const CONTAINER_KINDS = new Set([5, 10, 11, 19, 23]) // class, enum, interface, object, struct

export interface LspResult { definitions: Definition[]; edges: CallEdge[]; types: TypeDef[] }

export class LspError extends Error {}

/** Index files through a language server over `transport`. */
export async function indexWithLsp(transport: LspTransport, files: readonly SourceFile[], options: { rootUri: string; timeoutMs?: number; languageId?: (lang: Lang) => string }): Promise<LspResult> {
  const timeout = options.timeoutMs ?? 20_000
  let next = 1
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>()
  transport.onMessage(raw => {
    if (typeof raw !== 'object' || raw === null) return
    const msg = raw as { id?: number; result?: unknown; error?: { message?: string }; method?: string }
    if (typeof msg.id === 'number' && msg.method === undefined) {
      const waiter = pending.get(msg.id)
      if (waiter === undefined) return
      pending.delete(msg.id)
      clearTimeout(waiter.timer)
      if (msg.error !== undefined) waiter.reject(new LspError(msg.error.message ?? 'language server error'))
      else waiter.resolve(msg.result ?? null)
    } else if (typeof msg.id === 'number' && msg.method !== undefined) {
      transport.send({ jsonrpc: '2.0', id: msg.id, result: null }) // answer server requests (configuration, progress) with null
    }
  })
  const request = (method: string, params: unknown, ms = timeout): Promise<unknown> => new Promise((resolve, reject) => {
    const id = next++
    const timer = setTimeout(() => { pending.delete(id); reject(new LspError(`${method} timed out after ${ms} ms`)) }, ms)
    pending.set(id, { resolve, reject, timer })
    transport.send({ jsonrpc: '2.0', id, method, params })
  })
  const notify = (method: string, params: unknown): void => transport.send({ jsonrpc: '2.0', method, params })
  const uriOf = (path: string): string => `${options.rootUri.replace(/\/$/u, '')}/${path.split('/').map(encodeURIComponent).join('/')}`
  const pathOf = (uri: string): string | null => {
    const root = `${options.rootUri.replace(/\/$/u, '')}/`
    if (!uri.startsWith(root)) return null
    return uri.slice(root.length).split('/').map(decodeURIComponent).join('/')
  }
  const languageId = options.languageId ?? ((lang: Lang) => (lang === 'cpp' ? 'cpp' : lang))

  try {
    await request('initialize', {
      processId: null, rootUri: options.rootUri, workspaceFolders: null, clientInfo: { name: 'campaign-indexer' },
      capabilities: { textDocument: { documentSymbol: { hierarchicalDocumentSymbolSupport: true }, callHierarchy: { dynamicRegistration: false } } },
    })
    notify('initialized', {})
    const byPath = new Map(files.map(f => [f.path, f]))
    for (const file of files) {
      const lang = langOf(file.path)
      if (lang !== null) notify('textDocument/didOpen', { textDocument: { uri: uriOf(file.path), languageId: languageId(lang), version: 1, text: file.text } })
    }
    interface Rec { def: Definition; selection: Position; file: SourceFile }
    const recs: Rec[] = []
    const types: TypeDef[] = []
    const ids = new Set<string>()
    for (const file of files) {
      const lang = langOf(file.path)
      if (lang === null) continue
      const starts = lineStarts(file.text)
      const offset = (p: Position): number => Math.min(file.text.length, (starts[p.line] ?? file.text.length) + p.character)
      const symbols = (await request('textDocument/documentSymbol', { textDocument: { uri: uriOf(file.path) } })) as DocumentSymbol[] | null
      const visit = (list: readonly DocumentSymbol[], container: string | null): void => {
        for (const sym of list) {
          const range = sym.range ?? sym.location?.range
          if (range === undefined) continue
          if (CONTAINER_KINDS.has(sym.kind)) {
            types.push({ name: sym.name, qualified: sym.name, kind: 'class', file: file.path, start: range.start.line + 1, end: range.end.line + 1 })
            visit(sym.children ?? [], sym.name)
            continue
          }
          const kind = FUNCTION_KINDS[sym.kind]
          if (kind !== undefined) {
            const startIndex = offset(range.start)
            const endIndex = offset(range.end)
            const text = file.text.slice(startIndex, endIndex)
            const isDefinition = /\}\s*;?\s*$/u.test(text) || /:\s*$/mu.test(text.split('\n')[0] ?? '') && range.end.line > range.start.line
            if (isDefinition) {
              const name = sym.name.replace(/\(.*$/u, '').split(/::|\./u).at(-1) ?? sym.name
              const owner = container ?? sym.containerName?.split(/::|\./u).at(-1) ?? (sym.name.includes('::') ? sym.name.split('::').at(-2) ?? null : null)
              let id = `${file.path}#${range.start.line + 1}:${name}`
              for (let n = 2; ids.has(id); n++) id = `${file.path}#${range.start.line + 1}:${name}~${n}`
              ids.add(id)
              recs.push({
                file, selection: (sym.selectionRange ?? range).start,
                def: {
                  id, lang, name, qualified: owner === null ? name : `${owner}::${name}`, container: owner, kind: owner === null && kind !== 'operator' ? 'function' : kind,
                  file: file.path, start: range.start.line + 1, end: range.end.line + 1, startIndex, endIndex, arity: [0, 255],
                  signature: text.slice(0, Math.max(0, text.indexOf('{'))).replace(/\s+/gu, ' ').trim().slice(0, 300), returnType: null, template: /^\s*template\b/u.test(text),
                  macroDefined: null, macroHeavy: false, parent: null, test: isTestPath(file.path), metrics: { loc: codeLines(text), cyclo: 1, macros: 0, unsafe: [] }, hash: sha256(text),
                },
              })
            }
          }
          if (sym.children !== undefined) visit(sym.children, container)
        }
      }
      visit(symbols ?? [], null)
    }
    const edges: CallEdge[] = []
    const seen = new Set<string>()
    const find = (path: string, line: number, name: string): Rec | undefined =>
      recs.find(r => r.file.path === path && r.def.start - 1 <= line && line <= r.def.end - 1 && r.def.name === name) ?? recs.find(r => r.file.path === path && r.selection.line === line)
    for (const rec of recs) {
      const items = (await request('textDocument/prepareCallHierarchy', { textDocument: { uri: uriOf(rec.file.path) }, position: rec.selection })) as CallItem[] | null
      const item = items?.[0]
      if (item === undefined) continue
      const calls = (await request('callHierarchy/outgoingCalls', { item })) as { to: CallItem; fromRanges: Range[] }[] | null
      for (const call of calls ?? []) {
        const path = pathOf(call.to.uri)
        if (path === null || !byPath.has(path)) continue
        const target = find(path, call.to.selectionRange.start.line, call.to.name.replace(/\(.*$/u, '').split(/::|\./u).at(-1) ?? call.to.name)
        if (target === undefined) continue
        const key = `${rec.def.id}\u0000${target.def.id}`
        if (seen.has(key)) continue
        seen.add(key)
        edges.push({ from: rec.def.id, to: target.def.id, line: (call.fromRanges[0]?.start.line ?? rec.def.start - 1) + 1, candidates: 1 })
      }
    }
    return { definitions: recs.map(r => r.def), edges, types }
  } finally {
    try { await request('shutdown', null, Math.min(timeout, 2000)) } catch { /* the server may already be gone */ }
    notify('exit', null)
    for (const waiter of pending.values()) { clearTimeout(waiter.timer); waiter.reject(new LspError('closed')) }
    pending.clear()
    transport.close()
  }
}
