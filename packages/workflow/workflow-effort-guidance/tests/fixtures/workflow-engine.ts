/**
 * Test-only `WorkflowEngine` provider for the Loader composition smoke: the
 * real `@cortex/tool-workflow` plugin needs the service to activate, and this
 * smoke drives text-only model turns, so the fixture never executes a script.
 */

import type { Context } from '@cortex/cordis'
import { WorkflowEngine } from '@cortex/workflow'
import type { WorkflowRun, WorkflowStartRequest } from '@cortex/workflow'

/** Cordis plugin name. */
export const name = 'fixture-workflow-engine'

/** Engine that refuses every run; the smoke makes no workflow calls. */
export class FixtureWorkflowEngine extends WorkflowEngine {
  /**
   * Refuse a script run.
   * @param request - the rejected run.
   * @returns never; the fixture composes no workflow execution.
   */
  override start(request: WorkflowStartRequest): WorkflowRun {
    void request
    throw new Error('fixture workflow engine: the Loader smoke runs no workflow script')
  }
}

/**
 * Mount the fixture engine so `@cortex/tool-workflow` activates.
 * @param ctx - plugin context.
 */
export function apply(ctx: Context): void {
  ctx.plugin(FixtureWorkflowEngine)
}
