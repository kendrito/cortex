/**
 * The AIDLC data contract between host and pane (MASTER-PLAN A.4, A.5), frozen after wave 0.
 * Types, runtime validators, the reference fold of the `aidlc` projection and the reference
 * application of snapshot responses. Pure: no import from core, React or Node.
 */

export * from './snapshot.js'
export * from './routes.js'
export * from './campaign.js'
export * from './records.js'
export * from './agents.js'
export * from './pane.js'
export * from './config.js'
export type { Check, Validation } from './check.js'
export { MAX_PROBLEMS, jsonBytes } from './check.js'
export * from './validate.js'
export * from './live.js'
export * from './patch.js'
