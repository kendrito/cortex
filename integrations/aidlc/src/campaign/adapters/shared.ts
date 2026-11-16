/**
 * Helpers shared by the adapters: golden-output comparison, diagnostic parsers for cargo, tsc and
 * go, test-count parsers, the toolchain report and the workspace-local cache environment.
 */

import { join } from 'node:path'
import { stringifyExact } from '../harness.js'
import { cacheDir } from '../store.js'
import type { CommandOutput, CompareResult, Diagnostic, ToolchainReport, ToolSpec } from './types.js'

/**
 * Compare two golden values. Objects compare by key (order ignored), arrays by position, numbers
 * within `tolerance` (relative and absolute). With tolerance 0 (behaviour policy `exact`) the sign
 * of zero counts: -0.0 and 0.0 differ, and NaN equals NaN. A BigInt (an integer literal outside
 * the safe range, `parseJsonValue`) compares exactly: with a BigInt it must be the same integer, with
 * a Number only an integer Number of the same value; with a tolerance above 0 both compare as Numbers.
 */
export function compareGolden(expected: unknown, got: unknown, tolerance = 0, path = '$'): CompareResult {
  const show = (v: unknown): string => stringifyExact(v)
  const diff = (): CompareResult => ({ equal: false, path, expected: show(expected), got: show(got) })
  if (typeof expected === 'bigint' || typeof got === 'bigint') {
    if ((typeof expected !== 'bigint' && typeof expected !== 'number') || (typeof got !== 'bigint' && typeof got !== 'number')) return diff()
    if (tolerance > 0) return compareGolden(Number(expected), Number(got), tolerance, path)
    const exact = (v: number | bigint): bigint | null => (typeof v === 'bigint' ? v : Number.isInteger(v) ? BigInt(v) : null)
    const a = exact(expected as number | bigint)
    const b = exact(got as number | bigint)
    return a !== null && b !== null && a === b ? same() : diff()
  }
  if (typeof expected === 'number' && typeof got === 'number') {
    if (Number.isNaN(expected) || Number.isNaN(got)) return Number.isNaN(expected) && Number.isNaN(got) ? same() : diff()
    if (tolerance === 0) return Object.is(expected, got) ? same() : diff()
    const gap = Math.abs(expected - got)
    return gap <= tolerance || gap <= tolerance * Math.max(Math.abs(expected), Math.abs(got)) ? same() : diff()
  }
  if (typeof expected !== typeof got || expected === null || got === null || typeof expected !== 'object') return expected === got ? same() : diff()
  if (Array.isArray(expected) !== Array.isArray(got)) return diff()
  if (Array.isArray(expected) && Array.isArray(got)) {
    if (expected.length !== got.length) return { equal: false, path: `${path}.length`, expected: String(expected.length), got: String(got.length) }
    for (let i = 0; i < expected.length; i++) { const r = compareGolden(expected[i], got[i], tolerance, `${path}[${i}]`); if (!r.equal) return r }
    return same()
  }
  const a = expected as Record<string, unknown>
  const b = got as Record<string, unknown>
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (!(key in a) || !(key in b)) return { equal: false, path: `${path}.${key}`, expected: key in a ? show(a[key]) : 'missing', got: key in b ? show(b[key]) : 'missing' }
    const r = compareGolden(a[key], b[key], tolerance, `${path}.${key}`)
    if (!r.equal) return r
  }
  return same()
}
const same = (): CompareResult => ({ equal: true, path: null, expected: null, got: null })

/** cargo `--message-format=json` lines (compiler messages; clippy lints arrive the same way). */
export function parseCargoJson(out: CommandOutput): Diagnostic[] {
  const diags: Diagnostic[] = []
  for (const line of `${out.stdout}\n`.split(/\r?\n/u)) {
    if (!line.startsWith('{')) continue
    let msg: unknown
    try { msg = JSON.parse(line) } catch { continue }
    const m = msg as { reason?: string; message?: { level?: string; message?: string; code?: { code?: string } | null; spans?: { file_name?: string; line_start?: number; column_start?: number; is_primary?: boolean }[] } }
    if (m.reason !== 'compiler-message' || m.message === undefined) continue
    const level = m.message.level === 'error' || m.message.level === 'warning' ? m.message.level : 'note'
    if (m.message.message?.startsWith('aborting due to') === true) continue
    const span = m.message.spans?.find(s => s.is_primary === true) ?? m.message.spans?.[0]
    diags.push({
      level, message: (m.message.message ?? '').slice(0, 400), code: m.message.code?.code ?? null,
      file: span?.file_name ?? null, line: span?.line_start ?? null, column: span?.column_start ?? null,
    })
  }
  if (diags.length === 0 && out.code !== 0 && out.code !== null) {
    const first = out.stderr.split(/\r?\n/u).find(l => /error/iu.test(l)) ?? out.stderr.split(/\r?\n/u)[0] ?? 'build failed'
    diags.push({ level: 'error', message: first.slice(0, 400), code: null, file: null, line: null, column: null })
  }
  return diags
}

