/**
 * Client view types of the integration's projections (B16 #6485). `aidlc` and `agentActivity` are
 * left out of the Session summary: their registrations declare `summary: false`, and their
 * `SessionProjectionMap` entries carry the type-only `SessionProjectionSummaryExcluded` mark, so a
 * summary read's type agrees with the runtime key set. `aidlcRun` (the run state of a list row, so
 * an unopened Session shows its dot: A.3 step 8) is a summary unit and carries no mark.
 * `agentActivity` is registered by the agents package (A12) through `registries.registerProjection`;
 * its entry lives here because this is the integration's one augmentation of the map.
 *
 * A declaration file: it is read by every consumer that resolves `@cortex/session-projection`
 * (the client half and the web bundle) and skipped by the integration's own `tsc` run
 * (skipLibCheck), which does not link that package.
 */
import type { SessionProjectionSummaryExcluded } from '@cortex/session-projection/types'
import type { AgentActivity, AidlcLive, RunState } from '../contract/index.js'

declare module '@cortex/session-projection/types' {
  interface SessionProjectionMap {
    aidlc: SessionProjectionSummaryExcluded<AidlcLive>
    agentActivity: SessionProjectionSummaryExcluded<AgentActivity>
    aidlcRun: { state: RunState } | null
  }
}
