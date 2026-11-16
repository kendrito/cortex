// L6 installed-project fixture (S2-7): the TypeScript-ready overlay, the local TypeScript install with npm-style bin
// links, the product's own compiler probe, the offline-build evidence (campaign host and unit evidence), and the
// equivalence checks on the finished tree (S1-1: the original .js stays beside its .ts; the rig emits the translations
// into a shadow tree and runs the unchanged suite there; the product's own shadow runs are observed separately).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { laneConfig, RIG_ROOT } from '../lib/lane.mjs'
import {
  PARK_EXPECTED, PRODUCT_SHADOW, TS_READY_OVERLAY, binShims, binsOf, campaignHosts, childEnv, emittedName, equivalenceVerdict, hasNpm, installedFingerprint,
  lockedVersion, npmExecTsc, offlineVerdict, parkedTwins, seedInstalled, shadowObserver, shadowRunVerdict, shadowSuite, stoppedShort, suitePasses,
  targetName, translationFacts, translatedFiles, tsReady, watchShadowTree, workspaceFiles,
} from '../lib/installed.mjs'

const FIXTURE = join(RIG_ROOT, 'fixtures', 'js-units')
const OVERLAY = join(RIG_ROOT, 'fixtures', TS_READY_OVERLAY)
const json = f => JSON.parse(readFileSync(f, 'utf8'))
const temp = () => mkdtempSync(join(tmpdir(), 'rig-installed-'))
const CORTEX = laneConfig(1).cortex
const REAL_TS = join(CORTEX, 'node_modules', 'typescript', 'bin', 'tsc')
const HAS_TS = existsSync(REAL_TS)
const HAS_NPM = hasNpm()
const posix = p => p.replace(/\\/gu, '/')

/** The fixture with the overlay laid over it, in a fresh temp folder. */
function readyCopy() {
  const dir = temp()
  cpSync(FIXTURE, dir, { recursive: true })
  cpSync(OVERLAY, dir, { recursive: true })
  return dir
}

/** A typed translation of src/money.js (the same behaviour), for the mixed-tree cases. */
const MONEY_TS = `// Money in integer cents, so sums never drift.
export function parseMoney(text: unknown): number {
  const m = /^\\s*(-)?\\$?\\s*(\\d{1,3}(?:,\\d{3})*|\\d+)(?:\\.(\\d{1,2}))?\\s*$/.exec(String(text))
  if (!m) throw new Error(\`not an amount: \${String(text)}\`)
  const whole = Number(m[2]!.replace(/,/g, ''))
  const cents = m[3] === undefined ? 0 : Number(m[3].padEnd(2, '0'))
  const value = whole * 100 + cents
  return m[1] ? -value : value
}

export function formatMoney(cents: number, { symbol = '$' }: { symbol?: string } = {}): string {
  if (!Number.isInteger(cents)) throw new TypeError('cents must be an integer')
  const sign = cents < 0 ? '-' : ''
  const abs = Math.abs(cents)
  const whole = Math.floor(abs / 100).toString().replace(/\\B(?=(\\d{3})+(?!\\d))/g, ',')
  return \`\${sign}\${symbol}\${whole}.\${String(abs % 100).padStart(2, '0')}\`
}

export function splitEvenly(cents: number, parts: number): number[] {
  if (!Number.isInteger(parts) || parts < 1) throw new RangeError('parts must be a positive integer')
  const base = Math.trunc(cents / parts)
  let rest = cents - base * parts
  const out: number[] = []
  for (let i = 0; i < parts; i++) {
    const extra = rest > 0 ? 1 : rest < 0 ? -1 : 0
    out.push(base + extra)
    rest -= extra
  }
  return out
}
`

/** What a parked attempt can leave behind: a typed stub of src/signature.js that does not keep its behaviour. */
const SIGNATURE_STUB = `export function signature(): string {
  throw new Error("not translated")
}
`

