/**
 * Keep the vendored AIDLC kit outside ASAR as real files with sealed bytes, and prove the packed app can run it.
 *
 * Python cannot read inside `app.asar`, so the kit is unpacked (`AIDLC_KIT_UNPACK_PATTERN`) and the
 * integration's kit lookup rewrites any `app.asar` path segment to `app.asar.unpacked`. The campaign
 * indexer's vendored tree-sitter runtime is unpacked too (`AIDLC_TREE_SITTER_UNPACK_PATTERN`): it is
 * imported by file URL, and Node's ESM loader cannot import from inside `app.asar`. `afterPack` calls
 * `verifyAidlcKitUnpack` for both; the command line below checks an assembled app after packaging:
 *
 *   node scripts/aidlc-kit-unpack.mjs --resources <app>/resources [--source <prepared cortex>] [--python <exe>]
 *   node scripts/aidlc-kit-unpack.mjs --cdp-port <port> [--session <id|auto>]
 *   node scripts/aidlc-kit-unpack.mjs --app <packed executable>
 *
 * The first form checks the unpacked kit and tree-sitter files (against the prepared tree when given, and
 * against each folder's own VENDORED.json hashes) and runs `--version` from the kit. The second asks the running desktop shell's page
 * for `/api/aidlc/state` through the same forwarding the pane uses; with `--session` it also requires that
 * the packed Host found its bundled kit (`kit.ok`, `kit.source` `bundled`, no fallback warning). The third
 * is a smoke start: it runs the packed app with a throwaway home and profile on a free local debugging port,
 * waits until the shell reaches the state route (the second form without a session), then asks the same page
 * for `/api/aidlc/kit` and requires that the packed Host found and ran ITS OWN unpacked kit (`ok` true,
 * `source` `bundled`, `root` under the app's `resources/app.asar.unpacked`), then stops the app and removes
 * both folders. It needs no model key and no session.
 */
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { readAsar } from 'app-builder-lib/out/asar/asar.js'

/** The AIDLC integration inside the prepared runtime tree. */
export const AIDLC_PACKAGE_DIRECTORY = join('node_modules', '@cortex', 'aidlc')
/** The vendored kit inside the prepared runtime tree. */
export const AIDLC_KIT_DIRECTORY = join(AIDLC_PACKAGE_DIRECTORY, 'kit')
/** electron-builder `asarUnpack` pattern that keeps the kit as real files. */
export const AIDLC_KIT_UNPACK_PATTERN = '**/node_modules/@cortex/aidlc/kit/**/*'
/** The campaign indexer's vendored tree-sitter runtime and grammars inside the prepared runtime tree. */
export const AIDLC_TREE_SITTER_DIRECTORY = join(AIDLC_PACKAGE_DIRECTORY, 'vendor', 'tree-sitter')
/** electron-builder `asarUnpack` pattern that keeps the tree-sitter files as real files (imported by file URL). */
export const AIDLC_TREE_SITTER_UNPACK_PATTERN = '**/node_modules/@cortex/aidlc/vendor/tree-sitter/**/*'
/** Graphify and its parsers inside the prepared runtime tree. */
export const AIDLC_GRAPHIFY_DIRECTORY = join(AIDLC_PACKAGE_DIRECTORY, 'vendor', 'graphify')
/** electron-builder `asarUnpack` pattern that keeps Graphify as real files: Python cannot read inside `app.asar`. */
export const AIDLC_GRAPHIFY_UNPACK_PATTERN = '**/node_modules/@cortex/aidlc/vendor/graphify/**/*'
const KIT_LABEL = 'AIDLC kit'
const GRAPHIFY_LABEL = 'AIDLC Graphify'
/** SHA-256 of no bytes. */
const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
const TREE_SITTER_LABEL = 'AIDLC tree-sitter'
const KIT_ENTRY = join('aidlc', 'cli', '__main__.py')
/** The interpreter flags the integration's kit runner passes (integrations/aidlc/src/kit/constants.ts PYTHON_FLAGS). */
const PYTHON_FLAGS = ['-I', '-S', '-B', '-X', 'utf8']
const PYTHON_CANDIDATES = [['python'], ['python3'], ['py', '-3']]
const VERSION_TIMEOUT_MS = 15_000
/** How long a smoke start waits for the packed shell to reach the state route, and how often it asks. */
const SMOKE_TIMEOUT_MS = 180_000
const SMOKE_INTERVAL_MS = 1000
/** The route the shell is asked for by default, and the session-free kit check (routes-read.ts `kit`). */
const STATE_ROUTE = '/api/aidlc/state'
const KIT_ROUTE = '/api/aidlc/kit'
/** Inherited variables a smoke start never passes on: Electron as plain Node, and a kit from somewhere else. */
const SMOKE_DROPPED_ENV = ['ELECTRON_RUN_AS_NODE', 'AIDLC_KIT']

function isPythonCache(path) {
  return path.split(/[\\/]/u).includes('__pycache__') || /\.py[co]$/u.test(path)
}

