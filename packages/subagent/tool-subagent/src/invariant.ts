/**
 * Package-owned invariant companion for `@cortex/tool-subagent`.
 * @module @cortex/tool-subagent/invariant
 */

/* jscpd:ignore-start */
import type { Context } from '@cortex/cordis'
import type { InvariantFailure, InvariantInstaller } from '@cortex/invariants'

const PACKAGE_NAME = '@cortex/tool-subagent'

/** Cordis companion plugin name. */
export const name = 'tool-subagent-invariant'
/** Service required before the companion can reserve package ownership. */
export const inject = ['invariants']

/**
 * Assert that a model-facing reasoning-effort field always comes with the
 * complete route it requires. Route fields (`modelSelection`) and
 * `list_subagent_models` (`modelDiscovery`) are independent composition
 * switches, and a Session without a recorded policy is valid: execution then
 * limits explicit selection to the parent route.
 */
const install: InvariantInstaller = Object.assign((ctx: Context, fail: InvariantFailure) => {
  ctx.on('agent/pre-step', async ({ agent }, next) => {
    for (const schema of ctx.tools.schemas(agent)) {
      const properties = (schema.parameters as { properties?: Record<string, unknown> }).properties
      if (properties?.['reasoning_effort'] === undefined) continue
      if (properties['provider'] === undefined || properties['model'] === undefined) {
        fail(`tool "${schema.name}" exposes \`reasoning_effort\` without both \`provider\` and \`model\``)
      }
    }
    return next()
  }, { global: true })
}, { inject: ['tools'] })

/**
 * Register this package's invariant companion.
 * @param ctx - Cordis context carrying the invariant service.
 * @returns the installed registration's disposer after setup succeeds.
 */
export const apply = (ctx: Context): Promise<() => void> =>
  Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install))
/* jscpd:ignore-end */
