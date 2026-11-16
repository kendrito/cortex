/** The SDK app bundle's declared profile patch. */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as yaml from 'js-yaml'
import { describe, expect, it } from 'vitest'
import { entryListSchema } from '@cortex/cordis-plugin-include'

function packageName(specifier: string): string {
  return specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0]!
}

describe('cortex-sdk-app bundle', () => {
  it('declares startup-gated JSON-RPC serving without overriding base HMR policy', () => {
    const root = fileURLToPath(new URL('..', import.meta.url))
    const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
      cortex?: { bundle?: { patch?: string } }
    }
    expect(manifest.cortex?.bundle?.patch).toBe('./cordis.patch.yml')
    expect(manifest.dependencies).toHaveProperty('@cortex/sdk-jsonrpc-server')
    const patches = yaml.load(
      readFileSync(resolve(root, manifest.cortex!.bundle!.patch!), 'utf8'),
      { schema: entryListSchema },
    ) as Array<{ id?: string; disabled?: boolean; insert?: Array<{ id?: string; inject?: string[]; name?: string }> }>
    expect(patches.find(patch => patch.id === 'hmr')).toMatchObject({ disabled: true })
    expect(patches.find(patch => patch.id === 'session-title-llm')).toMatchObject({ disabled: true })
    const rows = patches.flatMap(patch => patch.insert ?? [])
    expect(rows.find(row => row.id === 'sdk-app-startup')?.name).toBe('@cortex/sdk-app')
    expect(rows.find(row => row.id === 'sdk-jsonrpc-server')?.inject).toEqual(['sdkAppStartup', 'loader'])
  })

  it('mounts desktop tools and model context with Schedule ordered after SDK Session activation', () => {
    const root = fileURLToPath(new URL('..', import.meta.url))
    const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
      name?: string
      dependencies?: Record<string, string>
    }
    const patches = yaml.load(readFileSync(resolve(root, 'cordis.patch.yml'), 'utf8'), { schema: entryListSchema }) as Array<{
      id?: string
      config?: Record<string, unknown>
      insert?: Array<{ id?: string; inject?: string[]; name?: string }>
    }>
    expect(patches.find(patch => patch.id === 'tools')?.config).toEqual({ mode: { __jsExpr: 'process.env.CORTEX_TOOLS_MODE' } })
    const rows = patches.flatMap(patch => patch.insert ?? [])
    const desktop = new Map(rows.map(row => [row.id, row]))
    expect([...desktop.keys()]).toEqual(expect.arrayContaining([
      'workspace', 'schedule', 'time-context', 'tool-ask-user', 'present', 'file-reference-local', 'deliverable-file-references',
    ]))
    expect(desktop.get('schedule')).toMatchObject({ name: '@cortex/schedule', inject: ['sdkSessionActivation'] })
    // Schedule carries its own tools; browser-only services have no consumer here.
    for (const absent of ['tool-schedule', 'connection', 'file-upload']) expect(desktop.has(absent), absent).toBe(false)
    // Every inserted row resolves through a declared dependency; the bundle's
    // own startup row (`@cortex/sdk-app`) is the package itself.
    for (const row of rows) {
      if (row.name === undefined) continue
      const name = packageName(row.name)
      if (name === manifest.name) continue
      expect(manifest.dependencies, row.name).toHaveProperty([name])
    }
  })
})
