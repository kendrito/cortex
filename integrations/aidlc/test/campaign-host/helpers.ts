// Shared helpers of the campaign host suites (not a suite itself). In-memory file system, a fake
// AIDLC host (records folded with the contract's own fold), a goal service that keeps the real
// phase rules and plays the round driver on demand, scripted subagents, and a confined runner over
// a fake sandbox and spawner. Nothing here touches the disk, the network or a real process.
import { join, resolve } from 'node:path'
import { INITIAL_LIVE, foldLive, validateRecord } from '../../src/contract/index.js'
import type { AidlcBody, AidlcLive, AidlcRecordType, Detect } from '../../src/contract/index.js'
import type { FsLike, PlanDraft, PlanUnit, ToolchainReport } from '../../src/campaign/index.js'
import { adapterFor, initialFold } from '../../src/campaign/index.js'
import { summarizeEntries } from '../../src/detect/index.js'
import type { BorderlineRequest, WorkspaceSummary } from '../../src/detect/index.js'
import type { KitSpawner, SpawnRequest, SpawnResult } from '../../src/kit/spawn.js'
import type { AgentLike, AidlcHost, EventLike, SessionLike } from '../../src/host/internal.js'
import { DEFAULT_SETTINGS } from '../../src/host/settings.js'
import type { Settings } from '../../src/host/settings.js'
import type { CampaignFiles } from '../../src/host/campaign/files.js'
import { CampaignGoal } from '../../src/host/campaign/goal.js'
import type { ActivationLike, ActivationResultLike, ActivationSpecLike, GoalRefLike, GoalsPort, GoalViewLike, PolicyLike, SandboxMode, SubagentsPort } from '../../src/host/campaign/ports.js'
import { BuildLock, ConfinedRunner } from '../../src/host/campaign/spawn.js'
import { CampaignRun } from '../../src/host/campaign/engine.js'
import type { CampaignDeps, HostRecord } from '../../src/host/campaign/engine.js'
import { CampaignHost } from '../../src/host/campaign/host.js'
import { roleToolExists } from '../../src/host/campaign/index.js'
import { markNote, signerFor } from '../../src/host/campaign/marks.js'
import type { NoteSigner } from '../../src/host/campaign/marks.js'
import { unitDirOf } from '../../src/host/campaign/roles.js'

export const ROOT = resolve('/work/shop')
export const AT = '2026-11-13T12:00:00.000Z'

/**
 * The `toolExists` port of every campaign host and engine in the suites: the production lookup
 * (index.ts), which asks the registry with the agent as the scope.
 */
export const TOOL_EXISTS = roleToolExists

/** The host's note signer in the suites (a fixed key; the product derives its own from the review key). */
export const TEST_SIGN: NoteSigner = signerFor(() => 'campaign-suite-review-key')

/** A run record note as the host marks it (R3-1), at the rig's clock (never older than a mark made before). */
export const sealed = (r: { clock: { now: number } }, runId: string, note: string): string => markNote(TEST_SIGN, runId, note, r.clock.now)!

export const settle = async (rounds = 40): Promise<void> => {
  for (let i = 0; i < rounds; i++) await new Promise(r => setImmediate(r))
}

// ---- in-memory files ------------------------------------------------------------------------------

