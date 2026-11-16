/**
 * The environment a kit process sees (MASTER-PLAN A.6 "Python"). Two parts:
 *   - `kitEnv(workspace)`: the fixed entries every kit run gets: the kit's project-root variable,
 *     no bytecode, no user site, UTF-8, no colour, and git never prompting.
 *   - `scrubEnv(base)`: when Cortex spawns the process itself (the node spawner), only the entries a
 *     Python and git need to start are copied from the host's environment: the system folders,
 *     temp and home folders and the locale. Everything else is dropped, in particular API keys,
 *     tokens, `PYTHON*` (search paths, startup files) and `GIT_*` (which could point git at another
 *     repository). With the host's subprocess service, the service's own scrubbed base is used and
 *     only `kitEnv` is added.
 *   - `kitProcessEnv(...)`: what the runner sends: the above plus the git hardening
 *     (`gitHardeningEnv`), the repository pin (`gitPinEnv`), a `PATH` without relative entries and
 *     without entries inside the workspace or a folder its agents may write (`safeSearchPath`), and
 *     the review-record key (review-key.ts).
 */

import { realpathSync } from 'node:fs'
import { posix, win32 } from 'node:path'
import { GIT_NO_FETCH_ENV, KIT_PROJECT_VAR } from './constants.js'
import { REVIEW_KEY_VAR } from './review-key.js'

/** Entries copied from the host environment, compared case-insensitively (Windows names vary in case). */
export const ENV_ALLOW: readonly string[] = [
  'PATH', 'PATHEXT', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC',
  'TEMP', 'TMP', 'TMPDIR',
  'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA',
  'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432', 'COMMONPROGRAMFILES',
  'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS', 'OS',
  'USER', 'USERNAME', 'LOGNAME', 'SHELL',
  'LANG', 'LANGUAGE', 'LC_ALL', 'LC_CTYPE', 'TZ',
  'XDG_CONFIG_HOME',
]

/** Never copied even if a future allowlist row matches: anything that looks like a credential. */
const SECRET = /(TOKEN|SECRET|PASSW|API_?KEY|PRIVATE|CREDENTIAL|AUTH|COOKIE|SESSION)/iu

const ALLOW = new Set(ENV_ALLOW)

export function scrubEnv(base: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(base)) {
    if (value === undefined || !ALLOW.has(name.toUpperCase()) || SECRET.test(name)) continue
    out[name] = value
  }
  return out
}

/** The fixed entries of every kit run (added on top of a scrubbed base). */
export function kitEnv(workspace: string): Record<string, string> {
  return {
    [KIT_PROJECT_VAR]: workspace,
    PYTHONDONTWRITEBYTECODE: '1',
    PYTHONNOUSERSITE: '1',
    PYTHONUTF8: '1',
    PYTHONIOENCODING: 'utf-8',
    NO_COLOR: '1',
    GIT_TERMINAL_PROMPT: '0',
  }
}

/** Scrubbed base plus the fixed entries plus test-only extras; later entries win, by case-insensitive name. */
export function processEnv(base: Record<string, string | undefined>, workspace: string, extra: Record<string, string> = {}): Record<string, string> {
  const out = scrubEnv(base)
  const put = (name: string, value: string) => {
    for (const existing of Object.keys(out)) if (existing.toUpperCase() === name.toUpperCase()) delete out[existing]
    out[name] = value
  }
  for (const [name, value] of Object.entries({ ...kitEnv(workspace), ...extra })) put(name, value)
  return out
}

/**
 * Git settings every kit process forces (defects/pass-1-r1.md P1-1). `GIT_CONFIG_COUNT` entries are
 * read after the repository's own config, so they win over anything an agent writes into
 * `.git/config` (git 2.31 or newer):
 *   - `core.fsmonitor=false`: no monitor hook runs on an index refresh,
 *   - `core.hooksPath=<a folder that does not exist>`: no repository hook runs (`.git/hooks`, husky),
 *   - `core.pager=cat`, `log.showSignature=false`: no pager, no signature program,
 *   - `diff.submodule=short`: `git diff` / `show --patch` never start a child diff inside a
 *     submodule (with `diff`, that submodule's own diff.external / textconv would apply there),
 *   - `status.submoduleSummary=false`: a long-format status never runs `git submodule summary`.
 * git passes `GIT_CONFIG_COUNT` on to the git it starts in a submodule (submodule.c
 * prepare_other_repo_env keeps it), so these hold there too.
 * `GIT_OPTIONAL_LOCKS=0` keeps `git status` from writing the index (no lock taken in the person's
 * repository, and no index-change hook). `GIT_NO_FETCH_ENV` (constants.ts) keeps git from fetching
 * a missing object of a partial clone, which would start the remote's `uploadpack` program.
 * Settings git offers no way to switch off from outside (`diff.external`, diff and filter drivers)
 * are refused before the run instead (git-safety.ts), and so are the repo-local transport programs.
 */
