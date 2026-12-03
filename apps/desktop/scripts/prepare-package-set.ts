/** Select and copy the local npm tarball closures that supply Desktop cortex, its private Host and the built-in integrations. */

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  constants,
  copyFileSync,
  existsSync,
  globSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { gunzipSync, gzipSync } from 'node:zlib'
import * as yaml from 'js-yaml'
import {
  DESKTOP_HOST_PACKAGE,
  DESKTOP_HOST_RUNTIME_FILES,
  DESKTOP_PACKAGES_DIR,
  DESKTOP_PACKAGE_SET_FILE,
  parseDesktopCorePackageSet,
  type DesktopCorePackageRecord,
} from '../src/core-package-set.ts'
import { resolveDesktopTargetBuildPaths } from './desktop-build-paths.mjs'

const CORTEX_PACKAGE = '@cortex/cortex'
const ROOT_PACKAGES = [CORTEX_PACKAGE, DESKTOP_HOST_PACKAGE] as const
const APP_ROOT = resolve(import.meta.dirname, '..')
const REPOSITORY_ROOT = resolve(APP_ROOT, '..', '..')
const INTEGRATIONS_ROOT = join(REPOSITORY_ROOT, 'integrations')

const REQUIRED_DEPENDENCY_SECTIONS = ['dependencies', 'peerDependencies'] as const
const OPTIONAL_DEPENDENCY_SECTION = 'optionalDependencies'
/** Sections pnpm resolves for an installed package; none of them may keep a local path in the sealed set. */
const INSTALLED_DEPENDENCY_SECTIONS = [...REQUIRED_DEPENDENCY_SECTIONS, OPTIONAL_DEPENDENCY_SECTION] as const
const LOCAL_SPEC = /^(?:link|file):/u
const MANIFEST_ENTRY = 'package/package.json'

/**
 * The integrations the web bundle ships built in, by folder under `integrations/`, in the order
 * `scripts/build-integrations.mjs` builds them (a spec keeps the two lists equal). They are
 * standalone npm projects outside the pnpm workspace, so the release pack never reaches them.
 */
export const DESKTOP_INTEGRATIONS = ['memos', 'memos-brain', 'progress-board', 'aidlc', 'skills-manager'] as const

/** Files an integration's tarball and installed copy must carry beyond its manifest's entry points. */
const INTEGRATION_REQUIRED_FILES: Readonly<Record<string, readonly string[]>> = {
  aidlc: [
    'kit/aidlc/cli/__main__.py', 'kit/aidlc/cli/__init__.py', 'kit/VENDORED.json', 'kit/LICENSE',
    // The campaign indexer's parsers (package.json `files` carries `vendor`).
    'vendor/tree-sitter/VENDORED.json', 'vendor/tree-sitter/web-tree-sitter.js',
    // Graphify, run by the kit's `graphify` command.
    'vendor/graphify/VENDORED.json', 'vendor/graphify/run.py',
  ],
}

/** Packed package information needed to form the local Desktop closure. */
export interface PackedDesktopPackage {
  readonly tarball: string
  readonly manifest: Readonly<Record<string, unknown>>
}

function dependencyEntries(manifest: Readonly<Record<string, unknown>>, section: string): [string, string][] {
  const value = manifest[section]
  if (value === undefined) return []
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`desktop package set: ${String(manifest.name)} has invalid ${section}`)
  }
  return Object.entries(value as Record<string, unknown>)
    .map(([name, spec]): [string, string] => [name, typeof spec === 'string' ? spec : ''])
    .sort(([left], [right]) => left.localeCompare(right))
}

/**
 * Select workspace dependencies rooted at cortex and its private Host; npm resolves external packages.
 * Reads the repository workspace manifest and package manifests to distinguish required local packages from npm-resolved externals.
 * A dependency named by a local path (`link:` or `file:`, as the web bundle names the built-in integrations)
 * is always required: no registry can stand in for it.
 * @param available - Packed packages indexed by package name.
 * @returns Selected packages sorted by name.
 */