/**
 * electron-builder never copies a `.gitkeep` (its file walk drops the name before any pattern is read), so
 * the runtime file policy leaves these empty placeholders out of the prepared tree and no packed kit has them.
 * @param {string} file Path relative to the kit.
 * @returns {boolean} Whether the packed app cannot hold this file.
 */
function isPackagerDropped(file) {
  return basename(file) === '.gitkeep'
}

async function exists(path) {
  try { await lstat(path); return true } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}

/**
 * List a kit tree's files, rejecting links and Python caches.
 * @param {string} kitRoot Kit directory.
 * @param {string} [label] Prefix of the error messages.
 * @returns {Promise<string[]>} Sorted paths relative to the kit, with native separators.
 */
export async function listKitFiles(kitRoot, label = KIT_LABEL) {
  const files = []
  for (const entry of await readdir(kitRoot, { recursive: true, withFileTypes: true })) {
    const path = relative(kitRoot, join(entry.parentPath, entry.name))
    if (entry.isSymbolicLink()) throw new Error(`${label}: links are not allowed: ${path}`)
    if (isPythonCache(path)) throw new Error(`${label}: Python caches are not allowed: ${path}`)
    if (entry.isFile()) files.push(path)
  }
  return files.sort()
}

/**
 * Require every prepared file of one folder to be unpacked from the archive as a real file with unchanged
 * bytes, and no other file in its unpacked copy.
 * @param {string} label Prefix of the error messages.
 * @param {{ getFile(path: string, followLinks: boolean): { unpacked?: boolean, link?: string } | null | undefined }} archive Read archive.
 * @param {string} sourceRoot Prepared and sealed cortex directory.
 * @param {string} resourcesDir Assembled application resources directory.
 * @param {string} directory The folder, relative to the prepared tree.
 * @param {string[]} files The prepared folder's files, relative to it.
 * @returns {Promise<string[]>} The files checked.
 */
async function verifyUnpackedFolder(label, archive, sourceRoot, resourcesDir, directory, files) {
  const unpacked = join(resourcesDir, 'app.asar.unpacked', 'cortex', directory)
  for (const file of files) {
    let entry
    try { entry = archive.getFile(join('cortex', directory, file), false) } catch { entry = undefined }
    if (entry == null || entry.unpacked !== true || entry.link !== undefined) {
      throw new Error(`${label}: file must be unpacked from app.asar: ${file}`)
    }
    const copied = join(unpacked, file)
    const stat = await lstat(copied).catch(() => undefined)
    if (stat === undefined || !stat.isFile() || stat.isSymbolicLink()) throw new Error(`${label}: expected a real file: ${file}`)
    const [prepared, packaged] = await Promise.all([readFile(join(sourceRoot, directory, file)), readFile(copied)])
    if (!prepared.equals(packaged)) throw new Error(`${label}: bytes changed: ${file}`)
  }
  const expected = new Set(files)
  const extra = (await listKitFiles(unpacked, label)).filter(file => !expected.has(file))
  if (extra.length > 0) throw new Error(`${label}: unexpected unpacked file(s): ${extra.slice(0, 5).join(', ')}`)
  return files
}

/**
 * Reject an inline, absent, linked, changed or extra kit, tree-sitter or Graphify file in the assembled application.
 * With `required` (the packaging path), a prepared tree without the AIDLC integration, or an integration
 * without its vendored tree-sitter or Graphify folder, is an error: the app would ship without the kit, the
 * campaign indexer's parsers or Graphify. Without it, a tree without the integration has nothing to check (the result
 * is empty) and an integration without the tree-sitter folder has only its kit checked.
 * @param {string} sourceRoot Prepared and sealed cortex directory.
 * @param {string} resourcesDir Assembled application resources directory.
 * @param {{ required?: boolean }} [options] `required: true` rejects a prepared tree without the integration.
 * @returns {Promise<string[]>} Checked kit paths relative to the kit.
 */
