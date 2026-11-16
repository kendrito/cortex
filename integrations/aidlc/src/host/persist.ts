/**
 * The host facts a restart must not lose (L3-aw1 fix 3). Without them the rebuilt body after a
 * restart said "Last gate check never" and "Guards: nothing blocked" although a check had run and an
 * action had been blocked a minute before:
 *   - each workspace's newest gate results (status, findings, time, git HEAD) with the evidence
 *     print each was judged at, so the restarted kit queue asks the kit again only for a gate whose
 *     evidence changed since;
 *   - each session's guard counters (blocked, allowed unchecked, last denial, unread lines);
 *   - each root session's run activity: the child agents seen below it and the token total of each
 *     agent, so "agents used" and the token total do not fall after a restart (hand-off H1-12).
 * One small JSON file per workspace under the Cortex home (`aidlc/host-state/<hash>.json`), the
 * workspace named only by a hash of its key. Written a moment after a change (a temporary file
 * renamed over the old one), read once when the workspace's hub starts. Nothing here runs on a turn
 * path; a file that cannot be read or written is skipped (the caller logs it once).
 *
 * `KeptFacts` is the runtime's side of it: the live guard counters, the child agents seen below
 * each live root (it is their one owner), what was loaded, and when the file is written.
 */

import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { GATE_KEYS } from '../contract/index.js'
import type { GateKey } from '../contract/index.js'
import { cortexHome } from '../kit/index.js'
import type { GateCheck, KitFinding } from '../snapshot/index.js'
import { sameWorkspace, workspaceKey } from './hub.js'
import type { WorkspaceHub } from './hub.js'
import type { Clock } from './publish.js'

/** One session's guard counters as the runtime keeps them. */
export interface SavedGuards { failOpen: number; denied: number; lastDenial: string | null; unjudged: number }

/** One root session's run activity: the child agents seen below it and each agent's token total. */
export interface SavedActivity { agents: string[]; tokens: Record<string, number> }

/** What is kept for one workspace. */
export interface SavedWorkspace {
  v: 1
  checks: Partial<Record<GateKey, GateCheck>>
  prints: Partial<Record<GateKey, string>>
  /** By session id (root sessions of this workspace), oldest first; the newest `MAX_SESSIONS` are kept. */
  guards: Record<string, SavedGuards>
  /** By root session id, oldest first; absent when no session has any. */
  activity?: Record<string, SavedActivity>
}

export interface HostStateStore {
  load(root: string): Promise<SavedWorkspace | null>
  save(root: string, state: SavedWorkspace): Promise<void>
}

/** Findings kept per gate, sessions kept per workspace, agents kept per session, and the longest text kept. */
const MAX_FINDINGS = 500
export const MAX_SESSIONS = 200
export const MAX_AGENTS = 500
const MAX_TEXT = 4_000
const MAX_ID = 200

/** The folder of the saved host facts: `<Cortex home>/aidlc/host-state` (the one home rule of src/kit/home.ts). */
export function hostStateDir(env: Record<string, string | undefined> = process.env, home: string = homedir()): string {
  return join(cortexHome(env, home), 'aidlc', 'host-state')
}

const STATUSES: ReadonlySet<string> = new Set(['PASS', 'WARN', 'FAIL', 'SKIP', 'ERROR', 'DELEGATED'])
const MODES: ReadonlySet<string> = new Set(['hard', 'soft', 'off'])
const LEVELS: ReadonlySet<string> = new Set(['error', 'warning', 'info'])
const isIso = (value: unknown): value is string => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value))
const textOr = (value: unknown, fallback: string | null): string | null => typeof value === 'string' ? value.slice(0, MAX_TEXT) : fallback
const count = (value: unknown): number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0
const isId = (value: unknown): value is string => typeof value === 'string' && value !== '' && value.length <= MAX_ID

function findingOf(value: unknown): KitFinding | null {
  if (value === null || typeof value !== 'object') return null
  const f = value as Record<string, unknown>
  if (typeof f.level !== 'string' || !LEVELS.has(f.level) || typeof f.message !== 'string') return null
  return { level: f.level as KitFinding['level'], message: f.message.slice(0, MAX_TEXT), location: textOr(f.location, null) }
}

