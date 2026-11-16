// Shared helpers of the host suites (not a suite itself: build-test bundles it into each suite).
// A fake Cortex context (projection registry, records service, agents, routes, commands), a fake
// kit runner, a manual clock, and the general workspace on the in-memory file system. Nothing here
// imports from the Cortex tree, so the suites need no install beyond the integration's own.
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { foldLive, INITIAL_LIVE, validateRecord } from '../../src/contract/index.js'
import type { AidlcLive, AidlcRecordType, SnapshotResponse } from '../../src/contract/index.js'
import type { KitCall, KitCallKind, KitFound, KitOutcome, KitRunner, KitRunnerStats, PythonFound, PythonProbe, PythonResult } from '../../src/kit/index.js'
import { MemoryWorkspaceFs } from '../../src/snapshot/index.js'
import { CONFIG_FILE } from '../../src/host/config.js'
import type { ConfigFs } from '../../src/host/config.js'
import type { AgentLike, EventLike, SessionLike } from '../../src/host/internal.js'
import type { Clock } from '../../src/host/publish.js'
import { AidlcRuntime } from '../../src/host/runtime.js'
import type { RuntimeDeps } from '../../src/host/runtime.js'
import { DEFAULT_SETTINGS } from '../../src/host/settings.js'
import type { Settings } from '../../src/host/settings.js'
import { AT, ROOT, generalCheckJson, generalResumeJson, generalStatusJson, generalWorkspace, rooted } from '../fixtures/workspaces/general.js'

export { AT, ROOT }

/** The integration's folder, found by walking up from the running (built) suite. */
export function packageRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url))
  for (let i = 0; i < 8; i++) {
    const manifest = join(dir, 'package.json')
    if (existsSync(manifest)) {
      try { if ((JSON.parse(readFileSync(manifest, 'utf8')) as { name?: string }).name === '@cortex/aidlc') return dir } catch { /* keep looking */ }
    }
    dir = dirname(dir)
  }
  throw new Error('test/host: package folder not found')
}

/** Every file below a folder (absolute paths). */
export function walk(dir: string, filter: (path: string) => boolean = () => true): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(path, filter))
    else if (filter(path)) out.push(path)
  }
  return out
}

// ---- clock ------------------------------------------------------------------------------------

export interface ManualClock extends Clock { advance(ms: number): void; pending(): number }

export function manualClock(start = Date.parse(AT)): ManualClock {
  let now = start
  let seq = 0
  const timers = new Map<number, { at: number; fn: () => void }>()
  return {
    now: () => now,
    setTimeout(fn, ms) { const id = ++seq; timers.set(id, { at: now + Math.max(0, ms), fn }); return id },
    clearTimeout(handle) { timers.delete(handle as number) },
    advance(ms) {
      const end = now + ms
      for (;;) {
        let next: [number, { at: number; fn: () => void }] | undefined
        for (const entry of timers) if (entry[1].at <= end && (next === undefined || entry[1].at < next[1].at)) next = entry
        if (next === undefined) break
        timers.delete(next[0])
        now = Math.max(now, next[1].at)
        next[1].fn()
      }
      now = end
    },
    pending: () => timers.size,
  }
}

export const flush = async (rounds = 8): Promise<void> => {
  for (let i = 0; i < rounds; i++) await new Promise(resolve => setImmediate(resolve))
}

// ---- kit --------------------------------------------------------------------------------------

export const KIT: KitFound = { ok: true, root: 'C:/kit', cli: 'C:/kit/aidlc/cli', source: 'bundled', version: '0.2.0', warning: null }
export const PYTHON: PythonFound = { ok: true, argv: ['python'], version: '3.12.4', executable: null, source: 'python' }

