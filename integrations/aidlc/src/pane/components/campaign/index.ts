/**
 * The translation campaign view (A08d; FINAL-DESIGN 8): campaign block (pair line, the one large
 * figure, state bar, wafer in module rows, evidence tiles), module stations, "On the bench", Parked and
 * the unit, module and units-in-flight detail views.
 *
 * Wiring (requests/A08d.md):
 * - the shell's regions (A08a, regions.tsx): `CAMPAIGN_REGIONS.Campaign`, `.Bench`, `.Parked`, and the
 *   lanes' slot `LANE_SLOTS.ModuleDetail = ModuleDetail` (the expanded module lane, A08b's seam);
 * - layers content, inspector, plan column and map (A08c): `CampaignDetail` for the unit, mod/modlist and
 *   inflight selections, `BenchRows` (`prefix="I:b"`) under the inspector's "Units in flight",
 *   `UnitRow` / `UnitTrack` / `BenchHole`, `ParkedBody` in the plan column, `ModStationBody` inside a
 *   module node on the map. The module ring is the lanes' `ModRingSvg`.
 */

import { BenchRegion } from './Bench.js'
import { CampaignRegion } from './CampaignBlock.js'
import { ParkedRegion } from './Parked.js'

export { CampaignBlock, CampaignRegion, type CampaignBlockProps } from './CampaignBlock.js'
export { StateBar, type StateBarProps } from './StateBar.js'
export { Wafer, type WaferProps } from './Wafer.js'
export { EvidenceTiles } from './EvidenceTiles.js'
export { BenchRows, BenchRegion, type BenchRowsProps } from './Bench.js'
export { PARKED_PLAN_INSET, PARKED_PLAN_SECTION, ParkedBody, ParkedRegion, parkedInsetStyles } from './Parked.js'
export { UnitName, UnitTrack, UnitRow, BenchHole, type UnitTrackProps, type UnitRowProps } from './UnitParts.js'
export { CampaignDetail } from './Details.js'
export { ModStationBody, ModuleDetail, type CampaignModuleDetailProps } from './Stations.js'
export * from './facts.js'

/** The three shell regions this package draws (the A08a owner names them in regions.tsx). */
export const CAMPAIGN_REGIONS = { Campaign: CampaignRegion, Bench: BenchRegion, Parked: ParkedRegion } as const
