/**
 * Content of the lanes that another package draws. Today one slot: the expanded module lane's detail
 * (unit counts, unit cells and the active unit rows), which is campaign content (A08d). It is wired once
 * where the shell wires its regions (`shell/regions.tsx`, requests/A08b.md item 1):
 *
 *   LANE_SLOTS.ModuleDetail = ModuleDetail
 *
 * The lanes read the slot at render time and import nothing from the shell's region table, so the region
 * table can import the lanes without an import cycle. An empty slot draws an empty detail.
 */

import type { ComponentType } from 'react'
import type { ModuleDetailView } from '../../model/index.js'

/** What the module detail receives: the module id and the model's `ModuleDetailView`. */
export interface ModuleDetailProps { moduleId: string; detail: ModuleDetailView }

export interface LaneSlots {
  ModuleDetail: ComponentType<ModuleDetailProps> | null
}

export const LANE_SLOTS: LaneSlots = { ModuleDetail: null }
