/**
 * The mini chat's sender against the REAL session input facade (MASTER-PLAN A.7 hazard test). Every other
 * sender test runs against `FakeInput`, which encodes the assumption the design rests on: `setDraft(text);
 * submit()` sends a plain draft and clears it synchronously, so `setDraft(saved)` restores the main draft in
 * the same tick. Here `InputSender` drives `SessionInputShell` itself (upstream's class with its Lexical
 * editor and submit machine; `run.mjs` maps `aidlc-test:input-facade` to its source file), over
 * `shell.actions` and `shell.state.getSnapshot()`, as `LiveChatBridge` does in the app.
 *
 * Proven: the sink gets the mini chat's text in mode 'queue' with no attachments; the main draft equals the
 * saved text right after `send()` returns (synchronously, before any microtask), and so does the draft
 * persistence mirror's last write; a later sink failure with a non-empty main draft does not overwrite it
 * (with an empty one the failed text comes back to the main composer, as for any failed send); the
 * claimed, adjudicating, attachments and reference-chip guards refuse and leave the main composer as it was.
 *
 * Runs in plain Node (no DOM), like upstream's `input-reference-submit.client.spec.ts`.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { SessionInputShell, type FacadeClaim, type FacadeSubmitOutcome, type FacadeTriggers } from 'aidlc-test:input-facade'
import { InputSender } from '../../src/pane/chat/send.js'

interface SinkCall { text: string; ids: readonly string[]; mode: string; settle: (o: FacadeSubmitOutcome) => void }

/** A shell whose default sink records its arguments; `auto` settles every send with success at once. */
function shellWith(opts: { auto?: boolean; triggers?: FacadeTriggers } = {}): { shell: SessionInputShell; calls: SinkCall[]; mirror: string[] } {
  const calls: SinkCall[] = []
  const shell = new SessionInputShell({
    actx: {},
    defaultSink: (text, ids, mode) => new Promise<FacadeSubmitOutcome>(settle => {
      calls.push({ text, ids: [...ids], mode, settle })
      if (opts.auto !== false) settle({ kind: 'success' })
    }),
    commandAttachments: { serialize: () => Promise.resolve([]), release: () => undefined, unsupportedNotice: t => t },
    ...(opts.triggers ? { inputTriggers: () => opts.triggers } : {}),
  })
  const mirror: string[] = []
  shell.bindMirror(t => { mirror.push(t) })
  return { shell, calls, mirror }
}

/** The sender as the bridge feeds it: the published state and the actions it belongs to. */
function senderFor(shell: SessionInputShell): InputSender {
  const s = new InputSender()
  s.setInput(shell.state.getSnapshot(), shell.actions)
  return s
}

const flush = (): Promise<void> => new Promise(r => { setImmediate(r) })

function triggers(adjudicate: FacadeTriggers['adjudicate']): FacadeTriggers {
  return {
    launcher: { getSnapshot: () => null, subscribe: () => () => undefined },
    lexicon: { getSnapshot: () => new Map(), subscribe: () => () => undefined },
    track: () => undefined, arbitrate: () => 'pass', onSpace: () => false,
    serializeReference: () => Promise.resolve(''),
    adjudicate, openReference: () => false, toggleSource: () => undefined,
  }
}