function checkOf(value: unknown): GateCheck | null {
  if (value === null || typeof value !== 'object') return null
  const c = value as Record<string, unknown>
  if (typeof c.status !== 'string' || !STATUSES.has(c.status) || typeof c.state !== 'string' || !MODES.has(c.state) || !isIso(c.at) || !Array.isArray(c.findings)) return null
  const findings = c.findings.slice(0, MAX_FINDINGS).map(findingOf).filter((f): f is KitFinding => f !== null)
  return { status: c.status as GateCheck['status'], state: c.state as GateCheck['state'], findings, at: c.at, head: textOr(c.head, null), error: textOr(c.error, null) }
}

/** One session's activity within the caps (agent ids and token totals that read well). */
export function savedActivity(agents: Iterable<unknown>, tokens: Iterable<[string, unknown]>): SavedActivity {
  const ids: string[] = []
  const seen = new Set<string>()
  for (const id of agents) {
    if (ids.length >= MAX_AGENTS) break
    if (isId(id) && !seen.has(id)) { seen.add(id); ids.push(id) }
  }
  const totals: Record<string, number> = {}
  let kept = 0
  for (const [id, value] of tokens) {
    if (kept >= MAX_AGENTS) break
    if (!isId(id) || typeof value !== 'number' || !Number.isFinite(value) || value <= 0) continue
    totals[id] = Math.floor(value)
    kept += 1
  }
  return { agents: ids, tokens: totals }
}

/** The newest `MAX_SESSIONS` entries of a by-session record (insertion order: the newest are last). */
export function newestSessions<T>(record: Record<string, T>): Record<string, T> {
  const entries = Object.entries(record)
  return entries.length <= MAX_SESSIONS ? record : Object.fromEntries(entries.slice(-MAX_SESSIONS))
}

/** A saved file's content as a valid `SavedWorkspace`, keeping every part that reads well; null for anything else. */
export function readSaved(value: unknown): SavedWorkspace | null {
  if (value === null || typeof value !== 'object' || (value as { v?: unknown }).v !== 1) return null
  const raw = value as Record<string, unknown>
  const out: SavedWorkspace = { v: 1, checks: {}, prints: {}, guards: {} }
  const checks = raw.checks !== null && typeof raw.checks === 'object' ? raw.checks as Record<string, unknown> : {}
  const prints = raw.prints !== null && typeof raw.prints === 'object' ? raw.prints as Record<string, unknown> : {}
  for (const key of GATE_KEYS) {
    const check = checkOf(checks[key])
    if (check === null) continue
    out.checks[key] = check
    const print = prints[key]
    if (typeof print === 'string' && print.length <= MAX_TEXT) out.prints[key] = print
  }
  const guards = raw.guards !== null && typeof raw.guards === 'object' ? raw.guards as Record<string, unknown> : {}
  // The newest sessions are written last, so a file with more than the cap keeps its last entries.
  for (const [id, entry] of Object.entries(guards).slice(-MAX_SESSIONS)) {
    if (!isId(id) || entry === null || typeof entry !== 'object') continue
    const g = entry as Record<string, unknown>
    out.guards[id] = { failOpen: count(g.failOpen), denied: count(g.denied), lastDenial: textOr(g.lastDenial, null), unjudged: count(g.unjudged) }
  }
  const activity = raw.activity !== null && typeof raw.activity === 'object' ? raw.activity as Record<string, unknown> : {}
  for (const [id, entry] of Object.entries(activity).slice(-MAX_SESSIONS)) {
    if (!isId(id) || entry === null || typeof entry !== 'object') continue
    const a = entry as Record<string, unknown>
    const tokens = a.tokens !== null && typeof a.tokens === 'object' ? Object.entries(a.tokens as Record<string, unknown>) : []
    const read = savedActivity(Array.isArray(a.agents) ? a.agents : [], tokens)
    if (read.agents.length === 0 && Object.keys(read.tokens).length === 0) continue
    ;(out.activity ??= {})[id] = read
  }
  return out
}

