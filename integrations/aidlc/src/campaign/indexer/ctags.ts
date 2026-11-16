/**
 * Tier 3 of the ladder: universal-ctags, when it is on PATH (definitions only, B.3). The engine
 * builds the argument list and parses the JSON lines; running it is the host's job (inside the
 * session's confinement). Calls are added lexically from each definition's text so ordering has
 * something to go on, and are marked over-approximate like the outline tier's.
 */

import { langOf } from '../lang.js'
import type { Lang, SourceFile } from '../types.js'
import { lineStarts, posix } from '../util.js'
import type { OutlineFile } from './outline.js'
import { outlineCalls } from './outline.js'

const CTAGS_LANG: Readonly<Partial<Record<Lang, string>>> = { c: 'C', cpp: 'C++', rust: 'Rust', javascript: 'JavaScript', typescript: 'TypeScript', python: 'Python', go: 'Go' }
const DEF_KINDS = new Set(['function', 'method', 'func', 'member', 'procedure', 'subroutine', 'constructor', 'destructor', 'generator'])

/** Arguments for one ctags run over a file list (paths relative to the workspace root). */
export function ctagsArgv(paths: readonly string[], langs: readonly Lang[]): string[] {
  const names = [...new Set(langs.map(l => CTAGS_LANG[l]).filter((n): n is string => n !== undefined))]
  return ['ctags', '--output-format=json', '--fields=+neKSZ', '--extras=-F', '--sort=no', `--languages=${names.join(',')}`, '-f', '-', ...paths]
}

/** Whether the output of `ctags --version` is universal-ctags with JSON output. */
export function ctagsUsable(versionOutput: string): boolean {
  return /Universal Ctags/iu.test(versionOutput) && /\+json/u.test(versionOutput)
}

export interface CtagsTag { name: string; path: string; line: number; end: number | null; kind: string; scope: string | null; scopeKind: string | null; signature: string | null }

/** Parse ctags JSON-lines output; bad lines are skipped. */
export function parseCtags(output: string): CtagsTag[] {
  const out: CtagsTag[] = []
  for (const line of output.split(/\r?\n/u)) {
    if (!line.startsWith('{')) continue
    let raw: unknown
    try { raw = JSON.parse(line) } catch { continue }
    if (typeof raw !== 'object' || raw === null) continue
    const tag = raw as Record<string, unknown>
    if (tag._type !== 'tag' || typeof tag.name !== 'string' || typeof tag.path !== 'string' || typeof tag.line !== 'number') continue
    out.push({
      name: tag.name, path: posix(tag.path), line: tag.line, end: typeof tag.end === 'number' ? tag.end : null,
      kind: typeof tag.kind === 'string' ? tag.kind : '', scope: typeof tag.scope === 'string' ? tag.scope : null,
      scopeKind: typeof tag.scopeKind === 'string' ? tag.scopeKind : null, signature: typeof tag.signature === 'string' ? tag.signature : null,
    })
  }
  return out
}

/** Outline files from ctags tags: definitions from the tags, calls read lexically from each body. */
export function outlineFromCtags(tags: readonly CtagsTag[], files: readonly SourceFile[]): OutlineFile[] {
  const out: OutlineFile[] = []
  for (const file of files) {
    const lang = langOf(file.path)
    if (lang === null) continue
    const starts = lineStarts(file.text)
    const outline: OutlineFile = { file: file.path, lang, text: file.text, lines: starts.length, defs: [], classes: [], imports: new Map(), module: file.path.replace(/\.[^./]+$/u, ''), receivers: new Map() }
    for (const tag of tags) {
      if (tag.path !== file.path || !DEF_KINDS.has(tag.kind) || tag.end === null) continue
      const startIndex = starts[tag.line - 1] ?? 0
      const endIndex = Math.min(file.text.length, (starts[tag.end] ?? file.text.length + 1) - 1)
      const container = tag.scope !== null && /class|struct|impl|interface|trait|type/u.test(tag.scopeKind ?? '') ? tag.scope.split(/::|\./u).at(-1) ?? null : null
      const params = tag.signature === null ? [] : tag.signature.replace(/^\(|\)$/gu, '').split(',').map(p => p.trim()).filter(p => p.length > 0 && p !== 'void')
      const variadic = params.some(p => p.includes('...') || p.startsWith('*'))
      const min = params.filter(p => !/=|\.\.\.|^\*/u.test(p) && !/^(?:self|&self|&mut self|cls)$/u.test(p)).length
      const text = file.text.slice(startIndex, endIndex)
      const bodyAt = text.search(/[{:]\s*$/mu)
      outline.defs.push({
        name: tag.name, container, kind: container === null ? 'function' : tag.name === container ? 'constructor' : 'method', start: tag.line, end: tag.end, startIndex, endIndex,
        min, max: variadic ? 255 : params.filter(p => !/^(?:self|&self|&mut self|cls)$/u.test(p)).length, parent: null, text, signature: text.split('\n')[0]!.trim().slice(0, 300), cyclo: 1,
        bodyIndex: startIndex + Math.max(0, bodyAt), calls: [],
      })
    }
    outlineCalls(outline)
    out.push(outline)
  }
  return out
}
