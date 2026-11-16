/**
 * The four pair adapters against a simulated toolchain (recorded diagnostics, fake builds), the
 * per-unit loop's budgets, the offline-first argv rules and network consent of B.4, the Network
 * section of the design, and the `liveVerified` flag read from the build evidence.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { adapterFor, adapterForPair, liveLabel, liveLabelForPair, liveVerified, liveVerifiedLabel, pairTable, parseAdapterEvidence } from '../../src/campaign/adapters/registry.js'
import { cppRustScaffold, rustModuleFile } from '../../src/campaign/adapters/cpp-rust.js'
import { jsTsBuildVerdict, notInProgram } from '../../src/campaign/adapters/js-ts.js'
import { GO_VERSION, goFile, goPackage, pyGoScaffold } from '../../src/campaign/adapters/py-go.js'
import { changeSites, detectProject, refactorAdapter } from '../../src/campaign/adapters/refactor.js'
import { NOT_IN_PROJECT, RUST_UNSAFE_RULE, SETUP_CODES, compareGolden, parseCargoJson, parseGo, parseTestCounts, parseTsc, rustUnsafe } from '../../src/campaign/adapters/shared.js'
import type { BuildContext, CommandOutput, CommandSpec, PairAdapter } from '../../src/campaign/adapters/types.js'
import { collisionProblem, draftDesign, networkSection, renderDesign } from '../../src/campaign/design.js'
import { codeOf } from '../../src/campaign/util.js'
import { buildIndex } from '../../src/campaign/indexer/ladder.js'
import type { LedgerEvent } from '../../src/campaign/ledger.js'
import { foldLedger, applyEvent } from '../../src/campaign/ledger.js'
import { DEFAULT_BUDGET, PARK_SETUP, STATIC_CHECKS_INPUT, SUITE_INPUT, driveUnit, isEquivalenceFailure, judgeBuild, setupProblem, startProgress, step } from '../../src/campaign/loop.js'
import type { UnitWorkers } from '../../src/campaign/loop.js'
import { BLOCKED_BEFORE_APPROVAL, PARK_FETCH_FAILED, PARK_OFFLINE, afterOfflineFailure, buildAllowed, fetchRecord, firstBuild, missingPackage, offlineEvidence } from '../../src/campaign/network.js'
import type { NetworkPolicy } from '../../src/campaign/network.js'
import { buildPlan, targetCollisions } from '../../src/campaign/plan.js'
import { cppRustHarnessExample, cppRustHarnessRecipe, pyGoHarnessRecipe } from '../../src/campaign/harness-recipes.js'
import { inside } from '../../src/campaign/store.js'
import { ADAPTER_IDS } from '../../src/campaign/types.js'
import { at } from './helpers.js'

const WS = resolve(tmpdir(), 'campaign-ws')
const ctx = (patch: Partial<BuildContext> = {}): BuildContext => ({ workspace: WS, sourceRoot: 'src', targetRoot: 'rust', network: 'offline', lock: null, vendor: null, ...patch })

// recorded toolchain output
const CARGO_ERROR = [
  '{"reason":"compiler-artifact","package_id":"geo 0.1.0"}',
  '{"reason":"compiler-message","message":{"level":"error","message":"mismatched types","code":{"code":"E0308"},"spans":[{"file_name":"src/geom.rs","line_start":12,"column_start":9,"is_primary":true}],"rendered":"error[E0308]"}}',
  '{"reason":"compiler-message","message":{"level":"warning","message":"unused variable: `x`","code":{"code":"unused_variables"},"spans":[{"file_name":"src/geom.rs","line_start":3,"column_start":5,"is_primary":true}]}}',
  '{"reason":"compiler-message","message":{"level":"error","message":"aborting due to 1 previous error","code":null,"spans":[]}}',
  '{"reason":"build-finished","success":false}',
].join('\n')
const CARGO_OK = '{"reason":"build-finished","success":true}\n'
const CARGO_OFFLINE = "error: no matching package named `serde` found\nlocation searched: registry `crates-io`\nrequired by package `geo v0.1.0`\nAs a reminder, you're using offline mode (--offline)"
const TSC_ERROR = "src/cart.ts(12,5): error TS2322: Type 'string' is not assignable to type 'number'.\n"
const GO_ERROR = './geom/geom.go:7:2: undefined: lerp\n'

test('diagnostic and test-count parsers read the recorded outputs', () => {
  const cargo = parseCargoJson({ code: 101, stdout: CARGO_ERROR, stderr: '' })
  assert.deepEqual(cargo.map(d => [d.level, d.code, d.file, d.line]), [['error', 'E0308', 'src/geom.rs', 12], ['warning', 'unused_variables', 'src/geom.rs', 3]])
  assert.deepEqual(parseTsc({ code: 2, stdout: TSC_ERROR, stderr: '' }).map(d => [d.code, d.file, d.line, d.column]), [['TS2322', 'src/cart.ts', 12, 5]])
  assert.deepEqual(parseGo({ code: 1, stdout: '', stderr: GO_ERROR }).map(d => [d.file, d.line, d.message]), [['geom/geom.go', 7, 'undefined: lerp']])
  assert.deepEqual(parseTestCounts({ code: 0, stdout: 'test result: ok. 12 passed; 0 failed; 0 ignored\ntest result: ok. 3 passed; 1 failed;', stderr: '' }), { passed: 15, failed: 1 })
  assert.deepEqual(parseTestCounts({ code: 0, stdout: '# tests 4\n# pass 4\n# fail 0\n', stderr: '' }), { passed: 4, failed: 0 })
  assert.deepEqual(parseTestCounts({ code: 1, stdout: '=== 2 failed, 9 passed in 0.3s ===', stderr: '' }), { passed: 9, failed: 2 })
  assert.deepEqual(rustUnsafe('// SAFETY: the pointer is valid\nunsafe { a() }\nunsafe fn b() {}\n'), { blocks: 2, justified: 1 })
})

test('golden comparison: key order ignored, exact policy keeps the sign of zero, tolerance applies to numbers', () => {
  assert.equal(compareGolden({ a: 1, b: [1, 2] }, { b: [1, 2], a: 1 }).equal, true)
  const zero = compareGolden({ y: -0 }, { y: 0 })
  assert.deepEqual([zero.equal, zero.path, zero.expected, zero.got], [false, '$.y', '-0.0', '0'])
  assert.equal(compareGolden(1.0, 1.0000001, 1e-6).equal, true)
  assert.equal(compareGolden(Number.NaN, Number.NaN).equal, true)
  assert.equal(compareGolden([1, 2], [1, 2, 3]).path, '$.length')
  assert.equal(compareGolden({ a: 1 }, { a: 1, b: 2 }).path, '$.b')
})

test('every adapter: offline flags with a lock file, caches inside the workspace, no build before approval', () => {
  const paths = ['Cargo.lock', 'package-lock.json', 'go.sum', 'vendor/modules.txt']
  for (const id of ADAPTER_IDS) {
    const adapter = adapterFor(id, id === 'refactor:in-place' ? ['package.json', 'package-lock.json'] : [])
    const c = ctx({ lock: adapter.ecosystem === null ? null : offlineEvidence(adapter.ecosystem, paths).lock, vendor: adapter.ecosystem === 'go' ? 'vendor/modules.txt' : null })
    const install = adapter.install(c)
    const build = adapter.build(c)
    for (const spec of [build, adapter.test(c), ...(install === null ? [] : [install])] as CommandSpec[]) {
      for (const [key, value] of Object.entries(spec.env)) {
        if (/CACHE|HOME|GOPATH|GOMODCACHE/u.test(key)) assert.ok(inside(WS, value), `${id} ${key} stays inside the workspace: ${value}`)
      }
      assert.ok(inside(WS, spec.cwd), `${id} runs inside the workspace`)
    }
    if (id === 'cpp->rust') { assert.ok(build.argv.includes('--frozen')); assert.ok(build.argv.includes('--message-format=json')) }
    if (id === 'js->ts') { assert.deepEqual(install?.argv.slice(0, 3), ['npm', 'ci', '--ignore-scripts']); assert.ok(install!.argv.includes('--offline')) }
    if (id === 'py->go') assert.equal(build.env.GOFLAGS, '-mod=vendor')
    if (id === 'refactor:in-place') assert.ok(install!.argv.includes('--offline'))
  }
  const blocked: NetworkPolicy = { approved: false, choice: 'allow-listed', ecosystem: 'cargo', ready: true }
  assert.deepEqual(firstBuild(blocked), { blocked: BLOCKED_BEFORE_APPROVAL })
  assert.equal(buildAllowed('design', true), false)
  assert.equal(buildAllowed('running', false), false)
  assert.equal(buildAllowed('running', true), true)
})

test('npm install never runs `npm ci` over an existing node_modules; ci only with a lock and no node_modules, install only in fetch mode', () => {
  for (const adapter of [adapterFor('js->ts'), refactorAdapter('npm')]) {
    const vendor = 'node_modules/typescript/package.json'
    // (a) lock plus installed packages: nothing to install, offline or fetch
    assert.equal(adapter.install(ctx({ network: 'offline', lock: 'package-lock.json', vendor })), null, `${adapter.id} offline keeps node_modules`)
    assert.equal(adapter.install(ctx({ network: 'fetch', lock: 'package-lock.json', vendor })), null, `${adapter.id} fetch keeps node_modules`)
    assert.equal(adapter.install(ctx({ network: 'fetch', lock: null, vendor })), null, `${adapter.id} no lock, node_modules present`)
    // (b) lock, no node_modules, offline: npm ci from the cache only
    const ci = adapter.install(ctx({ network: 'offline', lock: 'package-lock.json', vendor: null }))
    assert.deepEqual(ci?.argv.slice(0, 3), ['npm', 'ci', '--ignore-scripts'], `${adapter.id} ci with a lock`)
    assert.ok(ci!.argv.includes('--offline'), `${adapter.id} offline ci`)
    assert.equal(ci!.env.npm_config_offline, 'true')
    // (c) neither: nothing offline, npm install in fetch mode
    assert.equal(adapter.install(ctx({ network: 'offline', lock: null, vendor: null })), null, `${adapter.id} nothing to install offline`)
    const fresh = adapter.install(ctx({ network: 'fetch', lock: null, vendor: null }))
    assert.deepEqual(fresh?.argv.slice(0, 3), ['npm', 'install', '--ignore-scripts'], `${adapter.id} install in fetch mode`)
    assert.ok(!fresh!.argv.includes('--offline'))
    assert.equal(fresh!.network, 'fetch')
  }
})

test('Go fetches go through the module proxy only (no direct version-control fallback); checksums keep their default', () => {
  for (const adapter of [adapterFor('py->go'), refactorAdapter('go')]) {
    for (const spec of [adapter.build(ctx({ network: 'fetch', lock: 'go.sum' })), adapter.test(ctx({ network: 'fetch', lock: 'go.sum' }))]) {
      assert.equal(spec.env.GOPROXY, 'https://proxy.golang.org', `${adapter.id} ${spec.purpose}`)
      assert.ok(!(spec.env.GOPROXY ?? '').includes('direct'), 'no direct fallback')
      assert.equal(spec.env.GOSUMDB, undefined, 'GOSUMDB stays at its default (sum.golang.org, listed in the Network section)')
      assert.equal(spec.env.GOFLAGS, '-mod=mod')
    }
    const offline = adapter.build(ctx({ network: 'offline', lock: 'go.sum' }))
    assert.equal(offline.env.GOPROXY, 'off', `${adapter.id} offline build cannot fetch`)
  }
  assert.deepEqual(adapterFor('py->go').registries.map(r => r.host), ['proxy.golang.org', 'sum.golang.org'])
})

test('JavaScript to TypeScript runs the compiler the project installed through npm exec, offline, never downloaded', () => {
  const js = adapterFor('js->ts')
  const c = ctx({ targetRoot: 'web', lock: 'web/package-lock.json' })
  for (const [spec, extra] of [[js.build(c), ['--listFiles']], [js.lint(c)!, ['--strict']]] as const) {
    assert.deepEqual(spec.argv, ['npm', 'exec', '--offline', '--no', '--', 'tsc', '--noEmit', '--pretty', 'false', ...extra, '-p', 'tsconfig.json'])
    assert.equal(spec.cwd, join(WS, 'web'), 'from the target root, where node_modules/.bin holds tsc')
    assert.equal(spec.network, 'none')
    assert.equal(spec.env.npm_config_offline, 'true')
    assert.ok(inside(WS, spec.env.npm_config_cache!), 'the npm cache stays inside the workspace')
  }
  const probe = js.tools.find(t => t.name === 'tsc')!
  assert.deepEqual(probe.probe, ['npm', 'exec', '--offline', '--no', '--', 'tsc', '--version'])
  assert.equal(probe.cwd, 'target', 'the probe runs at the target root too')
})

test('network consent: offline first, fetch only when allowed and needed, park under offline only, fetches recorded', () => {
  const allowed: NetworkPolicy = { approved: true, choice: 'allow-listed', ecosystem: 'cargo', ready: true }
  const offlineOnly: NetworkPolicy = { ...allowed, choice: 'offline-only' }
  const noLock: NetworkPolicy = { ...allowed, ready: false }
  assert.deepEqual(firstBuild(allowed), { run: 'offline' })
  assert.deepEqual(firstBuild(noLock), { run: 'fetch' })
  assert.deepEqual(firstBuild({ ...noLock, choice: 'offline-only' }), { run: 'offline' })
  assert.ok(missingPackage('cargo', CARGO_OFFLINE))
  assert.equal(missingPackage('cargo', CARGO_ERROR), false)
  assert.deepEqual(afterOfflineFailure(allowed, CARGO_OFFLINE), { run: 'fetch' })
  assert.deepEqual(afterOfflineFailure(offlineOnly, CARGO_OFFLINE), { park: PARK_OFFLINE })
  assert.equal(afterOfflineFailure(allowed, CARGO_ERROR), null, 'an ordinary compile error is repaired, not fetched')
  assert.ok(missingPackage('npm', 'npm ERR! code ENOTCACHED'))
  assert.ok(missingPackage('go', 'go: module lookup disabled by GOPROXY=off'))
  assert.ok(missingPackage('pip', 'ERROR: No matching distribution found for requests'))
  const record = fetchRecord('cargo', ['C:\\tools\\cargo.exe', 'check', '--locked', '--manifest-path', 'my crate/Cargo.toml'], at(3))
  assert.deepEqual(record, { registry: 'index.crates.io', command: 'cargo.exe check --locked --manifest-path "my crate/Cargo.toml"', at: at(3) })
})

/** A simulated toolchain: build outputs in order, then success; equivalence and review verdicts in order. */
function simulated(adapter: PairAdapter, script: { builds: CommandOutput[]; equivalence?: boolean[]; review?: boolean[]; files?: string[] }) {
  const events: LedgerEvent[] = []
  const fetched: string[] = []
  const builds = [...script.builds]
  const eq = [...(script.equivalence ?? [true])]
  const rv = [...(script.review ?? [true])]
  const modes: string[] = []
  const translations: { attempt: number; round: number; escalated: boolean; diagnostics: number; mismatch: boolean }[] = []
  let minute = 0
  const workers: UnitWorkers = {
    capture: async () => ({ pairs: 40 }),
    translate: async (_unit, c) => { translations.push({ attempt: c.attempt, round: c.round, escalated: c.escalated, diagnostics: c.diagnostics.length, mismatch: c.mismatch !== null }) },
    build: async (_unit, mode) => {
      modes.push(mode)
      const spec = adapter.build(ctx({ network: mode, lock: 'Cargo.lock' }))
      assert.ok(spec.network === 'none' || spec.network === mode, `${adapter.id} build runs in the decided network mode`)
      return builds.shift() ?? { code: 0, stdout: adapter.id === 'cpp->rust' ? CARGO_OK : '', stderr: '' }
    },
    equivalence: async () => (eq.shift() ?? true) ? { ok: true, mismatch: null } : { ok: false, mismatch: { input: '217', expected: '-0.0', got: '0.0' } },
    review: async () => (rv.shift() ?? true) ? { ok: true, findings: [] } : { ok: false, findings: ['unwrap() where the source threw'] },
    record: async e => { events.push(e) },
    fetched: async (_unit, out) => { fetched.push(String(out.code)) },
    now: () => at(++minute),
    actor: role => `${role}-1`,
    ...(script.files !== undefined ? { targetFiles: () => script.files } : {}),
  }
  return { workers, events, fetched, modes, translations }
}
const policy: NetworkPolicy = { approved: true, choice: 'allow-listed', ecosystem: 'cargo', ready: true }