/**
 * The store over files in `dir` (created on the first save). The folder and the files are the
 * person's own (0700, 0600 where the platform has modes): they hold gate findings and the last
 * guard denial. The temporary file is created exclusively, so a file planted at its name is
 * never written through.
 */
export function fileStateStore(dir: string): HostStateStore {
  const file = (root: string): string => join(dir, `${createHash('sha256').update(workspaceKey(root)).digest('hex').slice(0, 32)}.json`)
  return {
    async load(root) {
      let text: string
      try { text = await readFile(file(root), 'utf8') } catch { return null }
      try { return readSaved(JSON.parse(text) as unknown) } catch { return null }
    },
    async save(root, state) {
      await mkdir(dir, { recursive: true, mode: 0o700 })
      const target = file(root)
      const temp = `${target}.${randomBytes(6).toString('hex')}.tmp`
      try {
        await writeFile(temp, JSON.stringify(state), { encoding: 'utf8', mode: 0o600, flag: 'wx' })
        await rename(temp, target)
      } catch (error) {
        await rm(temp, { force: true }).catch(() => undefined)
        throw error
      }
    },
  }
}

/** An in-memory store (tests, and two runtimes in one process that share their facts). */
export function memoryStateStore(): HostStateStore & { readonly files: Map<string, SavedWorkspace> } {
  const files = new Map<string, SavedWorkspace>()
  return {
    files,
    load: async root => { const saved = files.get(workspaceKey(root)); return saved === undefined ? null : readSaved(JSON.parse(JSON.stringify(saved)) as unknown) },
    save: async (root, state) => { files.set(workspaceKey(root), JSON.parse(JSON.stringify(state)) as SavedWorkspace) },
  }
}

// ---- the runtime's kept facts -----------------------------------------------------------------------

const emptyWorkspace = (): SavedWorkspace => ({ v: 1, checks: {}, prints: {}, guards: {} })

/**
 * The facts read from the file with an entry made in memory before the read finished laid over
 * them: the file's gate results, and per session the counters added up and the agents and token
 * totals joined (each agent at its highest total).
 */
export function laidOver(read: SavedWorkspace, made: SavedWorkspace): SavedWorkspace {
  const guards: Record<string, SavedGuards> = { ...read.guards }
  for (const [id, entry] of Object.entries(made.guards)) {
    const old = guards[id]
    delete guards[id]
    guards[id] = old === undefined ? entry : { failOpen: old.failOpen + entry.failOpen, denied: old.denied + entry.denied, unjudged: old.unjudged + entry.unjudged, lastDenial: entry.lastDenial ?? old.lastDenial }
  }
  const activity: Record<string, SavedActivity> = { ...read.activity }
  for (const [id, entry] of Object.entries(made.activity ?? {})) {
    const old = activity[id]
    delete activity[id]
    const tokens: Record<string, number> = { ...old?.tokens }
    for (const [agent, total] of Object.entries(entry.tokens)) if (total > (tokens[agent] ?? 0)) tokens[agent] = total
    activity[id] = savedActivity([...old?.agents ?? [], ...entry.agents], Object.entries(tokens))
  }
  return {
    v: 1, checks: { ...read.checks, ...made.checks }, prints: { ...read.prints, ...made.prints }, guards: newestSessions(guards),
    ...Object.keys(activity).length === 0 ? {} : { activity: newestSessions(activity) },
  }
}

/** The saved host facts are written this long after the last change. */
export const SAVE_DELAY_MS = 2_000

/** What `KeptFacts` reads and asks of the runtime. */
export interface KeptFactsPort {
  readonly clock: Clock
  disposed(): boolean
  warn(message: string): void
  /** The workspace root a live session publishes for (undefined: no publisher). */
  rootOf(sessionId: string): string | undefined
  /** The live hub of a workspace. */
  hub(root: string): WorkspaceHub | undefined
  /** A workspace's facts were read: its bodies are rebuilt. */
  loaded(root: string): void
}