export async function verifyAidlcKitUnpack(sourceRoot, resourcesDir, options = {}) {
  if (!await exists(join(sourceRoot, AIDLC_PACKAGE_DIRECTORY, 'package.json'))) {
    if (options.required === true) throw new Error('AIDLC kit: the prepared runtime has no AIDLC integration')
    return []
  }
  const files = await listKitFiles(join(sourceRoot, AIDLC_KIT_DIRECTORY))
  if (!files.includes(KIT_ENTRY)) throw new Error(`AIDLC kit: the prepared kit has no ${KIT_ENTRY}`)
  let treeSitter = []
  if (await exists(join(sourceRoot, AIDLC_TREE_SITTER_DIRECTORY))) {
    treeSitter = await listKitFiles(join(sourceRoot, AIDLC_TREE_SITTER_DIRECTORY), TREE_SITTER_LABEL)
    if (!treeSitter.includes('VENDORED.json')) throw new Error(`${TREE_SITTER_LABEL}: the prepared integration has no vendor/tree-sitter/VENDORED.json`)
  } else if (options.required === true) {
    throw new Error(`${TREE_SITTER_LABEL}: the prepared integration has no vendor/tree-sitter folder`)
  }
  let graphify = []
  if (await exists(join(sourceRoot, AIDLC_GRAPHIFY_DIRECTORY))) {
    graphify = await listKitFiles(join(sourceRoot, AIDLC_GRAPHIFY_DIRECTORY), GRAPHIFY_LABEL)
    if (!graphify.includes('VENDORED.json')) throw new Error(`${GRAPHIFY_LABEL}: the prepared integration has no vendor/graphify/VENDORED.json`)
  } else if (options.required === true) {
    throw new Error(`${GRAPHIFY_LABEL}: the prepared integration has no vendor/graphify folder`)
  }
  const archive = await readAsar(join(resourcesDir, 'app.asar'))
  const checked = await verifyUnpackedFolder(KIT_LABEL, archive, sourceRoot, resourcesDir, AIDLC_KIT_DIRECTORY, files)
  if (treeSitter.length > 0) await verifyUnpackedFolder(TREE_SITTER_LABEL, archive, sourceRoot, resourcesDir, AIDLC_TREE_SITTER_DIRECTORY, treeSitter)
  if (graphify.length > 0) await verifyUnpackedFolder(GRAPHIFY_LABEL, archive, sourceRoot, resourcesDir, AIDLC_GRAPHIFY_DIRECTORY, graphify)
  return checked
}

/**
 * Check every file the tree-sitter VENDORED.json lists (each package's files and its licence text) against
 * its recorded SHA-256.
 * @param {string} directory The vendored tree-sitter folder.
 * @param {{ packed?: boolean }} [options] `packed: true` for the folder inside a packed app, where the
 * TypeScript declarations the runtime file policy removes may be absent (a present one is still checked).
 * @returns {Promise<{ packages: number, files: number }>} Packages and files checked.
 */
export async function verifyVendoredTreeSitter(directory, options = {}) {
  const vendored = JSON.parse(await readFile(join(directory, 'VENDORED.json'), 'utf8'))
  if (vendored === null || typeof vendored !== 'object' || !Array.isArray(vendored.packages) || vendored.packages.length === 0) {
    throw new Error(`${TREE_SITTER_LABEL}: VENDORED.json lists no packages`)
  }
  const expected = []
  let checked = 0
  for (const entry of vendored.packages) {
    if (entry === null || typeof entry !== 'object' || !Array.isArray(entry.files)) {
      throw new Error(`${TREE_SITTER_LABEL}: VENDORED.json has a package without a file list`)
    }
    for (const file of entry.files) expected.push([file?.path, file?.sha256])
    if (entry.licenseFile !== undefined) expected.push([entry.licenseFile, entry.licenseSha256])
  }
  for (const [file, digest] of expected) {
    if (typeof file !== 'string' || file === '' || typeof digest !== 'string') {
      throw new Error(`${TREE_SITTER_LABEL}: VENDORED.json has an entry without a path or SHA-256`)
    }
    const body = await readFile(join(directory, ...file.split('/'))).catch(() => undefined)
    if (body === undefined) {
      if (options.packed === true && /\.d\.[cm]?ts$/u.test(file)) continue
      throw new Error(`${TREE_SITTER_LABEL}: vendored file missing: ${file}`)
    }
    if (createHash('sha256').update(body).digest('hex') !== digest) throw new Error(`${TREE_SITTER_LABEL}: vendored file changed: ${file}`)
    checked += 1
  }
  return { packages: vendored.packages.length, files: checked }
}

/**
 * Check every file VENDORED.json lists against its recorded SHA-256.
 * @param {string} kitRoot Kit directory.
 * @param {{ packed?: boolean }} [options] `packed: true` for a kit inside a packed app, where the empty
 * `.gitkeep` placeholders are absent; each one's folder must still exist (a present one is still checked).
 * @returns {Promise<{ version: string, files: number }>} The vendored kit version and the number of files checked.
 */
export async function verifyVendoredKit(kitRoot, options = {}) {
  const vendored = JSON.parse(await readFile(join(kitRoot, 'VENDORED.json'), 'utf8'))
  if (vendored === null || typeof vendored !== 'object' || vendored.files === null || typeof vendored.files !== 'object') {
    throw new Error('AIDLC kit: VENDORED.json has no file list')
  }
  const entries = Object.entries(vendored.files)
  if (entries.length === 0) throw new Error('AIDLC kit: VENDORED.json lists no files')
  let checked = 0
  for (const [file, digest] of entries) {
    const body = await readFile(join(kitRoot, ...file.split('/'))).catch(() => undefined)
    if (body === undefined) {
      const folder = dirname(join(kitRoot, ...file.split('/')))
      if (options.packed === true && isPackagerDropped(file) && digest === EMPTY_SHA256 && await exists(folder)) continue
      throw new Error(`AIDLC kit: vendored file missing: ${file}`)
    }
    if (createHash('sha256').update(body).digest('hex') !== digest) throw new Error(`AIDLC kit: vendored file changed: ${file}`)
    checked += 1
  }
  return { version: String(vendored.version), files: checked }
}

