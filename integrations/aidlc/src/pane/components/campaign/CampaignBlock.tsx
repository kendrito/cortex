/**
 * The campaign block (FINAL-DESIGN 8.1; mockup campaignHTML). Docked it sits between the Now card and
 * the lane tree (the shell's `#r-camp` height block, region `Campaign`); in full screen it is the plan
 * column's first section, titled "Campaign" (A08c draws the section and its heading, `inPlan`).
 *
 * 0. Docked, a visually hidden "Campaign" heading first (FINAL-DESIGN 13 "Headings: ... Campaign", as the
 *    lane tree's hidden "Tasks"; adversarial pass 6 R2-6): heading navigation reaches the block, no visual
 *    change. The plan column already titles the section, so none there.
 * 1. Pair line: "C++ to Rust", "48.2k lines in 312 files, 214 units", the stage word: the mockup's three
 *    items (`PairLine` below).
 * 2. Before units exist, one sentence instead of the rest (inventory or design).
 * 3. The one large figure: "122 of 214 units verified", lines verified at the right.
 * 4. The state bar with its legend, the wafer, then the evidence tiles, or before the campaign design
 *    is approved the one sentence "Each unit is captured, ..." (no wall of zeros).
 * 4a. The index tier in use (MASTER-PLAN B.3 "shown in the pane", F.2 L5 "tier shown") while the run is
 *    not approved: before the plan and with the plan written in the design stage (facts.ts
 *    indexTierLine). One slot after the stage content, so the line stays put when the plan arrives;
 *    once approved the block is the mockup's (no tier line).
 * 5. When the adapter is not verified live, the per-pair label "C++ to Rust full loop not live-verified"
 *    (MASTER-PLAN B.6, F.5 item 2; the model's words from campaign/live-label.ts).
 */

import { memo } from 'react'
import type { CampaignView, PaneView } from '../../model/index.js'
import { CAMPAIGN } from '../../model/index.js'
import { aid, cx } from '../../styles/cls.js'
import type { CampaignRegionProps } from '../shell/regions.js'
import { EvidenceTiles } from './EvidenceTiles.js'
import { followedUnit, indexTierLine, selectedUnit } from './facts.js'
import { StateBar } from './StateBar.js'
import { Wafer } from './Wafer.js'

export interface CampaignBlockProps {
  campaign: CampaignView
  /** In the full-screen plan column (no region landmark of its own: the column is one). */
  inPlan: boolean
  /** The unit whose view is open (its wafer cell is marked). */
  selected: number | null
  /** A full-screen unit selection the wafer's tab stop follows. */
  follow: number | null
}

/**
 * The pair line (mockup campaignHTML `.pairl`): pair name, count line, stage word, three flex items that
 * wrap, the count line one item as in the mockup. The count line is the mockup's "48.2k lines in 312
 * files, 214 units" (model copy.ts CAMPAIGN.pairLine); only when the detection shows another line count
 * does it say what is counted ("143 lines to translate in ...", N9).
 */
const PairLine = memo(function PairLine({ pair, line, stage }: { pair: string; line: string; stage: string }) {
  return (
    <div className={cx('pairl')}>
      <b>{pair}</b>
      <span>{line}</span>
      <span className={cx('stg')}>{stage}</span>
    </div>
  )
})

export const CampaignBlock = memo(function CampaignBlock({ campaign: c, inPlan, selected, follow }: CampaignBlockProps) {
  const region = inPlan ? {} : { role: 'region', 'aria-label': CAMPAIGN.regionLabel }
  const tier = indexTierLine(c)
  return (
    <div className={cx('camp')} {...region}>
      {!inPlan && <h3 className={cx('sr')} {...aid('camp-h3')}>{CAMPAIGN.regionLabel}</h3>}
      <PairLine pair={c.pair} line={c.pairLine} stage={c.stage} />
      {!c.planned ? (
        <p className={cx('sent')}>{c.sentence}</p>
      ) : (
        <>
          {c.big && <div className={cx('big')}><b>{c.big.value} <small>{c.big.label}</small></b><span>{c.big.lines}</span></div>}
          <StateBar bar={c.bar} barAria={c.barAria} legend={c.legend} />
          {c.wafer && <Wafer wafer={c.wafer} refactor={c.refactor} selected={selected} follow={follow} />}
          {c.evidence ? <EvidenceTiles evidence={c.evidence} /> : c.beforeApproval && <p className={cx('sent')}>{c.beforeApproval}</p>}
        </>
      )}
      {/* One slot after the stage content, outside its branches: the same line stays in place when the
          plan arrives (no remount) and leaves only when the run is approved and the tiles stand. */}
      {tier && <p className={cx('sent')}>{tier}</p>}
      {c.notLiveVerified && <p className={cx('sent')}>{c.notLiveVerified}</p>}
    </div>
  )
})

/** The props of the block for a view (the selection marks are numbers, so the memo holds across frames). */
function campaignProps(view: Pick<PaneView, 'campaign' | 'layer' | 'inspector' | 'mode' | 'lanesLayout'>, inPlan: boolean): CampaignBlockProps | null {
  if (!view.campaign) return null
  return { campaign: view.campaign, inPlan, selected: selectedUnit(view), follow: followedUnit(view) }
}

/** Region `Campaign` of the shell (regions.tsx): the block for the view, or nothing. */
export function CampaignRegion({ view, inPlan }: CampaignRegionProps) {
  const p = campaignProps(view, inPlan)
  return p ? <CampaignBlock {...p} /> : null
}
