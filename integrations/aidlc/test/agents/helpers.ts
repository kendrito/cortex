// Shared helpers of the agents suites (not a suite itself: build-test bundles it into each suite).
// The real host core (A10's runtime) over A10's fake Cortex context, with this package applied as
// the agents entry inside a fake child context that has an event bus (`session/event`,
// `agent/inbox/inserted`), and a memory file system for the tools and the write-scope engine.
// Commits behave like `Session.commit`: an append to a session from inside one of its own
// `session/event` observers throws, so a re-entrant append fails here as it does in production.
// Nothing touches the disk, the network or Python.
import { generalWorkspace, rooted } from '../fixtures/workspaces/general.js'
import type { EventLike, SessionLike } from '../../src/host/internal.js'
import { apply } from '../../src/host/agents/index.js'
import type { AgentsDeps, AgentsRuntime } from '../../src/host/agents/index.js'
import type { AgentFs } from '../../src/host/agents/fs.js'
import type { CommitRequest, GitCommitted, GitFail, TaskGit } from '../../src/host/agents/git.js'
import { activeAgent, flush, setupHost } from '../host/helpers.js'
import type { FakeAgent, FakeSession, HostSetup } from '../host/helpers.js'

export { activeAgent, flush }
export type { FakeAgent, FakeSession, HostSetup }

const slash = (path: string): string => path.replace(/\\/gu, '/').replace(/\/+$/u, '')

/** A memory file system with optional links (a link maps a folder prefix to another place). */
export class MemoryAgentFs implements AgentFs {
  readonly files = new Map<string, string>()
  readonly links = new Map<string, string>()
  readonly writes: string[] = []

  constructor(files: Record<string, string> = {}) {
    for (const [path, text] of Object.entries(files)) this.files.set(this.key(path), text)
  }

  private key(path: string): string { return slash(path).toLowerCase() }

  /** The path with links resolved (case kept from the link target). */
  private follow(path: string): string {
    let out = slash(path)
    for (let i = 0; i < 8; i++) {
      const lower = out.toLowerCase()
      const hit = [...this.links].find(([from]) => lower === from.toLowerCase() || lower.startsWith(`${from.toLowerCase()}/`))
      if (hit === undefined) return out
      out = slash(`${hit[1]}${out.slice(hit[0].length)}`)
    }
    return out
  }

  private isDir(key: string): boolean {
    for (const path of this.files.keys()) if (path.startsWith(`${key}/`)) return true
    return false
  }

  async realpath(path: string): Promise<string | null> {
    const real = this.follow(path)
    const key = this.key(real)
    if (/^[a-z]:$/iu.test(real)) return `${real}/`
    if (this.files.has(key) || this.isDir(key)) return real
    return null
  }

  async readText(path: string): Promise<string | null> {
    return this.files.get(this.key(this.follow(path))) ?? null
  }

  async writeText(path: string, text: string): Promise<void> {
    const key = this.key(this.follow(path))
    this.files.set(key, text)
    this.writes.push(key)
  }

  async move(from: string, to: string): Promise<void> {
    const source = this.key(this.follow(from))
    const target = this.key(this.follow(to))
    if (this.files.has(target)) throw new Error(`${to} already exists`)
    const text = this.files.get(source)
    if (text === undefined) throw new Error(`${from} does not exist`)
    this.files.delete(source)
    this.files.set(target, text)
    this.writes.push(target)
  }

  async list(dir: string): Promise<string[] | null> {
    const key = this.key(this.follow(dir))
    if (!this.isDir(key)) return null
    const names: string[] = []
    for (const path of this.files.keys()) {
      if (!path.startsWith(`${key}/`)) continue
      const rest = path.slice(key.length + 1)
      if (!rest.includes('/')) names.push(rest)
    }
    return names
  }

  async exists(path: string): Promise<boolean> {
    const key = this.key(this.follow(path))
    return this.files.has(key) || this.isDir(key)
  }

  /** A file's text by workspace path (any case). */
  text(path: string): string | undefined { return this.files.get(this.key(path)) }
}

/**
 * Host git for the tool suites: records every call, answers with a new 12-character sha per commit
 * (or the queued answers, in order), and knows the newest commit per task for `taskCommit`.
 */
export class FakeGit implements TaskGit {
  readonly commits: { workspace: string; session: string; request: CommitRequest }[] = []
  readonly lookups: { id: number; sha: string | undefined }[] = []
  /** Answers handed out before the default one. */
  readonly next: (GitCommitted | GitFail)[] = []
  /** The newest `Task N:` commit per task id. */
  readonly newest = new Map<number, string>()
  private seq = 0

  async commit(workspace: string, session: SessionLike, request: CommitRequest): Promise<GitCommitted | GitFail> {
    this.commits.push({ workspace, session: session.id, request })
    const queued = this.next.shift()
    if (queued !== undefined) return queued
    this.seq += 1
    const sha = `${String(this.seq).padStart(4, '0')}abcdef12`
    const id = /^Task (\d+):/u.exec(request.subject)
    if (id !== null) this.newest.set(Number(id[1]), sha)
    const started = request.branch?.name ?? null
    return { ok: true, sha, branch: started ?? 'main', started, created: false, note: null }
  }

  async taskCommit(_workspace: string, _session: SessionLike, id: number, sha?: string): Promise<{ ok: true; sha: string | null } | GitFail> {
    this.lookups.push({ id, sha })
    return { ok: true, sha: this.newest.get(id) ?? null }
  }

  subjects(): string[] { return this.commits.map(entry => entry.request.subject) }
}

