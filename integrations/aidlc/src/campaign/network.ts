/**
 * Dependency downloads are declared and consented, never silent (B.4). The engine decides per
 * build whether the toolchain may fetch: nothing that can fetch runs before the person approved
 * the campaign design (whose Network section lists each registry host and why); with a lock file
 * or vendor folder the build runs offline first and fetches only when that failed for a missing
 * package and the choice allows it; under `offline only` a missing package parks the unit. Every
 * fetch that ran is recorded as evidence. Only the toolchain contacts its registry; Cortex code
 * makes no request.
 */

import type { NetworkChoice } from './types.js'
import { basename } from './util.js'

export type Ecosystem = 'cargo' | 'npm' | 'go' | 'pip'

export interface Registry { host: string; purpose: string; tool: string }

export const REGISTRIES: Readonly<Record<Ecosystem, Registry[]>> = {
  cargo: [
    { host: 'index.crates.io', purpose: 'Rust package index (crate versions)', tool: 'cargo' },
    { host: 'static.crates.io', purpose: 'Rust package downloads', tool: 'cargo' },
  ],
  npm: [{ host: 'registry.npmjs.org', purpose: 'npm packages', tool: 'npm' }],
  go: [
    { host: 'proxy.golang.org', purpose: 'Go module downloads', tool: 'go' },
    { host: 'sum.golang.org', purpose: 'Go module checksums', tool: 'go' },
  ],
  pip: [
    { host: 'pypi.org', purpose: 'Python package index', tool: 'pip' },
    { host: 'files.pythonhosted.org', purpose: 'Python package downloads', tool: 'pip' },
  ],
}

export const PARK_OFFLINE = 'Needs a package that is not available offline'
export const PARK_FETCH_FAILED = 'Needs a package that could not be downloaded from the listed registries'
export const BLOCKED_BEFORE_APPROVAL = 'No build runs before the campaign design is approved'

/** Lock files and vendor folders that make an offline build possible, by ecosystem. */
export function offlineEvidence(ecosystem: Ecosystem, paths: readonly string[]): { ready: boolean; lock: string | null; vendor: string | null } {
  const names = new Set(paths.map(p => p.replace(/\\/gu, '/')))
  const has = (re: RegExp): string | null => [...names].find(p => re.test(p)) ?? null
  switch (ecosystem) {
    case 'cargo': {
      const lock = has(/(^|\/)Cargo\.lock$/u)
      const vendor = has(/(^|\/)vendor\/[^/]+\/Cargo\.toml$/u) ?? has(/(^|\/)\.cargo\/config(\.toml)?$/u)
      return { ready: lock !== null || vendor !== null, lock, vendor }
    }
    case 'npm': {
      const lock = has(/(^|\/)(package-lock\.json|npm-shrinkwrap\.json)$/u)
      const vendor = has(/(^|\/)node_modules\/[^/]+\/package\.json$/u)
      return { ready: lock !== null || vendor !== null, lock, vendor }
    }
    case 'go': {
      const lock = has(/(^|\/)go\.sum$/u)
      const vendor = has(/(^|\/)vendor\/modules\.txt$/u)
      return { ready: lock !== null || vendor !== null, lock, vendor }
    }
    case 'pip': {
      const lock = has(/(^|\/)(requirements[^/]*\.lock|poetry\.lock|uv\.lock|requirements\.txt)$/u)
      const vendor = has(/(^|\/)(wheelhouse|vendor)\/[^/]+\.whl$/u)
      return { ready: vendor !== null, lock, vendor }
    }
  }
}

export type NetworkMode = 'offline' | 'fetch'

