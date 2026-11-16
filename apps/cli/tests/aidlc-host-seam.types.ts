// oxlint-disable @stylistic/max-len -- mirrored declarations and "mirror of" lines copy their source verbatim (seam-mirror.test.ts)
/**
 * Type-only seam check between the AIDLC integration and the Cortex host services it uses.
 *
 * `integrations/aidlc` is built outside the pnpm workspace, so its host code reaches every Cortex
 * service through `ctx: Any` or through small structural interfaces of its own (`SessionLike`,
 * `AgentLike`, `SessionControllerLike`, `LoopGoals`, `GoalsPort`, `SubagentsPort`, `SandboxPort`,
 * `SandboxPolicyPort`). Nothing in the integration's own build compares those with the real
 * services, so a renamed method or field in a Cortex package would be found only in a live run.
 *
 * This file is part of the host type check (`tsconfig.host.json` includes `apps/cli/tests`). It has
 * no run-time code and no test: every line below the mirror is a type that fails to compile when a
 * real service stops fitting the shape the integration relies on. When one fails, change the
 * integration's interface and its call sites together with the Cortex change (and the mirror with
 * them), never this file alone.
 *
 * Three kinds of checks:
 * - `Fits<Real, Like>`: the real service (or value) is assignable to the integration's interface;
 * - `Fits<Real, Loose<Like>>`: the same with method parameters left open (see `Loose`);
 * - `Accepts<Sent, Real>`: every key the integration sends in a request object exists on the real
 *   request type (the integration builds these objects itself, so a renamed key would be dropped
 *   silently).
 */
import type { Context, Events } from '@cortex/cordis'
import type {} from '@cortex/agent'
import type {} from '@cortex/api-session-controller'
import type {} from '@cortex/commands'
import type {} from '@cortex/experimental-aidlc'
import type {} from '@cortex/goal'
import type {} from '@cortex/llm'
import type {} from '@cortex/sandbox'
import type {} from '@cortex/session-projection'
import type {} from '@cortex/settings'
import type {} from '@cortex/subagent'
import type {} from '@cortex/subprocess'
import type {} from '@cortex/system-prompt'
import type {} from '@cortex/tools'
import type {} from '@cortex/user-questions'
import type {} from '@cortex/working-directory'
import type { SessionEvent, SurfaceIntent } from '@cortex/session/types'

/*
 * ---- Mirror ------------------------------------------------------------------------------------
 * The integration's own interfaces, copied word for word from the files named on each "mirror of"
 * line. They are copied, not imported: `integrations/aidlc` is not a project of the host type check,
 * and a composite project may not import a source file from outside its file list. The copies are
 * kept equal to the sources by a test (`aidlc-rig/test/h1.test.mjs`, "the host seam mirror"):
 * change an interface in the integration and this block together.
 */
// mirror of integrations/aidlc/src/host/internal.ts: Any, SessionLike, AgentLike, EventLike
/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
type Any = any
interface SessionLike {
  readonly id: string
  readonly header: { id?: string; parentSession?: string; origin?: string; createdAt?: number | string; isSeeded?: boolean; [key: string]: unknown }
  readonly seq?: number
}
interface AgentLike {
  readonly id: string
  readonly session: SessionLike
  readonly ctx: Any
  inject(message: unknown): void
  steer(message: unknown): void
}
interface EventLike { type: string; data?: unknown; time?: number; ignorable?: boolean; seq?: number }

// mirror of integrations/aidlc/src/host/open.ts: SessionRowLike, SessionControllerLike
interface SessionRowLike { sessionId: string; updatedAt: number; origin?: string; parentSessionId?: string; agentAvailable?: boolean }
interface SessionControllerLike {
  list(request: Record<string, never>, signal?: AbortSignal): Promise<{ items: readonly SessionRowLike[] }>
  inspect(sessionId: string, signal?: AbortSignal): Promise<{ meta?: { origin?: string; parentSession?: string } | undefined; events: readonly unknown[] }>
  resolveAgent(sessionId: string): Promise<{ agent: unknown } | { error: { message?: string } }>
}

