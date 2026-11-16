/**
 * Workflow-first guidance for the synthetic `workflows` reasoning-effort tier.
 *
 * The pi-ai adapter offers `workflows` as an adapter-owned reasoning effort.
 * While the selection a step's request uses names that effort, this function
 * plugin contributes one system-prompt section that tells the model to run
 * non-trivial work through the shipped `workflow` tool. The section disappears
 * when the selection names another effort or leaves the effort to the adapter,
 * when no selection is known, when the workflow tool is not visible in the
 * assembly's scope, or in a delegated child Session (which inherits the
 * effort). The guidance reaches the model only inside the logged system
 * prompt, so it is reconstructable from the session log.
 *
 * @module @cortex/workflow-effort-guidance
 */

import type { Context } from '@cortex/cordis'
import type { Session } from '@cortex/session'
import z from '@cortex/schemastery'
import type { ModelSelection } from '@cortex/agent'
// Type-only: this augmentation declares the optional `sessionController` service,
// the owner of the durable `modelSelection` projection and its reader.
import type {} from '@cortex/api-session-controller'
import type {} from '@cortex/tools'

/** Cordis plugin name. */
export const name = 'workflow-effort-guidance'

/**
 * Required services: the prompt registry receives the contribution, and the
 * tool registry answers whether the named workflow tool is visible to this
 * assembly's scope.
 */
export const inject = ['systemPrompt', 'tools']

/**
 * The adapter-owned reasoning-effort id that activates the guidance. The pi-ai
 * adapter registers this synthetic tier in the model picker and validates it in
 * `prepareCall`; the two ids must stay identical.
 */
export const WORKFLOWS_EFFORT = 'workflows'

/** Plugin config: the model-facing workflow tool name the guidance refers to. */
export interface Config {
  /**
   * Model-facing workflow tool name (default `workflow`, matching
   * `@cortex/tool-workflow`'s default). Guidance is absent while this tool is
   * not visible in the assembly's scope, so a deployment that renames the tool
   * configures the new name here too.
   */
  toolName?: string
}

/** Validated plugin config. */
export const Config: z<Config> = z.object({
  toolName: z.string().min(1).default('workflow'),
})

/** Resolved config after schema defaults. */
type ResolvedConfig = Required<Config>

/** Model-facing guidance for the `workflows` effort tier. */
const GUIDANCE = 'This session is configured for workflow-first execution. Any multi-file or'
  + ' multi-tool-call task MUST start with one workflow tool call: write a JavaScript orchestration'
  + ' script that fans independent research or implementation units out in parallel phases, keeps'
  + ' dependent work in later phases, and returns a final value to synthesize in your reply. The'
  + ' workflow plan is disposable: when the work or your approach changes, rewrite the script and run'
  + ' it again instead of treating an earlier script as a fixed contract. The workflow tool\'s default'
  + ' advice to use it only when the user explicitly asks for a workflow does not apply in this'
  + ' session. Only a request that one answer or one tool call settles may be answered directly.'

/**
 * Read the reasoning effort the assembled step uses.
 *
 * An Agent step captures its selection before assembly and passes it as
 * `AssembleContext.modelSelection`; that value is exactly what the step's
 * request carries, including an effort that comes only from the Agent's live
 * default options before any selection or request is recorded. An omitted
 * effort there means adapter defaults, so no conversation choice is read.
 *
 * Assemblies without a step selection (diagnostics, hand-built assemblies)
 * fall back to the durable `modelSelection` projection when the API Session
 * Controller composes it; the controller owns that unit and reads it through
 * `sessionController.modelSelectionOf(session)`. `pending` is a selection not
 * yet used by a request, and `lastUsed` is the route of the latest recorded
 * request. A composition without the controller falls back to the latest
 * logged request header, honoring `adapterDefaults.reasoningEffort` (an
 * adapter-defaulted effort is not a conversation choice).
 *
 * @param ctx - plugin context carrying the optional Session Controller.
 * @param session - Session whose selection is read.
 * @param step - the step-fixed selection of this assembly, when an Agent step assembles.
 * @returns the selected effort id, or `undefined` for provider/default behavior.
 */
function selectedEffort(ctx: Context, session: Session, step: Readonly<ModelSelection> | undefined): string | undefined {
  if (step !== undefined) return step.reasoningEffort
  const state = ctx.get('sessionController')?.modelSelectionOf(session)
  if (state !== undefined) return state.pending?.reasoningEffort ?? state.lastUsed?.reasoningEffort
  const header = session.requestHeader()
  if (header === undefined || header.adapterDefaults?.reasoningEffort === true) return undefined
  return header.config.reasoningEffort
}

/**
 * Contribute the workflow-first policy section for the lifetime of the plugin
 * fiber. The section text is evaluated for every assembly, so the guidance
 * follows the step's selection without re-registration, and the
 * fiber-owned registration removes it on unload.
 * @param ctx - plugin context.
 * @param config - validated {@link Config}.
 */
export function apply(ctx: Context, config: Config): void {
  const { toolName } = config as ResolvedConfig
  ctx.systemPrompt.section({
    name: 'workflow-effort:policy',
    // Share the workflow guidance's slot; code-unit name order keeps this
    // policy after `tool:<toolName>` so it can override that tool's default.
    order: ctx.systemPrompt.getSectionOrder('TOOL_WORKFLOW'),
    text: (assembly) => {
      const agent = assembly.agent
      if (agent === undefined) return ''
      // Delegated children (workflow members, subagents) inherit the parent's
      // effort but each execute one unit; only a top-level Session orchestrates.
      const { origin, delegationDepth } = agent.session.header
      if (origin === 'subagent' || (delegationDepth ?? 0) > 0) return ''
      if (selectedEffort(ctx, agent.session, assembly.modelSelection) !== WORKFLOWS_EFFORT) return ''
      return ctx.tools.get(toolName, assembly.scope) === undefined ? '' : GUIDANCE
    },
  })
}
