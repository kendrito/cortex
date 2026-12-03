import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type { Stats } from 'node:fs'
import type { Configuration } from 'app-builder-lib'
import { getFileMatchers } from 'app-builder-lib/out/fileMatcher.js'
import { readAsar } from 'app-builder-lib/out/asar/asar.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AIDLC_KIT_UNPACK_PATTERN,
  AIDLC_GRAPHIFY_UNPACK_PATTERN,
  AIDLC_TREE_SITTER_UNPACK_PATTERN,
  bundledKitFound,
  debuggerPage,
  describeKitBlock,
  desktopStateRoute,
  evaluateReply,
  findPython,
  packedKitVersion,
  readKitVersion,
  routeReached,
  smokePackedApp,
  verifyAidlcKitUnpack,
  verifyVendoredKit,
  verifyVendoredTreeSitter,
} from '../scripts/aidlc-kit-unpack.mjs'
import { createElectronBuilderConfig } from '../scripts/electron-builder-config.mjs'

vi.mock('../scripts/windows-sign.mjs', async importOriginal => ({
  ...await importOriginal<typeof import('../scripts/windows-sign.mjs')>(),
  createWindowsTokenSigner: () => async () => {},
  installWindowsNsisBootstrapSigner: () => {},
  resolveWindowsUpdatePublisher: () => 'Fixture Publisher',
}))

const REPOSITORY_ROOT = resolve(import.meta.dirname, '..', '..', '..')
const require = createRequire(import.meta.url)
/** The state route's kit block when the packed Host found its bundled kit (runtime.ts stateOf/kitBlock). */
const BUNDLED = { ok: true, version: '9.9.9', source: 'bundled', python: '3.12.4', warning: null, as_of: null, reason: null }
// The locked builder omits declarations for its AsarPackager implementation.
const { AsarPackager } = require('app-builder-lib/out/asar/asarUtil.js') as {
  AsarPackager: new (packager: object, configuration: object) => {
    pack(files: { src: string; destination: string; files: string[]; metadata: Map<string, Stats> }[]): Promise<void>
  }
}
const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

const KIT_FILES: Record<string, string> = {
  'aidlc/cli/__main__.py': 'import sys\nprint("aidlc 9.9.9")\n',
  'aidlc/cli/__init__.py': '__version__ = "9.9.9"\n',
  'aidlc/templates/plan.md': '# Plan\n',
  'LICENSE': 'MIT\n',
}

const TREE_SITTER_FILES: Record<string, string> = {
  'web-tree-sitter.js': 'export const Parser = {}\n',
  'tree-sitter-c.wasm': 'wasm',
  'LICENSE.web-tree-sitter': 'MIT\n',
}

function sha256(body: string): string {
  return createHash('sha256').update(body).digest('hex')
}

/** The tree-sitter VENDORED.json shape (integrations/aidlc/vendor/tree-sitter/VENDORED.json). */
function treeSitterManifest(): string {
  return JSON.stringify({
    packages: [
      { name: 'web-tree-sitter', licenseFile: 'LICENSE.web-tree-sitter', licenseSha256: sha256(TREE_SITTER_FILES['LICENSE.web-tree-sitter']!),
        files: [{ path: 'web-tree-sitter.js', sha256: sha256(TREE_SITTER_FILES['web-tree-sitter.js']!) }] },
      { name: 'tree-sitter-c', files: [{ path: 'tree-sitter-c.wasm', sha256: sha256(TREE_SITTER_FILES['tree-sitter-c.wasm']!) }] },
    ],
  })
}

async function fixture(options: { withAidlc?: boolean; withTreeSitter?: boolean; withGraphify?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'aidlc-kit-unpack-'))
  roots.push(root)
  const appDir = join(root, 'app')
  // The real prepared tree sits under a dot folder of the app directory.
  const source = join(appDir, '.desktop-build', 'targets', 'win-x64', 'cortex')
  const resources = join(root, 'output', 'resources')
  await mkdir(resources, { recursive: true })
  const aidlc = join(source, 'node_modules', '@cortex', 'aidlc')
  const write = async (path: string, body: string) => {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, body)
  }
  await write(join(source, 'node_modules', 'other', 'index.js'), 'export {}')
  if (options.withAidlc !== false) {
    await write(join(aidlc, 'package.json'), JSON.stringify({ name: '@cortex/aidlc', version: '0.1.0' }))
    await write(join(aidlc, 'lib', 'host.js'), 'export {}')
    const vendored: Record<string, string> = {}
    for (const [file, body] of Object.entries(KIT_FILES)) {
      await write(join(aidlc, 'kit', ...file.split('/')), body)
      if (file.startsWith('aidlc/')) vendored[file] = createHash('sha256').update(body).digest('hex')
    }
    await write(join(aidlc, 'kit', 'VENDORED.json'), JSON.stringify({ name: 'aidlc-kit', version: '9.9.9', files: vendored }))
    if (options.withTreeSitter !== false) {
      for (const [file, body] of Object.entries(TREE_SITTER_FILES)) await write(join(aidlc, 'vendor', 'tree-sitter', file), body)
      await write(join(aidlc, 'vendor', 'tree-sitter', 'VENDORED.json'), treeSitterManifest())
    }
    if (options.withGraphify !== false) {
      await write(join(aidlc, 'vendor', 'graphify', 'run.py'), 'print()')
      await write(join(aidlc, 'vendor', 'graphify', 'VENDORED.json'), '{}')
    }
  }
  return { root, appDir, source, resources, kit: join(aidlc, 'kit'), treeSitter: join(aidlc, 'vendor', 'tree-sitter') }
}

