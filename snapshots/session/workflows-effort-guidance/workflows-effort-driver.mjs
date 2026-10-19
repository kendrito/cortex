/**
 * Test-only driver for the workflows-effort guidance snapshot: it selects the
 * synthetic `workflows` effort on every request, after the headless runner's
 * own model-selection waterfall has resolved the recorded route. The durable
 * request header then names the tier the pi-ai adapter advertises.
 */

const WORKFLOWS_EFFORT = 'workflows'

export const name = 'workflows-effort-driver'

/**
 * Override the reasoning effort of the resolved request config.
 * @param {object} _payload - request coordinates; the driver reads none of them.
 * @param {() => Promise<object>} next - the deeper request-config chain.
 * @returns the resolved config with the synthetic effort.
 */
export function apply(ctx) {
  ctx.on('agent/request', async (_payload, next) => {
    const resolved = await next()
    return { ...resolved, reasoningEffort: WORKFLOWS_EFFORT }
  }, { prepend: true })
}
