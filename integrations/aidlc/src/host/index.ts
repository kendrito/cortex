/**
 * The AIDLC host plugin (MASTER-PLAN A.3, A.8; package A10). AIDLC is core: on by default, it
 * starts by itself when a request needs a plan (the loop package decides) or with `/aidlc on`, and
 * the pane shows it. This entry wires the runtime to Cortex and hands the registries to the three
 * wave 8 entry modules by fixed path (E.5): `./loop/index.js` (A11), `./agents/index.js` (A12) and
 * `./campaign/index.js` (A13), each called as `apply(ctx, registries)`.
 *
 * The core needs only the services in `inject`. The three wave 8 entries run together inside one
 * child that also injects `goals`, `subagents`, `sandbox` and `sandboxPolicy`: that child starts
 * only when Cortex provides all four. A profile without one of them still gets the pane, the
 * guards and the core tools, but no run loop, no agent team, no campaign and no action route (a
 * POST then answers 503 `not-ready`, `GET /api/aidlc/state` says `entries: false`, and the log
 * names the missing services 10 s after the plugin applied).
 */

import { createUserMessage } from '@cortex/llm'
import z from '@cortex/schemastery'
import { defineTool } from '@cortex/tools'
import * as agentsEntry from './agents/index.js'
import * as campaignEntry from './campaign/index.js'
import { CommandRegistration, commandHint, runCommand } from './commands.js'
import type { AgentLike, Any, EventLike, SessionLike } from './internal.js'
import { WAVE8_INJECT } from './internal.js'
import * as loopEntry from './loop/index.js'
import { AidlcRuntime } from './runtime.js'
import type { EntryModule, RuntimeDeps } from './runtime.js'
import { AUTO_START, DEFAULT_FOR_NEW_REPOS, DEFAULT_SETTINGS, MODES, PROFILES, readSettings } from './settings.js'

export { AidlcRuntime } from './runtime.js'
export type { Registries } from './registries.js'
export type { AidlcHost } from './internal.js'
export { PROJECTION_KEY } from './projections.js'
export { API } from './runtime.js'

export const name = 'aidlc'
export const inject = ['sessionProjections', 'systemPrompt', 'subprocess', 'workingDirectory', 'connection', 'agents', 'aidlcRecords']
/** Services only the wave 8 entries need (MASTER-PLAN A.7); the list lives in internal.ts, where the entries can read it. */
export { WAVE8_INJECT } from './internal.js'

export interface Config {
  enabled: boolean
  autoStart: string
  autoResume: boolean
  campaignDetect: boolean
  campaignWorkers: number
  kitPath: string
  python: string
  profile: string
  mode: string
  maxRounds: number
  devScenarios: boolean
}

const d = DEFAULT_SETTINGS
/** Every field is volatile: the Plugins card edits them live, without a remount. */
export const Config = z.object({
  enabled: z.boolean().default(d.enabled).description('Run AIDLC in this Cortex: it starts by itself when a request needs a plan, or with /aidlc on.').volatile(),
  autoStart: z.union([...AUTO_START]).default(d.autoStart).description('auto: start when a request needs a plan or looks like a campaign; suggest: mention it once; off: only /aidlc on.').volatile(),
  autoResume: z.boolean().default(d.autoResume).description('Continue running AIDLC runs after a restart.').volatile(),
  campaignDetect: z.boolean().default(d.campaignDetect).description('Detect translation and refactor campaigns.').volatile(),
  campaignWorkers: z.natural().min(1).max(8).default(d.campaignWorkers).description('Parallel unit workers of a campaign (1 to 8).').volatile(),
  kitPath: z.string().default(d.kitPath).description('Folder of an AIDLC kit to use instead of the bundled one (holds aidlc/cli). Empty uses the bundled kit.').volatile(),
  python: z.string().default(d.python).description('Python 3.11 or newer used to run the kit.').volatile(),
  profile: z.union([...PROFILES]).default(d.profile).description(`${DEFAULT_FOR_NEW_REPOS}: the kit profile a repo gets when AIDLC is set up there (minimal is the Light preset). full (Strict) numbers requirements by component and a new repo lists no components yet, so with full a new repo is set up with standard (Balanced); choose Strict with the gear once it lists components. A repo that has aidlc/aidlc.config.toml always uses its own file; change it with the gear in the AIDLC pane.`).volatile(),
  mode: z.union([...MODES]).default(d.mode).description(`${DEFAULT_FOR_NEW_REPOS}: the adoption mode a repo gets when AIDLC is set up there (assisted keeps the agent team on). A repo that has aidlc/aidlc.config.toml always uses its own file.`).volatile(),
  maxRounds: z.natural().min(1).default(d.maxRounds).description('Upper bound for the goal rounds of one run.').volatile(),
  devScenarios: z.boolean().default(d.devScenarios).hidden().description('Scripted pane scenarios (development only).').volatile(),
})