async function packageFixture(input: Awaited<ReturnType<typeof fixture>>, asarUnpack: string[]) {
  const config = { files: [{ from: input.source, to: 'cortex', filter: ['**/*'] }], asarUnpack } satisfies Configuration
  const destination = join(input.resources, 'app')
  const matchers = getFileMatchers(config, 'asarUnpack', destination, {
    defaultSrc: input.appDir, globalOutDir: dirname(input.resources), customBuildOptions: {},
    macroExpander: value => value.replaceAll('${arch}', 'x64'),
  })!
  const files: string[] = []
  const metadata = new Map<string, Stats>()
  async function visit(directory: string): Promise<void> {
    for (const name of await readdir(directory)) {
      const file = join(directory, name)
      const stat = await lstat(file)
      if (stat.isDirectory()) await visit(file)
      else { files.push(file); metadata.set(file, stat) }
    }
  }
  await visit(input.source)
  await new AsarPackager({ info: { getWorkspaceRoot: async () => input.root } }, {
    defaultDestination: destination, resourcePath: input.resources, options: {}, unpackPattern: matchers[0]!.createFilter(),
  }).pack([{ src: input.source, destination: join(destination, 'cortex'), files, metadata }])
}

function windowsConfig() {
  return createElectronBuilderConfig({
    CORTEX_DESKTOP_APP_ID: 'com.example.kit', CORTEX_DESKTOP_MANDATORY_UPDATE_TEST_ORIGIN: 'https://policy.example.com',
    CORTEX_DESKTOP_MANDATORY_UPDATE_CONFIG: JSON.stringify({ allowedAuthOrigins: ['https://login.example.com'] }),
    CORTEX_DESKTOP_UNSIGNED: '1',
  }, 'win32', 'x64')
}

