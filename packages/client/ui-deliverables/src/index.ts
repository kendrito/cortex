/**
 * Deliverables plugin, node half. Serves authenticated native opens of declared files. The browser
 * half ships via exports["./client"], discovered through the package.json
 * cortex.client declaration. File-reference guidance for the model lives in
 * `@cortex/deliverable-file-references`, mounted beside this plugin.
 */

import type { Context } from '@cortex/cordis'
import type {} from '@cortex/workspace-changes/types'
import { registerPresentOpen } from './present-open.ts'

/** Services required for change summaries and authenticated native opens. */
export const inject = ['connection', 'sessionQuery', 'sessionController', 'workspaceFiles', 'fs', 'sandboxPolicy', 'workspaceChanges']

/**
 * Register native opens for declared files.
 * @param ctx - host context carrying file and connection services.
 */
export function apply(ctx: Context): void {
  registerPresentOpen(ctx)
}
