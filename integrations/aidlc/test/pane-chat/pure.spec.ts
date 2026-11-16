/**
 * The mini chat's pure parts: tool summaries, compact text and inline code, the field's height rule, the
 * live feed (window, tool rows, streaming, queued, old, identity), the sender's draft swap down the session
 * input, the interface state (person-only collapse memory, squeeze, force, busy, unread) and the fixture
 * adapter.
 */

import './dom-env.js'
import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'
import { CHAT_MESSAGES, compactText, devChatHost, endStreams, streamingKeys, plainLine, REPLY_WATCH_MAX, speakable, watchReplies, type MiniChatItem, enterMode, feedFrom, fieldHeight, FIELD_MAX, FIELD_MIN, FOCUS_CHAT_EVENT, InputSender, inlineRuns, isCommand, LiveChatHost, MiniChatUi, resetChatMemory, setDraftOf, toolSummary, TOOL_RUN, type ChatSliceLike, type MiniChatFeed, type NodeLike, type PendingSubmissionLike } from '../../src/pane/chat/index.js'
import { CHAT } from '../../src/pane/model/index.js'
import { CHAT_COPY, FOCUS_CHAT_EVENT as DEV_FOCUS_CHAT_EVENT } from '../../src/pane/dev/index.js'
import { FakeInput } from './helpers.js'

const user = (seq: number, text: string, source: unknown = { kind: 'user' }): NodeLike => ({ kind: 'user', seq, content: [{ type: 'text', text }], source })
const ai = (seq: number, turn: number, step: number, text: string): NodeLike => ({ kind: 'assistant', seq, turn, step, blocks: [{ kind: 'text', text }] })
const tool = (seq: number, callId: string, name: string, args: unknown, isError = false): NodeLike => ({ kind: 'tool-result', seq, callId, call: { name, argsRaw: JSON.stringify(args) }, isError })
const slice = (nodes: NodeLike[], extra: Partial<ChatSliceLike> = {}): ChatSliceLike => ({ nodes, partial: null, runningCalls: [], ...extra })

describe('text', () => {
  it('a tool row shows the argument part only: a file name, a search pattern, a command description', () => {
    assert.equal(toolSummary('read', { file_path: 'C:\\repo\\src\\export\\writer.ts' }), 'writer.ts')
    assert.equal(toolSummary('edit', JSON.stringify({ path: '/w/src/a.ts', old: 'secret' })), 'a.ts')
    assert.equal(toolSummary('bash', { command: 'curl -H "Authorization: x" https://h', description: 'Run the export tests' }), 'Run the export tests')
    assert.equal(toolSummary('bash', { command: 'rm -rf /' }), '', 'a command line is never shown')
    assert.equal(toolSummary('grep', { pattern: 'invoice_export' }), 'invoice_export')
    assert.equal(toolSummary('aidlc_status', {}), '')
    assert.equal(toolSummary('aidlc_task', { id: 43 }), 'Task 43')
    assert.equal(toolSummary('read', '{"file_path": "C:/a/b.t'), '', 'arguments still streaming: the name alone')
    const long = toolSummary('subagent', { description: 'x'.repeat(200) })
    assert.ok(long.length <= 48 && long.endsWith('\u2026'), 'one line: a long summary is shortened')
  })

  it('inline code runs: closed spans only, a stream that has not closed its tick stays plain', () => {
    assert.deepEqual(inlineRuns('Run `pytest -k export` now'), [{ code: false, text: 'Run ' }, { code: true, text: 'pytest -k export' }, { code: false, text: ' now' }])
    assert.deepEqual(inlineRuns('Half `open'), [{ code: false, text: 'Half `open' }])
    assert.deepEqual(inlineRuns('a `` b'), [{ code: false, text: 'a `` b' }])
    assert.deepEqual(inlineRuns('a `` b `c`'), [{ code: false, text: 'a `` b ' }, { code: true, text: 'c' }], 'an empty pair is skipped whole')
    assert.deepEqual(inlineRuns('`a` and `b`'), [{ code: true, text: 'a' }, { code: false, text: ' and ' }, { code: true, text: 'b' }])
    assert.deepEqual(inlineRuns('x `y`'), [{ code: false, text: 'x ' }, { code: true, text: 'y' }])
  })

  it('L9-aw1: markdown marks of a reply are taken out; code spans keep every character; the person keeps theirs', () => {
    const line = (s: string): string => inlineRuns(s).map(r => (r.code ? `[${r.text}]` : r.text)).join('|')
    assert.equal(line('click **Set up AIDLC** now'), 'click Set up AIDLC now')
    assert.equal(line('**PASS** and __done__'), 'PASS and done')
    assert.equal(line('an *em* word, ***both***'), 'an em word, both')
    assert.equal(line('## Next steps'), 'Next steps')
    assert.equal(line('   ### Deep'), 'Deep')
    assert.equal(line('#1 is not a heading, nor is a#b'), '#1 is not a heading, nor is a#b')
    assert.equal(line('see [the guide](https://example.invalid/a?b=1) and ![logo](x.png)'), 'see the guide and logo')
    assert.equal(line('**Next:** run `pnpm *test*` then `a**b**`'), 'Next: run |[pnpm *test*]| then |[a**b**]')
    assert.equal(line('**bold `code` inside**'), 'bold |[code]| inside')
    assert.equal(line('[`aidlc.json`](file:///x)'), '[aidlc.json]')
    // left as written: not markdown, or not closed
    assert.equal(line('2 * 3 * 4 and * a bullet'), '2 * 3 * 4 and * a bullet')
    assert.equal(line('snake_case and file_name.ts and my__var__x'), 'snake_case and file_name.ts and my__var__x')
    assert.equal(line('**** and \\*not em\\*'), '**** and \\*not em\\*')
    assert.equal(line('** spaced **'), '** spaced **')
    assert.deepEqual(inlineRuns('the **person** typed `x`', false), [{ code: false, text: 'the **person** typed ' }, { code: true, text: 'x' }])
    assert.equal(plainLine('## Plan\n**PASS**: run `pnpm test`'), 'Plan PASS: run pnpm test')
  })

  it('L9-aw1: streaming is stable: an unclosed mark stays plain until it closes', () => {
    const full = '## Plan: **PASS**, see *the* [guide](https://example.invalid/g) and `x`'
    const shown: string[] = []
    for (let n = 1; n <= full.length; n++) shown.push(inlineRuns(full.slice(0, n)).map(r => r.text).join(''))
    assert.equal(shown.at(-1), 'Plan: PASS, see the guide and x')
    assert.equal(inlineRuns('Result: **PA').map(r => r.text).join(''), 'Result: **PA', 'an open bold stays as written')
    assert.equal(inlineRuns('Result: **PASS*').map(r => r.text).join(''), 'Result: **PASS*', 'half a closer stays as written')
    assert.equal(inlineRuns('see [guide](https://ex').map(r => r.text).join(''), 'see [guide](https://ex', 'an open link stays as written')
    assert.equal(inlineRuns('an *op').map(r => r.text).join(''), 'an *op')
    // with the marker characters and the link target set aside, every chunk's words extend the chunk before
    const words = (s: string): string => s.replace(/\]\([^)]*\)?/gu, '').replace(/[*#[\]()`!]/gu, '').replace(/\s+/gu, ' ').trim()
    for (let i = 1; i < shown.length; i++) {
      const a = words(shown[i - 1]!); const b = words(shown[i]!)
      assert.ok(b.startsWith(a), `chunk ${String(i)}: "${shown[i - 1]!}" then "${shown[i]!}"`)
    }
  })

  it('code blocks and diffs stay in the main chat (rich), the rest is kept', () => {
    assert.deepEqual(compactText('Here is the fix:\n```diff\n- a\n+ b\n```\nApplied.'), { text: 'Here is the fix:\nApplied.', rich: true })
    assert.deepEqual(compactText('Plain\n\n\n\nline'), { text: 'Plain\n\nline', rich: false })
  })

  it('the field grows from one line (28 px) to five (103 px), then scrolls', () => {
    assert.equal(FIELD_MIN, 28); assert.equal(FIELD_MAX, 103)
    assert.equal(fieldHeight(0), 28); assert.equal(fieldHeight(27), 28)
    for (let n = 1; n <= 5; n++) assert.equal(fieldHeight(19 * n + 8), Math.max(28, 19 * n + 8))
    assert.equal(fieldHeight(19 * 6 + 8), 103); assert.equal(fieldHeight(900), 103)
  })
})