/** `tsc --pretty false`: `file(line,col): error TS1234: message`. */
export function parseTsc(out: CommandOutput): Diagnostic[] {
  const diags: Diagnostic[] = []
  for (const line of `${out.stdout}\n${out.stderr}`.split(/\r?\n/u)) {
    const m = /^(.+?)\((\d+),(\d+)\): (error|warning) (TS\d+): (.*)$/u.exec(line.trim())
    if (m !== null) diags.push({ level: m[4] as 'error' | 'warning', message: m[6]!.slice(0, 400), code: m[5]!, file: m[1]!.replace(/\\/gu, '/'), line: Number(m[2]), column: Number(m[3]) })
    else { const g = /^error (TS\d+): (.*)$/u.exec(line.trim()); if (g !== null) diags.push({ level: 'error', message: g[2]!.slice(0, 400), code: g[1]!, file: null, line: null, column: null }) }
  }
  return diags
}

/** `go build` / `go vet`: `./file.go:12:5: message`. */
export function parseGo(out: CommandOutput): Diagnostic[] {
  const diags: Diagnostic[] = []
  for (const line of `${out.stdout}\n${out.stderr}`.split(/\r?\n/u)) {
    const m = /^(?:vet: )?\.?\/?(.+?\.go):(\d+):(\d+): (.*)$/u.exec(line.trim())
    if (m !== null) diags.push({ level: 'error', message: m[4]!.slice(0, 400), code: null, file: m[1]!.replace(/\\/gu, '/'), line: Number(m[2]), column: Number(m[3]) })
  }
  if (diags.length === 0 && out.code !== 0 && out.code !== null) diags.push({ level: 'error', message: (out.stderr.trim().split(/\r?\n/u)[0] ?? 'build failed').slice(0, 400), code: null, file: null, line: null, column: null })
  return diags
}

/**
 * Test counts from the summary lines of the common runners: cargo test, node --test (the TAP summary
 * `# pass N` and the spec reporter line `ℹ pass N`), tape (`# pass  N`, with a `# fail  N` line only
 * when a test failed), Jest, Vitest, pytest, go test, Mocha (`N passing` / `N failing`), AVA
 * (`N tests passed` / `N tests failed`) and Jasmine (`N specs, M failures`). Output with no
 * summary line gives no test result: 0 and 0 on exit code 0, one failure otherwise.
 */