export function selectDesktopPackageClosure(
  available: ReadonlyMap<string, PackedDesktopPackage>,
): PackedDesktopPackage[] {
  const workspace = yaml.load(readFileSync(join(REPOSITORY_ROOT, 'pnpm-workspace.yaml'), 'utf8')) as { packages: string[] }
  const workspaceNames = new Set(globSync(workspace.packages.map(pattern => `${pattern}/package.json`), { cwd: REPOSITORY_ROOT })
    .map(path => (JSON.parse(readFileSync(join(REPOSITORY_ROOT, path), 'utf8')) as { name: string }).name))
  const selected = new Map<string, PackedDesktopPackage>()
  const visit = (name: string): void => {
    if (selected.has(name)) return
    const packed = available.get(name)
    if (packed === undefined) throw new Error(`desktop package set: packed inputs omit required package ${name}`)
    selected.set(name, packed)
    for (const section of REQUIRED_DEPENDENCY_SECTIONS) {
      for (const [dependency, spec] of dependencyEntries(packed.manifest, section)) {
        if (available.has(dependency)) visit(dependency)
        else if (workspaceNames.has(dependency) || LOCAL_SPEC.test(spec)) {
          throw new Error(`desktop package set: ${name} requires unpacked package ${dependency}`)
        }
      }
    }
    for (const [dependency, spec] of dependencyEntries(packed.manifest, OPTIONAL_DEPENDENCY_SECTION)) {
      if (available.has(dependency)) visit(dependency)
      else if (LOCAL_SPEC.test(spec)) throw new Error(`desktop package set: ${name} requires unpacked package ${dependency}`)
    }
  }
  for (const name of ROOT_PACKAGES) {
    if (!available.has(name)) throw new Error(`desktop package set: packed inputs omit ${name}`)
    visit(name)
  }
  return [...selected.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([, packed]) => packed)
}

// Packed tarballs are read and rewritten in process, with no external `tar`: its Windows builds
// differ (GNU tar reads a drive letter as a remote host) and a rewrite must keep other members' bytes.

const BLOCK = 512

/** One member of a packed tarball, with its raw blocks so unchanged members are copied byte for byte. */
export interface TarMember {
  readonly path: string
  /** Tar type flag: '0' file, '5' directory, '1' hard link, '2' symbolic link. */
  readonly type: string
  /** Extended-header members that describe this one, in archive order. */
  readonly prefixBlocks: Buffer
  readonly header: Buffer
  readonly data: Buffer
  /** Keys of the pax records that apply to this member. */
  readonly paxKeys: ReadonlySet<string>
}

function field(block: Buffer, start: number, length: number): string {
  const raw = block.subarray(start, start + length)
  const end = raw.indexOf(0)
  return raw.subarray(0, end === -1 ? length : end).toString('utf8')
}

function octal(header: Buffer, start: number, length: number, subject: string): number {
  if ((header[start]! & 0x80) !== 0) throw new Error(`desktop package set: ${subject} uses an unsupported base-256 header`)
  const text = field(header, start, length).trim()
  const value = text === '' ? 0 : Number.parseInt(text, 8)
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`desktop package set: ${subject} has an invalid header`)
  return value
}

function paxRecords(data: Buffer): Map<string, string> {
  const records = new Map<string, string>()
  let offset = 0
  while (offset < data.length) {
    const space = data.indexOf(0x20, offset)
    if (space === -1) break
    const length = Number.parseInt(data.subarray(offset, space).toString('ascii'), 10)
    if (!Number.isSafeInteger(length) || length <= 0) break
    const record = data.subarray(space + 1, offset + length - 1).toString('utf8')
    const equals = record.indexOf('=')
    if (equals > 0) records.set(record.slice(0, equals), record.slice(equals + 1))
    offset += length
  }
  return records
}

/**
 * Split a packed npm tarball into members.
 * @param tarball - Path of a gzip-compressed tar archive.
 * @returns Members in archive order.
 */
