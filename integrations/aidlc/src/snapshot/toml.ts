/**
 * A small TOML reader for `aidlc.config.toml`. It reads what the kit's config uses: comments,
 * `[table]` and `[[array of tables]]` headers (dotted, bare or quoted keys), `key = value` with
 * basic and literal strings (single and triple quoted), integers, floats, booleans, arrays
 * (multi-line, nested, trailing commas) and inline tables. Dates are kept as strings. A line it
 * cannot read is reported and skipped, never thrown: the snapshot must build from a half-edited
 * config. Pure.
 */

export type TomlValue = string | number | boolean | TomlValue[] | TomlTable
export interface TomlTable { [key: string]: TomlValue }
export interface TomlResult { table: TomlTable; problems: string[] }

class Cursor {
  pos = 0
  constructor(readonly text: string) {}
  get done(): boolean { return this.pos >= this.text.length }
  peek(offset = 0): string { return this.text[this.pos + offset] ?? '' }
  startsWith(token: string): boolean { return this.text.startsWith(token, this.pos) }
  /** Skip spaces and tabs (and, when `lines`, newlines and comments too). */
  skip(lines = false): void {
    for (;;) {
      const ch = this.peek()
      if (ch === ' ' || ch === '\t') this.pos++
      else if (lines && (ch === '\n' || ch === '\r')) this.pos++
      else if (lines && ch === '#') { while (!this.done && this.peek() !== '\n') this.pos++ }
      else return
    }
  }
}

class TomlError extends Error {}

/** Deepest array or inline-table nesting read; deeper values are a reported problem, never a stack overflow. */
export const TOML_MAX_DEPTH = 32

const BARE = /[A-Za-z0-9_-]/u

function readKeyPart(c: Cursor): string {
  c.skip()
  const ch = c.peek()
  if (ch === '"' || ch === "'") return readString(c)
  const start = c.pos
  while (BARE.test(c.peek())) c.pos++
  if (c.pos === start) throw new TomlError('expected a key')
  return c.text.slice(start, c.pos)
}

function readKey(c: Cursor): string[] {
  const parts = [readKeyPart(c)]
  c.skip()
  while (c.peek() === '.') {
    c.pos++
    parts.push(readKeyPart(c))
    c.skip()
  }
  return parts
}

const ESCAPES: Record<string, string> = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\' }

function readString(c: Cursor): string {
  const quote = c.peek()
  const triple = c.startsWith(quote.repeat(3))
  c.pos += triple ? 3 : 1
  if (triple && c.peek() === '\n') c.pos++
  else if (triple && c.startsWith('\r\n')) c.pos += 2
  let out = ''
  for (;;) {
    if (c.done) throw new TomlError('unterminated string')
    const ch = c.peek()
    if (!triple && ch === quote) { c.pos++; return out }
    if (triple && c.startsWith(quote.repeat(3))) {
      // Up to two quotes right before the closing three belong to the content ("""a"""" is a").
      let run = 0
      while (c.peek(run) === quote && run < 5) run++
      out += quote.repeat(run - 3)
      c.pos += run
      return out
    }
    if (!triple && ch === '\n') throw new TomlError('newline in a string')
    if (quote === '"' && ch === '\\') {
      const next = c.peek(1)
      const escaped = Object.prototype.hasOwnProperty.call(ESCAPES, next) ? ESCAPES[next] : undefined
      if (escaped !== undefined) { out += escaped; c.pos += 2; continue }
      if (next === 'u' || next === 'U') {
        const width = next === 'u' ? 4 : 8
        const hex = c.text.slice(c.pos + 2, c.pos + 2 + width)
        if (!/^[0-9A-Fa-f]+$/u.test(hex) || hex.length !== width) throw new TomlError('bad unicode escape')
        out += String.fromCodePoint(Number.parseInt(hex, 16))
        c.pos += 2 + width
        continue
      }
      if (triple && (next === '\n' || next === ' ' || next === '\t' || next === '\r')) {
        // Line-ending backslash: trim the newline and the leading whitespace that follows.
        c.pos++
        while (!c.done && /\s/u.test(c.peek())) c.pos++
        continue
      }
      throw new TomlError('bad escape')
    }
    out += ch
    c.pos++
  }
}

function readScalar(c: Cursor): TomlValue {
  const start = c.pos
  while (!c.done && !/[\s,\]}#]/u.test(c.peek())) c.pos++
  // A date-time may hold one space between the date and the time.
  if (/^\d{4}-\d{2}-\d{2}$/u.test(c.text.slice(start, c.pos)) && c.peek() === ' ' && /\d/u.test(c.peek(1))) {
    c.pos++
    while (!c.done && !/[\s,\]}#]/u.test(c.peek())) c.pos++
  }
  const word = c.text.slice(start, c.pos)
  if (word === 'true') return true
  if (word === 'false') return false
  if (word.length === 0) throw new TomlError('expected a value')
  const numeric = word.replace(/_/gu, '')
  if (/^[+-]?(?:0x[0-9A-Fa-f]+|0o[0-7]+|0b[01]+)$/u.test(numeric)) {
    const sign = numeric.startsWith('-') ? -1 : 1
    return sign * Number(numeric.replace(/^[+-]/u, ''))
  }
  if (/^[+-]?(?:\d+)(?:\.\d+)?(?:[eE][+-]?\d+)?$/u.test(numeric)) return Number(numeric)
  if (/^[+-]?(?:inf|nan)$/u.test(numeric)) return numeric.endsWith('inf') ? (numeric.startsWith('-') ? -Infinity : Infinity) : Number.NaN
  if (/^\d{4}-\d{2}-\d{2}|^\d{2}:\d{2}/u.test(word)) return word
  throw new TomlError(`unknown value ${word.slice(0, 40)}`)
}

