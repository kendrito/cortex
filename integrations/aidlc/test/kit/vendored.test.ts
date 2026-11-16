// The vendored kit tree (MASTER-PLAN A.6, E.2 A02): allowlist copy, provenance, no excluded path,
// no personal address, kit markers, and the vendoring script's lists equal to src/kit/allowlist.ts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  ADOPTION_PLAN_PY, KIT_ALLOW, KIT_EXCLUDE, KIT_EXCLUDE_EXCEPT, KIT_LOCAL_FILES, KIT_MARKERS,
  bundledKitRoot, hasKitMarkers, isExcludedKitPath, isVendoredKitPath, readKitVersion,
} from '../../src/kit/index.js'
import { kitDir, packageRoot, readVendored, walkDirs, walkFiles } from './helpers.js'

/** Strict JSON between `/* <name>:begin *\/` and `/* <name>:end *\/` in scripts/vendor-kit.mjs. */
function scriptBlock(name: string): unknown {
  const source = readFileSync(join(packageRoot(), 'scripts', 'vendor-kit.mjs'), 'utf8')
  const begin = source.indexOf(`/* ${name}:begin */`)
  const end = source.indexOf(`/* ${name}:end */`)
  assert.ok(begin >= 0 && end > begin, `scripts/vendor-kit.mjs has the ${name} markers`)
  return JSON.parse(source.slice(begin + `/* ${name}:begin */`.length, end))
}

test('the vendoring script carries the same allowlist, exclusions and adoption probe as src/kit/allowlist.ts', () => {
  assert.deepEqual(scriptBlock('allowlist'), [...KIT_ALLOW])
  assert.deepEqual(scriptBlock('exclude'), { paths: [...KIT_EXCLUDE], except: [...KIT_EXCLUDE_EXCEPT] })
  assert.equal((scriptBlock('adoption-plan') as string[]).join('\n'), ADOPTION_PLAN_PY)
})

test('allowlist rules: allowed, excluded and the one exception', () => {
  assert.equal(isVendoredKitPath('aidlc/cli/__main__.py'), true)
  assert.equal(isVendoredKitPath('aidlc/prompt/README.md'), true)
  assert.equal(isVendoredKitPath('pyproject.toml'), true)
  for (const path of ['aidlc/prompt/history.md', 'aidlc/team.json', 'aidlc/task-tracker.md', 'aidlc/tasks/task-1-x.md', 'aidlc/reviews/r.md',
    'aidlc/plans/p.md', 'aidlc/agent-handoffs/task-1.json', 'aidlc/evals/cases/eval-1.yml', 'aidlc.config.toml', 'docs/x.md', 'AGENTS.md',
    'CHANGELOG.md', 'tests/test_x.py', 'scripts/q.py', 'aidlc/cli/__pycache__/x.cpython-312.pyc', 'aidlc/cli/x.pyc', 'aidlc/agents/custom.yml']) {
    assert.equal(isVendoredKitPath(path), false, path)
  }
  assert.equal(isExcludedKitPath('aidlc/prompt/README.md'), false)
  assert.equal(isExcludedKitPath('aidlc/prompt/sessions/.gitkeep'), true)
})

test('VENDORED.json: provenance fields, no local path, hashes match every file', () => {
  const manifest = readVendored()
  assert.equal(manifest.name, 'aidlc-kit')
  assert.match(manifest.version, /^\d+\.\d+\.\d+/u)
  assert.equal(manifest.license, 'MIT')
  assert.match(manifest.sourceCommit, /^[0-9a-f]{40}$/u)
  assert.ok(!Number.isNaN(Date.parse(manifest.vendoredAt)), 'vendoredAt is a time')
  assert.deepEqual(Object.keys(manifest.adoption).sort(), ['assisted', 'governance', 'orchestrated'])
  const text = readFileSync(join(kitDir(), 'VENDORED.json'), 'utf8')
  assert.doesNotMatch(text, /[A-Za-z]:[\\/]|\/Users\/|\/home\//u, 'no local folder is recorded')
  const paths = Object.keys(manifest.files)
  assert.ok(paths.length > 200, `the copy has the whole allowlist (${String(paths.length)} files)`)
  assert.deepEqual(paths, [...paths].sort(), 'files are listed in sorted order')
  for (const path of paths) {
    const bytes = readFileSync(join(kitDir(), ...path.split('/')))
    assert.equal(createHash('sha256').update(bytes).digest('hex'), manifest.files[path], `hash of ${path}`)
  }
})

test("the kit folder holds exactly the vendored files plus Cortex's own four, nothing excluded, no bytecode", () => {
  const manifest = readVendored()
  const listed = new Set(Object.keys(manifest.files))
  const onDisk = walkFiles(kitDir())
  const extra = onDisk.filter(path => !listed.has(path) && !KIT_LOCAL_FILES.includes(path))
  assert.deepEqual(extra, [], 'no file outside VENDORED.json')
  const missing = [...listed].filter(path => !onDisk.includes(path))
  assert.deepEqual(missing, [], 'no listed file is missing')
  for (const path of listed) {
    assert.equal(isVendoredKitPath(path), true, `${path} is on the allowlist`)
    assert.equal(isExcludedKitPath(path), false, `${path} is not excluded`)
  }
  for (const rule of KIT_ALLOW) assert.ok([...listed].some(path => rule.endsWith('/') ? path.startsWith(rule) : path === rule), `${rule} is vendored`)
  assert.deepEqual(walkDirs(kitDir()).filter(dir => dir.split('/').includes('__pycache__')), [], 'no __pycache__ folder')
  assert.deepEqual(onDisk.filter(path => path.endsWith('.pyc')), [], 'no bytecode')
  for (const local of KIT_LOCAL_FILES) assert.ok(!local.startsWith('aidlc/'), `${local} is outside kit/aidlc`)
})

/** Documentation domains (RFC 2606, RFC 6761) are placeholders, not anybody's address. */
const RESERVED = /@(?:[\w-]+\.)*(?:example\.(?:com|org|net)|example|test|invalid|localhost)$/iu
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/gu

test('no personal email address anywhere in the vendored tree', () => {
  const hits: string[] = []
  for (const path of walkFiles(kitDir())) {
    const text = readFileSync(join(kitDir(), ...path.split('/'))).toString('utf8')
    for (const match of text.matchAll(EMAIL)) if (!RESERVED.test(match[0])) hits.push(`${path}: ${match[0]}`)
  }
  assert.deepEqual(hits, [])
})

test('kit markers, version, licence and the byte-exact attribute file', () => {
  const manifest = readVendored()
  for (const marker of KIT_MARKERS) assert.ok(existsSync(join(kitDir(), ...marker.split('/'))), marker)
  assert.equal(hasKitMarkers(kitDir()), true)
  assert.equal(readKitVersion(kitDir()), manifest.version)
  const licence = readFileSync(join(kitDir(), 'LICENSE'), 'utf8')
  assert.match(licence, /^MIT License/u)
  assert.match(licence, /Copyright \(c\) AIDLC contributors/u)
  assert.match(readFileSync(join(kitDir(), '.gitattributes'), 'utf8'), /^\* -text$/mu)
})

test('the bundled lookup finds this kit from the built module folder (lib/) of the package', () => {
  assert.equal(bundledKitRoot(join(packageRoot(), 'lib', 'host.js')), kitDir())
})