export function readTarMembers(tarball: string): TarMember[] {
  const archive = gunzipSync(readFileSync(tarball))
  const members: TarMember[] = []
  let pending: Buffer[] = []
  let pax = new Map<string, string>()
  let offset = 0
  while (offset + BLOCK <= archive.length) {
    const header = archive.subarray(offset, offset + BLOCK)
    if (header.every(byte => byte === 0)) break
    const subject = `${basename(tarball)} at byte ${offset}`
    const size = octal(header, 124, 12, subject)
    const type = header[156] === 0 ? '0' : String.fromCharCode(header[156]!)
    const dataStart = offset + BLOCK
    const dataEnd = dataStart + size
    if (dataEnd > archive.length) throw new Error(`desktop package set: ${subject} is truncated`)
    const next = dataStart + Math.ceil(size / BLOCK) * BLOCK
    const data = archive.subarray(dataStart, dataEnd)
    if (type === 'x' || type === 'g' || type === 'L' || type === 'K') {
      // Extended headers travel with the member they describe.
      pending.push(archive.subarray(offset, next))
      if (type === 'x') pax = new Map([...pax, ...paxRecords(data)])
      if (type === 'L') pax.set('path', field(data, 0, data.length))
      offset = next
      continue
    }
    const name = field(header, 0, 100)
    const prefix = field(header, 345, 155)
    const path = pax.get('path') ?? (prefix === '' ? name : `${prefix}/${name}`)
    members.push({
      path, type, prefixBlocks: Buffer.concat(pending), header: Buffer.from(header), data: Buffer.from(data), paxKeys: new Set(pax.keys()),
    })
    pending = []
    pax = new Map()
    offset = next
  }
  return members
}

function encodeMember(member: TarMember, data: Buffer): Buffer {
  const header = Buffer.from(member.header)
  if (data !== member.data) {
    if (member.paxKeys.has('size')) throw new Error(`desktop package set: ${member.path} carries an extended size record`)
    header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii')
    header.fill(0x20, 148, 156)
    let sum = 0
    for (const byte of header) sum += byte
    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii')
  }
  const padding = Buffer.alloc((BLOCK - (data.length % BLOCK)) % BLOCK)
  return Buffer.concat([member.prefixBlocks, header, data, padding])
}

/**
 * Rewrite a packed tarball: drop members and replace the manifest. Every other member keeps its bytes.
 * @param members - Members read from the source tarball.
 * @param options - Members to drop and the manifest to write.
 * @param options.drop - Returns true for a member path the rewritten tarball must not carry.
 * @param options.manifest - Replacement for `package/package.json`.
 * @returns The gzip-compressed archive.
 */
export function writeTarMembers(
  members: readonly TarMember[],
  options: { drop?: (path: string) => boolean; manifest?: Readonly<Record<string, unknown>> },
): Buffer {
  const chunks: Buffer[] = []
  for (const member of members) {
    if (options.drop?.(member.path) === true) continue
    const data = member.path === MANIFEST_ENTRY && options.manifest !== undefined
      ? Buffer.from(`${JSON.stringify(options.manifest, undefined, 2)}\n`)
      : member.data
    chunks.push(encodeMember(member, data))
  }
  chunks.push(Buffer.alloc(BLOCK * 2))
  return gzipSync(Buffer.concat(chunks), { level: 9 })
}

function manifestOf(members: readonly TarMember[], tarball: string): Record<string, unknown> {
  const member = members.find(entry => entry.path === MANIFEST_ENTRY)
  if (member === undefined) throw new Error(`desktop package set: ${tarball} has no package manifest`)
  const value: unknown = JSON.parse(member.data.toString('utf8'))
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`desktop package set: ${tarball} has no package manifest`)
  }
  return value as Record<string, unknown>
}

function packedPackages(inputs: readonly string[]): Map<string, PackedDesktopPackage> {
  const available = new Map<string, PackedDesktopPackage>()
  for (const input of inputs) {
    const tarballs = readdirSync(input).filter(file => file.endsWith('.tgz')).sort()
    if (tarballs.length === 0) throw new Error(`desktop package set: ${input} contains no tarballs`)
    for (const file of tarballs) {
      const tarball = join(input, file)
      const manifest = manifestOf(readTarMembers(tarball), tarball)
      const name = manifest.name
      if (typeof name !== 'string' || name === '') throw new Error(`desktop package set: ${tarball} has no package name`)
      if (available.has(name)) throw new Error(`desktop package set: duplicate packed package ${name}`)
      available.set(name, { tarball, manifest })
    }
  }
  return available
}

/**
 * Point every local-path dependency of a sealed member at the member that supplies it. The spec becomes
 * that member's exact version, which the runtime project's overrides pin to its tarball, the same way
 * `pnpm pack` turns `workspace:` specs into versions.
 * @param manifest - Packed manifest of one selected package.
 * @param versions - Version of every selected package by name.
 * @returns The rewritten manifest, or undefined when it names nothing by a local path.
 */
