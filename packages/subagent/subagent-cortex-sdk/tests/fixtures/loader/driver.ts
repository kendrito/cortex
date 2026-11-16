#!/usr/bin/env node
/** Test driver: one delegation turn through a headless Loader composition. */

import { resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveConfigPath } from '@cortex/app-boot'
import { runFixtureTurn } from '@cortex/loader-smoke'
import { bootProductionProfile } from '../../../../../test-support/loader-smoke/tests/fixtures/production-profile.ts'

const configPath = process.argv[2]
if (configPath === undefined) throw new Error('sdk-subagent cwd driver requires a config path')

// The configured parent Agent is created inside the agent-loop constructor, which reads
// `ctx.sessionPersistence` once; this overlay makes agent-loop wait for the backend.
// `CORTEX_TEST_PERSISTENCE_GATE=off` leaves it out to reproduce the unordered boot.
const gatePath = fileURLToPath(new URL('persistence-gate.patch.yml', import.meta.url))
const gated = process.env.CORTEX_TEST_PERSISTENCE_GATE !== 'off'

/** Minimal view of the persistence backend that the end-of-run check reads. */
interface PersistenceProbe {
  stat(id: string): Promise<{ readonly location?: { readonly path: string } } | undefined>
  list(): Promise<readonly { readonly header: { readonly id: string }; readonly location?: { readonly path: string } }[]>
}

// Order in which the services behind the parent's persistence appeared, so a failure names the boot order.
const timeline: string[] = []
const watched = new Set(['sessionPersistence', 'agentLoop', 'agents', 'sessions'])

const ctx = await bootProductionProfile({
  binName: 'sdk-subagent-cwd-e2e',
  profile: 'headless',
  overlayPaths: [resolveConfigPath(configPath, undefined), ...gated ? [gatePath] : []],
  prepare: (root) => {
    root.on('internal/service', (name: string, value: unknown) => {
      if (watched.has(name)) timeline.push(`${name} ${value === undefined ? 'removed' : 'provided'}`)
    })
    root.on('agent/created', () => {
      timeline.push(`agent/created (sessionPersistence ${root.get('sessionPersistence') === undefined ? 'absent' : 'present'})`)
    })
  },
})
try {
  const result = await runFixtureTurn(ctx, { task: 'delegate' })
  const parent = ctx.agents.roots().find(agent => agent.id === result.sessionId)
  if (parent === undefined) throw new Error('delegating parent is unavailable')
  await ctx.subagents.waitForChildren(parent)
  await parent.whenIdle()
  await ctx.sessions.flush(parent.session)

  // Cortex deviation from the upstream driver: a parent that ran without a stored Session
  // used to exit 0 and leave the e2e nothing to read. Fail here and name the cause instead.
  const order = `service order: ${timeline.join(' -> ') || '(none)'}; persistence gate ${gated ? 'on' : 'off'}`
  if (process.env.CORTEX_TEST_PERSISTENCE_TRACE === '1') process.stderr.write(`persistence trace: ${order}\n`)
  const persistence = ctx.get('sessionPersistence') as PersistenceProbe | undefined
  if (persistence === undefined) throw new Error(`parent ran without session persistence (${order})`)
  const stored = await persistence.stat(parent.session.id)
  const expectedRoot = resolve('.sessions') + sep
  if (stored === undefined || (stored.location !== undefined && !stored.location.path.startsWith(expectedRoot))) {
    const listing = (await persistence.list())
      .map(snapshot => `${snapshot.header.id} @ ${snapshot.location?.path ?? '(no location)'}`)
    const problem = stored === undefined
      ? 'was never stored (created before the backend was mounted?)'
      : `was stored outside ${expectedRoot} at ${stored.location?.path ?? ''}`
    throw new Error(`parent Session ${parent.session.id} ${problem} (backend listing: ${listing.join(', ') || '(empty)'}; ${order})`)
  }
} finally {
  await ctx.fiber.dispose()
}