export function parseTestCounts(out: CommandOutput): { passed: number; failed: number } {
  const text = `${out.stdout}\n${out.stderr}`
  let passed = 0
  let failed = 0
  for (const m of text.matchAll(/test result: \w+\. (\d+) passed; (\d+) failed/gu)) { passed += Number(m[1]); failed += Number(m[2]) }
  if (passed + failed > 0) return { passed, failed }
  // before the go test lines: TAP output has `ok 1 ...` lines of its own
  const tapPass = [...text.matchAll(/^(?:#|ℹ)\s+pass\s+(\d+)/gmu)]
  if (tapPass.length > 0) return { passed: sum(tapPass), failed: sum([...text.matchAll(/^(?:#|ℹ)\s+fail\s+(\d+)/gmu)]) }
  const jest = /Tests:\s+(?:(\d+) failed, )?(?:\d+ skipped, )?(\d+) passed/u.exec(text)
  if (jest !== null) return { passed: Number(jest[2]), failed: Number(jest[1] ?? 0) }
  const vitest = /Tests\s+(?:(\d+) failed \| )?(\d+) passed/u.exec(text)
  if (vitest !== null) return { passed: Number(vitest[2]), failed: Number(vitest[1] ?? 0) }
  const py = /=+ (?:(\d+) failed, )?(\d+) passed/u.exec(text)
  if (py !== null) return { passed: Number(py[2]), failed: Number(py[1] ?? 0) }
  const goOk = (text.match(/^ok\s+\S+/gmu) ?? []).length
  const goFail = (text.match(/^(?:FAIL|--- FAIL)\s/gmu) ?? []).length
  if (goOk + goFail > 0) return { passed: goOk, failed: goFail }
  const mocha = /^\s*(\d+) passing\b/mu.exec(text)
  if (mocha !== null) return { passed: Number(mocha[1]), failed: Number(/^\s*(\d+) failing\b/mu.exec(text)?.[1] ?? 0) }
  const avaPass = /^\s*(\d+) tests? passed\b/mu.exec(text)
  const avaFail = /^\s*(\d+) tests? failed\b/mu.exec(text)
  if (avaPass !== null || avaFail !== null) return { passed: Number(avaPass?.[1] ?? 0), failed: Number(avaFail?.[1] ?? 0) }
  const jasmine = /^\s*(\d+) specs?, (\d+) failures?\b/mu.exec(text)
  if (jasmine !== null) return { passed: Math.max(0, Number(jasmine[1]) - Number(jasmine[2])), failed: Number(jasmine[2]) }
  return out.code === 0 ? { passed: 0, failed: 0 } : { passed: 0, failed: 1 }
}

const sum = (matches: readonly RegExpMatchArray[]): number => matches.reduce((n, m) => n + Number(m[1]), 0)

/** Which tools were found, and what the campaign can do with them. */
export function toolchainReport(tools: readonly ToolSpec[], found: Readonly<Record<string, { ok: boolean; version: string | null }>>): ToolchainReport {
  const present: ToolchainReport['present'] = []
  const missing: ToolchainReport['missing'] = []
  for (const tool of tools) {
    const hit = found[tool.name]
    if (hit?.ok === true) present.push({ name: tool.name, version: hit.version })
    else missing.push({ name: tool.name, purpose: tool.purpose, hint: tool.hint, role: tool.role })
  }
  const has = (role: ToolSpec['role']): boolean => tools.filter(t => t.role === role).length > 0 && tools.filter(t => t.role === role).every(t => found[t.name]?.ok === true)
  const any = (role: ToolSpec['role']): boolean => tools.some(t => t.role === role && found[t.name]?.ok === true)
  // alternatives (g++, clang++, cl): one present is enough, the others are not "missing"
  for (const role of ['source', 'lint'] as const) {
    if (!any(role)) continue
    for (let i = missing.length - 1; i >= 0; i--) if (missing[i]!.role === role) missing.splice(i, 1)
  }
  return { ok: has('target'), target: has('target'), source: any('source'), lint: any('lint'), present, missing }
}

/** Tool caches inside the workspace (Windows write confinement allows only the workspace). */
export function cacheEnvFor(workspace: string, tools: readonly ('cargo' | 'npm' | 'go' | 'pip')[]): Record<string, string> {
  const env: Record<string, string> = {}
  for (const tool of tools) {
    if (tool === 'cargo') env.CARGO_HOME = cacheDir(workspace, 'cargo')
    if (tool === 'npm') env.npm_config_cache = cacheDir(workspace, 'npm')
    if (tool === 'go') { env.GOPATH = cacheDir(workspace, 'go'); env.GOMODCACHE = join(cacheDir(workspace, 'go'), 'mod'); env.GOCACHE = join(cacheDir(workspace, 'go'), 'build') }
    if (tool === 'pip') env.PIP_CACHE_DIR = cacheDir(workspace, 'pip')
  }
  return env
}

/** The justification form `rustUnsafe` accepts, in words (`PairAdapter.unsafeRule`). */
export const RUST_UNSAFE_RULE = 'Every unsafe block, unsafe fn and unsafe impl counts as one unsafe block. It is justified by a comment that starts with // SAFETY: on the line directly above it (or at the end of its own line) and says why the code is sound.'

/** Count `unsafe` blocks and functions in Rust text, and those with a `// SAFETY:` comment just above. */
export function rustUnsafe(text: string): { blocks: number; justified: number } {
  const lines = text.split('\n')
  let blocks = 0
  let justified = 0
  lines.forEach((line, i) => {
    const code = line.replace(/\/\/.*$/u, '')
    const hits = (code.match(/\bunsafe\s*(?:\{|fn\b|impl\b)/gu) ?? []).length
    if (hits === 0) return
    blocks += hits
    const prev = (lines[i - 1] ?? '').trim()
    if (/\/\/\s*SAFETY:/iu.test(line) || /^\/\/\s*SAFETY:/iu.test(prev) || /^\*?\s*#\s*Safety/iu.test(prev)) justified += hits
  })
  return { blocks, justified }
}

/**
 * Diagnostic codes of a failed build check that points at the project setup and not at the unit's
 * code. The loop gives the translator one repair round on them and parks the unit with the reason
 * when the same kind of failure comes back (`setupProblem`).
 * `NOT_IN_PROJECT`: a unit file is not in the compiled program (R3-12 d): it was not written at its
 * path (the one round repairs that) or the project configuration leaves it out.
 */
export const NOT_IN_PROJECT = 'not-in-project'
export const SETUP_CODES: ReadonlySet<string> = new Set([NOT_IN_PROJECT])

/** A path with forward slashes. */
export const posixPath = (path: string): string => path.replace(/\\/gu, '/')
/** The target root as a workspace-relative prefix: '' for the workspace itself, else `folder/`. */
export function rootPrefix(targetRoot: string): string {
  const root = posixPath(targetRoot).replace(/^\.\/?/u, '').replace(/\/+$/u, '')
  return root.length === 0 ? '' : `${root}/`
}
/**
 * The name a scaffolded project gets (R3-8): the target folder's name, or the workspace folder's
 * (`ScaffoldInput.name`) when the target root is the workspace itself, else `fallback`.
 */
export function projectName(input: { targetRoot: string; name?: string }, fallback: string): string {
  const root = rootPrefix(input.targetRoot).replace(/\/$/u, '')
  const raw = root.length > 0 ? root.slice(root.lastIndexOf('/') + 1) : (input.name ?? '')
  return raw.trim().length > 0 ? raw.trim() : fallback
}