describe('live feed', () => {
  it('maps the conversation to the compact list: person right, orchestrator text, tool rows, oldest messages dropped', () => {
    const nodes: NodeLike[] = []
    let seq = 1
    for (let i = 0; i < 6; i++) { nodes.push(user(seq++, `Q${String(i)}`)); nodes.push(ai(seq++, i + 1, 1, `A${String(i)}`)) }
    const f = feedFrom(slice(nodes), [])
    const msgs = f.items.filter(i => i.kind === 'user' || i.kind === 'assistant')
    assert.equal(msgs.length, CHAT_MESSAGES)
    assert.equal((msgs[0] as { text: string }).text, 'Q2', 'the last eight messages')
    assert.equal(f.last, 'A5')
    const lastAi = f.items.at(-1)!
    assert.ok(lastAi.kind === 'assistant' && !lastAi.old, 'the newest message is not old')
    assert.ok(f.items.filter(i => i.kind === 'assistant').slice(0, -1).every(i => i.kind === 'assistant' && i.old), 'every other orchestrator message is old')
  })

  it("a new person message makes the orchestrator's last message old (mockup: i < msgs.length - 1)", () => {
    const f = feedFrom(slice([ai(1, 1, 1, 'Hello'), user(2, 'Hi')]), [])
    const a = f.items[0]!
    assert.ok(a.kind === 'assistant' && a.old)
  })

  it('tool rows: one line with name and summary, never output; running, ok and failed; at most three in a row', () => {
    const nodes: NodeLike[] = [user(1, 'Go'), ai(2, 1, 1, 'Working on it')]
    for (let i = 0; i < 6; i++) nodes.push(tool(10 + i, `c${String(i)}`, 'read', { file_path: `/w/f${String(i)}.ts` }, i === 5))
    const f = feedFrom(slice(nodes, { runningCalls: [{ callId: 'c9', name: 'bash', phase: 'start', argsRaw: JSON.stringify({ description: 'Run tests', command: 'npm t' }) }] }), [])
    const tools = f.items.filter(i => i.kind === 'tool')
    assert.equal(tools.length, TOOL_RUN, 'a run of tool rows keeps its newest three')
    assert.deepEqual(tools.map(t => t.kind === 'tool' ? [t.name, t.summary, t.status] : null), [['read', 'f4.ts', 'ok'], ['read', 'f5.ts', 'failed'], ['bash', 'Run tests', 'running']])
    assert.ok(!JSON.stringify(f).includes('npm t'), 'no command line in the list')
  })

  it('a long tool-only stretch: a chunk builds at most TOOL_RUN tool rows and never parses an unchanged node twice (D.1)', () => {
    const body = 'x'.repeat(4000)   // aidlc_task_write and write calls carry whole file bodies
    const write = (seq: number, id: number): NodeLike => tool(seq, `w${String(id)}`, 'aidlc_task_write', { id, body })
    const nodes: NodeLike[] = [user(1, 'Port the exporter'), ai(2, 1, 1, 'Starting.')]
    for (let i = 0; i < 500; i++) nodes.push(write(10 + i, i))
    const chunk = (log: NodeLike[], text: string, more: Partial<ChatSliceLike> = {}): ChatSliceLike => slice(log, { partial: { turn: 2, step: 1, blocks: [{ kind: 'text', text }] }, ...more })
    const rows = (f: MiniChatFeed): string[] => f.items.map(i => (i.kind === 'tool' ? `${i.name} ${i.summary} ${i.status}` : i.kind === 'assistant' ? `ai ${i.text}${i.old ? ' old' : ''}${i.streaming ? ' streaming' : ''}` : i.kind === 'user' ? `you ${i.text}` : i.kind))
    const parse = JSON.parse.bind(JSON)
    let parses = 0
    JSON.parse = (text: string, reviver?: Parameters<typeof JSON.parse>[1]): unknown => {
      if (typeof text === 'string' && text.length > 1000) parses++
      return parse(text, reviver) as unknown
    }
    try {
      const a = feedFrom(chunk(nodes, 'Writ'), [])
      assert.ok(parses <= TOOL_RUN, `the first publication parses only the rows it keeps (${String(parses)})`)
      assert.deepEqual(rows(a), ['you Port the exporter', 'ai Starting. old', 'aidlc_task_write Task 497 ok', 'aidlc_task_write Task 498 ok', 'aidlc_task_write Task 499 ok', 'ai Writ streaming'])
      parses = 0
      const b = feedFrom(chunk(nodes, 'Writing the'), [], a)
      assert.ok(parses <= TOOL_RUN)
      assert.equal(parses, 0, 'a repeated publication (the next streaming chunk) parses nothing')
      assert.deepEqual(rows(b), ['you Port the exporter', 'ai Starting. old', 'aidlc_task_write Task 497 ok', 'aidlc_task_write Task 498 ok', 'aidlc_task_write Task 499 ok', 'ai Writing the streaming'])
      for (let i = 0; i < 5; i++) assert.equal(a.items[i], b.items[i], 'unchanged rows keep their object')
      // one more finished call: only the new node is parsed
      parses = 0
      const log = [...nodes, write(600, 500)]
      const c = feedFrom(chunk(log, 'Writing the'), [], b)
      assert.equal(parses, 1)
      assert.deepEqual(rows(c).slice(2), ['aidlc_task_write Task 498 ok', 'aidlc_task_write Task 499 ok', 'aidlc_task_write Task 500 ok', 'ai Writing the streaming'])
      // a call in flight: its arguments are parsed once while they stay the same, not once per chunk
      const running = { callId: 'w501', name: 'aidlc_task_write', phase: 'start', argsRaw: JSON.stringify({ id: 501, body }) }
      parses = 0
      const d = feedFrom(chunk(log, 'Writing the next', { runningCalls: [running] }), [], c)
      const e = feedFrom(chunk(log, 'Writing the next file', { runningCalls: [running] }), [], d)
      assert.equal(parses, 1)
      assert.deepEqual(rows(e).slice(-2), ['ai Writing the next file streaming', 'aidlc_task_write Task 501 running'])
      // the same log with no message after the run (the newest rows are tools): still the newest three
      parses = 0
      const f = feedFrom(slice(log, { runningCalls: [running] }), [])
      assert.ok(parses <= TOOL_RUN)
      assert.deepEqual(rows(f), ['you Port the exporter', 'ai Starting.', 'aidlc_task_write Task 499 ok', 'aidlc_task_write Task 500 ok', 'aidlc_task_write Task 501 running'])
    } finally { JSON.parse = parse }
  })

  it('a running call and its result share one key: the row updates in place', () => {
    const run = feedFrom(slice([user(1, 'Go')], { runningCalls: [{ callId: 'k', name: 'read', phase: 'preparing' }] }), [])
    const done = feedFrom(slice([user(1, 'Go'), tool(2, 'k', 'read', { path: 'a.ts' })]), [], run)
    assert.equal(run.items.at(-1)!.key, done.items.at(-1)!.key)
    assert.ok(done.items.at(-1)!.kind === 'tool')
  })

  it('the message being written streams (caret) under the same key the finished message gets', () => {
    const streaming = feedFrom(slice([user(1, 'Go')], { partial: { turn: 3, step: 2, blocks: [{ kind: 'text', text: 'Half a sent' }] } }), [])
    const s = streaming.items.at(-1)!
    assert.ok(s.kind === 'assistant' && s.streaming && s.text === 'Half a sent')
    assert.equal(streaming.last, 'Half a sent')
    const done = feedFrom(slice([user(1, 'Go'), ai(5, 3, 2, 'Half a sentence.')]), [], streaming)
    const d = done.items.at(-1)!
    assert.ok(d.kind === 'assistant' && !d.streaming && d.key === s.key)
  })

  it('requests/A20.md item 32: a partial stops streaming once its turn ended (the session stopped, or the log shows the end)', () => {
    const p = { turn: 4, step: 2, blocks: [{ kind: 'text', text: 'Reading the kit' }] }
    const last = (f: MiniChatFeed): MiniChatItem => f.items.at(-1)!
    const open = feedFrom(slice([user(1, 'Go')], { partial: p }), [], null, { running: true })
    const o = last(open)
    assert.ok(o.kind === 'assistant' && o.streaming, 'open turn: streams')
    const stopped = feedFrom(slice([user(1, 'Go')], { partial: p }), [], open, { running: false })
    const s = last(stopped)
    assert.ok(s.kind === 'assistant' && !s.streaming && s.text === 'Reading the kit' && s.key === o.key, 'interrupted: same row, words kept, no caret')
    assert.equal(stopped.last, 'Reading the kit')
    const streams = (more: NodeLike): boolean => { const it = last(feedFrom(slice([user(1, 'Go'), more], { partial: p }), [], null, { running: true })); return it.kind === 'assistant' && it.key === 'a:4:2' && it.streaming }
    const call = { name: 'read', argsRaw: '{}' }
    assert.equal(streams({ kind: 'turn-error', seq: 9, turn: 4, step: 2 }), false, 'the turn failed')
    assert.equal(streams({ kind: 'turn-max-tokens', seq: 9, turn: 4, step: 2 }), false, 'the turn hit its token limit')
    assert.equal(streams({ kind: 'tool-result', seq: 9, turn: 5, step: 1, callId: 'c', call }), false, 'a newer turn')
    assert.equal(streams({ kind: 'tool-result', seq: 9, turn: 4, step: 3, callId: 'c', call }), false, 'a later step of the turn')
    assert.equal(streams({ kind: 'tool-result', seq: 9, turn: 4, step: 2, callId: 'c', call }), true, "the step's own call: still open")
    assert.equal(streams(ai(9, 3, 7, 'Older turn')), true, 'an older turn: still open')
    assert.equal(streams({ kind: 'user', seq: 9, content: [{ type: 'text', text: 'more' }], source: { kind: 'user' } }), true, 'a node without a turn says nothing')
    const plain = last(feedFrom(slice([user(1, 'Go')], { partial: p }), []))
    assert.ok(plain.kind === 'assistant' && plain.streaming, 'no running flag (a feed without a session) counts as open')
  })

  it('requests/A20.md item 32: the host settles the partial when the session stops: one redraw, the row in place', () => {
    const h = new LiveChatHost({ openInChat: () => undefined })
    let n = 0
    h.subscribe(() => { n++ })
    h.update({ slice: slice([user(1, 'Go')], { partial: { turn: 4, step: 2, blocks: [{ kind: 'text', text: 'Half' }] } }), running: true })
    const a = h.get()!.items.at(-1)!
    assert.ok(a.kind === 'assistant' && a.streaming)
    assert.equal(n, 1)
    h.update({ running: false })
    const b = h.get()!.items.at(-1)!
    assert.ok(b.kind === 'assistant' && !b.streaming && b.key === a.key)
    assert.equal(n, 2, 'one redraw for the stop')
    h.update({ running: false })
    h.update({ slice: slice([user(1, 'Go'), ai(2, 1, 1, 'Ok')]), running: true })
    assert.equal(n, 3)
    h.update({ running: false })
    assert.equal(n, 3, 'a running change with no message being written redraws nothing')
    assert.equal(h.stopsWithRun, true, 'the app host stops a stream with the run')
  })

  it('endStreams: only the captured streaming replies settle, the same objects on every call; a list without them is returned as it is', () => {
    const quiet: MiniChatItem[] = [{ kind: 'assistant', key: 'a:1:1', text: 'x', full: 'x', streaming: false, old: false }]
    assert.equal(streamingKeys(quiet).size, 0, 'nothing streams: no keys')
    assert.equal(streamingKeys(quiet), streamingKeys([]), 'one shared empty set')
    assert.equal(endStreams(quiet, streamingKeys(quiet)), quiet)
    assert.equal(endStreams(quiet, new Set(['a:1:1'])), quiet, 'a captured key whose row no longer streams changes nothing')
    const tool: MiniChatItem = { kind: 'tool', key: 't', name: 'read', summary: '', status: 'running' }
    const reply: MiniChatItem = { kind: 'assistant', key: 'a:3:1', text: 'y', full: '', streaming: true, old: false }
    const keys = streamingKeys([tool, reply])
    assert.deepEqual([...keys], ['a:3:1'], 'the streaming reply is captured, the running tool is not')
    const live: MiniChatItem[] = [tool, reply]
    const once = endStreams(live, keys)
    assert.equal(endStreams(live, keys), once, 'the same list for the same input')
    assert.equal(once[0], tool, 'a tool row is untouched (a running call keeps its dot)')
    const r = once[1]!
    assert.ok(r.kind === 'assistant' && !r.streaming && r.text === 'y')
    assert.equal(endStreams([tool, reply], keys)[1], r, 'a settled row is made once per streaming row')
    // a reply of a newer turn, streaming after the capture, keeps streaming
    const next: MiniChatItem = { kind: 'assistant', key: 'a:4:1', text: 'z', full: '', streaming: true, old: false }
    const both = endStreams([tool, reply, next], keys)
    assert.equal(both[1], r, 'the captured reply is settled (the same settled row)')
    assert.equal(both[2], next, 'the newer reply is the same object, still streaming')
    const newer: MiniChatItem[] = [tool, next]
    assert.equal(endStreams(newer, keys), newer, 'a list whose only streaming reply was not captured comes back unchanged')
    // the captured reply growing while stopped (a new row object, the same key) is still settled
    const grown: MiniChatItem = { ...reply, text: 'y more' }
    const g = endStreams([grown], keys)[0]!
    assert.ok(g.kind === 'assistant' && !g.streaming && g.text === 'y more')
  })

  it('messages waiting for a turn are "Queued", after the rest', () => {
    const f = feedFrom(slice([ai(1, 1, 1, 'Working')]), [{ id: 'm1', content: [{ type: 'text', text: 'Keep the v1 exporter' }] }])
    const q = f.items.at(-1)!
    assert.ok(q.kind === 'user' && q.queued && q.text === 'Keep the v1 exporter' && q.key === 'q:m1')
  })

  it("only the person's own words: goal prompts, subagent results, context and commands stay in the main chat", () => {
    const f = feedFrom(slice([
      user(1, 'Mine'), user(2, 'Continue the goal', { kind: 'goal' }), user(3, 'Child done', { kind: 'subagent-settled' }),
      { kind: 'context', seq: 4, content: [{ type: 'text', text: 'AIDLC state' }] }, { kind: 'command', seq: 5 },
      { kind: 'steering', seq: 6, messageId: 'st1', content: [{ type: 'text', text: 'Steer this' }] },
      { kind: 'tool-result', seq: 7, callId: 'sub', parentCallId: 'p', call: { name: 'read', argsRaw: '{}' } },
    ]), [])
    assert.deepEqual(f.items.map(i => i.kind === 'user' ? i.text : i.kind), ['Mine', 'Steer this'])
  })

  it('code blocks and images leave the compact text and offer "Open in chat"', () => {
    const f = feedFrom(slice([{ kind: 'assistant', seq: 1, turn: 1, step: 1, blocks: [{ kind: 'text', text: 'See:\n```ts\nx()\n```' }, { kind: 'image' }] }]), [])
    const a = f.items[0]!
    assert.ok(a.kind === 'assistant' && a.text === 'See:' && a.rich === true)
  })

  it('identity: unchanged rows keep their object, an unchanged list keeps the feed (D.1)', () => {
    const nodes = [user(1, 'Go'), ai(2, 1, 1, 'One')]
    const a = feedFrom(slice(nodes, { partial: { turn: 2, step: 1, blocks: [{ kind: 'text', text: 'Tw' }] } }), [])
    const b = feedFrom(slice(nodes, { partial: { turn: 2, step: 1, blocks: [{ kind: 'text', text: 'Two' }] } }), [], a)
    assert.notEqual(a, b)
    assert.equal(a.items[0], b.items[0], "the person's row is the same object")
    assert.notEqual(a.items.at(-1), b.items.at(-1), 'only the streaming row changed')
    const c = feedFrom(slice(nodes, { partial: { turn: 2, step: 1, blocks: [{ kind: 'text', text: 'Two' }] } }), [], b)
    assert.equal(c, b, 'nothing changed: the same feed')
  })

  it('an empty conversation: no rows, the bar says "No messages yet"', () => {
    const f = feedFrom(null, undefined)
    assert.deepEqual(f.items, [])
    assert.equal(f.last, CHAT.noMessages)
  })

  it('the host notifies once per real change and not for a repeated publication', () => {
    const h = new LiveChatHost({ openInChat: () => undefined })
    let n = 0
    h.subscribe(() => { n++ })
    const s = slice([user(1, 'Go')])
    h.setConversation(s, false); h.setConversation(s, false); h.setConversation(slice([user(1, 'Go')]), false)
    assert.equal(n, 1)
    h.setConversation(slice([user(1, 'Go'), ai(2, 1, 1, 'Ok')]), true)
    assert.equal(n, 2)
    assert.equal(h.approvalRows, true, 'the app shows the compact approval and question rows')
    assert.equal(h.answersQuestions, false, 'the app answers a question in the question composer of the main chat')
  })

  const echo = (requestId: string, text: string, placement = 'transcript'): PendingSubmissionLike => ({ requestId, placement, text, attachments: [] })
  const you = (f: MiniChatFeed) => f.items.filter(i => i.kind === 'user').map(i => (i.kind === 'user' ? [i.key, i.text, i.queued] : null))

  it('a sent message shows at once from the local echo: "Queued" while it waits, in the conversation otherwise', () => {
    const base = [ai(1, 1, 1, 'Working')]
    const q = feedFrom(slice(base), [], null, { pending: [echo('r1', 'Keep the v1 exporter', 'queued')] })
    assert.deepEqual(you(q), [['p:r1', 'Keep the v1 exporter', true]])
    const t = feedFrom(slice(base), [], null, { pending: [echo('r2', 'Ship it')] })
    assert.deepEqual(you(t), [['p:r2', 'Ship it', false]])
    const st = feedFrom(slice(base), [], null, { pending: [echo('r3', 'Steer here', 'steering')] })
    assert.deepEqual(you(st), [['p:r3', 'Steer here', false]])
    const rich = feedFrom(slice(base), [], null, { pending: [{ requestId: 'r4', placement: 'transcript', text: 'See this', attachments: [{ type: 'image' }] }] })
    assert.ok(rich.items.some(i => i.kind === 'user' && i.rich === true), 'an echo with attachments offers "Open in chat"')
  })

  it('the echo hands its row to the queue row, then to the durable node: one row, same key, kept in place', () => {
    const base = [ai(1, 1, 1, 'Working')]
    const a = feedFrom(slice(base), [], null, { pending: [echo('r1', 'Use UTC', 'queued')] })
    const row = a.items.find(i => i.key === 'p:r1')!
    // the queue row arrives while the session still lists the echo: drawn once, the same object
    const b = feedFrom(slice(base), [{ id: 'm1', content: [{ type: 'text', text: 'Use UTC' }], source: { kind: 'user', rpcId: 'r1' } }], a, { pending: [echo('r1', 'Use UTC', 'queued')] })
    assert.deepEqual(you(b), [['p:r1', 'Use UTC', true]])
    assert.equal(b.items.find(i => i.key === 'p:r1'), row, 'the same row object: nothing redrawn')
    // admitted: the durable node carries the request id; the echo (if still listed) is dropped
    const c = feedFrom(slice([...base, user(2, 'Use UTC', { kind: 'user', rpcId: 'r1' })]), [], b, { pending: [echo('r1', 'Use UTC', 'queued')] })
    assert.deepEqual(you(c), [['p:r1', 'Use UTC', false]], 'no longer queued, still one row with the same key')
  })

  it('a conversation echo hides its own queue row (as the queue dock does); the node replaces the echo', () => {
    const base = [ai(1, 1, 1, 'Done')]
    const f = feedFrom(slice(base), [{ id: 'm1', content: [{ type: 'text', text: 'Next' }], source: { kind: 'user', rpcId: 'r9' } }], null, { pending: [echo('r9', 'Next')] })
    assert.deepEqual(you(f), [['p:r9', 'Next', false]])
    const g = feedFrom(slice([...base, user(2, 'Next', { kind: 'user', rpcId: 'r9' })]), [], f, { pending: [echo('r9', 'Next')] })
    assert.deepEqual(you(g), [['p:r9', 'Next', false]])
    assert.equal(g.items.filter(i => i.kind === 'user').length, 1)
  })

  it('the host feeds the echoes from the session and stamps the loaded source; one push, one redraw', () => {
    const h = new LiveChatHost({ openInChat: () => undefined })
    let n = 0
    h.subscribe(() => { n++ })
    h.update({ sessionId: 's1', open: false, slice: slice([ai(1, 1, 1, 'Hi')]), running: false })
    assert.equal(h.get()!.source, null, 'history still opening: no source yet')
    h.update({ open: true })
    assert.equal(h.get()!.source, 's1')
    const pending = [echo('r1', 'Hello there')]
    h.update({ pending, running: true })
    assert.deepEqual(you(h.get()!), [['p:r1', 'Hello there', false]])
    const before = n
    h.update({ pending, running: true, sessionId: 's1', open: true })
    assert.equal(n, before, 'the same values: no redraw')
    h.update({ sessionId: 's2', slice: slice([ai(5, 2, 1, 'Other')]), pending: [] })
    assert.equal(h.get()!.source, 's2')
    assert.equal(n, before + 1, 'one push, one redraw')
  })
})