test('C++ to Rust on a simulated toolchain: compile error, repair, mismatch, retry, verified; the ledger replays the run', async () => {
  const adapter = adapterFor('cpp->rust')
  const sim = simulated(adapter, { builds: [{ code: 101, stdout: CARGO_ERROR, stderr: '' }, { code: 0, stdout: CARGO_OK, stderr: '' }], equivalence: [false, true] })
  const result = await driveUnit('geom::cross', startProgress(), adapter, policy, sim.workers)
  assert.equal(result.blocked, null)
  assert.equal(result.progress.state, 'verified')
  assert.deepEqual(sim.events.map(e => e.to), ['captured', 'translating', 'compiling', 'compiling', 'equivalence', 'failed', 'translating', 'compiling', 'equivalence', 'reviewing', 'verified'])
  assert.match(sim.events[3]!.note ?? '', /Repair round 2 of 6: mismatched types/u)
  assert.equal(sim.events[5]!.note, 'Not equivalent: input 217, expected -0.0, got 0.0')
  assert.ok(sim.translations.some(t => t.diagnostics === 2), 'the repair round got the structured diagnostics')
  assert.ok(sim.translations.some(t => t.mismatch), 'the retry got the mismatch')
  assert.deepEqual(sim.modes, ['offline', 'offline', 'offline'])
  const fold = foldLedger(['geom::cross'], sim.events.map(e => JSON.stringify(e)).join('\n'), at(0))
  assert.equal(fold.conflicts, 0)
  assert.equal(fold.units.get('geom::cross')!.state, 'verified')
})