export function ok(kind: KitCallKind, stdout: string, json?: unknown, code = 0): KitOutcome {
  return { ok: true, kind, code, stdout, stderr: '', json, ms: 1, kit: KIT, python: PYTHON }
}
export function failed(kind: KitCallKind, code: string, message = code): KitOutcome {
  return { ok: false, kind, reason: { code, message }, code: null, stdout: '', stderr: '', ms: 1, counted: true }
}

export type Answer = (workspace: string, call: KitCall, signal?: AbortSignal) => KitOutcome | Promise<KitOutcome>

/** The general workspace's kit answers. */
export const generalAnswer: Answer = (_ws, call) => {
  switch (call.kind) {
    case 'status': return ok('status', JSON.stringify(generalStatusJson()), generalStatusJson())
    case 'resume': return ok('resume', JSON.stringify(generalResumeJson()), generalResumeJson())
    case 'check': return ok('check', JSON.stringify(generalCheckJson()), generalCheckJson(), 1)
    case 'guard': return ok('guard', '')
    case 'version': return ok('version', 'aidlc 0.2.0')
    default: return ok(call.kind, '')
  }
}

export interface FakeRunner extends KitRunner { calls: { workspace: string; call: KitCall }[]; answer: Answer; retried: number }

export function fakeRunner(answer: Answer = generalAnswer): FakeRunner {
  const stats: KitRunnerStats = { spawns: 0, byKind: {}, joined: 0, followUps: 0, timeouts: 0, failures: 0, refused: 0, cancelled: 0, circuitRejects: 0 }
  const runner: FakeRunner = {
    calls: [], answer, retried: 0,
    async run(workspace, call, options) {
      runner.calls.push({ workspace, call })
      stats.spawns += 1
      return runner.answer(workspace, call, options?.signal)
    },
    circuit: () => ({ failures: 0, openUntil: null, lastError: null }),
    retry() { runner.retried += 1 },
    stats: () => stats,
  }
  return runner
}

export interface FakePythonProbe extends PythonProbe { result: PythonResult; settings: string[]; resets: number }

/** A Python probe answering `result`; it records the setting of every probe and every reset. */
export function pythonProbe(result: PythonResult = PYTHON): FakePythonProbe {
  const probe: FakePythonProbe = {
    result, settings: [], resets: 0,
    get: async (setting = '') => { probe.settings.push(setting); return probe.result },
    reset() { probe.resets += 1 },
  }
  return probe
}

// ---- the fake Cortex context ------------------------------------------------------------------

export interface FakeSession extends SessionLike { events: EventLike[]; seq: number }

export interface FakeAgent extends AgentLike {
  session: FakeSession
  tools: Map<string, { name: string; execute(input: unknown, exec?: unknown): Promise<string> }>
  sections: { name: string; order: number; text: () => string }[]
  notices: { text: string; summary: string }[]
}

interface Handle { stateOf(session: SessionLike): unknown; readerFor(session: SessionLike): () => unknown; dispose(): Promise<void> }

export interface Fake {
  ctx: Record<string, unknown> & { logger: { warn(m: string): void; info(m: string): void } }
  agents: Map<string, FakeAgent>
  routes: Map<string, { path: string; methods: string[]; fetch(request: Request): Promise<Response> }>
  projections: { key: string; definition: unknown }[]
  warnings: string[]
  appended: { session: string; type: string; data: unknown }[]
  runtime: AidlcRuntime | null
  makeAgent(id: string, header?: { parentSession?: string; origin?: string }): FakeAgent
  /** Commit one event to a session (drives the runtime like `session/event`). */
  commit(session: FakeSession, event: EventLike): void
  get(path: string, query?: Record<string, string | number>): Promise<{ status: number; json: unknown; text: string }>
  post(path: string, body: unknown, headers?: Record<string, string>): Promise<{ status: number; json: unknown }>
}

