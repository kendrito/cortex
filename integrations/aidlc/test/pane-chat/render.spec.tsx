/**
 * The mini chat element by element (FINAL-DESIGN 5.10, MASTER-PLAN A.7 and A21's acceptance), in jsdom
 * with React: header orb, ring and status word; tool rows; approval and question rows; the streaming
 * caret; the top fade; pinned to the newest message with "Jump to latest"; the collapsed bar with the last
 * message and the run dot, person-only memory; the field (one to five lines, Enter and Shift+Enter, send
 * disabled while empty, Escape); "Queued"; the hint line; a dropped or pasted file shows the redirect and
 * registers nothing; one composer in the document and the main composer's draft, file picker and mirror
 * binding unchanged after open, send and close; the draft kept across updates, collapse and remounts; every
 * refused send (slash command, main composer busy, files, no conversation) says why under the field; the
 * run dot only for a new message of the same session, and at the pane start only for a harness replay that
 * the fixture marks as replayed while the narrow sheet was its bar (never for the history a pane opens with).
 */

import { env } from './dom-env.js'
import assert from 'node:assert/strict'
import { after, beforeEach, describe, it } from 'node:test'
import { act, useLayoutEffect, useState, type ReactElement } from 'react'
import { LiveChatBridge, LiveChatHost, resetChatMemory, setDraftOf, type ChatSliceLike, type MiniChatItem, type NodeLike } from '../../src/pane/chat/index.js'
import { CHAT } from '../../src/pane/model/index.js'
import { FOCUS_CHAT_EVENT, type DevChatHost } from '../../src/pane/dev/index.js'
import { assertChatClasses, ChatPane, chatRenders, click, FakeInput, feed, key, mount, sourceAt, StaticHost, typeInto, type Mounted } from './helpers.js'

after(() => { env.cleanup() })
beforeEach(() => { resetChatMemory() })

const C = (name: string): string => `aidlc-${name}`
const text = (el: Element | null): string => (el?.textContent ?? '').replace(/\s+/gu, ' ').trim()

function viewAt(query: string) { const at = sourceAt(query); const v = at.view(); at.dispose(); return v }

const AI = (key: string, t: string, more: Partial<Extract<MiniChatItem, { kind: 'assistant' }>> = {}): MiniChatItem => ({ kind: 'assistant', key, text: t, full: t, streaming: false, old: false, ...more })
const YOU = (key: string, t: string, queued = false): MiniChatItem => ({ kind: 'user', key, text: t, queued })

async function withChat(opts: { host?: StaticHost | LiveChatHost | null; query?: string; mode?: 'full' | 'box' | 'sheet'; session?: string; extra?: ReactElement }, fn: (m: Mounted) => Promise<void>): Promise<void> {
  const view = viewAt(opts.query ?? 'scn=general&at=27&mode=full')
  const m = await mount(({ engine, probe }) => <ChatPane view={view} host={opts.host ?? null} sessionId={opts.session ?? 's1'} engine={engine} mode={opts.mode ?? 'box'} probe={probe} extra={opts.extra ?? null} />)
  try { await fn(m) } finally { await m.unmount() }
}

/**
 * The footer's live region: one element for the field's life, role status, always in the document. The
 * visible line under the field carries no role, so a reason is announced once.
 */
function sayAt(m: Mounted): HTMLElement {
  const all = m.qa('[role="status"]')
  assert.equal(all.length, 1, 'one live region in the chat')
  const say = m.q('mc-say')
  assert.equal(all[0], say)
  assert.ok(say.classList.contains(C('sr')), 'visually hidden')
  assert.equal(say.getAttribute('aria-live'), 'polite')
  return say
}

interface Drawn { sid: string; notice: string | null; say: string }
/** Records, in the layout pass of every commit that changes `sid`, the refusal line and the live region as drawn. */
function FirstCommit({ sid, out }: { sid: string; out: Drawn[] }): null {
  useLayoutEffect(() => {
    const doc = env.window.document
    out.push({ sid, notice: doc.querySelector('[data-notice]')?.getAttribute('data-notice') ?? null, say: doc.querySelector('[data-aidlc-id="mc-say"]')?.textContent ?? '' })
  }, [sid, out])
  return null
}

/** Instance geometry for a scroll box (jsdom has no layout). */
function geometry(el: HTMLElement, g: { client: number; height: () => number }): { top: number } {
  const st = { top: 0 }
  Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => g.client })
  Object.defineProperty(el, 'scrollHeight', { configurable: true, get: g.height })
  Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => st.top, set: (v: number) => { st.top = Math.max(0, Math.min(v, g.height() - g.client)) } })
  return st
}

describe('header: orb, ring and status word (from the pane view)', () => {
  for (const [query, ring, word] of [
    ['scn=general&at=10&mode=full', 's-waiting', 'waiting for you'],
    ['scn=general&at=27&mode=full', 's-running', 'working'],
    ['scn=finished&mode=full', '', 'idle'],
  ] as const) {
    it(`${query}: ${word}`, async () => {
      await withChat({ query, host: null }, async m => {
        const orb = m.q('mc-orb')
        assert.ok(orb.classList.contains(C('orb')) && orb.classList.contains(C('sm')), '22 px orb')
        if (ring) assert.ok(orb.classList.contains(C(ring)), `ring ${ring}`)
        else assert.equal(orb.className, `${C('orb')} ${C('sm')}`, 'done: no ring (mockup)')
        assert.equal(text(m.q('mc-st')), word)
        assert.equal(text(m.host.querySelector(`.${C('who')}`)), 'Orchestrator')
        assert.ok(orb.querySelector('svg'), 'the orchestrator glyph')
      })
    })
  }
  it('paused: the paused ring and word', async () => {
    const v = viewAt('scn=paused&mode=full')
    await withChat({ query: 'scn=paused&mode=full' }, async m => {
      assert.equal(text(m.q('mc-st')), v.chat.status)
      if (v.chat.orb === 'paused') assert.ok(m.q('mc-orb').classList.contains(C('s-paused')))
    })
  })
})

