/**
 * The full-screen layout (A08c): FullLayout (the `Full` region), the map (nodes, edges, handoff pulses,
 * legend, tooltip, roving focus), the timeline, the inspector, the plan column and the layers content
 * (the `LayerBody` region, shared by the docked layer and the inspector). The campaign's parts (unit,
 * module and units-in-flight views, bench rows, parked rows, module stations) are A08d's, composed from
 * `../campaign/index.js`.
 *
 * Import from this file or the component files directly; nothing here imports the shell's `Pane` or
 * `regions` at run time (regions.tsx imports this package, so that would be a cycle).
 */

export { FullLayout, drawerOf, widthOf, type FullLayoutProps } from './FullLayout.js'
export { MapArea } from './MapArea.js'
export { AgentMap, MapTable, HIDE_TIP, type MapProps } from './Map.js'
export { Legend } from './Legend.js'
export { useHandoffPulses, pulseLife } from './Handoff.js'
export { MapNode, nodeClass, placeKind, type MapNodeProps } from './MapNode.js'
export { Edge, Edges, EDGE_DRAW_MS, type EdgeProps, type EdgesProps } from './Edges.js'
export { Timeline, plotGridStyle, type TimelineProps } from './Timeline.js'
export { Inspector, KeyedHistory } from './Inspector.js'
export { PlanColumn, type PlanColumnProps } from './PlanColumn.js'
export { LayerBody, History, testLines, type LayerBodyProps } from './LayerBody.js'
export { LogRow, PlanRow, ReqRow, dotTone, type KeyedProps, type PlanRowProps } from './parts.js'
export { BAR_KEYS, MOVE_KEYS, barStop, nearestScrollTop, nextBar, nextFocus, overviewText, parseView, plainText, tabStop, viewKey, type BarBox, type BarKey, type FocusBox, type MoveKey } from './focus.js'
export { useFocusRescue, type FocusRescue, type RescueOptions } from './rescue.js'
export { freshKeys, movedBases, useFreshPresence, useLeaving, type Fresh, type FreshState, type Present } from './leaving.js'
export { rewrapSettle, useWidthSettle, WidthPin, type WidthHold } from './width.js'
