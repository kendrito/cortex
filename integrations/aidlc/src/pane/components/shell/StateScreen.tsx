/**
 * Whole-pane states (FINAL-DESIGN 9.1, 9.2; mockup emptyHTML): one column, centred both ways, max 440 px.
 * Off: the dimmed track, the heading, the plain lines, two example requests, "Approvals stay with you.",
 * the `/aidlc on` hint and one text link "Turn on now" (no primary button). Not set up: what will be
 * written, Set up AIDLC (primary) and Preview the files, and how to remove it; nothing is written first.
 */

import { Fragment, memo, type ReactNode } from 'react'
import { STATE_SCREEN, type StateScreenView, type TrackView } from '../../model/index.js'
import { cx } from '../../styles/cls.js'
import { usePane } from './context.js'
import { Glyph } from './Icon.js'
import { PlanTrack } from './PlanTrack.js'
import { SetupPresetLine } from './RepoSettings.js'

/** Folder names and commands inside a sentence are drawn in the code face (mockup `<code>`). */
const CODE = /(\baidlc\/|\bdocs\/|\/aidlc [a-z]+)/u

function withCode(text: string): ReactNode {
  const parts = text.split(CODE)
  return parts.map((p, i) => (i % 2 === 1 ? <code key={i}>{p}</code> : <Fragment key={i}>{p}</Fragment>))
}

export const StateScreen = memo(function StateScreen({ view, track }: { view: StateScreenView; track: TrackView }) {
  const pane = usePane()
  if (view.kind === 'off') {
    return (
      <div className={cx('empty')} data-window-drag-exclude="">
        <div className={cx('empty-in')}>
          <PlanTrack track={track} full={false} label={view.trackLabel ?? STATE_SCREEN.off.trackLabel} className="offtrack" />
          <h2>{view.heading}</h2>
          {view.lines.map((l, i) => <p key={i}>{l}</p>)}
          {view.examples.length > 0 && <p className={cx('eg')}>{view.examples.map((e, i) => <Fragment key={i}>{i > 0 && <br />}{e}</Fragment>)}</p>}
          {view.after && <p>{view.after}</p>}
          <div className={cx('acts')}>
            {view.command && <code>{view.command}</code>}
            {view.turnOn && <button type="button" className={cx('link')} data-act="turnon" onClick={() => { pane.act('turnon') }}>{view.turnOn}</button>}
          </div>
        </div>
      </div>
    )
  }
  return (
    <div className={cx('empty')} data-window-drag-exclude="">
      <div className={cx('empty-in')}>
        <Glyph />
        <h2>{view.heading}</h2>
        {view.lines.map((l, i) => <p key={i}>{withCode(l)}</p>)}
        <SetupPresetLine />
        <div className={cx('acts')}>
          {view.primary && <button type="button" className={cx('btn primary')} data-act="setup" onClick={() => { pane.act('setup') }}>{view.primary}</button>}
          {view.secondary && <button type="button" className={cx('btn ghost')} data-act="preview" onClick={() => { pane.act('preview') }}>{view.secondary}</button>}
        </div>
        {view.note && <p className={cx('muted note')}>{withCode(view.note)}</p>}
      </div>
    </div>
  )
})