/**
 * The kit version as its CLI declares it (`aidlc/cli/__init__.py`), read as text.
 * @param {string} kitRoot Kit directory.
 * @returns {Promise<string>} Version string.
 */
export async function readKitVersion(kitRoot) {
  const text = await readFile(join(kitRoot, 'aidlc', 'cli', '__init__.py'), 'utf8')
  const match = /^__version__\s*=\s*["']([^"'\r\n]{1,40})["']/mu.exec(text)
  if (match === null) throw new Error('AIDLC kit: aidlc/cli/__init__.py declares no __version__')
  return match[1]
}

function kitEnvironment() {
  const keep = ['PATH', 'PATHEXT', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'TEMP', 'TMP', 'TMPDIR',
    'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'LANG', 'LC_ALL']
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => keep.includes(name.toUpperCase())))
  return { ...env, PYTHONDONTWRITEBYTECODE: '1', PYTHONNOUSERSITE: '1', PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', NO_COLOR: '1' }
}

/**
 * Find a CPython 3.11 or newer the way the integration probes: the given executable, else python, python3, py -3.
 * @param {string | undefined} executable Explicit interpreter.
 * @returns {string[]} Interpreter argv.
 */
export function findPython(executable) {
  const candidates = executable === undefined ? PYTHON_CANDIDATES : [[executable]]
  for (const argv of candidates) {
    const result = spawnSync(argv[0], [...argv.slice(1), '-c', 'import sys;print(int(sys.version_info[:2] >= (3, 11)))'], {
      encoding: 'utf8', timeout: VERSION_TIMEOUT_MS, windowsHide: true, env: kitEnvironment(),
    })
    if (result.status === 0 && result.stdout.trim() === '1') return argv
  }
  throw new Error('AIDLC kit: no Python 3.11 or newer was found (python, python3, py -3)')
}

/**
 * Run the kit's `--version` from an assembled application's unpacked kit, as the integration runs it.
 * @param {string} resourcesDir Assembled application resources directory.
 * @param {string[]} python Interpreter argv.
 * @returns {Promise<string>} The version line the kit printed.
 */
export async function packedKitVersion(resourcesDir, python) {
  const kitRoot = join(resourcesDir, 'app.asar.unpacked', 'cortex', AIDLC_KIT_DIRECTORY)
  const expected = `aidlc ${await readKitVersion(kitRoot)}`
  const workspace = await mkdtemp(join(tmpdir(), 'cortex-kit-version-'))
  try {
    const result = spawnSync(python[0], [...python.slice(1), ...PYTHON_FLAGS, join(kitRoot, 'aidlc', 'cli'), '--root', workspace, '--version'], {
      cwd: workspace, env: kitEnvironment(), encoding: 'utf8', timeout: VERSION_TIMEOUT_MS, windowsHide: true,
    })
    if (result.error !== undefined) throw result.error
    const line = result.stdout.trim()
    if (result.status !== 0 || line !== expected) {
      throw new Error(`AIDLC kit: --version from the packed app printed ${JSON.stringify(line)} (exit ${String(result.status)}), expected ${JSON.stringify(expected)}\n${result.stderr}`)
    }
    const caches = (await readdir(kitRoot, { recursive: true })).filter(isPythonCache)
    if (caches.length > 0) throw new Error(`AIDLC kit: running the kit wrote into the install folder: ${caches.slice(0, 3).join(', ')}`)
    return line
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
}

/** CDP message id of the one `Runtime.evaluate` call `desktopStateRoute` sends. */
const EVALUATE_ID = 1

/**
 * Read the DevTools protocol reply to `desktopStateRoute`'s `Runtime.evaluate` call.
 * A protocol error (the page navigated, the target closed) rejects with its message; a thrown or rejected
 * evaluation rejects with the exception's description, not only CDP's generic text ('Uncaught (in promise)');
 * a reply without a string value rejects as no answer, so the caller never parses `undefined`.
 * @param {unknown} message One parsed protocol message.
 * @returns {string | undefined} The evaluated JSON text, or undefined for any other message (events, other ids).
 */
export function evaluateReply(message) {
  if (message === null || typeof message !== 'object' || message.id !== EVALUATE_ID) return undefined
  if (message.error !== undefined && message.error !== null) {
    throw new Error(`AIDLC state: ${String(message.error.message ?? 'the debugging protocol returned an error')}`)
  }
  const details = message.result?.exceptionDetails
  if (details !== undefined && details !== null) {
    const description = details.exception?.description
    const text = String(details.text ?? 'the page threw')
    throw new Error(`AIDLC state: ${typeof description === 'string' && description !== '' ? `${text} ${description}` : text}`)
  }
  const value = message.result?.result?.value
  if (typeof value !== 'string') throw new Error('AIDLC state: the page returned no answer')
  return value
}

/**
 * Read the DevTools target list of the app on a local debugging port, with the same 15 s limit as the other
 * checks, so a wrong port held by another local service cannot hang the command.
 * @param {number} port Chromium remote debugging port.
 * @returns {Promise<unknown>} The parsed target list.
 */
async function listDebugTargets(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(VERSION_TIMEOUT_MS) })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return await response.json()
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`AIDLC state: no DevTools endpoint answered on port ${port} (${reason})`)
  }
}

