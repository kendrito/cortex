// Graphify ships with Cortex: checksummed, offline, and reached through the kit without any download.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { kitDir, packageRoot, walkFiles } from './helpers.js'

const bundle = join(packageRoot(), 'vendor', 'graphify')
const manifest = JSON.parse(readFileSync(join(bundle, 'VENDORED.json'), 'utf8')) as {
  files: Record<string, string>; wheels: { path: string; platform: string; python: string; sha256: string }[]; packages: { name: string; licenseFile: string }[]
}

test('every bundled file matches its recorded checksum and nothing else is shipped', () => {
  const onDisk = walkFiles(bundle).filter(path => path !== 'VENDORED.json' && path !== '.gitattributes')
  assert.deepEqual(onDisk.sort(), Object.keys(manifest.files).sort())
  for (const [path, digest] of Object.entries(manifest.files)) {
    assert.equal(createHash('sha256').update(readFileSync(join(bundle, ...path.split('/')))).digest('hex'), digest, path)
  }
  for (const entry of manifest.packages) assert.ok(existsSync(join(bundle, entry.licenseFile)), `licence of ${entry.name}`)
})

test('the launcher and the helper in the bundle are the reviewed sources', () => {
  for (const [source, copy] of [['run.py', 'run.py'], ['_similarity.py', 'python/graphify/_similarity.py']] as const) {
    assert.deepEqual(readFileSync(join(bundle, ...copy.split('/'))), readFileSync(join(packageRoot(), 'scripts', 'graphify', source)))
  }
})

test('every supported platform has every parser for every supported Python', () => {
  for (const platform of ['win-x64', 'linux-x64', 'mac-arm64']) {
    const rows = manifest.wheels.filter(row => row.platform === platform)
    assert.deepEqual(rows.map(row => row.python).filter(python => python !== 'any').sort(), ['cp311', 'cp312', 'cp313', 'cp314'])
    assert.equal(rows.filter(row => row.python === 'any').length, 25)
  }
})

test('nothing in the kit or the bundle installs from a package index or loads page scripts from the internet', () => {
  const install = readFileSync(join(kitDir(), 'aidlc', 'cli', 'commands', 'install.py'), 'utf8')
  assert.doesNotMatch(install, /"pip"|pip install|https?:\/\/(?!graphify\.net)/u)
  for (const path of Object.keys(manifest.files).filter(file => file.startsWith('python/'))) {
    const text = readFileSync(join(bundle, ...path.split('/')), 'utf8')
    assert.doesNotMatch(text, /pip3? install|<script src="https?:|openrouter|api\.openai\.com|api\.anthropic\.com|api\.deepseek\.com|generativelanguage\.googleapis/u, path)
  }
})

const python = ['python', 'python3'].find((command) => {
  const probe = spawnSync(command, ['-c', 'import sys; print("%d.%d" % sys.version_info[:2])'], { encoding: 'utf8' })
  return probe.status === 0 && /^3\.1[1-4]$/u.test(probe.stdout.trim())
})

test('the kit runs the bundle offline and refuses every command that would go online', { skip: python === undefined }, () => {
  const root = mkdtempSync(join(tmpdir(), 'aidlc-graphify-'))
  try {
    const cli = (...args: string[]) => spawnSync(python!, ['-I', '-S', '-B', '-X', 'utf8', join(kitDir(), 'aidlc', 'cli'), '--root', root, ...args], {
      encoding: 'utf8', env: { ...process.env, AIDLC_GRAPHIFY_CACHE: join(root, 'cache'), AIDLC_GRAPHIFY_HOME: undefined },
    })
    writeFileSync(join(root, 'sample.py'), 'def first():\n    second()\n\n\ndef second():\n    pass\n')
    writeFileSync(join(root, 'sample.go'), 'package main\n\nfunc main() { helper() }\nfunc helper() {}\n')
    const checked = cli('install', 'graphify')
    assert.equal(checked.status, 0, checked.stderr)
    assert.match(checked.stdout, /graphify 0\.8\.13[\s\S]*nothing to download/u)
    assert.equal(cli('graphify', 'update', '.').status, 0)
    const graph = JSON.parse(readFileSync(join(root, 'graphify-out', 'graph.json'), 'utf8')) as { nodes: { label: string }[]; links: unknown[] }
    const labels = graph.nodes.map(node => node.label)
    for (const label of ['first()', 'second()', 'main()', 'helper()']) assert.ok(labels.includes(label), `${label} in ${labels.join(', ')}`)
    assert.equal(cli('graphify', 'tree').status, 0)
    for (const page of readdirSync(join(root, 'graphify-out')).filter(name => name.endsWith('.html'))) {
      assert.doesNotMatch(readFileSync(join(root, 'graphify-out', page), 'utf8'), /(?:src|href)="https?:/u, page)
    }
    for (const args of [['clone', 'https://github.com/a/b'], ['add', 'https://example.com'], ['extract', '.'], ['prs'], ['claude', 'install'], ['hook', 'install'], ['export', 'neo4j']]) {
      const refused = cli('graphify', ...args)
      assert.equal(refused.status, 2, args.join(' '))
      assert.match(refused.stderr, /not available in Cortex/u)
    }
    const guarded = spawnSync(python!, ['-c', [
      'import importlib.util, socket, subprocess, sys',
      'spec = importlib.util.spec_from_file_location("bundle", sys.argv[1]); bundle = importlib.util.module_from_spec(spec); spec.loader.exec_module(bundle)',
      'def refused(call):',
      '    try: call()',
      '    except PermissionError: return True',
      '    return False',
      'assert refused(lambda: socket.create_connection(("1.1.1.1", 443), 1))',
      'assert refused(lambda: socket.getaddrinfo("example.com", 443))',
      'assert refused(lambda: subprocess.run(["git", "clone", "https://github.com/a/b"]))',
      'assert refused(lambda: subprocess.run(["curl", "https://example.com"]))',
    ].join('\n'), join(bundle, 'run.py')], { encoding: 'utf8' })
    assert.equal(guarded.status, 0, guarded.stderr)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