describe('AIDLC kit unpack', () => {
  it('the builder configuration unpacks the kit and keeps the rest of the integration in the archive', async () => {
    const config = windowsConfig()
    expect(config.asarUnpack).toContain(AIDLC_KIT_UNPACK_PATTERN)
    expect(config.asarUnpack).toContain(AIDLC_TREE_SITTER_UNPACK_PATTERN)
    expect(config.asarUnpack).toContain(AIDLC_GRAPHIFY_UNPACK_PATTERN)
    const input = await fixture()
    await packageFixture(input, [...config.asarUnpack])
    const files = await verifyAidlcKitUnpack(input.source, input.resources, { required: true })
    expect(files.map(file => file.split('\\').join('/'))).toEqual(['LICENSE', 'VENDORED.json', 'aidlc/cli/__init__.py', 'aidlc/cli/__main__.py', 'aidlc/templates/plan.md'])
    const archive = await readAsar(join(input.resources, 'app.asar'))
    expect(archive.getFile(join('cortex', 'node_modules', '@cortex', 'aidlc', 'lib', 'host.js')).unpacked).not.toBe(true)
    expect(archive.getFile(join('cortex', 'node_modules', '@cortex', 'aidlc', 'kit', 'aidlc', 'cli', '__main__.py')).unpacked).toBe(true)
    expect(archive.getFile(join('cortex', 'node_modules', '@cortex', 'aidlc', 'vendor', 'tree-sitter', 'web-tree-sitter.js')).unpacked).toBe(true)
    const unpackedParsers = join(input.resources, 'app.asar.unpacked', 'cortex', 'node_modules', '@cortex', 'aidlc', 'vendor', 'tree-sitter')
    await expect(verifyVendoredTreeSitter(unpackedParsers)).resolves.toEqual({ packages: 2, files: 3 })
  }, 60_000)

  it('rejects tree-sitter files left inside the archive or changed, and a missing tree-sitter folder when required', async () => {
    const inline = await fixture()
    await packageFixture(inline, [AIDLC_KIT_UNPACK_PATTERN])
    await expect(verifyAidlcKitUnpack(inline.source, inline.resources)).rejects.toThrow('AIDLC tree-sitter: file must be unpacked from app.asar')
    const changed = await fixture()
    await packageFixture(changed, [AIDLC_KIT_UNPACK_PATTERN, AIDLC_TREE_SITTER_UNPACK_PATTERN, AIDLC_GRAPHIFY_UNPACK_PATTERN])
    const unpacked = join(changed.resources, 'app.asar.unpacked', 'cortex', 'node_modules', '@cortex', 'aidlc', 'vendor', 'tree-sitter')
    await writeFile(join(unpacked, 'web-tree-sitter.js'), 'export {}\n')
    await expect(verifyAidlcKitUnpack(changed.source, changed.resources)).rejects.toThrow('AIDLC tree-sitter: bytes changed: web-tree-sitter.js')
    await expect(verifyVendoredTreeSitter(unpacked)).rejects.toThrow('AIDLC tree-sitter: vendored file changed: web-tree-sitter.js')
    // An older prepared tree without the folder: only the packaging path requires it.
    const bare = await fixture({ withTreeSitter: false })
    await packageFixture(bare, [AIDLC_KIT_UNPACK_PATTERN, AIDLC_TREE_SITTER_UNPACK_PATTERN, AIDLC_GRAPHIFY_UNPACK_PATTERN])
    await expect(verifyAidlcKitUnpack(bare.source, bare.resources, { required: true })).rejects.toThrow('AIDLC tree-sitter: the prepared integration has no vendor/tree-sitter folder')
    await expect(verifyAidlcKitUnpack(bare.source, bare.resources)).resolves.toHaveLength(Object.keys(KIT_FILES).length + 1)
  }, 90_000)

  it('rejects Graphify left inside the archive, and a missing Graphify folder when required', async () => {
    const inline = await fixture()
    await packageFixture(inline, [AIDLC_KIT_UNPACK_PATTERN, AIDLC_TREE_SITTER_UNPACK_PATTERN])
    await expect(verifyAidlcKitUnpack(inline.source, inline.resources)).rejects.toThrow('AIDLC Graphify: file must be unpacked from app.asar')
    const bare = await fixture({ withGraphify: false })
    await packageFixture(bare, [AIDLC_KIT_UNPACK_PATTERN, AIDLC_TREE_SITTER_UNPACK_PATTERN, AIDLC_GRAPHIFY_UNPACK_PATTERN])
    await expect(verifyAidlcKitUnpack(bare.source, bare.resources, { required: true })).rejects.toThrow('AIDLC Graphify: the prepared integration has no vendor/graphify folder')
    await expect(verifyAidlcKitUnpack(bare.source, bare.resources)).resolves.toHaveLength(Object.keys(KIT_FILES).length + 1)
  }, 90_000)

  it('checks the vendored tree-sitter files against their VENDORED.json, the real folder included', async () => {
    const input = await fixture()
    await expect(verifyVendoredTreeSitter(input.treeSitter)).resolves.toEqual({ packages: 2, files: 3 })
    await rm(join(input.treeSitter, 'LICENSE.web-tree-sitter'))
    await expect(verifyVendoredTreeSitter(input.treeSitter)).rejects.toThrow('AIDLC tree-sitter: vendored file missing: LICENSE.web-tree-sitter')
    await writeFile(join(input.treeSitter, 'VENDORED.json'), JSON.stringify({ packages: [] }))
    await expect(verifyVendoredTreeSitter(input.treeSitter)).rejects.toThrow('AIDLC tree-sitter: VENDORED.json lists no packages')
    const real = join(REPOSITORY_ROOT, 'integrations', 'aidlc', 'vendor', 'tree-sitter')
    const manifest = JSON.parse(await readFile(join(real, 'VENDORED.json'), 'utf8')) as { packages: { files: unknown[]; licenseFile?: string }[] }
    const files = manifest.packages.reduce((total, entry) => total + entry.files.length + (entry.licenseFile === undefined ? 0 : 1), 0)
    await expect(verifyVendoredTreeSitter(real)).resolves.toEqual({ packages: manifest.packages.length, files })
  })

  it('rejects a kit left inside the archive', async () => {
    const input = await fixture()
    await packageFixture(input, ['**/*.node'])
    await expect(verifyAidlcKitUnpack(input.source, input.resources)).rejects.toThrow('file must be unpacked from app.asar')
  }, 60_000)

  it.each(['changed', 'missing', 'extra'] as const)('rejects %s unpacked kit bytes', async (state) => {
    const input = await fixture()
    await packageFixture(input, [AIDLC_KIT_UNPACK_PATTERN, AIDLC_TREE_SITTER_UNPACK_PATTERN, AIDLC_GRAPHIFY_UNPACK_PATTERN])
    const unpacked = join(input.resources, 'app.asar.unpacked', 'cortex', 'node_modules', '@cortex', 'aidlc', 'kit')
    if (state === 'changed') await writeFile(join(unpacked, 'aidlc', 'cli', '__init__.py'), '__version__ = "0"\n')
    if (state === 'missing') await rm(join(unpacked, 'LICENSE'))
    if (state === 'extra') await writeFile(join(unpacked, 'aidlc', 'stray.md'), 'stray')
    await expect(verifyAidlcKitUnpack(input.source, input.resources)).rejects.toThrow({
      changed: 'bytes changed: aidlc', missing: 'expected a real file: LICENSE', extra: 'unexpected unpacked file(s)',
    }[state])
  }, 60_000)

  it('rejects Python caches in the prepared kit, and a tree without the integration when it is required', async () => {
    const input = await fixture()
    await mkdir(join(input.kit, 'aidlc', 'cli', '__pycache__'))
    await writeFile(join(input.kit, 'aidlc', 'cli', '__pycache__', '__main__.cpython-312.pyc'), 'cache')
    await packageFixture(input, [AIDLC_KIT_UNPACK_PATTERN])
    await expect(verifyAidlcKitUnpack(input.source, input.resources)).rejects.toThrow('Python caches are not allowed')
    const bare = await fixture({ withAidlc: false })
    await packageFixture(bare, [AIDLC_KIT_UNPACK_PATTERN])
    await expect(verifyAidlcKitUnpack(bare.source, bare.resources, { required: true })).rejects.toThrow('the prepared runtime has no AIDLC integration')
    await expect(verifyAidlcKitUnpack(bare.source, bare.resources)).resolves.toEqual([])
  }, 60_000)

  it('accepts a packed kit without the empty placeholders its VENDORED.json lists', async () => {
    const input = await fixture()
    const manifest = JSON.parse(await readFile(join(input.kit, 'VENDORED.json'), 'utf8')) as { files: Record<string, string> }
    manifest.files['aidlc/templates/.gitkeep'] = sha256('')
    await writeFile(join(input.kit, 'VENDORED.json'), JSON.stringify(manifest))
    await expect(verifyVendoredKit(input.kit, { packed: true })).resolves.toEqual({ version: '9.9.9', files: 3 })
    await expect(verifyVendoredKit(input.kit)).rejects.toThrow('vendored file missing: aidlc/templates/.gitkeep')
    // A placeholder with content, or one whose folder is gone, is a missing kit file.
    manifest.files['aidlc/gone/.gitkeep'] = sha256('')
    await writeFile(join(input.kit, 'VENDORED.json'), JSON.stringify(manifest))
    await expect(verifyVendoredKit(input.kit, { packed: true })).rejects.toThrow('vendored file missing: aidlc/gone/.gitkeep')
    delete manifest.files['aidlc/gone/.gitkeep']
    manifest.files['aidlc/templates/.gitkeep'] = sha256('x')
    await writeFile(join(input.kit, 'VENDORED.json'), JSON.stringify(manifest))
    await expect(verifyVendoredKit(input.kit, { packed: true })).rejects.toThrow('vendored file missing: aidlc/templates/.gitkeep')
  })

  it('checks the kit against its VENDORED.json hashes and reads its version', async () => {
    const input = await fixture()
    await expect(verifyVendoredKit(input.kit)).resolves.toEqual({ version: '9.9.9', files: 3 })
    await expect(readKitVersion(input.kit)).resolves.toBe('9.9.9')
    await writeFile(join(input.kit, 'aidlc', 'templates', 'plan.md'), '# Changed\n')
    await expect(verifyVendoredKit(input.kit)).rejects.toThrow('vendored file changed: aidlc/templates/plan.md')
  })

  it('counts only answers from the route itself as the desktop shell reaching /api/aidlc/state', () => {
    const noSession = { ok: false, code: 'no-session', message: 'No live session with that id.' }
    expect(routeReached({ status: 404, session: undefined }, noSession, undefined)).toBe(true)
    // With no session named the route sends the host facts; a bare 200 from anything else does not count.
    expect(routeReached({ status: 200, session: undefined }, { ok: true, session: null, enabled: true, epoch: 'e1' }, undefined)).toBe(true)
    expect(routeReached({ status: 200, session: undefined }, { ok: true }, undefined)).toBe(false)
    // A 404 from anything but the route (a missing forward, another plugin) does not count.
    expect(routeReached({ status: 404, session: undefined }, { ok: false }, undefined)).toBe(false)
    expect(routeReached({ status: 404, session: undefined }, 'Not Found', undefined)).toBe(false)
    // With a requested session only a resolved session answered with 200 and ok:true counts.
    expect(routeReached({ status: 200, session: 'a' }, { ok: true, kit: BUNDLED }, 'auto')).toBe(true)
    expect(routeReached({ status: 404, session: undefined }, noSession, 'auto')).toBe(false)
    expect(routeReached({ status: 200, session: 'a' }, { ok: false, kit: BUNDLED }, 'a')).toBe(false)
    expect(routeReached({ status: 500, session: 'a' }, { ok: true, kit: BUNDLED }, 'a')).toBe(false)
    expect(routeReached({ status: 200, session: undefined }, { ok: true, kit: BUNDLED }, 'auto')).toBe(false)
  })

  it('requires the packed Host to have found its bundled kit when a session was requested', () => {
    const answer = { status: 200, session: 'a' }
    expect(routeReached(answer, { ok: true, kit: BUNDLED }, 'a')).toBe(true)
    // No kit block, or a kit the Host did not find.
    expect(routeReached(answer, { ok: true }, 'a')).toBe(false)
    expect(routeReached(answer, { ok: true, kit: null }, 'a')).toBe(false)
    const notFound = { code: 'kit-not-found', message: 'No AIDLC kit was found.' }
    expect(routeReached(answer, { ok: true, kit: { ...BUNDLED, ok: false, source: 'none', reason: notFound } }, 'a')).toBe(false)
    expect(routeReached(answer, { ok: true, kit: { ...BUNDLED, ok: false } }, 'a')).toBe(false)
    // A kit from the person's setting or AIDLC_KIT does not prove the bundled kit is found.
    expect(routeReached(answer, { ok: true, kit: { ...BUNDLED, source: 'setting' } }, 'a')).toBe(false)
    expect(routeReached(answer, { ok: true, kit: { ...BUNDLED, source: 'env' } }, 'a')).toBe(false)
    // A legacy-folder fallback reports bundled with a kit-bundled-* warning: the unpacked kit was not found.
    const missing = { code: 'kit-bundled-missing', message: 'The bundled AIDLC kit is missing from this installation.' }
    expect(routeReached(answer, { ok: true, kit: { ...BUNDLED, warning: missing } }, 'a')).toBe(false)
    expect(routeReached(answer, { ok: true, kit: { ...BUNDLED, warning: undefined } }, 'a')).toBe(true)
  })

  it('names the kit source and its reason or warning for a failed route check', () => {
    expect(describeKitBlock({ ok: true, kit: BUNDLED })).toBe('kit.ok true, kit.source bundled, no reason or warning')
    const notFound = { code: 'kit-not-found', message: 'No AIDLC kit was found.' }
    expect(describeKitBlock({ ok: true, kit: { ...BUNDLED, ok: false, source: 'none', reason: notFound } }))
      .toBe('kit.ok false, kit.source none, kit-not-found: No AIDLC kit was found.')
    const missing = { code: 'kit-bundled-missing', message: 'The bundled kit is missing.' }
    expect(describeKitBlock({ ok: true, kit: { ...BUNDLED, warning: missing } }))
      .toBe('kit.ok true, kit.source bundled, kit-bundled-missing: The bundled kit is missing.')
    expect(describeKitBlock({ ok: true })).toBe('no kit block in the answer')
    expect(describeKitBlock(undefined)).toBe('no kit block in the answer')
  })

  it('reads the debugging protocol reply to the state evaluation and names every failure', () => {
    const answer = JSON.stringify({ status: 200, body: '{}', session: 'a' })
    expect(evaluateReply({ id: 1, result: { result: { type: 'string', value: answer } } })).toBe(answer)
    // Events and replies to other calls are not the answer.
    expect(evaluateReply({ method: 'Runtime.consoleAPICalled', params: {} })).toBeUndefined()
    expect(evaluateReply({ id: 2, result: { result: { value: answer } } })).toBeUndefined()
    expect(evaluateReply(null)).toBeUndefined()
    // A protocol error (the page navigated, the target closed) rejects with its own message.
    expect(() => evaluateReply({ id: 1, error: { code: -32000, message: 'Inspected target navigated or closed' } }))
      .toThrow('AIDLC state: Inspected target navigated or closed')
    // A rejected evaluation names the real error, not only CDP's generic text.
    const rejected = {
      id: 1,
      result: {
        result: { type: 'object', subtype: 'error' },
        exceptionDetails: { text: 'Uncaught (in promise)', exception: { description: 'TypeError: Failed to fetch' } },
      },
    }
    expect(() => evaluateReply(rejected)).toThrow('AIDLC state: Uncaught (in promise) TypeError: Failed to fetch')
    expect(() => evaluateReply({ id: 1, result: { exceptionDetails: { text: 'Uncaught' } } })).toThrow('AIDLC state: Uncaught')
    // A reply without a string value is no answer (never JSON.parse of "undefined").
    expect(() => evaluateReply({ id: 1, result: { result: { type: 'undefined' } } })).toThrow('AIDLC state: the page returned no answer')
    expect(() => evaluateReply({ id: 1 })).toThrow('AIDLC state: the page returned no answer')
  })

  it('picks the shell page from the DevTools target list and names a page held by another debugger', () => {
    const socket = 'ws://127.0.0.1:9222/devtools/page/A'
    const page = { type: 'page', url: 'cortex-app://app/session/1', webSocketDebuggerUrl: socket }
    const others = [{ type: 'service_worker', url: 'cortex-app://app/sw.js' }, { type: 'page', url: 'devtools://devtools/x', webSocketDebuggerUrl: 'ws://x' }]
    expect(debuggerPage([...others, page])).toBe(page)
    expect(() => debuggerPage(others)).toThrow('AIDLC state: no cortex-app://app/ page is open in the desktop shell')
    // Chromium drops the socket address while DevTools (or another client) is attached to the page.
    const attached = { type: 'page', url: 'cortex-app://app/' }
    expect(() => debuggerPage([attached])).toThrow('AIDLC state: the cortex-app page is already attached to another debugger (close DevTools)')
    expect(() => debuggerPage([{ ...attached, webSocketDebuggerUrl: '' }])).toThrow('already attached to another debugger')
    expect(() => debuggerPage({ targets: [] })).toThrow('AIDLC state: the DevTools endpoint returned no target list')
    expect(() => debuggerPage([null, page])).not.toThrow()
  })

  it('bounds the DevTools target list read and names a port where no endpoint answered', async () => {
    const calls: { url: string; signal: unknown }[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { signal?: unknown }) => {
      calls.push({ url, signal: init?.signal })
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
    }))
    try {
      await expect(desktopStateRoute(9, undefined)).rejects.toThrow('AIDLC state: no DevTools endpoint answered on port 9')
      expect(calls.map(call => call.url)).toEqual(['http://127.0.0.1:9/json/list'])
      expect(calls[0]!.signal).toBeInstanceOf(AbortSignal)
      // Another local service on the port: an error status or a body that is not JSON.
      vi.stubGlobal('fetch', vi.fn(async () => new Response('busy', { status: 503 })))
      await expect(desktopStateRoute(9, undefined)).rejects.toThrow('AIDLC state: no DevTools endpoint answered on port 9 (HTTP 503)')
      vi.stubGlobal('fetch', vi.fn(async () => new Response('<html></html>', { status: 200 })))
      await expect(desktopStateRoute(9, undefined)).rejects.toThrow('AIDLC state: no DevTools endpoint answered on port 9')
      // A page held by another debugger is named before any socket is opened.
      const socketOpened = vi.fn()
      vi.stubGlobal('WebSocket', socketOpened)
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify([{ type: 'page', url: 'cortex-app://app/' }]), { status: 200 })))
      await expect(desktopStateRoute(9, 'auto')).rejects.toThrow('already attached to another debugger')
      expect(socketOpened).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('packed app smoke start', () => {
  const NO_SESSION = { status: 404, body: JSON.stringify({ ok: false, code: 'no-session' }), session: undefined }

  /** A stand-in for the started app: records how it was started and stopped. */
  function fakeApp() {
    const child = Object.assign(new EventEmitter(), { pid: 4242, kill: () => true })
    const started: { command: string; args: string[]; env: NodeJS.ProcessEnv }[] = []
    const stopped: unknown[] = []
    return {
      child, started, stopped,
      spawn: (command: string, args: string[], options: { env: NodeJS.ProcessEnv }) => {
        started.push({ command, args, env: options.env })
        return child
      },
      stop: (target: unknown) => { stopped.push(target) },
    }
  }

  async function packedExecutable() {
    const root = await mkdtemp(join(tmpdir(), 'cortex-smoke-spec-'))
    roots.push(root)
    const executable = join(root, 'Cortex.exe')
    await writeFile(executable, 'fixture')
    return executable
  }

  /** Where the packed app keeps its own kit, beside the executable. */
  function ownKit(executable: string) {
    return join(dirname(executable), 'resources', 'app.asar.unpacked', 'cortex', 'node_modules', '@cortex', 'aidlc', 'kit')
  }

  /** The answer of `GET /api/aidlc/kit` (runtime.ts kitCheck). */
  function kitAnswer(fields: Record<string, unknown>, status = 200) {
    return { status, body: JSON.stringify(fields), session: undefined }
  }

  function foundKit(executable: string) {
    return kitAnswer({ ok: true, root: ownKit(executable), source: 'bundled', version: '9.9.9', python: '3.12.4' })
  }

  /** A route stand-in: the state route answers `no-session`, the kit route answers `kit`. */
  function routes(kit: ReturnType<typeof kitAnswer>, asked: string[] = []) {
    return async (_port: number, _session: undefined, path?: string) => {
      asked.push(path ?? '/api/aidlc/state')
      return path === '/api/aidlc/kit' ? kit : NO_SESSION
    }
  }

  it('starts the app on a throwaway home and profile, waits for the state route, then stops it and removes both', async () => {
    const executable = await packedExecutable()
    const app = fakeApp()
    const kit = foundKit(executable)
    const answers = [
      async () => { throw new Error('AIDLC state: no DevTools endpoint answered on port 9 (fetch failed)') },
      async () => ({ status: 502, body: 'starting', session: undefined }),
      async () => NO_SESSION,
      // A cold kit run: the first kit check fails, the next one passes.
      async () => kitAnswer({ ok: false, root: ownKit(executable), source: 'bundled', reason: { code: 'kit-timeout', message: 'The kit did not answer in time.' } }),
      async () => kit,
    ]
    const ports: number[] = []
    const paths: (string | undefined)[] = []
    const result = await smokePackedApp(executable, {
      spawn: app.spawn, stop: app.stop, port: 9, intervalMs: 1,
      route: async (port, _session, path) => { ports.push(port); paths.push(path); return await answers[ports.length - 1]!() },
    })
    expect(result).toMatchObject({
      port: 9, attempts: 4, answer: NO_SESSION,
      kit: { version: '9.9.9', python: '3.12.4', root: ownKit(executable), answer: kit },
    })
    expect(ports).toEqual([9, 9, 9, 9, 9])
    // The state route is asked until it answers; from then on only the kit route is asked.
    expect(paths).toEqual([undefined, undefined, undefined, '/api/aidlc/kit', '/api/aidlc/kit'])
    expect(app.started).toHaveLength(1)
    const [{ command, args, env }] = app.started as [typeof app.started[number]]
    expect(command).toBe(executable)
    expect(args[0]).toBe('--remote-debugging-port=9')
    expect(args[1]).toMatch(/^--user-data-dir=.*cortex-smoke-.*profile$/u)
    // The home is the throwaway one, never the one of the person who runs the check.
    expect(env.CORTEX_HOME).toMatch(/cortex-smoke-.*home$/u)
    expect(env.CORTEX_HOME).not.toBe(process.env.CORTEX_HOME)
    expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined()
    expect(env.CORTEX_DESKTOP_SKIP_PROTOCOL_CLIENT).toBe('1')
    expect(app.stopped).toEqual([app.child])
    expect(existsSync(dirname(env.CORTEX_HOME!))).toBe(false)
  })

  it('never passes AIDLC_KIT or ELECTRON_RUN_AS_NODE on to the packed app', async () => {
    const executable = await packedExecutable()
    const app = fakeApp()
    vi.stubEnv('AIDLC_KIT', join(dirname(executable), 'another-kit'))
    vi.stubEnv('ELECTRON_RUN_AS_NODE', '1')
    try {
      await smokePackedApp(executable, { spawn: app.spawn, stop: app.stop, port: 9, intervalMs: 1, route: routes(foundKit(executable)) })
    } finally {
      vi.unstubAllEnvs()
    }
    const names = Object.keys(app.started[0]!.env).map(name => name.toUpperCase())
    expect(names).not.toContain('AIDLC_KIT')
    expect(names).not.toContain('ELECTRON_RUN_AS_NODE')
    expect(names).toContain('PATH')
  })

  it('passes only a kit the packed Host found bundled, ran, and keeps under its own app.asar.unpacked', async () => {
    const executable = await packedExecutable()
    const root = ownKit(executable)
    expect(bundledKitFound(foundKit(executable), executable)).toMatchObject({ ok: true, retry: false, version: '9.9.9', python: '3.12.4', root })
    // Windows paths compare without case; the root is compared as a resolved path.
    if (process.platform === 'win32') {
      expect(bundledKitFound(kitAnswer({ ok: true, root: root.toUpperCase(), source: 'bundled' }), executable).ok).toBe(true)
    }
    expect(bundledKitFound(kitAnswer({ ok: true, root: join(root, '..', 'kit'), source: 'bundled' }), executable).ok).toBe(true)

    for (const source of ['legacy', 'env', 'setting', 'none']) {
      const verdict = bundledKitFound(kitAnswer({ ok: true, root, source }), executable)
      expect(verdict).toMatchObject({ ok: false, retry: false })
      expect(verdict.detail).toContain(`source ${source}`)
      expect(verdict.detail).toContain('the kit must be the bundled one')
    }

    const outside = join(dirname(executable), 'resources', 'app.asar.unpacked-other', 'kit')
    for (const elsewhere of [outside, join(dirname(executable), 'resources', 'app.asar.unpacked'), join(tmpdir(), 'aidlc', 'kit'), join(root, '..', '..', '..', '..', '..', '..', 'kit')]) {
      const verdict = bundledKitFound(kitAnswer({ ok: true, root: elsewhere, source: 'bundled' }), executable)
      expect(verdict).toMatchObject({ ok: false, retry: false })
      expect(verdict.detail).toContain('the kit must be inside')
    }

    // macOS layout: Cortex.app/Contents/MacOS/Cortex beside Cortex.app/Contents/Resources.
    const macExecutable = join(dirname(executable), 'Cortex.app', 'Contents', 'MacOS', 'Cortex')
    const macKit = ['cortex', 'node_modules', '@cortex', 'aidlc', 'kit']
    const macRoot = join(dirname(macExecutable), '..', 'Resources', 'app.asar.unpacked', ...macKit)
    expect(bundledKitFound(kitAnswer({ ok: true, root: macRoot, source: 'bundled' }), macExecutable, 'darwin')).toMatchObject({ ok: true, retry: false, root: macRoot })
    const macWrong = bundledKitFound(kitAnswer({ ok: true, root: join(dirname(macExecutable), 'resources', 'app.asar.unpacked', ...macKit), source: 'bundled' }), macExecutable, 'darwin')
    expect(macWrong).toMatchObject({ ok: false, retry: false })
    expect(macWrong.detail).toContain(`the kit must be inside ${join(dirname(macExecutable), '..', 'Resources', 'app.asar.unpacked')}`)
    // The Windows and Linux layout does not accept the macOS folder, and the reverse.
    expect(bundledKitFound(kitAnswer({ ok: true, root: macRoot, source: 'bundled' }), macExecutable, 'linux')).toMatchObject({ ok: false, retry: false })
    expect(bundledKitFound(kitAnswer({ ok: true, root, source: 'bundled' }), executable, 'darwin')).toMatchObject({ ok: false, retry: false })

    const failed = bundledKitFound(kitAnswer({ ok: false, root, source: 'bundled', reason: { code: 'python-missing', message: 'No Python 3.11 or newer was found.' } }), executable)
    expect(failed).toMatchObject({ ok: false, retry: true })
    expect(failed.detail).toBe(`kit ok false, source bundled, root ${root}, reason python-missing: No Python 3.11 or newer was found.`)
    // A bundled kit that was not found has no root: asked again, never passed.
    expect(bundledKitFound(kitAnswer({ ok: false, source: 'bundled', reason: { code: 'kit-missing', message: 'No kit.' } }), executable))
      .toMatchObject({ ok: false, retry: true, detail: 'kit ok false, source bundled, root none, reason kit-missing: No kit.' })
    expect(bundledKitFound(kitAnswer({ ok: true, source: 'bundled' }), executable)).toMatchObject({ ok: false, retry: true })
    expect(bundledKitFound({ status: 502, body: 'starting' }, executable)).toMatchObject({ ok: false, retry: true, detail: 'HTTP 502 starting' })
    expect(bundledKitFound({ status: 200, body: 'not json' }, executable)).toMatchObject({ ok: false, retry: true })
  })

  it('fails a kit from another source or folder at once, and a kit that never runs after the wait, and still stops the app', async () => {
    const executable = await packedExecutable()
    const root = ownKit(executable)
    const cases: { kit: ReturnType<typeof kitAnswer>; message: string; asks: number; timeoutMs?: number }[] = [
      ...['legacy', 'env', 'setting'].map(source => ({
        kit: kitAnswer({ ok: true, root, source, version: '9.9.9', python: '3.12.4' }),
        message: `AIDLC smoke: the packed Host did not find its own bundled kit (kit ok true, source ${source}, root ${root}, reason none; the kit must be the bundled one)`,
        asks: 1,
      })),
      {
        kit: kitAnswer({ ok: true, root: join(tmpdir(), 'aidlc', 'kit'), source: 'bundled' }),
        message: 'AIDLC smoke: the packed Host did not find its own bundled kit (kit ok true, source bundled, root ',
        asks: 1,
      },
      {
        kit: kitAnswer({ ok: false, root, source: 'bundled', reason: { code: 'python-missing', message: 'No Python 3.11 or newer was found.' } }),
        message: `AIDLC smoke: the packed Host did not find and run its own bundled kit in 0 s (last: kit ok false, source bundled, root ${root}, reason python-missing: No Python 3.11 or newer was found.)`,
        asks: 1, timeoutMs: 0,
      },
    ]
    for (const entry of cases) {
      const app = fakeApp()
      const asked: string[] = []
      await expect(smokePackedApp(executable, {
        spawn: app.spawn, stop: app.stop, port: 9, intervalMs: 1, route: routes(entry.kit, asked),
        ...(entry.timeoutMs === undefined ? {} : { timeoutMs: entry.timeoutMs }),
      })).rejects.toThrow(entry.message)
      expect(asked.filter(path => path === '/api/aidlc/kit')).toHaveLength(entry.asks)
      // The app is stopped and its throwaway folders are gone after every failure.
      expect(app.stopped).toEqual([app.child])
      expect(existsSync(dirname(app.started[0]!.env.CORTEX_HOME!))).toBe(false)
    }
  })

  it('asks only AIDLC read routes of the shell page', async () => {
    await expect(desktopStateRoute(9, undefined, '/api/sessions')).rejects.toThrow('AIDLC state: not an AIDLC read route: /api/sessions')
    await expect(desktopStateRoute(9, undefined, '/api/aidlc/kit?x=1')).rejects.toThrow('not an AIDLC read route')
  })

  it('names an app that exits, a route never reached and a missing executable, and still stops the app', async () => {
    const executable = await packedExecutable()
    const exited = fakeApp()
    const socketFailed = 'AIDLC state: the debugging socket failed'
    await expect(smokePackedApp(executable, {
      spawn: exited.spawn, stop: exited.stop, port: 9, intervalMs: 1,
      route: async () => { exited.child.emit('exit', 3, null); throw new Error(socketFailed) },
    })).rejects.toThrow(`AIDLC smoke: the packed app did not stay up: it exited with code 3 (last: ${socketFailed})`)
    expect(exited.stopped).toEqual([exited.child])

    const silent = fakeApp()
    await expect(smokePackedApp(executable, {
      spawn: silent.spawn, stop: silent.stop, port: 9, intervalMs: 1, timeoutMs: 0,
      route: async () => ({ status: 502, body: 'starting', session: undefined }),
    })).rejects.toThrow('AIDLC smoke: the packed app did not reach /api/aidlc/state in 0 s (last: HTTP 502 starting)')
    expect(silent.stopped).toEqual([silent.child])
    expect(existsSync(dirname(silent.started[0]!.env.CORTEX_HOME!))).toBe(false)

    const never = fakeApp()
    await expect(smokePackedApp(join(dirname(executable), 'missing.exe'), { spawn: never.spawn, stop: never.stop, port: 9 }))
      .rejects.toThrow('AIDLC smoke: no packed app at')
    expect(never.started).toEqual([])
  })
})