export function sealLocalDependencySpecs(
  manifest: Readonly<Record<string, unknown>>,
  versions: ReadonlyMap<string, string>,
): Record<string, unknown> | undefined {
  let rewritten: Record<string, unknown> | undefined
  for (const section of INSTALLED_DEPENDENCY_SECTIONS) {
    for (const [dependency, spec] of dependencyEntries(manifest, section)) {
      if (!LOCAL_SPEC.test(spec)) continue
      const version = versions.get(dependency)
      if (version === undefined) {
        throw new Error(`desktop package set: ${String(manifest.name)} names ${dependency} by a local path the package set does not carry`)
      }
      rewritten ??= structuredClone(manifest) as Record<string, unknown>
      const specs = rewritten[section] as Record<string, string>
      specs[dependency] = version
    }
  }
  return rewritten
}

/**
 * Require every private Host file used before the Desktop profile can pass its health check.
 * @param files - Tarball paths rooted at `package/`.
 * @returns Nothing.
 */
export function assertDesktopHostPackageFiles(files: readonly string[]): void {
  const available = new Set(files)
  const missing = DESKTOP_HOST_RUNTIME_FILES
    .map(file => `package/${file}`)
    .filter(file => !available.has(file))
  if (missing.length > 0) {
    throw new Error(`desktop package set: ${DESKTOP_HOST_PACKAGE} tarball omits required file(s): ${missing.join(', ')}`)
  }
}

/**
 * Prepare a package set from release tarball directories.
 * @param inputs - Directories of packed tarballs.
 * @param output - Package-set directory, replaced.
 * @param requiredNames - Packages the sealed set must contain (the built-in integrations).
 */
export function prepareDesktopPackageSet(inputs: readonly string[], output: string, requiredNames: readonly string[] = []): void {
  const selected = selectDesktopPackageClosure(packedPackages(inputs))
  const host = selected.find(packed => packed.manifest.name === DESKTOP_HOST_PACKAGE)
  if (host === undefined) throw new Error(`desktop package set: selected closure omits ${DESKTOP_HOST_PACKAGE}`)
  assertDesktopHostPackageFiles(readTarMembers(host.tarball).map(member => member.path))
  const selectedNames = new Set(selected.map(packed => packed.manifest.name))
  const unreached = requiredNames.filter(name => !selectedNames.has(name))
  if (unreached.length > 0) {
    throw new Error(`desktop package set: no shipped package depends on ${unreached.join(', ')}, so the sealed set would omit it`)
  }
  const versions = new Map(selected.map(packed => [String(packed.manifest.name), String(packed.manifest.version)]))
  rmSync(output, { recursive: true, force: true })
  const packageDir = join(output, DESKTOP_PACKAGES_DIR)
  mkdirSync(packageDir, { recursive: true })
  const records: DesktopCorePackageRecord[] = selected.map((packed) => {
    const name = packed.manifest.name
    const version = packed.manifest.version
    if (typeof name !== 'string' || typeof version !== 'string') {
      throw new Error(`desktop package set: ${packed.tarball} has no package identity`)
    }
    const file = basename(packed.tarball)
    const destination = join(packageDir, file)
    const sealed = sealLocalDependencySpecs(packed.manifest, versions)
    if (sealed === undefined) copyFileSync(packed.tarball, destination, constants.COPYFILE_EXCL)
    else writeFileSync(destination, writeTarMembers(readTarMembers(packed.tarball), { manifest: sealed }), { flag: 'wx' })
    const body = readFileSync(destination)
    return {
      name,
      version,
      file,
      bytes: statSync(destination).size,
      integrity: `sha512-${createHash('sha512').update(body).digest('base64')}`,
    }
  })
  const packageSet = parseDesktopCorePackageSet({ schemaVersion: 1, packages: records })
  writeFileSync(join(output, DESKTOP_PACKAGE_SET_FILE), `${JSON.stringify(packageSet, undefined, 2)}\n`, { mode: 0o600 })
}

