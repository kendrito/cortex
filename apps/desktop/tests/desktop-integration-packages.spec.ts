import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DESKTOP_INTEGRATIONS,
  isPythonCache,
  prepareDesktopPackageSet,
  readTarMembers,
  sealIntegrationTarball,
  sealLocalDependencySpecs,
  selectDesktopPackageClosure,
  verifyDesktopIntegrationTree,
  writeTarMembers,
  type PackedDesktopPackage,
} from '../scripts/prepare-package-set.ts'
import { readDesktopCorePackageSet } from '../src/core-package-set.ts'

const REPOSITORY_ROOT = resolve(import.meta.dirname, '..', '..', '..')
const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function temporary(): string {
  const root = mkdtempSync(join(tmpdir(), 'desktop-integrations-'))
  roots.push(root)
  return root
}

interface FixtureMember { path: string; body?: string | Buffer; type?: string }
interface Manifest { dependencies?: Record<string, string> }

function header(path: string, size: number, type: string): Buffer {
  const block = Buffer.alloc(512)
  block.write(path.slice(0, 100), 0, 100, 'utf8')
  block.write('0000644\0', 100, 'ascii')
  block.write('0000000\0', 108, 'ascii')
  block.write('0000000\0', 116, 'ascii')
  block.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 'ascii')
  block.write('00000000000\0', 136, 'ascii')
  block.fill(0x20, 148, 156)
  block.write(type, 156, 'ascii')
  block.write('ustar\0', 257, 'ascii')
  block.write('00', 263, 'ascii')
  let sum = 0
  for (const byte of block) sum += byte
  block.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii')
  return block
}

function padded(body: Buffer): Buffer {
  return Buffer.concat([body, Buffer.alloc((512 - (body.length % 512)) % 512)])
}

function paxRecord(key: string, value: string): Buffer {
  const text = ` ${key}=${value}\n`
  let length = text.length + 1
  while (`${length}${text}`.length !== length) length = `${length}${text}`.length
  return Buffer.from(`${length}${text}`)
}

/** A gzip ustar archive as npm writes it; paths over 100 bytes travel in a pax header. */
function tarball(members: readonly FixtureMember[]): Buffer {
  const chunks: Buffer[] = []
  for (const member of members) {
    const body = Buffer.from(member.body ?? '')
    if (member.path.length > 100) {
      const record = paxRecord('path', member.path)
      chunks.push(header('PaxHeader/long', record.length, 'x'), padded(record))
    }
    chunks.push(header(member.path, body.length, member.type ?? '0'), padded(body))
  }
  chunks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(chunks))
}

function manifestMember(manifest: Record<string, unknown>): FixtureMember {
  return { path: 'package/package.json', body: JSON.stringify(manifest) }
}

function writeTarball(directory: string, file: string, members: readonly FixtureMember[]): string {
  mkdirSync(directory, { recursive: true })
  const path = join(directory, file)
  writeFileSync(path, tarball(members))
  return path
}

function packed(name: string, manifest: Record<string, unknown> = {}): PackedDesktopPackage {
  return { tarball: `${name}.tgz`, manifest: { name, version: '1.0.0', ...manifest } }
}

