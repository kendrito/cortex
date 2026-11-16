/**
 * Raw facts an extractor produces for one file, before cross-file resolution. Expressions are kept
 * as a tiny tree so the resolver can type receivers and arguments (C and C++: overloads,
 * receivers through fields, `auto` from a call's return type).
 */

import type { DefKind, Lang } from '../types.js'
import type { MacroDef } from './lexer.js'

export type Expr =
  | { k: 'lit'; type: string }                     // 'int' 'long' 'double' 'float' 'char' 'bool' 'strlit' 'nullptr'
  | { k: 'id'; name: string }
  | { k: 'this' }
  | { k: 'field'; obj: Expr; name: string; arrow: boolean }
  | { k: 'call'; call: RawCall }
  | { k: 'deref'; e: Expr }
  | { k: 'addr'; e: Expr }
  | { k: 'sub'; e: Expr }
  | { k: 'cast'; type: string }
  | { k: 'new'; type: string }
  | { k: 'string' }                                // a string-valued expression (concatenation)
  | { k: 'bool' }
  | { k: 'init' }                                  // a braced initializer list
  | { k: 'unknown' }

export interface RawCall {
  form: 'plain' | 'qualified' | 'member'
  name: string
  qualifier: string[]                              // `json11::dump` -> ['json11']
  receiver: Expr | null
  arrow: boolean
  args: Expr[]
  line: number
  templateArgs: string[]
  /** For tiers that cannot type anything: the call was found lexically. */
  lexical?: boolean
}

export interface RawParam { name: string | null; type: string; hasDefault: boolean; variadic: boolean }

/** How a local's type is known. */
export type LocalType = { type: string } | { auto: Expr } | { elementOf: Expr; declared: string | null }

export interface RawDef {
  name: string
  scope: string[]                                  // namespaces and classes around it, outermost first
  qualifier: string[]                              // written before the name (`Json::` in `Json::parse`)
  container: string | null                         // class or impl type, simple name (resolved later for C++)
  kind: DefKind
  start: number; end: number; startIndex: number; endIndex: number
  params: RawParam[]
  returnType: string | null
  template: boolean
  templateParams: string[]                         // own and enclosing class template parameters
  requires: { param: string; member: string }[]    // `decltype(&T::member)` SFINAE requirements
  macroDefined: string | null
  parent: number | null                            // index of the enclosing definition in the same file
  locals: Map<string, LocalType>
  calls: RawCall[]
  macroCalls: string[]
  cyclo: number
  unsafe: string[]
  signature: string
  text: string
}

export interface RawDecl {
  name: string; scope: string[]; qualifier: string[]; container: string | null
  line: number; params: RawParam[]; pure: boolean
}

export interface RawClass {
  name: string; scope: string[]; kind: string
  bases: string[]
  fields: Map<string, string>
  typedefs: Map<string, string>
  templateParams: string[]
  start: number; end: number
  parent: number | null                            // enclosing definition (local classes)
}

export interface FileFacts {
  file: string
  lang: Lang
  text: string
  lines: number
  defs: RawDef[]
  decls: RawDecl[]
  classes: RawClass[]
  aliases: Map<string, string>                     // namespace-level typedef and `using X = Y`
  globals: Map<string, string>                     // namespace-level variables
  includes: string[]
  usingDecls: Map<string, string>                  // `using std::move;` -> move: std
  usingNamespaces: string[]
  macros: MacroDef[]
  parseErrors: number
}

export function emptyFacts(file: string, lang: Lang, text: string, lines: number): FileFacts {
  return {
    file, lang, text, lines, defs: [], decls: [], classes: [], aliases: new Map(), globals: new Map(), includes: [],
    usingDecls: new Map(), usingNamespaces: [], macros: [], parseErrors: 0,
  }
}