/**
 * Bytecode caches Python may leave in a vendored tree; never part of a sealed package.
 * @param path - Archive or file path.
 * @returns Whether the path is a cache folder, lies inside one, or is a compiled file.
 */
export function isPythonCache(path: string): boolean {
  return path.split(/[\\/]/u).includes('__pycache__') || /\.py[co]$/u.test(path)
}

function entryPoints(manifest: Readonly<Record<string, unknown>>): string[] {
  const targets: string[] = []
  const collect = (value: unknown): void => {
    if (typeof value === 'string') {
      if (value.startsWith('./') && !value.includes('*')) targets.push(value.slice(2))
    } else if (value !== null && typeof value === 'object') {
      for (const nested of Object.values(value)) collect(nested)
    }
  }
  collect(manifest.exports)
  if (typeof manifest.main === 'string') targets.push(manifest.main.replace(/^\.\//u, ''))
  return [...new Set(targets)].sort()
}

/**
 * Check a packed integration (built entry points, required files, no links) and drop Python caches from it.
 * @param folder - Integration folder name under `integrations/`.
 * @param tarball - Tarball `npm pack` wrote; rewritten in place when it carried caches.
 * @returns The packed package name.
 */
export function sealIntegrationTarball(folder: string, tarball: string): string {
  const members = readTarMembers(tarball)
  const manifest = manifestOf(members, tarball)
  if (typeof manifest.name !== 'string' || manifest.name === '') throw new Error(`desktop package set: integrations/${folder} has no package name`)
  const paths = new Set(members.map(member => member.path))
  const required = [...entryPoints(manifest), ...INTEGRATION_REQUIRED_FILES[folder] ?? []]
  const missing = required.filter(file => !paths.has(`package/${file}`))
  if (missing.length > 0) {
    throw new Error(`desktop package set: integrations/${folder} packed without ${missing.join(', ')}; run \`pnpm run build:integrations\` first`)
  }
  const links = members.filter(member => member.type === '1' || member.type === '2').map(member => member.path)
  if (links.length > 0) throw new Error(`desktop package set: integrations/${folder} packs links: ${links.join(', ')}`)
  if (members.some(member => isPythonCache(member.path))) {
    writeFileSync(tarball, writeTarMembers(members, { drop: isPythonCache }))
  }
  return manifest.name
}

/**
 * npm's own CLI script, started with the running Node so no shell is needed on Windows: the one beside Node, or,
 * when Node comes from a version manager that keeps npm elsewhere, the one the build was started through
 * (`npm_execpath`, only when it is npm's `npm-cli.js`; under pnpm it names pnpm).
 */
function npmCommand(): { command: string; prefix: string[] } {
  const cli = process.platform === 'win32'
    ? join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
    : join(dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')
  if (existsSync(cli)) return { command: process.execPath, prefix: [cli] }
  const started = process.env.npm_execpath
  if (started !== undefined && basename(started).toLowerCase() === 'npm-cli.js' && existsSync(started)) {
    return { command: process.execPath, prefix: [started] }
  }
  if (process.platform === 'win32') {
    throw new Error(
      `desktop package set: npm was not found beside ${process.execPath} (expected ${cli}). `
      + 'Run the packaging with a Node.js 22 installation that carries npm next to node.exe (the nodejs.org installer does; '
      + 'a Volta or other managed shim may not), or start it through npm so that npm_execpath names npm-cli.js.',
    )
  }
  return { command: 'npm', prefix: [] }
}

/**
 * Pack each built integration with `npm pack` (lifecycle scripts off: the integration build already ran) and seal it.
 * @param destination - Directory for the integration tarballs, replaced.
 * @param integrationsRoot - The checkout's `integrations` folder.
 * @returns Package names of the packed integrations.
 */
export function packDesktopIntegrations(destination: string, integrationsRoot = INTEGRATIONS_ROOT): string[] {
  rmSync(destination, { recursive: true, force: true })
  mkdirSync(destination, { recursive: true })
  const npm = npmCommand()
  // `pnpm run` exports npm_* settings meant for the workspace; npm pack reads only the integration. The filter also
  // drops NPM_CONFIG_UPDATE_NOTIFIER, so the notifier is turned off on the command line: packing makes no network call.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^npm_/iu.test(name)))
  return DESKTOP_INTEGRATIONS.map((folder) => {
    const directory = join(integrationsRoot, folder)
    if (!existsSync(join(directory, 'package.json'))) throw new Error(`desktop package set: integrations/${folder} is missing`)
    const result = spawnSync(npm.command, [...npm.prefix, 'pack', '--ignore-scripts', '--update-notifier=false', '--json', '--pack-destination', destination], {
      cwd: directory, env, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024,
    })
    if (result.error !== undefined) throw result.error
    if (result.status !== 0) {
      throw new Error(`desktop package set: npm pack failed in integrations/${folder} (exit ${String(result.status)}):\n${result.stderr}`)
    }
    const reported = JSON.parse(result.stdout) as { filename?: unknown }[]
    const filename = reported[0]?.filename
    if (typeof filename !== 'string' || !existsSync(join(destination, basename(filename)))) {
      throw new Error(`desktop package set: npm pack reported no tarball for integrations/${folder}`)
    }
    return sealIntegrationTarball(folder, join(destination, basename(filename)))
  })
}

/**
 * Check the built-in integrations in a materialized Desktop runtime: each one is installed as real files at
 * the version the sealed set records, and the AIDLC kit is complete and free of Python caches.
 * @param runtimeRoot - Materialized runtime directory holding `node_modules`.
 * @param records - The sealed package set.
 * @param integrationsRoot - The checkout's `integrations` folder, which names each integration's package.
 * @returns The integration package names found.
 */
export function verifyDesktopIntegrationTree(
  runtimeRoot: string,
  records: readonly Pick<DesktopCorePackageRecord, 'name' | 'version'>[],
  integrationsRoot = INTEGRATIONS_ROOT,
): string[] {
  return DESKTOP_INTEGRATIONS.map((folder) => {
    const { name } = JSON.parse(readFileSync(join(integrationsRoot, folder, 'package.json'), 'utf8')) as { name: string }
    const record = records.find(entry => entry.name === name)
    if (record === undefined) throw new Error(`desktop runtime: the sealed package set omits integration ${name}`)
    const directory = join(runtimeRoot, 'node_modules', ...name.split('/'))
    let real = false
    try { real = lstatSync(directory).isDirectory() } catch { /* reported below */ }
    if (!real) throw new Error(`desktop runtime: integration ${name} is not installed as real files`)
    const installed = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) as { name?: unknown; version?: unknown }
    if (installed.name !== name || installed.version !== record.version) {
      throw new Error(`desktop runtime: integration ${name} is installed as ${String(installed.version)} but sealed as ${record.version}`)
    }
    for (const file of INTEGRATION_REQUIRED_FILES[folder] ?? []) {
      let isFile = false
      try { isFile = lstatSync(join(directory, file)).isFile() } catch { /* reported below */ }
      if (!isFile) throw new Error(`desktop runtime: integration ${name} is missing ${file} as a real file`)
    }
    if (folder === 'aidlc') {
      const caches = readdirSync(join(directory, 'kit'), { recursive: true, encoding: 'utf8' }).filter(isPythonCache)
      if (caches.length > 0) throw new Error(`desktop runtime: the AIDLC kit carries Python caches: ${caches.slice(0, 3).join(', ')}`)
    }
    return name
  })
}

function main(): void {
  const buildPaths = resolveDesktopTargetBuildPaths()
  const defaultInputs = [
    buildPaths.packedCortex,
    buildPaths.packedVendor,
    buildPaths.packedLandlock,
  ]
  const { values } = parseArgs({
    options: { from: { type: 'string', multiple: true }, out: { type: 'string' } },
    allowPositionals: false,
  })
  const inputs = (values.from ?? defaultInputs).map(path => resolve(REPOSITORY_ROOT, path))
  const output = values.out === undefined ? buildPaths.packageSet : resolve(REPOSITORY_ROOT, values.out)
  const packedIntegrations = join(buildPaths.root, 'packed', 'integrations')
  if (inputs.includes(packedIntegrations)) throw new Error('desktop package set: --from must not name the integration pack folder')
  const integrations = packDesktopIntegrations(packedIntegrations)
  prepareDesktopPackageSet([...inputs, packedIntegrations], output, integrations)
  console.log(`desktop package set: prepared ${output} (integrations: ${integrations.join(', ')})`)
}

if (import.meta.main) main()
