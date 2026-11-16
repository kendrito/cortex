/**
 * The Now card (FINAL-DESIGN 5.4; mockup renderNow). Always present, in one place: docked under the
 * track, full screen at the top of the right column. Top to bottom: state line, title, detail, up to
 * three document links, stats (done), the approval command when the pane cannot approve, at most two
 * buttons and one text link, fine print, the note box after "Request changes", then the needs line.
 *
 * The host decides what the card says (contract `now`); the model (nowView) adds the state word, the
 * needs line, the disabled states and the fallbacks. A new event (`key` changes) cross-fades the content
 * and rises 3 px (320 ms), never on the first paint and never under reduced motion; live counts update in
 * place. The polite announcement comes from the model's merged announcer, not from this card.
 * Keyboard focus survives a new event, a disabled button and the note box closing (`useKeepFocus`).
 *
 * The note box keeps what was typed until the host has taken it (`NoteDraftContext`, held by the pane): the
 * box closes only on an ok answer, Send is off while the field is blank and the field stops at the host's
 * note limit, so a refused send never loses the text. During a send (`note.busy`, from the model) the field
 * is read-only and Send and Cancel are off.
 */

import { Fragment, memo, useContext, useEffect, useId, useRef, useState, type RefObject } from 'react'
import { NOW, SHELL, type NowView } from '../../model/index.js'
import { useFresh, useMotion } from '../../motion/react.js'
import { aid, cx } from '../../styles/cls.js'
import { DATA_ACT, NOTE_MAX, cardAct, type NowActId } from './actions.js'
import { NoteDraftContext, usePane } from './context.js'
import { useKeepFocus } from './focus.js'

/** After the note box closes, focus goes back to "Request changes" (focus rescue, P6-2a). */
const NOTE_ALT: Readonly<Record<string, string>> = { cancelnote: 'changes', sendnote: 'changes' }

export interface NowCardProps {
  now: NowView
  /** The section's own data-aidlc-id: 'r-now' in both layouts. */
  id?: string
}

/** A path that wraps only at "/" (each folder and the file name stay whole). */
export function PathText({ segments }: { segments: readonly string[] }) {
  return <>{segments.map((s, i) => <Fragment key={i}>{i > 0 && <wbr />}<span className={cx('seg')}>{s}</span></Fragment>)}</>
}

/**
 * The note box after "Request changes" (mounted while it is open). The text lives in the pane's note draft,
 * so it is still there when the box opens again after a view switch.
 */
function NoteBox({ note, noteId, noteRef }: { note: NonNullable<NowView['note']>; noteId: string; noteRef: RefObject<HTMLTextAreaElement> }) {
  const pane = usePane()
  const draft = useContext(NoteDraftContext)
  // the note is on its way to the host: nothing in the box changes it or closes it until the answer is in,
  // so Cancel cannot empty a note whose send may still be refused
  const busy = note.busy
  const [text, setText] = useState(() => draft?.current ?? '')
  const blank = text.trim() === ''
  return (
    <div className={cx('nc-note')}>
      <label className={cx('sr')} htmlFor={noteId}>{note.label}</label>
      <textarea
        ref={noteRef} id={noteId} {...aid('nc-ta')} rows={2} placeholder={note.placeholder} maxLength={NOTE_MAX} value={text} readOnly={busy}
        onChange={e => { setText(e.target.value); if (draft) draft.current = e.target.value }}
      />
      <div className={cx('nc-acts')} style={{ marginTop: 0 }}>
        <button type="button" className={cx('btn primary')} data-act="sendnote" disabled={blank || busy} onClick={() => { pane.act('sendnote', { note: text.trim() }) }}>{note.send}</button>
        <button type="button" className={cx('btn ghost')} data-act="cancelnote" disabled={busy} onClick={() => { pane.act('cancelnote') }}>{note.cancel}</button>
      </div>
    </div>
  )
}

export const NowCard = memo(function NowCard({ now, id = 'r-now' }: NowCardProps) {
  const pane = usePane()
  const engine = useMotion()
  const fresh = useFresh(now.key, engine)
  const noteRef = useRef<HTMLTextAreaElement>(null)
  const noteId = useId()
  const box = useRef<HTMLElement>(null)
  useKeepFocus(box, NOTE_ALT)
  const noteOpen = now.note?.open === true
  useEffect(() => { if (noteOpen) noteRef.current?.focus() }, [noteOpen])
  const kind = now.kind === 'loading' ? 'working' : now.kind
  const act = (a: NowActId, extra?: { approval?: string | null; path?: string | null; note?: string; label?: string }) => () => { pane.act(a, extra) }
  const showActs = now.actions.length > 0 || now.link !== null
  return (
    <section ref={box} className={cx('nowc')} {...aid(id)} data-ah="" data-kind={kind} aria-live="off" aria-label={SHELL.nowLabel} tabIndex={-1}>
      <div className={cx('nc-main')}>
        <div key={now.key} className={cx('nc-in', fresh && 'fresh')}>
          <div className={cx('nc-state')}><i className={cx('dot', now.dot)} /><span>{now.state}</span><span className={cx('clk')}>{now.time}</span></div>
          <h3 className={cx('nc-title')} title={now.title}>{now.title}</h3>
          {now.detail !== '' && <p className={cx('nc-detail')} title={now.detail}>{now.detail}</p>}
          {now.refs.length > 0 && (
            <div className={cx('nc-refs')}>
              {now.refs.map((r, i) => <button type="button" key={`${String(i)}:${r.path}`} className={cx('link')} data-act="openref" title={r.path} onClick={act('open-ref', { path: r.path })}><PathText segments={r.segments} /></button>)}
            </div>
          )}
          {now.stats.length > 0 && <div className={cx('nc-stats')}>{now.stats.map((s, i) => <div key={`${String(i)}:${s.label}`}><b>{s.value}</b>{s.label}</div>)}</div>}
          {now.command && (
            <div className={cx('nc-copy')}>
              <code>{now.command.text}</code>
              <button type="button" className={cx('btn ghost')} data-act="copycmd" aria-label={now.command.copyLabel} onClick={act('copycmd')}>{NOW.copy}</button>
            </div>
          )}
          {showActs && (
            <div className={cx('nc-acts')}>
              {now.actions.map(a => {
                const id = cardAct(now.key, a.id)
                return <button type="button" key={a.id} className={cx('btn', a.primary ? 'primary' : 'ghost')} data-act={DATA_ACT[id]} disabled={a.disabled} onClick={act(id, { approval: a.approval, label: a.label })}>{a.label}</button>
              })}
              {now.link && <button type="button" className={cx('link')} data-act={DATA_ACT[now.link.id]} onClick={act(now.link.id, { path: now.link.path })}>{now.link.label}</button>}
            </div>
          )}
          {now.fine !== null && <div className={cx('nc-fine')}>{now.fine}</div>}
        </div>
      </div>
      <div className={cx('nc-notebox')}>
        {now.note && <NoteBox note={now.note} noteId={noteId} noteRef={noteRef} />}
      </div>
      <div className={cx('nc-needs')}>
        {now.needs.needed ? <><b>{NOW.neededFromYou}</b> {now.needs.text}</> : now.needs.text}
      </div>
    </section>
  )
})
