/**
 * Test-only stand-in for the API Session Controller's model-selection owner.
 * It registers the controller's real `modelSelection` projection and exposes
 * the same host-only `sessionController.modelSelectionOf(session)` reader, so
 * the guidance reads the durable selection exactly as the shipped GUI writes it
 * without composing the whole controller.
 */

import type { Context } from '@cortex/cordis'
import type { Session } from '@cortex/session'
import type { SessionController } from '@cortex/api-session-controller'
import { modelSelectionProjection } from '@cortex/api-session-controller/src/model-selection-projection.ts'

/** Cordis plugin name. */
export const name = 'fixture-model-selection-projection'

/** Required service: the projection registry that holds the unit. */
export const inject = ['sessionProjections']

/** The controller face the guidance reads. */
type ModelSelectionOwner = Pick<SessionController, 'modelSelectionOf'>

/**
 * Register the production projection through the plugin fiber and provide its owner reader.
 * @param ctx - plugin context carrying the projection registry.
 */
export async function apply(ctx: Context): Promise<void> {
  const handle = await ctx.sessionProjections.register(modelSelectionProjection)
  const owner: ModelSelectionOwner = { modelSelectionOf: (session: Session) => handle.stateOf(session) }
  ctx.provide('sessionController', owner as SessionController)
}
