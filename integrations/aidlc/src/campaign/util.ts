/**
 * Small shared helpers of the campaign engine: hashing, line arithmetic, paths, stable ordering.
 * Pure apart from `node:crypto` (hashing only).
 */

import { createHash } from 'node:crypto'

/** sha256 of a string as `sha256:<hex>`. */
export function sha256(text: string): string {
  return `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`
}

/** Append to a map of lists in place (get or create, then push): linear, never a copy per item. */
export function pushTo<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key)
  if (list === undefined) map.set(key, [value])
  else list.push(value)
}

/**
 * A target text with its comments blanked, line for line: block comments become spaces (their line
 * breaks stay) and the `//` tail of each line is removed (a `//` right after a colon, as in a URL,
 * is left). Static counts (grep rules, the js to ts `any` scanner) run on this text, so a comment
 * that only mentions `panic!(`, `.unwrap()` or the word `any` is no hit (R3-9).
 */
export function codeOf(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//gu, block => block.replace(/[^\n\r]/gu, ' '))
    .replace(/(^|[^:])\/\/[^\n\r]*/gmu, '$1')
}

/** Short stable hash (12 hex characters) for ids and file names. */
export function shortHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 12)
}

/** Forward slashes, no leading `./`, no trailing slash. */
export function posix(path: string): string {
  let out = path.replace(/\\/gu, '/')
  while (out.startsWith('./')) out = out.slice(2)
  if (out.length > 1 && out.endsWith('/')) out = out.slice(0, -1)
  return out
}

/** Join and normalise `.` and `..` segments of a relative posix path (never climbs above the root). */
export function joinPath(dir: string, rel: string): string {
  const out: string[] = []
  for (const part of `${dir}/${rel}`.replace(/\\/gu, '/').split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') { out.pop(); continue }
    out.push(part)
  }
  return out.join('/')
}

/** Directory part of a posix path ('' for a top-level file). */
export function dirname(path: string): string {
  const at = path.lastIndexOf('/')
  return at < 0 ? '' : path.slice(0, at)
}

/** File name without directory. */
export function basename(path: string): string {
  const at = path.lastIndexOf('/')
  return at < 0 ? path : path.slice(at + 1)
}

/** File name without directory and last extension. */
export function stem(path: string): string {
  const name = basename(path)
  const dot = name.lastIndexOf('.')
  return dot <= 0 ? name : name.slice(0, dot)
}

/** Lower-case extension with the dot ('' when none). */
export function extname(path: string): string {
  const name = basename(path)
  const dot = name.lastIndexOf('.')
  return dot <= 0 ? '' : name.slice(dot).toLowerCase()
}

/** Start offsets of every line (index 0 is line 1). */
export function lineStarts(text: string): number[] {
  const starts = [0]
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1)
  return starts
}

/** 1-based line of a character offset, by binary search over `lineStarts`. */
export function lineAt(starts: readonly number[], offset: number): number {
  let lo = 0
  let hi = starts.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if ((starts[mid] ?? 0) <= offset) lo = mid
    else hi = mid - 1
  }
  return lo + 1
}

/** Number of lines of a text (a trailing newline does not start a new line). */
export function countLines(text: string): number {
  if (text.length === 0) return 0
  let n = 1
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) n++
  if (text.charCodeAt(text.length - 1) === 10) n--
  return n
}

/** Lines that hold something other than blanks (a cheap LOC measure). */
export function codeLines(text: string): number {
  let n = 0
  for (const line of text.split('\n')) if (line.trim().length > 0) n++
  return n
}

/** Compare two strings by code unit (locale independent, deterministic). */
export function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/** Deep structural equality for JSON-like values. */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false
    return true
  }
  if (Array.isArray(b)) return false
  const ka = Object.keys(a as object)
  const kb = Object.keys(b as object)
  if (ka.length !== kb.length) return false
  for (const key of ka) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false
    if (!deepEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])) return false
  }
  return true
}

/** A minimal binary heap ordered by `before(a, b)` (true when a comes first). */
export class Heap<T> {
  private readonly items: T[] = []
  constructor(private readonly before: (a: T, b: T) => boolean) {}
  get size(): number { return this.items.length }
  push(item: T): void {
    const items = this.items
    items.push(item)
    let i = items.length - 1
    while (i > 0) {
      const parent = (i - 1) >> 1
      if (!this.before(items[i]!, items[parent]!)) break
      ;[items[i], items[parent]] = [items[parent]!, items[i]!]
      i = parent
    }
  }
  pop(): T | undefined {
    const items = this.items
    if (items.length === 0) return undefined
    const top = items[0]!
    const last = items.pop()!
    if (items.length > 0) {
      items[0] = last
      let i = 0
      for (;;) {
        const l = 2 * i + 1
        const r = l + 1
        let best = i
        if (l < items.length && this.before(items[l]!, items[best]!)) best = l
        if (r < items.length && this.before(items[r]!, items[best]!)) best = r
        if (best === i) break
        ;[items[i], items[best]] = [items[best]!, items[i]!]
        i = best
      }
    }
    return top
  }
}

/** File-name-safe encoding of an id: [A-Za-z0-9._-] kept, the rest as %XX, long ids shortened with a hash. */
export function safeName(id: string): string {
  let out = ''
  for (const ch of id) {
    if (/[A-Za-z0-9._-]/u.test(ch)) out += ch
    else for (const byte of Buffer.from(ch, 'utf8')) out += `%${byte.toString(16).toUpperCase().padStart(2, '0')}`
  }
  if (out.startsWith('.')) out = `%2E${out.slice(1)}`
  return out.length <= 120 ? out : `${out.slice(0, 100)}~${shortHash(id)}`
}

/** Clamp a number into [lo, hi]. */
export function clamp(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value
}