export class MemoryFiles implements CampaignFiles {
  readonly files = new Map<string, string>()
  readonly writes: string[] = []
  /** Every whole-file read through `fs.readFile`, in order (a view refresh reads only what changed, R2-8). */
  readonly reads: string[] = []
  readonly fs: FsLike
  constructor(rel: Record<string, string> = {}, readonly root = ROOT) {
    for (const [path, text] of Object.entries(rel)) this.files.set(this.key(join(root, path)), text)
    const self = this
    this.fs = {
      async readFile(path) { self.reads.push(self.key(path)); const t = self.files.get(self.key(path)); if (t === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); return t },
      async writeFile(path, data) { self.writes.push(resolve(path)); self.files.set(self.key(path), data) },
      async appendFile(path, data) { self.writes.push(resolve(path)); self.files.set(self.key(path), (self.files.get(self.key(path)) ?? '') + data) },
      async rename(from, to) { const t = self.files.get(self.key(from)); if (t === undefined) throw new Error('ENOENT'); self.files.delete(self.key(from)); self.files.set(self.key(to), t) },
      async mkdir() { /* folders are implicit */ },
      async readdir(path) {
        const prefix = `${self.key(path)}/`
        const names = new Set<string>()
        for (const k of self.files.keys()) if (k.startsWith(prefix)) names.add(k.slice(prefix.length).split('/')[0]!)
        return [...names]
      },
      async rm(path) { self.files.delete(self.key(path)) },
    }
  }
  key(path: string): string { return resolve(path).replace(/\\/gu, '/') }
  rel(path: string): string { return this.key(join(this.root, path)) }
  get(rel: string): string | undefined { return this.files.get(this.rel(rel)) }
  set(rel: string, text: string): void { this.files.set(this.rel(rel), text) }
  async list(workspace: string): Promise<string[]> {
    const prefix = `${this.key(workspace)}/`
    return [...this.files.keys()].filter(k => k.startsWith(prefix)).map(k => k.slice(prefix.length))
  }
  async read(path: string): Promise<string | null> { return this.files.get(this.key(path)) ?? null }
  async exists(path: string): Promise<boolean> { return this.files.has(this.key(path)) }
  async copy(from: string, to: string): Promise<void> {
    const text = this.files.get(this.key(from))
    if (text === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    this.writes.push(resolve(to))
    this.files.set(this.key(to), text)
  }
  async removeTree(path: string): Promise<void> {
    const prefix = `${this.key(path)}/`
    for (const k of [...this.files.keys()]) if (k === this.key(path) || k.startsWith(prefix)) this.files.delete(k)
  }
  /** Size in bytes; the "modification time" is a hash of the text (it moves whenever the text does). */
  async stat(path: string): Promise<{ size: number; mtimeMs: number } | null> {
    const text = this.files.get(this.key(path))
    if (text === undefined) return null
    let h = 0
    for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0
    return { size: Buffer.byteLength(text), mtimeMs: h }
  }
  async readFrom(path: string, offset: number): Promise<string | null> {
    const text = this.files.get(this.key(path))
    return text === undefined ? null : Buffer.from(text, 'utf8').subarray(offset).toString('utf8')
  }
}

// ---- goals ---------------------------------------------------------------------------------------

type GoalState = { -readonly [K in keyof GoalViewLike]: GoalViewLike[K] }
const goalError = (message: string, code: string): Error => Object.assign(new Error(message), { code })

/** The goal service's phase rules (packages/goal/goal) plus the round driver, played on `tick`. */
export class FakeGoals implements GoalsPort {
  readonly goals = new Map<string, GoalState>()
  readonly calls: string[] = []
  /**
   * The root's resident children (`manager.waitForChildren` counts every activation whose ancestry
   * includes the root, the engine's `delivery: 'caller'` role agents among them); 0 when unset.
   */
  children: (agent: AgentLike) => number = () => 0
  /** Rounds that were due but waited for children (`goal-round-driver` awaits `waitForChildren` first). */
  waited = 0
  private seq = 0
  get(agent: AgentLike): GoalViewLike | undefined { const g = this.goals.get(agent.id); return g === undefined ? undefined : { ...g } }
  private cas(agent: AgentLike, ref: GoalRefLike): GoalState {
    const g = this.goals.get(agent.id)
    if (g === undefined) throw goalError('no current goal', 'GOAL_NOT_FOUND')
    if (g.id !== ref.id || g.revision !== ref.revision) throw goalError('stale', 'GOAL_STALE_REVISION')
    return g
  }
  create(agent: AgentLike, request: { objective: string; maxGoalRounds?: number }): GoalViewLike {
    this.calls.push('create')
    const g = this.goals.get(agent.id)
    if (g !== undefined && g.phase !== 'complete') throw goalError('exists', 'GOAL_ALREADY_EXISTS')
    const view: GoalState = { id: `goal-${++this.seq}`, revision: 1, objective: request.objective, phase: 'active', maxGoalRounds: request.maxGoalRounds ?? 64, roundsStarted: 0, activation: 'armed' }
    this.goals.set(agent.id, view)
    return { ...view }
  }
  edit(agent: AgentLike, ref: GoalRefLike, request: { maxGoalRounds?: number }): GoalViewLike {
    this.calls.push('edit')
    const g = this.cas(agent, ref)
    if (request.maxGoalRounds !== undefined) g.maxGoalRounds = request.maxGoalRounds
    g.revision++
    return { ...g }
  }
  pause(agent: AgentLike, ref: GoalRefLike): GoalViewLike {
    this.calls.push('pause')
    const g = this.cas(agent, ref)
    if (g.phase !== 'active') throw goalError('pause needs active', 'GOAL_INVALID_TRANSITION')
    g.phase = 'paused'; g.activation = 'disarmed'; g.revision++; delete g.blockedReason
    return { ...g }
  }
  resume(agent: AgentLike, ref: GoalRefLike): GoalViewLike {
    this.calls.push('resume')
    const g = this.cas(agent, ref)
    if (!['active', 'paused', 'blocked'].includes(g.phase)) throw goalError('not resumable', 'GOAL_INVALID_TRANSITION')
    if (g.phase === 'active' && g.activation === 'armed') throw goalError('already armed', 'GOAL_INVALID_TRANSITION')
    if (g.roundsStarted >= g.maxGoalRounds) throw goalError('exhausted', 'GOAL_INVALID_TRANSITION')
    g.phase = 'active'; g.activation = 'armed'; g.revision++; delete g.blockedReason
    return { ...g }
  }
  block(agent: AgentLike, ref: GoalRefLike, reason: { code: string; message: string }): GoalViewLike {
    this.calls.push(`block:${reason.code}`)
    const g = this.cas(agent, ref)
    if (g.phase !== 'active') throw goalError('block needs active', 'GOAL_INVALID_TRANSITION')
    g.phase = 'blocked'; g.activation = 'disarmed'; g.revision++; g.blockedReason = { ...reason }
    return { ...g }
  }
  /** Restart: a mid-round goal comes back active and disarmed (A.3 step 8). */
  restart(agent: AgentLike): void { const g = this.goals.get(agent.id); if (g !== undefined && g.phase === 'active') g.activation = 'disarmed' }
  /**
   * The round driver at quiescence: an active, armed goal of an idle agent gets one round
   * (roundsStarted + 1) once the root has no resident children (`waitForChildren`); `admitted` is
   * the root's `user/message` with a goal source.
   */
  tick(agent: AgentLike, admitted: (round: number) => void = () => undefined): boolean {
    const g = this.goals.get(agent.id)
    if (g === undefined || g.phase !== 'active' || g.activation !== 'armed' || g.roundsStarted >= g.maxGoalRounds) return false
    if (this.children(agent) > 0) { this.waited++; return false }
    g.roundsStarted++
    admitted(g.roundsStarted)
    return true
  }
}

// ---- subagents -------------------------------------------------------------------------------------

export type Responder = (spec: ActivationSpecLike, n: number) => ActivationResultLike | Promise<ActivationResultLike>

export class FakeSubagents implements SubagentsPort {
  readonly specs: ActivationSpecLike[] = []
  readonly drained: string[] = []
  readonly disposed: string[] = []
  live = 0
  maxLive = 0
  /**
   * Runs first: a translator's own writes (the rig sets `writeTranslation`, a marker per unit in each
   * target file it names); null makes every translator write nothing.
   */
  writeTargets: ((spec: ActivationSpecLike, n: number) => void) | null = null
  /** Runs before the answer: the role agent's file writes (the test author's golden cases, a translator's target). */
  onStart: ((spec: ActivationSpecLike, n: number) => void) | null = null
  /** A start that is refused (the subagent pool full, a gateway failure), or null. */
  refuse: ((spec: ActivationSpecLike, attempt: number) => Error | null) | null = null
  private n = 0
  private attempts = 0
  constructor(public respond: Responder = defaultResponder) {}
  async startActivation(spec: ActivationSpecLike): Promise<ActivationLike> {
    const refused = this.refuse?.(spec, ++this.attempts) ?? null
    if (refused !== null) throw refused
    this.specs.push(spec)
    const n = ++this.n
    const childId = `child-${n}`
    this.live++
    this.maxLive = Math.max(this.maxLive, this.live)
    const result = Promise.resolve().then(() => { this.writeTargets?.(spec, n); this.onStart?.(spec, n); return this.respond(spec, n) })
    return { childId, result, dispose: async () => { this.disposed.push(childId) } }
  }
  async drainChildren(_parent: AgentLike, ids: readonly string[]): Promise<void> {
    this.drained.push(...ids)
    this.live -= ids.length
  }
  rolesStarted(): string[] { return this.specs.map(s => s.label.split(':')[0]!) }
}

/**
 * Every role succeeds: the test author reports its cases (the rig's `onStart` writes them), the
 * translator its target, the reviewer a clean review; the verifier (run only after a measured
 * difference) explains it.
 */
export const defaultResponder: Responder = spec => {
  const label = spec.label
  if (label.startsWith('Test author')) return { stopReason: 'completed', output: [], structured: { pairs: 2, files: [] } }
  if (label.startsWith('Translator')) return { stopReason: 'completed', output: [], structured: { files: [] } }
  if (label.startsWith('Equivalence verifier')) return { stopReason: 'completed', output: [], structured: { cause: 'The translated loop stops one element early.', fix: 'Iterate to the end.' } }
  if (label.startsWith('Idiom reviewer')) return { stopReason: 'completed', output: [], structured: { ok: true, findings: [] } }
  return { stopReason: 'completed', output: [], structured: {} }
}

/** The two golden cases the fake test author writes (inputs and the outputs the source gives). */
export const CASES = [{ input: [1, 2], expected: 3 }, { input: [0, 0], expected: 0 }]

/** The golden and harness folders a capture prompt names, workspace-relative. */
export function captureFolders(prompt: string): { golden: string; harness: string } | null {
  const golden = /(\S+\/golden\/[^/\s]+)\/cases\.jsonl/u.exec(prompt)?.[1]
  const harness = /(\S+\/harness\/[^/\s]+)\/source\.py/u.exec(prompt)?.[1]
  return golden === undefined || harness === undefined ? null : { golden, harness }
}

/** What the fake test author writes: the cases file and both harness entry points (unless told otherwise). */
export function writeCapture(files: MemoryFiles, spec: ActivationSpecLike, options: { cases?: unknown[]; source?: boolean; target?: boolean } = {}): void {
  if (!spec.label.startsWith('Test author')) return
  const folders = captureFolders(spec.request.prompt[0]!.text)
  if (folders === null) return
  const cases = options.cases ?? CASES
  if (cases.length > 0) files.set(`${folders.golden}/cases.jsonl`, `${cases.map(c => JSON.stringify(c)).join('\n')}\n`)
  // R3-6: each harness names the files it runs (the engine refuses one that names neither).
  const prompt = spec.request.prompt[0]!.text
  const sources = /^Source files: (.+)\.$/mu.exec(prompt)?.[1] ?? 'the source'
  const targets = /^Target files \(yours to write only as the translator\): (.+)\.$/mu.exec(prompt)?.[1] ?? 'the target'
  if (options.source !== false) files.set(`${folders.harness}/source.py`, `import json, sys\n# runs the source in ${sources} on every case\n`)
  if (options.target !== false) files.set(`${folders.harness}/target.py`, `import json, sys\n# runs the target in ${targets} on every case\n`)
}

/** The marker a fake translation of a unit leaves in its target files (the fake target harness matches only with it). */
export const translatedMark = (unitId: string): string => `translated:${unitDirOf(unitId)}`

/**
 * What a fake translator writes: a line with the unit's marker appended to every target file its
 * prompt names (a real translation always changes its target; R2-1 of pass 5 refuses one that did not).
 */
export function writeTranslation(files: MemoryFiles, spec: ActivationSpecLike, n: number): void {
  const m = /^Translator: (.+)$/u.exec(spec.label)
  if (m === null) return
  const targets = /Target files \(yours to write only as the translator\): (.+)\.$/mu.exec(spec.request.prompt[0]!.text)?.[1]
  if (targets === undefined) return
  for (const target of targets.split(', ')) files.set(target, `${files.get(target) ?? ''}// ${translatedMark(m[1]!)} (${n})\n`)
}

// ---- runner ---------------------------------------------------------------------------------------

export interface FakeSpawn extends KitSpawner { requests: SpawnRequest[]; answer: (req: SpawnRequest) => Partial<SpawnResult> }

export function fakeSpawner(answer: (req: SpawnRequest) => Partial<SpawnResult> = () => ({})): FakeSpawn {
  const spawner: FakeSpawn = {
    ownsBaseEnv: true, requests: [], answer,
    async run(req) {
      spawner.requests.push(req)
      return { code: 0, signal: null, stdout: '', stderr: '', truncated: false, ...spawner.answer(req) }
    },
  }
  return spawner
}

export const RUNNER = 'C:/sandbox/runner.exe'

export interface RunnerKit { runner: ConfinedRunner; spawner: FakeSpawn; modes: Map<string, SandboxMode>; confined: { argv: readonly string[]; policy: PolicyLike }[] }

/** A confined runner over a fake sandbox: confine prepends the runner; the policy's mode per session id. */
export function runnerKit(answer?: (req: SpawnRequest) => Partial<SpawnResult>): RunnerKit {
  const spawner = fakeSpawner(answer)
  const modes = new Map<string, SandboxMode>()
  const confined: RunnerKit['confined'] = []
  const runner = new ConfinedRunner({
    sandbox: { confine: async (argv, policy) => { confined.push({ argv, policy }); return { argv: [RUNNER, '--profile', policy.mode, '--', ...argv], runnerFailureRules: [{ fatalSignatures: ['runner could not start'] }] } } },
    policy: { resolve: ({ session }) => ({ mode: modes.get(session.id) ?? 'workspace-write', workspaceRoot: ROOT, sessionId: session.id }) },
    spawner,
    resolveExecutable: async name => `C:/bin/${name}.exe`,
  })
  return { runner, spawner, modes, confined }
}

/** The program a spawned (maybe confined) argv runs: the part after `--`. */
export function inner(argv: readonly string[]): string[] {
  const i = argv.indexOf('--')
  return i >= 0 && argv[0] === RUNNER ? argv.slice(i + 1) : [...argv]
}

/** How the simulated toolchain answers (each hook returns null for the default). */
export interface Toolchain {
  /** What a unit's target harness prints per case (default: the expected values once the unit was translated, else null per case). */
  target?: (unitDir: string, cases: { input: unknown; expected: unknown }[], files: MemoryFiles) => unknown[] | null
  /** What a unit's source harness prints per case (default: the expected values). */
  source?: (unitDir: string, cases: { input: unknown; expected: unknown }[], files: MemoryFiles) => unknown[] | null
  /** The output of a test command run in `cwd` (default: two passing tests). */
  tests?: (cwd: string, files: MemoryFiles) => Partial<SpawnResult> | null
  /** The output of a lint command (default: nothing). */
  lint?: (argv: string[]) => Partial<SpawnResult> | null
}

const HARNESS_FILE = /^(.*)\/harness\/([^/]+)\/(source|target)\.(?:py|js|mjs|cjs)$/u

/**
 * A simulated toolchain over the in-memory files: a harness run is given an inputs file (one input
 * per line, never the expected values) and prints one JSON value per case of the unit's cases file:
 * the source harness the expected values, the target harness the expected values only once the
 * unit's translation marker is in a file (else null per case); a harness whose text holds ECHO
 * prints the `expected` field of each line of its argument (an echo harness, R2-2). The TypeScript
 * emit of a test plan copies each `.ts` to its `.js` in the plan's tree; a test command passes two
 * tests; everything else exits 0 with no output.
 */
export function toolchain(files: MemoryFiles, t: Toolchain = {}): (req: SpawnRequest) => Partial<SpawnResult> {
  return req => {
    const argv = inner(req.argv)
    const harness = argv.map(a => a.replace(/\\/gu, '/')).find(a => HARNESS_FILE.test(a))
    if (harness !== undefined) {
      const last = (argv.at(-1) ?? '').replace(/\\/gu, '/')
      const given = (files.get(last) ?? '').split('\n').filter(line => line.trim() !== '')
      if ((files.get(harness) ?? '').includes('ECHO')) return { stdout: `${given.map(line => JSON.stringify((JSON.parse(line) as { expected?: unknown }).expected ?? null)).join('\n')}\n` }
      const [, base, unitDir, kind] = HARNESS_FILE.exec(harness)!
      const cases = (files.get(`${base}/golden/${unitDir}/cases.jsonl`) ?? '').split('\n').filter(line => line.trim() !== '').map(line => JSON.parse(line) as { input: unknown; expected: unknown })
      const translated = [...files.files.values()].some(text => text.includes(`translated:${unitDir!} `))
      const fallback = kind === 'target' && !translated ? cases.map(() => null) : cases.map(c => c.expected)
      const values = (kind === 'target' ? t.target : t.source)?.(unitDir!, cases, files) ?? fallback
      return { stdout: `${values.map(v => JSON.stringify(v)).join('\n')}\n` }
    }
    const config = argv.find(a => a.replace(/\\/gu, '/').endsWith('tsconfig.emit.json'))
    if (config !== undefined && argv.includes('-p')) {
      const parsed = JSON.parse(files.files.get(files.key(config)) ?? '{}') as { compilerOptions?: { outDir?: string; rootDir?: string }; files?: string[] }
      const outDir = files.key(parsed.compilerOptions?.outDir ?? '')
      const rootDir = files.key(parsed.compilerOptions?.rootDir ?? '')
      for (const file of parsed.files ?? []) {
        const text = files.files.get(files.key(file))
        if (text === undefined) continue
        const rel = files.key(file).slice(rootDir.length + 1).replace(/\.tsx$/u, '.jsx').replace(/\.mts$/u, '.mjs').replace(/\.cts$/u, '.cjs').replace(/\.ts$/u, '.js')
        files.files.set(`${outDir}/${rel}`, text)
      }
      return {}
    }
    if (argv.includes('clippy') || argv.includes('vet') || argv.includes('--strict')) return t.lint?.(argv) ?? {}
    if (argv.includes('test')) return t.tests?.(req.cwd, files) ?? { stdout: '# pass 2\n# fail 0\n' }
    return {}
  }
}

/** The engine's backoff timer in the suites: fires on the next turn of the event loop. */
export const immediateTimer = (fn: () => void): (() => void) => {
  const t = setImmediate(fn)
  return () => clearImmediate(t)
}

// ---- host -----------------------------------------------------------------------------------------

export interface FakeAgent extends AgentLike { session: SessionLike & { events: EventLike[] }; injected: number }

export class FakeHost {
  readonly agents = new Map<string, FakeAgent>()
  readonly appended: { session: string; type: AidlcRecordType; data: unknown }[] = []
  readonly cards: { session: string; text: string }[] = []
  readonly rebuilds: string[] = []
  readonly bodies = new Map<string, AidlcBody>()
  readonly warnings: string[] = []
  settingsValue: Settings = { ...DEFAULT_SETTINGS }
  listeners: ((session: SessionLike, event: EventLike) => void)[] = []
  readonly face: AidlcHost

