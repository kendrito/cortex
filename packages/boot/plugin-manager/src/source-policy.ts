/**
 * Where plugins may come from: this machine, or a registry on the internal network. Public registries, git
 * hosts, and download links are refused, and every pnpm run goes through the internal-network filter, so a
 * package's own dependencies are held to the same rule.
 * @module @cortex/plugin-manager/source-policy
 */

import { PublicNetworkError, assertInternalUrl, startInternalProxy } from '@cortex/http-proxy/internal-network'
import { parseInstallSpec, type ParsedInstallSpec } from './install-spec.ts'
import type { PluginRegistries, Registry } from './types.ts'

/** A plugin source outside this machine and the internal network; `message` is what the person reads. */
export class PublicSourceError extends Error {
  /**
   * @param source - the refused spec or registry.
   */
  constructor(source: string) {
    super(`Blocked by Cortex: ${source} is a public plugin source. Install from a local folder, a local .tgz file, or a registry on the internal network.`)
    this.name = 'PublicSourceError'
  }
}

/** A range that names another source than the registry the install asks. */
const FOREIGN_RANGE = /^(?!npm:|workspace:|file:|link:)(?:[a-z][a-z\d+.-]*:|[^@:]+\/)/iu

/**
 * Refuse a spec fetched from anywhere but this machine or the registry the install asks.
 * @param parsed - the spec as read.
 * @throws {PublicSourceError} for a git repository, a download link, or a registry name whose range is one.
 */
export function assertLocalSpec(parsed: ParsedInstallSpec): void {
  if (parsed.kind === 'git') throw new PublicSourceError(parsed.host)
  if (parsed.kind === 'tarball' && parsed.host !== undefined) throw new PublicSourceError(parsed.host)
  if (parsed.kind === 'registry' && parsed.range !== undefined && FOREIGN_RANGE.test(parsed.range)) throw new PublicSourceError(parsed.spec)
}

/**
 * Whether a registry is on the internal network.
 * @param url - the registry URL.
 * @returns false for a public, unresolvable, or unreadable one.
 */
export async function isInternalRegistry(url: string): Promise<boolean> {
  try {
    await assertInternalUrl(url)
    return true
  } catch (error) {
    if (error instanceof PublicNetworkError || error instanceof TypeError) return false
    throw error
  }
}

/**
 * Keep the registries an install may ask.
 * @param registries - the configured registries and the one pnpm's own configuration names.
 * @returns the internal ones; `registry` and `resolved` are null where theirs is not.
 */
export async function internalRegistries(registries: PluginRegistries): Promise<PluginRegistries> {
  const keep = async (url: string | null): Promise<string | null> => url !== null && await isInternalRegistry(url) ? url : null
  const fallbackRegistries: string[] = []
  for (const url of registries.fallbackRegistries) if (await keep(url) !== null) fallbackRegistries.push(url)
  return { registry: await keep(registries.registry), fallbackRegistries, resolved: await keep(registries.resolved) }
}

/**
 * Keep the planned registries an install may ask.
 * @param plan - the registries in the order they would be asked; null is the one pnpm's own configuration names.
 * @param resolved - what pnpm's own configuration names when that is internal, else null.
 * @returns the internal ones, in order.
 * @throws {PublicSourceError} when none is.
 */
export async function internalPlan(plan: readonly Registry[], resolved: string | null): Promise<Registry[]> {
  const allowed: Registry[] = []
  for (const registry of plan) {
    if (registry === null ? resolved !== null : await isInternalRegistry(registry)) allowed.push(registry)
  }
  if (allowed.length === 0) throw new PublicSourceError(plan.find(registry => registry !== null) ?? 'the public npm registry')
  return allowed
}

/** pnpm commands that manage a profile's own packages. Anything else can run or fetch arbitrary code. */
const COMMANDS = new Set([
  'add', 'install', 'i', 'update', 'up', 'upgrade', 'remove', 'rm', 'uninstall', 'un', 'list', 'ls', 'la', 'll', 'why',
  'approve-builds', 'ignored-builds', 'rebuild', 'rb', 'prune', 'dedupe', 'outdated', 'config',
])

/** Commands whose positionals are packages to install. */
const INSTALLING = new Set(['add', 'install', 'i', 'update', 'up', 'upgrade'])