describe('sending down the session input', () => {
  it('plain text: the main draft is swapped out and back in the same tick; nothing else is called', () => {
    const inp = new FakeInput('half typed main draft')
    const s = new InputSender(); s.setInput(inp.state, inp.actions)
    assert.deepEqual(s.send('  Keep the v1 exporter  '), { ok: true, queued: false })
    assert.deepEqual(inp.sent, [{ text: 'Keep the v1 exporter', attachments: [], mode: 'queue' }])
    assert.equal(inp.state.draft, 'half typed main draft', "the main composer's draft is unchanged")
    assert.deepEqual(inp.calls, ['setDraft:Keep the v1 exporter', 'submit', 'setDraft:half typed main draft'])
    assert.deepEqual(inp.shell, { mirror: 'main', filePicker: 'main' }, 'no binding is taken')
  })

  it('an empty main draft is not written back', () => {
    const inp = new FakeInput('')
    const s = new InputSender(); s.setInput(inp.state, inp.actions); s.running = true
    assert.deepEqual(s.send('Hi'), { ok: true, queued: true }, 'sent while the agent works: queued')
    assert.deepEqual(inp.calls, ['setDraft:Hi', 'submit'])
  })

  it('a slash command is never sent from the mini chat: nothing is called, the text stays', () => {
    const inp = new FakeInput('main')
    const s = new InputSender(); s.setInput(inp.state, inp.actions)
    assert.equal(isCommand('  /aidlc pause'), true); assert.equal(isCommand('a /b'), false)
    assert.deepEqual(s.send('/aidlc pause'), { ok: false, reason: 'command' })
    assert.deepEqual(s.send('  /model'), { ok: false, reason: 'command' })
    assert.deepEqual(inp.calls, []); assert.equal(inp.state.draft, 'main')
    assert.deepEqual(s.send('Plain again'), { ok: true, queued: false }, 'nothing is left waiting: the next message goes')
  })

  it('a claimed command in the main composer: Enter would run the claim with this text, so nothing is touched', () => {
    const inp = new FakeInput('/model ')
    inp.claim('model')
    const s = new InputSender(); s.setInput(inp.state, inp.actions)
    assert.deepEqual(s.send('Use the cheaper model'), { ok: false, reason: 'busy' })
    assert.deepEqual(inp.calls, []); assert.deepEqual(inp.claimRuns, [], 'the claim never ran with the mini chat text')
    assert.equal(inp.state.draft, '/model ', "the person's own draft and claim stay")
    inp.patch({ phase: 'plain' }); s.setInput(inp.state, inp.actions)
    assert.deepEqual(s.send('Now it goes'), { ok: true, queued: false }, 'plain again: the next send goes (nothing stuck)')
    assert.equal(inp.state.draft, '/model ')
  })

  it('a session switch: each send reads the state of the actions it goes to; nothing crosses sessions', () => {
    const a = new FakeInput('draft of A'); const b = new FakeInput('draft of B')
    const s = new InputSender()
    s.setInput(a.state, a.actions)
    assert.deepEqual(s.send('to A'), { ok: true, queued: false })
    s.setInput(b.state, b.actions)   // the bridge pushes the new session's state and actions together
    assert.deepEqual(s.send('to B'), { ok: true, queued: false }, 'the new session is not left busy')
    assert.deepEqual(a.sent.map(x => x.text), ['to A']); assert.deepEqual(b.sent.map(x => x.text), ['to B'])
    assert.equal(a.state.draft, 'draft of A'); assert.equal(b.state.draft, 'draft of B', "B never gets A's draft")
    assert.deepEqual(a.calls, ['setDraft:to A', 'submit', 'setDraft:draft of A'])
    assert.deepEqual(b.calls, ['setDraft:to B', 'submit', 'setDraft:draft of B'])
  })

  it('a main draft holding reference chips is never swapped (they would come back as plain text)', () => {
    const inp = new FakeInput('Look at src/a.ts please')
    inp.patch({ occurrences: [{ offset: 8, ref: 'file:src/a.ts' }] })
    const s = new InputSender(); s.setInput(inp.state, inp.actions)
    assert.deepEqual(s.send('Hi'), { ok: false, reason: 'busy' })
    assert.deepEqual(inp.calls, []); assert.equal(inp.state.occurrences.length, 1, 'the chips are untouched')
  })

  it('guards: empty, main composer busy, main composer holding files, no input yet', () => {
    const s = new InputSender()
    assert.deepEqual(s.send('x'), { ok: false, reason: 'unavailable' })
    const inp = new FakeInput('m'); s.setInput(inp.state, inp.actions)
    assert.deepEqual(s.send('   '), { ok: false, reason: 'empty' })
    inp.patch({ phase: 'submitting' }); s.setInput(inp.state, inp.actions)
    assert.deepEqual(s.send('x'), { ok: false, reason: 'busy' })
    inp.patch({ phase: 'adjudicating' }); s.setInput(inp.state, inp.actions)
    assert.deepEqual(s.send('x'), { ok: false, reason: 'busy' })
    inp.patch({ phase: 'plain', attachmentIds: ['img1'] }); s.setInput(inp.state, inp.actions)
    assert.deepEqual(s.send('x'), { ok: false, reason: 'files' })
    assert.deepEqual(inp.sent, [], "the main composer's files never leave with a mini chat message")
    assert.deepEqual(inp.state.attachmentIds, ['img1'])
  })

  it("delivery mode follows the main composer's Enter when the input face takes a mode", () => {
    assert.equal(enterMode('steer', true, true), 'steer')
    assert.equal(enterMode('steer', false, true), 'queue', 'idle: always queue')
    assert.equal(enterMode('steer', true, false), 'queue', 'a session that cannot be steered queues')
    assert.equal(enterMode('queue', true, true), 'queue')
    const inp = new FakeInput('')
    const s = new InputSender(); s.setInput(inp.state, inp.withSubmitAs())
    s.running = true; s.busyEnter = 'steer'
    assert.deepEqual(s.send('Steer now'), { ok: true, queued: false })
    s.busyEnter = 'queue'
    assert.deepEqual(s.send('Queue it'), { ok: true, queued: true })
    s.steeringAvailable = false; s.busyEnter = 'steer'
    s.send('Child session')
    assert.deepEqual(inp.calls.filter(c => c.startsWith('submitAs')), ['submitAs:steer', 'submitAs:queue', 'submitAs:queue'])
    assert.deepEqual(inp.sent.map(x => x.mode), ['steer', 'queue', 'queue'])
    const enter: string[] = []
    const t = new InputSender(); t.setInput(inp.state, { ...inp.actions, submitEnter: () => { enter.push('enter') } })
    t.send('Hi')
    assert.deepEqual(enter, ['enter'], "an Enter-equivalent entry applies the person's setting itself")
  })

  it('a send-with-content entry is used when the build has one: nothing is swapped', () => {
    const inp = new FakeInput('main')
    const direct: string[] = []
    const s = new InputSender(); s.setInput(inp.state, { ...inp.actions, send: (t: string) => { direct.push(t) } })
    assert.deepEqual(s.send('Hi'), { ok: true, queued: false })
    assert.deepEqual(direct, ['Hi']); assert.deepEqual(inp.calls, [])
  })
})