function readValue(c: Cursor, depth = 0): TomlValue {
  c.skip()
  const ch = c.peek()
  if (ch === '"' || ch === "'") return readString(c)
  if ((ch === '[' || ch === '{') && depth >= TOML_MAX_DEPTH) throw new TomlError(`a value is nested deeper than ${String(TOML_MAX_DEPTH)} levels`)
  if (ch === '[') {
    c.pos++
    const out: TomlValue[] = []
    for (;;) {
      c.skip(true)
      if (c.peek() === ']') { c.pos++; return out }
      out.push(readValue(c, depth + 1))
      c.skip(true)
      if (c.peek() === ',') { c.pos++; continue }
      if (c.peek() === ']') { c.pos++; return out }
      throw new TomlError('expected , or ] in an array')
    }
  }
  if (ch === '{') {
    c.pos++
    const out: TomlTable = newTable()
    c.skip()
    if (c.peek() === '}') { c.pos++; return out }
    for (;;) {
      const key = readKey(c)
      c.skip()
      if (c.peek() !== '=') throw new TomlError('expected = in an inline table')
      c.pos++
      setPath(out, key, readValue(c, depth + 1))
      c.skip()
      if (c.peek() === ',') { c.pos++; continue }
      if (c.peek() === '}') { c.pos++; return out }
      throw new TomlError('expected , or } in an inline table')
    }
  }
  return readScalar(c)
}

const newTable = (): TomlTable => Object.create(null) as TomlTable

const isTable = (value: TomlValue | undefined): value is TomlTable =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function tableAt(root: TomlTable, path: readonly string[]): TomlTable {
  let table = root
  for (const part of path) {
    let next = Object.prototype.hasOwnProperty.call(table, part) ? table[part] : undefined
    if (Array.isArray(next)) next = next.at(-1)
    if (next === undefined) {
      next = newTable()
      table[part] = next
    }
    if (!isTable(next)) throw new TomlError(`${path.join('.')} is not a table`)
    table = next
  }
  return table
}

function setPath(root: TomlTable, path: readonly string[], value: TomlValue): void {
  const table = tableAt(root, path.slice(0, -1))
  const last = path[path.length - 1]!
  if (Object.prototype.hasOwnProperty.call(table, last)) throw new TomlError(`${path.join('.')} is set twice`)
  table[last] = value
}

/** Parse TOML text; problems are reported by line and the rest of the file is still read. */
export function parseToml(text: string): TomlResult {
  const table: TomlTable = newTable()
  const problems: string[] = []
  const c = new Cursor(text)
  let current = table
  const lineOf = (pos: number): number => text.slice(0, pos).split('\n').length
  while (!c.done) {
    c.skip(true)
    if (c.done) break
    const lineStart = c.pos
    try {
      if (c.startsWith('[[')) {
        c.pos += 2
        const path = readKey(c)
        if (!c.startsWith(']]')) throw new TomlError('expected ]]')
        c.pos += 2
        const parent = tableAt(table, path.slice(0, -1))
        const last = path[path.length - 1]!
        const list = Object.prototype.hasOwnProperty.call(parent, last) ? parent[last] : undefined
        const entry: TomlTable = newTable()
        if (list === undefined) parent[last] = [entry]
        else if (Array.isArray(list)) list.push(entry)
        else throw new TomlError(`${path.join('.')} is not an array of tables`)
        current = entry
      } else if (c.peek() === '[') {
        c.pos++
        const path = readKey(c)
        if (c.peek() !== ']') throw new TomlError('expected ]')
        c.pos++
        current = tableAt(table, path)
      } else {
        const key = readKey(c)
        c.skip()
        if (c.peek() !== '=') throw new TomlError('expected =')
        c.pos++
        setPath(current, key, readValue(c))
      }
      c.skip()
      if (c.peek() === '#') while (!c.done && c.peek() !== '\n') c.pos++
      if (!c.done && c.peek() !== '\n' && c.peek() !== '\r') throw new TomlError('unexpected text after a value')
    } catch (error) {
      if (!(error instanceof TomlError)) throw error
      if (problems.length < 20) problems.push(`line ${String(lineOf(lineStart))}: ${error.message}`)
      // Skip the rest of the line the problem started on.
      c.pos = lineStart
      while (!c.done && c.peek() !== '\n') c.pos++
    }
  }
  return { table, problems }
}

/** The value at a dotted path, or undefined. */
export function tomlGet(table: TomlTable, path: string): TomlValue | undefined {
  let value: TomlValue | undefined = table
  for (const part of path.split('.')) {
    if (!isTable(value) || !Object.prototype.hasOwnProperty.call(value, part)) return undefined
    value = value[part]
  }
  return value
}