/**
 * The facts kept over a restart, as the runtime uses them: the live guard counters per session,
 * each workspace's saved facts (read once per host start, when its first hub starts), the token
 * totals a wave 8 package reports, and the delayed write.
 */
export class KeptFacts {
  /** Live guard counters by session id. */
  private readonly guards = new Map<string, SavedGuards>()
  /** What was loaded (and since written) per workspace key. */
  private readonly saved = new Map<string, SavedWorkspace>()
  /** The read of each workspace's saved facts, once per host start (the saves of a workspace wait for it). */
  private readonly loading = new Map<string, Promise<SavedWorkspace | null>>()
  /** Sessions whose guard counters already include their saved ones. */
  private readonly merged = new Set<string>()
  /**
   * Every child agent seen below each live root session (`childrenOf`): started from the saved
   * entry, added to by the runtime, written to the saved entry and dropped when the root's agent
   * is gone (`retire`), so nothing is held for a session that is not live (review R2-14).
   */
  private readonly live = new Map<string, Set<string>>()
  /** Roots whose live set already holds the saved agents. */
  private readonly seeded = new Set<string>()
  /** Workspaces whose in-memory entry was made by `retire` before their saved facts were read. */
  private readonly early = new Set<string>()
  /** Token totals per agent, by root session (reported through `keepTokens`). */
  private readonly tokens = new Map<string, Record<string, number>>()
  private readonly timers = new Map<string, unknown>()
  private readonly lastWritten = new Map<string, string>()
  private warned = false

  constructor(private readonly store: HostStateStore | null, private readonly port: KeptFactsPort) {}

  /**
   * Read the workspace's saved facts once, when its first hub starts: its gate results (with their
   * prints, so unchanged evidence is not checked again), the guard counters of its sessions and
   * their run activity. A later hub of the same workspace in this host start takes them from memory.
   */
  load(hub: WorkspaceHub): void {
    const store = this.store
    const key = workspaceKey(hub.root)
    if (store === null) return
    let read = this.loading.get(key)
    if (read === undefined) {
      read = store.load(hub.root).catch((error: unknown) => { this.failed('read', error); return null })
      this.loading.set(key, read)
    }
    void read.then(saved => {
      if (this.port.disposed()) return
      // An entry `retire` made before this read finished is laid over what was read.
      const before = this.saved.get(key)
      const kept = before === undefined ? saved ?? emptyWorkspace() : this.early.delete(key) && saved !== null ? laidOver(saved, before) : before
      this.saved.set(key, kept)
      // Counters made before the load finished get the saved ones added once.
      for (const [id, entry] of this.guards) {
        const old = kept.guards[id]
        if (old === undefined || this.merged.has(id) || !sameWorkspace(this.port.rootOf(id) ?? '', hub.root)) continue
        this.merged.add(id)
        entry.failOpen += old.failOpen; entry.denied += old.denied; entry.unjudged += old.unjudged
        entry.lastDenial ??= old.lastDenial
      }
      // The agents seen below each live root before the restart count again ("agents used" never falls).
      for (const id of this.live.keys()) this.seed(id)
      if (this.port.hub(hub.root) === hub) hub.scheduler.restore(kept.checks, kept.prints)
      this.port.loaded(hub.root)
    })
  }

  /** A guard counter, a gate result or the run activity changed: the workspace's facts are written a moment later. */
  schedule(root: string): void {
    if (this.store === null || this.port.disposed()) return
    const key = workspaceKey(root)
    if (this.timers.has(key)) return
    this.timers.set(key, this.port.clock.setTimeout(() => {
      this.timers.delete(key)
      const hub = this.port.hub(root)
      if (hub !== undefined) this.saveNow(hub)
    }, SAVE_DELAY_MS))
  }

  /** The saved agents of a root go into its live set once, as soon as its workspace's facts are in memory. */
  private seed(id: string): void {
    const seen = this.live.get(id)
    if (seen === undefined || this.seeded.has(id)) return
    const root = this.port.rootOf(id)
    if (root === undefined) return
    const key = workspaceKey(root)
    const kept = this.saved.get(key)
    // Not while the file is still being read (an entry `retire` made early is not the whole of it).
    if (kept === undefined || this.early.has(key)) return
    this.seeded.add(id)
    for (const agent of kept.activity?.[id]?.agents ?? []) if (seen.size < MAX_AGENTS) seen.add(agent)
  }

