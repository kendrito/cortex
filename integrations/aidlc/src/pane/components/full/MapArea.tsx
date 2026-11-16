/**
 * The map area of the full-screen layout (FINAL-DESIGN 6, 7; mockup buildSkeleton `#r-mapwrap`): the
 * "Map | Timeline" switch at its top-left (default Map, remembered per session), the map, the timeline and
 * the hidden table of the agents on the map. Both views stay mounted; the one not shown is `hidden`. The
 * table is `view.mapTable`, filled whenever the full-screen layout is drawn, in the map view and the timeline
 * view alike (mockup render() -> updateMapTable() on every render).
 */

import { memo, useLayoutEffect } from 'react'
import { MAP, type PaneView } from '../../model/index.js'
import { cx } from '../../styles/cls.js'
import { usePane } from '../shell/context.js'
import { parseView, viewKey } from './focus.js'
import { AgentMap, MapTable } from './Map.js'
import { Timeline } from './Timeline.js'

function storage(): Storage | null {
  try { return (globalThis as unknown as { sessionStorage?: Storage }).sessionStorage ?? null } catch { return null }
}

export const MapArea = memo(function MapArea({ map, timeline, mapTable }: Pick<PaneView, 'map' | 'timeline' | 'mapTable'>) {
  const pane = usePane()
  // `view.timeline` is drawn only in the timeline view, so it says which view is shown
  const current = timeline ? 'timeline' : 'map'
  const choose = (v: 'map' | 'timeline'): void => {
    pane.setUi({ view: v })
    try { storage()?.setItem(viewKey(pane.input().session.id), v) } catch { /* private window: not remembered */ }
  }
  // remembered per session (7): the view the person chose last in this session, read once when the area
  // mounts; applied at once (`now`), so the first full-screen paint already shows it (a click waits for
  // the frame's one render)
  useLayoutEffect(() => {
    let v: 'map' | 'timeline' | null = null
    try { v = parseView(storage()?.getItem(viewKey(pane.input().session.id)) ?? null) } catch { v = null }
    if (v && v !== pane.ui().view) pane.setUi({ view: v }, true)
  }, [pane])
  return (
    <>
      <div className={cx('viewsw')} role="group" aria-label={MAP.view.label}>
        <button type="button" data-act="view-map" aria-pressed={current === 'map'} onClick={() => { choose('map') }}>{MAP.view.map}</button>
        <button type="button" data-act="view-tl" aria-pressed={current === 'timeline'} onClick={() => { choose('timeline') }}>{MAP.view.timeline}</button>
      </div>
      <AgentMap map={map} hidden={current !== 'map'} />
      <Timeline tl={timeline} hidden={current !== 'timeline'} />
      <MapTable table={mapTable} />
    </>
  )
})
