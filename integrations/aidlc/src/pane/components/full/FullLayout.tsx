/**
 * The full-screen layout (FINAL-DESIGN 3.2; mockup renderFull): the shell's frame (`FullShell`: header
 * band, plan column, map area, right column with the Now card, inspector and mini chat) filled with this
 * package's plan column, map area and inspector, and the mini chat region (A21). The right column's yield
 * order (3.2 r2-r4) is the shell's `fitRight`; the breakpoints are container queries on the pane:
 *
 *   1180 px and up   three columns (288 / map / 368)
 *   860 to 1179      the plan column is a drawer over the map, toggled from the header
 *   560 to 859       stacked: the Now card in a band above the map, inspector and chat under it
 *   under 560        the lane tree (the docked layout; the Pane draws it, not this)
 *
 * Wired as the `Full` region (requests/A08c.md item 2): the Pane passes the interface state it keeps
 * (`drawer`, `paneWidth`) and the region table for the campaign block and the mini chat. Without a
 * campaign region it draws A08d's own (`CAMPAIGN_REGIONS.Campaign`).
 */

import { memo } from 'react'
import type { PaneUi, PaneView } from '../../model/index.js'
import type { FitRightState } from '../../motion/fit.js'
import { FullShell } from '../shell/FullShell.js'
import type { PaneRegions } from '../shell/regions.js'
import { CAMPAIGN_REGIONS } from '../campaign/index.js'
import { Inspector } from './Inspector.js'
import { MapArea } from './MapArea.js'
import { PlanColumn } from './PlanColumn.js'

export interface FullLayoutProps {
  view: PaneView
  /** The pane's interface state; without it the drawer is read from the view and the width from the layout. */
  ui?: Pick<PaneUi, 'drawer' | 'paneWidth'>
  /** The other packages' regions this layout composes: the campaign block (A08d) and the mini chat (A21). */
  regions?: Partial<Pick<PaneRegions, 'Campaign' | 'MiniChat'>>
  /** The mini chat's collapse and focus state, for the right column's yield order (A21). */
  chatState?: FitRightState
  onSqueeze?: (squeezed: boolean, clearForce: boolean) => void
  /** The chat splitter collapses or opens the chat as the person (FullShell). */
  onChatMin?: (min: boolean) => void
}

/** The pane width the right column's rules need, when the interface state is not passed: the narrowest width of the layout. */
export function widthOf(layout: PaneView['layout']): number {
  return layout === 'wide' ? 1180 : layout === 'drawer' ? 860 : layout === 'stacked' ? 560 : 420
}

/** Whether the plan-column drawer is open, read from the header's toggle label when the interface state is not passed. */
export function drawerOf(view: Pick<PaneView, 'layout' | 'header'>): boolean {
  return view.layout === 'drawer' && view.header.columnToggle !== null && view.header.columnToggle.startsWith('Hide')
}

export const FullLayout = memo(function FullLayout({ view, ui, regions, chatState, onSqueeze, onChatMin }: FullLayoutProps) {
  const Campaign = regions?.Campaign ?? CAMPAIGN_REGIONS.Campaign
  const MiniChat = regions?.MiniChat ?? null
  const campaign = view.plan.campaign && Campaign ? <Campaign view={view} inPlan /> : null
  const drawer = ui ? ui.drawer : drawerOf(view)
  // a group station selected on the map scrolls the plan column to that group (6.1), while the column shows
  const sel = view.inspector.selection
  const group = sel?.kind === 'group' ? sel : null
  return (
    <FullShell
      view={view}
      drawer={drawer}
      paneWidth={ui ? ui.paneWidth : widthOf(view.layout)}
      left={<PlanColumn plan={view.plan} campaign={campaign} revealKey={group ? group.key : null} revealTask={group?.rows[0]?.id ?? null} revealOn={view.layout === 'wide' || drawer} />}
      map={<MapArea map={view.map} timeline={view.timeline} mapTable={view.mapTable} />}
      inspector={<Inspector view={view} />}
      chat={MiniChat ? <MiniChat view={view} sheet={false} /> : null}
      chatState={chatState}
      onSqueeze={onSqueeze}
      onChatMin={onChatMin}
    />
  )
})