describe('interface state', () => {
  beforeEach(() => { resetChatMemory() })

  it('full screen starts open, the narrow sheet starts as its bar', () => {
    const u = new MiniChatUi('s1')
    assert.equal(u.wideMin, false); assert.equal(u.sheetMin, true)
    assert.deepEqual(u.pane().chatState, { chatMin: false, chatForce: false, busy: false })
  })

  it("only the person's collapse is remembered, per session; a squeeze never is", () => {
    const u = new MiniChatUi('s1')
    u.squeeze(true, false)
    assert.equal(u.shownMin(false), true, 'squeezed: the bar')
    assert.equal(u.get().personMin, null, "not the person's choice")
    assert.equal(new MiniChatUi('s1').get().personMin, null)
    u.toggle(false)
    assert.equal(u.get().personMin, false, 'opening a squeezed chat')
    assert.equal(u.get().chatForce, true, 'it stays open (forced) until the room is back')
    u.squeeze(false, true)
    assert.equal(u.get().chatForce, false, 'the room came back: the override is forgotten')
    u.toggle(false)
    assert.equal(u.get().personMin, true)
    assert.equal(new MiniChatUi('s1').wideMin, true, 'remembered for this session')
    assert.equal(new MiniChatUi('s2').wideMin, false, 'and only this one')
  })

  it('the pane re-renders only for what its layouts read', () => {
    const u = new MiniChatUi('s1')
    const p0 = u.pane()
    u.squeeze(true, false); u.arrived(false); u.seen()
    assert.equal(u.pane(), p0, 'squeeze and the run dot do not touch the pane state')
    u.setBusy(true)
    assert.notEqual(u.pane(), p0)
    assert.equal(u.pane().chatState.busy, true)
  })

  it('the run dot: a message while the chat is a bar; cleared when it opens', () => {
    const u = new MiniChatUi('s1')
    u.arrived(false)
    assert.equal(u.get().unread, false, 'open: nothing to mark')
    u.toggle(false)
    u.arrived(false)
    assert.equal(u.get().unread, true)
    u.toggle(false)
    assert.equal(u.get().unread, false)
  })

  it('the pane start (run dot of the mockup boot): once, while every pane commit had a chat, never after a switch', () => {
    const a = new MiniChatUi('s1')
    const off = a.chatMounted()
    a.paneDrawn()
    assert.equal(a.takeStart(), true, 'drawn with the chat from the start')
    assert.equal(a.takeStart(), false, 'asked once')
    off()
    const b = new MiniChatUi('s1')
    b.paneDrawn()
    const offB = b.chatMounted()
    assert.equal(b.takeStart(), false, 'a commit without a chat (the docked pane) ends the start')
    offB()
    const c = new MiniChatUi('s1')
    c.setSession('s2', false)
    assert.equal(c.takeStart(), false, 'a session switch is not a new message')
    const d = new MiniChatUi('s1')
    const offD = d.chatMounted(); offD(); const offD2 = d.chatMounted()
    d.paneDrawn()
    assert.equal(d.takeStart(), true, 'a chat that remounts within one commit keeps the start')
    offD2()
  })

  it('"Answer in chat" opens a collapsed or squeezed chat and forces it open', () => {
    const u = new MiniChatUi('s1')
    u.squeeze(true, false)
    u.reveal(false)
    assert.deepEqual([u.get().personMin, u.get().chatForce, u.get().squeezed], [false, true, false])
    const v = new MiniChatUi('s2')
    v.reveal(true)
    assert.equal(v.sheetMin, false, 'the sheet opens')
  })

  it("a session switch loads that session's collapse and held draft and drops the transient state", () => {
    const u = new MiniChatUi('s1')
    u.toggle(false)
    u.squeeze(true, false); u.reveal(false)
    setDraftOf('s2', 'Held in s2')
    u.setSession('s2')
    assert.deepEqual([u.wideMin, u.get().chatForce, u.get().unread], [false, false, false])
    assert.equal(u.get().busy, true, 'busy from the held draft of s2 (its field mounts without focus)')
    assert.equal(u.pane().chatState.busy, true, 'the first layout of s2 already never yields')
    u.setSession('s1')
    assert.equal(u.wideMin, false, 'the open choice "Answer in chat" stored for s1')
    assert.equal(u.get().busy, false, 's1 holds no draft')
    assert.equal(new MiniChatUi('s2').get().busy, true, 'a new pane on s2 starts busy too')
  })

  it("the pane adopts a session in its render: no listener runs, the snapshots are already the new session's", () => {
    const u = new MiniChatUi('s1')
    let calls = 0
    u.subscribe(() => { calls++ })
    setDraftOf('s2', 'Held')
    const p0 = u.pane()
    u.setSession('s2', false)
    assert.equal(calls, 0, 'silent')
    assert.notEqual(u.pane(), p0)
    assert.equal(u.pane().chatState.busy, true)
    u.setSession('s1')
    assert.equal(calls, 1, 'a notifying switch tells its readers once')
  })

  it("visibility: set in the pane's render without listeners; the return asks the missed readers to catch up once", () => {
    const u = new MiniChatUi('s1')
    let resumed = 0
    u.onVisible(() => { resumed++ })
    assert.equal(u.shows, 0)
    u.setVisible(false)
    u.resume()
    assert.equal(resumed, 0, 'hidden: nothing to catch up')
    u.setVisible(true)
    assert.equal(resumed, 0, 'set in render: no listener runs')
    assert.equal(u.shows, 1, 'one return from hidden')
    u.setVisible(true)
    assert.equal(u.shows, 1, 'staying shown is not a return')
    u.resume()
    assert.equal(resumed, 1)
  })
})