test('a static check failure reads as one: three of them park the unit with a note that starts "Static checks failed" (N5)', async () => {
  const adapter = adapterFor('cpp->rust')
  const sim = simulated(adapter, { builds: [] })
  const finding = '2 unsafe blocks have no justification comment'
  sim.workers.equivalence = async () => ({ ok: false, mismatch: { input: STATIC_CHECKS_INPUT, expected: 'at most 0 unsafe blocks, each with a justification comment, and the mapping rules kept', got: finding } })
  const result = await driveUnit('geom::cross', startProgress(), adapter, policy, sim.workers)
  assert.equal(result.progress.state, 'parked')
  const failures = sim.events.filter(e => e.to === 'failed' || e.to === 'parked')
  assert.deepEqual(failures.map(e => e.to), ['failed', 'failed', 'parked'])
  assert.deepEqual(failures.map(e => e.note), [`Static checks failed: ${finding}`, `Static checks failed: ${finding}`, `Static checks failed: ${finding} (3 attempts)`])
  assert.ok(sim.events.every(e => !(e.note ?? '').includes('Not equivalent')), 'a static failure is never worded as an input mismatch')
  // a restart that replays the ledger counts both wordings into the equivalence budget
  assert.ok(failures.every(e => isEquivalenceFailure(e.note)))
  assert.deepEqual(['Not equivalent', 'Not equivalent: input 217, expected -0.0, got 0.0 (3 attempts)', 'Review: x', 'Did not compile', null].map(isEquivalenceFailure), [true, true, false, false, false])
  // every pair says what its counter reads, in words a prompt can quote
  assert.equal(STATIC_CHECKS_INPUT, 'the static checks')
  assert.equal(adapter.unsafeRule, RUST_UNSAFE_RULE)
  assert.match(adapter.unsafeRule, /\/\/ SAFETY: on the line directly above/u)
  assert.match(adapterFor('js->ts').unsafeRule, /\/\/ comment on the same line.+@ts-expect-error is justified by a reason after it on the same line/u)
  assert.match(adapterFor('py->go').unsafeRule, /the file has a comment that starts with \/\/ SAFETY:/u)
  // R3-9: the empty interfaces the "dynamic" rule counts toward the budget are named, with their justification form
  assert.match(adapterFor('py->go').unsafeRule, /so does every empty interface \(interface\{\} or any used as a type\).+an empty interface is justified by a \/\/ comment on the same line/u)
  assert.match(adapterFor('py->go').mappingDefaults.find(r => r.id === 'dynamic')!.check.description, /budget/u)
  for (const id of ADAPTER_IDS) assert.ok(adapterFor(id).unsafeRule.length > 20, `${id} states its rule`)
  // the rule is what the counter does
  assert.deepEqual(adapter.unsafeIn('// SAFETY: the index is checked above\nunsafe { a() }\n'), { blocks: 1, justified: 1 })
  assert.deepEqual(adapter.unsafeIn('unsafe { a() }\n// SAFETY: too late\n'), { blocks: 1, justified: 0 })
  assert.deepEqual(adapterFor('js->ts').unsafeIn('const a = b as any // the library has no types\nconst c = d as any\n// @ts-expect-error the overload is missing\n// @ts-expect-error\n'), { blocks: 4, justified: 2 })
  // R3-9 scanner half: any is counted on code only; the justification and @ts-expect-error are read from the whole line
  const tsUnsafe = adapterFor('js->ts').unsafeIn
  assert.deepEqual(tsUnsafe('// note: any value\n/* x: any */\n/* a\n   b as any\n*/\nconst n = 1\n'), { blocks: 0, justified: 0 })
  assert.deepEqual(tsUnsafe('const a = b as any /* why */\nconst c: any = d // the payload is untyped\r\nconst e = f as any // x: any\n'), { blocks: 3, justified: 2 })
  assert.deepEqual(tsUnsafe('const u = "http://x" as any\n'), { blocks: 1, justified: 0 })
  assert.equal(codeOf('a /* b\nc */ d // e\nhttp://x // y'), 'a     \n     d \nhttp://x ')
  assert.deepEqual(adapterFor('py->go').unsafeIn('// SAFETY: the slice outlives the pointer\np := unsafe.Pointer(&x)\n'), { blocks: 1, justified: 1 })
})

test('only tools a step runs are probed and listed; the harness kind names what exists (R3-15)', () => {
  for (const id of ADAPTER_IDS) {
    const adapter = adapterFor(id)
    for (const tool of adapter.tools) {
      assert.ok(['target', 'source', 'lint'].includes(tool.role), `${id} ${tool.name}: a role a step uses`)
      assert.ok(!['cbindgen', 'cargo-fuzz', 'llvm-cov', 'c8', 'coverage'].includes(tool.name), `${id} ${tool.name}`)
      assert.doesNotMatch(tool.hint, /^Optional:|Not used/u, `${id} ${tool.name}`)
    }
    assert.deepEqual(Object.keys(adapter.probe({})).sort(), ['lint', 'missing', 'ok', 'present', 'source', 'target'], `${id}: the report has no flag nothing reads`)
  }
  assert.deepEqual(adapterFor('cpp->rust').tools.map(t => t.name), ['cargo', 'rustc', 'cargo-clippy', 'g++', 'clang++', 'cl'])
  assert.deepEqual(adapterFor('js->ts').tools.map(t => t.name), ['node', 'npm', 'tsc'])
  assert.deepEqual(adapterFor('py->go').tools.map(t => t.name), ['go', 'python', 'python3', 'py'])
  assert.deepEqual(ADAPTER_IDS.map(id => [id, adapterFor(id).harness]), [['cpp->rust', 'golden'], ['js->ts', 'test-suite'], ['py->go', 'golden'], ['refactor:in-place', 'test-suite']])
})

test('test counts are read from every common runner summary, so a project never stops at the baseline with no result (R3-5)', () => {
  const read = (stdout: string, code = 0): { passed: number; failed: number } => parseTestCounts({ code, stdout, stderr: '' })
  // Mocha (spec reporter)
  assert.deepEqual(read('\n  slug\n    ✔ lowercases\n    ✔ trims\n\n\n  2 passing (9ms)\n\n'), { passed: 2, failed: 0 })
  assert.deepEqual(read('\n  slug\n    ✔ lowercases\n    1) keeps digits\n\n\n  1 passing (11ms)\n  1 failing\n\n  1) slug\n       keeps digits:\n', 1), { passed: 1, failed: 1 })
  // node --test, spec reporter (the default on a terminal and in recent versions)
  assert.deepEqual(read('✔ lowercases (0.6ms)\n✖ trims (1.2ms)\nℹ tests 3\nℹ suites 0\nℹ pass 2\nℹ fail 1\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\nℹ duration_ms 54.1\n', 1), { passed: 2, failed: 1 })
  // node --test, TAP reporter
  assert.deepEqual(read('TAP version 13\nok 1 - lowercases\n1..1\n# tests 1\n# suites 0\n# pass 1\n# fail 0\n# cancelled 0\n'), { passed: 1, failed: 0 })
  // tape: two spaces after "pass", and a fail line only when a test failed
  assert.deepEqual(read('TAP version 13\n# lowercases\nok 1 should be strictly equal\n# trims\nok 2 should be strictly equal\n\n1..2\n# tests 2\n# pass  2\n\n# ok\n'), { passed: 2, failed: 0 })
  assert.deepEqual(read('TAP version 13\n# trims\nnot ok 1 should be strictly equal\nok 2 should be truthy\n\n1..2\n# tests 2\n# pass  1\n# fail  1\n', 1), { passed: 1, failed: 1 })
  // AVA
  assert.deepEqual(read('\n  ✔ lowercases\n  ✔ trims\n  ─\n\n  2 tests passed\n'), { passed: 2, failed: 0 })
  assert.deepEqual(read('\n  ✔ lowercases\n  ✖ trims\n  ─\n\n  1 test failed\n  1 test passed\n', 1), { passed: 1, failed: 1 })
  assert.deepEqual(read('\n  ✖ trims\n  ─\n\n  1 test failed\n', 1), { passed: 0, failed: 1 })
  // Jasmine
  assert.deepEqual(read('Started\n...\n\n\n3 specs, 0 failures\nFinished in 0.012 seconds\n'), { passed: 3, failed: 0 })
  assert.deepEqual(read('Started\n..F\n\nFailures:\n1) slug keeps digits\n\n3 specs, 1 failure\nFinished in 0.014 seconds\n', 1), { passed: 2, failed: 1 })
  // the runners read before: Jest, Vitest, go test
  assert.deepEqual(read('Tests:       1 failed, 4 passed, 5 total\n', 1), { passed: 4, failed: 1 })
  assert.deepEqual(read(' Test Files  1 passed (1)\n      Tests  7 passed (7)\n'), { passed: 7, failed: 0 })
  assert.deepEqual(read('ok  \texample.com/geom\t0.412s\nFAIL\texample.com/cli\t0.101s\n', 1), { passed: 1, failed: 1 })
  // no summary line: no test result on a clean exit, one failure otherwise
  assert.deepEqual(read('done\n'), { passed: 0, failed: 0 })
  assert.deepEqual(read('boom\n', 1), { passed: 0, failed: 1 })
})

test('py->go never names a package or file Go would not build (R3-8)', () => {
  const go = adapterFor('py->go')
  const cases: [string, string, string][] = [
    ['main', 'mainpkg', 'mainpkg/mainpkg.go'],
    ['__init__', 'init__', 'init__/init__.go'],
    ['_helpers', 'helpers', 'helpers/helpers.go'],
    ['type', 'typepkg', 'typepkg/typepkg.go'],
    ['map', 'mappkg', 'mappkg/mappkg.go'],
    ['select', 'selectpkg', 'selectpkg/selectpkg.go'],
    ['init', 'initpkg', 'initpkg/initpkg.go'],
    ['testdata', 'testdatapkg', 'testdatapkg/testdatapkg.go'],
    ['vendor', 'vendorpkg', 'vendorpkg/vendorpkg.go'],
    ['io_windows', 'io_windows', 'io_windows/io_windows_go.go'],
    ['parser_test', 'parser_test', 'parser_test/parser_test_go.go'],
    ['mem_linux_amd64', 'mem_linux_amd64', 'mem_linux_amd64/mem_linux_amd64_go.go'],
    ['geom', 'geom', 'geom/geom.go'],
    ['windows', 'windows', 'windows/windows.go'],
    ['types', 'types', 'types/types.go'],
  ]
  for (const [module, pkgName, path] of cases) {
    assert.equal(goPackage(module), pkgName, module)
    assert.equal(go.targetPath(module, `py/${module}.py`), path, module)
    const edit = go.skeleton({ module, target: path, functions: [], types: [] })[0]!
    assert.equal(edit.path, path, `${module}: the skeleton writes the same file`)
    assert.ok(edit.text.includes(`\npackage ${pkgName}\n`), `${module}: the package clause`)
    assert.doesNotMatch(path, /(?:^|\/)[_.]/u, `${module}: no folder or file the go command ignores`)
    assert.doesNotMatch(path, /_test\.go$/u, `${module}: never a test file`)
  }
  assert.equal(goFile('geom'), 'geom')
  assert.equal(goFile('a_arm64'), 'a_arm64_go')
  assert.equal(goFile('a_js'), 'a_js_go')
  assert.equal(goFile('a_b'), 'a_b')
  for (const word of ['break', 'case', 'chan', 'const', 'continue', 'default', 'defer', 'else', 'fallthrough', 'for', 'func', 'go', 'goto', 'if', 'import', 'interface', 'map', 'package', 'range', 'return', 'select', 'struct', 'switch', 'type', 'var']) {
    assert.equal(goPackage(word), `${word}pkg`, `${word} is a Go keyword`)
  }
  // _helpers.py beside helpers.py: one package for two modules is found before anything is written
  assert.deepEqual(targetCollisions({ modules: [{ id: 'a', name: '_helpers', files: ['py/_helpers.py'] }, { id: 'b', name: 'helpers', files: ['py/helpers.py'] }] } as unknown as Parameters<typeof targetCollisions>[0], go), [{ target: 'helpers/helpers.go', modules: ['a', 'b'] }])
})