/**
 * Pick the desktop shell's main page from a DevTools target list.
 * Chromium leaves `webSocketDebuggerUrl` out while another DevTools client is attached to a page, so a page
 * without one is named as attached instead of failing later with an unclear socket error.
 * @param {unknown} targets The parsed `/json/list` answer.
 * @returns {{ url: string, webSocketDebuggerUrl: string }} The page and its debugging socket address.
 */
export function debuggerPage(targets) {
  if (!Array.isArray(targets)) throw new Error('AIDLC state: the DevTools endpoint returned no target list')
  const page = targets.find(target => target !== null && typeof target === 'object' && target.type === 'page'
    && String(target.url).startsWith('cortex-app://app/'))
  if (page === undefined) throw new Error('AIDLC state: no cortex-app://app/ page is open in the desktop shell')
  if (typeof page.webSocketDebuggerUrl !== 'string' || page.webSocketDebuggerUrl === '') {
    throw new Error('AIDLC state: the cortex-app page is already attached to another debugger (close DevTools)')
  }
  return page
}

/**
 * Ask the running desktop shell's main page for `/api/aidlc/state` (or another AIDLC read route, `path`),
 * through the shell's own request forwarding.
 * Without a session id the state route answers 404 with its own JSON error, which still proves the shell
 * reaches it. Settles once: on the reply (see `evaluateReply`), a socket error, the socket closing before the
 * reply, or after 15 s.
 * @param {number} port Chromium remote debugging port of the running app.
 * @param {string | undefined} session Session id, `auto` to take one from the page address, or undefined.
 * @param {string} [path] Route path under `/api/aidlc/`; the state route by default.
 * @returns {Promise<{ status: number, body: string, session: string | undefined }>} The route's answer.
 */
export async function desktopStateRoute(port, session, path = STATE_ROUTE) {
  if (typeof path !== 'string' || !/^\/api\/aidlc\/[a-z-]+$/u.test(path)) throw new Error(`AIDLC state: not an AIDLC read route: ${String(path)}`)
  const page = debuggerPage(await listDebugTargets(port))
  const expression = `(async () => {
    let session = ${JSON.stringify(session ?? null)}
    if (session === 'auto') session = (/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/iu.exec(location.href) ?? [null])[0]
    const response = await fetch(${JSON.stringify(path)} + (session ? '?session=' + encodeURIComponent(session) : ''))
    return JSON.stringify({ status: response.status, body: (await response.text()).slice(0, 4000), session: session ?? undefined })
  })()`
  const socket = new WebSocket(page.webSocketDebuggerUrl)
  try {
    const value = await new Promise((resolvePromise, reject) => {
      let settled = false
      const settle = (error, text) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (error === undefined) resolvePromise(text)
        else reject(error)
      }
      const timer = setTimeout(() => settle(new Error('AIDLC state: the page did not answer in 15 s')), VERSION_TIMEOUT_MS)
      socket.addEventListener('error', () => settle(new Error('AIDLC state: the debugging socket failed')))
      socket.addEventListener('close', () => settle(new Error('AIDLC state: the debugging socket closed before the page answered')))
      socket.addEventListener('open', () => {
        socket.send(JSON.stringify({ id: EVALUATE_ID, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }))
      })
      socket.addEventListener('message', (event) => {
        try {
          const text = evaluateReply(JSON.parse(String(event.data)))
          if (text !== undefined) settle(undefined, text)
        } catch (error) {
          settle(error instanceof Error ? error : new Error(`AIDLC state: ${String(error)}`))
        }
      })
    })
    return JSON.parse(value)
  } finally {
    socket.close()
  }
}

/**
 * Whether the desktop shell's answer proves it reached the AIDLC state route.
 * With a requested session (an id or `auto`) only a resolved session answered with HTTP 200 and `ok: true`
 * counts, and only when the Host found the kit it ships: `kit.ok` true, `kit.source` `bundled` and no
 * `kit.warning`. `kit.source` comes from `snapshotKitSource` in integrations/aidlc/src/kit/locate.ts; a kit
 * from a legacy folder also reports `bundled` but always with a `kit-bundled-*` warning, and with `kit.ok`
 * true the warning can come from nothing else (Python or scheduler trouble makes `kit.ok` false). This is the
 * only proof that the packed Host finds the unpacked kit through the app.asar to app.asar.unpacked rewrite.
 * Without a requested session, only the route's own answers count: its host facts (HTTP 200, `ok: true`,
 * `session: null` and the Host's `epoch`, what `routes-read.ts` sends when no session is named) or its
 * `no-session` 404.
 * @param {{ status: number, session: string | undefined }} answer The route's answer.
 * @param {unknown} body The parsed answer body.
 * @param {string | undefined} requested The session the caller asked for.
 * @returns {boolean} True when the route itself answered as expected.
 */