  constructor(readonly root = ROOT) {
    const self = this
    this.face = {
      epoch: 'e1',
      counters: { extra: {} } as AidlcHost['counters'],
      nonces: { of: id => `n-${id}`, verify: () => true, rotate: id => `n2-${id}`, drop: () => undefined },
      settings: () => self.settingsValue,
      agentOf: id => self.agents.get(id),
      liveOf: session => self.live(session),
      isActive: session => self.live(session).active,
      governing: session => (self.isChild(session) ? self.agents.get(String(session.header.parentSession))?.session : self.live(session).active ? session : undefined),
      isChild: session => self.isChild(session),
      workspaceOf: () => self.root,
      rootOf: () => self.root,
      kit: async () => { throw new Error('no kit in these suites') },
      kitResults: () => ({}) as never,
      check: async () => undefined,
      retryKit: async () => undefined,
      append(session, type, data) {
        const checked = validateRecord(type, data)
        if (!checked.ok) throw new Error(`invalid ${type}: ${checked.problems.join('; ')}`)
        self.appended.push({ session: session.id, type, data })
        self.commit(session.id, { type, data, ignorable: true })
        return true
      },
      card(session, text) { self.cards.push({ session: session.id, text }) },
      refresh: async () => undefined,
      rebuild(session) { self.rebuilds.push(session.id) },
      body: session => self.bodies.get(session.id) ?? null,
      files: () => null,
      reminder: () => '',
      json: (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }),
      logger: { warn: m => { self.warnings.push(m) } },
    }
  }

