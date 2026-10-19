/**
 * Test-only mount of the API Session Controller's real `modelSelection`
 * projection. The Loader smoke uses the same installer the Web host composes,
 * so the guidance reads the durable selection exactly as the shipped GUI
 * writes it.
 */

import type { Context } from '@cortex/cordis'
import { installModelSelectionProjection } from '@cortex/api-session-controller/src/model-selection-projection.ts'

/** Cordis plugin name. */
export const name = 'fixture-model-selection-projection'

/** Required service: the projection registry the installer populates. */
export const inject = ['sessionProjections']

/**
 * Register the production projection through the plugin fiber.
 * @param ctx - plugin context carrying the projection registry.
 */
export function apply(ctx: Context): void {
  installModelSelectionProjection(ctx)
}