export function routeReached(answer, body, requested) {
  const fields = body !== null && typeof body === 'object' ? body : {}
  if (requested !== undefined) {
    const kit = fields.kit !== null && typeof fields.kit === 'object' ? fields.kit : {}
    return answer.session !== undefined && answer.status === 200 && fields.ok === true
      && kit.ok === true && kit.source === 'bundled' && (kit.warning === null || kit.warning === undefined)
  }
  if (answer.status === 200) return fields.ok === true && fields.session === null && typeof fields.epoch === 'string'
  return answer.status === 404 && fields.ok === false && fields.code === 'no-session'
}

/**
 * One line naming where the Host looked for the kit, for a failed route check.
 * @param {unknown} body The parsed answer body.
 * @returns {string} `kit.ok`, `kit.source` and the reason or warning code and message.
 */
export function describeKitBlock(body) {
  const kit = body !== null && typeof body === 'object' && body.kit !== null && typeof body.kit === 'object' ? body.kit : undefined
  if (kit === undefined) return 'no kit block in the answer'
  const problem = [kit.reason, kit.warning].find(item => item !== null && typeof item === 'object')
  const detail = problem === undefined ? 'no reason or warning' : `${String(problem.code)}: ${String(problem.message)}`
  return `kit.ok ${String(kit.ok)}, kit.source ${String(kit.source)}, ${detail}`
}

/**
 * Whether `path` is inside `folder`, compared as resolved paths (case-insensitive on Windows).
 * @param {string} folder The containing folder.
 * @param {string} path The path to test.
 * @returns {boolean} True when `path` is below `folder`.
 */
function isInside(folder, path) {
  const fold = value => (process.platform === 'win32' ? value.toLowerCase() : value)
  const base = fold(resolve(folder))
  return fold(resolve(path)).startsWith(base.endsWith(sep) ? base : base + sep)
}

/**
 * Judge the packed Host's answer to `GET /api/aidlc/kit` (runtime.ts `kitCheck`: it locates the kit and runs
 * `--version` through the Host's real kit runner, with no session and no model). The packed app passes only
 * when it found and ran ITS OWN unpacked kit: HTTP 200, `ok` true, `source` `bundled` (not `legacy`, `env`
 * or `setting`) and `root` inside the app's own unpacked resources:
 * `<folder of the executable>/resources/app.asar.unpacked/` on Windows and Linux,
 * `<folder of the executable>/../Resources/app.asar.unpacked/` on macOS (the executable is
 * `Cortex.app/Contents/MacOS/Cortex`, the resources are `Cortex.app/Contents/Resources`).
 * `retry` is true when asking again can help (the route did not answer 200, or the kit run failed, which a
 * cold first Python start can cause); a kit from the wrong source or folder never changes by waiting.
 * @param {{ status: number, body: string }} answer The route's answer.
 * @param {string} executable The packed app's executable.
 * @param {string} [platform] The platform the app was packed for; `process.platform` by default.
 * @returns {{ ok: boolean, retry: boolean, detail: string, version: string | undefined, python: string | undefined, root: string | undefined }}
 *   The verdict, and one line with `ok`, `source`, `root` and the reason code and message.
 */
export function bundledKitFound(answer, executable, platform = process.platform) {
  let body
  try { body = JSON.parse(answer.body) } catch { body = undefined }
  const none = { version: undefined, python: undefined, root: undefined }
  if (answer.status !== 200 || body === null || typeof body !== 'object') {
    return { ok: false, retry: true, detail: `HTTP ${String(answer.status)} ${String(answer.body).slice(0, 200)}`, ...none }
  }
  const reason = body.reason !== null && typeof body.reason === 'object' ? `${String(body.reason.code)}: ${String(body.reason.message)}` : 'none'
  const root = typeof body.root === 'string' && body.root !== '' ? body.root : undefined
  const folder = dirname(resolve(executable))
  const expected = platform === 'darwin' ? join(folder, '..', 'Resources', 'app.asar.unpacked') : join(folder, 'resources', 'app.asar.unpacked')
  const detail = `kit ok ${String(body.ok)}, source ${String(body.source)}, root ${root ?? 'none'}, reason ${reason}`
  const fields = { version: typeof body.version === 'string' ? body.version : undefined, python: typeof body.python === 'string' ? body.python : undefined, root }
  if (body.source !== 'bundled') return { ok: false, retry: false, detail: `${detail}; the kit must be the bundled one`, ...fields }
  if (root !== undefined && !isInside(expected, root)) return { ok: false, retry: false, detail: `${detail}; the kit must be inside ${expected}`, ...fields }
  if (body.ok !== true || root === undefined) return { ok: false, retry: true, detail, ...fields }
  return { ok: true, retry: false, detail, ...fields }
}