type Listener = (...args: unknown[]) => unknown

export interface Bus {
  on(name: string, listener: Listener): () => void
  emit(name: string, ...args: unknown[]): void
  count(name: string): number
}

export function bus(): Bus {
  const listeners = new Map<string, Set<Listener>>()
  return {
    on(name, listener) {
      let set = listeners.get(name)
      if (set === undefined) { set = new Set(); listeners.set(name, set) }
      set.add(listener)
      return () => { set!.delete(listener) }
    },
    emit(name, ...args) { for (const listener of [...(listeners.get(name) ?? [])]) listener(...args) },
    count: name => listeners.get(name)?.size ?? 0,
  }
}

export interface AgentsSetup {
  setup: HostSetup
  fs: MemoryAgentFs
  events: Bus
  agents: AgentsRuntime
  /**
   * Commit an event to a session the way `Session.commit` does: the session is publishing while
   * every `session/event` observer (the core, then this package) runs, and an append to it from
   * inside an observer throws. Returns the committed event.
   */
  commit(session: FakeSession, event: EventLike): EventLike
  /** Is this session publishing an event now (an append to it would throw)? */
  publishing(sessionId: string): boolean
  /** A child session of `parent` created the way the subagent manager creates one. */
  child(parent: FakeAgent, id: string): Promise<FakeAgent>
  /** The root delegates: its `subagent` call and the catalog record of the child it started. */
  delegate(root: FakeAgent, childId: string, description: string, prompt?: string): Promise<FakeAgent>
  /** What the package registered with the child context's `effect` (run them to stop it). */
  cleanups: (() => void)[]
}

/** The real core with this package applied as the agents entry. */
export async function setupAgents(options: { files?: Record<string, string>; git?: TaskGit | null; services?: Record<string, unknown>; approvalView?: AgentsDeps['approvalView'] } = {}): Promise<AgentsSetup> {
  const setup = await setupHost(options.files === undefined ? {} : { files: options.files })
  const fs = new MemoryAgentFs(rooted(options.files ?? generalWorkspace()))
  const events = bus()
  const cleanups: (() => void)[] = []
  const childCtx: Record<string, unknown> = {
    on: events.on,
    agents: setup.fake.ctx.agents,
    effect(fn: () => unknown) { const cleanup = fn(); if (typeof cleanup === 'function') cleanups.push(cleanup as () => void) },
    // Services of the wave 8 child (sandbox, sandboxPolicy) a suite wants the core to see.
    ...options.services,
  }
  let agents: AgentsRuntime | undefined
  await setup.runtime.startEntries(childCtx, [{
    apply: async (ctx, registries) => { agents = await apply(ctx, registries, { fs, now: () => setup.clock.now(), git: options.git ?? null, ...options.approvalView === undefined ? {} : { approvalView: options.approvalView } }) },
  }])
  if (agents === undefined) throw new Error('the agents entry did not start')
  const runtime = agents
  // Faithful to `Session.commit` (packages/core/session/src/index.ts): `entry.appending` is set
  // while observers run, and `publicationEntry()` refuses a re-entrant append. Every commit (the
  // records service's own included) goes through here, so a plugin record appended from inside a
  // `session/event` listener of the same session fails exactly as it does in the real runtime.
  const busy = new Map<string, number>()
  const coreCommit = setup.fake.commit
  setup.fake.commit = (session, event) => {
    busy.set(session.id, (busy.get(session.id) ?? 0) + 1)
    try {
      coreCommit(session, event)
      events.emit('session/event', session, session.events[session.events.length - 1]!)
    } finally {
      const left = (busy.get(session.id) ?? 1) - 1
      if (left === 0) busy.delete(session.id)
      else busy.set(session.id, left)
    }
  }
  const publishing = (sessionId: string): boolean => busy.has(sessionId)
  const records = setup.fake.ctx.aidlcRecords as { append(session: FakeSession, type: string, data: unknown): number }
  const recordsAppend = records.append.bind(records)
  records.append = (session, type, data) => {
    if (publishing(session.id)) throw reentrant()
    return recordsAppend(session, type, data)
  }
  const commit = (session: FakeSession, event: EventLike): EventLike => {
    setup.fake.commit(session, event)
    return session.events[session.events.length - 1]!
  }
  let call = 0
  const out: AgentsSetup = {
    setup, fs, events, agents: runtime, commit, publishing, cleanups,
    async child(parent, id) {
      const agent = setup.fake.makeAgent(id, { parentSession: parent.id, origin: 'subagent' })
      await setup.runtime.agentCreated(agent, 'subagent')
      return agent
    },
    async delegate(root, childId, description, prompt = 'Do the work.') {
      call += 1
      commit(root.session, { type: 'tool/call', data: { turn: 1, step: call, callId: `call-${String(call)}`, name: 'subagent', arguments: JSON.stringify({ description, prompt }) } })
      const agent = await out.child(root, childId)
      commit(root.session, { type: 'subagent/catalog', data: { version: 0, childId, childCreatedAt: 1, mode: 'continuable', label: description } })
      // The tag is appended a microtask after the catalog record's commit.
      await flush(1)
      return agent
    },
  }
  return out
}

/** The error `Session` throws for an append to a session that is publishing. */
export function reentrant(): Error {
  return new Error('session append cannot reenter while another append is being published')
}

/** The live tag of an agent in the root's run. */
export function tagOf(s: AgentsSetup, root: SessionLike, agentId: string) {
  return s.setup.runtime.liveOf(root).team.live.find(tag => tag.agentId === agentId)
}