test('js->ts modules rule: export = for a file that assigns module.exports, and the TypeScript CommonJS forms are not hits (R3-10)', async () => {
  const adapter = adapterFor('js->ts')
  const rule = adapter.mappingDefaults.find(r => r.id === 'modules')!
  const hits = (text: string): number => (text.match(new RegExp(rule.check.pattern!, 'gu')) ?? []).length
  // the three forms of a CommonJS import
  assert.equal(hits('const slug = require("./slug")\n'), 1, 'a require call')
  assert.equal(hits('import slug = require("./slug")\n'), 0, 'the TypeScript import of a CommonJS module')
  assert.equal(hits('import slug from "./slug"\nimport { a } from "./a"\n'), 0, 'an ES import')
  assert.equal(hits('import  $lib2 =  require ("./lib")\n'), 0)
  assert.equal(hits('import slug = require("./slug")\nconst b = require("./b")\n'), 1, 'only the plain call')
  assert.equal(hits('const load = (name: string) => require(name)\n'), 1)
  // and of the export
  assert.equal(hits('module.exports = slug\n'), 1)
  assert.equal(hits('module.exports.slug = slug\n'), 1)
  assert.equal(hits('export = slug\n'), 0)
  assert.equal(hits('export default slug\n'), 0)
  // what the model reads: the design row and the prompt line the host builds from the same three fields
  assert.equal(rule.target, 'import and export; a file that assigns one value to module.exports uses `export = value` (never `export default`)')
  assert.equal(rule.check.description, 'no require() call and no module.exports; `import x = require(...)` and `export = value` are allowed')
  assert.equal(`- ${rule.source} becomes ${rule.target}: ${rule.check.description}`,
    '- require() and module.exports becomes import and export; a file that assigns one value to module.exports uses `export = value` (never `export default`): no require() call and no module.exports; `import x = require(...)` and `export = value` are allowed')
  const index = await buildIndex([{ path: 'src/a.js', text: 'module.exports = function a(x) { return x }\n' }], { treeSitter: null, typescript: null })
  const md = renderDesign(draftDesign({ id: 'c1', adapter, index, plan: buildPlan(index, adapter.planOptions), workspacePaths: ['src/a.js'], tier: null, toolchain: null, liveVerified: false }))
  const row = md.split('\n').find(l => l.startsWith('| modules |'))!
  assert.ok(row.includes('uses `export = value` (never `export default`)') && row.includes('`import x = require(...)` and `export = value` are allowed'), row)
  // a pattern with "|" stays inside its table cell
  assert.ok(row.includes('\\brequire\\(\\|module\\.exports'), row)
  assert.equal(row.split(/(?<!\\)\|/u).length, 6, 'four cells')
  // R3-9: only the rule about comments is searched in comments
  assert.deepEqual(adapter.mappingDefaults.filter(r => r.check.inComments === true).map(r => r.id), ['ignore'])
  for (const id of ADAPTER_IDS) for (const r of adapterFor(id).mappingDefaults) if (id !== 'js->ts') assert.notEqual(r.check.inComments, true, `${id} ${r.id}`)
})

test('a failed carried suite reads as one: "Carried tests failed", never an input mismatch (R3-11)', async () => {
  const adapter = adapterFor('cpp->rust')
  const sim = simulated(adapter, { builds: [] })
  sim.workers.equivalence = async () => ({ ok: false, mismatch: { input: SUITE_INPUT, expected: 'every test passing', got: '2 of 7 tests failing' } })
  const result = await driveUnit('src/slug.js', startProgress(), adapter, policy, sim.workers)
  assert.equal(result.progress.state, 'parked')
  const failures = sim.events.filter(e => e.to === 'failed' || e.to === 'parked')
  assert.deepEqual(failures.map(e => e.note), ['Carried tests failed: 2 of 7 tests failing', 'Carried tests failed: 2 of 7 tests failing', 'Carried tests failed: 2 of 7 tests failing (3 attempts)'])
  assert.ok(sim.events.every(e => !(e.note ?? '').includes('input the carried test suite')))
  assert.ok(failures.every(e => isEquivalenceFailure(e.note)), 'a restart counts them into the equivalence budget')
  assert.equal(SUITE_INPUT, 'the carried test suite')
})

test('the compiler of a harness entry never prints into the compared output (N6)', () => {
  for (const compiler of ['g++', 'clang++', 'cl']) {
    const entries = cppRustHarnessExample({ compiler, sourceFiles: ['cpp/geom.cpp'], includeDirs: ['cpp'], crateRoot: 'rust', targetFile: 'rust/src/geom.rs', cxxDriver: 'int main() { return 0; }\n', rustDriver: 'fn main() {}\n' })
    for (const [role, text] of Object.entries(entries)) {
      assert.ok(text.includes("const quiet = { stdio: ['ignore', 2, 'inherit'] }"), `${compiler} ${role}: compiler messages go to the error output`)
      assert.ok(!text.includes("['ignore', 'inherit', 'inherit']"), `${compiler} ${role}: no compiler writes to the compared output`)
      assert.ok(!text.includes('pipe') && !text.includes('input:'), `${compiler} ${role}: no child gets a pipe`)
      assert.ok(text.includes("execFileSync(bin, [], { stdio: [fd, 'inherit', 'inherit'] })"), `${compiler} ${role}: only the driver prints to the output`)
    }
    assert.ok(entries.source.includes(`execFileSync(${JSON.stringify(compiler)}, [`) && /\], quiet\)\n/u.test(entries.source))
    assert.ok(entries.target.includes("execFileSync('cargo', ['build', '--offline', '--quiet'") && /\], quiet\)\n/u.test(entries.target))
  }
  const sentence = 'with stdio ["ignore", 2, "inherit"]'
  const tail = 'so its messages go to the error output and only the driver prints to the output that is compared'
  const rust = cppRustHarnessRecipe({ harness: 'h/u1', targets: ['rust/src/geom.rs'], compiler: 'cl' }).join('\n')
  const go = pyGoHarnessRecipe({ harness: 'h/u1', targets: ['go/geom/geom.go'] }).join('\n')
  for (const text of [rust, go]) {
    assert.ok(text.includes(sentence) && text.includes(tail))
    assert.ok(!text.includes("['ignore', 'inherit', 'inherit']") && !text.includes('with inherited stdout and stderr and no stdin'))
  }
})

test('the compile budget: six repair rounds, one escalation, then park with the reason', async () => {
  const adapter = adapterFor('cpp->rust')
  const failing = Array.from({ length: 20 }, () => ({ code: 101, stdout: CARGO_ERROR, stderr: '' }))
  const sim = simulated(adapter, { builds: failing })
  const result = await driveUnit('geom::bad', startProgress(), adapter, policy, sim.workers)
  assert.equal(result.progress.state, 'parked')
  const builds = sim.modes.length
  assert.equal(builds, DEFAULT_BUDGET.repairRounds * 2, 'six rounds, an escalation, six more rounds')
  assert.ok(sim.translations.some(t => t.escalated))
  // H3-11: the note says what happens (the same model tries afresh) and keeps its leading word, which the host counts by
  const escalations = sim.events.filter(e => (e.note ?? '').startsWith('Escalated'))
  assert.deepEqual(escalations.map(e => e.note), ['Escalated: a fresh attempt after the repair rounds ran out'])
  assert.ok(!sim.events.some(e => /stronger model/u.test(e.note ?? '')), 'no note promises a model the engine does not start')
  assert.match(sim.events.at(-1)!.note ?? '', /Did not compile after 6 repair rounds and an escalation/u)
})

test('offline only: a missing package parks the unit; allowed: the fetch runs and is recorded', async () => {
  const adapter = adapterFor('cpp->rust')
  const parked = simulated(adapter, { builds: [{ code: 101, stdout: '', stderr: CARGO_OFFLINE }] })
  const r1 = await driveUnit('io::read', startProgress(), adapter, { ...policy, choice: 'offline-only' }, parked.workers)
  assert.equal(r1.progress.state, 'parked')
  assert.equal(parked.events.at(-1)!.note, PARK_OFFLINE)
  assert.deepEqual(parked.fetched, [])
  const fetching = simulated(adapter, { builds: [{ code: 101, stdout: '', stderr: CARGO_OFFLINE }, { code: 0, stdout: CARGO_OK, stderr: '' }] })
  const r2 = await driveUnit('io::read', startProgress(), adapter, policy, fetching.workers)
  assert.equal(r2.progress.state, 'verified')
  assert.deepEqual(fetching.modes, ['offline', 'fetch'])
  assert.deepEqual(fetching.fetched, ['0'])
  const blocked = simulated(adapter, { builds: [] })
  const r3 = await driveUnit('io::read', startProgress(), adapter, { ...policy, approved: false }, blocked.workers)
  assert.equal(r3.blocked, BLOCKED_BEFORE_APPROVAL)
  assert.equal(r3.progress.state, 'compiling', 'translated, then stopped before the build')
  assert.deepEqual(blocked.modes, [])
})