export const GIT_FORCED_CONFIG: readonly (readonly [string, (hooksDir: string) => string])[] = [
  ['core.fsmonitor', () => 'false'],
  ['core.hooksPath', hooksDir => hooksDir],
  ['core.pager', () => 'cat'],
  ['log.showSignature', () => 'false'],
  ['diff.submodule', () => 'short'],
  ['status.submoduleSummary', () => 'false'],
]

/**
 * The hardening entries of a kit process. `hooksDir` is a folder that does not exist outside the
 * workspace (the runner uses one beside the kit). On Windows, `NoDefaultCurrentDirectoryInExePath`
 * stops the kit's `git` lookup from trying the current folder first (the runner also starts the kit
 * in the kit folder, never in the workspace).
 */
export function gitHardeningEnv(hooksDir: string, platform: string = process.platform): Record<string, string> {
  const env: Record<string, string> = { GIT_CONFIG_COUNT: String(GIT_FORCED_CONFIG.length), GIT_OPTIONAL_LOCKS: '0', ...GIT_NO_FETCH_ENV }
  GIT_FORCED_CONFIG.forEach(([key, value], index) => {
    env[`GIT_CONFIG_KEY_${String(index)}`] = key
    env[`GIT_CONFIG_VALUE_${String(index)}`] = value(hooksDir)
  })
  if (platform === 'win32') env.NoDefaultCurrentDirectoryInExePath = '1'
  return env
}

/** The repository a kit process is pinned to (git-safety.ts `GitPin`). */
export interface GitPinTarget { gitDir: string; commonDir: string; workTree: string | null }

/**
 * Pins git to the repository the pre-run scan saw (defects P1-1, round a3-r1). With `GIT_DIR` set,
 * git does not search for a repository: a `.git` folder or file, or a bare-looking root, that an
 * agent process creates in the workspace after the scan is never opened, so none of its settings
 * can start a program. `GIT_COMMON_DIR` makes git ignore a planted `commondir` file. When the scan
 * saw no repository (`pin` null), `GIT_DIR` names `noGitDir`, a folder that never exists: every git
 * call of the kit then answers "not a repository", as it did before in such a workspace. git drops
 * these three names for the git it starts inside a submodule, so submodules still resolve their own.
 */
export function gitPinEnv(pin: GitPinTarget | null, noGitDir: string): Record<string, string> {
  if (pin === null) return { GIT_DIR: noGitDir }
  return { GIT_DIR: pin.gitDir, GIT_COMMON_DIR: pin.commonDir, ...pin.workTree === null ? {} : { GIT_WORK_TREE: pin.workTree } }
}

/** The place a path resolves to with every link followed; throws when it cannot be resolved. */
export type SearchRealPath = (path: string) => string

const nativeRealPath: SearchRealPath = path => realpathSync.native(path)

/**
 * The host `PATH` without the entries an agent could plant a `git` or a `python` in: empty or
 * relative entries (they mean "the current folder"), drive-relative ones on Windows, and entries
 * inside the workspace (a project's `node_modules/.bin` when Cortex was started from one) or inside
 * one of `writable`, the folders outside the workspace its agent processes may write (hand-off
 * review R3-3). An entry counts as inside as it is written and also by the place it really is
 * (R3-7): a workspace reached through a junction, a `subst` drive or a linked folder (`/tmp` and
 * `/private/tmp`) is the same folder under another spelling. `realpath` follows the links; what it
 * cannot resolve (a folder that does not exist) is judged as written. The default follows links on
 * the host's own platform only, since another platform's paths mean nothing to this file system.
 * Returns the base's own name for the variable (`Path` on Windows), or null when the base has none.
 */
