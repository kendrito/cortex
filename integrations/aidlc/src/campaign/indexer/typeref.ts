/**
 * C and C++ type text as a small structure, for receiver typing and overload filtering. It is a
 * reading of the text, not a type checker: anything it cannot read becomes null, and the resolver
 * then keeps every candidate (over-approximate, never under).
 */

export interface TypeRef {
  name: string                                     // last component, or the combined primitive ('unsigned int')
  qual: string[]                                   // components before the name
  args: TypeRef[]                                  // template arguments that are types
  ptr: number                                      // pointer depth (arrays count as one)
  ref: boolean
  konst: boolean
}

const QUALIFIERS = new Set(['const', 'volatile', 'struct', 'class', 'union', 'enum', 'typename', 'mutable', 'static', 'inline', 'constexpr', 'extern', 'register', 'thread_local', 'explicit', 'virtual', 'friend', 'restrict', '__restrict', 'noexcept'])
const PRIMITIVE_WORDS = new Set(['unsigned', 'signed', 'short', 'long', 'int', 'char', 'double', 'float', 'bool', 'void', 'wchar_t', 'char8_t', 'char16_t', 'char32_t', 'auto'])

function tokens(text: string): string[] {
  const out: string[] = []
  const re = /[A-Za-z_][A-Za-z0-9_]*|::|&&|[<>,*&[\]()]|-?\d+|\S/gu
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) out.push(m[0])
  return out
}

/** Read a type text; null when it holds nothing a type can be built from (decltype, function types). */
export function parseType(text: string | null | undefined): TypeRef | null {
  if (text === null || text === undefined) return null
  const toks = tokens(text.replace(/\[\[[^\]]*\]\]/gu, ' '))
  const at = { i: 0 }
  const ref = parseAt(toks, at, 0)
  return ref
}

function parseAt(toks: string[], at: { i: number }, depth: number): TypeRef | null {
  if (depth > 8) return null
  let konst = false
  const prim: string[] = []
  let name: string | null = null
  const qual: string[] = []
  let args: TypeRef[] = []
  while (at.i < toks.length) {
    const t = toks[at.i]!
    if (QUALIFIERS.has(t)) { if (t === 'const') konst = true; at.i++; continue }
    if (t === 'decltype' || t === '(') return null
    if (PRIMITIVE_WORDS.has(t) && name === null) { prim.push(t); at.i++; continue }
    if (t === '::' && name === null && prim.length === 0) { at.i++; continue }
    if (/^[A-Za-z_]/u.test(t) && prim.length === 0 && name === null) {
      name = t
      at.i++
      // qualified name with template args on any component
      for (;;) {
        if (toks[at.i] === '<') {
          at.i++
          args = []
          let guard = 0
          while (at.i < toks.length && toks[at.i] !== '>' && guard++ < 64) {
            const arg = parseAt(toks, at, depth + 1)
            if (arg !== null) args.push(arg)
            else skipArg(toks, at)
            if (toks[at.i] === ',') at.i++
          }
          if (toks[at.i] === '>') at.i++
        }
        if (toks[at.i] === '::' && /^[A-Za-z_~]/u.test(toks[at.i + 1] ?? '')) {
          qual.push(name)
          name = toks[at.i + 1]!
          args = []
          at.i += 2
          continue
        }
        break
      }
      continue
    }
    break
  }
  let ptr = 0
  let isRef = false
  while (at.i < toks.length) {
    const t = toks[at.i]!
    if (t === '*') { ptr++; at.i++; continue }
    if (t === '&' || t === '&&') { isRef = true; at.i++; continue }
    if (t === 'const' || t === 'volatile') { if (t === 'const' && ptr === 0) konst = true; at.i++; continue }
    if (t === '[') { ptr++; while (at.i < toks.length && toks[at.i] !== ']') at.i++; at.i++; continue }
    break
  }
  if (prim.length > 0) return { name: normalizePrim(prim), qual: [], args: [], ptr, ref: isRef, konst }
  if (name === null) return null
  return { name, qual, args, ptr, ref: isRef, konst }
}