test('bin links are written the way npm writes them (sh, cmd, ps1)', () => {
  const s = binShims('../typescript/bin/tsc')
  assert.match(s.sh, /^#!\/bin\/sh\n/u)
  assert.ok(s.sh.includes('exec node "$basedir/../typescript/bin/tsc" "$@"'), s.sh)
  assert.ok(s.sh.includes("sed -e 's,\\\\,/,g'"), s.sh)
  assert.equal(s.cmd, '@ECHO off\r\nnode "%~dp0\\..\\typescript\\bin\\tsc" %*\r\n')
  assert.ok(s.ps1.includes('& node "$PSScriptRoot/../typescript/bin/tsc" $args'), s.ps1)
  assert.ok(s.ps1.includes('exit $LASTEXITCODE'))
})

test('bin entries of a manifest', () => {
  assert.deepEqual(binsOf({ name: 'typescript', bin: { tsc: './bin/tsc', tsserver: './bin/tsserver' } }), [['tsc', './bin/tsc'], ['tsserver', './bin/tsserver']])
  assert.deepEqual(binsOf({ name: '@scope/tool', bin: './cli.js' }), [['tool', './cli.js']])
  assert.deepEqual(binsOf({ name: 'x' }), [])
  assert.deepEqual(binsOf({ name: 'x', bin: { a: 3 } }), [])
})

test('seedInstalled copies the package without its nested node_modules and writes its bin links', () => {
  const root = temp(); const ws = temp()
  try {
    const pkg = join(root, 'node_modules', 'fakepkg')
    mkdirSync(join(pkg, 'bin'), { recursive: true }); mkdirSync(join(pkg, 'node_modules', 'dep'), { recursive: true })
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'fakepkg', version: '1.2.3', bin: { fk: './bin/fk' } }))
    writeFileSync(join(pkg, 'bin', 'fk'), '#!/usr/bin/env node\n')
    writeFileSync(join(pkg, 'node_modules', 'dep', 'index.js'), '')
    const out = seedInstalled(ws, root, 'fakepkg')
    assert.deepEqual(out, { name: 'fakepkg', version: '1.2.3', bins: ['fk'] })
    assert.ok(existsSync(join(ws, 'node_modules', 'fakepkg', 'bin', 'fk')))
    assert.equal(existsSync(join(ws, 'node_modules', 'fakepkg', 'node_modules')), false)
    for (const f of ['fk', 'fk.cmd', 'fk.ps1']) assert.ok(existsSync(join(ws, 'node_modules', '.bin', f)), f)
    assert.ok(readFileSync(join(ws, 'node_modules', '.bin', 'fk.cmd'), 'utf8').includes('%~dp0\\..\\fakepkg\\bin\\fk'))
    assert.throws(() => seedInstalled(ws, root, 'missing'))
  } finally { rmSync(root, { recursive: true, force: true }); rmSync(ws, { recursive: true, force: true }) }
})

test('the TypeScript-ready overlay is the fixture plus a pinned typescript devDependency, its lock entry and a tsconfig', () => {
  const base = json(join(FIXTURE, 'package.json')); const ready = json(join(OVERLAY, 'package.json'))
  const { devDependencies, ...rest } = ready
  assert.deepEqual(rest, base, 'the overlay changes nothing but devDependencies (same name, scripts, type, engines)')
  assert.deepEqual(Object.keys(devDependencies), ['typescript'])
  assert.match(devDependencies.typescript, /^\d+\.\d+\.\d+$/u, 'an exact pin, as a lock records it')
  const lockText = readFileSync(join(OVERLAY, 'package-lock.json'), 'utf8'); const lock = JSON.parse(lockText)
  assert.equal(lockedVersion(lockText, 'typescript'), devDependencies.typescript)
  assert.deepEqual(lock.packages[''].devDependencies, devDependencies)
  assert.equal(lock.packages['node_modules/typescript'].dev, true)
  assert.match(lock.packages['node_modules/typescript'].integrity, /^sha512-/u)
  assert.deepEqual(lock.packages['node_modules/typescript'].bin, { tsc: 'bin/tsc', tsserver: 'bin/tsserver' })
  const ts = json(join(OVERLAY, 'tsconfig.json'))
  assert.deepEqual(ts.include, ['src'], 'the carried tests are not type-checked (they need no @types)')
  for (const [k, v] of Object.entries({ allowJs: true, checkJs: false, noEmit: true, module: 'nodenext', moduleResolution: 'nodenext' })) assert.equal(ts.compilerOptions[k], v, k)
  // the shared fixture itself stays a plain JavaScript package (L7 and L12 read it as such)
  assert.equal(existsSync(join(FIXTURE, 'tsconfig.json')), false)
  assert.equal(base.devDependencies, undefined)
  assert.equal(lockedVersion(readFileSync(join(FIXTURE, 'package-lock.json'), 'utf8'), 'typescript'), null)
})

test('the lock pins the TypeScript that Cortex has installed (the version L6 copies)', { skip: !HAS_TS && 'no TypeScript in the Cortex tree' }, () => {
  assert.equal(json(join(CORTEX, 'node_modules', 'typescript', 'package.json')).version, json(join(OVERLAY, 'package.json')).devDependencies.typescript)
})