  isChild(session: SessionLike): boolean { return session.header.origin === 'subagent' && typeof session.header.parentSession === 'string' }

  live(session: SessionLike): AidlcLive {
    const agent = this.agents.get(session.id)
    return (agent?.session.events ?? []).reduce<AidlcLive>((state, event) => foldLive(state, event as never), INITIAL_LIVE)
  }

  makeAgent(id: string, header: Record<string, unknown> = {}): FakeAgent {
    const session = { id, header: { id, ...header }, events: [] as EventLike[] }
    const agent: FakeAgent = {
      id, session, injected: 0,
      // The file tools a role agent is allowed (R3-9), and tools it must never get.
      // As in the desktop bundle, they exist only in the agent's own scope: a lookup with no scope
      // (the global view) finds nothing, so a host that forgets the scope starts no role agent.
      ctx: { tools: { get: (name: string, scope?: unknown) => (scope === agent && ['subagent', 'workflow', 'bash', 'read', 'glob', 'grep', 'write', 'edit', 'apply_patch'].includes(name) ? {} : undefined) } },
      inject() { agent.injected++ },
      steer() { agent.injected++ },
    }
    this.agents.set(id, agent)
    return agent
  }

  commit(sessionId: string, event: EventLike): void {
    const agent = this.agents.get(sessionId)
    if (agent === undefined) return
    const committed = { seq: agent.session.events.length + 1, time: Date.parse(AT), ...event }
    agent.session.events.push(committed)
    for (const listener of this.listeners) listener(agent.session, committed)
  }