  /**
   * The child agents seen below one root session: the live set, which the runtime adds to. It
   * starts from the agents kept for that root (a restart, or the session opened again in this
   * host start) and lives until `retire`.
   */
  childrenOf(rootId: string): Set<string> {
    let seen = this.live.get(rootId)
    if (seen === undefined) { seen = new Set(); this.live.set(rootId, seen) }
    this.seed(rootId)
    return seen
  }

  /** The activity of one root session now: the children seen and the token totals in hand. */
  private activityNow(id: string, before: SavedActivity | undefined): SavedActivity | null {
    const tokens = this.tokens.get(id) ?? before?.tokens ?? {}
    const seen = this.live.get(id)
    // A live set not seeded yet (the saved facts are still being read) must not drop the saved agents.
    const agents = seen === undefined ? before?.agents ?? [] : this.seeded.has(id) ? seen : [...before?.agents ?? [], ...seen]
    const activity = savedActivity(agents, Object.entries(tokens))
    return activity.agents.length === 0 && Object.keys(activity.tokens).length === 0 ? null : activity
  }

  /**
   * What is kept for the workspace now: its gate results and prints, and the counters and activity
   * of its sessions. Sessions that are not live stay as loaded, before the live ones, and only the
   * newest `MAX_SESSIONS` of each are kept, so the file never grows past that (hand-off H2-18).
   */
  private now(hub: WorkspaceHub): SavedWorkspace {
    const before = this.saved.get(workspaceKey(hub.root))
    const here = (id: string): boolean => sameWorkspace(this.port.rootOf(id) ?? '', hub.root)
    const guards: Record<string, SavedGuards> = { ...before?.guards }
    for (const [id, entry] of this.guards) {
      if (!here(id)) continue
      delete guards[id]
      guards[id] = { failOpen: entry.failOpen, denied: entry.denied, lastDenial: entry.lastDenial, unjudged: entry.unjudged }
    }
    const activity: Record<string, SavedActivity> = { ...before?.activity }
    for (const id of new Set([...this.live.keys(), ...this.tokens.keys()])) {
      if (!here(id)) continue
      const current = this.activityNow(id, activity[id])
      delete activity[id]
      if (current !== null) activity[id] = current
    }
    const kept = newestSessions(activity)
    return {
      v: 1, checks: { ...hub.kit.checks }, prints: hub.scheduler.printsInHand(), guards: newestSessions(guards),
      ...Object.keys(kept).length === 0 ? {} : { activity: kept },
    }
  }

  /** Write the workspace's facts now (after its load; never throws). */
  saveNow(hub: WorkspaceHub): void {
    const store = this.store
    if (store === null) return
    const key = workspaceKey(hub.root)
    const timer = this.timers.get(key)
    if (timer !== undefined) { this.port.clock.clearTimeout(timer); this.timers.delete(key) }
    const root = hub.root
    const loaded = this.loading.get(key) ?? Promise.resolve(null)
    // Taken now: the hub may be disposed before the load settles.
    const state = this.now(hub)
    void loaded.then(() => {
      // Counters merged by the load (after this was taken) are read again.
      const old = this.saved.get(key)
      const current: SavedWorkspace = this.port.hub(root) === hub ? this.now(hub) : {
        ...state, guards: newestSessions({ ...old?.guards, ...state.guards }),
        ...old?.activity === undefined && state.activity === undefined ? {} : { activity: newestSessions({ ...old?.activity, ...state.activity }) },
      }
      this.saved.set(key, current)
      // Written only when something kept changed (status refreshes change nothing kept).
      const text = JSON.stringify(current)
      if (this.lastWritten.get(key) === text) return undefined
      this.lastWritten.set(key, text)
      return store.save(root, current)
    }).catch((error: unknown) => { this.failed('write', error) })
  }

