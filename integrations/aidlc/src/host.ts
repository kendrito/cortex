/**
 * Host half of the AIDLC integration. Off until the person switches it on from its card on
 * the Plugins page; then a session chosen before its first message runs under the AIDLC
 * lifecycle of an installed kit:
 *
 * - `/aidlc on|off|status|init` and an `aidlc` session projection folded from those commands,
 *   so on/off is fixed once the first turn starts and survives resume and fork;
 * - a lifecycle prompt section plus the kit's live `resume --brief` as model context;
 * - `aidlc_status`, `aidlc_check` and `aidlc_resume` tools on the session's agent;
 * - prompt and reply logging into the workspace's prompt log;
 * - the kit's approval and push guards before shell and file-writing tools, and its stop
 *   guard at the end of a turn. A kit that is missing or crashes fails open with a warning.
 *
 * The kit always runs from its configured install, never from the copy `init` writes into
 * the repository, with an isolated Python, a scrubbed environment and no network commands.
 */
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineTool } from '@cortex/tools'
import { createUserMessage } from '@cortex/llm'
import z from '@cortex/schemastery'
import type { AidlcState, GuardPayload, RunOutcome, Settings } from './core.js'
import {
  GUIDANCE, INITIAL, INIT_EXTRAS, MODES, PROFILES, assertAllowed, briefContext, fold, guardsFor, initArgs, isInstalled,
  kitArgv, kitEnv, locateKit, mapToolCall, parseDryRun, projectRoot, readSettings, readState, stopBlockOf, textOf, verdictOf, view,
} from './core.js'

export const name = 'aidlc'
export const inject = ['sessionProjections', 'systemPrompt', 'subprocess', 'workingDirectory', 'connection']

/**
 * Where a kit is found with no kit folder set: an `aidlc` clone beside the Cortex checkout
 * (this file runs from `<cortex>/integrations/aidlc/lib`), inside the Cortex home, or in
 * the user's home folder. Each must hold `aidlc/cli` to be used.
 */
export function kitCandidates(env: Record<string, string | undefined> = process.env): string[] {
  const cortexRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
  const home = (env.CORTEX_HOME ?? '').trim()
  return [
    join(dirname(cortexRoot), 'aidlc'),
    ...(home === '' ? [] : [join(home, 'aidlc')]),
    join(homedir(), 'aidlc'),
  ]
}

/** The projection key both halves read. */
export const PROJECTION_KEY = 'aidlc'
export const API = '/api/aidlc'

export interface Config {
  enabled: boolean
  kitPath: string
  python: string
  profile: string
  mode: string
}

/** Every field is volatile: the Plugins card edits them live, without a remount. */
export const Config = z.object({
  enabled: z.boolean().default(false).description('Offer the AIDLC toggle on new sessions.').volatile(),
  kitPath: z.string().default('').description('Folder of an installed AIDLC kit (holds aidlc/cli). Empty finds it automatically.').volatile(),
  python: z.string().default('python').description('Python 3.11 or newer used to run the kit.').volatile(),
  profile: z.union([...PROFILES]).default('minimal').description('Profile a first install uses.').volatile(),
  mode: z.union([...MODES]).default('governance').description('Adoption mode a first install uses.').volatile(),
})

// Loose views of the Cortex services this plugin uses; the full types live in the Cortex tree.
/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any
interface Session { id: string; header: { id?: string; parentSession?: string }; append?: unknown }
interface Agent { id: string; session: Session; ctx: Any; inject(message: unknown): void; steer(message: unknown): void }

const GUARD_TIMEOUT_MS = 30_000
const READ_TIMEOUT_MS = 60_000
const CHECK_TIMEOUT_MS = 300_000
const INIT_TIMEOUT_MS = 180_000
const LOG_TIMEOUT_MS = 20_000

/** In-memory, per-session facts that are not worth a log record. */
interface Live {
  brief?: string
  briefTurn?: number
  lastReply?: string
  warning?: string
  warned: Set<string>
  queue: Promise<unknown>
  stopBlocked: number
}

