/**
 * The lane tree and task detail (package A08b; FINAL-DESIGN 5.6, 5.8 "Task", 8.2): the docked column's
 * orchestrator row and lanes in flight, "Up next" and "Complete", agent rows, the gate ring, rail and
 * list, and the task detail that A08c's inspector composes too.
 *
 * Wiring (shell/regions.tsx, requests/A08b.md item 1): `Lanes: LaneTree`, `Lists: Lists`, and
 * `LANE_SLOTS.ModuleDetail` for A08d's module detail.
 */

export { LaneTree, OrchRow } from './LaneTree.js'
export { Lists, UpNext, Complete, type ListProps } from './Lists.js'
export { Lane, type LaneProps } from './Lane.js'
export { AgentRow, AgentNode, NameLine, MoreRow, type AgentRowProps, type MoreRowProps } from './AgentRow.js'
export { TaskDetail, type TaskDetailProps } from './TaskDetail.js'
export { GateList, type GateListProps } from './GateList.js'
export { GateRail, type GateRailProps } from './GateRail.js'
export { GateRing, GateRingSvg, ModRing, ModRingSvg, GroupRingSvg, type GateRingSvgProps, type ModRingProps } from './GateRing.js'
export { LANE_SLOTS, type LaneSlots, type ModuleDetailProps } from './slots.js'
export { paint, laneFlip, laneDomKey, nextLaneHeader, type LaneSection } from './paint.js'
