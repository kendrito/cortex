/**
 * Language-pair adapters (maps/translation.md 3.8, B.6). An adapter is pure: it names the tools
 * it needs, builds the exact argument lists the host runs (inside the child's confinement, with
 * workspace-local caches and the network mode of B.4), parses their output into diagnostics and
 * verdicts, writes skeleton stubs and compares golden outputs. It never spawns anything itself.
 */

import type { Ecosystem, NetworkMode, Registry } from '../network.js'
import type { HarnessRecipeInput } from '../harness-recipes.js'
import type { PlanOptions } from '../plan.js'
import type { AdapterId, Lang } from '../types.js'

export interface CommandSpec {
  argv: string[]
  env: Record<string, string>
  cwd: string
  timeoutMs: number
  network: NetworkMode | 'none'
  purpose: 'check' | 'build' | 'test' | 'lint' | 'run'
  /** Exit codes that count as success (default `[0]`); `tsc` emitting with type errors exits 2. */
  okCodes?: number[]
}
export interface CommandOutput {
  code: number | null; stdout: string; stderr: string; timedOut?: boolean
  /** The host cut the output at its size cap; a check that reads a full listing from it must not conclude anything from a missing line. */
  truncated?: boolean
}

export interface Diagnostic {
  level: 'error' | 'warning' | 'note'
  message: string
  code: string | null
  file: string | null
  line: number | null
  column: number | null
}

export interface ToolSpec {
  name: string; probe: string[]; purpose: string; role: 'target' | 'source' | 'lint'; hint: string
  /** `target`: the probe runs with its working directory at the target root (a project-local tool). */
  cwd?: 'target'
}
export interface ToolchainReport {
  ok: boolean                                       // the target toolchain is present: translation can run
  target: boolean; source: boolean; lint: boolean
  present: { name: string; version: string | null }[]
  missing: { name: string; purpose: string; hint: string; role: ToolSpec['role'] }[]
}

export interface MappingRule {
  id: string
  source: string
  target: string
  /**
   * `inComments` (grep rules): true when what the pattern looks for lives in comments (`@ts-ignore`),
   * so the comments of the target text are searched too. Absent or false: the rule is about code,
   * and a hit inside a comment is not a finding.
   */
  check: { kind: 'grep' | 'lint' | 'review'; pattern: string | null; description: string; inComments?: boolean }
}

export interface BuildContext {
  workspace: string                                 // absolute workspace root
  sourceRoot: string                                // relative to workspace
  targetRoot: string                                // relative to workspace
  network: NetworkMode
  lock: string | null                               // lock file found (relative), if any
  vendor: string | null
  files?: string[]                                  // target files of the unit, when the check can be narrowed
}

export interface SkeletonModule {
  module: string
  target: string                                    // target file, relative to the target root
  functions: { name: string; container: string | null; signature: string; params: number }[]
  types: string[]
}
export interface FileEdit { path: string; text: string }

export interface CompareResult { equal: boolean; path: string | null; expected: string | null; got: string | null }

/**
 * Files a pair needs once before its first build (S2-7): the host calls `scaffold` after the
 * design is approved and before the install, and writes each returned file inside the target
 * root. An adapter returns only files that are missing, so nothing the project has is replaced.
 */
export interface ScaffoldInput {
  targetRoot: string                                // relative to the workspace ('.' for in place)
  sourceFiles: readonly string[]                    // the planned source files, workspace-relative, forward slashes
  existing: readonly string[]                       // every workspace file, workspace-relative, forward slashes
  /**
   * The plan's modules (`PlanModule.name` and `files`), for a pair whose project file names every
   * module (R3-8: the Rust crate root). Absent (older hosts): the modules are read from `sourceFiles`.
   */
  modules?: readonly { name: string; files: readonly string[] }[]
  /** The workspace folder name: the project name when the target root is the workspace itself. */
  name?: string
}
/**
 * `path` is relative to the target root. `placeholder`: an empty stand-in for a planned target
 * file (the design lists these in one line and the host needs no card for each); the unit that
 * owns the file writes over it.
 */
export interface ScaffoldFile { path: string; text: string; why: string; placeholder?: boolean }

/**
 * The equivalence run for a test-suite pair whose target is not what the tests load (S1-1:
 * `js->ts` keeps the original `.js` beside the translated `.ts`, so the unchanged suite would
 * test the original). The host, holding the target root's build lock for the whole run:
 * 1. deletes `clean` (a folder under the workspace cache), then copies every `copy` pair
 *    verbatim and writes every `write` file (absolute paths, all inside `clean`);
 * 2. runs `prepare` in order; a step whose exit code is not in its `okCodes` ends the check as
 *    failed with that step's output;
 * 3. checks that every `expect` file exists; a missing one fails the check with
 *    `Not emitted: <source>` (the original is never copied in its place, so a failed emit cannot
 *    fall back to the untranslated code);
 * 4. runs `run` (the project's unchanged test command, in the shadow tree) and reads it with
 *    `parseTests`;
 * 5. deletes `clean` again, whatever happened.
 */