export function fakeCtx(options: { workspace?: string; refuseRecords?: boolean } = {}): Fake {
  const workspace = options.workspace ?? ROOT
  const fake: Fake = {
    agents: new Map(), routes: new Map(), projections: [], warnings: [], appended: [], runtime: null,
    ctx: null as never,
    makeAgent(id, header = {}) {
      const session: FakeSession = { id, header: { id, ...header }, events: [], seq: 0 }
      const agent: FakeAgent = {
        id, session, tools: new Map(), sections: [], notices: [],
        ctx: {
          tools: {
            register(definition: { name: string; execute(input: unknown, exec?: unknown): Promise<string> }) {
              agent.tools.set(definition.name, definition)
              return () => { agent.tools.delete(definition.name) }
            },
          },
          systemPrompt: {
            section(section: { name: string; order: number; text: () => string }) {
              agent.sections.push(section)
              return () => { agent.sections = agent.sections.filter(entry => entry !== section) }
            },
          },
        },
        inject(message: unknown) { agent.notices.push(message as { text: string; summary: string }) },
        steer() { /* not used by the core */ },
      }
      fake.agents.set(id, agent)
      return agent
    },
    commit(session, event) {
      session.seq += 1
      const committed = { seq: session.seq, time: Date.parse(AT) + session.seq * 1000, ...event }
      session.events.push(committed)
      fake.runtime?.onEvent(session, committed)
    },
    async get(path, query = {}) {
      const route = fake.routes.get(path)
      if (route === undefined) throw new Error(`no route ${path}`)
      const url = new URL(`http://127.0.0.1:3090${path}`)
      for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value))
      const response = await route.fetch(new Request(url, { method: 'GET', headers: { host: '127.0.0.1:3090' } }))
      const text = await response.text()
      let json: unknown = null
      try { json = JSON.parse(text) } catch { json = null }
      return { status: response.status, json, text }
    },
    async post(path, body, headers = {}) {
      const route = fake.routes.get(path)
      if (route === undefined) throw new Error(`no route ${path}`)
      const response = await route.fetch(new Request(`http://127.0.0.1:3090${path}`, {
        method: 'POST', headers: { host: '127.0.0.1:3090', 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
      }))
      return { status: response.status, json: await response.json().catch(() => null) }
    },
  }
  fake.ctx = {
    logger: { warn: (m: string) => { fake.warnings.push(m) }, info: () => { /* quiet */ } },
    subprocess: {},
    workingDirectory: { get: () => workspace },
    agents: { get: (id: string) => fake.agents.get(id), list: () => [...fake.agents.values()] },
    connection: {
      fetch: {
        register(route: { path: string; methods: string[]; fetch(request: Request): Promise<Response> }) {
          fake.routes.set(route.path, route)
          return () => { fake.routes.delete(route.path) }
        },
      },
    },
    sessionProjections: {
      register(definition: { key: string; init(): unknown; apply(state: unknown, event: EventLike): unknown; stateSchema: { parse(v: unknown): unknown } }): Promise<Handle> {
        fake.projections.push({ key: definition.key, definition })
        const handle: Handle = {
          stateOf(session) {
            let state = definition.init()
            for (const event of (session as FakeSession).events ?? []) state = definition.apply(state, event)
            return state
          },
          readerFor: session => () => handle.stateOf(session),
          dispose: async () => undefined,
        }
        return Promise.resolve(handle)
      },
    },
    aidlcRecords: {
      append(session: FakeSession, type: AidlcRecordType, data: unknown) {
        if (options.refuseRecords === true) throw new Error('records service refused')
        const checked = validateRecord(type, data)
        if (!checked.ok) throw new Error(`invalid ${type}: ${checked.problems.join('; ')}`)
        if (JSON.stringify(data).length > 16_384) throw new Error('record over 16 KiB')
        fake.appended.push({ session: session.id, type, data })
        fake.commit(session, { type, data, ignorable: true })
        return session.seq
      },
    },
    effect: (fn: () => unknown) => fn(),
    get: () => undefined,
  }
  return fake
}

