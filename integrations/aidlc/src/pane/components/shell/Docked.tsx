/**
 * The docked layout (FINAL-DESIGN 3.1; mockup buildSkeleton, docked branch, and renderDocked): one
 * scrolling column (header, track, "as of", detection strip, Now card, campaign block, lane tree, the
 * rest and the facts footer), the pinned facts bar, the drill-in layer and, in full screen under 560 px,
 * the mini chat as a bottom sheet. The scroll column is one motion column: blocks that appear, leave or
 * change height animate their own height and everything after them follows by layout.
 * While the drill-in layer is open (opaque, inset 0) the scroll column and the facts bar under it are
 * `inert`; the mini chat sheet sits above the layer and stays live.
 */

import { memo, useRef } from 'react'
import { SHELL, type PaneView } from '../../model/index.js'
import { fitNames } from '../../motion/fit.js'
import { HeightBlock, MotionColumn, useMotion } from '../../motion/react.js'
import { aid, cx } from '../../styles/cls.js'
import { DetectStrip } from './DetectStrip.js'
import { Facts } from './Facts.js'
import { FactsBar } from './FactsBar.js'
import { useInertSiblings } from './focus.js'
import { HeaderDocked } from './Header.js'
import { Layer } from './Layer.js'
import { NowCard } from './NowCard.js'
import { PlanTrack } from './PlanTrack.js'
import { REGIONS } from './regions.js'

/** What the open drill-in layer covers (P6-4). */
const UNDER_LAYER = (c: Element): boolean => { const id = c.getAttribute('data-aidlc-id'); return id === 'r-scroll' || id === 'r-fbar' }

export interface DockedProps {
  view: PaneView
  onLayerBack: () => void
  /** The mini chat sheet is collapsed to its 46 px bar (full screen under 560 px). */
  chatMin: boolean
}

export const Docked = memo(function Docked({ view, onLayerBack, chatMin }: DockedProps) {
  const engine = useMotion()
  const narrowFull = view.mode === 'full'
  const loading = view.screen === 'loading'
  const { Lanes, Lists, Bench, Parked, Campaign, LayerBody, MiniChat } = REGIONS
  const camp = !loading && view.campaign && Campaign ? <div><Campaign view={view} inPlan={false} /></div> : null
  const layerBody = view.layer && LayerBody ? <LayerBody view={view} selection={view.layer.view} inspector={false} /> : null
  const dk = useRef<HTMLDivElement>(null)
  useInertSiblings(dk, !loading && view.layer !== null, UNDER_LAYER)
  return (
    <div ref={dk} className={cx('dk', view.flags.kitDown && 'kitdown', view.flags.paused && 'is-paused', narrowFull && 'withbar')}>
      <MotionColumn engine={engine} className={cx('dk-scroll')} {...aid('r-scroll')} data-window-drag-exclude="" beforeSettle={fitNames}>
        <header className={cx('dk-head')} {...aid('r-head')}><HeaderDocked header={view.header} gear={!loading} /></header>
        <div className={cx('dk-track')} {...aid('r-track')}><PlanTrack track={view.track} full={false} /></div>
        <div className={cx('dk-asof')} {...aid('r-asof')}>{view.asOf ?? ''}</div>
        <HeightBlock className={cx('dk-det')} {...aid('r-det')} data-flip="det">{view.detect ? <div><DetectStrip detect={view.detect} /></div> : null}</HeightBlock>
        <div className={cx('dk-now')} {...aid('r-nowbox')} data-flip="now">{view.now && <NowCard now={view.now} />}</div>
        <HeightBlock className={cx('dk-camp')} {...aid('r-camp')} data-flip="camp">{camp}</HeightBlock>
        <div className={cx('lanes')} {...aid('r-lanes')} role="region" aria-label={SHELL.lanesRegion}>{!loading && Lanes && <Lanes view={view} />}</div>
        <div {...aid('r-rest')}>
          {!loading && Lists && <Lists view={view} />}
          {!loading && Bench && <Bench view={view} />}
          {!loading && Parked && <Parked view={view} />}
          <HeightBlock {...aid('rs-facts')} data-flip="rs-facts">{!loading && view.screen === 'pane' ? <Facts facts={view.facts} /> : null}</HeightBlock>
        </div>
      </MotionColumn>
      <FactsBar bar={loading ? null : view.factsBar} />
      <Layer layer={loading ? null : view.layer} body={layerBody} onBack={onLayerBack} />
      {narrowFull && (
        <div className={cx('mchat sheet', chatMin && 'min')} {...aid('r-chat')} role="region" aria-label={SHELL.chatRegion}>
          {MiniChat && <MiniChat view={view} sheet />}
        </div>
      )}
    </div>
  )
})
