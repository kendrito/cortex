/**
 * Types of the campaign engine (MASTER-PLAN B.2 to B.6): the symbol index the indexer ladder
 * produces, and the shapes shared by the planner, the ledger and the block builder. The contract
 * types the pane sees live in `../contract/campaign.ts`; this file holds the engine's own.
 */

/** Source languages the indexer knows. */
export type Lang = 'c' | 'cpp' | 'rust' | 'javascript' | 'typescript' | 'python' | 'go'

/** Index tiers of B.3, best first. */
export type IndexTier = 1 | 2 | 3 | 4

/** What the pane and `campaign.json` show for a tier. */
export const TIER_LABELS: Readonly<Record<IndexTier, string>> = {
  1: 'Language server',
  2: 'Parser (tree-sitter)',
  3: 'ctags (definitions only)',
  4: 'Outline (approximate)',
}
/** Tier 4 for TypeScript and JavaScript when the TypeScript compiler API was resolvable. */
export const TS_API_LABEL = 'TypeScript compiler API'

export type DefKind = 'function' | 'method' | 'constructor' | 'destructor' | 'operator'

/** One function-level definition (a body exists). */
export interface Definition {
  id: string                         // `${file}#${start}:${name}`, unique in the index
  lang: Lang
  name: string                       // simple name (`area`, `Json`, `operator==`, `~JsonValue`)
  qualified: string                  // scope path joined with `::` (`json11::Json::parse`)
  container: string | null           // class, struct, impl or trait type the definition belongs to
  kind: DefKind
  file: string                       // workspace-relative, forward slashes
  start: number; end: number         // 1-based inclusive lines (a leading `template <...>` is included)
  startIndex: number; endIndex: number // character offsets into the file text
  arity: [number, number]            // minimum and maximum argument count (max 255 = variadic)
  signature: string                  // text up to the body, whitespace collapsed, at most 300 characters
  returnType: string | null
  template: boolean
  macroDefined: string | null        // the function-like macro that produced the definition
  macroHeavy: boolean                // its body invokes a macro that expands to control flow
  parent: string | null              // enclosing definition (local classes, nested functions)
  test: boolean                      // defined in a test file
  metrics: { loc: number; cyclo: number; macros: number; unsafe: string[] }
  hash: string                       // sha256 of the definition text
}

/** A direct call edge between two definitions; `candidates` above 1 marks an over-approximation. */
export interface CallEdge { from: string; to: string; line: number; candidates: number }

/** A declaration with no definition in the roots (an external). */
export interface External { name: string; qualified: string; file: string; line: number }

/** A class, struct, enum, trait or type definition, for "where is this type defined". */
export interface TypeDef { name: string; qualified: string; kind: string; file: string; start: number; end: number }

export interface IndexedFile {
  file: string; lang: Lang; lines: number; hash: string; tier: IndexTier
  includes: string[]                 // includes, `use` paths and imports as written
  pairedWith: string | null          // header <-> source pairing (C, C++)
  parseErrors: number
  test: boolean
}

export interface TierInfo { lang: Lang; tier: IndexTier; label: string; reason: string | null; files: number }

/** Counted in the inventory the person sees before approving the design (B.3). */
export interface InventorySummary {
  files: number; lines: number; definitions: number; edges: number; externals: number
  overApproximateCalls: number       // call sites with more than one candidate
  templates: number; macroHeavy: number; macroDefined: number
  headersPaired: number; parseErrors: number
  byLang: Partial<Record<Lang, { files: number; lines: number; definitions: number }>>
}

export interface SymbolIndex {
  v: 1
  root: string
  tiers: TierInfo[]
  files: IndexedFile[]
  definitions: Definition[]
  edges: CallEdge[]
  externals: External[]
  types: TypeDef[]
  summary: InventorySummary
}

/** A source file handed to the indexer (text already read; no file access inside the indexer). */
export interface SourceFile { path: string; text: string }

/** Behaviour policy of a campaign (B.2). */
export type BehaviourPolicy = 'exact' | 'intent'

/** Network choice made in the design approval (B.4). */
export type NetworkChoice = 'allow-listed' | 'offline-only'

/** Ids of the v1 pair adapters (B.6). */
export type AdapterId = 'cpp->rust' | 'js->ts' | 'py->go' | 'refactor:in-place'
export const ADAPTER_IDS: readonly AdapterId[] = ['cpp->rust', 'js->ts', 'py->go', 'refactor:in-place']