  /** AIDLC on for a root agent (the activation record). */
  activate(agent: FakeAgent): void { this.face.append(agent.session, 'plugin:aidlc/activate', { on: true, by: 'user', reason: null }) }

  records(type: AidlcRecordType, session?: string): unknown[] {
    return this.appended.filter(a => a.type === type && (session === undefined || a.session === session)).map(a => a.data)
  }
}

/** The stored events of a fake session (the session controller's inspection, R2-1). */
export function sessionEvents(host: FakeHost): (sessionId: string) => Promise<readonly unknown[] | null> {
  return async id => host.agents.get(id)?.session.events ?? null
}

// ---- workspaces and plans ----------------------------------------------------------------------------

/** A small JavaScript project with a lock file and installed TypeScript (offline ready). */
export function shopWorkspace(): Record<string, string> {
  return {
    'package.json': JSON.stringify({ name: 'shop', scripts: { test: 'node --test' }, devDependencies: { typescript: '5.9.3' } }),
    'package-lock.json': '{"lockfileVersion":3}',
    'node_modules/typescript/package.json': '{"name":"typescript"}',
    'tsconfig.json': '{"compilerOptions":{"allowJs":true}}',
    'src/math.js': 'export function add(a, b) {\n  return a + b\n}\n\nexport function twice(a) {\n  return add(a, a)\n}\n',
    'src/cart.js': "import { add } from './math.js'\n\nexport function total(items) {\n  let sum = 0\n  for (const item of items) sum = add(sum, item.price)\n  return sum\n}\n",
  }
}