// mirror of integrations/aidlc/src/host/loop/ports.ts: GoalPhase, GoalBlock, GoalRefLike, GoalViewLike, LoopGoals
type GoalPhase = 'active' | 'paused' | 'blocked' | 'complete'
interface GoalBlock { readonly code: string; readonly message: string }
interface GoalRefLike { readonly id: string; readonly revision: number }
interface GoalViewLike extends GoalRefLike {
  readonly objective: string
  readonly phase: GoalPhase
  readonly blockedReason?: GoalBlock
  readonly maxGoalRounds: number
  readonly roundsStarted: number
  readonly activation: 'armed' | 'disarmed'
}
interface LoopGoals {
  get(agent: AgentLike): GoalViewLike | undefined
  create(agent: AgentLike, request: { objective: string; maxGoalRounds?: number }): GoalViewLike
  edit(agent: AgentLike, ref: GoalRefLike, request: { maxGoalRounds?: number }): GoalViewLike
  pause(agent: AgentLike, ref: GoalRefLike): GoalViewLike
  resume(agent: AgentLike, ref: GoalRefLike): GoalViewLike
  block(agent: AgentLike, ref: GoalRefLike, reason: GoalBlock): GoalViewLike
  complete(agent: AgentLike, ref: GoalRefLike): GoalViewLike
}

// mirror of integrations/aidlc/src/host/campaign/ports.ts: GoalsPort, TextBlock, ActivationResultLike, ActivationLike, ActivationSpecLike, SubagentsPort, SandboxMode, PolicyLike, RunnerFailureRuleLike, ConfinedLike, SandboxPort, SandboxPolicyPort
interface GoalsPort {
  get(agent: AgentLike): GoalViewLike | undefined
  create(agent: AgentLike, request: { objective: string; maxGoalRounds?: number }): GoalViewLike
  edit(agent: AgentLike, ref: GoalRefLike, request: { maxGoalRounds?: number }): GoalViewLike
  pause(agent: AgentLike, ref: GoalRefLike): GoalViewLike
  resume(agent: AgentLike, ref: GoalRefLike): GoalViewLike
  block(agent: AgentLike, ref: GoalRefLike, reason: GoalBlock): GoalViewLike
}
interface TextBlock { type: 'text'; text: string }
interface ActivationResultLike {
  readonly output: readonly unknown[]
  readonly structured?: unknown
  readonly diagnostic?: string
  readonly stopReason: string
}
interface ActivationLike {
  readonly childId: string
  readonly result: Promise<ActivationResultLike>
  dispose(): Promise<void>
}
interface ActivationSpecLike {
  provider: string
  label: string
  delivery: 'caller'
  signal: AbortSignal
  request: {
    parent: AgentLike
    prompt: TextBlock[]
    persona?: string
    toolFilter?: { allow?: string[]; deny?: string[] }
    outputSchema?: Record<string, unknown>
    maxDepth?: number
    agentOptions?: Record<string, unknown>
  }
}
interface SubagentsPort {
  startActivation(spec: ActivationSpecLike): Promise<ActivationLike>
  drainChildren(parent: AgentLike, childIds: readonly string[]): Promise<void>
}
type SandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access'
interface PolicyLike {
  mode: SandboxMode
  workspaceRoot: string
  additionalWritableRoots?: readonly string[]
  sessionId?: string
  /** Absolute paths that stay read-only for this call (`SandboxExecutionPolicy.readOnlyPaths`, B06). */
  readOnlyPaths?: readonly string[]
}
interface RunnerFailureRuleLike {
  allowedExitCodes?: readonly number[]
  fatalSignatures: readonly string[]
  informationalLines?: readonly string[]
}
interface ConfinedLike {
  argv: string[]
  enforcement?: 'full' | 'partial'
  denialSignatures?: readonly string[]
  runnerFailureRules?: readonly RunnerFailureRuleLike[]
}
interface SandboxPort { confine(argv: readonly string[], policy: PolicyLike, signal?: AbortSignal): Promise<ConfinedLike> }
interface SandboxPolicyPort { resolve(request: { session: SessionLike }): PolicyLike }
/* ---- End of the mirror ------------------------------------------------------------------------ */