/** Is this the general workspace's root (however the platform spells it)? */
export const isRoot = (path: string): boolean => path.replace(/\\/gu, '/').replace(/\/+$/u, '').toLowerCase().endsWith('work/invoices')

/**
 * The settings file system over the in-memory workspace (a file that is there is a plain file; the
 * suites that need a link pass their own `configFs`).
 */
export function memoryConfigFs(fs: MemoryWorkspaceFs): ConfigFs {
  const enc = new TextEncoder()
  const dec = new TextDecoder('utf-8', { ignoreBOM: true })
  return {
    read: async path => { const text = await fs.readText(path); return text === null ? null : enc.encode(text) },
    write: async (path, bytes) => { fs.write(path, dec.decode(bytes)) },
    remove: async path => { fs.remove(path) },
    safe: async (root, rel = CONFIG_FILE) => (fs.has(join(root, rel)) ? 'ok' : 'missing'),
  }
}

export interface HostSetup { fake: Fake; runtime: AidlcRuntime; clock: ManualClock; runner: FakeRunner; fs: MemoryWorkspaceFs; settings: Settings; python: ReturnType<typeof pythonProbe> }

/** A runtime over the general workspace with fakes for every dependency. */
export async function setupHost(overrides: { settings?: Partial<Settings>; answer?: Answer; deps?: Partial<RuntimeDeps>; files?: Record<string, string>; refuseRecords?: boolean } = {}): Promise<HostSetup> {
  const fake = fakeCtx(overrides.refuseRecords === undefined ? {} : { refuseRecords: overrides.refuseRecords })
  const clock = manualClock()
  const runner = fakeRunner(overrides.answer)
  const fs = new MemoryWorkspaceFs(rooted(overrides.files ?? generalWorkspace()))
  const settings: Settings = { ...DEFAULT_SETTINGS, ...overrides.settings }
  const python = pythonProbe()
  const hasConfig = Object.keys(overrides.files ?? generalWorkspace()).includes('aidlc/aidlc.config.toml')
  const runtime = new AidlcRuntime(fake.ctx, () => settings, {
    defineTool: (definition: unknown) => definition,
    notice: (text: string, summary: string) => ({ text, summary }),
    runner, python, fs, clock, watchFn: null, epoch: 'epoch-1',
    locate: () => KIT,
    installed: path => isRoot(path) && hasConfig,
    sessions: null,
    // Every path exists as written and no link leads elsewhere (the suites never touch the disk).
    realpath: path => path,
    configFs: memoryConfigFs(fs),
    ...overrides.deps,
  })
  fake.runtime = runtime
  await runtime.registerLive()
  runtime.mountReadRoutes()
  runtime.mountActionPaths()
  return { fake, runtime, clock, runner, fs, settings, python }
}

/** A root agent turned on with `/aidlc on` (the activation record), its first body built. */
export async function activeAgent(setup: HostSetup, id = 's1'): Promise<FakeAgent> {
  const agent = setup.fake.makeAgent(id)
  await setup.runtime.agentCreated(agent, 'new')
  const result = await setup.runtime.activate(agent, true)
  assert.equal(result.kind, 'success', result.text)
  await flush()
  return agent
}

export function liveOf(setup: HostSetup, agent: FakeAgent): AidlcLive {
  return setup.runtime.liveOf(agent.session)
}

/** Fold a session's events with the contract's reference fold (what any reader would see). */
export function refold(events: readonly EventLike[]): AidlcLive {
  return events.reduce<AidlcLive>((state, event) => foldLive(state, event), INITIAL_LIVE)
}

export async function snapshot(setup: HostSetup, agent: FakeAgent, since = -1, epoch?: string): Promise<SnapshotResponse> {
  const answer = await setup.fake.get('/api/aidlc/snapshot', { session: agent.id, since, ...epoch === undefined ? {} : { epoch } })
  assert.equal(answer.status, 200, answer.text)
  return answer.json as SnapshotResponse
}
