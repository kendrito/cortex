/**
 * Test-only driver for the workflows-effort guidance snapshot: it records the
 * synthetic `workflows` effort as each Agent's model selection when the Agent
 * is created, so every step fixes that effort before step preparation and the
 * durable request header names the tier the pi-ai adapter advertises.
 * Request listeners may no longer change the effort once a step is prepared.
 */

const WORKFLOWS_EFFORT = 'workflows'

export const name = 'workflows-effort-driver'

/**
 * Select the synthetic effort on the Agent's current route.
 * @param {import('@cortex/cordis').Context} ctx - composition context.
 */
export function apply(ctx) {
  ctx.on('agent/created', ({ agent }) => {
    const current = agent.model.current()
    if (current === undefined) throw new Error('workflows-effort driver requires an initial route')
    agent.model.select({ ...current, reasoningEffort: WORKFLOWS_EFFORT })
  })
}