/** `Real` is assignable to `Like`. */
type Fits<Real extends Like, Like> = Real
/** Every key of `Sent` is a key of `Real` (a key `Real` does not have is reported by name). */
type Accepts<Sent extends { [K in keyof Sent]: K extends keyof NonNullable<Real> ? unknown : never }, Real> = Sent
/**
 * `Like` with the parameters of every method left open: the real service must have each method and return what
 * `Like` promises. The integration passes real agents and sessions through its own loose types (`AgentLike`,
 * `SessionLike` carry a subset of the fields), so parameters are compared where it matters instead: the
 * agent and session lines of `InternalSeam` and the `Accepts` lines for the request objects it builds.
 */
type Loose<Like> = { [K in keyof Like]: Like[K] extends (...args: never[]) => infer R ? (...args: never[]) => R : Like[K] }
/** An object type without its index signatures (an interface never fits a type that has one). */
type Known<T> = { [K in keyof T as string extends K ? never : number extends K ? never : K]: T[K] }

type Agent = NonNullable<ReturnType<Context['agents']['get']>>
type Session = Agent['session']
type Goals = Context['goals']
type GoalView = NonNullable<ReturnType<Goals['get']>>
type Subagents = Context['subagents']
type ActivationSpec = Parameters<Subagents['startActivation']>[0]
type Activation = Awaited<ReturnType<Subagents['startActivation']>>
type Sandbox = Context['sandbox']
type ExecutionPolicy = Parameters<Sandbox['confine']>[1]
type Controller = Context['sessionController']

/** The services the integration injects or looks up by name (`src/host/index.ts` `inject`, `WAVE8_INJECT`, `loop/wire.ts`). */
export type ServiceNames = Fits<
  'sessionProjections' | 'systemPrompt' | 'subprocess' | 'workingDirectory' | 'connection' | 'agents' | 'aidlcRecords'
  | 'goals' | 'subagents' | 'sandbox' | 'sandboxPolicy' | 'sessionController' | 'llm' | 'commands' | 'settings',
  keyof Context
>

/**
 * The guard pipeline (`src/host/index.ts`: `ctx.on('tools/pre-execute', ...)`, `src/host/guards.ts`): the event,
 * the fields of the call the guards read, and the verdict they return. A renamed verdict key would turn every
 * denial into an allow.
 */
export type GuardEvent = Fits<'tools/pre-execute', keyof Events>
export type GuardSeam = [
  Accepts<{ name: unknown; arguments: unknown; agent: unknown; signal: unknown }, Parameters<Events['tools/pre-execute']>[0]>,
  Fits<Parameters<Events['tools/pre-execute']>[0]['name'], string>,
  Fits<{ kind: 'deny'; reason: string }, Awaited<ReturnType<Events['tools/pre-execute']>>>,
  Fits<{ kind: 'allow' }, Awaited<ReturnType<Events['tools/pre-execute']>>>,
]

type Records = Context['aidlcRecords']
/**
 * The record writer (`src/host/runtime.ts`: `ctx.aidlcRecords.append(session, type, data)`) and the five record
 * types the integration writes (`src/host/internal.ts`).
 */
export type RecordSeam = [
  Fits<Records, { append(session: never, type: never, data: never): unknown }>,
  Fits<[session: Session, type: never, data: never], Parameters<Records['append']>>,
  Fits<
    'plugin:aidlc/activate' | 'plugin:aidlc/run' | 'plugin:aidlc/agent' | 'plugin:aidlc/detect' | 'plugin:aidlc/tick',
    Parameters<Records['append']>[1]
  >,
]

/** The first argument of an event's listeners (the payload object of the agent and goal events). */
type Payload<K extends keyof Events> = Parameters<Events[K]>[0]

/**
 * The other events the plugin listens to, each with the payload keys its listener reads: `src/host/index.ts`
 * (`agent/created`, `agent/disposed`, `session/event`), `src/host/loop/wire.ts` (`session/event`,
 * `goal/activation-changed`, `agent/error`, `agent/turn-stopping`, `agent/status`, `agent/disposed`),
 * `src/host/agents/index.ts` (`session/event`, `agent/inbox/inserted`, `agent/disposed`) and
 * `src/host/campaign/index.ts` (`session/event`, `agent/disposed`). A renamed event would never fire, and a
 * renamed payload key would read undefined, both without an error at run time.
 */