/** A transcript notice: a non-user `aidlc` source, so it is never mistaken for the person's words (#6450). */
function notice(text: string, summary: string): unknown {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'aidlc', form: 'notice', summary } as Any })
}

/** The wave 8 entry modules, called in this order. */
const ENTRIES: readonly EntryModule[] = [loopEntry, agentsEntry, campaignEntry]

export async function apply(ctx: Any, config: Config, deps: Partial<RuntimeDeps> = {}): Promise<void> {
  const runtime = new AidlcRuntime(ctx, () => readSettings(config as unknown as Record<string, unknown>), { defineTool, notice, ...deps })
  ctx.effect(() => () => runtime.dispose(), 'aidlc runtime')

  // The card on the Plugins page is this plugin's own settings page; skip the generated one.
  ctx.inject(['settings'], (child: Any) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })

  // Awaited, retained projection handle (B16): every host read goes through it.
  await runtime.registerLive()

  ctx.on('agent/created', ({ agent, source }: { agent: AgentLike; source: unknown }) => { void runtime.agentCreated(agent, source) })
  ctx.on('agent/disposed', ({ agent }: { agent: AgentLike }) => { runtime.agentDisposed(agent) })
  ctx.on('session/event', (session: SessionLike, event: EventLike) => { runtime.onEvent(session, event) })
  ctx.on('tools/pre-execute', (exec: Any, next: () => Promise<unknown>) => runtime.preExecute(exec, next))

  runtime.mountReadRoutes()
  runtime.mountActionPaths()

  // The command registry freezes a definition's hint, so the command is registered again whenever
  // the verbs change (the wave 8 entries add resume, pause and campaign on|off after this runs).
  ctx.inject(['commands'], (commandCtx: Any) => {
    commandCtx.effect(() => {
      const command = new CommandRegistration(hint => commandCtx.commands.register({
        definitionId: '@cortex/aidlc',
        name: 'aidlc',
        description: 'AIDLC for this session: on, off, status, set up, check gates, upgrade',
        input: { hint },
        handler: ({ agent, rawInput }: { agent: AgentLike; rawInput: string }) => runCommand(rawInput ?? '', agent, runtime.commandOps(), runtime.registries),
      }), () => commandHint(runtime.registries), runtime.logger)
      command.refresh()
      const stop = runtime.onVerbsChanged(() => command.refresh())
      return () => { stop(); command.dispose() }
    }, 'aidlc command')
  })

  // The entries apply in order inside the child; then every live agent is handed to their
  // agentCreated hooks once (also after a restart of the child), and only then are the sessions
  // with a running run opened, so the hooks (the restart path) see the agents opened for them.
  ctx.inject(WAVE8_INJECT, (child: Any) => runtime.startEntries(child, ENTRIES))
  runtime.watchEntries(WAVE8_INJECT)

  // The Session Controller, read optionally (L3-aw1, L4-aw1): it can start after this plugin, and
  // the opening at start waits for it instead of settling for "no controller" once and for all.
  ctx.inject(['sessionController'], (controllerCtx: Any) => {
    controllerCtx.effect(() => {
      runtime.setSessionController(controllerCtx.sessionController)
      return () => { runtime.setSessionController(undefined) }
    }, 'aidlc session controller')
  })

  // Sessions already live when the plugin starts (switched on from the Plugins page): guide and
  // tools at once; their agentCreated hooks are deferred until the entries applied.
  for (const agent of (ctx.agents?.list?.() ?? []) as AgentLike[]) void runtime.agentCreated(agent, 'plugin-start')
}