describe('the list', () => {
  it("the fixture at the design approval: the mockup's tool row and its two orchestrator lines, the older in ink-2", async () => {
    const at = sourceAt('scn=general&at=10&mode=full')
    const view = at.view()
    const m = await mount(({ engine }) => <ChatPane view={view} devChat={at.chat} sessionId="s1" engine={engine} mode="box" />)
    try {
      const rows = m.qa(`[data-aidlc-id="mc-b"] > *`)
      const fx = at.chat.get()!
      assert.deepEqual(rows.map(r => r.className), [C('cm-tool'), `${C('cm-orch')} ${C('old')}`, C('cm-orch')])
      assert.equal(text(rows[0]!), 'aidlc_status')
      assert.equal(text(rows[2]!), (fx.items[2] as { text: string }).text)
      assert.equal(text(m.q('mc-last')), fx.last, "the bar's line is the last orchestrator message")
      assert.equal(m.qa(`.${C('cm-ask')}`).length, 0, 'the harness shows no approval row (DEVIATIONS 7)')
      const b = m.q('mc-b')
      assert.equal(b.getAttribute('role'), 'log'); assert.equal(b.getAttribute('aria-live'), 'polite')
      assert.equal(b.getAttribute('aria-label'), 'Conversation with the orchestrator')
      assert.ok(b.hasAttribute('data-window-drag-exclude'), 'scroll viewports are excluded from window drags')
    } finally { await m.unmount(); at.dispose() }
  })

  it('tool rows: one line with the name and argument summary, a status dot, never output', async () => {
    const host = new StaticHost(feed([
      { kind: 'tool', key: 't:1', name: 'read', summary: 'writer.ts', status: 'ok' },
      { kind: 'tool', key: 't:2', name: 'bash', summary: 'Run the export tests', status: 'running' },
      { kind: 'tool', key: 't:3', name: 'aidlc_check', summary: 'G-IMP', status: 'failed' },
    ]))
    await withChat({ host }, async m => {
      const rows = m.qa(`.${C('cm-tool')}`)
      assert.deepEqual(rows.map(text), ['read writer.ts', 'bash Run the export tests', 'aidlc_check G-IMP'])
      assert.deepEqual(rows.map(r => r.querySelector('i')!.className), ['', C('run'), C('bad')])
      // the mockup draws a finished call's dot as a bare `<i></i>`: no class attribute at all, not `class=""`
      assert.equal(rows[0]!.querySelector('i')!.hasAttribute('class'), false, "a done row's dot has no class attribute")
      assert.equal(rows[0]!.innerHTML.startsWith('<i></i>'), true, rows[0]!.innerHTML)
      // a running call that finishes loses its class attribute in place (same row, same dot element)
      const dot = rows[1]!.querySelector('i')!
      await act(async () => { host.set(feed([host.feed!.items[0]!, { kind: 'tool', key: 't:2', name: 'bash', summary: 'Run the export tests', status: 'ok' }, host.feed!.items[2]!])) })
      const next = m.qa(`.${C('cm-tool')}`)
      assert.equal(next[1], rows[1], 'the row is updated in place')
      assert.equal(next[1]!.querySelector('i'), dot)
      assert.equal(dot.hasAttribute('class'), false, 'the finished dot has no class attribute')
    })
  })

  it('approvals and questions are one compact row: the title and "Review", which focuses the Now card', async () => {
    const host = new StaticHost(feed([AI('a:1', 'The design is ready.')]), true)
    const view = viewAt('scn=general&at=10&mode=full')
    assert.equal(view.now?.kind, 'approval')
    await withChat({ host, query: 'scn=general&at=10&mode=full' }, async m => {
      const ask = m.qa(`.${C('cm-ask')}`)
      assert.equal(ask.length, 1)
      assert.ok(text(ask[0]!).startsWith(view.now!.title))
      const review = ask[0]!.querySelector('button')!
      assert.equal(text(review), 'Review'); assert.equal(review.dataset.act, 'review')
      assert.equal(ask[0]!.querySelectorAll('button').length, 1, 'no approve or reject buttons inside the chat')
      await click(review)
      assert.equal(env.window.document.activeElement?.id, 'now-primary')
    })
    const q = viewAt('scn=question&mode=full')
    if (q.now?.kind === 'question') {
      await withChat({ host: new StaticHost(feed([]), true), query: 'scn=question&mode=full' }, async m => {
        const ask = m.qa(`.${C('cm-ask')}`)
        assert.equal(ask.length, 1); assert.ok(text(ask[0]!).includes(q.now!.title))
      })
    } else assert.fail('the question scenario has a question Now card')
  })

  it('the newest message streams with a caret; the caret goes when it is complete', async () => {
    const host = new StaticHost(feed([AI('a:1', 'Done'), AI('a:2', 'Writi', { streaming: true, full: 'Writing' })]))
    await withChat({ host }, async m => {
      const last = m.qa(`.${C('cm-orch')}`).at(-1)!
      const caret = last.querySelector(`.${C('caret')}`)
      assert.ok(caret); assert.equal(caret.getAttribute('aria-hidden'), 'true')
      // P6-13, R2-4: the log ROOT is busy while a reply streams (Chromium ignores a busy row inside a live
      // region), no row carries the attribute, and nothing is said until the reply is complete
      const b = m.q('mc-b')
      assert.equal(b.getAttribute('role'), 'log'); assert.equal(b.getAttribute('aria-live'), 'polite')
      assert.equal(b.getAttribute('aria-busy'), 'true', 'the log root is busy while a reply streams')
      assert.equal(m.qa(`.${C('cm-orch')}[aria-busy]`).length, 0, 'no row carries aria-busy')
      assert.equal(text(sayAt(m)), '', 'nothing is said while it streams')
      const rowsBefore = m.qa(`[data-aidlc-id="mc-b"] > *`)
      // the order of the list's DOM changes: the last words and the caret change while the root is still
      // busy (the commit that completes the reply keeps it), then busy goes in a later commit
      const seen: string[] = []
      const note = (recs: MutationRecord[]): void => { for (const r of recs) seen.push(r.type === 'attributes' ? `busy:${String(r.oldValue)}` : 'content') }
      const mo = new env.window.MutationObserver(note)
      mo.observe(b, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['aria-busy'], attributeOldValue: true })
      await act(async () => { host.set(feed([host.feed!.items[0]!, AI('a:2', 'Writing')])) })
      note(mo.takeRecords()); mo.disconnect()
      const off = seen.indexOf('busy:true')
      assert.ok(off > 0, `busy goes after the reply's last change: ${seen.join(', ')}`)
      assert.ok(seen.slice(0, off).includes('content'), 'the last words land while the log is still busy')
      assert.equal(seen.filter(x => x.startsWith('busy:')).length, 1, 'busy is removed once, never set again')
      assert.equal(m.qa(`.${C('caret')}`).length, 0)
      assert.equal(m.qa(`[aria-busy]`).length, 0, 'aria-busy goes once the reply completes')
      assert.equal(text(sayAt(m)), 'Writing', 'the whole reply is said once by the status region')
      const rowsAfter = m.qa(`[data-aidlc-id="mc-b"] > *`)
      assert.equal(rowsAfter[0], rowsBefore[0], 'rows are keyed: updated in place, not redrawn')
      assert.equal(rowsAfter[1], rowsBefore[1])
    })
  })

  it("R2-4: a streamed reply is said once, whole, as one plain line; history and a reply that arrives complete are left to the log", async () => {
    const host = new StaticHost(feed([AI('a:1', 'Earlier reply')]))
    await withChat({ host }, async m => {
      const say = sayAt(m)
      assert.equal(text(say), '', 'the history the chat opens with is not said')
      assert.equal(m.q('mc-b').hasAttribute('aria-busy'), false, 'a quiet log carries no aria-busy')
      // a reply that arrives complete: the polite log reads it; the status region stays empty, never busy
      await act(async () => { host.set(feed([AI('a:1', 'Earlier reply', { old: true }), AI('a:2', 'Arrived whole')])) })
      assert.equal(text(say), '', 'a complete new row is left to the log')
      assert.equal(m.q('mc-b').hasAttribute('aria-busy'), false)
      // a streamed reply with inline code over two lines
      const items = (): MiniChatItem[] => [AI('a:1', 'Earlier reply', { old: true }), AI('a:2', 'Arrived whole', { old: true })]
      await act(async () => { host.set(feed([...items(), AI('a:3', 'Run `pnpm', { streaming: true, full: '' })])) })
      assert.equal(m.q('mc-b').getAttribute('aria-busy'), 'true')
      await act(async () => { host.set(feed([...items(), AI('a:3', 'Run `pnpm test`\nthen push', { streaming: true, full: '' })])) })
      assert.equal(text(say), '', 'no chunk is said')
      await act(async () => { host.set(feed([...items(), AI('a:3', 'Run `pnpm test`\nthen push')])) })
      assert.equal(say.textContent, 'Run pnpm test then push', 'said whole, inline code without backticks, lines joined')
      assert.equal(sayAt(m), say, 'the same live region element')
      assert.equal(m.q('mc-b').hasAttribute('aria-busy'), false)
      // a later feed that changes nothing about the reply says nothing new
      const spoken = say.firstElementChild
      assert.ok(spoken)
      await act(async () => { host.set(feed([...items(), AI('a:3', 'Run `pnpm test`\nthen push', { old: true }), YOU('u:1', 'ok')])) })
      assert.equal(say.firstElementChild, spoken, 'not said again')
      // a successful send clears a refusal line, never a reply being said
      const t = m.q<HTMLTextAreaElement>('mc-t')
      await typeInto(t, 'Thanks')
      await key(t, 'Enter')
      assert.equal(t.value, '')
      assert.equal(say.textContent, 'Run pnpm test then push')
    })
  })

  it("R2-4: the same words completed twice are said twice (a new spoken node); a refusal replaces a reply", async () => {
    const host = new StaticHost(feed([]))
    await withChat({ host }, async m => {
      const say = sayAt(m)
      await act(async () => { host.set(feed([AI('a:1', 'Do', { streaming: true, full: '' })])) })
      await act(async () => { host.set(feed([AI('a:1', 'Done')])) })
      const first = say.firstElementChild
      assert.ok(first); assert.equal(text(say), 'Done')
      await act(async () => { host.set(feed([AI('a:1', 'Done', { old: true }), AI('a:2', 'Do', { streaming: true, full: '' })])) })
      await act(async () => { host.set(feed([AI('a:1', 'Done', { old: true }), AI('a:2', 'Done')])) })
      assert.equal(text(say), 'Done')
      assert.notEqual(say.firstElementChild, first, 'a new node: a screen reader announces it again')
      const t = m.q<HTMLTextAreaElement>('mc-t')
      await typeInto(t, '/aidlc pause')
      await key(t, 'Enter')
      assert.equal(text(say), 'Commands go in the main chat', 'the newest thing to say wins')
    })
  })

  it("R2-4: another conversation starts a new watch: a reply seen streaming in one session is not said from another session's feed", async () => {
    const a = new StaticHost(feed([AI('a:1', 'Wri', { streaming: true, full: '' })]))
    const b = new StaticHost(feed([AI('a:1', 'Written')]))
    const view = viewAt('scn=general&at=27&mode=full')
    const el = (sid: string, host: StaticHost, engine: Mounted['engine'], probe: Mounted['probe']): ReactElement =>
      <ChatPane view={view} host={host} sessionId={sid} engine={engine} mode="box" probe={probe} extra={null} />
    const m = await mount(({ engine, probe }) => el('s1', a, engine, probe))
    try {
      assert.equal(m.q('mc-b').getAttribute('aria-busy'), 'true')
      await m.render(el('s2', b, m.engine, m.probe))
      assert.equal(text(m.q('mc-say')), '', 'the same key complete in the other session is not a completion')
      assert.equal(m.q('mc-b').hasAttribute('aria-busy'), false)
    } finally { await m.unmount() }
  })

  it('the fixture: a reply streams with a caret after a queued message', async () => {
    const at = sourceAt('scn=general&at=27&speed=1&mode=full')
    const view = at.view()
    const m = await mount(({ engine }) => <ChatPane view={view} devChat={at.chat} sessionId="s1" engine={engine} mode="box" />)
    try {
      const t = m.q<HTMLTextAreaElement>('mc-t')
      await typeInto(t, 'Keep the v1 exporter for a week')
      await key(t, 'Enter')
      const you = m.qa(`.${C('cm-you')}`).at(-1)!
      assert.ok(text(you).startsWith('Keep the v1 exporter for a week'))
      assert.equal(text(you.querySelector(`.${C('q')}`)), 'Queued', 'sent while the orchestrator works: Queued')
      await act(async () => { at.timers.advance(2200 + 28) })
      assert.equal(m.qa(`.${C('q')}`).length, 0, 'admitted: no longer queued')
      assert.ok(m.qa(`.${C('caret')}`).length >= 1, 'the reply streams with a caret')
    } finally { await m.unmount(); at.dispose() }
  })

  it('a hidden pane draws nothing new; the chat catches up once on return (D.1)', async () => {
    const host = new StaticHost(feed([AI('a:1', 'One')]))
    const view = viewAt('scn=general&at=27&mode=full')
    const el = (visible: boolean, engine: Parameters<typeof ChatPane>[0]['engine']) => <ChatPane view={view} host={host} sessionId="s1" engine={engine} mode="box" visible={visible} />
    const m = await mount(({ engine }) => el(true, engine))
    try {
      await m.render(el(false, m.engine))
      await act(async () => { host.set(feed([AI('a:1', 'One'), AI('a:2', 'Two')])) })
      assert.equal(m.qa(`.${C('cm-orch')}`).length, 1, 'hidden: still the old list')
      await m.render(el(true, m.engine))
      assert.equal(m.qa(`.${C('cm-orch')}`).length, 2, 'shown again: the new list')
    } finally { await m.unmount() }
  })

  it('inline code and line breaks; richer content offers "Open in chat"', async () => {
    const host = new StaticHost(feed([AI('a:1', 'Run `pytest -k export`\nthen ship', { rich: true })]))
    await withChat({ host }, async m => {
      const row = m.qa(`.${C('cm-orch')}`)[0]!
      assert.equal(text(row.querySelector('code')), 'pytest -k export')
      assert.equal(row.querySelectorAll('br').length, 1)
      const open = row.querySelector<HTMLElement>('[data-act="openchat"]')!
      assert.equal(text(open), 'Open in chat')
      await click(open)
      assert.equal(host.opened, 1)
    })
  })

  it("L9-aw1: a reply's markdown marks are taken out (bold, em, heading, link); an unclosed mark stays as written while it streams", async () => {
    const items = (): MiniChatItem[] => [
      AI('a:1', '## Plan\nclick **Set up AIDLC** in the *pane*, see [the guide](https://example.invalid/g)', { old: true }),
      YOU('u:1', 'is **this** kept?'),
    ]
    const host = new StaticHost(feed([...items(), AI('a:2', 'Result: **PASS', { streaming: true, full: '' })]))
    await withChat({ host }, async m => {
      const rows = m.qa(`.${C('cm-orch')}`)
      assert.equal(rows[0]!.innerHTML, 'Plan<br>click Set up AIDLC in the pane, see the guide', 'the heading keeps its own line')
      assert.equal(rows[0]!.querySelectorAll('strong, em, a, h2').length, 0, 'plain text, as the mockup draws it')
      assert.equal(text(m.qa(`.${C('cm-you')}`)[0]!), 'is **this** kept?', "the person's own words are drawn as typed")
      const streaming = m.qa(`.${C('cm-orch')}`).at(-1)!
      assert.equal(text(streaming), 'Result: **PASS', 'an unclosed marker stays plain while the reply streams')
      await act(async () => { host.set(feed([...items(), AI('a:2', 'Result: **PASS**, **Next:** `pnpm *test*`', { streaming: true, full: '' })])) })
      const done = m.qa(`.${C('cm-orch')}`).at(-1)!
      assert.equal(done, streaming, 'the same row, updated in place')
      assert.equal(text(done), 'Result: PASS, Next: pnpm *test*', 'closed marks go; code keeps every character')
      assert.equal(text(done.querySelector('code')), 'pnpm *test*')
      await act(async () => { host.set(feed([...items(), AI('a:2', 'Result: **PASS**, **Next:** `pnpm *test*`')], 'Result: **PASS**, **Next:**\n`pnpm *test*`')) })
      assert.equal(text(m.q('mc-last')), 'Result: PASS, Next: pnpm *test*', "the bar's line is plain text too")
      assert.equal(text(sayAt(m)), 'Result: PASS, Next: pnpm *test*', 'and so is the spoken line')
    })
  })

  it('requests/A20.md item 32: a partial whose turn ended interrupted loses its caret and the busy log; the words stay', async () => {
    const host = new LiveChatHost({ openInChat: () => undefined })
    const partial = (t: string) => ({ turn: 4, step: 2, blocks: [{ kind: 'text', text: t }] })
    const nodes: NodeLike[] = [{ kind: 'user', seq: 1, content: [{ type: 'text', text: 'Go' }], source: { kind: 'user' } }]
    await withChat({ host }, async m => {
      await act(async () => { host.update({ sessionId: 's1', slice: { nodes, partial: partial('Reading the kit'), runningCalls: [] }, running: true }) })
      const row = (): Element => m.qa(`.${C('cm-orch')}`).at(-1)!
      assert.ok(row().querySelector(`.${C('caret')}`), 'streams while the turn is open')
      assert.equal(m.q('mc-b').getAttribute('aria-busy'), 'true')
      const was = row()
      // the turn ends interrupted; the conversation still holds the partial (it was never committed)
      await act(async () => { host.update({ running: false }) })
      assert.equal(m.qa(`.${C('caret')}`).length, 0, 'no caret once the turn ended')
      assert.equal(row(), was, 'the same row, kept in place')
      assert.equal(text(row()), 'Reading the kit', 'the words that arrived stay')
      await act(async () => { await Promise.resolve() })
      assert.equal(m.qa('[aria-busy]').length, 0, 'the log is no longer busy')
      // a new turn of the same session streams again
      await act(async () => { host.update({ running: true, slice: { nodes, partial: { ...partial('Next'), turn: 5, step: 1 }, runningCalls: [] } }) })
      assert.ok(row().querySelector(`.${C('caret')}`))
    })
  })

  it('requests/A20.md item 32: a reply streaming when the orchestrator is paused or finished loses its caret; a reply of a newer turn streams with its caret', async () => {
    const base = viewAt('scn=general&at=27&mode=full')
    const go: NodeLike = { kind: 'user', seq: 1, content: [{ type: 'text', text: 'Go' }], source: { kind: 'user' } }
    for (const orb of ['paused', 'done'] as const) {
      const host = new LiveChatHost({ openInChat: () => undefined })
      const el = (o: 'running' | 'paused' | 'done', engine: Parameters<typeof ChatPane>[0]['engine']) => <ChatPane view={{ ...base, chat: { orb: o, status: o === 'paused' ? 'Paused' : o === 'done' ? 'idle' : 'working' } }} host={host} sessionId="s1" engine={engine} mode="box" />
      const m = await mount(({ engine }) => el('running', engine))
      try {
        const row = (k: string): Element | null => m.host.querySelector(`.${C('cm-orch')}[data-key="${k}"]`)
        await act(async () => { host.update({ sessionId: 's1', slice: { nodes: [go], partial: { turn: 3, step: 1, blocks: [{ kind: 'text', text: 'Half a sent' }] }, runningCalls: [] }, running: true }) })
        assert.equal(m.qa(`.${C('caret')}`).length, 1)
        // the run stops while the conversation still says turn 3 is open (its end was never published)
        await m.render(el(orb, m.engine))
        assert.equal(m.qa(`.${C('caret')}`).length, 0, `${orb}: no caret on the reply that was streaming`)
        assert.equal(text(row('a:3:1')), 'Half a sent')
        await act(async () => { await Promise.resolve() })
        assert.equal(m.qa('[aria-busy]').length, 0, `${orb}: the log is not busy`)
        const was = row('a:3:1')
        // a follow-up while the orb still says paused or done: its reply (turn 4) streams as the mockup types
        const nodes: NodeLike[] = [go, { kind: 'assistant', seq: 2, turn: 3, step: 1, blocks: [{ kind: 'text', text: 'Half a sent' }] }, { kind: 'user', seq: 3, content: [{ type: 'text', text: 'And now?' }], source: { kind: 'user' } }]
        await act(async () => { host.update({ slice: { nodes, partial: { turn: 4, step: 1, blocks: [{ kind: 'text', text: 'Next' }] }, runningCalls: [] }, running: true }) })
        assert.equal(m.qa(`.${C('caret')}`).length, 1, `${orb}: exactly one caret`)
        assert.ok(row('a:4:1')?.querySelector(`.${C('caret')}`), `${orb}: the caret is on the newer reply`)
        assert.equal(text(row('a:4:1')), 'Next')
        assert.equal(m.q('mc-b').getAttribute('aria-busy'), 'true', `${orb}: the log is busy while the newer reply streams`)
        assert.equal(row('a:3:1'), was, `${orb}: the turn-3 words keep their row`)
        assert.equal(text(row('a:3:1')), 'Half a sent')
        assert.equal(row('a:3:1')!.querySelector(`.${C('caret')}`), null, `${orb}: no caret on turn 3`)
        // the run goes on: still one caret, on the reply being written
        await m.render(el('running', m.engine))
        assert.equal(m.qa(`.${C('caret')}`).length, 1, 'running again: one caret')
      } finally { await m.unmount() }
    }
    // a run that goes on again gives the stuck reply its caret back (the captured set is cleared)
    {
      const host = new LiveChatHost({ openInChat: () => undefined })
      const el = (o: 'running' | 'paused', engine: Parameters<typeof ChatPane>[0]['engine']) => <ChatPane view={{ ...base, chat: { orb: o, status: o === 'paused' ? 'Paused' : 'working' } }} host={host} sessionId="s1" engine={engine} mode="box" />
      const m = await mount(({ engine }) => el('paused', engine))
      try {
        // already paused at mount: the reply streaming then is taken too
        await act(async () => { host.update({ sessionId: 's1', slice: { nodes: [go], partial: { turn: 3, step: 1, blocks: [{ kind: 'text', text: 'Half a sent' }] }, runningCalls: [] }, running: true }) })
        assert.equal(m.qa(`.${C('caret')}`).length, 0, 'paused when the log loads: no caret')
        await m.render(el('running', m.engine))
        assert.equal(m.qa(`.${C('caret')}`).length, 1, 'running again: the caret is back')
      } finally { await m.unmount() }
    }
    // the harness fixture types as the mockup does: a host without stopsWithRun keeps its caret
    const fixture = new StaticHost(feed([AI('a:1', 'Typ', { streaming: true, full: 'Typing' })]))
    const f = await mount(({ engine }) => <ChatPane view={{ ...base, chat: { orb: 'paused', status: 'Paused' } }} host={fixture} sessionId="s2" engine={engine} mode="box" />)
    try { assert.equal(f.qa(`.${C('caret')}`).length, 1) } finally { await f.unmount() }
  })
})