export type EventSeam = [
  Fits<
    'agent/created' | 'agent/disposed' | 'session/event' | 'goal/activation-changed' | 'agent/error'
    | 'agent/turn-stopping' | 'agent/status' | 'agent/inbox/inserted',
    keyof Events
  >,
  Accepts<{ agent: unknown; source: unknown }, Payload<'agent/created'>>,
  Fits<Payload<'agent/created'>['agent'], Omit<AgentLike, 'session'>>,
  Accepts<{ agent: unknown }, Payload<'agent/disposed'>>,
  // `session/event` listeners take (session, event), not a payload object
  Fits<Pick<Parameters<Events['session/event']>[0], 'id'>, Pick<SessionLike, 'id'>>,
  Fits<Parameters<Events['session/event']>[1], EventLike>,
  Accepts<{ sessionId: unknown; goal: unknown }, Payload<'goal/activation-changed'>>,
  Fits<Payload<'goal/activation-changed'>['sessionId'], string>,
  Accepts<{ activation: unknown }, Payload<'goal/activation-changed'>['goal']>,
  Fits<NonNullable<Payload<'goal/activation-changed'>['goal']>['activation'], GoalViewLike['activation']>,
  Accepts<{ agent: unknown; error: unknown }, Payload<'agent/error'>>,
  Accepts<{ agent: unknown; turn: unknown; signal: unknown }, Payload<'agent/turn-stopping'>>,
  Fits<Payload<'agent/turn-stopping'>['turn'], number>,
  Fits<Payload<'agent/turn-stopping'>['signal'], AbortSignal>,
  Accepts<{ agent: unknown; status: unknown }, Payload<'agent/status'>>,
  // the loop acts on the status value 'idle'
  Fits<'idle', Payload<'agent/status'>['status']>,
  Accepts<{ agent: unknown; message: unknown }, Payload<'agent/inbox/inserted'>>,
]

/** `src/host/internal.ts`. */
export type InternalSeam = [
  Fits<Pick<Session, 'id'>, Pick<SessionLike, 'id'>>,
  Fits<Session['header'], Known<SessionLike['header']>>,
  // every header field of SessionLike is optional, so the line above passes when one is gone: name the three the
  // child test and the fork rules read (`runtime.ts` isChild, `loop/loop.ts`, `campaign/host.ts`) and the one value
  Accepts<{ parentSession: unknown; origin: unknown; isSeeded: unknown }, Session['header']>,
  Fits<'subagent', NonNullable<Session['header']['origin']>>,
  Fits<Session['header']['isSeeded'], boolean>,
  Fits<Agent, Omit<AgentLike, 'session'>>,
  Fits<SessionEvent, EventLike>,
]

type Tools = Agent['ctx']['tools']
/**
 * What the integration reads from or calls on a live agent past `AgentLike`: `runtime.ts` `writeNotice`
 * (`agent.status === 'idle'`, then `session.append('user/message', message, { surfaceOp: 'append' })`) and
 * its tool set (`agent.ctx.tools.register(tool)`), `campaign/index.ts` `roleToolExists`
 * (`agent.ctx.tools.get(name, agent)`) and `loop/wire.ts` (`agent.model.current()` giving provider and model).
 */
export type AgentSeam = [
  Fits<'idle', Agent['status']>,
  Fits<Session, { append(type: never, data: never, intent: never): unknown }>,
  Fits<'user/message', Parameters<Session['append']>[0]>,
  Accepts<{ surfaceOp: unknown }, SurfaceIntent<'user/message'>>,
  Fits<'append', SurfaceIntent<'user/message'>['surfaceOp']>,
  Fits<Tools, { register(definition: never): () => void }>,
  Fits<Tools, { get(name: string, scope?: never): unknown }>,
  Fits<Agent, NonNullable<Parameters<Tools['get']>[1]>>,
  Fits<Agent, { readonly model: { current(): unknown } }>,
  Fits<NonNullable<ReturnType<Agent['model']['current']>>, { provider: string; model: string }>,
]