export function detectFor(pair: { from: string; to: string } | null, kind: Detect['kind'] = 'translation'): Detect {
  return { kind, pair, lines: 120, files: 2, score: 0.9, signals: ['You asked to port the code from one language to another.'], reversible: true, at: AT, stopped: false }
}

/** A synthetic plan: one module with a skeleton unit and `n` independent body units. */
export function syntheticPlan(n: number, modules = 1): PlanDraft {
  const units: PlanUnit[] = []
  const mods = []
  let order = 0
  for (let m = 0; m < modules; m++) {
    const id = `src/mod${m}`
    const skeleton = `${id}::(skeleton)`
    units.push({ id: skeleton, name: skeleton, module: id, kind: 'skeleton', defs: [], files: [`${id}.js`], lines: 0, hash: `h-s${m}`, deps: [], order: order++, tested: false, macroHeavy: false, complexity: 0, cycle: false })
    const ids: string[] = []
    for (let i = 0; i < n; i++) {
      const uid = `${id}::f${i}`
      ids.push(uid)
      units.push({ id: uid, name: uid, module: id, kind: 'body', defs: [], files: [`${id}.js`], lines: 10, hash: `h-${m}-${i}`, deps: [skeleton], order: order++, tested: true, macroHeavy: false, complexity: 1, cycle: false })
    }
    mods.push({ id, name: `mod${m}`, order: m, wave: 0, files: [`${id}.js`], units: [skeleton, ...ids], deps: [], lines: n * 10 })
  }
  return { v: 1, modules: mods, units, waves: [{ wave: 0, modules: mods.map(m => m.id) }], stats: { definitions: n * modules, units: n * modules, skeletons: modules, cycles: 0, oversized: 0, macroHeavy: 0, tested: n * modules, lines: n * modules * 10, external: 0 } }
}