/**
 * Ask the system for a local port nothing listens on.
 * @returns {Promise<number>} A free loopback port.
 */
function freePort() {
  return new Promise((resolvePromise, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => {
        if (address !== null && typeof address === 'object') resolvePromise(address.port)
        else reject(new Error('AIDLC smoke: no free local port'))
      })
    })
  })
}

/**
 * Stop a started app and everything it started (the Host and its children). On Windows `taskkill /T`
 * ends the process tree. Elsewhere the app was started detached (see `smokePackedApp`), so it leads its
 * own process group and the whole group is ended; when that is refused (the app was not started detached,
 * or the group is already gone) only the app itself is ended.
 * @param {{ pid?: number, kill: (signal?: string) => boolean }} child The started app.
 */
function stopProcessTree(child) {
  if (child.pid === undefined) return
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    return
  }
  try {
    process.kill(-child.pid, 'SIGKILL')
  } catch {
    child.kill('SIGKILL')
  }
}

/**
 * Smoke-start a packed desktop app: run it with a throwaway home and profile on a local debugging port, wait
 * until its shell reaches `/api/aidlc/state` (the route's own answer without a session, see `routeReached`), then ask
 * the same page for `/api/aidlc/kit` until the packed Host reports that it found and ran its own unpacked
 * kit (see `bundledKitFound`; asked again inside the same wait, since a cold kit run can be slow), then stop
 * it and remove both folders. The app is always stopped, also when a check fails. The app never inherits
 * `ELECTRON_RUN_AS_NODE` or `AIDLC_KIT`, and is started with `CORTEX_DESKTOP_SKIP_PROTOCOL_CLIENT=1` (the
 * opt-out of the `cortex://` link handler registration). Off Windows it is started detached, as the leader
 * of its own process group, so that the stop ends the Host too. The options exist for the spec; the command
 * line passes none.
 * @param {string} executable The packed app's executable.
 * @param {{ spawn?: Function, route?: Function, stop?: Function, port?: number, timeoutMs?: number, intervalMs?: number }} [options]
 *   Replacements for the process start, the route check and the stop, a fixed port, and the wait.
 * @returns {Promise<{ port: number, attempts: number, elapsedMs: number, answer: { status: number, body: string }, kit: { version: string | undefined, python: string | undefined, root: string, answer: { status: number, body: string } } }>}
 *   The port, the number of attempts, the wait, the state answer and the kit answer that proved it.
 */
