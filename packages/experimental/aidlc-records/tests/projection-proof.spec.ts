/**
 * The assumption the AIDLC pane rests on (MASTER-PLAN A.1): a Session projection's `apply`
 * receives an ignorable plugin record when it is appended and again when the Session is
 * reopened from storage, and a Session holding the AIDLC records reopens and keeps working
 * in a build that does not load this package. Since backport wave 3 (B19) it also covers
 * fork and resume: a fork replays the inherited records below its cut and keeps its own
 * records apart, both survive a reopen of the fork, records written on the restart path of
 * a resume fold after the replayed ones, and a fork made by a build without the package
 * keeps the records and works. Re-run as a gate after backport waves 2 and 3 and in the
 * wave 6 checklist. State is read through the awaited projection handle of backport batch B16.
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { Context } from '@cortex/cordis'
import AgentRegistry from '@cortex/agent'
import type { Agent, AgentHandle } from '@cortex/agent'
import AgentLoop from '@cortex/agent-loop'
import LlmRuntime, { createUserMessage } from '@cortex/llm'
import SessionStore, { buildForkSeed, pluginRecordOf, SessionId, SessionLogOffset } from '@cortex/session'
import type { SessionEvent, SessionSeq } from '@cortex/session'
import * as JsonlSessionPersistence from '@cortex/session-persistence-jsonl'
import SessionProjectionRegistry from '@cortex/session-projection'
import type { ProjectionDefinition, ProjectionHandle } from '@cortex/session-projection'
import SystemPrompt from '@cortex/system-prompt'
import ToolRuntime from '@cortex/tools'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import AidlcRecords, { AIDLC_RECORD_TYPES, readAidlcRecord } from '../src/index.ts'
import type { AidlcRecordPayloads, AidlcRecordType } from '../src/index.ts'

const KEY = 'test/aidlc-records-proof'
const MOCK = { provider: 'mock', model: 'mock' } as const

interface ProofState {
  /** The fork-inherited prefix length `init` received (0 for a Session that is not a fork). */
  inherited: number
  types: string[]
  seqs: number[]
}

const PAYLOADS: { [K in AidlcRecordType]: AidlcRecordPayloads[K] } = {
  'plugin:aidlc/activate': { on: true, by: 'auto', reason: 'The request asks for a planned, multi-step feature.' },
  'plugin:aidlc/run': { id: 'run-1', kind: 'general', state: 'running', phase: 'intake', goal: 'goal-1', note: null },
  'plugin:aidlc/agent': {
    op: 'tag', agentId: 'child-1',
    tag: {
      agentId: 'child-1', role: 'planner', display: 'Planner', glyph: 'plan', station: null,
      gate: 'design', attempt: 1, retryOf: null, handoffFrom: null, unit: null,
    },
  },
  'plugin:aidlc/detect': {
    kind: 'translation', pair: { from: 'C++', to: 'Rust' }, lines: 48_210, files: 312, score: 0.86,
    signals: ['You asked to port the code from one language to another.'], reversible: true,
    at: '2026-11-13T10:00:00.000Z', stopped: false,
  },
  'plugin:aidlc/tick': { rev: 1, blocks: ['tasks', 'now'] },
}

/** The run marked running again on the restart path of a resume. */
const RUN_RESUMED: AidlcRecordPayloads['plugin:aidlc/run'] = {
  id: 'run-1', kind: 'general', state: 'running', phase: 'design', goal: 'goal-1', note: null,
}
/** A later "something changed" tick written by a fork or a resumed Session. */
const TICK_LATER: AidlcRecordPayloads['plugin:aidlc/tick'] = { rev: 2, blocks: ['now'] }

const roots: string[] = []
const contexts = new Set<Context>()