describe('scrolling', () => {
  it('the top 24 px fade once the list is scrolled; the bottom fades while more lies below', async () => {
    const host = new StaticHost(feed([AI('a:1', 'One')]))
    await withChat({ host }, async m => {
      const b = m.q('mc-b')
      const st = geometry(b, { client: 200, height: () => 600 })
      st.top = 100
      await act(async () => { b.dispatchEvent(new env.window.Event('scroll')) })
      assert.ok(b.classList.contains('aidlc-fade-t')); assert.ok(b.classList.contains('aidlc-fade-b'))
      st.top = 400
      await act(async () => { b.dispatchEvent(new env.window.Event('scroll')) })
      assert.ok(!b.classList.contains('aidlc-fade-b'), 'at the end: no bottom fade')
      st.top = 0
      await act(async () => { b.dispatchEvent(new env.window.Event('scroll')) })
      assert.ok(!b.classList.contains('aidlc-fade-t'), 'at the top: no top fade')
    })
  })

  it('pinned to the newest message unless the person scrolled up; then "Jump to latest"', async () => {
    const items: MiniChatItem[] = [AI('a:1', 'One')]
    const host = new StaticHost(feed(items))
    await withChat({ host }, async m => {
      const b = m.q('mc-b')
      const st = geometry(b, { client: 200, height: () => 100 * b.children.length })
      const jump = m.q('mc-jump')
      for (let i = 2; i <= 5; i++) { items.push(AI(`a:${String(i)}`, `Line ${String(i)}`)); await act(async () => { host.set(feed([...items])) }) }
      assert.equal(st.top, 300, 'pinned: at the end')
      assert.ok(!jump.classList.contains(C('on')))
      st.top = 0
      await act(async () => { b.dispatchEvent(new env.window.Event('scroll')) })
      assert.ok(jump.classList.contains(C('on')), 'scrolled up: Jump to latest')
      items.push(AI('a:6', 'Six')); await act(async () => { host.set(feed([...items])) })
      assert.equal(st.top, 0, 'reading older lines: the list does not move')
      assert.equal(text(jump), 'Jump to latest'); assert.equal(jump.dataset.act, 'jump')
      await click(jump)
      assert.equal(st.top, 400); assert.ok(!jump.classList.contains(C('on')))
    })
  })
})