export function safeSearchPath(
  base: Record<string, string | undefined>, workspace: string, platform: string = process.platform,
  writable: readonly string[] = [], realpath?: SearchRealPath,
): { name: string; value: string } | null {
  const name = Object.keys(base).find(key => key.toUpperCase() === 'PATH' && base[key] !== undefined)
  if (name === undefined) return null
  const paths = platform === 'win32' ? win32 : posix
  const fold = (value: string) => platform === 'win32' ? value.toLowerCase() : value
  const trim = (value: string) => value.length > 1 ? value.replace(/[\\/]+$/u, '') : value
  const spelled = (value: string) => fold(trim(paths.resolve(value)))
  const follow = realpath ?? (platform === process.platform ? nativeRealPath : null)
  /** The real place of `value`, or null when links are not followed or it cannot be resolved. */
  const real = (value: string): string | null => {
    if (follow === null) return null
    try { return spelled(follow(value)) } catch { return null }
  }
  const below = (child: string, root: string) => child === root || child.startsWith(root.endsWith(paths.sep) ? root : root + paths.sep)
  // The workspace and the extra writable folders, each as written and (when it differs) as resolved.
  const roots = new Set<string>()
  for (const folder of [workspace, ...writable]) {
    if (typeof folder !== 'string' || folder.trim() === '') continue
    roots.add(spelled(folder))
    const resolved = real(folder)
    if (resolved !== null) roots.add(resolved)
  }
  const inside = (dir: string) => {
    const child = spelled(dir)
    for (const root of roots) if (below(child, root)) return true
    const resolved = real(dir)
    if (resolved === null || resolved === child) return false
    for (const root of roots) if (below(resolved, root)) return true
    return false
  }
  const rooted = (entry: string) => paths.isAbsolute(entry) && !(platform === 'win32' && /^[\\/](?![\\/])/u.test(entry))
  const kept = (base[name] as string).split(paths.delimiter)
    .map(entry => entry.trim().replace(/^"(.*)"$/u, '$1'))
    .filter(entry => entry !== '' && rooted(entry) && !inside(entry))
  return { name, value: kept.join(paths.delimiter) }
}

export interface KitProcessEnvOptions {
  /** The host environment: scrubbed for the node spawner; with the subprocess service only read for `PATH` and stale `GIT_*` names. */
  base: Record<string, string | undefined>
  /** True with the host subprocess service, which adds its own scrubbed base. */
  ownsBaseEnv: boolean
  workspace: string
  /** The folders outside the workspace its agent processes may write; their `PATH` entries are dropped too. */
  writableRoots?: readonly string[]
  /** Follows links for the `PATH` check (tests); default the real file system. */
  realpath?: SearchRealPath
  hooksDir: string
  platform?: string
  /** The review-record key (review-key.ts); absent in tests that do not need it. */
  reviewKey?: string
  /** The repository pin (`gitPinEnv`); the runner always passes it. Absent: git searches as usual. */
  git?: { pin: GitPinTarget | null; noGitDir: string }
  /** Test-only entries; they win over everything else. */
  extra?: Record<string, string>
}

/**
 * The environment of one kit process: the kit entries, the git hardening, the cleaned `PATH`, the
 * review key and the extras. With the subprocess service, `unset` lists the base's `GIT_*` names
 * the service must drop (a host `GIT_DIR` or `GIT_CONFIG_PARAMETERS` would point git at other
 * settings); the node spawner's allowlist never copies them.
 */
export function kitProcessEnv(options: KitProcessEnvOptions): { env: Record<string, string>; unset: string[] } {
  const platform = options.platform ?? process.platform
  const path = safeSearchPath(options.base, options.workspace, platform, options.writableRoots ?? [], options.realpath)
  const fixed: Record<string, string> = {
    ...gitHardeningEnv(options.hooksDir, platform),
    ...options.git === undefined ? {} : gitPinEnv(options.git.pin, options.git.noGitDir),
    ...path === null ? {} : { [path.name]: path.value },
    ...options.reviewKey === undefined ? {} : { [REVIEW_KEY_VAR]: options.reviewKey },
    ...options.extra,
  }
  if (!options.ownsBaseEnv) return { env: processEnv(options.base, options.workspace, fixed), unset: [] }
  const env: Record<string, string> = {}
  for (const [name, value] of Object.entries({ ...kitEnv(options.workspace), ...fixed })) {
    for (const existing of Object.keys(env)) if (existing.toUpperCase() === name.toUpperCase()) delete env[existing]
    env[name] = value
  }
  const own = new Set(Object.keys(env).map(name => name.toUpperCase()))
  const unset = Object.keys(options.base).filter(name => /^GIT_/iu.test(name) && options.base[name] !== undefined && !own.has(name.toUpperCase()))
  return { env, unset }
}