test('a package that cannot be fetched parks the unit at once: no repair rounds, no escalation', async () => {
  const adapter = adapterFor('cpp->rust')
  const noLock: NetworkPolicy = { ...policy, ready: false }
  const first = simulated(adapter, { builds: [{ code: 101, stdout: '', stderr: CARGO_OFFLINE }] })
  const r1 = await driveUnit('io::read', startProgress(), adapter, noLock, first.workers)
  assert.equal(r1.progress.state, 'parked')
  assert.equal(first.events.at(-1)!.note, PARK_FETCH_FAILED)
  assert.deepEqual(first.modes, ['fetch'], 'one build, in fetch mode')
  assert.equal(first.translations.length, 1, 'the translator was not asked to repair a missing package')
  assert.ok(!first.translations.some(t => t.escalated))
  assert.deepEqual(first.fetched, ['101'], 'the fetch that ran is still recorded')
  // offline first, then a fetch that still misses the package
  const retry = simulated(adapter, { builds: [{ code: 101, stdout: '', stderr: CARGO_OFFLINE }, { code: 101, stdout: '', stderr: CARGO_OFFLINE }] })
  const r2 = await driveUnit('io::read', startProgress(), adapter, policy, retry.workers)
  assert.equal(r2.progress.state, 'parked')
  assert.equal(retry.events.at(-1)!.note, PARK_FETCH_FAILED)
  assert.deepEqual(retry.modes, ['offline', 'fetch'])
  assert.equal(retry.translations.length, 1)
})

test('compile diagnostics are cleared once a build succeeds: a retry after a mismatch or a rejection does not see them', async () => {
  const rust = adapterFor('cpp->rust')
  const s1 = simulated(rust, { builds: [{ code: 101, stdout: CARGO_ERROR, stderr: '' }, { code: 0, stdout: CARGO_OK, stderr: '' }], equivalence: [false, true] })
  assert.equal((await driveUnit('geom::cross', startProgress(), rust, policy, s1.workers)).progress.state, 'verified')
  assert.deepEqual(s1.translations.map(t => t.diagnostics), [0, 2, 0], 'first translation, the repair round with two diagnostics, the retry with none')
  assert.equal(s1.translations.at(-1)!.mismatch, true)
  const go = adapterFor('py->go')
  const s2 = simulated(go, { builds: [{ code: 1, stdout: '', stderr: GO_ERROR }], review: [false, true] })
  assert.equal((await driveUnit('geom::mid', startProgress(), go, { ...policy, ecosystem: 'go' }, s2.workers)).progress.state, 'verified')
  assert.deepEqual(s2.translations.map(t => t.diagnostics), [0, 1, 0], 'the retry after the review rejection carries no stale compile errors')
})

test('JavaScript to TypeScript, Python to Go and in-place refactor on simulated toolchains', async () => {
  const js = adapterFor('js->ts')
  const s1 = simulated(js, { builds: [{ code: 2, stdout: TSC_ERROR, stderr: '' }] })
  assert.equal((await driveUnit('cart::total', startProgress(), js, { ...policy, ecosystem: 'npm' }, s1.workers)).progress.state, 'verified')
  assert.ok(s1.events.some(e => /TS|not assignable/u.test(e.note ?? '')))
  const go = adapterFor('py->go')
  const s2 = simulated(go, { builds: [{ code: 1, stdout: '', stderr: GO_ERROR }], review: [false, true] })
  assert.equal((await driveUnit('geom::mid', startProgress(), go, { ...policy, ecosystem: 'go' }, s2.workers)).progress.state, 'verified')
  assert.ok(s2.events.some(e => e.from === 'reviewing' && e.to === 'translating'))
  const refactor = adapterFor('refactor:in-place', ['package.json'])
  assert.equal(detectProject(['package.json', 'src/a.js']), 'npm')
  assert.deepEqual(refactor.build(ctx({ targetRoot: '' })).argv.slice(0, 3), ['npm', 'run', 'build'])
  const s3 = simulated(refactor, { builds: [], equivalence: [false, false, false] })
  const r = await driveUnit('a::f', startProgress(), refactor, { ...policy, ecosystem: 'npm' }, s3.workers)
  assert.equal(r.progress.state, 'parked', 'three equivalence failures park the unit')
  assert.match(s3.events.at(-1)!.note ?? '', /3 attempts/u)
})

test('the reducer refuses moves the ledger does not allow and restart picks up from the durable state', () => {
  const p = startProgress('captured')
  const s = step(p, { kind: 'build', ok: true, diagnostics: [] })
  assert.equal(s.transition, null, 'a build outcome means nothing to a captured unit')
  const fold = foldLedger(['u'], '', at(0))
  for (const to of ['captured', 'translating', 'compiling'] as const) assert.ok(applyEvent(fold, { ts: at(1), unit: 'u', from: fold.units.get('u')!.state, to, actor: 'x', attempt: 1, note: null, evidenceRef: null }))
  assert.equal(step(startProgress('parked'), { kind: 'translate-started' }).transition?.to, 'translating', 'a parked unit can be retried by a person')
})

test('liveVerified comes from the build evidence; the label names the pair, in the words of F.5', () => {
  for (const id of ADAPTER_IDS) assert.equal(liveVerified(id), false, `${id} is not live-verified until the build evidence says so`)
  const evidence = parseAdapterEvidence('{"v":1,"adapters":{"js->ts":{"liveVerified":true,"scenario":"L6","at":"2026-11-20T10:00:00Z"},"cpp->rust":{"liveVerified":"yes"}}}')
  assert.equal(liveVerified('js->ts', evidence), true)
  assert.equal(liveVerified('cpp->rust', evidence), false, 'only a literal true counts')
  assert.deepEqual(parseAdapterEvidence('not json'), { v: 1, adapters: {} })
  assert.equal(liveVerifiedLabel('cpp->rust'), 'C++ to Rust full loop not live-verified')
  assert.equal(liveVerifiedLabel('js->ts', evidence), 'JavaScript to TypeScript verified live')
  assert.equal(liveVerifiedLabel('cpp->rust', evidence), 'C++ to Rust full loop not live-verified')
  assert.equal(liveLabel('cpp->rust', true), 'C++ to Rust verified live')
  assert.equal(liveLabel('py->go', false), 'Python to Go full loop not live-verified')
  assert.equal(liveLabel('refactor:in-place', false), 'In-place refactor full loop not live-verified')
  for (const id of ADAPTER_IDS) {
    const adapter = adapterFor(id)
    assert.equal(liveLabelForPair(adapter.label, false), liveLabel(id, false), `${id}: the block pair gives the same words`)
    assert.equal(liveLabelForPair(adapter.label, true), liveLabel(id, true))
  }
  assert.equal(liveLabelForPair({ from: 'Kotlin', to: 'Swift' }, false), 'Kotlin to Swift full loop not live-verified')
  assert.equal(adapterForPair({ from: 'C++', to: 'Rust' })?.id, 'cpp->rust')
  assert.equal(adapterForPair({ from: 'javascript', to: 'ts' })?.id, 'js->ts')
  assert.equal(adapterForPair({ from: 'Spanish', to: 'French' }), null)
  assert.ok(pairTable().some(p => p.id === 'py->go' && p.source.includes('python')))
})