afterEach(async () => {
  for (const ctx of [...contexts].reverse()) {
    contexts.delete(ctx)
    await ctx.fiber.dispose()
  }
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

/** Folds every validated AIDLC record; `seen` lists each record `apply` received, in call order. */
function proofUnit(seen: string[]): ProjectionDefinition<typeof KEY, ProofState> {
  return {
    key: KEY,
    stateSchema: z.object({ inherited: z.number(), types: z.array(z.string()), seqs: z.array(z.number()) }),
    init: (_header, inheritedEventCount) => ({ inherited: Number(inheritedEventCount), types: [], seqs: [] }),
    apply: (state, event) => {
      const record = readAidlcRecord(event)
      if (record === undefined) return state
      seen.push(record.type)
      return { inherited: state.inherited, types: [...state.types, record.type], seqs: [...state.seqs, record.seq] }
    },
    stateVersion: 2,
  }
}

interface Stack {
  readonly ctx: Context
  readonly seen: string[]
  /** The proof unit's handle; undefined in a build without the package. */
  readonly registered: ProjectionHandle<ProofState> | undefined
}

/** One host build over a shared storage root, with or without the AIDLC records package. */
async function mount(root: string, withPackage: boolean, adapter: MockAdapter): Promise<Stack> {
  const ctx = new Context()
  contexts.add(ctx)
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(AgentRegistry)
  // The backend mounts before the loop so teardown drains live writers into open handles.
  await ctx.plugin(JsonlSessionPersistence, { root, compression: 'none' })
  await ctx.plugin(AgentLoop, { agents: [] })
  ctx.llm.registerAdapter(['mock'], adapter)
  const seen: string[] = []
  let registered: ProjectionHandle<ProofState> | undefined
  if (withPackage) {
    await ctx.plugin(AidlcRecords)
    registered = await ctx.sessionProjections.register(proofUnit(seen))
  }
  return { ctx, seen, registered }
}

async function dispose(ctx: Context): Promise<void> {
  contexts.delete(ctx)
  await ctx.fiber.dispose()
}

function waitForIdle(ctx: Context, agent: Agent): Promise<void> {
  return new Promise((resolve) => {
    const stop = ctx.on('agent/status', ({ agent: subject, status }) => {
      if (subject === agent && status === 'idle') { stop(); resolve() }
    })
  })
}

async function runTurn(ctx: Context, agent: Agent, text: string): Promise<void> {
  const idle = waitForIdle(ctx, agent)
  agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
  await idle
}

async function storedEvents(ctx: Context, id: SessionId): Promise<readonly SessionEvent[]> {
  const handle = await ctx.sessionPersistence.open(id, 'read')
  try {
    return (await handle.read()).events
  } finally {
    await handle.close()
  }
}

/** Create a Session with one completed turn, then append the five records while it is idle. */
async function writeSession(root: string, id: SessionId): Promise<Stack> {
  const stack = await mount(root, true, new MockAdapter([textResponse('Planned.')]))
  const handle = await stack.ctx.agents.create({ sessionId: id, agentOptions: MOCK })
  await runTurn(stack.ctx, handle.agent, 'Build the export feature.')
  for (const type of AIDLC_RECORD_TYPES) {
    stack.ctx.aidlcRecords.append(handle.agent.session, type, PAYLOADS[type])
    // Live: the projection's apply ran inside the append, before any read of the projection.
    expect(stack.seen.at(-1)).toBe(type)
  }
  expect(stack.registered?.stateOf(handle.agent.session)?.types).toEqual(AIDLC_RECORD_TYPES)
  await handle.dispose()
  return stack
}

/**
 * Fork a stored Session through an inclusive event seq the way the Session controller's
 * `fork` does since B19: an ordinary seeded Session with no `parentSession`.
 */
function forkStored(ctx: Context, source: readonly SessionEvent[], through: SessionSeq, sessionId: SessionId): Promise<AgentHandle> {
  return ctx.agents.create({
    sessionId,
    seed: buildForkSeed(source, through),
    inheritedEventCount: SessionLogOffset(through + 1),
    meta: { isSeeded: true },
    agentOptions: MOCK,
  })
}

function lastSeq(events: readonly SessionEvent[]): SessionSeq {
  const last = events.at(-1)
  if (last === undefined) throw new Error('the stored log is empty')
  return last.seq
}

const aidlcRecordsIn = (events: readonly SessionEvent[]) => events
  .filter(event => pluginRecordOf(event) !== undefined && event.type.startsWith('plugin:aidlc/'))

const seqsOf = (events: readonly SessionEvent[]): number[] => events.map(event => event.seq)

describe('AIDLC records and Session projections (wave 0 proof, fork and resume since wave 3)', () => {
  it('a projection apply sees each record live and again after the Session is reopened', { timeout: 30_000 }, async () => {
    const root = await mkdtemp(join(tmpdir(), 'cortex-aidlc-proof-'))
    roots.push(root)
    const id = SessionId('aidlc-proof-live')
    const writer = await writeSession(root, id)
    expect(writer.seen).toEqual(AIDLC_RECORD_TYPES)
    const stored = aidlcRecordsIn(await storedEvents(writer.ctx, id))
    expect(stored.map(event => event.type)).toEqual(AIDLC_RECORD_TYPES)
    expect(stored.every(event => event.ignorable === true)).toBe(true)
    await dispose(writer.ctx)

    const reader = await mount(root, true, new MockAdapter([]))
    const resumed = await reader.ctx.agents.resume({ resumeSessionId: id, agentOptions: MOCK })
    const state = reader.registered?.stateOf(resumed.agent.session)
    expect(state?.types).toEqual(AIDLC_RECORD_TYPES)
    expect(state?.seqs).toEqual(seqsOf(stored))
    expect(state?.inherited).toBe(0)
    expect(reader.seen).toEqual(AIDLC_RECORD_TYPES)
    await resumed.dispose()
  })

  it('a Session holding the five records reopens, forks and keeps working in a build without the package', { timeout: 30_000 }, async () => {
    const root = await mkdtemp(join(tmpdir(), 'cortex-aidlc-proof-'))
    roots.push(root)
    const id = SessionId('aidlc-proof-old-build')
    const forkId = SessionId('aidlc-proof-old-build-fork')
    const writer = await writeSession(root, id)
    await dispose(writer.ctx)

    const plain = await mount(root, false, new MockAdapter([textResponse('Still here.'), textResponse('Forked here.')]))
    expect(plain.ctx.get('aidlcRecords')).toBeUndefined()
    const resumed = await plain.ctx.agents.resume({ resumeSessionId: id, agentOptions: MOCK })
    await runTurn(plain.ctx, resumed.agent, 'Are you still there?')
    const texts = JSON.stringify(resumed.agent.session.deriveMessages())
    expect(texts).toContain('Build the export feature.')
    expect(texts).toContain('Still here.')
    expect(texts).not.toContain('plugin:aidlc')
    await resumed.dispose()

    const stored = await storedEvents(plain.ctx, id)
    expect(aidlcRecordsIn(stored).map(event => event.type)).toEqual(AIDLC_RECORD_TYPES)
    expect(stored.filter(event => event.type === 'turn/start')).toHaveLength(2)

    // The same build forks that Session: the child opens, runs a turn and keeps the inherited records.
    const fork = await forkStored(plain.ctx, stored, lastSeq(stored), forkId)
    await runTurn(plain.ctx, fork.agent, 'Try another way.')
    const forkTexts = JSON.stringify(fork.agent.session.deriveMessages())
    expect(forkTexts).toContain('Still here.')
    expect(forkTexts).toContain('Forked here.')
    expect(forkTexts).not.toContain('plugin:aidlc')
    await fork.dispose()
    const forkStoredRecords = aidlcRecordsIn(await storedEvents(plain.ctx, forkId))
    expect(forkStoredRecords.map(event => event.type)).toEqual(AIDLC_RECORD_TYPES)
    expect(seqsOf(forkStoredRecords)).toEqual(seqsOf(aidlcRecordsIn(stored)))
  })

  it('a fork replays the inherited records, keeps its own apart and folds both again when reopened (after fork)', { timeout: 30_000 }, async () => {
    const root = await mkdtemp(join(tmpdir(), 'cortex-aidlc-proof-'))
    roots.push(root)
    const id = SessionId('aidlc-proof-fork-source')
    const forkId = SessionId('aidlc-proof-fork')
    const cutId = SessionId('aidlc-proof-fork-cut')
    const forkTypes = [...AIDLC_RECORD_TYPES, 'plugin:aidlc/tick']
    const writer = await writeSession(root, id)
    await dispose(writer.ctx)

    const host = await mount(root, true, new MockAdapter([textResponse('Forked.')]))
    // The AIDLC host's fork path: the seeded Session is announced and writes its own record from `agent/created`.
    const created: string[] = []
    host.ctx.on('agent/created', ({ agent, source }) => {
      if (agent.session.id !== forkId) return
      created.push(source)
      host.ctx.aidlcRecords.append(agent.session, 'plugin:aidlc/tick', TICK_LATER)
    })
    const source = await storedEvents(host.ctx, id)
    const parentRecords = aidlcRecordsIn(source)
    const through = lastSeq(source)
    const fork = await forkStored(host.ctx, source, through, forkId)
    expect(created).toEqual(['startup'])
    // Since B19 a fork is an ordinary seeded Session: no creator link, not a subagent.
    expect(fork.agent.session.header.isSeeded).toBe(true)
    expect(fork.agent.session.header.parentSession).toBeUndefined()
    expect(fork.agent.session.header.origin).toBeUndefined()
    expect(fork.agent.session.inheritedEventCount).toBe(through + 1)

    const forked = host.registered?.stateOf(fork.agent.session)
    expect(forked?.inherited).toBe(through + 1)
    expect(forked?.types).toEqual(forkTypes)
    // Inherited records keep the source seqs below the cut; the fork's own record follows its seed marker.
    expect(forked?.seqs.filter(seq => seq < through + 1)).toEqual(seqsOf(parentRecords))
    expect(forked?.seqs.at(-1)).toBeGreaterThan(through + 1)
    expect(host.seen).toEqual(forkTypes)
    await runTurn(host.ctx, fork.agent, 'Continue in the fork.')
    await fork.dispose()

    // A cut through the second record inherits exactly the records up to it.
    const cut = parentRecords[1]?.seq
    if (cut === undefined) throw new Error('the source holds fewer than two records')
    const partial = await forkStored(host.ctx, source, cut, cutId)
    expect(host.registered?.stateOf(partial.agent.session)).toEqual({
      inherited: cut + 1,
      types: AIDLC_RECORD_TYPES.slice(0, 2),
      seqs: seqsOf(parentRecords.slice(0, 2)),
    })
    await partial.dispose()

    // Forking wrote nothing into the source.
    expect(await storedEvents(host.ctx, id)).toHaveLength(source.length)
    await dispose(host.ctx)

    const reader = await mount(root, true, new MockAdapter([]))
    const reopened = await reader.ctx.agents.resume({ resumeSessionId: forkId, agentOptions: MOCK })
    expect(reopened.agent.session.header.isSeeded).toBe(true)
    expect(reopened.agent.session.inheritedEventCount).toBe(through + 1)
    const state = reader.registered?.stateOf(reopened.agent.session)
    expect(state).toEqual(forked)
    expect(reader.seen).toEqual(forkTypes)
    const texts = JSON.stringify(reopened.agent.session.deriveMessages())
    expect(texts).toContain('Build the export feature.')
    expect(texts).toContain('Continue in the fork.')
    expect(texts).toContain('Forked.')
    expect(texts).not.toContain('plugin:aidlc')
    await reopened.dispose()

    const stored = aidlcRecordsIn(await storedEvents(reader.ctx, forkId))
    expect(stored.map(event => event.type)).toEqual(forkTypes)
    expect(stored.every(event => event.ignorable === true)).toBe(true)
    expect(state?.seqs).toEqual(seqsOf(stored))
  })

  it('records written after a resume fold after the replayed ones, live and on the next reopen (after resume)', { timeout: 30_000 }, async () => {
    const root = await mkdtemp(join(tmpdir(), 'cortex-aidlc-proof-'))
    roots.push(root)
    const id = SessionId('aidlc-proof-resume')
    const resumedTypes = [...AIDLC_RECORD_TYPES, 'plugin:aidlc/run', 'plugin:aidlc/tick']
    const writer = await writeSession(root, id)
    await dispose(writer.ctx)

    const host = await mount(root, true, new MockAdapter([textResponse('Carrying on.')]))
    // The AIDLC host's restart path: the resumed run is marked running again from `agent/created`.
    const created: string[] = []
    host.ctx.on('agent/created', ({ agent, source }) => {
      if (agent.session.id !== id) return
      created.push(source)
      if (source === 'resume') host.ctx.aidlcRecords.append(agent.session, 'plugin:aidlc/run', RUN_RESUMED)
    })
    const resumed = await host.ctx.agents.resume({ resumeSessionId: id, agentOptions: MOCK })
    expect(created).toEqual(['resume'])
    expect(host.seen).toEqual([...AIDLC_RECORD_TYPES, 'plugin:aidlc/run'])
    host.ctx.aidlcRecords.append(resumed.agent.session, 'plugin:aidlc/tick', TICK_LATER)
    await runTurn(host.ctx, resumed.agent, 'Carry on.')
    const live = host.registered?.stateOf(resumed.agent.session)
    expect(live?.types).toEqual(resumedTypes)
    expect(live?.inherited).toBe(0)
    expect(host.seen).toEqual(resumedTypes)
    await resumed.dispose()
    await dispose(host.ctx)

    const reader = await mount(root, true, new MockAdapter([]))
    const reopened = await reader.ctx.agents.resume({ resumeSessionId: id, agentOptions: MOCK })
    const state = reader.registered?.stateOf(reopened.agent.session)
    expect(state).toEqual(live)
    expect(reader.seen).toEqual(resumedTypes)
    await reopened.dispose()

    const stored = aidlcRecordsIn(await storedEvents(reader.ctx, id))
    expect(stored.map(event => event.type)).toEqual(resumedTypes)
    expect(state?.seqs).toEqual(seqsOf(stored))
    expect(stored.flatMap((event) => {
      const record = readAidlcRecord(event)
      return record?.type === 'plugin:aidlc/run' ? [record.data] : []
    })).toEqual([PAYLOADS['plugin:aidlc/run'], RUN_RESUMED])
  })
})