export async function smokePackedApp(executable, options = {}) {
  const start = options.spawn ?? spawn
  const route = options.route ?? desktopStateRoute
  const stop = options.stop ?? stopProcessTree
  const timeoutMs = options.timeoutMs ?? SMOKE_TIMEOUT_MS
  const intervalMs = options.intervalMs ?? SMOKE_INTERVAL_MS
  const stat = await lstat(executable).catch(() => undefined)
  if (stat === undefined || !stat.isFile()) throw new Error(`AIDLC smoke: no packed app at ${executable}`)
  const port = options.port ?? await freePort()
  const root = await mkdtemp(join(tmpdir(), 'cortex-smoke-'))
  const home = join(root, 'home')
  const profile = join(root, 'profile')
  let child
  try {
    await mkdir(home)
    await mkdir(profile)
    let exit
    // A caller that itself runs on Electron as Node must not turn the app into a plain Node process.
    // Nor may a kit from somewhere else (`AIDLC_KIT`) stand in for the one the app ships. Windows variable
    // names are case-insensitive, so they are matched in upper case.
    const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !SMOKE_DROPPED_ENV.includes(name.toUpperCase())))
    child = start(executable, [`--remote-debugging-port=${port}`, `--user-data-dir=${profile}`], {
      env: { ...inherited, CORTEX_HOME: home, CORTEX_DESKTOP_SKIP_PROTOCOL_CLIENT: '1' }, stdio: 'ignore',
      detached: process.platform !== 'win32',
    })
    child.once('error', (error) => {
      exit ??= `it could not be started (${error instanceof Error ? error.message : String(error)})`
    })
    child.once('exit', (code, signal) => {
      exit ??= `it exited with ${signal === null || signal === undefined ? `code ${String(code)}` : String(signal)}`
    })
    const began = Date.now()
    let last = 'no answer yet'
    /** The state answer, once the shell reached the route; from then on the kit route is asked. */
    let reached
    for (let attempts = 1; ; attempts += 1) {
      if (exit !== undefined) throw new Error(`AIDLC smoke: the packed app did not stay up: ${exit} (last: ${last})`)
      let verdict
      try {
        if (reached === undefined) {
          const answer = await route(port, undefined)
          let body
          try { body = JSON.parse(answer.body) } catch { body = undefined }
          if (routeReached(answer, body, undefined)) reached = answer
          else last = `HTTP ${String(answer.status)} ${String(answer.body).slice(0, 200)}`
        }
        if (reached !== undefined) {
          const answer = await route(port, undefined, KIT_ROUTE)
          verdict = bundledKitFound(answer, executable)
          last = verdict.detail
          if (verdict.ok) {
            return {
              port, attempts, elapsedMs: Date.now() - began, answer: reached,
              kit: { version: verdict.version, python: verdict.python, root: verdict.root, answer },
            }
          }
        }
      } catch (error) {
        last = error instanceof Error ? error.message : String(error)
      }
      if (verdict !== undefined && !verdict.retry) {
        throw new Error(`AIDLC smoke: the packed Host did not find its own bundled kit (${last})`)
      }
      if (Date.now() - began >= timeoutMs) {
        const what = reached === undefined ? 'the packed app did not reach /api/aidlc/state' : 'the packed Host did not find and run its own bundled kit'
        throw new Error(`AIDLC smoke: ${what} in ${Math.round(timeoutMs / 1000)} s (last: ${last})`)
      }
      await new Promise((resolvePromise) => { setTimeout(resolvePromise, intervalMs) })
    }
  } finally {
    if (child !== undefined) stop(child)
    // The stopped app can hold its profile files for a moment on Windows.
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }).catch((error) => {
      process.stderr.write(`AIDLC smoke: could not remove ${root} (${error instanceof Error ? error.message : String(error)})\n`)
    })
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      resources: { type: 'string' }, source: { type: 'string' }, python: { type: 'string' },
      'cdp-port': { type: 'string' }, session: { type: 'string' }, app: { type: 'string' },
    },
    allowPositionals: false,
  })
  if (values.app !== undefined) {
    const result = await smokePackedApp(resolve(values.app))
    console.log(JSON.stringify(result.answer))
    console.log(JSON.stringify(result.kit.answer))
    console.log(`AIDLC smoke: the packed app started, its shell reached /api/aidlc/state (no session open) and its Host `
      + `found and ran its own bundled kit (kit ${result.kit.version ?? 'unknown'}, Python ${result.kit.python ?? 'unknown'}, `
      + `kit at ${result.kit.root.split(sep).join('/')}) after ${Math.round(result.elapsedMs / 1000)} s on port ${result.port}; `
      + `app stopped, throwaway home and profile removed`)
    return
  }
  if (values['cdp-port'] !== undefined) {
    const port = Number(values['cdp-port'])
    if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error(`AIDLC state: --cdp-port must be a port number, got ${JSON.stringify(values['cdp-port'])}`)
    const answer = await desktopStateRoute(port, values.session)
    console.log(JSON.stringify(answer))
    let body
    try { body = JSON.parse(answer.body) } catch { body = undefined }
    if (!routeReached(answer, body, values.session)) {
      if (values.session === undefined) throw new Error(`AIDLC state: the desktop shell did not reach the route (HTTP ${answer.status})`)
      throw new Error(`AIDLC state: the desktop shell did not reach the route for a live session with the bundled kit found (HTTP ${answer.status}, session ${answer.session ?? 'none'}; ${describeKitBlock(body)})`)
    }
    if (values.session === undefined) console.log('AIDLC state: route reached without a session; run with --session auto against a live session for the acceptance check')
    else console.log(`AIDLC state: route reached for session ${answer.session}; the Host found the bundled kit (${describeKitBlock(body)})`)
    return
  }
  if (values.resources === undefined) throw new Error('usage: --resources <dir> [--source <prepared cortex>] [--python <exe>] | --cdp-port <port> [--session <id|auto>] | --app <packed executable>')
  const resourcesDir = resolve(values.resources)
  const kitRoot = join(resourcesDir, 'app.asar.unpacked', 'cortex', AIDLC_KIT_DIRECTORY)
  if (values.source !== undefined) {
    const files = await verifyAidlcKitUnpack(resolve(values.source), resourcesDir, { required: true })
    console.log(`AIDLC kit: ${files.length} files unpacked as real files with unchanged bytes (tree-sitter files likewise)`)
  }
  const vendored = await verifyVendoredKit(kitRoot, { packed: true })
  console.log(`AIDLC kit: ${vendored.files} files match VENDORED.json (kit ${vendored.version})`)
  const parsers = await verifyVendoredTreeSitter(join(resourcesDir, 'app.asar.unpacked', 'cortex', AIDLC_TREE_SITTER_DIRECTORY), { packed: true })
  console.log(`AIDLC tree-sitter: ${parsers.files} unpacked files of ${parsers.packages} packages match VENDORED.json`)
  const python = findPython(values.python)
  console.log(`AIDLC kit: ${await packedKitVersion(resourcesDir, python)} (${python.join(' ')}, kit at ${kitRoot.split(sep).join('/')})`)
}

if (import.meta.main) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}