test('the design carries the Network section with every registry host, the offline choice and the inventory counts', async () => {
  const files = [{ path: 'src/a.js', text: 'export function a(x) { return b(x) }\nfunction b(x) { return x }\n' }]
  const index = await buildIndex(files, { treeSitter: null, typescript: null })
  const plan = buildPlan(index)
  for (const id of ['cpp->rust', 'js->ts', 'py->go'] as const) {
    const adapter = adapterFor(id)
    const design = draftDesign({ id: 'c1', adapter, index, plan, workspacePaths: ['Cargo.lock', 'package-lock.json'], tier: { tier: 4, label: 'Outline (approximate)' }, toolchain: null, liveVerified: false })
    const md = renderDesign(design)
    assert.match(md, /^## Network$/mu)
    // H3-7, N12: the design promises no bridge code, since nothing writes one; for js->ts the original file simply keeps working
    assert.ok(md.includes(id === 'js->ts'
      ? '## Bridge\n\nA unit that cannot be proven is parked and listed with its reason; its file stays JavaScript and keeps working beside the translated files.\n'
      : `## Bridge\n\nUnits that cannot be proven are parked and listed with their reason; they are not translated. Cortex writes no bridge code (${adapter.bridge}): a person or the integrator adds it where the target must call the original.\n`), `${id} bridge section`)
    assert.ok(!md.includes('Cortex writes no bridge code (Stays JavaScript)'))
    // N7: the design promises only what the engine does
    assert.ok(md.includes('- Unsafe budget: 0 per unit. Every unsafe block needs a justification comment; a unit over the budget is not verified.\n'), `${id} unsafe budget line`)
    assert.ok(md.includes('- Source coverage is not measured in this version; the pane shows it as not measured.\n'), `${id} coverage line`)
    assert.doesNotMatch(md, /accepted in review|coverage target|% of each unit/u)
    assert.deepEqual(design.collisions, [], `${id}: no two modules share a target file`)
    assert.equal(collisionProblem(design), null)
    assert.ok(!md.includes('## Target files that collide'))
    assert.doesNotMatch(md, /behind a bridge/u)
    for (const r of adapter.registries) assert.ok(md.includes(`\`${r.host}\``), `${id} lists ${r.host}`)
    assert.match(md, /Nothing that can download runs before you approve this design/u)
    assert.match(md, /Sources the project declares for itself \(.+\) are fetched from their own hosts/u, `${id}: the host list is not stated more strongly than the flags enforce`)
    assert.ok(md.includes(`## Verification status\n\n${liveLabel(id, false)}.`), `${id}: the per-pair label`)
    assert.equal(design.thresholds.floor, id === 'js->ts' ? 'tests-only' : 'differential')
    if (id === 'js->ts') {
      assert.deepEqual(design.scaffold?.map(f => f.path), ['tsconfig.json'], 'a project with no tsconfig.json gets one, listed before approval')
      assert.match(md, /^## Files added before the first build$/mu)
      assert.ok(md.includes('- `tsconfig.json`: '))
      const withConfig = draftDesign({ id: 'c1', adapter, index, plan, workspacePaths: ['package-lock.json', 'tsconfig.json'], tier: null, toolchain: null, liveVerified: true })
      assert.deepEqual(withConfig.scaffold, [], 'an existing tsconfig.json is never replaced')
      assert.ok(!renderDesign(withConfig).includes('## Files added before the first build'))
      assert.ok(renderDesign(withConfig).includes('JavaScript to TypeScript verified live.'))
    } else if (id === 'cpp->rust') {
      // R3-8: a fresh target gets its crate, listed before approval; the lock file alone is no manifest
      assert.deepEqual(design.scaffold?.map(f => f.path), ['Cargo.toml', 'src/lib.rs', 'src/a.rs'])
      assert.match(md, /^## Files added before the first build$/mu)
      assert.ok(md.includes('- `Cargo.toml`: ') && md.includes('- `src/lib.rs`: '))
    } else {
      assert.deepEqual(design.scaffold?.map(f => f.path), ['go.mod'], 'a fresh Go target gets its go.mod, listed before approval')
      assert.ok(md.includes('- `go.mod`: '))
    }
    assert.ok(!/claude|anthropic|openai|gpt|copilot|cursor/iu.test(md), 'no model-maker or product names in the design text')
    const offline = networkSection({ ...design, network: { ...design.network, choice: 'offline-only' } }).join('\n')
    assert.match(offline, /offline only/u)
    assert.match(offline, /Needs a package that is not available offline/u)
  }
  const sites = changeSites(index, files, /return b/u)
  assert.deepEqual(sites.map(s => s.split(':').at(-1)), ['a'])
})

test('js->ts builds judge a unit on its own files: another unit error moves on, its own error repairs, a file-less error fails', async () => {
  const js = adapterFor('js->ts')
  const npmPolicy: NetworkPolicy = { ...policy, ecosystem: 'npm' }
  const OTHER = "src/page.ts(3,7): error TS2304: Cannot find name 'render'.\n"
  const OWN = "src/cart.ts(12,5): error TS2322: Type 'string' is not assignable to type 'number'.\n"
  const CONFIG = "error TS5083: Cannot read file 'tsconfig.json'.\n"
  // (a) exit 2 with an error only in another unit file: no repair round, straight to equivalence
  const a = simulated(js, { builds: [{ code: 2, stdout: OTHER, stderr: '' }], files: ['src/cart.ts'] })
  assert.equal((await driveUnit('cart::cart.ts', startProgress(), js, npmPolicy, a.workers)).progress.state, 'verified')
  assert.deepEqual(a.events.map(e => e.to), ['captured', 'translating', 'compiling', 'equivalence', 'reviewing', 'verified'])
  assert.equal(a.translations.length, 1, 'no repair round for an error the unit cannot fix')
  assert.equal(a.modes.length, 1)
  // (b) the unit own error still repairs, and the translator sees only its own diagnostics
  const b = simulated(js, { builds: [{ code: 2, stdout: OTHER + OWN, stderr: '' }], files: ['src/cart.ts'] })
  assert.equal((await driveUnit('cart::cart.ts', startProgress(), js, npmPolicy, b.workers)).progress.state, 'verified')
  assert.match(b.events[3]!.note ?? '', /Repair round 2 of 6: Type .string. is not assignable/u)
  assert.equal(b.events[3]!.to, 'compiling')
  assert.deepEqual(b.translations.map(t => t.diagnostics), [0, 1], 'the repair round carries the one own error, not the other unit error')
  // (c) an error naming no file (configuration) still fails
  const c = simulated(js, { builds: [{ code: 1, stdout: CONFIG, stderr: '' }], files: ['src/cart.ts'] })
  assert.equal((await driveUnit('cart::cart.ts', startProgress(), js, npmPolicy, c.workers)).progress.state, 'verified')
  assert.match(c.events[3]!.note ?? '', /Repair round 2 of 6: Cannot read file .tsconfig\.json./u)
  // without the unit files every error counts (older hosts and one-shot checks)
  const d = simulated(js, { builds: [{ code: 2, stdout: OTHER, stderr: '' }] })
  await driveUnit('cart::cart.ts', startProgress(), js, npmPolicy, d.workers)
  assert.equal(d.translations.length, 2, 'without files the other unit error is repaired as before')
  // the verdict itself
  const own = ['src/cart.ts']
  assert.deepEqual(judgeBuild(js, { code: 2, stdout: OTHER, stderr: '' }, own), { ok: true, diagnostics: [] })
  assert.equal(judgeBuild(js, { code: 0, stdout: '', stderr: '' }, own).ok, true)
  assert.equal(judgeBuild(js, { code: 2, stdout: OWN, stderr: '' }, own).ok, false)
  assert.equal(judgeBuild(js, { code: 2, stdout: OTHER.replace('src/page.ts', 'src/Cart.ts'), stderr: '' }, own).ok, false, 'a case-only difference counts as the unit own file')
  assert.equal(judgeBuild(js, { code: 2, stdout: OTHER.replace('src/page.ts', './src/cart.ts'), stderr: '' }, own).ok, false)
  assert.equal(judgeBuild(js, { code: 2, stdout: OTHER.replace('src/page.ts', 'C:\\ws\\src\\cart.ts'), stderr: '' }, own).ok, false, 'an absolute name matches by its tail')
  const missing = judgeBuild(js, { code: 1, stdout: '', stderr: 'npm error could not determine executable to run\n' }, own)
  assert.equal(missing.ok, false, 'an exit with nothing parsed (no compiler) fails')
  assert.equal(missing.diagnostics[0]?.message, 'npm error could not determine executable to run')
  assert.equal(judgeBuild(js, { code: null, stdout: OTHER, stderr: '', timedOut: true }, own).ok, false, 'a timeout fails')
  assert.equal(judgeBuild(js, { code: 2, stdout: OTHER, stderr: '' }).ok, false, 'no files: every error counts')
  // the other pairs keep the plain rule
  assert.equal(judgeBuild(adapterFor('cpp->rust'), { code: 101, stdout: CARGO_ERROR, stderr: '' }, ['src/other.rs']).ok, false)
})

test('js->ts maps type-only imports and re-exports to import type and export type, and the design shows the rule', async () => {
  const js = adapterFor('js->ts')
  const rule = js.mappingDefaults.find(r => r.id === 'type-imports')
  assert.ok(rule !== undefined, 'the rule is a default of the pair')
  assert.equal(rule.check.kind, 'review')
  assert.match(rule.target, /`import type`/u)
  assert.match(rule.target, /`export type \{ T \}`/u)
  const files = [{ path: 'src/a.js', text: 'export function a(x) { return x }\n' }]
  const index = await buildIndex(files, { treeSitter: null, typescript: null })
  const md = renderDesign(draftDesign({ id: 'c1', adapter: js, index, plan: buildPlan(index, js.planOptions), workspacePaths: ['package-lock.json'], tier: null, toolchain: null, liveVerified: false }))
  assert.ok(md.includes('| type-imports | imports and re-exports of types | `import type` and `export type { T }`'), 'the mapping table of the design lists it')
})

test('cpp->rust scaffold (R3-8): a fresh target gets Cargo.toml, src/lib.rs with one mod line per planned module, and a file per module', () => {
  const rust = adapterFor('cpp->rust')
  const sources = ['cpp/geom.cpp', 'cpp/geom.h', 'cpp/Vec-2.cpp', 'cpp/util.hpp', 'cpp/type.cpp', 'cpp/lib.cpp', 'cpp/3d.cpp']
  const modules = [
    { name: 'geom', files: ['cpp/geom.cpp', 'cpp/geom.h'] }, { name: 'Vec-2', files: ['cpp/Vec-2.cpp'] }, { name: 'util', files: ['cpp/util.hpp'] },
    { name: 'type', files: ['cpp/type.cpp'] }, { name: 'lib', files: ['cpp/lib.cpp'] }, { name: '3d', files: ['cpp/3d.cpp'] },
  ]
  const files = rust.scaffold!({ targetRoot: 'rust', sourceFiles: sources, existing: sources, modules })
  assert.deepEqual(files.map(f => f.path), ['Cargo.toml', 'src/lib.rs', 'src/_3d.rs', 'src/geom.rs', 'src/lib_.rs', 'src/type_.rs', 'src/util.rs', 'src/vec_2.rs'])
  const manifest = files[0]!.text
  assert.match(manifest, /^\[package\]\nname = "rust"\nversion = "0\.1\.0"\nedition = "2021"\n/u)
  assert.match(manifest, /\n\[lib\]\npath = "src\/lib\.rs"\n/u)
  assert.match(manifest, /\n\[dependencies\]\n$/u, 'no dependencies, so the first build needs no download')
  assert.ok(!manifest.includes('[workspace]'))
  assert.equal(files[1]!.text, '//! Crate root: one module per translated source module.\n\npub mod _3d;\npub mod geom;\npub mod lib_;\npub mod type_;\npub mod util;\npub mod vec_2;\n')
  // every mod line resolves: the module files are exactly the adapter target paths, and only they are placeholders
  for (const m of modules) assert.ok(files.some(f => f.path === rust.targetPath(m.name, m.files[0]!) && f.placeholder === true), `${m.name} has its file`)
  assert.deepEqual(files.filter(f => f.placeholder !== true).map(f => f.path), ['Cargo.toml', 'src/lib.rs'])
  assert.ok(files.every(f => f.why.length > 20 && !f.path.startsWith('/') && !f.path.includes('..')))
  // a keyword or a name Cargo gives a meaning to never becomes a module name; the skeleton writes the same file
  assert.equal(rustModuleFile('Match'), 'match_')
  assert.equal(rustModuleFile('main'), 'main_')
  assert.equal(rust.skeleton({ module: 'type', target: 'src/type_.rs', functions: [], types: [] })[0]!.path, 'src/type_.rs')
  // older hosts pass no modules: the source file stems give the same files
  assert.deepEqual(cppRustScaffold({ targetRoot: 'rust', sourceFiles: sources, existing: sources }).map(f => f.path), files.map(f => f.path))
  // a lone header with a dot in its name: one extension comes off, so the stand-in is the file its unit writes
  const dotted = cppRustScaffold({ targetRoot: 'rust', sourceFiles: ['cpp/vec.math.h'], existing: [] })
  assert.deepEqual(dotted.map(f => f.path), ['Cargo.toml', 'src/lib.rs', 'src/vec_math.rs'])
  assert.equal(rust.targetPath('vec.math', 'cpp/vec.math.h'), 'src/vec_math.rs')
  assert.ok(dotted[1]!.text.includes('pub mod vec_math;') && dotted[2]!.placeholder === true)
  // nothing the project has is replaced
  const have = [...sources, 'rust/Cargo.toml', 'rust/src/lib.rs', 'rust/src/geom.rs']
  assert.deepEqual(cppRustScaffold({ targetRoot: 'rust', sourceFiles: sources, existing: have, modules }).map(f => f.path), ['src/_3d.rs', 'src/lib_.rs', 'src/type_.rs', 'src/util.rs', 'src/vec_2.rs'])
  assert.deepEqual(cppRustScaffold({ targetRoot: 'rust', sourceFiles: sources, existing: [...sources, 'rust/Cargo.toml'], modules }).map(f => f.path).slice(0, 2), ['src/lib.rs', 'src/_3d.rs'])
  // the package name: the target folder, else the workspace folder, always a name Cargo accepts
  const nameOf = (input: Parameters<typeof cppRustScaffold>[0]): string => /name = "([^"]+)"/u.exec(cppRustScaffold(input)[0]!.text)![1]!
  assert.equal(nameOf({ targetRoot: 'out/My Crate', sourceFiles: [], existing: [] }), 'my_crate')
  assert.equal(nameOf({ targetRoot: '.', sourceFiles: [], existing: [], name: 'Geo Lib' }), 'geo_lib')
  assert.equal(nameOf({ targetRoot: '.', sourceFiles: [], existing: [] }), 'translated')
  assert.equal(nameOf({ targetRoot: '2d', sourceFiles: [], existing: [] }), 'crate_2d')
  assert.equal(nameOf({ targetRoot: 'test', sourceFiles: [], existing: [] }), 'test_rs')
  // a manifest above the target root: the new crate is its own workspace, not a stray member
  assert.match(cppRustScaffold({ targetRoot: 'tools/rust', sourceFiles: [], existing: ['Cargo.toml'] })[0]!.text, /\n\[workspace\]\n$/u)
  assert.ok(!cppRustScaffold({ targetRoot: 'tools/rust', sourceFiles: [], existing: ['other/Cargo.toml'] })[0]!.text.includes('[workspace]'))
  // the build names the manifest the scaffold writes
  const argv = rust.build(ctx({ targetRoot: 'rust' })).argv
  assert.equal(argv[argv.indexOf('--manifest-path') + 1], join('rust', 'Cargo.toml'))
})

test('two source modules with one file stem get two target files (N2)', async () => {
  const rust = adapterFor('cpp->rust')
  const go = adapterFor('py->go')
  // the names the plan gives: the stem, and the whole path when two modules share a stem
  assert.equal(rustModuleFile('net/util'), 'net_util')
  assert.equal(rustModuleFile('io/util'), 'io_util')
  assert.equal(rustModuleFile('cpp/Net-2/util'), 'cpp_net_2_util')
  assert.equal(rustModuleFile('./a/type'), 'a_type')
  assert.equal(goPackage('net/util'), 'netutil')
  assert.equal(goPackage('io/util'), 'ioutil')
  assert.equal(goPackage('a/__init__'), 'a__init__')
  assert.equal(goPackage('geom'), 'geom')
  assert.equal(goPackage('3d'), 'p3d', 'a Go package name never starts with a digit')
  assert.equal(goPackage('---'), 'campaign')

  const cpp = ['cpp/net/util.cpp', 'cpp/io/util.cpp', 'cpp/geom.cpp'].map((path, i) => ({ path, text: `int f${i}(int x) { return x; }\n` }))
  const index = await buildIndex(cpp, { treeSitter: null, typescript: null })
  const plan = buildPlan(index)
  assert.deepEqual(plan.modules.map(m => m.name).sort(), ['cpp/io/util', 'cpp/net/util', 'geom'], 'shared stems are named by their path')
  assert.deepEqual(targetCollisions(plan, rust), [])
  const modules = plan.modules.map(m => ({ name: m.name, files: m.files }))
  const files = rust.scaffold!({ targetRoot: 'rust', sourceFiles: cpp.map(f => f.path), existing: cpp.map(f => f.path), modules })
  assert.deepEqual(files.filter(f => f.placeholder === true).map(f => f.path), ['src/cpp_io_util.rs', 'src/cpp_net_util.rs', 'src/geom.rs'], 'one stand-in per module')
  const root = files.find(f => f.path === 'src/lib.rs')!.text
  assert.deepEqual(root.split('\n').filter(l => l.startsWith('pub mod ')), ['pub mod cpp_io_util;', 'pub mod cpp_net_util;', 'pub mod geom;'], 'one mod line per module')
  for (const m of plan.modules) {
    const target = rust.targetPath(m.name, m.files[0]!)
    assert.ok(files.some(f => f.path === target && f.placeholder === true), `${m.name} has its own file`)
    assert.equal(rust.skeleton({ module: m.name, target, functions: [], types: [] })[0]!.path, target, 'the skeleton writes the same file')
  }
  const design = draftDesign({ id: 'c1', adapter: rust, index, plan, workspacePaths: cpp.map(f => f.path), tier: null, toolchain: null, liveVerified: false, targetRoot: 'rust' })
  assert.deepEqual(design.layout.map(l => l.target).sort(), ['rust/src/cpp_io_util.rs', 'rust/src/cpp_net_util.rs', 'rust/src/geom.rs'], 'three target files in the layout, workspace-relative (R3-6)')
  assert.ok(renderDesign(design).includes(' | rust/src/geom.rs |\n'))
  const inPlace = draftDesign({ id: 'c1', adapter: rust, index, plan, workspacePaths: cpp.map(f => f.path), tier: null, toolchain: null, liveVerified: false })
  assert.ok(inPlace.layout.every(l => l.target.startsWith('src/')), 'no prefix when the target root is the workspace')
  assert.ok(draftDesign({ id: 'c1', adapter: rust, index, plan, workspacePaths: [], tier: null, toolchain: null, liveVerified: false, targetRoot: '.\\out\\rust\\' }).layout.every(l => l.target.startsWith('out/rust/src/')))
  assert.deepEqual(design.collisions, [])

  // Go: two packages, and every __init__.py its own
  const py = ['py/net/util.py', 'py/io/util.py', 'py/a/__init__.py', 'py/b/__init__.py'].map((path, i) => ({ path, text: `def f${i}(x):\n    return x\n` }))
  const pyIndex = await buildIndex(py, { treeSitter: null, typescript: null })
  const pyPlan = buildPlan(pyIndex)
  const targets = pyPlan.modules.map(m => go.targetPath(m.name, m.files[0]!)).sort()
  assert.deepEqual(targets, ['pya__init__/pya__init__.go', 'pyb__init__/pyb__init__.go', 'pyioutil/pyioutil.go', 'pynetutil/pynetutil.go'])
  assert.deepEqual(targetCollisions(pyPlan, go), [])
  for (const m of pyPlan.modules) {
    const edit = go.skeleton({ module: m.name, target: go.targetPath(m.name, m.files[0]!), functions: [], types: [] })[0]!
    assert.equal(edit.path, go.targetPath(m.name, m.files[0]!))
    assert.ok(edit.text.includes(`package ${goPackage(m.name)}\n`))
  }

  // names that still clean to one target are found before anything is written, and the design says so
  const clash = ['cpp/a-b.cpp', 'cpp/a_b.cpp', 'cpp/ok.cpp'].map((path, i) => ({ path, text: `int g${i}(int x) { return x; }\n` }))
  const clashIndex = await buildIndex(clash, { treeSitter: null, typescript: null })
  const clashPlan = buildPlan(clashIndex)
  assert.deepEqual(targetCollisions(clashPlan, rust), [{ target: 'src/a_b.rs', modules: ['a-b', 'a_b'] }])
  const bad = draftDesign({ id: 'c1', adapter: rust, index: clashIndex, plan: clashPlan, workspacePaths: clash.map(f => f.path), tier: null, toolchain: null, liveVerified: false, targetRoot: 'rust' })
  assert.deepEqual(bad.collisions, [{ target: 'rust/src/a_b.rs', modules: ['a-b', 'a_b'] }], 'workspace-relative in the design (R3-6)')
  const md = renderDesign(bad)
  assert.ok(md.includes('## Target files that collide\n\nThis design cannot be approved yet.'))
  assert.ok(md.includes('- `rust/src/a_b.rs`: a-b, a_b\n\nRename one source file of each group so the names differ, then check again.\n'))
  assert.equal(collisionProblem(bad), '1 target file would be written by more than one module (rust/src/a_b.rs: a-b, a_b), so one translation would write over another. Rename one source file of each group so the names differ, then check again.')
  assert.ok(!md.includes('start the campaign again'), 'starting again does not clear a collision; checking again does')
  // letter case alone is a collision too (Windows and macOS file systems)
  assert.deepEqual(targetCollisions({ ...clashPlan, modules: [{ ...clashPlan.modules[0]!, id: 'x', name: 'x', files: ['py/Geom.py'] }, { ...clashPlan.modules[1]!, id: 'y', name: 'y', files: ['py/geom.py'] }] }, { targetPath: (_m, f) => f.replace(/\.py$/u, '.go') }), [{ target: 'py/Geom.go', modules: ['x', 'y'] }])
})

test('py->go scaffold (R3-8): a fresh target gets go.mod with a module path Go accepts; an existing one is never replaced', () => {
  const go = adapterFor('py->go')
  const files = go.scaffold!({ targetRoot: 'go', sourceFiles: ['py/geom.py'], existing: ['py/geom.py'], modules: [{ name: 'geom', files: ['py/geom.py'] }] })
  assert.deepEqual(files.map(f => f.path), ['go.mod'])
  // the default target root is `go`, a module path Go reserves: the workspace name is used, else `translated`
  assert.equal(files[0]!.text, `module translated\n\ngo ${GO_VERSION}\n`)
  const moduleOf = (input: Parameters<typeof pyGoScaffold>[0]): string => pyGoScaffold(input)[0]!.text.split('\n')[0]!
  assert.equal(moduleOf({ targetRoot: 'go', sourceFiles: [], existing: [], name: 'Geo Tools' }), 'module geo-tools')
  for (const reserved of ['go', 'toolchain', 'std', 'cmd', 'Go', 'out/toolchain']) {
    assert.equal(moduleOf({ targetRoot: reserved, sourceFiles: [], existing: [] }), 'module translated', reserved)
    assert.equal(moduleOf({ targetRoot: reserved, sourceFiles: [], existing: [], name: 'geo' }), 'module geo', reserved)
    assert.equal(moduleOf({ targetRoot: reserved, sourceFiles: [], existing: [], name: 'std' }), 'module translated', reserved)
  }
  assert.equal(moduleOf({ targetRoot: '.', sourceFiles: [], existing: [], name: 'go' }), 'module translated', 'a reserved workspace name')
  assert.equal(moduleOf({ targetRoot: 'golang', sourceFiles: [], existing: [], name: 'geo' }), 'module golang', 'a folder name that is not reserved stays')
  assert.equal(files[0]!.placeholder, undefined)
  assert.deepEqual(pyGoScaffold({ targetRoot: 'go', sourceFiles: [], existing: ['go/go.mod'] }), [])
  assert.equal(pyGoScaffold({ targetRoot: 'go', sourceFiles: [], existing: ['go.mod'] }).length, 1, 'a go.mod outside the target root is not the target module')
  assert.equal(pyGoScaffold({ targetRoot: '.', sourceFiles: [], existing: [], name: 'Geo Tools' })[0]!.text.split('\n')[0], 'module geo-tools')
  assert.equal(pyGoScaffold({ targetRoot: '.', sourceFiles: [], existing: [] })[0]!.text.split('\n')[0], 'module translated')
  assert.equal(go.build(ctx({ targetRoot: 'go' })).cwd, join(WS, 'go'), 'the build runs where go.mod is written')
})

test('the design lists the scaffold before approval: project files one by one, the module stand-ins in one line', async () => {
  const sources = ['geom', 'vec', 'util'].map(n => ({ path: `cpp/${n}.cpp`, text: `int ${n}_f(int x) { return x; }\n` }))
  const index = await buildIndex(sources, { treeSitter: null, typescript: null })
  const plan = buildPlan(index)
  const design = draftDesign({ id: 'c1', adapter: adapterFor('cpp->rust'), index, plan, workspacePaths: sources.map(s => s.path), tier: null, toolchain: null, liveVerified: false, targetRoot: 'rust' })
  assert.deepEqual(design.scaffold?.map(f => f.path), ['rust/Cargo.toml', 'rust/src/lib.rs', 'rust/src/*.rs'])
  assert.match(design.scaffold![2]!.why, /^3 empty files, one for each planned module/u)
  const md = renderDesign(design)
  assert.ok(md.includes('- `rust/src/*.rs`: 3 empty files'))
  assert.match(md, /Nothing is added before you approve this design, and no existing file is replaced\./u)
})

test('js->ts build check reads the files of the program: a unit file the project leaves out fails as a setup problem (R3-12 d)', async () => {
  const js = adapterFor('js->ts')
  const LIST = ['C:/ws/node_modules/typescript/lib/lib.es2022.d.ts', 'C:/ws/src/page.ts', 'C:/ws/src/index.js'].join('\n')
  const own = ['src/cart.ts']
  // exit 0 and no error, but the compiler never read the unit file
  const out: CommandOutput = { code: 0, stdout: `${LIST}\n`, stderr: '' }
  assert.deepEqual(notInProgram(out, own), ['src/cart.ts'])
  const verdict = judgeBuild(js, out, own)
  assert.equal(verdict.ok, false)
  assert.equal(verdict.diagnostics.length, 1)
  assert.equal(verdict.diagnostics[0]!.code, NOT_IN_PROJECT)
  assert.equal(verdict.diagnostics[0]!.file, null)
  assert.match(verdict.diagnostics[0]!.message, /^src\/cart\.ts was not checked by the compiler: it is not in the TypeScript program\. If the file was not written at exactly this path, write it there\./u)
  // listed (any case, either slash, a diagnostic line is not a listing line): the verdict is as before
  assert.deepEqual(notInProgram({ code: 0, stdout: `${LIST}\nC:\\ws\\src\\Cart.ts\n`, stderr: '' }, own), [])
  assert.equal(judgeBuild(js, { code: 0, stdout: `${LIST}\nC:/ws/src/cart.ts\n`, stderr: '' }, own).ok, true)
  assert.equal(judgeBuild(js, { code: 2, stdout: `src/page.ts(3,7): error TS2304: Cannot find name "render".\n${LIST}\nC:/ws/src/cart.ts\n`, stderr: '' }, own).ok, true)
  assert.deepEqual(notInProgram({ code: 2, stdout: `C:/ws/src/cart.ts(1,1): error TS2307: Cannot find module ./x.ts\n${LIST}\n`, stderr: '' }, own), ['src/cart.ts'], 'a diagnostic that names the file does not list it')
  assert.deepEqual(notInProgram({ code: 0, stdout: `${LIST}\nC:/ws/lib/src/cart.ts.bak\nC:/ws/src/mycart.ts\n`, stderr: '' }, own), ['src/cart.ts'], 'a longer name is another file')
  // nothing is concluded without a full listing: no listing at all, a cut one, an output near the cap
  assert.deepEqual(notInProgram({ code: 0, stdout: '', stderr: '' }, own), [])
  assert.deepEqual(notInProgram({ ...out, truncated: true }, own), [])
  assert.deepEqual(notInProgram({ code: 0, stdout: `${LIST}\n${'C:/ws/node_modules/pkg/index.d.ts\n'.repeat(7000)}`, stderr: '' }, own), [])
  assert.equal(jsTsBuildVerdict({ code: 0, stdout: '', stderr: '' }, own).ok, true)
  assert.ok(SETUP_CODES.has(NOT_IN_PROJECT))
  assert.match(setupProblem(verdict) ?? '', /^Project setup: src\/cart\.ts was not checked by the compiler/u)
  assert.equal(setupProblem({ ok: true, diagnostics: [] }), null)
  assert.equal(setupProblem(judgeBuild(js, { code: 2, stdout: TSC_ERROR, stderr: '' }, own)), null, 'an error in the unit file is the translator to repair')
  const mixed = judgeBuild(js, { code: 2, stdout: `src/cart.ts(12,5): error TS2322: Wrong type.\n${LIST}\n`, stderr: '' }, ['src/cart.ts', 'src/gone.ts'])
  assert.equal(setupProblem(mixed), null, 'with an own error beside it the unit repairs first')
  // the loop: one repair round (the file may not have been written at its path), then the same
  // failure parks the unit with the setup reason: no further rounds, no escalation
  const sim = simulated(js, { builds: [out, out], files: own })
  const result = await driveUnit('cart::cart.ts', startProgress(), js, { ...policy, ecosystem: 'npm' }, sim.workers)
  assert.equal(result.progress.state, 'parked')
  assert.deepEqual(sim.translations.map(t => [t.round, t.escalated, t.diagnostics]), [[0, false, 0], [2, false, 1]], 'one repair round with the diagnostic, no escalation')
  assert.deepEqual(sim.events.map(e => e.to), ['captured', 'translating', 'compiling', 'compiling', 'parked'])
  assert.match(sim.events[3]!.note ?? '', /^Repair round 2 of 6: src\/cart\.ts was not checked by the compiler/u)
  assert.ok((sim.events.at(-1)!.note ?? '').startsWith(`${PARK_SETUP}: src/cart.ts was not checked by the compiler`))
  // the translator had only left the file out: the repair round writes it and the unit goes on
  const slip = simulated(js, { builds: [out, { code: 0, stdout: `${LIST}\nC:/ws/src/cart.ts\n`, stderr: '' }], files: own })
  assert.equal((await driveUnit('cart::cart.ts', startProgress(), js, { ...policy, ecosystem: 'npm' }, slip.workers)).progress.state, 'verified')
  assert.equal(slip.translations.length, 2)
  // a setup failure, an ordinary error, a setup failure again: not twice running, so no park yet
  const apart = simulated(js, { builds: [out, { code: 2, stdout: `src/cart.ts(12,5): error TS2322: Wrong type.\n${LIST}\nC:/ws/src/cart.ts\n`, stderr: '' }, out, { code: 0, stdout: `${LIST}\nC:/ws/src/cart.ts\n`, stderr: '' }], files: own })
  assert.equal((await driveUnit('cart::cart.ts', startProgress(), js, { ...policy, ecosystem: 'npm' }, apart.workers)).progress.state, 'verified')
  assert.equal(apart.translations.length, 4)
})
