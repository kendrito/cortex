/**
 * The pane's pure model (MASTER-PLAN C.1, package A03): derive() and the ported mockup functions it
 * is built from. No React, no DOM, no timers, no network; every export is unit-tested in
 * test/pane-model.
 */

export * from './types.js'
export { derive, currentPhase, designApprovalMissing, kitDownReason, PULSE_KEEP_MS, type DeriveResult } from './model.js'
export * from './format.js'
export * from './copy.js'
export * from './vocab.js'
export * from './geometry.js'
export * from './layout.js'
export * from './seats.js'
export * from './timeline.js'
export * from './announce.js'
export { share } from './share.js'
export { agentState, agentRow, agentTone, nameOfAgent, orchView, segmentsByAgent, ACTIVITY_THROTTLE_MS, HANDOFF_REVS, type AgentInfo } from './agents.js'
export { taskStatusWord, checkingGate, inFlightTask, gateStatuses, passedCount, profileCounts, checkWord, newestResult, taskDetail, findingText, type TaskWord } from './tasks.js'
export {
  GROUP_ABOVE, UNIT_GROUP, BENCH_SLOTS, UNIT_RANK, campaignApproved, campaignView, type CampaignViewOptions, modStats, moduleDone, moduleUnits, groupCells, stepStates, stepsRan, parkedStep, suitePair, inPlacePair, ALL_RAN, type StepsRan, trackAria,
  unitRow, stateUnitRow, moduleStateRows, moduleUnitRows, moduleNames, type ModuleStateRows, bench, parkedView, unitNames, moduleDetail, planned, verifiedUnits, totalUnits, inFlightCount, unitStateAt, moduleAt,
} from './campaign.js'
export { loadingNow, nowView } from './nowcard.js'
export { buildLog, deriveLog, EMPTY_LOG_KEEP, filterLog, LOG_CAP, runComplete } from './log.js'
export type { KeptEntry, LogKeep } from './log.js'