test('the overlay tsconfig type-checks the untranslated fixture and a half-translated tree', { skip: !HAS_TS && 'no TypeScript in the Cortex tree' }, () => {
  const ws = readyCopy()
  try {
    const tsc = () => spawnSync(process.execPath, [REAL_TS, '--noEmit', '--pretty', 'false', '-p', 'tsconfig.json'], { cwd: ws, encoding: 'utf8', timeout: 120000 })
    let out = tsc()
    assert.equal(out.status, 0, `untranslated: ${out.stdout}${out.stderr}`)
    // money.js becomes money.ts; table.js and index.js still import "./money.js" (NodeNext maps it to the .ts)
    rmSync(join(ws, 'src', 'money.js')); writeFileSync(join(ws, 'src', 'money.ts'), MONEY_TS)
    out = tsc()
    assert.equal(out.status, 0, `half translated: ${out.stdout}${out.stderr}`)
    // the adapter lint adds --strict; the typed module passes it too
    out = spawnSync(process.execPath, [REAL_TS, '--noEmit', '--pretty', 'false', '--strict', '-p', 'tsconfig.json'], { cwd: ws, encoding: 'utf8', timeout: 120000 })
    assert.equal(out.status, 0, `strict: ${out.stdout}${out.stderr}`)
    // a real type error is reported (the check is not vacuous)
    writeFileSync(join(ws, 'src', 'money.ts'), MONEY_TS.replace('return out\n', 'return out.join()\n'))
    out = tsc()
    assert.notEqual(out.status, 0)
    assert.match(out.stdout, /money\.ts\(\d+,\d+\): error TS\d+/u)
  } finally { rmSync(ws, { recursive: true, force: true }) }
})

test('installed fingerprint changes with anything an install touches', () => {
  const ws = temp()
  try {
    mkdirSync(join(ws, 'node_modules', '.bin'), { recursive: true }); mkdirSync(join(ws, 'node_modules', 'typescript'))
    writeFileSync(join(ws, 'node_modules', 'typescript', 'package.json'), '{"version":"6.0.3"}')
    writeFileSync(join(ws, 'node_modules', '.bin', 'tsc'), '')
    writeFileSync(join(ws, 'package-lock.json'), '{}')
    const a = installedFingerprint(ws)
    assert.deepEqual(a.entries, ['.bin', 'typescript']); assert.deepEqual(a.bins, ['tsc']); assert.equal(a.packages.typescript.version, '6.0.3')
    assert.deepEqual(installedFingerprint(ws), a)
    writeFileSync(join(ws, 'package-lock.json'), '{"x":1}')
    assert.notEqual(installedFingerprint(ws).lock, a.lock)
    mkdirSync(join(ws, 'node_modules', 'left-pad'))
    assert.notDeepEqual(installedFingerprint(ws).entries, a.entries)
    rmSync(join(ws, 'node_modules'), { recursive: true })
    assert.equal(installedFingerprint(ws).entries, null)
  } finally { rmSync(ws, { recursive: true, force: true }) }
})