/** `src/host/open.ts`: the Session Controller methods the opener calls at host start. */
export type OpenSeam = [
  Fits<Controller, SessionControllerLike>,
  Fits<Awaited<ReturnType<Controller['list']>>['items'][number], SessionRowLike>,
  // the optional row keys and the `inspect().meta` keys pass the lines above when renamed: name them
  Accepts<
    { sessionId: unknown; updatedAt: unknown; origin: unknown; parentSessionId: unknown; agentAvailable: unknown },
    Awaited<ReturnType<Controller['list']>>['items'][number]
  >,
  Fits<'subagent', NonNullable<Awaited<ReturnType<Controller['list']>>['items'][number]['origin']>>,
  Accepts<{ origin: unknown; parentSession: unknown }, Awaited<ReturnType<Controller['inspect']>>['meta']>,
]

/** `src/host/loop/ports.ts` and `src/host/campaign/ports.ts`: the goal service. */
export type GoalSeam = [
  Fits<Goals, Loose<LoopGoals>>,
  Fits<Goals, Loose<GoalsPort>>,
  Fits<GoalView, GoalViewLike>,
  Accepts<{ objective: string; maxGoalRounds?: number }, Parameters<Goals['create']>[1]>,
  Accepts<{ maxGoalRounds?: number }, Parameters<Goals['edit']>[2]>,
  Accepts<{ code: string; message: string }, Parameters<Goals['block']>[2]>,
]

/** `src/host/campaign/ports.ts`: subagent activations. */
export type SubagentSeam = [
  Fits<Subagents, Loose<SubagentsPort>>,
  Fits<Activation, ActivationLike>,
  Fits<Awaited<Activation['result']>, ActivationResultLike>,
  Accepts<ActivationSpecLike, ActivationSpec>,
  Accepts<ActivationSpecLike['request'], ActivationSpec['request']>,
]

/** `src/host/campaign/ports.ts`: the sandbox and its policy. */
export type SandboxSeam = [
  Fits<Sandbox, SandboxPort>,
  Fits<Awaited<ReturnType<Sandbox['confine']>>, ConfinedLike>,
  Accepts<PolicyLike, ExecutionPolicy>,
  Fits<Context['sandboxPolicy'], Loose<SandboxPolicyPort>>,
  Accepts<{ session: unknown }, Parameters<Context['sandboxPolicy']['resolve']>[0]>,
  Fits<ReturnType<Context['sandboxPolicy']['resolve']>, PolicyLike>,
]

/**
 * Services the integration calls with no interface of its own. The shapes are the call sites:
 * `runtime.ts` (`sessionProjections.register`, `connection.fetch.register`), `loop/wire.ts`
 * (`agents.withoutInitiator`, `llm.stream`, the agent inbox) and `agents/steer.ts` (the inbox).
 */
export type LooseSeam = [
  Fits<Context['sessionProjections'], { register(definition: never): unknown }>,
  Accepts<{ path: string; methods: string[]; requestBody: string; fetch: unknown }, Parameters<Context['connection']['fetch']['register']>[0]>,
  Fits<Context['agents'], { get(id: string): unknown; withoutInitiator(work: () => unknown): unknown }>,
  Fits<Context['llm'], { stream(options: never): AsyncIterable<unknown> }>,
  Accepts<{ provider: string; model: string; system: string; maxTokens: number; sessionId: string; messages: unknown[]; signal: AbortSignal }, Parameters<Context['llm']['stream']>[0]>,
  Fits<Agent['inbox'], { readonly nextTurn: readonly unknown[]; readonly nextStep: readonly unknown[]; remove(id: never): boolean; replace(id: never, message: never): boolean }>,
]

type Projections = Context['sessionProjections']
/** What an awaited `sessionProjections.register(definition)` gives (`src/host/registries.ts` `ProjectionHandleLike`). */
type ProjectionHandle = Awaited<ReturnType<Projections['register']>>
type Subprocess = Context['subprocess']
type Commands = Context['commands']
type CommandDefinition = Parameters<Commands['register']>[0]

/**
 * More services called with no interface of the integration's own. The shapes are the call sites:
 * `index.ts` and `runtime.ts` (`agents.list`, `workingDirectory.get`, `commands.register`,
 * `systemPrompt.section`, `settings.configure`), `loop/wire.ts` (`sessionProjections.snapshot`,
 * `sessionController.prompt`), `repository-hold.ts` (`sandbox.guardRepositoryMetadata(policy, signal,
 * repositoryRoot)`), `projections.ts` and `agents/index.ts` (the projection handle) and `kit/spawn.ts`
 * with `campaign/spawn.ts` (`subprocess.resolveExecutable`, `subprocess.spawn` and its handle).
 */