describe('the sender over the real input facade', () => {
  it('the published state has every field the sender reads; the face has setDraft and submit', () => {
    const { shell } = shellWith()
    const snap = shell.state.getSnapshot()
    for (const k of ['draft', 'attachmentIds', 'phase', 'occurrences', 'queue']) assert.ok(k in snap, `InputState.${k}`)
    assert.equal(snap.phase, 'plain')
    assert.equal(typeof shell.actions.setDraft, 'function')
    assert.equal(typeof shell.actions.submit, 'function')
    shell.dispose()
  })

  it('a plain message: the sink gets the mini chat text in mode queue; the main draft is back synchronously', async () => {
    const { shell, calls, mirror } = shellWith()
    shell.setDraft('half typed main draft')
    const s = senderFor(shell)
    assert.deepEqual(s.send('  Exempt service accounts  '), { ok: true, queued: false })
    // synchronously, before any microtask ran
    const now = shell.state.getSnapshot()
    assert.equal(now.draft, 'half typed main draft', 'the main draft equals the saved text right after send() returns')
    assert.equal(now.phase, 'plain', 'a plain draft is a detached send: the machine is free at once')
    assert.deepEqual(now.attachmentIds, [])
    assert.equal(mirror.at(-1), 'half typed main draft', 'the persistence mirror ends on the main draft')
    assert.equal(calls.length, 1, 'one send')
    assert.equal(calls[0]!.text, 'Exempt service accounts')
    assert.deepEqual(calls[0]!.ids, [], 'no attachment leaves with it')
    assert.equal(calls[0]!.mode, 'queue')
    await flush()
    assert.equal(shell.state.getSnapshot().draft, 'half typed main draft', 'still there once the send settled')
    assert.equal(shell.state.getSnapshot().phase, 'plain')
    // the next message goes the same way (the sender reads the state pushed with the actions)
    s.setInput(shell.state.getSnapshot(), shell.actions)
    assert.deepEqual(s.send('And log it'), { ok: true, queued: false })
    assert.equal(shell.state.getSnapshot().draft, 'half typed main draft')
    assert.deepEqual(calls.map(c => c.text), ['Exempt service accounts', 'And log it'])
    shell.dispose()
  })

  it('a later sink failure with a non-empty main draft does not overwrite it', async () => {
    const { shell, calls } = shellWith({ auto: false })
    shell.setDraft('main draft')
    const s = senderFor(shell)
    assert.equal(s.send('Mini chat message').ok, true)
    assert.equal(shell.state.getSnapshot().draft, 'main draft')
    calls[0]!.settle({ kind: 'error', text: 'offline' })
    await flush(); await flush()
    assert.equal(shell.state.getSnapshot().draft, 'main draft', 'the failed send is not written over the main draft')
    assert.equal(shell.state.getSnapshot().phase, 'plain')
    shell.dispose()
  })

  it('with an empty main draft a failed send comes back into the main composer (as any failed send)', async () => {
    const { shell, calls } = shellWith({ auto: false })
    const s = senderFor(shell)
    assert.equal(s.send('Ship it').ok, true)
    assert.equal(shell.state.getSnapshot().draft, '', 'an empty main draft is not written back')
    calls[0]!.settle({ kind: 'error', text: 'offline' })
    await flush(); await flush()
    assert.equal(shell.state.getSnapshot().draft, 'Ship it')
    shell.dispose()
  })

  it('a claimed command in the main composer refuses: the claim is not run with the mini chat text', async () => {
    const { shell, calls } = shellWith()
    const runs: string[] = []
    const claim: FacadeClaim = { name: 'review', token: '/review ', submit: args => { runs.push(args); return Promise.resolve({ kind: 'success' }) } }
    shell.setDraft('/rev')
    assert.ok(shell.beginCommand(claim, { start: 0, end: 4, draftRev: shell.snapshot.draftRev }), 'the claim applied')
    assert.equal(shell.snapshot.phase, 'claimed')
    const before = shell.snapshot.draft
    const s = senderFor(shell)
    assert.deepEqual(s.send('Use ISO dates'), { ok: false, reason: 'busy' })
    await flush()
    assert.equal(shell.snapshot.draft, before, 'the main draft is untouched')
    assert.equal(shell.snapshot.phase, 'claimed')
    assert.equal(runs.length, 0, 'the claim never ran')
    assert.equal(calls.length, 0, 'nothing sent')
    shell.dispose()
  })

  it('a command being adjudicated in the main composer refuses; the main line settles as its own', async () => {
    const adj: { settle?: (o: unknown) => void } = {}
    const { shell, calls } = shellWith({ triggers: triggers(() => new Promise<unknown>(r => { adj.settle = r })) })
    shell.setDraft('/aidlc pause')
    shell.actions.submit()
    assert.equal(shell.snapshot.phase, 'adjudicating')
    const s = senderFor(shell)
    assert.deepEqual(s.send('Use ISO dates'), { ok: false, reason: 'busy' })
    assert.equal(shell.snapshot.draft, '/aidlc pause', 'the main draft is untouched')
    assert.equal(calls.length, 0, 'nothing sent')
    assert.ok(adj.settle, 'adjudication is pending')
    adj.settle(undefined)   // not a command: the main line falls to the default sink
    await flush()
    assert.deepEqual(calls.map(c => c.text), ['/aidlc pause'], "only the main composer's own line was sent")
    shell.dispose()
  })

  it('the main composer holding attachments or reference chips refuses; nothing leaves, nothing is flattened', async () => {
    const files = shellWith()
    files.shell.setDraft('main')
    assert.ok(files.shell.actions.addAttachments(['img1']))
    assert.deepEqual(senderFor(files.shell).send('Ship it'), { ok: false, reason: 'files' })
    await flush()
    assert.equal(files.calls.length, 0, 'nothing sent')
    assert.deepEqual(files.shell.snapshot.attachmentIds, ['img1'])
    assert.equal(files.shell.snapshot.draft, 'main')
    files.shell.dispose()

    const chips = shellWith()
    const mention = '@[Research](cortex-session:InNvdXJjZSI)'
    chips.shell.setDraft('@res')
    assert.ok(chips.shell.insertReference({ source: 'reference', ref: mention, label: 'Research', clipboardText: mention }, { start: 0, end: 4, draftRev: chips.shell.snapshot.draftRev }))
    assert.equal(chips.shell.snapshot.occurrences.length, 1)
    const before = chips.shell.snapshot.draft
    assert.deepEqual(senderFor(chips.shell).send('Ship it'), { ok: false, reason: 'busy' })
    await flush()
    assert.equal(chips.calls.length, 0, 'nothing sent')
    assert.equal(chips.shell.snapshot.occurrences.length, 1, 'the chip is still a chip')
    assert.equal(chips.shell.snapshot.draft, before)
    chips.shell.dispose()
  })
})
