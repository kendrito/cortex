/** Agent Teams runtime invariant companion. */

import type { Context } from '@cortex/cordis'
import type { InvariantFailure, InvariantInstaller } from '@cortex/invariants'
import type { Session, SessionEvent } from '@cortex/session'
// Type-only: makes `ctx.get('agentTeams')` resolve to the Team service that owns the `agentTeam` registration.
import type {} from './index.ts'
import { isTeamEvent, teamProjectionDefinition } from './projection.ts'

const PACKAGE_NAME = '@cortex/experimental-agent-team'

/** Cordis companion plugin name. */
export const name = 'team-invariant'
/** Invariant registry required by the companion. */
export const inject = ['invariants']

/** Validate candidate Team events against the projected committed prefix; `apply` never mutates the committed state. */
const install: InvariantInstaller = Object.assign((ctx: Context, fail: InvariantFailure) => {
  ctx.on('internal/dispatch', (_mode, eventName, args) => {
    if (eventName !== 'session/event') return
    const [session, event] = args as [Session, SessionEvent]
    /* v8 ignore next -- non-Team Session events have no Agent Teams invariant. */
    if (!isTeamEvent(event)) return
    // The companion owns no registration (a second reference would keep the unit live after the Team service
    // unloads); it reads the committed prefix through the owning Team service and its awaited handle.
    const state = ctx.get('agentTeams')?.projectedState(session)
    // No state means the Team service is not loaded, is still registering, or was already unloaded (Cortex cordis
    // runs unload disposers in parallel); nothing folds this stream then, so there is nothing to check.
    if (state === undefined) return
    const candidate = teamProjectionDefinition.apply(state, event)
    if (candidate.failure !== undefined) {
      fail(`session event ${event.seq} violates the Agent Teams stream: ${candidate.failure}`)
    }
  }, { global: true })
}, { inject: ['sessionProjections'] })

/** Register the package invariant companion. */
export const apply = (ctx: Context): Promise<() => void> =>
  Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install))