describe('collapse: the 46 px bar', () => {
  it("the narrow sheet starts as its bar; the person's choice is remembered per session", async () => {
    const host = new StaticHost(feed([AI('a:1', 'The design is ready.')], 'The design is ready.'))
    await withChat({ host, mode: 'sheet' }, async m => {
      const box = m.q('r-chat'); const btn = m.q('mc-min')
      assert.ok(box.classList.contains(C('min')))
      assert.equal(btn.getAttribute('aria-label'), 'Expand the chat'); assert.equal(btn.getAttribute('aria-expanded'), 'false')
      assert.equal(text(m.q('mc-last')), 'The design is ready.', 'the bar shows the last message (one line, ellipsis by CSS)')
      assert.ok(m.q('mc-last').classList.contains(C('ell')))
      await click(btn)
      assert.ok(!box.classList.contains(C('min')))
      assert.equal(btn.getAttribute('aria-label'), 'Collapse the chat'); assert.equal(btn.getAttribute('aria-expanded'), 'true')
    })
    await withChat({ host, mode: 'sheet' }, async m => { assert.ok(!m.q('r-chat').classList.contains(C('min')), 'remembered: open') })
    await withChat({ host, mode: 'sheet', session: 's2' }, async m => { assert.ok(m.q('r-chat').classList.contains(C('min')), 'another session: its own') })
  })

  it('full screen: the person collapses to the bar (FullShell draws min); the run dot marks a new message', async () => {
    const items: MiniChatItem[] = [AI('a:1', 'First')]
    const host = new StaticHost(feed(items, 'First'))
    await withChat({ host, mode: 'full' }, async m => {
      const box = m.q('r-chat')
      // jsdom has no heights: fitRight squeezes the chat at once (not the person's choice)
      assert.ok(m.probe.squeezes.some(([sq]) => sq), 'squeezed for room')
      assert.equal(m.probe.wiring?.chatState.chatMin, false, 'a squeeze is not stored as a collapse')
      assert.ok(box.classList.contains('aidlc-min'))
      const unread = m.q('mc-unread')
      assert.ok(!unread.classList.contains(C('on'))); assert.equal(unread.getAttribute('aria-hidden'), 'true'); assert.equal(unread.getAttribute('aria-label'), null)
      items.push(AI('a:2', 'Second')); await act(async () => { host.set(feed([...items], 'Second')) })
      assert.ok(unread.classList.contains(C('on')), 'something arrived while it was a bar')
      assert.equal(unread.getAttribute('aria-label'), 'New message'); assert.equal(unread.getAttribute('role'), 'img'); assert.equal(unread.getAttribute('aria-hidden'), null)
      assert.equal(text(m.q('mc-last')), 'Second')
      await act(async () => { host.set(feed([...items], 'Second')) })   // a republication: nothing new
      await click(m.q('mc-min'))   // the person opens the squeezed chat: forced open, dot cleared
      assert.equal(m.probe.wiring?.chatState.chatForce, true)
      assert.ok(!unread.classList.contains(C('on')))
      assert.ok(!box.classList.contains('aidlc-min'), 'open while forced')
      await click(m.q('mc-min'))   // and collapses it: remembered
      assert.equal(m.probe.wiring?.chatState.chatMin, true)
      assert.ok(box.classList.contains('aidlc-min'))
    })
  })

  const aiNode = (turn: number, t: string): NodeLike => ({ kind: 'assistant', seq: turn, turn, step: 1, blocks: [{ kind: 'text', text: t }] })
  const log = (...nodes: NodeLike[]): ChatSliceLike => ({ nodes, partial: null, runningCalls: [] })

  /** Lets the start dot's microtask and the render it asks for land. */
  const drain = async (): Promise<void> => { await act(async () => { await Promise.resolve() }) }

  it('the run dot at the pane start (live host): the log the sheet opens with is history and lights nothing; only a later message does', async () => {
    const host = new LiveChatHost({ openInChat: () => undefined })
    const view = viewAt('scn=general&at=27&mode=full')
    const m = await mount(({ engine }) => <ChatPane view={view} host={host} sessionId="s1" engine={engine} mode="sheet" />)
    try {
      const unread = m.q('mc-unread')
      assert.ok(m.q('r-chat').classList.contains(C('min')), 'the sheet starts as its bar')
      await act(async () => { host.update({ sessionId: 's1', open: false, slice: log(aiNode(1, 'Hello')), running: false }) })
      await drain()
      assert.ok(!unread.classList.contains(C('on')), 'nothing while the log is still opening')
      await act(async () => { host.update({ open: true }) })
      await drain()
      assert.equal(text(m.q('mc-last')), 'Hello', 'the loaded log is drawn')
      assert.ok(!unread.classList.contains(C('on')), 'the log the pane opens with is not something that arrived while collapsed (FINAL-DESIGN 5.10)')
      await act(async () => { host.update({ slice: log(aiNode(1, 'Hello')) }) }); await drain()
      assert.ok(!unread.classList.contains(C('on')), 'a republication lights nothing')
      await act(async () => { host.update({ slice: log(aiNode(1, 'Hello'), aiNode(2, 'Next step')) }) }); await drain()
      assert.ok(unread.classList.contains(C('on')), 'a new message while it is a bar')
      await click(m.q('mc-min'))
      assert.ok(!unread.classList.contains(C('on')), 'cleared once open')
    } finally { await m.unmount(); host.dispose() }
  })

  /**
   * The harness fixture's chat host. The fixture marks a view replayed while the narrow sheet was its bar
   * with `startUnread` (requests/A21.md item 29, A04). While its views do not carry the field, this adds
   * `startUnread: true` (one wrapped object per fixture view, so an unchanged view stays the same object).
   */
  function harnessChat(chat: DevChatHost): DevChatHost {
    let from: object | null = null
    let made: ReturnType<DevChatHost['get']> = null
    return {
      get: () => {
        const v = chat.get()
        if (v === null || 'startUnread' in v) return v
        if (v !== from) { from = v; made = Object.assign({}, v, { startUnread: true }) }
        return made
      },
      subscribe: fn => chat.subscribe(fn),
      send: t => chat.send(t),
    }
  }

  it('the run dot at the pane start in the harness: the bar shows the dot (general-27 / translation-30 full 390x844, mockup at= boot)', async () => {
    for (const [scn, step] of [['general', 27], ['translation', 30]] as const) {
      const at = sourceAt(`scn=${scn}&at=${step}&mode=full`, { width: 390 })
      const view = at.view()
      const chat = harnessChat(at.chat)
      const m = await mount(({ engine }) => <ChatPane view={view} devChat={chat} sessionId="s1" engine={engine} mode="sheet" />)
      try {
        await drain()
        assert.equal((chat.get() as unknown as { startUnread?: boolean } | null)?.startUnread, true, `${scn}: the view says it was replayed while the sheet was its bar`)
        assert.ok(m.q('r-chat').classList.contains(C('min')), `${scn}: the sheet is its bar`)
        assert.ok(m.qa('.aidlc-cm-orch').length > 0, `${scn}: the replay holds orchestrator messages`)
        assert.ok(m.q('mc-unread').classList.contains(C('on')), `${scn}: the run dot (mockup #mc-unread.on)`)
      } finally { await m.unmount(); at.dispose() }
      resetChatMemory()
    }
  })

  // mockup lines 1129-1134: these scenarios replay before buildSkeleton, while chatMin is still false, so the
  // narrow sheet boots as its bar with no dot (the real fixture, no stub)
  for (const scn of ['finished', 'kit', 'paused', 'held', 'stale', 'question'] as const) {
    it(`the run dot at the pane start in the harness: scn=${scn} full 390x844 boots as the bar with no dot`, async () => {
      const at = sourceAt(`scn=${scn}&mode=full`, { width: 390 })
      const view = at.view()
      const m = await mount(({ engine }) => <ChatPane view={view} devChat={at.chat} sessionId="s1" engine={engine} mode="sheet" />)
      try {
        await drain()
        assert.ok(m.q('r-chat').classList.contains(C('min')), `${scn}: the sheet is its bar`)
        assert.ok(m.qa('.aidlc-cm-orch').length > 0, `${scn}: the history holds orchestrator messages`)
        const unread = m.q('mc-unread')
        assert.ok(unread.classList.contains(C('unread')), `${scn}: the dot element is drawn`)
        assert.ok(!unread.classList.contains(C('on')), `${scn}: no run dot (mockup boots with state.unread false)`)
      } finally { await m.unmount(); at.dispose() }
    })
  }

  it('the run dot: no start dot when the pane was drawn without a chat first (docked), only for a new message', async () => {
    // a first feed that would take the start dot (startUnread): the docked commit before it ends the start
    const host = new StaticHost({ ...feed([AI('a:1', 'Read beside the docked pane')], 'Read beside the docked pane'), startUnread: true })
    const view = viewAt('scn=general&at=27&mode=full')
    const el = (mode: 'none' | 'sheet', engine: Parameters<typeof ChatPane>[0]['engine']) => <ChatPane view={view} host={host} sessionId="s1" engine={engine} mode={mode} />
    const m = await mount(({ engine }) => el('none', engine))
    try {
      await m.render(el('sheet', m.engine)); await drain()
      const unread = m.q('mc-unread')
      assert.ok(m.q('r-chat').classList.contains(C('min')), 'the sheet is its bar')
      assert.ok(!unread.classList.contains(C('on')), 'entering full screen is not a new message')
      await act(async () => { host.set(feed([AI('a:1', 'Read beside the docked pane'), AI('a:2', 'New')], 'New')) }); await drain()
      assert.ok(unread.classList.contains(C('on')), 'a new message while it is a bar')
    } finally { await m.unmount() }
  })

  it('the run dot: a first commit drawn as the sheet and swapped to the right column before paint leaves no dot', async () => {
    const host = new StaticHost({ ...feed([AI('a:1', 'One'), AI('a:2', 'Two')], 'Two'), startUnread: true })   // would take the start dot as the sheet
    const view = viewAt('scn=general&at=27&mode=full')
    // the pane's first width measure: a layout-effect update in the first commit's task (Pane.tsx measure(true))
    function Measured({ engine, probe }: { engine: Parameters<typeof ChatPane>[0]['engine']; probe: Parameters<typeof ChatPane>[0]['probe'] }): ReactElement {
      const [mode, setMode] = useState<'sheet' | 'full'>('sheet')
      useLayoutEffect(() => { setMode('full') }, [])
      return <ChatPane view={view} host={host} sessionId="s1" engine={engine} mode={mode} probe={probe} />
    }
    const m = await mount(({ engine, probe }) => <Measured engine={engine} probe={probe} />)
    try {
      await drain()
      const box = m.q('r-chat')
      assert.ok(!box.classList.contains(C('sheet')), 'the right column')
      assert.ok(box.classList.contains(C('min')), 'squeezed for room (jsdom has no heights): a bar that would show a dot')
      assert.ok(!m.q('mc-unread').classList.contains(C('on')), 'the sheet of the first commit lights nothing')
      await act(async () => { host.set(feed([AI('a:1', 'One'), AI('a:2', 'Two'), AI('a:3', 'Three')], 'Three')) }); await drain()
      assert.ok(m.q('mc-unread').classList.contains(C('on')), 'a new message while it is a bar')
    } finally { await m.unmount() }
  })

  it("the run dot: a session switch while collapsed does not light it; the new session's next message does", async () => {
    const host = new LiveChatHost({ openInChat: () => undefined })
    const view = viewAt('scn=general&at=27&mode=full')
    const el = (sid: string, engine: Parameters<typeof ChatPane>[0]['engine']) => <ChatPane view={view} host={host} sessionId={sid} engine={engine} mode="sheet" />
    host.update({ sessionId: 's1', slice: log(aiNode(1, 'In s1')), running: false })
    const m = await mount(({ engine }) => el('s1', engine))
    try {
      const unread = m.q('mc-unread')
      // the pane switches first (the bridge still holds s1's log), then the bridge pushes s2's log
      await m.render(el('s2', m.engine))
      await act(async () => { host.update({ sessionId: 's2', slice: log(aiNode(1, 'In s2'), aiNode(2, 'Older s2 reply')) }) })
      assert.ok(!unread.classList.contains(C('on')), 'switching is not a new message')
      assert.equal(text(m.q('mc-last')), 'Older s2 reply')
      await act(async () => { host.update({ slice: log(aiNode(1, 'In s2'), aiNode(2, 'Older s2 reply'), aiNode(3, 'Fresh')) }) })
      assert.ok(unread.classList.contains(C('on')))
      // and back, in one render with the new log (a scenario switch in the harness)
      await act(async () => { host.update({ sessionId: 's1', slice: log(aiNode(1, 'In s1'), aiNode(4, 'Also new')) }) })
      await m.render(el('s1', m.engine))
      assert.ok(!unread.classList.contains(C('on')), 'switching back clears it and lights nothing')
    } finally { await m.unmount(); host.dispose() }
  })
})

