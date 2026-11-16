import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@cortex/cordis'
import AgentLoop from '@cortex/agent-loop'
import { mountAgentLoopTestDependencies } from '@cortex/agent-loop-testkit'
import InvariantService, { InvariantError } from '@cortex/invariants'
import { SessionId } from '@cortex/session'
import * as JsonlSessionPersistence from '@cortex/session-persistence-jsonl'
import SubagentService from '@cortex/subagent'
import { mountWorkingDirectoryFixture } from '../../../subagent/subagent/tests/working-directory-fixture.ts'
import TeamService from '../src/index.ts'
import * as TeamInvariant from '../src/invariant.ts'
import { TeamId, TeamTaskId } from '../src/types.ts'
import { TestSessionQuery } from './test-session-query.ts'

const roots: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0).reverse()) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** The companion reads the committed prefix through the Team service, so the service owns the registration here. */
async function setup(): Promise<Context> {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  await mountWorkingDirectoryFixture(ctx)
  const storageRoot = mkdtempSync(join(tmpdir(), 'cortex-team-invariant-'))
  roots.push(storageRoot)
  await ctx.plugin(JsonlSessionPersistence, { root: storageRoot })
  await ctx.plugin(TestSessionQuery)
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(SubagentService)
  await ctx.plugin(TeamService)
  if (ctx.get('invariants') === undefined) await ctx.plugin(InvariantService, { enabled: true })
  await ctx.plugin(TeamInvariant)
  return ctx
}

describe('Agent Teams stream invariant', () => {
  it('accepts provisioning and rejects a terminal member as the first edge', async () => {
    const ctx = await setup()
    const session = ctx.sessions.create(SessionId('team-invariant'))
    const member = {
      id: SessionId('team-invariant-child'),
      name: 'worker',
      description: 'worker responsibility',
      provider: 'spawn',
      context: 'fresh' as const,
      phase: 'provisioning' as const,
    }
    expect(() => {
      session.append('team/member', { version: 2, teamId: TeamId(session.id), member })
    }).not.toThrow()

    const invalid = ctx.sessions.create(SessionId('team-invariant-invalid'))
    expect(() => {
      invalid.append('team/member', {
        version: 2,
        teamId: TeamId(invalid.id),
        member: { ...member, phase: 'active' },
      })
    }).toThrow(expect.objectContaining<Partial<InvariantError>>({
      code: 'INVARIANT',
      packageName: '@cortex/experimental-agent-team',
    }))
    expect(invalid.snapshotEvents()).toEqual([])
  })

  it('rejects an invalid task dependency before publication', async () => {
    const ctx = await setup()
    const session = ctx.sessions.create(SessionId('team-task-invariant'))

    expect(() => {
      session.append('team/task', {
        version: 2,
        teamId: TeamId(session.id),
        task: {
          id: TeamTaskId('task-1'),
          revision: 1,
          subject: 'invalid dependency',
          description: 'references a missing blocker',
          status: 'pending',
          blockedBy: [TeamTaskId('missing')],
          writeScopes: [],
        },
      })
    }).toThrow(expect.objectContaining<Partial<InvariantError>>({
      code: 'INVARIANT',
      packageName: '@cortex/experimental-agent-team',
    }))
    expect(session.snapshotEvents()).toEqual([])
  })
})
