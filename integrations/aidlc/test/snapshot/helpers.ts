/**
 * Shared helpers for the snapshot suites: fixture locations (the suites run from `.cache/test`,
 * so fixtures are found by walking up to the package), a default host state, the general
 * workspace on the in-memory file system, and a body validity assertion.
 */

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { validateBody } from '../../src/contract/index.js'
import type { AidlcBody } from '../../src/contract/index.js'
import { MemoryWorkspaceFs, SnapshotBuilder } from '../../src/snapshot/index.js'
import type { HostState } from '../../src/snapshot/index.js'
import { AT, ROOT, TODAY, generalWorkspace, rooted } from '../fixtures/workspaces/general.js'

/** The package folder (integrations/aidlc), found from this module's location. */
export function packageRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url))
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(dir, 'test', 'fixtures', 'workspaces'))) return dir
    dir = dirname(dir)
  }
  return process.cwd()
}

export const fixtures = (...parts: string[]): string => join(packageRoot(), 'test', 'fixtures', 'workspaces', ...parts)

export function host(overrides: Partial<HostState> = {}): HostState {
  return {
    at: AT, today: TODAY,
    kit: { ok: true, version: '0.2.0', source: 'bundled', python: 'python 3.12.4', warning: null, as_of: AT },
    ...overrides,
  }
}

export function generalFs(): MemoryWorkspaceFs {
  return new MemoryWorkspaceFs(rooted(generalWorkspace()))
}

export function generalBuilder(fs = generalFs(), rev = 0): SnapshotBuilder {
  return new SnapshotBuilder({ root: ROOT, fs, rev })
}

export function assertValidBody(body: AidlcBody): void {
  const result = validateBody(body)
  assert.deepEqual(result.ok ? [] : result.problems, [])
}

/** A later build time: `n` seconds after AT. */
export const later = (n: number): string => new Date(Date.parse(AT) + n * 1000).toISOString()