describe('the field', () => {
  it('one to five lines; Enter sends, Shift+Enter adds a line; send disabled while empty', async () => {
    const host = new StaticHost(feed([]))
    await withChat({ host }, async m => {
      const t = m.q<HTMLTextAreaElement>('mc-t'); const send = m.q<HTMLButtonElement>('mc-send')
      Object.defineProperty(t, 'scrollHeight', { configurable: true, get: () => 19 * t.value.split('\n').length + 8 })
      assert.equal(t.getAttribute('placeholder'), 'Message the orchestrator')
      assert.equal(t.getAttribute('rows'), '1')
      assert.equal(text(m.host.querySelector(`label[for="${t.id}"]`)), 'Message the orchestrator', 'labelled')
      assert.ok(send.disabled); assert.equal(send.getAttribute('aria-label'), 'Send')
      await typeInto(t, '   ')
      assert.ok(send.disabled, 'blank is empty')
      await typeInto(t, 'Line 1')
      assert.equal(t.style.height, '28px'); assert.ok(!send.disabled)
      await typeInto(t, 'a\nb\nc')
      assert.equal(t.style.height, '65px')
      await typeInto(t, '1\n2\n3\n4\n5\n6\n7')
      assert.equal(t.style.height, '103px', 'five lines at most, then it scrolls')
      const shift = await key(t, 'Enter', { shiftKey: true })
      assert.ok(!shift.defaultPrevented, 'Shift+Enter: the browser adds the line'); assert.deepEqual(host.sent, [])
      await typeInto(t, 'Ship it')
      const enter = await key(t, 'Enter')
      assert.ok(enter.defaultPrevented)
      assert.deepEqual(host.sent, ['Ship it'])
      assert.equal(t.value, ''); assert.ok(send.disabled)
      assert.equal(t.style.height, '28px', 'back to one line')
      await typeInto(t, 'Click send')
      await click(send)
      assert.deepEqual(host.sent, ['Ship it', 'Click send'])
    })
  })

  it('a refused send keeps the text; Escape leaves the field for the chat header button and never reaches the pane', async () => {
    const host = new StaticHost(feed([]))
    host.result = { ok: false, reason: 'busy' }
    let paneSawEscape = false
    await withChat({ host }, async m => {
      m.host.addEventListener('keydown', e => { if (e.key === 'Escape' && !e.defaultPrevented) paneSawEscape = true })
      const t = m.q<HTMLTextAreaElement>('mc-t')
      await typeInto(t, 'Wait for me')
      await key(t, 'Enter')
      assert.equal(t.value, 'Wait for me')
      await act(async () => { t.focus() })
      assert.equal(env.window.document.activeElement, t)
      await key(t, 'Escape')
      const doc = env.window.document
      assert.notEqual(doc.activeElement, t)
      assert.notEqual(doc.activeElement, doc.body, 'focus never falls to the document body (P6-14)')
      assert.equal(doc.activeElement, m.q('mc-min'), 'the chat header button takes focus')
      assert.equal(paneSawEscape, false)
      assert.equal(t.value, 'Wait for me', 'the draft stays')
    })
  })

  it("Escape in the narrow sheet's field also lands on the chat header button", async () => {
    await withChat({ host: new StaticHost(feed([AI('a:1', 'One')])), mode: 'sheet' }, async m => {
      await click(m.q('mc-min'))
      const t = m.q<HTMLTextAreaElement>('mc-t')
      await act(async () => { t.focus() })
      assert.equal(env.window.document.activeElement, t)
      await key(t, 'Escape')
      assert.equal(env.window.document.activeElement, m.q('mc-min'))
    })
  })

  it('every refused send keeps the text and says why under the field, announced by one live region', async () => {
    const host = new StaticHost(feed([]))
    await withChat({ host }, async m => {
      const t = m.q<HTMLTextAreaElement>('mc-t')
      const hint = (): HTMLElement[] => m.qa(`.${C('mchat-hint')}`)
      const say = sayAt(m)
      assert.equal(text(say), '', 'mounted empty before any refusal')
      for (const [reason, line, open] of [['busy', CHAT.mainBusy, true], ['unavailable', CHAT.noConversation, false], ['files', CHAT.attachElsewhere, true]] as const) {
        host.result = { ok: false, reason }
        await typeInto(t, 'Keep me')
        await key(t, 'Enter')
        assert.equal(t.value, 'Keep me', `${reason}: the text stays`)
        const h = hint()
        assert.equal(h.length, 1, 'one line under the field')
        assert.equal(h[0]!.getAttribute('role'), null, 'the visible line is not a second live region'); assert.equal(h[0]!.dataset.notice, reason)
        assert.ok(text(h[0]!).startsWith(line), `${reason}: "${line}"`)
        assert.equal(h[0]!.querySelector('[data-act="openchat"]') !== null, open)
        assert.equal(sayAt(m), say, 'the same live region element, never re-mounted')
        assert.equal(text(say), line, `${reason}: announced`)
      }
      assert.equal(CHAT.mainBusy, 'Finish the message in the main chat first')
      assert.equal(CHAT.noConversation, 'No conversation to send to yet')
      host.result = { ok: true, queued: false }
      await key(t, 'Enter')
      assert.equal(t.value, '')
      assert.equal(text(hint()[0]!), "Goes to this session's main agent.", 'a sent message puts the hint back')
      assert.equal(text(sayAt(m)), '', 'and empties the live region')
    })
    await withChat({ host: null }, async m => {
      const t = m.q<HTMLTextAreaElement>('mc-t')
      await typeInto(t, 'Anyone there?')
      await key(t, 'Enter')
      assert.equal(t.value, 'Anyone there?')
      assert.equal(text(m.qa(`.${C('mchat-hint')}`)[0]!), CHAT.noConversation, 'no conversation connected')
    })
  })

  it('a slash command stays in the field: "Commands go in the main chat" with "Open in chat"; nothing is sent', async () => {
    const host = new StaticHost(feed([]))
    await withChat({ host }, async m => {
      const t = m.q<HTMLTextAreaElement>('mc-t')
      await typeInto(t, '/aidlc pause')
      await key(t, 'Enter')
      assert.deepEqual(host.sent, [], 'never handed to the conversation')
      assert.equal(t.value, '/aidlc pause')
      const h = m.qa(`.${C('mchat-hint')}`)[0]!
      assert.equal(h.dataset.notice, 'command')
      assert.ok(text(h).startsWith('Commands go in the main chat'))
      assert.equal(text(sayAt(m)), 'Commands go in the main chat')
      await click(h.querySelector('[data-act="openchat"]')!)
      assert.equal(host.opened, 1)
    })
  })

  it("a refusal line belongs to its session: the first commit after a switch draws the new field without it", async () => {
    const host = new StaticHost(feed([]))
    const view = viewAt('scn=general&at=27&mode=full')
    const seen: Drawn[] = []
    const el = (sid: string, engine: Mounted['engine'], probe: Mounted['probe']): ReactElement =>
      <ChatPane view={view} host={host} sessionId={sid} engine={engine} mode="box" probe={probe} extra={<FirstCommit sid={sid} out={seen} />} />
    const m = await mount(({ engine, probe }) => el('s1', engine, probe))
    try {
      const t = m.q<HTMLTextAreaElement>('mc-t')
      await typeInto(t, '/aidlc pause')
      await key(t, 'Enter')
      assert.equal(m.qa('[data-notice]')[0]?.dataset.notice, 'command', 'refused in s1')
      assert.equal(text(m.q('mc-say')), 'Commands go in the main chat')
      await m.render(el('s2', m.engine, m.probe))
      const first = seen.find(d => d.sid === 's2')
      assert.ok(first, 'the commit that switched was seen')
      assert.equal(first.notice, null, "no refusal line under the new session's field, not even in the switch's first commit")
      assert.equal(first.say, '', 'its live region mounts empty')
      assert.equal(m.q<HTMLTextAreaElement>('mc-t').value, '')
      assert.equal(m.qa('[data-notice]').length, 0)
      await m.render(el('s1', m.engine, m.probe))
      assert.equal(m.qa('[data-notice]').length, 0, 'switching back does not bring the line back')
      assert.equal(text(m.q('mc-say')), '')
      assert.equal(m.q<HTMLTextAreaElement>('mc-t').value, '/aidlc pause', "s1's refused text is still held")
    } finally { await m.unmount() }
  })

  it('an open question in the app: the message stays, "Answer the question in the main chat" with "Open in chat"; nothing is sent', async () => {
    const query = 'scn=question&mode=full'
    assert.equal(viewAt(query).now?.kind, 'question', 'the question scenario has a question Now card')
    const host = new StaticHost(feed([AI('a:1', 'Which date format?')]), true, false)   // the app's live host
    await withChat({ host, query }, async m => {
      const t = m.q<HTMLTextAreaElement>('mc-t')
      await typeInto(t, 'Use ISO dates')
      await key(t, 'Enter')
      assert.deepEqual(host.sent, [], 'never handed to the conversation (it would only queue while the run waits)')
      assert.equal(t.value, 'Use ISO dates', 'the text stays')
      const h = m.qa(`.${C('mchat-hint')}`)[0]!
      assert.equal(h.dataset.notice, 'question')
      assert.ok(text(h).startsWith(CHAT.answerElsewhere))
      assert.equal(CHAT.answerElsewhere, 'Answer the question in the main chat')
      assert.equal(text(sayAt(m)), CHAT.answerElsewhere)
      await click(h.querySelector('[data-act="openchat"]')!)
      assert.equal(host.opened, 1, '"Open in chat" leaves for the question composer')
      await click(m.q('mc-send'))
      assert.deepEqual(host.sent, [], 'the send button keeps it too')
      assert.equal(t.value, 'Use ISO dates')
    })
    // the same host with no question open sends as usual
    await withChat({ host, query: 'scn=general&at=27&mode=full' }, async m => {
      const t = m.q<HTMLTextAreaElement>('mc-t')
      await typeInto(t, 'Use ISO dates')
      await key(t, 'Enter')
      assert.deepEqual(host.sent, ['Use ISO dates'])
    })
  })

  it('an open question in the harness: the fixture host answers it from the chat (mockup sendChat)', async () => {
    const query = 'scn=question&mode=full'
    const host = new StaticHost(feed([AI('a:1', 'Which date format?')]), true, true)
    await withChat({ host, query }, async m => {
      const t = m.q<HTMLTextAreaElement>('mc-t')
      await typeInto(t, 'Use ISO dates')
      await key(t, 'Enter')
      assert.deepEqual(host.sent, ['Use ISO dates'])
      assert.equal(t.value, '')
      assert.equal(m.qa(`.${C('mchat-hint')}`)[0]!.dataset.notice, undefined)
    })
    const at = sourceAt(query)
    try {
      const view = at.view()
      const m = await mount(({ engine }) => <ChatPane view={view} devChat={at.chat} sessionId="s1" engine={engine} mode="box" />)
      try {
        const t = m.q<HTMLTextAreaElement>('mc-t')
        await typeInto(t, 'Use ISO dates')
        await key(t, 'Enter')
        assert.equal(t.value, '', 'the fixture host takes the answer (devChatHost answersQuestions)')
        assert.equal(m.qa(`.${C('mchat-hint')}`)[0]!.dataset.notice, undefined, 'no refusal line')
      } finally { await m.unmount() }
    } finally { at.dispose() }
  })

  it('the line under the field, once', async () => {
    await withChat({ host: new StaticHost(feed([])) }, async m => {
      const hints = m.qa(`.${C('mchat-hint')}`)
      assert.equal(hints.length, 1)
      assert.equal(text(hints[0]!), "Goes to this session's main agent.")
    })
  })

  it('"Queued" under a message that waits for a turn', async () => {
    const host = new StaticHost(feed([AI('a:1', 'Working'), YOU('q:1', 'Use UTC', true)]))
    await withChat({ host }, async m => {
      const you = m.qa(`.${C('cm-you')}`)[0]!
      assert.equal(text(you.querySelector(`.${C('q')}`)), 'Queued')
    })
  })

  it('the draft is kept across updates, collapse and leaving full screen, per session', async () => {
    const host = new StaticHost(feed([AI('a:1', 'One')]))
    await withChat({ host }, async m => {
      const t = m.q<HTMLTextAreaElement>('mc-t')
      await typeInto(t, 'half a thought')
      await act(async () => { host.set(feed([AI('a:1', 'One'), AI('a:2', 'Two')])) })
      assert.equal(t.value, 'half a thought', 'an update')
      await click(m.q('mc-min')); await click(m.q('mc-min'))
      assert.equal(m.q<HTMLTextAreaElement>('mc-t').value, 'half a thought', 'collapse and open')
    })
    await withChat({ host }, async m => { assert.equal(m.q<HTMLTextAreaElement>('mc-t').value, 'half a thought', 'unmounted and mounted again') })
    await withChat({ host, session: 's2' }, async m => { assert.equal(m.q<HTMLTextAreaElement>('mc-t').value, '', 'another session has its own draft') })
  })

  it('"Answer in chat" opens the chat and focuses the field (fixture event)', async () => {
    const at = sourceAt('scn=question&mode=full')
    const view = at.view()
    const m = await mount(({ engine }) => <ChatPane view={view} devChat={at.chat} sessionId="s1" engine={engine} mode="sheet" />)
    try {
      assert.ok(m.q('r-chat').classList.contains(C('min')))
      await act(async () => { env.window.dispatchEvent(new env.window.CustomEvent(FOCUS_CHAT_EVENT)); await new Promise(r => { setTimeout(r, 5) }) })
      assert.ok(!m.q('r-chat').classList.contains(C('min')))
      assert.equal(env.window.document.activeElement, m.q('mc-t'))
    } finally { await m.unmount(); at.dispose() }
  })
})