test('campaign records: stop short, fetches and the offline verdict', () => {
  const ws = temp()
  try {
    const fp = { entries: ['.bin', 'typescript'], bins: ['tsc'], packages: { typescript: { version: '6.0.3', mtimeMs: 1 } }, lock: 'aa' }
    assert.deepEqual(campaignHosts(ws), [])
    assert.equal(offlineVerdict(fp, fp, campaignHosts(ws)).verdict, 'pending')
    const dir = join(ws, '.cortex', 'aidlc', 'campaigns', 'c1'); mkdirSync(dir, { recursive: true })
    const write = host => writeFileSync(join(dir, 'campaign.json'), JSON.stringify({ id: 'c1', adapter: 'js->ts', host }))
    write({ stop: null, network: [], stopped: false })
    assert.equal(stoppedShort(campaignHosts(ws)), null)
    assert.deepEqual(offlineVerdict(fp, fp, campaignHosts(ws)).verdict, 'ok')
    assert.equal(offlineVerdict(fp, { ...fp, lock: 'bb' }, campaignHosts(ws)).verdict, 'fail')
    assert.match(offlineVerdict(fp, { ...fp, entries: null }, campaignHosts(ws)).detail, /entries/u)
    write({ stop: null, network: [{ registry: 'registry.npmjs.org', command: 'npm ci --ignore-scripts', at: 'x' }] })
    const f = offlineVerdict(fp, fp, campaignHosts(ws))
    assert.equal(f.verdict, 'fail'); assert.match(f.detail, /npm ci/u)
    write({ stop: { code: 'toolchain', message: 'tsc missing' }, network: [] })
    assert.equal(stoppedShort(campaignHosts(ws))?.stop.code, 'toolchain')
    // a unit-level fetch is recorded only in evidence/<unit>.json (engine recordFetch / the fetched hook)
    write({ stop: null, network: [], stopped: false })
    const ev = join(dir, 'evidence'); mkdirSync(ev)
    writeFileSync(join(ev, 'u-slug.json'), JSON.stringify({ v: 1, unit: 'u-slug', network: [] }))
    let hosts = campaignHosts(ws, { evidence: true })
    assert.deepEqual(hosts[0].evidence, []); assert.deepEqual(hosts[0].evidenceUnreadable, [])
    assert.equal(offlineVerdict(fp, fp, hosts).verdict, 'ok')
    assert.match(offlineVerdict(fp, fp, hosts).detail, /unit evidence/u)
    writeFileSync(join(ev, 'u-money.json'), JSON.stringify({ v: 1, unit: 'u-money', network: [{ registry: 'registry.npmjs.org', command: 'npm install --ignore-scripts', at: 'x' }] }))
    assert.equal(campaignHosts(ws)[0].evidence, undefined, 'the cheap form (every poll) reads campaign.json only')
    hosts = campaignHosts(ws, { evidence: true })
    assert.deepEqual(hosts[0].network, [], 'nothing on the campaign host')
    const e = offlineVerdict(fp, fp, hosts)
    assert.equal(e.verdict, 'fail'); assert.match(e.detail, /c1\/u-money: npm install/u)
    // an unreadable evidence file is pending, never ok
    rmSync(join(ev, 'u-money.json')); writeFileSync(join(ev, 'u-csv.json'), '{ half')
    hosts = campaignHosts(ws, { evidence: true })
    assert.deepEqual(hosts[0].evidenceUnreadable, ['u-csv.json'])
    const pend = offlineVerdict(fp, fp, hosts)
    assert.equal(pend.verdict, 'pending'); assert.match(pend.detail, /c1\/evidence\/u-csv\.json/u)
    assert.equal(offlineVerdict(fp, { ...fp, lock: 'bb' }, hosts).verdict, 'fail', 'a definite install change wins over pending')
    writeFileSync(join(dir, 'campaign.json'), '{ not json')
    assert.equal(campaignHosts(ws)[0].unreadable, true)
    assert.equal(offlineVerdict(fp, fp, campaignHosts(ws)).verdict, 'pending')
  } finally { rmSync(ws, { recursive: true, force: true }) }
})

test('equivalence facts: unchanged tests and at least one translation; the original JavaScript stays beside it by design', () => {
  const ws = readyCopy()
  try {
    let f = translationFacts(ws, FIXTURE)
    assert.deepEqual(f.translated, []); assert.equal(equivalenceVerdict(f).ok, false)
    assert.equal(f.untranslated.includes('signature.js'), false, 'the parked unit is expected to stay JavaScript')
    assert.deepEqual(PARK_EXPECTED, ['signature'])
    // only the exact target counts: money.tsx emits money.jsx, so money.js stays the tested code
    assert.equal(targetName('money.js'), 'money.ts'); assert.equal(targetName('a.mjs'), 'a.mts')
    assert.equal(targetName('a.cjs'), 'a.cts'); assert.equal(targetName('a.jsx'), 'a.tsx')
    writeFileSync(join(ws, 'src', 'money.tsx'), MONEY_TS)
    f = translationFacts(ws, FIXTURE)
    assert.deepEqual(f.translated, [], 'a .tsx beside money.js is not its translation')
    assert.ok(f.untranslated.includes('money.js'), JSON.stringify(f.untranslated))
    assert.equal(equivalenceVerdict(f).ok, false)
    rmSync(join(ws, 'src', 'money.tsx'))
    // S1-1: the translation is written beside the original, which stays (adapters/js-ts.ts); that is correct
    writeFileSync(join(ws, 'src', 'money.ts'), MONEY_TS)
    f = translationFacts(ws, FIXTURE)
    assert.deepEqual(f.translated, ['money.js']); assert.equal('stale' in f, false)
    assert.deepEqual(f.parkedTwins, [])
    assert.equal(equivalenceVerdict(f).ok, true, equivalenceVerdict(f).detail)
    // the parked unit left its TypeScript file behind: named, and never counted as a translation
    writeFileSync(join(ws, 'src', 'signature.ts'), SIGNATURE_STUB)
    f = translationFacts(ws, FIXTURE)
    assert.deepEqual(f.parkedTwins, ['src/signature.ts'])
    assert.deepEqual(f.translated, ['money.js'], 'a parked leftover is not a translation')
    assert.equal(f.untranslated.includes('signature.js'), false)
    assert.deepEqual(parkedTwins(ws), ['src/signature.ts'])
    writeFileSync(join(ws, 'src', 'signature.tsx'), SIGNATURE_STUB)
    assert.deepEqual(parkedTwins(ws), ['src/signature.ts', 'src/signature.tsx'])
    rmSync(join(ws, 'src', 'signature.ts')); rmSync(join(ws, 'src', 'signature.tsx'))
    assert.deepEqual(translationFacts(ws, FIXTURE).parkedTwins, [])
    writeFileSync(join(ws, 'test', 'units.test.js'), '// emptied\n')
    f = translationFacts(ws, FIXTURE)
    assert.deepEqual(f.testsChanged, ['units.test.js']); assert.equal(equivalenceVerdict(f).ok, false)
  } finally { rmSync(ws, { recursive: true, force: true }) }
})

