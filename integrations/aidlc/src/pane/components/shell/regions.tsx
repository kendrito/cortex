/**
 * Where the other pane packages plug into the shell. The shell draws the frame of both layouts (header,
 * track, detection strip, Now card, facts, facts bar, layer, toast, state screens); each region below is
 * drawn by the package that owns it and is wired here by one import line (requests/A08a.md asks each
 * owner to name its component; the A08a owner adds the line). An empty region draws nothing.
 *
 *   Lanes      A08b  LaneTree: orchestrator row, lane box and the empty sentence, inside `#r-lanes`
 *   Lists      A08b  UpNext and Complete: the `rs-next`/`rs-nextl`/`rs-done`/`rs-donel` blocks, inside `#r-rest`
 *   Bench      A08d  "On the bench" (`rs-bench`), inside `#r-rest`
 *   Parked     A08d  Parked (`rs-park`), inside `#r-rest`
 *   Campaign   A08d  CampaignBlock body (docked: inside `#r-camp`; full screen: the plan column's first section)
 *   LayerBody  A08c  the layers content for a selection (docked layer and, in full screen, the inspector)
 *   Full       A08c  FullLayout: the whole full-screen layout (may compose `FullShell` from this package)
 *   MiniChat   A21   the mini chat (full screen right column; under 560 px the bottom sheet)
 */

import type { ComponentType } from 'react'
import type { PaneUi, PaneView, SelectionView } from '../../model/index.js'
import type { FitRightState } from '../../motion/fit.js'
import { CAMPAIGN_REGIONS, ModuleDetail } from '../campaign/index.js'
import { MiniChat } from '../../chat/index.js'
import { FullLayout, LayerBody } from '../full/index.js'
import { LANE_SLOTS, LaneTree, Lists } from '../lanes/index.js'

export interface RegionProps { view: PaneView }
export interface CampaignRegionProps { view: PaneView; inPlan: boolean }
export interface LayerBodyProps { view: PaneView; selection: SelectionView; inspector: boolean }
export interface MiniChatProps { view: PaneView; sheet: boolean }
/**
 * The full-screen layout (requests/A08c.md item 2): the interface state it reads (`drawer`, `paneWidth`),
 * the region table (campaign block in the plan column, mini chat) and the chat's yield state (A21).
 */
export interface FullRegionProps extends RegionProps {
  ui?: Pick<PaneUi, 'drawer' | 'paneWidth'>
  regions?: Partial<Pick<PaneRegions, 'Campaign' | 'MiniChat'>>
  chatState?: FitRightState
  onSqueeze?: (squeezed: boolean, clearForce: boolean) => void
  /** The full-screen chat splitter collapses or opens the chat as the person. */
  onChatMin?: (min: boolean) => void
}

export interface PaneRegions {
  Lanes: ComponentType<RegionProps> | null
  Lists: ComponentType<RegionProps> | null
  Bench: ComponentType<RegionProps> | null
  Parked: ComponentType<RegionProps> | null
  Campaign: ComponentType<CampaignRegionProps> | null
  LayerBody: ComponentType<LayerBodyProps> | null
  Full: ComponentType<FullRegionProps> | null
  MiniChat: ComponentType<MiniChatProps> | null
}

/**
 * The wiring (requests/A08b.md item 1, A08c.md item 2, A08d.md items 1 and 9). None of these packages
 * imports `Pane.tsx`, `Docked.tsx` or this file at run time (types only), so there is no import cycle.
 * The mini chat (A21, requests/A21.md items 13 and 20) imports only types and `Icon.tsx` from the shell.
 */
export const REGIONS: PaneRegions = {
  Lanes: LaneTree,
  Lists: Lists,
  Bench: CAMPAIGN_REGIONS.Bench,
  Parked: CAMPAIGN_REGIONS.Parked,
  Campaign: CAMPAIGN_REGIONS.Campaign,
  LayerBody: LayerBody,
  Full: FullLayout,
  MiniChat: MiniChat,
}

// the expanded module lane's detail is campaign content (A08b's slot, A08d's component)
LANE_SLOTS.ModuleDetail = ModuleDetail