describe('built-in integration list', () => {
  it('matches the integrations scripts/build-integrations.mjs builds, in order', () => {
    const source = readFileSync(join(REPOSITORY_ROOT, 'scripts', 'build-integrations.mjs'), 'utf8')
    const list = /const INTEGRATIONS = \[([\s\S]*?)\n\]/u.exec(source)?.[1] ?? ''
    expect([...list.matchAll(/\{ name: '([^']+)'/gu)].map(match => match[1])).toEqual([...DESKTOP_INTEGRATIONS])
  })
})

describe('local-path dependencies in the closure', () => {
  const roots = (webApp: Record<string, unknown>) => new Map<string, PackedDesktopPackage>([
    ['@cortex/cortex', packed('@cortex/cortex', { dependencies: { '@cortex/web-app': '1.0.0' } })],
    ['@cortex/desktop-host', packed('@cortex/desktop-host')],
    ['@cortex/web-app', packed('@cortex/web-app', webApp)],
  ])

  it('requires a link: dependency even though no workspace member names it', () => {
    const available = roots({ dependencies: { '@cortex/aidlc': 'link:../../../integrations/aidlc' } })
    expect(() => selectDesktopPackageClosure(available)).toThrow('@cortex/web-app requires unpacked package @cortex/aidlc')
    available.set('@cortex/aidlc', packed('@cortex/aidlc', { version: '0.1.0' }))
    expect(selectDesktopPackageClosure(available).map(entry => entry.manifest.name)).toContain('@cortex/aidlc')
  })

  it('requires an optional local-path dependency', () => {
    const available = roots({ optionalDependencies: { '@cortex/progress-board': 'file:../progress-board' } })
    expect(() => selectDesktopPackageClosure(available)).toThrow('requires unpacked package @cortex/progress-board')
  })

  it('rewrites local-path specs to the sealed member versions and leaves other specs alone', () => {
    const versions = new Map([['@cortex/aidlc', '0.1.0'], ['@cortex/memos-local-memory', '2.0.16-cortex.1']])
    const manifest = {
      name: '@cortex/memos-brain', version: '1.0.0',
      dependencies: { '@cortex/memos-local-memory': 'file:../memos', yaml: '2.6.1' },
      peerDependencies: { '@cortex/aidlc': 'link:../aidlc', react: '^18.3.1' },
    }
    const sealed = sealLocalDependencySpecs(manifest, versions)
    expect(sealed).toEqual({
      name: '@cortex/memos-brain', version: '1.0.0',
      dependencies: { '@cortex/memos-local-memory': '2.0.16-cortex.1', yaml: '2.6.1' },
      peerDependencies: { '@cortex/aidlc': '0.1.0', react: '^18.3.1' },
    })
    expect(manifest.dependencies['@cortex/memos-local-memory']).toBe('file:../memos')
    expect(sealLocalDependencySpecs({ name: 'plain', dependencies: { yaml: '2.6.1' } }, versions)).toBeUndefined()
    expect(() => sealLocalDependencySpecs({ name: 'x', dependencies: { other: 'link:../other' } }, versions))
      .toThrow('x names other by a local path the package set does not carry')
  })
})

describe('tarball rewriting', () => {
  it('replaces the manifest and drops members while keeping every other member byte for byte', () => {
    const root = temporary()
    const long = `package/kit/${'deep/'.repeat(24)}module.py`
    const source = writeTarball(root, 'source.tgz', [
      manifestMember({ name: 'a', version: '1.0.0' }),
      { path: 'package/kit/aidlc/cli/__main__.py', body: 'print("main")\n' },
      { path: 'package/kit/aidlc/cli/__pycache__/x.cpython-311.pyc', body: Buffer.from([1, 2, 3]) },
      { path: long, body: 'x = 1\n' },
    ])
    const members = readTarMembers(source)
    expect(members.map(member => member.path)).toEqual([
      'package/package.json', 'package/kit/aidlc/cli/__main__.py', 'package/kit/aidlc/cli/__pycache__/x.cpython-311.pyc', long,
    ])
    const rewritten = join(root, 'rewritten.tgz')
    writeFileSync(rewritten, writeTarMembers(members, { manifest: { name: 'a', version: '1.0.0', dependencies: { b: '2.0.0' } }, drop: isPythonCache }))
    const after = readTarMembers(rewritten)
    expect(after.map(member => member.path)).toEqual(['package/package.json', 'package/kit/aidlc/cli/__main__.py', long])
    expect(JSON.parse(after[0]!.data.toString('utf8'))).toEqual({ name: 'a', version: '1.0.0', dependencies: { b: '2.0.0' } })
    expect(after[1]!.header.equals(members[1]!.header)).toBe(true)
    expect(after[2]!.data.toString('utf8')).toBe('x = 1\n')
    // The rewritten manifest header carries a valid size and checksum.
    const manifestHeader = after[0]!.header
    expect(Number.parseInt(manifestHeader.subarray(124, 135).toString('ascii'), 8)).toBe(after[0]!.data.length)
    const declared = Number.parseInt(manifestHeader.subarray(148, 154).toString('ascii'), 8)
    const check = Buffer.from(manifestHeader)
    check.fill(0x20, 148, 156)
    expect(declared).toBe(check.reduce((sum, byte) => sum + byte, 0))
  })

  it('classifies Python caches', () => {
    expect(isPythonCache('package/kit/aidlc/cli/__pycache__/x.cpython-311.pyc')).toBe(true)
    expect(isPythonCache('kit\\aidlc\\__pycache__')).toBe(true)
    expect(isPythonCache('kit/aidlc/old.pyo')).toBe(true)
    expect(isPythonCache('kit/aidlc/cli/__main__.py')).toBe(false)
  })
})

describe('integration tarballs', () => {
  const aidlcManifest = { name: '@cortex/aidlc', version: '0.1.0', exports: { '.': './lib/host.js', './client': './lib/client.js', './package.json': './package.json' } }
  const kit = [
    'kit/aidlc/cli/__main__.py', 'kit/aidlc/cli/__init__.py', 'kit/VENDORED.json', 'kit/LICENSE',
    'vendor/tree-sitter/VENDORED.json', 'vendor/tree-sitter/web-tree-sitter.js',
    'vendor/graphify/VENDORED.json', 'vendor/graphify/run.py',
  ]

  it('drops Python caches and keeps the kit', () => {
    const root = temporary()
    const path = writeTarball(root, 'cortex-aidlc-0.1.0.tgz', [
      manifestMember(aidlcManifest),
      { path: 'package/lib/host.js', body: 'export {}' }, { path: 'package/lib/client.js', body: 'export {}' },
      ...kit.map(file => ({ path: `package/${file}`, body: file })),
      { path: 'package/kit/aidlc/cli/__pycache__/__main__.cpython-312.pyc', body: 'cache' },
    ])
    expect(sealIntegrationTarball('aidlc', path)).toBe('@cortex/aidlc')
    const paths = readTarMembers(path).map(member => member.path)
    expect(paths.some(isPythonCache)).toBe(false)
    expect(paths).toEqual(expect.arrayContaining(kit.map(file => `package/${file}`)))
  })

  it('rejects an unbuilt integration, a kit without its CLI, and packed links', () => {
    const root = temporary()
    const unbuilt = writeTarball(root, 'a.tgz', [manifestMember(aidlcManifest), ...kit.map(file => ({ path: `package/${file}` }))])
    expect(() => sealIntegrationTarball('aidlc', unbuilt)).toThrow('packed without lib/client.js, lib/host.js; run `pnpm run build:integrations` first')
    const noKit = writeTarball(root, 'b.tgz', [manifestMember(aidlcManifest), { path: 'package/lib/host.js' }, { path: 'package/lib/client.js' }])
    expect(() => sealIntegrationTarball('aidlc', noKit)).toThrow('kit/aidlc/cli/__main__.py')
    // The campaign indexer's vendored parsers ship with the kit.
    const noParsers = writeTarball(root, 'd.tgz', [
      manifestMember(aidlcManifest), { path: 'package/lib/host.js' }, { path: 'package/lib/client.js' },
      ...kit.filter(file => file.startsWith('kit/')).map(file => ({ path: `package/${file}` })),
    ])
    expect(() => sealIntegrationTarball('aidlc', noParsers)).toThrow('packed without vendor/tree-sitter/VENDORED.json, vendor/tree-sitter/web-tree-sitter.js, vendor/graphify/VENDORED.json, vendor/graphify/run.py')
    const linked = writeTarball(root, 'c.tgz', [
      manifestMember({ name: '@cortex/progress-board', version: '0.1.0', main: 'lib/index.js' }),
      { path: 'package/lib/index.js' }, { path: 'package/lib/shared', type: '2' },
    ])
    expect(() => sealIntegrationTarball('progress-board', linked)).toThrow('packs links: package/lib/shared')
  })
})

describe('sealed package set with integrations', () => {
  function inputs(root: string): { release: string; integrations: string } {
    const release = join(root, 'packed', 'cortex')
    writeTarball(release, 'cortex-cortex-1.0.0.tgz', [manifestMember({ name: '@cortex/cortex', version: '1.0.0', dependencies: { '@cortex/web-app': '1.0.0' } })])
    writeTarball(release, 'cortex-desktop-host-1.0.0.tgz', [
      manifestMember({ name: '@cortex/desktop-host', version: '1.0.0', dependencies: { '@cortex/cortex': '1.0.0' } }),
      { path: 'package/lib/index.js' }, { path: 'package/lib/cli.js' },
    ])
    writeTarball(release, 'cortex-web-app-1.0.0.tgz', [
      manifestMember({ name: '@cortex/web-app', version: '1.0.0', dependencies: {
        '@cortex/aidlc': 'link:../../../integrations/aidlc', '@cortex/memos-brain': 'link:../../../integrations/memos-brain', react: '^18.3.1',
      } }),
      { path: 'package/lib/index.js', body: 'export const web = 1\n' },
    ])
    const integrations = join(root, 'packed', 'integrations')
    writeTarball(integrations, 'cortex-aidlc-0.1.0.tgz', [manifestMember({ name: '@cortex/aidlc', version: '0.1.0' }), { path: 'package/kit/aidlc/cli/__main__.py' }])
    writeTarball(integrations, 'cortex-memos-brain-1.0.0.tgz', [manifestMember({
      name: '@cortex/memos-brain', version: '1.0.0', dependencies: { '@cortex/memos-local-memory': 'file:../memos' },
    })])
    writeTarball(integrations, 'cortex-memos-local-memory-2.0.16-cortex.1.tgz', [manifestMember({ name: '@cortex/memos-local-memory', version: '2.0.16-cortex.1' })])
    return { release, integrations }
  }

  it('makes every integration an ordinary sealed member and rewrites the local specs that name them', () => {
    const root = temporary()
    const { release, integrations } = inputs(root)
    const output = join(root, 'package-set')
    prepareDesktopPackageSet([release, integrations], output, ['@cortex/aidlc', '@cortex/memos-brain', '@cortex/memos-local-memory'])
    const packageSet = readDesktopCorePackageSet(output, '1.0.0')
    expect(packageSet.packages.map(entry => entry.name)).toEqual([
      '@cortex/aidlc', '@cortex/cortex', '@cortex/desktop-host', '@cortex/memos-brain', '@cortex/memos-local-memory', '@cortex/web-app',
    ])
    const sealedDir = join(output, 'desktop-packages')
    const web = readTarMembers(join(sealedDir, 'cortex-web-app-1.0.0.tgz'))
    expect((JSON.parse(web[0]!.data.toString('utf8')) as Manifest).dependencies).toEqual({ '@cortex/aidlc': '0.1.0', '@cortex/memos-brain': '1.0.0', react: '^18.3.1' })
    expect(web[1]!.data.toString('utf8')).toBe('export const web = 1\n')
    const brain = readTarMembers(join(sealedDir, 'cortex-memos-brain-1.0.0.tgz'))
    expect((JSON.parse(brain[0]!.data.toString('utf8')) as Manifest).dependencies).toEqual({ '@cortex/memos-local-memory': '2.0.16-cortex.1' })
    // Unchanged members are copied byte for byte; every record's integrity is that of the sealed file.
    expect(readFileSync(join(sealedDir, 'cortex-aidlc-0.1.0.tgz')).equals(readFileSync(join(integrations, 'cortex-aidlc-0.1.0.tgz')))).toBe(true)
    for (const record of packageSet.packages) {
      const body = readFileSync(join(sealedDir, record.file))
      expect(record.integrity).toBe(`sha512-${createHash('sha512').update(body).digest('base64')}`)
      expect(record.bytes).toBe(body.length)
    }
    expect(readdirSync(sealedDir)).toHaveLength(6)
  })

  it('refuses a required integration that no shipped package reaches', () => {
    const root = temporary()
    const { release, integrations } = inputs(root)
    writeTarball(integrations, 'cortex-progress-board-0.1.0.tgz', [manifestMember({ name: '@cortex/progress-board', version: '0.1.0' })])
    expect(() => { prepareDesktopPackageSet([release, integrations], join(root, 'out'), ['@cortex/aidlc', '@cortex/progress-board']) })
      .toThrow('no shipped package depends on @cortex/progress-board')
  })

  it('refuses a release whose web bundle names an integration that was not packed', () => {
    const root = temporary()
    const { release } = inputs(root)
    expect(() => { prepareDesktopPackageSet([release], join(root, 'out')) }).toThrow('requires unpacked package @cortex/aidlc')
  })
})

describe('installed integrations in the runtime tree', () => {
  function fixture() {
    const root = temporary()
    const integrationsRoot = join(root, 'integrations')
    const runtime = join(root, 'runtime')
    const names: Record<string, string> = {
      memos: '@cortex/memos-local-memory', 'memos-brain': '@cortex/memos-brain', 'progress-board': '@cortex/progress-board',
      aidlc: '@cortex/aidlc', 'skills-manager': '@michengai/dsh-skills-manager',
    }
    const records = DESKTOP_INTEGRATIONS.map(folder => ({ name: names[folder]!, version: '1.0.0' }))
    for (const folder of DESKTOP_INTEGRATIONS) {
      const name = names[folder]!
      mkdirSync(join(integrationsRoot, folder), { recursive: true })
      writeFileSync(join(integrationsRoot, folder, 'package.json'), JSON.stringify({ name, version: '1.0.0' }))
      const installed = join(runtime, 'node_modules', ...name.split('/'))
      mkdirSync(installed, { recursive: true })
      writeFileSync(join(installed, 'package.json'), JSON.stringify({ name, version: '1.0.0' }))
    }
    const kitRoot = join(runtime, 'node_modules', '@cortex', 'aidlc')
    for (const file of [
      'kit/aidlc/cli/__main__.py', 'kit/aidlc/cli/__init__.py', 'kit/VENDORED.json', 'kit/LICENSE',
      'vendor/tree-sitter/VENDORED.json', 'vendor/tree-sitter/web-tree-sitter.js',
      'vendor/graphify/VENDORED.json', 'vendor/graphify/run.py',
    ]) {
      mkdirSync(dirname(join(kitRoot, file)), { recursive: true })
      writeFileSync(join(kitRoot, file), file)
    }
    return { integrationsRoot, runtime, records, kitRoot }
  }

  it('accepts all five integrations installed as real files at their sealed versions', () => {
    const { integrationsRoot, runtime, records } = fixture()
    expect(verifyDesktopIntegrationTree(runtime, records, integrationsRoot)).toEqual(records.map(record => record.name))
  })

  it('rejects a missing record, a version drift, a missing kit file and Python caches', () => {
    const first = fixture()
    expect(() => verifyDesktopIntegrationTree(first.runtime, first.records.filter(record => record.name !== '@cortex/progress-board'), first.integrationsRoot))
      .toThrow('omits integration @cortex/progress-board')
    expect(() => verifyDesktopIntegrationTree(first.runtime, first.records.map(record => ({ ...record, version: '2.0.0' })), first.integrationsRoot))
      .toThrow('installed as 1.0.0 but sealed as 2.0.0')
    rmSync(join(first.kitRoot, 'kit', 'aidlc', 'cli', '__main__.py'))
    expect(() => verifyDesktopIntegrationTree(first.runtime, first.records, first.integrationsRoot)).toThrow('missing kit/aidlc/cli/__main__.py')
    const parsers = fixture()
    rmSync(join(parsers.kitRoot, 'vendor', 'tree-sitter', 'web-tree-sitter.js'))
    expect(() => verifyDesktopIntegrationTree(parsers.runtime, parsers.records, parsers.integrationsRoot)).toThrow('missing vendor/tree-sitter/web-tree-sitter.js')
    const second = fixture()
    mkdirSync(join(second.kitRoot, 'kit', 'aidlc', 'cli', '__pycache__'))
    expect(() => verifyDesktopIntegrationTree(second.runtime, second.records, second.integrationsRoot)).toThrow('Python caches')
  })
})