describe('files: text only in v1', () => {
  it('a dropped or pasted file shows "Attach files in the main chat" with "Open in chat"; nothing is attached or routed', async () => {
    const host = new StaticHost(feed([AI('a:1', 'One')]))
    let routed = 0
    const router = (e: Event): void => { if (!e.defaultPrevented) routed++ }   // the main composer's document paste route (file-intake.ts)
    env.window.document.addEventListener('paste', router)
    try {
      await withChat({ host }, async m => {
        assert.equal(m.qa('input[type="file"]').length, 0, 'no file intake')
        const files = { files: [{ name: 'a.png' }], types: ['Files'], items: [{ kind: 'file' }] }
        const over = new env.window.Event('dragover', { bubbles: true, cancelable: true }); Object.defineProperty(over, 'dataTransfer', { value: files })
        await act(async () => { m.q('mc-b').dispatchEvent(over) })
        assert.ok(over.defaultPrevented, 'the drop is taken here (the window never opens the file)')
        const drop = new env.window.Event('drop', { bubbles: true, cancelable: true }); Object.defineProperty(drop, 'dataTransfer', { value: files })
        await act(async () => { m.q('mc-b').dispatchEvent(drop) })
        assert.ok(drop.defaultPrevented)
        const hint = m.qa(`.${C('mchat-hint')}`)[0]!
        assert.equal(hint.dataset.notice, 'files')
        assert.ok(text(hint).startsWith('Attach files in the main chat'))
        assert.equal(text(sayAt(m)), 'Attach files in the main chat', 'announced by the live region')
        await click(hint.querySelector('[data-act="openchat"]')!)
        assert.equal(host.opened, 1)
        const paste = new env.window.Event('paste', { bubbles: true, cancelable: true }); Object.defineProperty(paste, 'clipboardData', { value: files })
        await act(async () => { m.q('mc-t').dispatchEvent(paste) })
        assert.ok(paste.defaultPrevented); assert.equal(routed, 0, 'the document route sees it handled')
        const plain = new env.window.Event('paste', { bubbles: true, cancelable: true }); Object.defineProperty(plain, 'clipboardData', { value: { files: [], types: ['text/plain'], items: [{ kind: 'string' }] } })
        await act(async () => { m.q('mc-t').dispatchEvent(plain) })
        assert.ok(!plain.defaultPrevented, 'text pastes as usual')
        assert.deepEqual(host.sent, [])
      })
    } finally { env.window.document.removeEventListener('paste', router) }
  })
})