  private failed(what: 'read' | 'write', error: unknown): void {
    if (this.warned) return
    this.warned = true
    this.port.warn(`could not ${what} the AIDLC facts kept over a restart: ${String(error)}`)
  }

  /** The guard counters kept for a session over a restart (its workspace's saved facts), if any. */
  private keptGuards(id: string): SavedGuards | undefined {
    const root = this.port.rootOf(id)
    return root === undefined ? undefined : this.saved.get(workspaceKey(root))?.guards[id]
  }

  /** A session's live guard counters, if it has any in this host start. */
  liveCounts(id: string): SavedGuards | undefined { return this.guards.get(id) }

  /** A session's guard counters as the body shows them: the live ones, else the kept ones. */
  shown(id: string): SavedGuards | undefined { return this.guards.get(id) ?? this.keptGuards(id) }

  /** A session's live guard counters, started from the kept ones on first use. */
  counts(id: string): SavedGuards {
    let entry = this.guards.get(id)
    if (entry === undefined) {
      const kept = this.keptGuards(id)
      entry = kept === undefined ? { failOpen: 0, denied: 0, lastDenial: null, unjudged: 0 } : { ...kept }
      // Once the workspace's facts are loaded, the saved counters are in this entry (or there were none).
      const root = this.port.rootOf(id)
      if (root !== undefined && this.saved.has(workspaceKey(root))) this.merged.add(id)
      this.guards.set(id, entry)
    }
    return entry
  }

  /**
   * A session's agent is gone: its counters and activity go into its workspace's kept facts (the
   * session may be opened again), and what was held live for it is dropped. The in-memory entry
   * is made when there is none (no store, or the saved facts not read yet), so a session opened
   * again in this host start gets its agents and counters back. Called while its publisher still
   * names its root.
   */
  retire(id: string): void {
    const root = this.port.rootOf(id)
    const counts = this.guards.get(id)
    if (root !== undefined) {
      const key = workspaceKey(root)
      const activity = this.activityNow(id, this.saved.get(key)?.activity?.[id])
      if (counts !== undefined || activity !== null) {
        let kept = this.saved.get(key)
        if (kept === undefined) {
          kept = emptyWorkspace()
          this.saved.set(key, kept)
          // Its saved facts are still being read: the read lays this entry over them.
          if (this.loading.has(key)) this.early.add(key)
        }
        if (counts !== undefined) {
          delete kept.guards[id]
          kept.guards[id] = { failOpen: counts.failOpen, denied: counts.denied, lastDenial: counts.lastDenial, unjudged: counts.unjudged }
        }
        if (activity !== null) {
          const all = kept.activity ??= {}
          delete all[id]
          all[id] = activity
        }
        this.schedule(root)
      }
    }
    this.merged.delete(id)
    this.guards.delete(id)
    this.tokens.delete(id)
    this.live.delete(id)
    this.seeded.delete(id)
  }

  /** The token totals kept for one root session, by agent id (empty when none). */
  keptTokens(rootId: string): Record<string, number> {
    const live = this.tokens.get(rootId)
    if (live !== undefined) return { ...live }
    const root = this.port.rootOf(rootId)
    return { ...(root === undefined ? undefined : this.saved.get(workspaceKey(root))?.activity?.[rootId]?.tokens) }
  }

  /** Keep the token totals of one root session (each agent at the highest total seen). */
  keepTokens(rootId: string, tokens: Record<string, number>): void {
    const merged: Record<string, number> = { ...this.keptTokens(rootId) }
    for (const [id, value] of Object.entries(savedActivity([], Object.entries(tokens)).tokens)) {
      if (value > (merged[id] ?? 0)) merged[id] = value
    }
    this.tokens.set(rootId, savedActivity([], Object.entries(merged)).tokens)
    const root = this.port.rootOf(rootId)
    if (root !== undefined) this.schedule(root)
  }

  /** The host stops: pending writes are dropped (the runtime wrote every hub once more before). */
  dispose(): void {
    for (const timer of this.timers.values()) this.port.clock.clearTimeout(timer)
    this.timers.clear()
  }
}