test('the carried suite passes on the fixture when called from inside node --test, and fails when an imported module is only TypeScript', () => {
  // the regression: a child node --test inherits NODE_TEST_CONTEXT from a caller running under node --test and then
  // prints no "# pass" summary; the variable is forced on here so the case holds however this file is started
  const prev = process.env.NODE_TEST_CONTEXT
  process.env.NODE_TEST_CONTEXT = prev ?? 'child-v8'
  const ws = readyCopy()
  try {
    assert.ok(process.env.NODE_TEST_CONTEXT, 'called from inside node --test')
    assert.equal(childEnv().NODE_TEST_CONTEXT, undefined, 'stripped for the child')
    const a = suitePasses(ws)
    assert.equal(a.ok, true, a.detail); assert.match(a.detail, /pass [1-9]\d*, fail 0/u)
    // nothing makes "../src/money.js" resolve to TypeScript: deleting the original breaks the suite
    rmSync(join(ws, 'src', 'money.js')); writeFileSync(join(ws, 'src', 'money.ts'), MONEY_TS)
    const b = suitePasses(ws)
    assert.equal(b.ok, false, b.detail)
  } finally {
    if (prev === undefined) delete process.env.NODE_TEST_CONTEXT; else process.env.NODE_TEST_CONTEXT = prev
    rmSync(ws, { recursive: true, force: true })
  }
})

test('workspace files and translated files skip installed packages, version control, Cortex state and declarations', () => {
  const ws = temp()
  try {
    for (const f of ['src/a.ts', 'src/a.js', 'src/b.d.ts', 'src/c.mts', 'lib/d.tsx', 'node_modules/x/y.ts', '.git/z.ts', '.cortex/aidlc/cache/js-ts/tree/w.ts', 'package.json']) {
      mkdirSync(join(ws, ...f.split('/').slice(0, -1)), { recursive: true }); writeFileSync(join(ws, ...f.split('/')), '')
    }
    const files = workspaceFiles(ws)
    assert.deepEqual(files, ['lib/d.tsx', 'package.json', 'src/a.js', 'src/a.ts', 'src/b.d.ts', 'src/c.mts'])
    assert.deepEqual(translatedFiles(files), ['lib/d.tsx', 'src/a.ts', 'src/c.mts'])
    assert.deepEqual(['src/a.ts', 'src/c.mts', 'lib/d.tsx', 'x.cts'].map(emittedName), ['src/a.js', 'src/c.mjs', 'lib/d.jsx', 'x.cjs'])
  } finally { rmSync(ws, { recursive: true, force: true }) }
})

test('rig shadow check: a correct translation beside the kept original passes; a behaviour change fails although the original still passes', { skip: !HAS_TS && 'no TypeScript in the Cortex tree' }, () => {
  const ws = readyCopy()
  try {
    assert.equal(shadowSuite(ws, { tsc: REAL_TS }).ok, false, 'nothing translated yet')
    writeFileSync(join(ws, 'src', 'money.ts'), MONEY_TS)
    const before = workspaceFiles(ws)
    const good = shadowSuite(ws, { tsc: REAL_TS })
    assert.equal(good.ok, true, good.detail)
    assert.deepEqual(good.translated, ['src/money.ts'])
    assert.match(good.detail, /pass [1-9]\d*, fail 0/u)
    assert.ok(existsSync(join(ws, 'src', 'money.js')), 'the original stays in the workspace')
    assert.deepEqual(workspaceFiles(ws), before, 'nothing is emitted into the workspace')
    // a translation that changes behaviour: the default currency symbol
    writeFileSync(join(ws, 'src', 'money.ts'), MONEY_TS.replace("symbol = '$'", "symbol = 'USD '"))
    const bad = shadowSuite(ws, { tsc: REAL_TS })
    assert.equal(bad.ok, false, bad.detail)
    assert.match(bad.detail, /fail [1-9]/u)
    const original = suitePasses(ws)
    assert.equal(original.ok, true, `the original JavaScript still passes, so only the shadow run catches it: ${original.detail}`)
  } finally { rmSync(ws, { recursive: true, force: true }) }
})