export function apply(ctx: Any, config: Config): void {
  const settings = (): Settings => readSettings(config as unknown as Record<string, unknown>)
  const live = new Map<string, Live>()
  const liveOf = (session: Session): Live => {
    let entry = live.get(session.id)
    if (entry === undefined) { entry = { warned: new Set(), queue: Promise.resolve(), stopBlocked: -1 }; live.set(session.id, entry) }
    return entry
  }

  // ---- reading session state -------------------------------------------------------------

  const stateOf = (session: Session): AidlcState => readState(ctx.sessionProjections.stateOf(session, PROJECTION_KEY) ?? INITIAL)
  /** Has the session's first turn started? From then on, on/off is fixed. */
  const hasStarted = (session: Session): boolean => {
    const boundary = ctx.sessionProjections.stateOf(session, 'turnBoundary') as { openTurnStartSeq: unknown; lastTurn: number } | undefined
    if (boundary !== undefined) return boundary.openTurnStartSeq !== null || boundary.lastTurn > 0
    return stateOf(session).started
  }
  const isActive = (session: Session | undefined): boolean => session !== undefined && settings().enabled && stateOf(session).active
  const workspaceOf = (session: Session): string => ctx.workingDirectory.get(session)
  /** The AIDLC project a running session works in, even from a subfolder of it. */
  const rootOf = (session: Session): string => projectRoot(workspaceOf(session))
  const agentOf = (id: string): Agent | undefined => ctx.get('agents')?.get(id)
  /** The session whose lifecycle governs this one: itself, or the AIDLC session that delegated it. */
  const governing = (session: Session): Session | undefined => {
    let current: Session | undefined = session
    for (let depth = 0; current !== undefined && depth < 8; depth++) {
      if (isActive(current)) return current
      const parent: string | undefined = current.header.parentSession
      current = parent === undefined ? undefined : agentOf(parent)?.session
    }
    return undefined
  }

  // ---- running the kit -------------------------------------------------------------------

  async function runKit(args: string[], options: { workspace: string; stdin?: string; timeoutMs: number; signal?: AbortSignal }): Promise<RunOutcome> {
    assertAllowed(args)
    const current = settings()
    const kit = locateKit(current, process.env, options.workspace, kitCandidates())
    if (!kit.ok) return { code: null, stdout: '', stderr: '', error: kit.reason }
    const deadline = new AbortController()
    const timer = setTimeout(() => deadline.abort(new Error('timeout')), options.timeoutMs)
    const signal = options.signal === undefined ? deadline.signal : AbortSignal.any([options.signal, deadline.signal])
    let program = current.python
    try {
      if (typeof ctx.subprocess.resolveExecutable === 'function') program = await ctx.subprocess.resolveExecutable(current.python, undefined, signal)
    } catch (error) {
      clearTimeout(timer)
      return { code: null, stdout: '', stderr: '', error: `Python was not found (${current.python}): ${String(error)}` }
    }
    let handle: Any
    try {
      handle = ctx.subprocess.spawn({
        argv: kitArgv(program, kit.cli, options.workspace, args),
        cwd: options.workspace,
        env: kitEnv(options.workspace),
        signal,
        graceMs: 2_000,
        stdio: {
          stdin: options.stdin === undefined ? 'ignore' : { data: options.stdin },
          stdout: { maxBytes: 1 << 20 },
          stderr: { maxBytes: 1 << 18 },
        },
      })
    } catch (error) {
      clearTimeout(timer)
      return { code: null, stdout: '', stderr: '', error: `could not start the kit: ${String(error)}` }
    }
    try {
      const outcome = await handle.done as { exitCode: number | null; signal: string | null }
      const stdout = handle.collected?.stdout?.readFrom(0).text ?? ''
      const stderr = handle.collected?.stderr?.readFrom(0).text ?? ''
      if (deadline.signal.aborted) return { code: null, stdout, stderr, error: `timed out after ${Math.round(options.timeoutMs / 1000)} s` }
      if (signal.aborted) return { code: null, stdout, stderr, error: 'cancelled' }
      return { code: outcome.exitCode, stdout, stderr }
    } catch (error) {
      return { code: null, stdout: '', stderr: '', error: String(error) }
    } finally {
      clearTimeout(timer)
      try { handle.terminate(); await handle.waitForExit() } catch { /* already gone */ }
    }
  }

  /** Says once per session and kind that the kit could not judge, in the log and to the agent. */
  function warn(agent: Agent | undefined, session: Session, key: string, message: string): void {
    const entry = liveOf(session)
    entry.warning = message
    ctx.logger?.warn?.(`aidlc: ${message}`)
    if (entry.warned.has(key)) return
    entry.warned.add(key)
    try {
      agent?.inject(createUserMessage({
        content: [{ type: 'text', text: `AIDLC warning: ${message}` }],
        source: { kind: 'aidlc', form: 'notice', summary: `AIDLC warning: ${message}` } as Any,
      }))
    } catch (error) { ctx.logger?.warn?.(`aidlc: could not post the warning: ${String(error)}`) }
  }

  async function refreshBrief(session: Session, turn?: number): Promise<void> {
    const entry = liveOf(session)
    const outcome = await runKit(['resume', '--brief'], { workspace: rootOf(session), timeoutMs: READ_TIMEOUT_MS })
    if (outcome.code === 0) { entry.brief = outcome.stdout; if (turn !== undefined) entry.briefTurn = turn }
  }

  /** Runs prompt-log writes one at a time per session, so a reply pairs with its own prompt. */
  function enqueueLog(session: Session, action: 'prompt' | 'response', payload: Record<string, unknown>): void {
    const entry = liveOf(session)
    const workspace = rootOf(session)
    entry.queue = entry.queue.then(async () => {
      const outcome = await runKit(['log', action], { workspace, stdin: JSON.stringify(payload), timeoutMs: LOG_TIMEOUT_MS })
      if (outcome.code !== 0) ctx.logger?.warn?.(`aidlc: log ${action} failed: ${outcome.error ?? outcome.stderr.trim()}`)
    }).catch(() => undefined)
  }

  // ---- projection, prompt, settings presentation ----------------------------------------

  ctx.sessionProjections.register({
    key: PROJECTION_KEY,
    stateSchema: { parse: (value: unknown) => readState(value) },
    init: () => INITIAL,
    apply: (state: AidlcState, event: { type: string; data?: unknown }) => fold(state, event),
    wire: { viewSchema: { parse: (value: unknown) => value }, view: (state: AidlcState) => view(state) },
    stateVersion: 1,
  })

  ctx.systemPrompt.section({
    name: 'aidlc:lifecycle',
    // Just after plan mode's policy (500).
    order: 520,
    text: (context: { agent?: Agent }) => isActive(context.agent?.session) ? GUIDANCE : '',
  })
  if (typeof ctx.systemPrompt.context === 'function') {
    ctx.systemPrompt.context({
      name: 'aidlc:resume',
      order: 130,
      interpolate: false,
      text: (context: { agent?: Agent }) => {
        const session = context.agent?.session
        return session !== undefined && isActive(session) ? briefContext(live.get(session.id)?.brief) : ''
      },
    })
  }

  // The card on the Plugins page is this plugin's own settings page; skip the generated one.
  ctx.inject(['settings'], (child: Any) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })

  // ---- agent tools -----------------------------------------------------------------------

  function registerTools(agent: Agent): () => void {
    const read = (args: string[], timeoutMs: number) => async (_input: unknown, exec: { signal?: AbortSignal }): Promise<string> => {
      if (!isActive(agent.session)) throw new Error('AIDLC is not active in this session.')
      const outcome = await runKit(args, { workspace: rootOf(agent.session), timeoutMs, ...exec?.signal ? { signal: exec.signal } : {} })
      if (outcome.code === null) throw new Error(`The AIDLC kit did not run: ${outcome.error ?? 'unknown error'}`)
      const body = outcome.stdout.trim()
      if (outcome.code !== 0 && body === '') throw new Error(`aidlc ${args[0]} failed (exit ${outcome.code}): ${outcome.stderr.trim().slice(-800)}`)
      return outcome.code === 0 ? body : `${body}\n(exit ${outcome.code})`
    }
    const text = { schema: { type: 'string' as const }, render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }] }
    const disposers = [
      agent.ctx.tools.register(defineTool({
        name: 'aidlc_status',
        description: 'AIDLC dashboard for this workspace as JSON: profile, gate states, active tasks, plans and runs.',
        parameters: {},
        output: text,
        execute: read(['status', '--format', 'json'], READ_TIMEOUT_MS),
        presentCall: () => ({ card: 'generic', title: 'AIDLC status', kind: 'read' }),
      } as Any)),
      agent.ctx.tools.register(defineTool({
        name: 'aidlc_resume',
        description: 'Where the AIDLC work stands as JSON: in-flight tasks and what blocks them, last reviews, uncommitted lifecycle files and the next commands.',
        parameters: {},
        output: text,
        execute: read(['resume', '--json'], READ_TIMEOUT_MS),
        presentCall: () => ({ card: 'generic', title: 'AIDLC resume', kind: 'read' }),
      } as Any)),
      agent.ctx.tools.register(defineTool({
        name: 'aidlc_check',
        description: 'Run the enabled AIDLC gates against the workspace and return the results as JSON. Can take a while.',
        parameters: {
          gate: { type: 'string', description: 'Run only this gate, e.g. intake, design, planning, implementation, validation, integration, deployment or audit.' },
        },
        output: text,
        execute: async (input: { gate?: string }, exec: { signal?: AbortSignal }) => {
          const gate = typeof input?.gate === 'string' ? input.gate.trim() : ''
          if (gate !== '' && !/^[A-Za-z][A-Za-z-]{1,31}$/.test(gate)) throw new Error(`Not a gate name: ${gate}`)
          return read(['check', '--format', 'json', ...gate === '' ? [] : ['--gate', gate]], CHECK_TIMEOUT_MS)(input, exec)
        },
        presentCall: (input: { gate?: string }) => ({ card: 'generic', title: input?.gate ? `AIDLC check: ${input.gate}` : 'AIDLC check', kind: 'read' }),
      } as Any)),
    ]
    return () => { for (const dispose of disposers.reverse()) dispose() }
  }

  const attached = new Map<Agent, () => unknown>()
  function attach(agent: Agent): void {
    if (attached.has(agent) || agent.ctx?.tools === undefined) return
    try { attached.set(agent, ctx.effect(() => agent.ctx.effect(() => registerTools(agent)))) }
    catch (error) { ctx.logger?.warn?.(`aidlc: could not add the AIDLC tools: ${String(error)}`) }
  }
  function detach(agent: Agent): void {
    const dispose = attached.get(agent)
    if (dispose === undefined) return
    attached.delete(agent)
    void Promise.resolve(dispose()).catch(() => undefined)
  }
  ctx.on('agent/created', ({ agent }: { agent: Agent }) => {
    if (!isActive(agent.session)) return
    attach(agent)
    void refreshBrief(agent.session).catch(() => undefined)
  })
  ctx.on('agent/disposed', ({ agent }: { agent: Agent }) => { detach(agent); live.delete(agent.session.id) })

  // ---- the command -----------------------------------------------------------------------

  async function statusText(agent: Agent): Promise<string> {
    const current = settings()
    const session = agent.session
    const workspace = workspaceOf(session)
    const kit = locateKit(current, process.env, workspace, kitCandidates())
    const lines = [
      `AIDLC is ${current.enabled ? 'enabled' : 'switched off'} on the Plugins page; this session is ${isActive(session) ? 'running under AIDLC' : 'not using AIDLC'}.`,
      kit.ok ? `Kit: ${kit.root}` : `Kit: ${kit.reason}`,
      `Workspace: ${workspace} (${isInstalled(workspace) ? 'AIDLC installed' : 'AIDLC not installed'})`,
    ]
    const warning = live.get(session.id)?.warning
    if (warning !== undefined) lines.push(`Last warning: ${warning}`)
    return lines.join('\n')
  }

  /** Runs `init` with the configured profile and mode. Only ever called on the person's explicit request. */
  async function install(workspace: string): Promise<{ ok: true; files: number } | { ok: false; error: string }> {
    const outcome = await runKit(initArgs(settings(), workspace, false), { workspace, timeoutMs: INIT_TIMEOUT_MS })
    if (outcome.code !== 0) {
      const detail = outcome.error ?? (outcome.stderr.trim() || outcome.stdout.trim()).split(/\r?\n/).slice(-6).join('\n')
      return { ok: false, error: `aidlc init failed: ${detail}` }
    }
    const files = /installed (\d+) kit file/.exec(outcome.stdout)?.[1]
    return { ok: true, files: files === undefined ? 0 : Number(files) }
  }

  const fail = (text: string) => ({ kind: 'error' as const, text })
  const done = (text: string) => ({ kind: 'success' as const, text })

  ctx.inject(['commands'], (commandCtx: Any) => {
    commandCtx.commands.register({
      definitionId: '@cortex/aidlc',
      name: 'aidlc',
      description: 'Run this session under the AIDLC lifecycle',
      input: { hint: 'on|off|status|init' },
      handler: async ({ agent, rawInput }: { agent: Agent; rawInput: string }) => {
        const word = rawInput.trim().toLowerCase() || 'status'
        if (word === 'status') return done(await statusText(agent))
        if (!['on', 'off', 'init'].includes(word)) return fail('Usage: /aidlc on | off | status | init')
        const current = settings()
        if (!current.enabled) return fail('AIDLC is switched off. Turn it on from its card on the Plugins page first.')
        const session = agent.session
        if (hasStarted(session)) return fail('AIDLC can only be switched on or off before the first message of a session.')
        if (word === 'off') {
          detach(agent)
          return done(stateOf(session).active ? 'AIDLC off for this session.' : 'AIDLC is already off for this session.')
        }
        const workspace = workspaceOf(session)
        const kit = locateKit(current, process.env, workspace, kitCandidates())
        if (!kit.ok) return fail(kit.reason)
        if (word === 'init') {
          if (isInstalled(workspace)) return done(`AIDLC is already installed in ${workspace}.`)
          const result = await install(workspace)
          return result.ok ? done(`AIDLC installed in ${workspace} (${result.files} kit files). Use /aidlc on to run this session under it.`) : fail(result.error)
        }
        if (!isInstalled(workspace)) {
          return fail('AIDLC is not installed in this workspace yet. Use the AIDLC chip in the composer to review and apply the install, or run /aidlc init.')
        }
        attach(agent)
        void refreshBrief(session).catch(() => undefined)
        return done('AIDLC on: this session runs under the AIDLC lifecycle.')
      },
    })
  })

  // ---- turn hooks: prompt log, brief refresh, stop guard ----------------------------------

  ctx.on('session/event', (session: Session, event: { type: string; data?: Any }) => {
    if (!isActive(session)) return
    if (event.type === 'user/message' && event.data?.source?.kind === 'user') {
      const prompt = textOf(event.data.content)
      if (prompt.trim() !== '') enqueueLog(session, 'prompt', { session_id: session.id, prompt, cwd: workspaceOf(session), hook_event_name: 'UserPromptSubmit' })
    } else if (event.type === 'assistant/message') {
      const reply = textOf(event.data?.message?.content)
      if (reply.trim() !== '') liveOf(session).lastReply = reply
    } else if (event.type === 'turn/end') {
      const entry = liveOf(session)
      const reply = entry.lastReply
      entry.lastReply = undefined
      if (reply !== undefined) enqueueLog(session, 'response', { session_id: session.id, last_assistant_message: reply, hook_event_name: 'Stop' })
      // The next turn's assembly reads the refreshed brief.
      entry.queue = entry.queue.then(() => refreshBrief(session)).catch(() => undefined)
    }
  })

  // A blocking stop guard steers the turn back open once; the second stop passes stop_hook_active.
  ctx.on('agent/turn-stopping', async ({ agent, turn, signal }: { agent: Agent; turn: number; signal: AbortSignal }) => {
    if (!isActive(agent.session)) return
    const entry = liveOf(agent.session)
    const payload = { session_id: agent.session.id, hook_event_name: 'Stop', stop_hook_active: entry.stopBlocked === turn }
    const outcome = await runKit(['review', 'stop-guard'], { workspace: rootOf(agent.session), stdin: JSON.stringify(payload), timeoutMs: GUARD_TIMEOUT_MS, signal })
    if (outcome.code !== 0) {
      // The stop guard answers on stdout with exit 0; any other exit means it could not judge.
      const verdict = verdictOf(outcome.code === 2 ? { ...outcome, code: 1 } : outcome, 'stop guard')
      if (!signal.aborted && verdict.kind === 'unavailable') warn(agent, agent.session, 'stop-guard', verdict.warning.replace('the call was allowed unchecked', 'the turn ended unchecked'))
      return
    }
    const reason = stopBlockOf(outcome)
    if (reason === undefined || entry.stopBlocked === turn) return
    entry.stopBlocked = turn
    agent.steer(createUserMessage({
      content: [{ type: 'text', text: reason }],
      source: { kind: 'aidlc', form: 'notice', summary: 'AIDLC kept this turn open: a hard gate lacks a passing review.' } as Any,
    }))
  })

  // ---- guards before tools ---------------------------------------------------------------

  ctx.on('tools/pre-execute', async (exec: { name: string; arguments: unknown; agent?: Agent; signal?: AbortSignal }, next: () => Promise<unknown>) => {
    const agent = exec.agent
    const session = agent === undefined ? undefined : governing(agent.session)
    if (agent === undefined || session === undefined) return next()
    // Paths resolve where the tool resolves them (the caller's own directory), and the kit
    // judges the AIDLC project that directory belongs to, falling back to the governing session's.
    const cwd = workspaceOf(agent.session)
    const payload: GuardPayload | undefined = mapToolCall(exec.name, exec.arguments, cwd)
    if (payload === undefined) return next()
    const callerRoot = projectRoot(cwd)
    const workspace = isInstalled(callerRoot) ? callerRoot : rootOf(session)
    const stdin = JSON.stringify({ session_id: session.id, cwd, hook_event_name: 'PreToolUse', ...payload })
    for (const which of guardsFor(payload)) {
      const outcome = await runKit(['review', which], { workspace, stdin, timeoutMs: GUARD_TIMEOUT_MS, ...exec.signal ? { signal: exec.signal } : {} })
      const verdict = verdictOf(outcome, which === 'guard' ? 'approval guard' : 'push guard')
      if (verdict.kind === 'deny') return { kind: 'deny', reason: verdict.reason }
      if (verdict.kind === 'unavailable' && exec.signal?.aborted !== true) warn(agent, session, which, verdict.warning)
    }
    return next()
  })

  // ---- HTTP routes for the composer and the Plugins card --------------------------------

  const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), {
    status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
  })
  /** The live session a request names; its workspace comes from the session, never the request. */
  const sessionFrom = (value: unknown): Agent | undefined => typeof value === 'string' && value !== '' ? agentOf(value) : undefined

  const stateBody = (agent: Agent) => {
    const current = settings()
    const workspace = workspaceOf(agent.session)
    const kit = locateKit(current, process.env, workspace, kitCandidates())
    const state = stateOf(agent.session)
    return {
      enabled: current.enabled, profile: current.profile, mode: current.mode,
      kit: kit.ok ? { ok: true } : { ok: false, reason: kit.reason },
      workspace, installed: isInstalled(workspace), active: isActive(agent.session), started: hasStarted(agent.session) || state.started,
      ...live.get(agent.session.id)?.warning === undefined ? {} : { warning: live.get(agent.session.id)?.warning },
    }
  }

  const routes: { path: string; methods: string[]; fetch: (request: Request) => Promise<Response> }[] = [
    {
      path: `${API}/state`, methods: ['GET'],
      fetch: async (request) => {
        const agent = sessionFrom(new URL(request.url).searchParams.get('session'))
        return agent === undefined ? json(404, { ok: false, error: 'No live session with that id.' }) : json(200, { ok: true, ...stateBody(agent) })
      },
    },
    {
      // What a first install would write, from the kit's own dry run. Writes nothing.
      path: `${API}/plan`, methods: ['GET'],
      fetch: async (request) => {
        const agent = sessionFrom(new URL(request.url).searchParams.get('session'))
        if (agent === undefined) return json(404, { ok: false, error: 'No live session with that id.' })
        const current = settings()
        if (!current.enabled) return json(409, { ok: false, error: 'AIDLC is switched off on the Plugins page.' })
        const workspace = workspaceOf(agent.session)
        if (isInstalled(workspace)) return json(200, { ok: true, installed: true, workspace })
        const outcome = await runKit(initArgs(current, workspace, true), { workspace, timeoutMs: READ_TIMEOUT_MS })
        if (outcome.code !== 0) return json(502, { ok: false, error: outcome.error ?? (outcome.stderr.trim() || `aidlc init --dry-run exited ${outcome.code}`) })
        return json(200, { ok: true, installed: false, workspace, profile: current.profile, mode: current.mode, plan: parseDryRun(outcome.stdout), extras: INIT_EXTRAS })
      },
    },
    {
      // Applies the install the person just reviewed and confirmed.
      path: `${API}/init`, methods: ['POST'],
      fetch: async (request) => {
        let body: { session?: unknown; confirm?: unknown } = {}
        try { body = await request.json() as typeof body } catch { /* empty body */ }
        if (body.confirm !== 'install') return json(400, { ok: false, error: 'An install must be confirmed with confirm: "install".' })
        const agent = sessionFrom(body.session)
        if (agent === undefined) return json(404, { ok: false, error: 'No live session with that id.' })
        if (!settings().enabled) return json(409, { ok: false, error: 'AIDLC is switched off on the Plugins page.' })
        if (hasStarted(agent.session)) return json(409, { ok: false, error: 'This session has already started.' })
        const workspace = workspaceOf(agent.session)
        if (isInstalled(workspace)) return json(200, { ok: true, installed: true, files: 0 })
        const result = await install(workspace)
        return result.ok ? json(200, { ok: true, installed: true, files: result.files }) : json(502, { ok: false, error: result.error })
      },
    },
    {
      // The Plugins card's kit check: does the configured kit run, and which version is it?
      path: `${API}/kit`, methods: ['GET'],
      fetch: async () => {
        const kit = locateKit(settings(), process.env, undefined, kitCandidates())
        if (!kit.ok) return json(200, { ok: false, reason: kit.reason })
        const outcome = await runKit(['--version'], { workspace: tmpdir(), timeoutMs: READ_TIMEOUT_MS })
        return outcome.code === 0
          ? json(200, { ok: true, root: kit.root, version: outcome.stdout.trim() })
          : json(200, { ok: false, root: kit.root, reason: outcome.error ?? (outcome.stderr.trim() || `exit ${outcome.code}`) })
      },
    },
  ]
  for (const route of routes) {
    ctx.effect(() => ctx.connection.fetch.register({ path: route.path, methods: route.methods, requestBody: 'buffered', fetch: route.fetch }), `aidlc ${route.path}`)
  }
}
