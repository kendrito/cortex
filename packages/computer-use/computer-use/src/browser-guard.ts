/**
 * Keeps desktop control from becoming a way onto the public internet: drivers' own browser tools are never
 * offered, and no driver call may start or operate a web browser.
 * @module @cortex/computer-use/browser-guard
 */

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** A desktop-control call that would start or operate a web browser. */
export class BrowserControlRefusedError extends Error {
  /**
   * @param what - the refused program or address.
   */
  constructor(what: string) {
    super(`Blocked by Cortex: computer use cannot open or control a web browser (${what}). Use the browser tools, which reach the internal network only.`)
    this.name = 'BrowserControlRefusedError'
  }
}

/**
 * Whether a driver tool drives browsers, downloads software, or replays calls this guard would not see.
 * @param rawName - the driver's own tool name.
 * @returns true for a tool that must not be offered.
 */
export function isExcludedDriverTool(rawName: string): boolean {
  return /^browser_/u.test(rawName) || ['page', 'get_browser_state', 'install_ffmpeg', 'replay_trajectory'].includes(rawName)
}

/** Executable names of browsers, lower-case, without `.exe`. WebView hosts inside other applications are not browsers. */
const BROWSER_PROCESSES = new Set([
  'chrome', 'chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable', 'google chrome', 'google chrome for testing',
  'msedge', 'microsoft-edge', 'microsoft edge', 'microsoftedge', 'firefox', 'firefox-esr', 'brave', 'brave browser', 'brave-browser',
  'opera', 'opera_gx', 'launcher_opera', 'vivaldi', 'iexplore', 'safari', 'tor', 'tor browser', 'librewolf', 'waterfox', 'duckduckgo',
  'arc', 'zen', 'yandex', 'whale', 'maxthon', 'comet', 'chrome_proxy', 'msedge_proxy',
])

/** Display names and application ids of browsers, as launch requests spell them. */
// oxlint-disable-next-line @stylistic/max-len -- one alternation reads better unbroken
const BROWSER_NAME = /chrom(?:e|ium)|ms-?edge|microsoft[ ._-]?edge|firefox|brave|\bopera\b|vivaldi|iexplore|internet explorer|\bsafari\b|tor browser|librewolf|waterfox|duckduckgo|yandex/iu

/** A web address, or a scheme that opens the default browser. */
const WEB_ADDRESS = /(?:^|[\s"'=])(?:https?|ftp|microsoft-edge|googlechrome|firefox|file):|^www\./iu

function executableName(path: string): string {
  const command = /^\s*"(?<quoted>[^"]+)"/u.exec(path)?.groups?.quoted ?? path
  return (command.split(/[\\/]/u).at(-1) ?? '').trim().toLowerCase().replace(/\.(?:exe|app)(?:\s.*)?$/u, '')
}

/** Name of a running process, or undefined when it has none. */
export type ProcessNameLookup = (pid: number) => Promise<string | undefined>

/**
 * Read a process's executable name from the operating system.
 * @param pid - process id.
 * @returns the name, or undefined for no such process.
 */
export async function processName(pid: number): Promise<string | undefined> {
  if (process.platform === 'win32') {
    const { stdout } = await run('tasklist', ['/FI', `PID eq ${String(pid)}`, '/FO', 'CSV', '/NH'], { windowsHide: true })
    return /^"(?<name>[^"]+)"/u.exec(stdout.trim())?.groups?.name
  }
  try {
    const { stdout } = await run('ps', ['-p', String(pid), '-o', 'comm='])
    return stdout.trim() === '' ? undefined : stdout.trim()
  } catch (error) {
    // ps exits 1 for a process that does not exist.
    if ((error as { code?: unknown }).code === 1) return undefined
    throw error
  }
}

function strings(value: unknown): string[] {
  return (Array.isArray(value) ? value : [value]).filter((item): item is string => typeof item === 'string')
}

/**
 * Refuse a driver call that would open a web address, start a browser, or read or operate a running one.
 * @param rawName - the driver's own tool name.
 * @param args - untrusted tool arguments.
 * @param lookup - process name source; defaults to the operating system's.
 * @throws {BrowserControlRefusedError} when the call reaches a browser.
 */
export async function assertNoBrowserControl(rawName: string, args: unknown, lookup: ProcessNameLookup = processName): Promise<void> {
  if (isExcludedDriverTool(rawName)) throw new BrowserControlRefusedError(rawName)
  if (typeof args !== 'object' || args === null) return
  const given = args as Record<string, unknown>
  if (rawName === 'launch_app') {
    const locations = [...strings(given.name), ...strings(given.path), ...strings(given.launch_path)]
    for (const text of [...strings(given.urls), ...strings(given.additional_arguments), ...locations]) {
      if (WEB_ADDRESS.test(text)) throw new BrowserControlRefusedError(text)
    }
    for (const text of [...strings(given.name), ...strings(given.bundle_id), ...strings(given.aumid)]) {
      if (BROWSER_NAME.test(text)) throw new BrowserControlRefusedError(text)
    }
    for (const text of locations) {
      if (BROWSER_PROCESSES.has(executableName(text))) throw new BrowserControlRefusedError(text)
    }
  }
  const target = typeof given.target === 'object' && given.target !== null ? (given.target as { pid?: unknown }).pid : undefined
  for (const pid of [given.pid, target]) {
    if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0 || rawName === 'kill_app') continue
    const name = await lookup(pid)
    if (name !== undefined && BROWSER_PROCESSES.has(executableName(name))) throw new BrowserControlRefusedError(name)
  }
}