test('rig shadow check: a TypeScript file the parked unit left behind replaces its original, fails its test and is named in the detail', { skip: !HAS_TS && 'no TypeScript in the Cortex tree' }, () => {
  const ws = readyCopy()
  try {
    writeFileSync(join(ws, 'src', 'money.ts'), MONEY_TS)
    const clean = shadowSuite(ws, { tsc: REAL_TS })
    assert.equal(clean.ok, true, clean.detail); assert.deepEqual(clean.parkedTwins, [])
    assert.equal(/parked unit/u.test(clean.detail), false)
    writeFileSync(join(ws, 'src', 'signature.ts'), SIGNATURE_STUB)
    const out = shadowSuite(ws, { tsc: REAL_TS })
    assert.equal(out.ok, false, out.detail)
    assert.deepEqual(out.parkedTwins, ['src/signature.ts'])
    assert.deepEqual(out.translated, ['src/money.ts', 'src/signature.ts'])
    assert.match(out.detail, /^a parked unit left TypeScript behind \(src\/signature\.ts\)/u)
    assert.match(out.detail, /fail [1-9]/u)
  } finally { rmSync(ws, { recursive: true, force: true }) }
})

test('rig shadow check: a compiler run that emits nothing fails as a missing emitted file, never falling back to the original', () => {
  const ws = readyCopy(); const tools = temp()
  try {
    writeFileSync(join(ws, 'src', 'money.ts'), MONEY_TS)
    const silent = join(tools, 'silent-tsc.cjs'); writeFileSync(silent, 'process.exit(0)\n')
    const out = shadowSuite(ws, { tsc: silent })
    assert.equal(out.ok, false, out.detail)
    assert.deepEqual(out.missing, ['src/money.ts'])
    assert.match(out.detail, /^missing emitted file: src\/money\.js \(from src\/money\.ts\)/u)
    // a parked leftover is named first whatever else failed
    writeFileSync(join(ws, 'src', 'signature.ts'), SIGNATURE_STUB)
    const twin = shadowSuite(ws, { tsc: silent })
    assert.deepEqual(twin.parkedTwins, ['src/signature.ts'])
    assert.match(twin.detail, /^a parked unit left TypeScript behind \(src\/signature\.ts\).* \| missing emitted file: /u)
    rmSync(join(ws, 'src', 'signature.ts'))
    const broken = join(tools, 'broken-tsc.cjs'); writeFileSync(broken, 'process.exit(1)\n')
    assert.match(shadowSuite(ws, { tsc: broken }).detail, /emit exit 1/u)
    assert.match(shadowSuite(ws, { tsc: join(tools, 'absent') }).detail, /compiler is missing/u)
  } finally { rmSync(ws, { recursive: true, force: true }); rmSync(tools, { recursive: true, force: true }) }
})

/** A stand-in typescript package whose bin answers a version, for the npm exec probe without the real compiler. */
function fakeTypeScript(version) {
  const root = temp()
  const pkg = join(root, 'node_modules', 'typescript')
  mkdirSync(join(pkg, 'bin'), { recursive: true })
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'typescript', version, bin: { tsc: './bin/tsc' } }))
  writeFileSync(join(pkg, 'bin', 'tsc'), `#!/usr/bin/env node\nconsole.log("Version ${version}")\n`)
  return root
}

test('the product compiler probe (npm exec --offline --no -- tsc) finds the seeded bin link and leaves no cache behind', { skip: !HAS_NPM && 'npm is not installed' }, () => {
  const root = fakeTypeScript('9.9.9'); const ws = temp()
  try {
    writeFileSync(join(ws, 'package.json'), JSON.stringify({ name: 'probe-ws', version: '1.0.0', devDependencies: { typescript: '9.9.9' } }))
    seedInstalled(ws, root, 'typescript')
    const v = npmExecTsc(ws, ['--version'])
    assert.equal(v.status, 0, `${v.stdout}${v.stderr}`)
    assert.match(v.stdout, /Version 9\.9\.9/u)
    assert.equal(existsSync(join(ws, '.cortex')), false, 'the workspace-local npm cache folders it created are gone')
    // tsReady goes through the same probe and needs the seeded version
    writeFileSync(join(ws, 'tsconfig.json'), '{}')
    const ok = tsReady(ws)
    assert.equal(ok.ok, true, ok.detail); assert.match(ok.detail, /Version 9\.9\.9/u)
    const pj = join(ws, 'node_modules', 'typescript', 'package.json')
    writeFileSync(pj, JSON.stringify({ ...json(pj), version: '9.9.8' }))
    assert.match(tsReady(ws).detail, /not the seeded 9\.9\.8/u)
    writeFileSync(pj, JSON.stringify({ ...json(pj), version: '9.9.9' }))
    // without the bin link npm exec cannot reach the seeded package (and --no --offline never downloads one)
    rmSync(join(ws, 'node_modules', '.bin'), { recursive: true })
    const gone = npmExecTsc(ws, ['--version'])
    assert.ok(gone.status !== 0 || !/Version 9\.9\.9/u.test(gone.stdout), `${gone.stdout}${gone.stderr}`)
    assert.match(tsReady(ws).detail, /node_modules\/\.bin\/tsc missing/u)
  } finally { rmSync(root, { recursive: true, force: true }); rmSync(ws, { recursive: true, force: true }) }
})