/** The workspace summary the rig's scorer sees for these files (JavaScript files count 1,500 lines each). */
export function workspaceSummary(files: Record<string, string> = shopWorkspace()): WorkspaceSummary {
  return summarizeEntries(
    Object.keys(files).filter(p => !p.startsWith('node_modules/')).map(path => ({ path, lines: path.endsWith('.js') ? 1500 : 5 })),
    { source: 'given' },
  )
}

export interface Rig {
  host: FakeHost
  goals: FakeGoals
  subagents: FakeSubagents
  kit: RunnerKit
  files: MemoryFiles
  campaigns: CampaignHost
  root: FakeAgent
  clock: { now: number }
}

/**
 * A campaign host over the fakes, with a live AIDLC root session `s1`. The toolchain is simulated
 * (`toolchain`; a custom `answer` overrides it per request), and the fake test author writes the
 * golden cases and both harness entry points (`writeCapture`; `subagents.onStart` replaces it).
 */
export function rig(options: {
  files?: Record<string, string>; answer?: (req: SpawnRequest) => Partial<SpawnResult>; respond?: Responder; settings?: Partial<Settings>; summarize?: boolean; toolchain?: Toolchain
  events?: (host: FakeHost) => (sessionId: string) => Promise<readonly unknown[] | null>; setTimer?: (fn: () => void, ms: number) => unknown
  /** The borderline call on the session model (absent: no call is available). */
  ask?: (agent: AgentLike, request: BorderlineRequest) => Promise<string | null>
  /** The message port (absent: nothing is sent to the orchestrator). */
  message?: (kind: 'notice' | 'person', text: string, summary: string) => unknown
  /** The loop's ordinary run (absent: there is no such path). */
  ordinary?: (agent: AgentLike, why: string) => Promise<boolean>
} = {}): Rig {
  const host = new FakeHost()
  host.settingsValue = { ...DEFAULT_SETTINGS, ...options.settings }
  const goals = new FakeGoals()
  const subagents = new FakeSubagents(options.respond)
  goals.children = () => subagents.live
  const files = new MemoryFiles(options.files ?? shopWorkspace())
  const simulated = toolchain(files, options.toolchain)
  const kit = runnerKit(req => ({ ...simulated(req), ...options.answer?.(req) }))
  subagents.onStart = spec => writeCapture(files, spec)
  subagents.writeTargets = (spec, n) => writeTranslation(files, spec, n)
  const clock = { now: Date.parse(AT) }
  const campaigns = new CampaignHost({
    host: host.face, goals, subagents, runner: kit.runner, files, now: () => clock.now += 1000,
    ladder: { treeSitter: null, typescript: null }, toolExists: TOOL_EXISTS,
    summarize: options.summarize === false ? null : async () => workspaceSummary(options.files ?? shopWorkspace()),
    setTimer: options.setTimer ?? (fn => { fn(); return 0 }),
    engineTimer: immediateTimer,
    events: (options.events ?? sessionEvents)(host),
    sign: TEST_SIGN,
    ...options.ask === undefined ? {} : { ask: options.ask },
    ...options.message === undefined ? {} : { message: options.message },
    ...options.ordinary === undefined ? {} : { ordinary: options.ordinary },
  })
  host.listeners.push((session, event) => campaigns.onEvent(session, event))
  const root = host.makeAgent('s1')
  host.activate(root)
  return { host, goals, subagents, kit, files, campaigns, root, clock }
}

