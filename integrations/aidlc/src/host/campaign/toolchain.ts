/**
 * The toolchain probe (B.6): each tool the pair adapter names is asked for its version, inside the
 * campaign root's confinement (a probe is a project command like any other), with a short
 * deadline. The adapter turns the answers into its `ToolchainReport`. A project-local tool
 * (`cwd: 'target'`, the js->ts `tsc`) is probed from the target root (A07 request 7b). The report
 * is cached per campaign and refreshed only on a person's request (start again, Retry).
 */

import { join } from 'node:path'
import type { PairAdapter, ToolchainReport } from '../../campaign/index.js'
import type { SessionLike } from '../internal.js'
import type { ConfinedRunner } from './spawn.js'

export const PROBE_TIMEOUT_MS = 20_000

/** The first version-looking token of a probe's output. */
export function versionOf(text: string): string | null {
  const match = /\b(\d+\.\d+(?:\.\d+)?(?:[-+][\w.]+)?)\b/u.exec(text)
  return match === null ? null : match[1]!
}

export interface ProbeInput {
  adapter: PairAdapter
  runner: ConfinedRunner
  session: SessionLike
  workspace: string
  targetRoot: string
  signal?: AbortSignal
}

/**
 * Probes run before the design approval, so nothing they start may fetch (B.1, B.4): a `go.mod`
 * naming a newer toolchain makes `go version` download one (GOTOOLCHAIN defaults to auto), and a
 * `rust-toolchain.toml` makes `cargo --version` install one through rustup.
 */
export const PROBE_ENV: Readonly<Record<string, string>> = { GOTOOLCHAIN: 'local', GOTELEMETRY: 'off', RUSTUP_AUTO_INSTALL: '0' }

/** The environment of a version probe: the adapter's workspace caches plus the no-fetch switches. */
export function probeEnv(adapter: PairAdapter, workspace: string): Record<string, string> {
  return { ...adapter.cacheEnv(workspace), ...PROBE_ENV }
}

export async function probeToolchain(input: ProbeInput): Promise<ToolchainReport> {
  const found: Record<string, { ok: boolean; version: string | null }> = {}
  const env = probeEnv(input.adapter, input.workspace)
  for (const tool of input.adapter.tools) {
    const cwd = tool.cwd === 'target' ? join(input.workspace, input.targetRoot) : input.workspace
    const result = await input.runner.run({ argv: tool.probe, cwd, env, session: input.session, timeoutMs: PROBE_TIMEOUT_MS, ...input.signal === undefined ? {} : { signal: input.signal } })
    const ok = result.infrastructure === null && result.code === 0 && !result.timedOut
    found[tool.name] = { ok, version: ok ? versionOf(`${result.stdout}\n${result.stderr}`) : null }
  }
  return input.adapter.probe(found)
}

/** The install hint sentence for a missing target toolchain (the problem card and the reminder). */
export function missingTargetText(report: ToolchainReport): string {
  const missing = report.missing.filter(m => m.role === 'target')
  if (missing.length === 0) return ''
  return missing.map(m => `${m.name} (${m.purpose}): ${m.hint}`).join(' ')
}