export type CallSeam = [
  // agents.list(): every live agent, read as AgentLike[]
  Fits<ReturnType<Context['agents']['list']>[number], Omit<AgentLike, 'session'>>,
  // workingDirectory.get(session): the session's folder as text
  Fits<Context['workingDirectory'], { get(session: never): string | null | undefined }>,
  // sessionProjections.snapshot(session, [key]).values[key]
  Fits<Projections, { snapshot(session: never, keys: never): { readonly values: Readonly<Record<string, unknown>> } }>,
  // the two keys the loop reads this way (`conversationContinuation`, `userQuestions`) are registered projection keys
  Fits<readonly ['conversationContinuation', 'userQuestions'], NonNullable<Parameters<Projections['snapshot']>[1]>>,
  // the projection handle: stateOf(session), readerFor(session)(), dispose()
  Fits<ProjectionHandle, { stateOf(session: never): unknown; readerFor(session: never): () => unknown; dispose(): Promise<void> }>,
  // sandbox.guardRepositoryMetadata(policy, signal, repositoryRoot): three positional arguments, in this order
  Fits<Sandbox, { guardRepositoryMetadata(policy: never, signal?: AbortSignal, repositoryRoot?: string): Promise<string> }>,
  Accepts<PolicyLike, Parameters<Sandbox['guardRepositoryMetadata']>[0]>,
  Fits<[policy: never, signal: AbortSignal, repositoryRoot: string], Parameters<Sandbox['guardRepositoryMetadata']>>,
  // sessionController.prompt({ requestId, sessionId, mode: 'queue', content: [] }, signal): the empty continuation
  Accepts<{ requestId: string; sessionId: string; mode: 'queue'; content: [] }, Parameters<Controller['prompt']>[0]>,
  Fits<'queue', Parameters<Controller['prompt']>[0]['mode']>,
  Fits<[], Parameters<Controller['prompt']>[0]['content']>,
  Fits<AbortSignal, Parameters<Controller['prompt']>[1]>,
  // systemPrompt.section({ name, order, interpolate, text }): returns its disposer
  Fits<Context['systemPrompt'], { section(section: never): () => void }>,
  Accepts<{ name: string; order: number; interpolate: boolean; text: unknown }, Parameters<Context['systemPrompt']['section']>[0]>,
  // commands.register({ definitionId, name, description, input: { hint }, handler({ agent, rawInput }) })
  Fits<Commands, { register(definition: never): () => void }>,
  Accepts<{ definitionId: unknown; name: string; description: string; input: unknown; handler: unknown }, CommandDefinition>,
  Accepts<{ hint: unknown }, CommandDefinition['input']>,
  Accepts<{ agent: unknown; rawInput: unknown }, Parameters<CommandDefinition['handler']>[0]>,
  Fits<Parameters<CommandDefinition['handler']>[0]['rawInput'], string>,
  // settings.configure({ auto: false }, fiber)
  Fits<Context['settings'], { configure(options: never, fiber: never): unknown }>,
  Accepts<{ auto: boolean }, Parameters<Context['settings']['configure']>[0]>,
  // subprocess.resolveExecutable(program, env, signal) and subprocess.spawn({ argv, cwd, signal, graceMs, env, stdio })
  Fits<Subprocess, { resolveExecutable(command: string, env?: Readonly<Record<string, string>>, signal?: AbortSignal): Promise<string> }>,
  Fits<Subprocess, { spawn(spec: never): unknown }>,
  Accepts<{ argv: string[]; cwd: unknown; signal: unknown; graceMs: number; env: unknown; stdio: unknown }, Parameters<Subprocess['spawn']>[0]>,
  Accepts<{ stdin: unknown; stdout: unknown; stderr: unknown }, Parameters<Subprocess['spawn']>[0]['stdio']>,
  // the spawn handle as `kit/spawn.ts` SubprocessHandle reads it: done (exitCode, signal), collected readers, terminate
  Fits<Awaited<ReturnType<Subprocess['spawn']>['done']>, { exitCode: number | null; signal?: string | null }>,
  Accepts<{ done: unknown; collected: unknown; terminate: unknown }, ReturnType<Subprocess['spawn']>>,
]