describe('the main composer is never touched', () => {
  const slice: ChatSliceLike = { nodes: [{ kind: 'assistant', seq: 1, turn: 1, step: 1, blocks: [{ kind: 'text', text: 'Working on task 44.' }] }], partial: null, runningCalls: [] }
  function bridgeProps(input: FakeInput, spies: string[]) {
    const conv = { views: { get: (t: 'chat') => (t === 'chat' ? { legacy: slice } : undefined) } }
    return {
      useConversation: <S,>(sel: (c: typeof conv) => S): S => sel(conv),
      useSession: <S,>(sel: (s: { running: boolean }) => S): S => sel({ running: true }),
      useInput: input.useInput,
      inputActions: input.actions,
      // what a slot registration also receives: the mini chat must use none of it
      renderFactorySlot: () => { spies.push('renderFactorySlot'); return null },
    }
  }

  it('one composer in the pane; open, send and close leave the main draft, file picker and mirror binding as they were', async () => {
    const input = new FakeInput('half typed main draft')
    const spies: string[] = []
    const host = new LiveChatHost({ openInChat: () => { spies.push('openInChat') } })
    const p = bridgeProps(input, spies)
    const bridge = <LiveChatBridge host={host} {...p} />
    // open full screen
    await withChat({ host, extra: bridge }, async m => {
      assert.equal(m.qa('textarea').length, 1, 'one composer: the mini chat field; the factory is not mounted')
      assert.equal(text(m.qa(`.${C('cm-orch')}`)[0]!), 'Working on task 44.', 'the real conversation, compact')
      const t = m.q<HTMLTextAreaElement>('mc-t')
      await typeInto(t, 'Exempt service accounts')
      await key(t, 'Enter')
      assert.deepEqual(input.sent, [{ text: 'Exempt service accounts', attachments: [], mode: 'queue' }], 'sent down the session input')
      assert.equal(input.state.draft, 'half typed main draft')
      assert.equal(t.value, '')
    })
    // closed (left full screen): nothing changed in the main composer
    assert.equal(input.state.draft, 'half typed main draft')
    assert.deepEqual(input.shell, { mirror: 'main', filePicker: 'main' })
    assert.ok(input.calls.every(c => c === 'submit' || c.startsWith('setDraft:')), `only setDraft and submit: ${input.calls.join(', ')}`)
    assert.deepEqual(spies, [])
    // a queued message shows as Queued from the input queue
    input.patch({ queue: [{ id: 'm9', content: [{ type: 'text', text: 'Exempt service accounts' }] }] })
    await withChat({ host, extra: <LiveChatBridge host={host} {...bridgeProps(input, spies)} /> }, async m => {
      const you = m.qa(`.${C('cm-you')}`).at(-1)!
      assert.equal(text(you.querySelector(`.${C('q')}`)), 'Queued')
      assert.equal(m.qa(`.${C('cm-ask')}`).length, 0, 'no approval in this view')
    })
    assert.equal(input.state.draft, 'half typed main draft')
    host.dispose()
  })

  it("a sent message shows at once from the session's local echo, before the host admits it", async () => {
    const input = new FakeInput('')
    const host = new LiveChatHost({ openInChat: () => undefined })
    const conv = { views: { get: (t: 'chat') => (t === 'chat' ? { legacy: slice } : undefined) } }
    const session = { running: true, sessionId: 's1', openState: 'open', pendingSubmissions: [{ requestId: 'r1', placement: 'queued', text: 'Exempt service accounts' }], subagent: null }
    const props = {
      useConversation: <S,>(sel: (c: typeof conv) => S): S => sel(conv),
      useSession: <S,>(sel: (s: typeof session) => S): S => sel(session),
      useInput: input.useInput, inputActions: input.actions,
    }
    await withChat({ host, extra: <LiveChatBridge host={host} {...props} /> }, async m => {
      const you = m.qa(`.${C('cm-you')}`).at(-1)!
      assert.ok(text(you).startsWith('Exempt service accounts'))
      assert.equal(text(you.querySelector(`.${C('q')}`)), 'Queued')
      assert.equal(you.dataset.key, 'p:r1')
    })
    host.dispose()
  })

  it('the main composer holds files: the message is kept and the redirect shows', async () => {
    const input = new FakeInput('')
    input.patch({ attachmentIds: ['img1'] })
    const host = new LiveChatHost({ openInChat: () => undefined })
    await withChat({ host, extra: <LiveChatBridge host={host} {...bridgeProps(input, [])} /> }, async m => {
      const t = m.q<HTMLTextAreaElement>('mc-t')
      await typeInto(t, 'Ship it')
      await key(t, 'Enter')
      assert.equal(t.value, 'Ship it')
      assert.deepEqual(input.sent, [])
      assert.ok(text(m.qa(`.${C('mchat-hint')}`)[0]!).startsWith('Attach files in the main chat'))
    })
    host.dispose()
  })

  it('a draft restored from memory counts as busy for the right column (it never falls to its bar)', async () => {
    setDraftOf('s1', 'kept')
    const host = new StaticHost(feed([]))
    await withChat({ host }, async m => { assert.equal(m.probe.wiring?.chatState.busy, true) })
    resetChatMemory()
    await withChat({ host }, async m => { assert.equal(m.probe.wiring?.chatState.busy, false) })
  })
})