/** Arguments and environment one build gets for a network mode. */
export function networkFlags(ecosystem: Ecosystem, mode: NetworkMode, evidence: { lock: string | null; vendor: string | null }): { args: string[]; env: Record<string, string> } {
  switch (ecosystem) {
    case 'cargo':
      if (mode === 'offline') return { args: evidence.lock !== null ? ['--frozen'] : ['--offline'], env: { CARGO_NET_OFFLINE: 'true' } }
      return { args: evidence.lock !== null ? ['--locked'] : [], env: {} }
    case 'npm':
      return mode === 'offline' ? { args: ['--offline', '--no-audit', '--no-fund'], env: { npm_config_offline: 'true' } } : { args: ['--no-audit', '--no-fund'], env: {} }
    case 'go':
      if (mode === 'offline') return { args: [], env: evidence.vendor !== null ? { GOFLAGS: '-mod=vendor', GOPROXY: 'off' } : { GOPROXY: 'off', GOFLAGS: '-mod=mod' } }
      // the module proxy only: Go's default `,direct` fallback would let the toolchain contact
      // version-control hosts that the approved Network section does not list (checksums still
      // go to sum.golang.org, the default GOSUMDB)
      return { args: [], env: { GOFLAGS: '-mod=mod', GOPROXY: 'https://proxy.golang.org' } }
    case 'pip': {
      const dir = evidence.vendor !== null ? evidence.vendor.replace(/\/[^/]+\.whl$/u, '') : 'wheelhouse'
      return mode === 'offline' ? { args: ['--no-index', '--find-links', dir], env: { PIP_NO_INDEX: '1' } } : { args: [], env: {} }
    }
  }
}

/**
 * Sources a project can declare for itself that the toolchain fetches from their own hosts, not
 * from the registries above (the Network section says so; the flags cannot narrow them).
 */
export const OWN_SOURCES: Readonly<Record<Ecosystem, string>> = {
  cargo: 'git dependencies and other registries declared in `Cargo.toml` or `.cargo/config.toml`',
  npm: 'git, tarball-URL or other-registry dependencies declared in `package.json`, the lock file or `.npmrc`',
  go: "modules the project's Go settings mark private (`GOPRIVATE`, `GONOPROXY`)",
  pip: 'URL, git or extra-index entries in the requirements',
}

/** The toolchain failed because a package is not available offline. */
export function missingPackage(ecosystem: Ecosystem, output: string): boolean {
  const patterns: Readonly<Record<Ecosystem, RegExp>> = {
    cargo: /no matching package named|failed to (?:download|get|load source for)|attempting to make an HTTP request, but --(?:offline|frozen) was specified|unable to update registry|failed to select a version for the requirement/iu,
    npm: /ENOTCACHED|ENOTFOUND|offline mode|request to https?:\/\/\S+ failed|404 Not Found - GET|Could not resolve dependency/iu,
    go: /cannot find module providing package|module lookup disabled by GOPROXY=off|missing go\.sum entry|inconsistent vendoring|no required module provides package/iu,
    pip: /No matching distribution found|Could not find a version that satisfies the requirement/iu,
  }
  return patterns[ecosystem].test(output)
}

export interface NetworkPolicy { approved: boolean; choice: NetworkChoice; ecosystem: Ecosystem | null; ready: boolean }

export type NetworkDecision = { run: NetworkMode } | { park: string } | { blocked: string }

/** The first build of a unit or campaign. */
export function firstBuild(policy: NetworkPolicy): NetworkDecision {
  if (!policy.approved) return { blocked: BLOCKED_BEFORE_APPROVAL }
  if (policy.ecosystem === null) return { run: 'offline' }
  if (policy.ready || policy.choice === 'offline-only') return { run: 'offline' }
  return { run: 'fetch' }
}

/** After an offline build failed: fetch, park or stop. */
export function afterOfflineFailure(policy: NetworkPolicy, output: string): NetworkDecision | null {
  if (!policy.approved) return { blocked: BLOCKED_BEFORE_APPROVAL }
  if (policy.ecosystem === null || !missingPackage(policy.ecosystem, output)) return null // an ordinary compile error: repair, not fetch
  return policy.choice === 'allow-listed' ? { run: 'fetch' } : { park: PARK_OFFLINE }
}

/** The evidence line of a fetch that ran (the command as text, never its output). */
export function fetchRecord(ecosystem: Ecosystem, argv: readonly string[], at: string): { registry: string; command: string; at: string } {
  const parts = [basename((argv[0] ?? '').replace(/\\/gu, '/')), ...argv.slice(1)].map(a => (/\s/u.test(a) ? `"${a}"` : a))
  return { registry: REGISTRIES[ecosystem][0]!.host, command: parts.join(' ').slice(0, 400), at }
}

/** A build may run only when the stage allows it and the design is approved. */
export function buildAllowed(stage: string, approved: boolean): boolean {
  return approved && (stage === 'running' || stage === 'integrating')
}
