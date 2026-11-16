/**
 * The campaign engine core (MASTER-PLAN B.2 to B.8, package A07): the indexer ladder and its
 * accuracy harness, search, the dependency graph and planner, the ledger and its store, evidence,
 * the summary, JUnit export, the campaign block and its patch builder, the design with its Network
 * section, network rules, the per-unit loop, the golden harness contract, the per-pair
 * verification label and the four pair adapters. Pure apart from the store
 * (file writes inside the campaign folder) and the tree-sitter loader (reads the vendored files).
 * The host binding (subagents, confinement, routes) is A13's.
 */

export * from './types.js'
export * from './lang.js'
export * from './util.js'
export * from './accuracy.js'
export * from './graph.js'
export * from './plan.js'
export * from './ledger.js'
export * from './store.js'
export * from './evidence.js'
export * from './summary.js'
export * from './junit.js'
export * from './block.js'
export * from './diff.js'
export * from './design.js'
export * from './network.js'
export * from './loop.js'
export * from './record.js'
export { buildIndex, verifyRanges } from './indexer/ladder.js'
export type { LadderOptions, RangeCheck } from './indexer/ladder.js'
export { openTreeSitter, vendorDir } from './indexer/treesitter.js'
export type { TreeSitter } from './indexer/treesitter.js'
export { loadTypeScript } from './indexer/tsapi.js'
export { ctagsArgv, ctagsUsable, parseCtags } from './indexer/ctags.js'
export { FrameDecoder, frame, indexWithLsp, lspArgv } from './indexer/lsp.js'
export type { LspTransport } from './indexer/lsp.js'
export { buildBm25, searchBm25, findSymbol, findType, callersOf, calleesOf, terms } from './search/bm25.js'
export type { Bm25Index } from './search/bm25.js'
export * from './adapters/types.js'
export { adapterFor, adapterForPair, pairTable, liveVerified, liveVerifiedLabel, parseAdapterEvidence, cppToRust, jsToTs, pyToGo, refactorAdapter, detectProject } from './adapters/registry.js'
export type { AdapterEvidence } from './adapters/registry.js'
export * from './live-label.js'
export * from './harness.js'
export { changeSites } from './adapters/refactor.js'
export { emittedName, jsTsBuildVerdict, jsTsScaffold, jsTsTestPlan, notInProgram, tsName, TOOL_CONFIG } from './adapters/js-ts.js'
export { cppRustScaffold, rustModuleFile } from './adapters/cpp-rust.js'
export { pyGoScaffold } from './adapters/py-go.js'
export { compareGolden, parseCargoJson, parseTsc, parseGo, parseTestCounts, rustUnsafe, NOT_IN_PROJECT, SETUP_CODES } from './adapters/shared.js'