// last: the suites above run first (node:test runs a file's tests in order) and fill `chatRenders`
describe('every chat render', () => {
  it("only pane classes and no empty class attribute, over every state this suite drew", () => {
    const all = [...chatRenders]
    // the states the rule must have seen: tool rows done, running and failed, approval and question rows,
    // a queued message, a streaming reply, a refusal line under the field, the collapsed bar
    const seen = (re: RegExp): boolean => all.some(h => re.test(h))
    assert.ok(seen(/class="aidlc-cm-tool"[^>]*><i><\/i>/u), 'a done tool row')
    assert.ok(seen(/<i class="aidlc-run"><\/i>/u), 'a running tool row')
    assert.ok(seen(/<i class="aidlc-bad"><\/i>/u), 'a failed tool row')
    assert.ok(seen(/class="aidlc-cm-tool aidlc-cm-ask"/u), 'an approval or question row')
    assert.ok(seen(/class="aidlc-q"/u), 'a queued message')
    assert.ok(seen(/class="aidlc-caret"/u), 'a streaming reply')
    assert.ok(seen(/data-notice="/u), 'a refusal line')
    assert.ok(seen(/class="aidlc-unread aidlc-on"/u), 'the run dot')
    assert.ok(assertChatClasses(all) > 20)
  })
})