describe('focus requests', () => {
  it("the app's Answer in chat (full screen) goes to the main chat's question composer, never to the mini chat field", () => {
    let opened = 0
    const h = new LiveChatHost({ openInChat: () => { opened++ } })
    assert.equal((h as unknown as { onFocusRequest?: unknown }).onFocusRequest, undefined, 'the live host never focuses the mini chat field')
    h.requestFocus()
    assert.equal(opened, 1, 'A20 focusMiniChat -> openInChat: leaves full screen, focuses the main composer seat')
    h.dispose()
  })

  it('the harness event name is the dev props name (no import from the dev folder in the product bundle)', () => {
    assert.equal(FOCUS_CHAT_EVENT, DEV_FOCUS_CHAT_EVENT)
    const h = devChatHost({ get: () => null, subscribe: () => () => undefined, send: () => null })
    let n = 0
    const off = h.onFocusRequest!(() => { n++ })
    const w = (globalThis as unknown as { window: { dispatchEvent(e: Event): boolean; CustomEvent: typeof CustomEvent } }).window
    w.dispatchEvent(new w.CustomEvent(FOCUS_CHAT_EVENT))
    off()
    w.dispatchEvent(new w.CustomEvent(FOCUS_CHAT_EVENT))
    assert.equal(n, 1)
  })
})