const python = (() => {
  try { return findPython(undefined) } catch { return undefined }
})()

describe.skipIf(python === undefined)('kit --version from a packed layout', () => {
  it('runs the vendored kit from app.asar.unpacked without writing into it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'aidlc-kit-version-'))
    roots.push(root)
    const resources = join(root, 'resources')
    const kit = join(resources, 'app.asar.unpacked', 'cortex', 'node_modules', '@cortex', 'aidlc', 'kit')
    await cp(join(REPOSITORY_ROOT, 'integrations', 'aidlc', 'kit'), kit, {
      recursive: true, filter: path => !/__pycache__|\.py[co]$/u.test(path),
    })
    const line = await packedKitVersion(resources, python!)
    expect(line).toBe(`aidlc ${await readKitVersion(kit)}`)
    const vendored = JSON.parse(await readFile(join(kit, 'VENDORED.json'), 'utf8')) as { version: string }
    const checked = await verifyVendoredKit(kit)
    expect(checked.version).toBe(vendored.version)
    expect(checked.files).toBeGreaterThan(0)
  }, 30_000)

  it('reports a kit that prints the wrong version', async () => {
    const root = await mkdtemp(join(tmpdir(), 'aidlc-kit-version-'))
    roots.push(root)
    const cli = join(root, 'resources', 'app.asar.unpacked', 'cortex', 'node_modules', '@cortex', 'aidlc', 'kit', 'aidlc', 'cli')
    await mkdir(cli, { recursive: true })
    await writeFile(join(cli, '__init__.py'), '__version__ = "1.2.3"\n')
    await writeFile(join(cli, '__main__.py'), 'print("aidlc 0.0.0")\n')
    await expect(packedKitVersion(join(root, 'resources'), python!)).rejects.toThrow('expected "aidlc 1.2.3"')
  }, 30_000)
})