export interface TestPlan {
  clean: string
  copy: { from: string; to: string }[]
  write: { path: string; text: string }[]
  prepare: CommandSpec[]
  expect: { path: string; source: string }[]       // `source`: the workspace-relative target file it is built from
  run: CommandSpec
}

export interface PairAdapter {
  id: AdapterId
  label: { from: string; to: string }
  sourceLangs: Lang[]
  targetLang: Lang | null
  sourceExts: string[]
  targetExts: string[]
  detectNames: { source: string[]; target: string[] }  // words the intent scorer reads (A06 owns the scorer)
  tools: ToolSpec[]
  ecosystem: Ecosystem | null
  registries: Registry[]
  /** How equivalence is shown: `golden` the two harness entries of a unit over its golden cases; `test-suite` the tests the project has. */
  harness: 'golden' | 'test-suite'
  bridge: string | null
  lintTool: string | null
  mappingDefaults: MappingRule[]
  /** Target-file path for a source module. */
  targetPath(module: string, sourceFile: string): string
  probe(found: Readonly<Record<string, { ok: boolean; version: string | null }>>): ToolchainReport
  cacheEnv(workspace: string): Record<string, string>
  /** Dependency install before the first build (npm, pip); null when the build fetches by itself or needs nothing. */
  install(ctx: BuildContext): CommandSpec | null
  build(ctx: BuildContext): CommandSpec
  test(ctx: BuildContext): CommandSpec
  lint(ctx: BuildContext): CommandSpec | null
  parseBuild(out: CommandOutput): Diagnostic[]
  parseTests(out: CommandOutput): { passed: number; failed: number }
  parseLint(out: CommandOutput): { warnings: number; diagnostics: Diagnostic[] }
  skeleton(module: SkeletonModule): FileEdit[]
  /** Project files the pair needs before the first build, when missing (see `ScaffoldInput`); absent: none. */
  scaffold?(input: ScaffoldInput): ScaffoldFile[]
  /**
   * The worked harness recipe of a pair whose golden harness has to compile something (R4-4):
   * prompt lines that say where build output goes (`CORTEX_HARNESS_OUT`), how the source entry
   * compiles the unit with the probed compiler and how the target entry builds a driver against
   * the translated project. The capture prompt quotes them (`harnessPromptLines`). Absent: the
   * pair's harness builds nothing.
   */
  harnessRecipe?(input: HarnessRecipeInput): string[]
  /**
   * The equivalence run against code built from the target (see `TestPlan`); `files` is every
   * workspace file, workspace-relative. `emit` is the set of target files (workspace-relative)
   * that may be built from the translation: `readyTargets` (ledger) of the plan, the fold and the
   * unit under check. Every other translated file is left out and its original runs instead, so
   * an unfinished, failed or parked unit never fails the check of another. Absent `emit`: every
   * translated file is built (one-shot runs and older hosts). Absent `testPlan`: `test` runs as it is.
   */
  testPlan?(ctx: BuildContext, files: readonly string[], emit?: readonly string[]): TestPlan
  /**
   * How the plan cuts this pair's units (`buildPlan(index, adapter.planOptions)`); absent: the
   * defaults (definition units, a skeleton unit per module).
   */
  planOptions?: Pick<PlanOptions, 'unitScope' | 'skeletons' | 'langs' | 'exclude'>
  /**
   * The build verdict of one unit (`judgeBuild` in the loop uses it when present). `files` are the
   * unit's target files relative to the target root (`BuildContext.files`). A pair whose build
   * check is whole-project (js->ts: `tsc --noEmit -p tsconfig.json`) judges the unit only on
   * errors in those files and on errors that name no file (configuration errors), so a unit still
   * being translated, or a parked unit's leftover, never fails another unit's build. Returns the
   * diagnostics the translator should see. Absent: `ok` is exit code 0 with no error diagnostic.
   */
  buildVerdict?(out: CommandOutput, files?: readonly string[]): { ok: boolean; diagnostics: Diagnostic[] }
  compare(expected: unknown, got: unknown, tolerance?: number): CompareResult
  /** Unsafe blocks in target text, and how many carry a justification comment. */
  unsafeIn(text: string): { blocks: number; justified: number }
  /**
   * What `unsafeIn` counts and the one justification form it accepts, as a sentence for the
   * translator and reviewer prompts and the failure text: a model that is told only "justify it"
   * writes a comment in a place the counter does not read, and the unit fails again.
   */
  unsafeRule: string
}