function skipArg(toks: string[], at: { i: number }): void {
  let depth = 0
  while (at.i < toks.length) {
    const t = toks[at.i]!
    if (t === '<' || t === '(') depth++
    else if (t === '>' || t === ')') { if (depth === 0) return; depth-- }
    else if (t === ',' && depth === 0) return
    at.i++
  }
}

function normalizePrim(words: string[]): string {
  const set = words.filter(w => w !== 'signed' || words.length === 1)
  if (set.length === 1 && set[0] === 'unsigned') return 'unsigned int'
  if (set.includes('long') && set.filter(w => w === 'long').length === 2) return set.includes('unsigned') ? 'unsigned long long' : 'long long'
  if (set.includes('short')) return set.includes('unsigned') ? 'unsigned short' : 'short'
  if (set.includes('long') && set.includes('double')) return 'long double'
  if (set.includes('long')) return set.includes('unsigned') ? 'unsigned long' : 'long'
  if (set.includes('unsigned') && set.includes('char')) return 'unsigned char'
  if (set.includes('unsigned')) return 'unsigned int'
  return set.filter(w => w !== 'int' || set.length === 1).join(' ') || 'int'
}

/** Numeric and character types (all inter-convertible by standard conversions). */
export const NUMERIC = new Set([
  'bool', 'char', 'unsigned char', 'wchar_t', 'char8_t', 'char16_t', 'char32_t', 'short', 'unsigned short', 'int', 'unsigned int', 'long', 'unsigned long',
  'long long', 'unsigned long long', 'float', 'double', 'long double', 'size_t', 'ssize_t', 'ptrdiff_t', 'intptr_t', 'uintptr_t',
  'int8_t', 'int16_t', 'int32_t', 'int64_t', 'uint8_t', 'uint16_t', 'uint32_t', 'uint64_t', 'size_type', 'off_t',
])

/** Standard library types: values of these never call into the corpus. */
export const STD_TYPES = new Set([
  'string', 'wstring', 'u16string', 'u32string', 'basic_string', 'string_view', 'vector', 'list', 'forward_list', 'deque', 'set', 'multiset', 'map', 'multimap',
  'unordered_map', 'unordered_set', 'unordered_multimap', 'unordered_multiset', 'array', 'pair', 'tuple', 'shared_ptr', 'unique_ptr', 'weak_ptr', 'optional',
  'variant', 'function', 'nullptr_t', 'initializer_list', 'istream', 'ostream', 'iostream', 'stringstream', 'istringstream', 'ostringstream', 'ifstream', 'ofstream',
  'fstream', 'iterator', 'const_iterator', 'reverse_iterator', 'size_type', 'mutex', 'thread', 'atomic', 'span', 'valarray', 'bitset', 'any', 'FILE',
])
export const SMART_POINTERS = new Set(['shared_ptr', 'unique_ptr', 'weak_ptr', 'auto_ptr', 'optional'])
export const SEQUENCES = new Set(['vector', 'list', 'forward_list', 'deque', 'set', 'multiset', 'unordered_set', 'unordered_multiset', 'array', 'initializer_list', 'span', 'valarray'])
export const MAPS = new Set(['map', 'multimap', 'unordered_map', 'unordered_multimap'])
export const STRINGS = new Set(['string', 'wstring', 'u16string', 'u32string', 'basic_string', 'string_view'])

/** Text form for logs and tests. */
export function typeText(ref: TypeRef): string {
  const args = ref.args.length > 0 ? `<${ref.args.map(typeText).join(', ')}>` : ''
  return `${ref.konst ? 'const ' : ''}${[...ref.qual, ref.name].join('::')}${args}${'*'.repeat(ref.ptr)}${ref.ref ? '&' : ''}`
}