describe('fixture adapter', () => {
  it('passes the fixture through, adds no approval row, maps send results', () => {
    let sent = ''
    const view = { orb: 'running' as const, status: 'working' as const, last: 'x', items: [] }
    const h = devChatHost({ get: () => view, subscribe: () => () => undefined, send: t => { sent = t; return t === 'none' ? null : { queued: true } } })
    assert.equal(h.get(), view)
    assert.equal(h.approvalRows, false, 'pictures pair with the mockup (DEVIATIONS 7)')
    assert.equal(h.answersQuestions, true, 'the fixture answers its question from the chat (mockup sendChat)')
    assert.deepEqual(h.send(' Hi '), { ok: true, queued: true }); assert.equal(sent, 'Hi')
    assert.deepEqual(h.send('none'), { ok: false, reason: 'unavailable' })
    assert.deepEqual(h.send('  '), { ok: false, reason: 'empty' })
  })

  it("the chat words are the mockup's", () => {
    assert.equal(CHAT.placeholder, CHAT_COPY.placeholder); assert.equal(CHAT.hint, CHAT_COPY.hint); assert.equal(CHAT.jump, CHAT_COPY.jump)
    assert.equal(CHAT.queued, CHAT_COPY.queued); assert.equal(CHAT.orchestrator, CHAT_COPY.who); assert.equal(CHAT.label, CHAT_COPY.log)
    assert.equal(CHAT.collapse, CHAT_COPY.collapse); assert.equal(CHAT.expand, CHAT_COPY.expand); assert.equal(CHAT.newMessage, CHAT_COPY.unread)
    assert.equal(CHAT.attachElsewhere, CHAT_COPY.attachRedirect); assert.equal(CHAT.openInChat, CHAT_COPY.openInChat); assert.equal(CHAT.review, CHAT_COPY.review)
    assert.equal(CHAT.noMessages, CHAT_COPY.empty)
  })
})

