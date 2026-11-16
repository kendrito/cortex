/**
 * Placeholder pane for the harness until A08a's `Pane` exists (A04 acceptance: "harness page builds
 * and mounts a placeholder pane"). It is not the design: it only proves the source, the actions stub
 * and the chat fixture end to end, with plain text from the contract.
 */

import { useMemo, useState, useSyncExternalStore } from 'react'
import type { NowCard } from '../src/contract/index.js'
import { CHAT_COPY } from '../src/pane/dev/chat-fixture.js'
import type { DevPaneProps } from '../src/pane/dev/props.js'

const box = { padding: '12px 16px', borderBottom: '.5px solid var(--line)' } as const

export function PlaceholderPane(props: DevPaneProps) {
  const { source, dev } = props
  const subscribe = useMemo(() => (fn: () => void) => source.subscribe(fn), [source])
  const subscribeChat = useMemo(() => (fn: () => void) => (dev === undefined ? () => undefined : dev.chat.subscribe(fn)), [dev])
  const input = useSyncExternalStore(subscribe, () => source.get())
  const chat = useSyncExternalStore(subscribeChat, () => dev?.chat.get() ?? null)
  const [draft, setDraft] = useState('')
  const s = input.snapshot
  const act = (a: NowCard['actions'][number]) => {
    const approval = s?.approvals.find(x => x.id === a.approval)
    if (a.id === 'approve' && approval !== undefined) void props.actions.approve(approval)
    else if (a.id === 'request-changes' && approval !== undefined) void props.actions.requestChanges(approval, '')
    else if (a.id === 'answer') props.actions.answerInChat()
    else if (a.id === 'resume' || a.id === 'continue' || a.id === 'raise-limit') void props.actions.resumeRun()
    else if (a.id === 'retry-kit') void props.actions.retryKit()
  }
  if (s === null) return <div className="aidlc-ph" data-aidlc-placeholder="loading" style={box}>Reading the plan</div>
  if (!s.session.active) return <div className="aidlc-ph" data-aidlc-placeholder="off" style={box}>AIDLC is off for this session <button className="aidlc-ph-btn" onClick={() => { props.actions.turnOn() }}>Turn on now</button></div>
  if (!s.workspace.installed) return <div className="aidlc-ph" data-aidlc-placeholder="notinit" style={box}>Set up AIDLC in {s.workspace.name} <button className="aidlc-ph-btn" onClick={() => { void props.actions.setup(false) }}>Set up AIDLC</button></div>
  const tasks = s.tasks ?? []
  const c = s.campaign
  return (
    <div className="aidlc-ph" data-aidlc-placeholder="pane" style={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1, overflow: 'auto' }}>
      <div style={box}><b>{s.workspace.name}</b> <span className="h-muted">placeholder pane, rev {s.rev}, phase {s.run?.phase ?? 'none'}, {s.run?.state ?? 'no run'}</span></div>
      {s.now !== null && (
        <section style={box} aria-label="Now">
          <b>{s.now.title}</b>
          {s.now.detail !== '' && <p style={{ margin: '4px 0' }}>{s.now.detail}</p>}
          {s.now.actions.map(a => <button key={a.id} className="aidlc-ph-btn" style={{ marginRight: 8, textDecoration: 'underline' }} onClick={() => { act(a) }}>{a.label}</button>)}
        </section>
      )}
      {c !== null && <div style={box}>{c.pair.from} to {c.pair.to}: {c.totals.verified + c.totals.integrated} verified, {c.active.length} in flight, {c.parked.length} parked</div>}
      <ul style={{ ...box, margin: 0, listStyle: 'none' }}>
        {tasks.map(t => <li key={t.id}>{t.id} {t.title}: {t.status}</li>)}
        {input.tree?.children.map(a => <li key={a.id} className="h-muted">{a.label}: {a.activity?.text ?? ''}</li>)}
      </ul>
      {input.host.fullscreen && chat !== null && (
        <section style={box} aria-label={CHAT_COPY.region}>
          <div><b>{CHAT_COPY.who}</b> <span className="h-muted">{chat.status}</span></div>
          {chat.items.map(i => <div key={i.key}>{i.kind === 'tool' ? i.name : i.kind === 'user' ? `${i.text}${i.queued ? ` (${CHAT_COPY.queued})` : ''}` : i.kind === 'assistant' ? i.text : i.title}</div>)}
          <form onSubmit={e => { e.preventDefault(); if (props.dev?.chat.send(draft) !== null) setDraft('') }}>
            <label className="h-sr" htmlFor="aidlc-ph-chat">{CHAT_COPY.label}</label>
            <textarea id="aidlc-ph-chat" rows={1} placeholder={CHAT_COPY.placeholder} value={draft} onChange={e => { setDraft(e.target.value) }} />
            <button type="submit" disabled={draft.trim() === ''}>{CHAT_COPY.send}</button>
            <div className="h-muted">{CHAT_COPY.hint}</div>
          </form>
        </section>
      )}
    </div>
  )
}