/**
 * A toolchain report for a suite: everything a campaign uses is there unless `over` says otherwise.
 * The base comes from an adapter's own `probe`, so the suites name no flag of an optional tool
 * (A07 request 34: those rows and flags are A07's to remove).
 */
export function toolchainReport(over: Partial<ToolchainReport> = {}): ToolchainReport {
  return { ...adapterFor('js->ts').probe({}), ok: true, target: true, source: true, lint: false, present: [], missing: [], ...over }
}

/** A campaign run in the `running` stage over a synthetic plan, approved, the goal held by the engine. */
export async function runningCampaign(r: Rig, plan: PlanDraft, adapter: HostRecord['adapter'] = 'js->ts', extra: Partial<HostRecord> = {}, options: { timer?: (fn: () => void, ms: number) => () => void; deadline?: (fn: () => void, ms: number) => () => void } = {}): Promise<CampaignRun> {
  const deps: CampaignDeps = {
    host: r.host.face, goal: r.campaigns.goalOf(r.root.id), subagents: r.subagents, runner: r.kit.runner, lock: r.campaigns.lock, files: r.files,
    now: () => r.clock.now += 1000, toolExists: TOOL_EXISTS, changed: () => undefined, logger: r.host.face.logger,
    timer: options.timer ?? immediateTimer,
    // H3-3: a role deadline fires only when a suite passes its own timer (the default is a real, unref'd timeout).
    ...options.deadline === undefined ? {} : { deadline: options.deadline },
    // R3-1: the engine's own records (oracle digest, baseline, narrowed network) carry the host mark.
    mark: (runId, note) => markNote(TEST_SIGN, runId, note, r.clock.now += 1000),
  }
  const detect = adapter === 'refactor:in-place' ? detectFor(null, 'refactor')
    : detectFor(adapter === 'cpp->rust' ? { from: 'C++', to: 'Rust' } : adapter === 'py->go' ? { from: 'Python', to: 'Go' } : { from: 'JavaScript', to: 'TypeScript' })
  const run = CampaignRun.fresh(r.root.session, ROOT, detect, r.host.settingsValue.campaignWorkers, deps, await r.files.list(ROOT))!
  run.record = { ...run.record, ...extra, stage: 'design', design: { approved: true, approvedAt: AT, network: extra.design?.network ?? 'allow-listed', file: null }, toolchain: toolchainReport() }
  run.plan = plan
  run.fold = initialFold(plan.units.map(u => u.id), AT)
  // R2-1: the approval lives in the session's own run records (as the host appends it on approval).
  r.host.face.append(r.root.session, 'plugin:aidlc/run', { id: run.id, kind: run.runKind(), state: 'running', phase: 'planning', goal: null, note: sealed(r, run.id, run.approvalNote()) })
  await run.open()
  await run.noteSession(r.root.id)
  // inventory() writes plan.json in production; a restart (CampaignRun.load) folds the ledger over it.
  await run.store.writeJson('plan.json', plan)
  r.campaigns.campaigns.set(r.root.id, run)
  r.goals.create(r.root, { objective: 'run', maxGoalRounds: 64 })
  return run
}

/**
 * Wait until no unit of the run is in flight and none waits for a backoff (the fakes answer in
 * microtasks; the suites' engine timer fires on the next turn), or every unit settled.
 */
export async function drain(run: CampaignRun, rounds = 400): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await settle(2)
    const running = (run as unknown as { running: Map<string, unknown> }).running.size
    if (running === 0 && (run.deferred === 0 || run.allSettled() || !run.isClaiming)) break
  }
  await run.flushed()
}

/**
 * The default answers. The engine measures equivalence itself (S1-2), so an honest verifier needs
 * nothing more than the default; kept for the suites that name it.
 */
export function honestResponder(_holder: { run: CampaignRun | null }): Responder {
  return (spec, n) => defaultResponder(spec, n)
}

export { CampaignGoal }