describe('spoken replies (R2-4)', () => {
  const ai = (key: string, text: string, streaming = false): MiniChatItem => ({ kind: 'assistant', key, text, full: streaming ? '' : text, streaming, old: false })
  const tool: MiniChatItem = { kind: 'tool', key: 't:1', name: 'read', summary: 'a.ts', status: 'ok' }
  const scope = ['host', 's1', 'src']

  it('a reply seen streaming and then complete in the same conversation is done once', () => {
    let r = watchReplies(null, scope, [ai('a:1', 'Old'), ai('a:2', 'Wri', true)])
    assert.equal(r.done, null, 'the first feed announces nothing')
    assert.deepEqual(r.watch.pending, ['a:2'])
    const w = r.watch
    r = watchReplies(w, [...scope], [ai('a:1', 'Old'), ai('a:2', 'Writing', true), tool])
    assert.equal(r.done, null)
    assert.equal(r.watch, w, 'an unchanged watch keeps its identity (a scope equal by value)')
    r = watchReplies(r.watch, scope, [ai('a:1', 'Old'), ai('a:2', 'Written'), tool])
    assert.equal(r.done?.key, 'a:2'); assert.equal(r.done?.text, 'Written')
    assert.deepEqual(r.watch.pending, [])
    r = watchReplies(r.watch, scope, [ai('a:1', 'Old'), ai('a:2', 'Written'), tool])
    assert.equal(r.done, null, 'never twice')
  })

  it('history and a reply that arrives complete are not done; another scope or nothing loaded starts over', () => {
    let r = watchReplies(null, scope, [ai('a:1', 'History')])
    r = watchReplies(r.watch, scope, [ai('a:1', 'History'), ai('a:2', 'Whole')])
    assert.equal(r.done, null)
    r = watchReplies(r.watch, scope, [ai('a:3', 'Str', true)])
    r = watchReplies(r.watch, ['host', 's2', 'src'], [ai('a:3', 'Stream')])
    assert.equal(r.done, null, 'another session')
    r = watchReplies(r.watch, scope, [ai('a:4', 'Str', true)])
    r = watchReplies(r.watch, null, [])
    assert.deepEqual(r.watch, { scope: null, pending: [] })
    r = watchReplies(r.watch, scope, [ai('a:4', 'Stream')])
    assert.equal(r.done, null, 'a log that loads again is history')
  })

  it('a partial that leaves one feed before its settled node lands is still done; the watch is bounded', () => {
    let r = watchReplies(null, scope, [ai('a:1', 'Wri', true)])
    r = watchReplies(r.watch, scope, [tool])
    assert.deepEqual(r.watch.pending, ['a:1'])
    r = watchReplies(r.watch, scope, [tool, ai('a:1', 'Written')])
    assert.equal(r.done?.key, 'a:1')
    let w = r.watch
    for (let i = 0; i < REPLY_WATCH_MAX + 3; i++) w = watchReplies(w, scope, [ai(`b:${String(i)}`, 'x', true)]).watch
    assert.equal(w.pending.length, REPLY_WATCH_MAX)
    assert.equal(w.pending[0], `b:${String(3)}`, 'the oldest keys are dropped')
  })

  it('the newest completed reply wins when two complete in one feed', () => {
    let r = watchReplies(null, scope, [ai('a:1', 'O', true), ai('a:2', 'T', true)])
    r = watchReplies(r.watch, scope, [ai('a:1', 'One'), ai('a:2', 'Two')])
    assert.equal(r.done?.key, 'a:2')
    assert.deepEqual(r.watch.pending, [])
  })

  it('speakable: plain text, inline code without backticks, lines joined by one space', () => {
    assert.equal(speakable('Run `pnpm test` now.'), 'Run pnpm test now.')
    assert.equal(speakable('First line\n\n  second `a.ts`\nthird'), 'First line second a.ts third')
    assert.equal(speakable('An unclosed ` tick'), 'An unclosed ` tick')
    assert.equal(speakable('  \n '), '')
  })
})