test('tsReady on the L6 workspace: Cortex TypeScript seeded, found through npm exec, untranslated tree type-checks', { skip: (!HAS_TS && 'no TypeScript in the Cortex tree') || (!HAS_NPM && 'npm is not installed') }, () => {
  const ws = readyCopy()
  try {
    seedInstalled(ws, CORTEX, 'typescript')
    const out = tsReady(ws)
    assert.equal(out.ok, true, out.detail)
    assert.match(out.detail, new RegExp(`Version ${json(join(OVERLAY, 'package.json')).devDependencies.typescript.replace(/\./gu, '\\.')}`, 'u'))
    assert.equal(existsSync(join(ws, '.cortex')), false)
  } finally { rmSync(ws, { recursive: true, force: true }) }
})

test('product shadow runs: any event for a planned emitted name is an emit, even when the file is already gone; copies and other paths are not', () => {
  const ws = temp()
  try {
    const dir = join(ws, ...PRODUCT_SHADOW.split('/'))
    const put = (rel, text = '') => { const f = join(dir, ...rel.split('/')); mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, text) }
    const obs = shadowObserver(ws)
    assert.deepEqual(obs.facts(), { configs: 0, configured: [], emitted: [], lost: 0, missed: 0 })
    let v = shadowRunVerdict(obs.facts(), ['src/money.ts'])
    assert.equal(v.verdict, 'fail'); assert.match(v.detail, /adapter\.testPlan not called/u)
    assert.equal(shadowRunVerdict(obs.facts(), ['src/money.ts'], 'watch failed').verdict, 'pending')
    put('tsconfig.emit.json', JSON.stringify({ files: [posix(join(ws, 'src', 'money.ts'))] }))
    obs.onEvent(`${PRODUCT_SHADOW.replace(/\//gu, '\\')}\\tsconfig.emit.json`)
    obs.onEvent(`${PRODUCT_SHADOW}/tsconfig.emit.json`)
    assert.equal(obs.facts().configs, 1, 'a re-read of the same config before its delete is the same run')
    put('tree/src/slug.js'); obs.onEvent(`${PRODUCT_SHADOW}/tree/src/slug.js`)
    obs.onEvent('src/money.js')
    assert.deepEqual(obs.facts().emitted, [], 'a copy (not planned) and a workspace file are not emits')
    // handled after the clean: the emitted file is gone, but only the emit can have put it there
    assert.equal(existsSync(join(dir, 'tree', 'src', 'money.js')), false)
    obs.onEvent(`${PRODUCT_SHADOW}/tree/src/money.js`)
    assert.deepEqual(obs.facts(), { configs: 1, configured: ['src/money.ts'], emitted: ['src/money.ts'], lost: 0, missed: 0 })
    v = shadowRunVerdict(obs.facts(), ['src/money.ts'])
    assert.equal(v.verdict, 'ok', v.detail)
    v = shadowRunVerdict(obs.facts(), ['src/money.ts', 'src/slug.ts'])
    assert.equal(v.verdict, 'fail'); assert.match(v.detail, /never seen emitted into the shadow tree: src\/slug\.ts/u)
    // the run ends: the config is deleted (the delete of the config read, not a miss)
    rmSync(dir, { recursive: true })
    obs.onEvent(`${PRODUCT_SHADOW}/tsconfig.emit.json`)
    assert.equal(obs.facts().missed, 0)
    // a next run whose config was gone before its events were handled (event loop blocked): its emits are unknown
    obs.onEvent(`${PRODUCT_SHADOW}/tsconfig.emit.json`)
    obs.onEvent(`${PRODUCT_SHADOW}/tree/src/slug.js`)
    assert.equal(obs.facts().missed, 1)
    v = shadowRunVerdict(obs.facts(), ['src/money.ts', 'src/slug.ts'])
    assert.equal(v.verdict, 'pending', v.detail); assert.match(v.detail, /src\/slug\.ts.*not proven: 1 emit config event/u)
    assert.equal(shadowRunVerdict(obs.facts(), ['src/money.ts']).verdict, 'ok', 'nothing missing: ok whatever was lost')
  } finally { rmSync(ws, { recursive: true, force: true }) }
})