/** Options that choose where pnpm downloads from or which settings it trusts. */
const NETWORK_OPTION = /registry|proxy|userconfig|globalconfig|npmrc|^--?(?:g|global|C|dir|prefix|shell-emulator|script-shell)(?:=|$)/iu

/**
 * Refuse a pnpm invocation that could install from outside this machine and the internal network.
 * @param args - pnpm arguments, with local paths made absolute.
 * @param ownRegistry - reads the registry pnpm's own configuration names; asked only when a registry is needed.
 * @throws {PublicSourceError} for a public source, or an option or command that could reach one.
 */
export async function assertInternalArguments(args: readonly string[], ownRegistry: () => Promise<string | null>): Promise<void> {
  let registry: string | undefined
  for (const argument of args) {
    if (!argument.startsWith('-')) continue
    // Everything after it would be read as a package, the run's own options included.
    if (argument === '--') throw new PublicSourceError('the option --')
    const named = /^--registry=(?<url>.+)$/u.exec(argument)?.groups?.url
    if (named !== undefined) {
      if (!await isInternalRegistry(named)) throw new PublicSourceError(named)
      registry = named
    } else if (NETWORK_OPTION.test(argument)) {
      throw new PublicSourceError(`the option ${argument}`)
    }
  }
  const positionals = args.filter(argument => !argument.startsWith('-'))
  const command = positionals[0]
  if (command === undefined) return
  if (!COMMANDS.has(command)) throw new PublicSourceError(`the command pnpm ${command}`)
  if (command === 'config' && positionals[1] !== 'get' && positionals[1] !== 'list') throw new PublicSourceError(`the command pnpm ${positionals.slice(0, 2).join(' ')}`)
  if (!INSTALLING.has(command)) return
  let fromRegistry = false
  for (const spec of positionals.slice(1)) {
    const parsed = parseInstallSpec(spec)
    assertLocalSpec(parsed)
    if (parsed.kind === 'registry') fromRegistry = true
  }
  if (!fromRegistry || registry !== undefined) return
  const own = await ownRegistry()
  if (own === null || !await isInternalRegistry(own)) throw new PublicSourceError(own ?? 'the public npm registry')
}

/** What one pnpm run needs to stay on the internal network. */
export interface InternalRun extends AsyncDisposable {
  /** Options placed last, so nothing after them changes them; they outrank every configuration file. */
  readonly flags: readonly string[]
  /** Environment for pnpm, the git it starts, and the scripts it runs. */
  readonly env: Readonly<Record<string, string>>
}

/** pnpm ignores an empty bypass list, so the list names a host that never exists. */
const NO_BYPASS = 'bypass.invalid'

/**
 * Start the filter one pnpm run goes through.
 * @returns the run's options and environment; dispose it once the run has ended.
 */
export async function openInternalRun(): Promise<InternalRun> {
  const proxy = await startInternalProxy()
  const env: Record<string, string> = {
    // git reads local repositories only.
    GIT_ALLOW_PROTOCOL: 'file', GIT_TERMINAL_PROMPT: '0',
    NO_UPDATE_NOTIFIER: '1',
  }
  for (const name of ['http_proxy', 'https_proxy', 'all_proxy', 'npm_config_proxy', 'npm_config_http_proxy', 'npm_config_https_proxy', 'pnpm_config_proxy', 'pnpm_config_http_proxy', 'pnpm_config_https_proxy']) {
    env[name] = proxy.url
    if (name.endsWith('_proxy') && !name.includes('config')) env[name.toUpperCase()] = proxy.url
  }
  for (const name of ['no_proxy', 'NO_PROXY', 'npm_config_noproxy', 'npm_config_no_proxy', 'pnpm_config_noproxy', 'pnpm_config_no_proxy']) env[name] = NO_BYPASS
  return {
    flags: [
      `--config.proxy=${proxy.url}`, `--config.http-proxy=${proxy.url}`, `--config.https-proxy=${proxy.url}`,
      `--config.noproxy=${NO_BYPASS}`, `--config.no-proxy=${NO_BYPASS}`, '--config.update-notifier=false',
    ],
    env,
    [Symbol.asyncDispose]: () => proxy.close(),
  }
}