test('product shadow runs: lost events and a watch error after a config was read make a missing emit pending, not fail', () => {
  const ws = temp()
  try {
    const dir = join(ws, ...PRODUCT_SHADOW.split('/'))
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'tsconfig.emit.json'), JSON.stringify({ files: [posix(join(ws, 'src', 'money.ts')), posix(join(ws, 'src', 'slug.ts'))] }))
    const obs = shadowObserver(ws)
    obs.onEvent(`${PRODUCT_SHADOW}/tsconfig.emit.json`)
    obs.onEvent(`${PRODUCT_SHADOW}/tree/src/money.js`)
    const both = ['src/money.ts', 'src/slug.ts']
    assert.equal(shadowRunVerdict(obs.facts(), both).verdict, 'fail', 'every event seen: a missing emit fails')
    // the watcher signalled an overflow (a callback with no file name)
    obs.onLost()
    let v = shadowRunVerdict(obs.facts(), both)
    assert.equal(obs.facts().lost, 1)
    assert.equal(v.verdict, 'pending', v.detail); assert.match(v.detail, /never seen emitted.*src\/slug\.ts.*1 watch signal/u)
    // a watch error after the config was read
    const fresh = shadowObserver(ws)
    fresh.onEvent(`${PRODUCT_SHADOW}/tsconfig.emit.json`)
    fresh.onEvent(`${PRODUCT_SHADOW}/tree/src/money.js`)
    assert.equal(fresh.facts().configs, 1)
    v = shadowRunVerdict(fresh.facts(), both, 'EPERM: operation not permitted, watch')
    assert.equal(v.verdict, 'pending', v.detail); assert.match(v.detail, /the workspace watch failed: EPERM/u)
    // no config read at all but events were lost: pending, never the "testPlan not called" fail
    const none = shadowObserver(ws); none.onLost()
    v = shadowRunVerdict(none.facts(), both)
    assert.equal(v.verdict, 'pending', v.detail); assert.equal(/testPlan not called/u.test(v.detail), false)
  } finally { rmSync(ws, { recursive: true, force: true }) }
})

test('product shadow runs: the plan of a finished run is dropped at its config delete, so the next run copying an original is no emit', () => {
  const ws = temp()
  try {
    const dir = join(ws, ...PRODUCT_SHADOW.split('/'))
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'tsconfig.emit.json'), JSON.stringify({ files: [posix(join(ws, 'src', 'money.ts'))] }))
    const obs = shadowObserver(ws)
    // run N-1 wrote its config and was cut off before its emit (the L6 mid-unit restart)
    obs.onEvent(`${PRODUCT_SHADOW}/tsconfig.emit.json`)
    assert.equal(obs.facts().configs, 1)
    // run N cleans (the config delete), then copies the held-back original before it writes its own config
    rmSync(dir, { recursive: true })
    obs.onEvent(`${PRODUCT_SHADOW}/tsconfig.emit.json`)
    mkdirSync(join(dir, 'tree', 'src'), { recursive: true }); writeFileSync(join(dir, 'tree', 'src', 'money.js'), 'export {}\n')
    obs.onEvent(`${PRODUCT_SHADOW}/tree/src/money.js`)
    assert.deepEqual(obs.facts(), { configs: 1, configured: ['src/money.ts'], emitted: [], lost: 0, missed: 0 })
    const v = shadowRunVerdict(obs.facts(), ['src/money.ts'])
    assert.equal(v.verdict, 'fail', v.detail); assert.match(v.detail, /never seen emitted into the shadow tree: src\/money\.ts/u)
  } finally { rmSync(ws, { recursive: true, force: true }) }
})

test('the workspace watch sees a product shadow run while it exists', async () => {
  const ws = temp()
  const w = watchShadowTree(ws)
  try {
    assert.equal(w.error(), null)
    const dir = join(ws, ...PRODUCT_SHADOW.split('/'))
    mkdirSync(join(dir, 'tree', 'src'), { recursive: true })
    writeFileSync(join(dir, 'tsconfig.emit.json'), JSON.stringify({ files: [posix(join(ws, 'src', 'money.ts'))] }))
    await new Promise(res => setTimeout(res, 200))
    writeFileSync(join(dir, 'tree', 'src', 'money.js'), 'export {}\n')
    const until = Date.now() + 5000
    while (Date.now() < until && w.facts().emitted.length === 0) await new Promise(res => setTimeout(res, 50))
    assert.deepEqual(w.facts().emitted, ['src/money.ts'], JSON.stringify(w.facts()))
  } finally { w.close(); rmSync(ws, { recursive: true, force: true }) }
})
