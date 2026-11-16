/**
 * The real PaneActions (MASTER-PLAN A.4, A.5 items 5 to 7, A.3 steps 2 and 11): one same-origin POST per
 * action answering `{ ok, rev }`, the approval's id and one-time nonce (never a verdict), "Continue" with
 * the failed turn the main chat's Continue addresses, "Raise the limit and resume", Retry re-reading the
 * whole body, the setup preview and consent, validated lazy reads, file addresses, "Answer in chat".
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { Approval, SetupPlan, TaskDetail } from '../../src/contract/index.js'
import { createPaneActions, fileAddressFor, type ActionDeps } from '../../src/client/actions.js'
import { API_BASE } from '../../src/client/wire.js'
import { IN_FLIGHT_MS } from '../../src/pane/components/shell/actions.js'
import { LOAD_FAIL_MS } from '../../src/client/feed.js'
import { WIRE } from '../../src/client/strings.js'
import { fullResponse, json, makeFeed, settle, snapshotAt, split } from './helpers.js'

const general = split(snapshotAt('scn=general&at=24'))
const APPROVAL: Approval = { id: 'appr-1', nonce: 'n-123', kind: 'design', task: null, gate: 'design', run: 'r1', node: null, question: null, options: [], command: null }

function setup(extra: Partial<ActionDeps> = {}) {
  const f = makeFeed({ handler: () => json(fullResponse(general.body)) })
  const calls: string[] = []
  const deps: ActionDeps = {
    sessionId: 's1', fetch: f.fetch.fetch, feed: f.feed,
    execute: async line => { calls.push(`execute ${line}`); return null },
    openResource: a => { calls.push(`open ${a}`) },
    cwd: () => 'C:\\work\\billing',
    isFullscreen: () => false,
    focusMiniChat: () => { calls.push('mini') },
    focusMainComposer: () => { calls.push('main') },
    openSession: id => { calls.push(`session ${id}`) },
    warn: m => { calls.push(`warn ${m}`) },
    ...extra,
  }
  return { f, calls, actions: createPaneActions(deps) }
}
const posts = (f: ReturnType<typeof makeFeed>) => f.fetch.requests.filter(r => r.method === 'POST')
const routed = (f: ReturnType<typeof makeFeed>, route: string) => posts(f).filter(p => p.url === `${API_BASE}/${route}`)

/**
 * A feed that holds the general snapshot (no timer of its own left pending), with POSTs answered
 * `{ ok: true, rev: answer }` at once: `land(rev)` is the host's tick to `rev` and the read that follows
 * it, so the feed then publishes a snapshot at `rev`.
 */
async function landed(answer: number) {
  const t = setup()
  let body = general.body
  t.f.fetch.handler = r => (r.method === 'POST' ? json({ ok: true, rev: answer }) : json(fullResponse(body)))
  t.f.feed.setLive(general.live)
  await settle(); t.f.frames.flush()
  assert.equal(t.f.feed.get().snapshot?.rev, general.body.rev, 'the feed holds the general snapshot')
  t.f.timers.advance(LOAD_FAIL_MS)
  assert.equal(t.f.timers.pending, 0, 'the feed keeps no timer of its own')
  const land = async (rev: number): Promise<void> => {
    body = { ...general.body, rev }
    t.f.feed.setLive({ ...general.live, rev })
    await settle(); t.f.frames.flush()
    assert.equal(t.f.feed.get().snapshot?.rev, rev, `the feed publishes the snapshot at rev ${String(rev)}`)
  }
  return { ...t, land }
}

describe('actions post to the action routes and answer { ok, rev }', () => {
  it('approve sends the approval id and its nonce, never a verdict', async () => {
    const { f, actions } = setup()
    f.fetch.handler = r => (r.method === 'POST' ? json({ ok: true, rev: 31 }) : json(fullResponse(general.body)))
    const res = await actions.approve(APPROVAL)
    assert.deepEqual(res, { ok: true, rev: 31 })
    const p = posts(f)[0]!
    assert.equal(p.url, `${API_BASE}/approve`)
    assert.deepEqual(p.body, { session: 's1', approval: 'appr-1', nonce: 'n-123' })
    f.feed.dispose()
  })

  it("request changes carries the person's own note", async () => {
    const { f, actions } = setup()
    f.fetch.handler = r => (r.method === 'POST' ? json({ ok: true, rev: 2 }) : json(fullResponse(general.body)))
    await actions.requestChanges(APPROVAL, 'Split the export into two tasks')
    assert.deepEqual(posts(f)[0]!.body, { session: 's1', approval: 'appr-1', nonce: 'n-123', note: 'Split the export into two tasks' })
    f.feed.dispose()
  })

  it("failures become { ok: false } with the host's code and message; nothing throws", async () => {
    const { f, actions } = setup()
    f.fetch.handler = r => (r.method === 'POST' ? json({ ok: false, code: 'approval-closed', message: 'This approval is no longer open.' }, 409) : json(fullResponse(general.body)))
    assert.deepEqual(await actions.approve(APPROVAL), { ok: false, code: 'approval-closed', message: 'This approval is no longer open.' })
    // a request that never reached Cortex: the product words, never the raw failure text of the browser (H5-21)
    f.fetch.handler = r => { if (r.method === 'POST') throw new TypeError('Failed to fetch'); return json(fullResponse(general.body)) }
    const warned: string[] = []
    const warn = console.warn
    console.warn = (...a: unknown[]) => { warned.push(a.map(String).join(' ')) }
    let net: Awaited<ReturnType<typeof actions.stopCampaign>>
    try { net = await actions.stopCampaign() } finally { console.warn = warn }
    assert.deepEqual(net, { ok: false, code: 'network', message: 'Cortex could not be reached. Try again.' })
    assert.equal(WIRE.unreachable, 'Cortex could not be reached. Try again.')
    assert.deepEqual(warned, [`AIDLC: ${API_BASE}/campaign/stop could not be reached: Failed to fetch`], 'the raw text goes to the console, without the query')
    f.fetch.handler = r => (r.method === 'POST' ? json({ hello: 1 }) : json(fullResponse(general.body)))
    const odd = await actions.retryKit()
    assert.equal(odd.ok, false); assert.equal(!odd.ok && odd.code, 'bad-body')
    f.feed.dispose()
  })
})

describe('a refused action (live scenario L5: 409 closed on Approve)', () => {
  const refusal = { ok: false, code: 'closed', message: 'This approval is no longer open.' } as const

  it('approve and request changes hand the pane the refusal of the host, word for word', async () => {
    const t = await landed(0)
    t.f.fetch.handler = r => (r.method === 'POST' ? json(refusal, 409) : json(fullResponse(general.body)))
    assert.deepEqual(await t.actions.approve(APPROVAL), refusal)
    assert.deepEqual(await t.actions.requestChanges(APPROVAL, 'split step 3'), refusal)
    t.f.feed.dispose()
  })

  it('a refusal reads the whole snapshot again, so the card follows the host', async () => {
    const t = await landed(0)
    const before = t.f.fetch.sinces().length
    // the host has moved on: the approval the pane still shows is closed there
    const moved = { ...general.body, approvals: [] }
    t.f.fetch.handler = r => (r.method === 'POST' ? json(refusal, 409) : json(fullResponse(moved)))
    const res = await t.actions.approve(APPROVAL)
    assert.equal(res.ok, false)
    await settle(); t.f.frames.flush()
    assert.deepEqual(t.f.fetch.sinces().slice(before), [-1], 'one whole read follows the refusal')
    assert.deepEqual(t.f.feed.get().snapshot?.approvals, [], 'the closed approval is gone from the pane')
    t.f.feed.dispose()
  })

  it('a refused click is not kept in flight: the next click posts again and can succeed', async () => {
    const t = await landed(7)
    let n = 0
    t.f.fetch.handler = r => { if (r.method !== 'POST') return json(fullResponse(general.body)); n++; return n === 1 ? json(refusal, 409) : json({ ok: true, rev: 7 }) }
    assert.deepEqual(await t.actions.approve(APPROVAL), refusal)
    assert.deepEqual(await t.actions.approve(APPROVAL), { ok: true, rev: 7 })
    assert.equal(routed(t.f, 'approve').length, 2)
    t.f.feed.dispose()
  })

  it('a refusal with no JSON body still carries a message; a network failure reads nothing', async () => {
    const t = await landed(0)
    t.f.fetch.handler = r => (r.method === 'POST' ? new Response('nope', { status: 409 }) : json(fullResponse(general.body)))
    const bare = await t.actions.approve(APPROVAL)
    assert.equal(bare.ok, false)
    assert.equal(!bare.ok && bare.code, 'http-409')
    assert.ok(!bare.ok && bare.message.length > 0)
    await settle(); t.f.frames.flush()
    const before = t.f.fetch.sinces().length
    t.f.fetch.handler = r => { if (r.method === 'POST') throw new Error('offline'); return json(fullResponse(general.body)) }
    const net = await t.actions.requestChanges(APPROVAL, 'x')
    assert.equal(!net.ok && net.code, 'network')
    await settle()
    assert.equal(t.f.fetch.sinces().length, before, 'no read after a failure that never reached the host')
    t.f.feed.dispose()
  })

  it('a refusal after the feed ended reads nothing', async () => {
    const t = await landed(0)
    t.f.fetch.handler = r => (r.method === 'POST' ? json(refusal, 409) : json(fullResponse(general.body)))
    t.f.feed.dispose()
    const before = t.f.fetch.sinces().length
    assert.deepEqual(await t.actions.approve(APPROVAL), refusal)
    await settle()
    assert.equal(t.f.fetch.sinces().length, before)
  })
})

describe('resume, Continue and Raise the limit', () => {
  it("Continue sends the failed turn the main chat's Continue addresses", async () => {
    const { f, actions } = setup()
    f.fetch.handler = r => (r.method === 'POST' ? json({ ok: true, rev: 5 }) : json(fullResponse(general.body)))
    f.feed.setContinuation(812)
    await actions.resumeRun({ continue: true })
    assert.deepEqual(posts(f)[0]!.body, { session: 's1', continue: true, raiseLimit: false, continuation: 812 })
    assert.equal(posts(f)[0]!.url, `${API_BASE}/run/resume`)
    f.feed.setContinuation(undefined)
    await actions.resumeRun({ continue: true })
    assert.deepEqual(posts(f)[1]!.body, { session: 's1', continue: true, raiseLimit: false, continuation: null }, 'no eligible turn: the host decides')
    f.feed.dispose()
  })

  it("the continuation is the projection's view: a non-negative whole seq, anything else is null", async () => {
    const { f, actions } = setup()
    f.fetch.handler = r => (r.method === 'POST' ? json({ ok: true, rev: 5 }) : json(fullResponse(general.body)))
    for (const v of [-1, 1.5, Number.NaN, Infinity, '812', { seq: 812 }, null]) {
      f.feed.setContinuation(v)
      assert.equal(f.feed.continuation, null, `not a seq: ${String(v)}`)
    }
    f.feed.setContinuation(0)
    await actions.resumeRun({ continue: true })
    assert.equal((posts(f)[0]!.body as { continuation: unknown }).continuation, 0, 'seq 0 is a real turn')
    f.feed.dispose()
  })

  it('identical requests in flight are posted once and share the answer; a different one is its own', async () => {
    const { f, actions } = setup()
    f.fetch.handler = r => (r.method === 'POST' ? json({ ok: true, rev: 7 }) : json(fullResponse(general.body)))
    await settle()
    f.feed.setContinuation(812)
    f.fetch.hold()
    const a = actions.resumeRun({ continue: true })
    const b = actions.resumeRun({ continue: true })
    const c = actions.resumeRun({ raiseLimit: true })
    const d = actions.resumeRun({ raiseLimit: true })
    assert.equal(a, b, 'a double click on Continue shares one request')
    assert.equal(c, d, 'a double click on Raise the limit shares one request')
    assert.notEqual(a, c)
    f.fetch.release()
    assert.deepEqual(await Promise.all([a, b, c, d]), [{ ok: true, rev: 7 }, { ok: true, rev: 7 }, { ok: true, rev: 7 }, { ok: true, rev: 7 }])
    assert.deepEqual(posts(f).map(p => p.body), [
      { session: 's1', continue: true, raiseLimit: false, continuation: 812 },
      { session: 's1', continue: false, raiseLimit: true, continuation: null },
    ])
    // answered, and the feed holds no snapshot at rev 7 yet: still the same request (no POST)
    assert.equal(actions.resumeRun({ continue: true }), a)
    assert.equal(posts(f).length, 2)
    // IN_FLIGHT_MS later the window is over: the next click is a new request
    f.timers.advance(IN_FLIGHT_MS)
    await actions.resumeRun({ continue: true })
    assert.equal(posts(f).length, 3)
    // an approval double click spends its nonce once
    f.fetch.hold()
    const p1 = actions.approve(APPROVAL)
    const p2 = actions.approve(APPROVAL)
    f.fetch.release()
    await Promise.all([p1, p2])
    assert.equal(posts(f).filter(p => p.url === `${API_BASE}/approve`).length, 1)
    f.feed.dispose()
  })

  it('a double click across the answer posts once: the window lasts until the snapshot at the answered rev', async () => {
    // no held fetch: the host answers at once, as the local host does, before the second click comes
    const R = general.body.rev + 3
    const { f, actions, land } = await landed(R)
    f.feed.setContinuation(812)
    const first = actions.resumeRun({ continue: true })
    assert.deepEqual(await first, { ok: true, rev: R })
    await settle()
    const second = actions.resumeRun({ continue: true })
    assert.equal(second, first, 'the second click gets the promise of the first')
    assert.deepEqual(await second, { ok: true, rev: R }, 'and the same answer')
    assert.equal(routed(f, 'run/resume').length, 1, 'exactly one run/resume POST for the double click')
    // Raise the limit is a request of its own, with its own window
    await actions.resumeRun({ raiseLimit: true })
    await actions.resumeRun({ raiseLimit: true })
    assert.deepEqual(routed(f, 'run/resume').map(p => p.body), [
      { session: 's1', continue: true, raiseLimit: false, continuation: 812 },
      { session: 's1', continue: false, raiseLimit: true, continuation: null },
    ])
    // a snapshot before rev R does not end the window
    await land(R - 1)
    await actions.resumeRun({ continue: true })
    assert.equal(routed(f, 'run/resume').length, 2)
    // the snapshot at rev R arrived: both windows end (their timers with them) and a new click posts again
    await land(R)
    assert.equal(f.timers.pending, 0, 'no window timer is left')
    await actions.resumeRun({ continue: true })
    await actions.resumeRun({ raiseLimit: true })
    assert.equal(routed(f, 'run/resume').length, 4)
    f.feed.dispose()
  })

  it('without the snapshot, the window ends IN_FLIGHT_MS after the answer, and the watch ends with it', async () => {
    const R = general.body.rev + 3
    const { f, actions } = await landed(R)
    await actions.resumeRun({ continue: true })
    assert.equal(f.timers.pending, 1, 'one timer for the window')
    f.timers.advance(IN_FLIGHT_MS - 1)
    await actions.resumeRun({ continue: true })
    assert.equal(routed(f, 'run/resume').length, 1, 'still inside the window')
    f.timers.advance(1)
    assert.equal(f.timers.pending, 0, 'the window timer is gone')
    await actions.resumeRun({ continue: true })
    assert.equal(routed(f, 'run/resume').length, 2, 'IN_FLIGHT_MS passed: a new click posts again')
    f.feed.dispose()
  })

  it('a snapshot already at the answered rev ends the window at once; a disposed feed ends it too', async () => {
    const { f, actions } = await landed(general.body.rev)
    await actions.resumeRun({ continue: true })
    await actions.resumeRun({ continue: true })
    assert.equal(routed(f, 'run/resume').length, 2, 'the feed already holds that rev: nothing to wait for')
    const later = await landed(general.body.rev + 3)
    await later.actions.resumeRun({ continue: true })
    later.f.feed.dispose()
    assert.equal(later.f.timers.pending, 0, 'the window timer is cleared with the feed')
    await later.actions.resumeRun({ continue: true })
    assert.equal(routed(later.f, 'run/resume').length, 2, 'the window ended with the feed')
    f.feed.dispose()
  })

  it('Approve twice across the answer spends the nonce once', async () => {
    const R = general.body.rev + 2
    const { f, actions, land } = await landed(R)
    const one = await actions.approve(APPROVAL)
    await settle()
    const two = await actions.approve(APPROVAL)
    assert.deepEqual([one, two], [{ ok: true, rev: R }, { ok: true, rev: R }])
    assert.equal(routed(f, 'approve').length, 1, 'one approve POST: the nonce goes to the host once')
    await land(R)
    assert.equal(routed(f, 'approve').length, 1)
    f.feed.dispose()
  })

  it('a failed request is not kept: the next click posts again', async () => {
    const { f, actions } = setup()
    let n = 0
    f.fetch.handler = r => { if (r.method === 'POST') { n++; if (n === 1) throw new Error('offline'); return json({ ok: true, rev: 3 }) } return json(fullResponse(general.body)) }
    const first = await actions.resumeRun({ raiseLimit: true })
    assert.equal(first.ok, false)
    assert.deepEqual(await actions.resumeRun({ raiseLimit: true }), { ok: true, rev: 3 })
    assert.equal(posts(f).length, 2)
    f.feed.dispose()
  })

  it('Raise the limit and resume, and plain Resume', async () => {
    const { f, actions } = setup()
    f.fetch.handler = r => (r.method === 'POST' ? json({ ok: true, rev: 5 }) : json(fullResponse(general.body)))
    f.feed.setContinuation(9)
    await actions.resumeRun({ raiseLimit: true })
    await actions.resumeRun()
    assert.deepEqual(posts(f).map(p => p.body), [
      { session: 's1', continue: false, raiseLimit: true, continuation: null },
      { session: 's1', continue: false, raiseLimit: false, continuation: null },
    ])
    f.feed.dispose()
  })

  it('Retry reads the whole body again and asks the host to retry the kit', async () => {
    const { f, actions } = setup()
    f.fetch.handler = r => (r.method === 'POST' ? json({ ok: true, rev: 5 }) : json(fullResponse(general.body)))
    f.feed.setLive(general.live)
    await settle()
    await actions.retryKit()
    await settle()
    assert.deepEqual(f.fetch.sinces(), [-1, -1])
    assert.equal(posts(f)[0]!.url, `${API_BASE}/kit/retry`)
    f.feed.dispose()
  })
})

describe('setup', () => {
  const plan: SetupPlan = { v: 1, kind: 'init', workspace: '/w/billing', profile: 'standard', mode: 'assisted', agent: 'generic', count: 2, files: [{ path: 'aidlc/a.md', action: 'create' }, { path: 'docs/b.md', action: 'create' }], notes: [] }

  it('the preview reads the setup route without writing, validated', async () => {
    const { f, actions } = setup()
    f.fetch.handler = r => (r.url.includes('/setup?') ? json(plan) : json(fullResponse(general.body)))
    const res = await actions.setup(true)
    assert.deepEqual(res, plan)
    const get = f.fetch.requests.find(r => r.url.includes('/setup?'))!
    assert.equal(get.method, 'GET'); assert.equal(get.url, `${API_BASE}/setup?session=s1&preview=1`)
    f.fetch.handler = r => (r.url.includes('/setup?') ? json({ v: 1, kind: 'init' }) : json(fullResponse(general.body)))
    const bad = await actions.setup(true)
    assert.equal((bad as { ok?: boolean }).ok, false, 'a preview that is not a SetupPlan is a failure, not a plan')
    f.feed.dispose()
  })

  it('the mode change preview reads config?preview=<mode> without writing, validated; a failure rejects with the message to show (H1-02)', async () => {
    const { f, actions } = setup()
    f.fetch.handler = r => (r.url.includes('/config?') ? json({ ...plan, kind: 'upgrade', mode: 'assisted' }) : json(fullResponse(general.body)))
    const got = await actions.previewMode('assisted')
    assert.deepEqual(got, { ...plan, kind: 'upgrade', mode: 'assisted' })
    const get = f.fetch.requests.find(r => r.url.includes('/config?'))!
    assert.equal(get.method, 'GET'); assert.equal(get.url, `${API_BASE}/config?session=s1&preview=assisted`)
    assert.equal(posts(f).length, 0, 'nothing is written')
    f.fetch.handler = r => (r.url.includes('/config?') ? json({ ok: false, code: 'bad-mode', message: 'This mode cannot be chosen here.' }, 400) : json(fullResponse(general.body)))
    await assert.rejects(actions.previewMode('orchestrated'), /This mode cannot be chosen here\./u)
    f.fetch.handler = r => (r.url.includes('/config?') ? json({ v: 1, kind: 'upgrade' }) : json(fullResponse(general.body)))
    await assert.rejects(actions.previewMode('assisted'), /Cortex sent an answer the pane could not read. Try again./u, 'an answer that is not a SetupPlan is a failure, not a plan')
    f.fetch.handler = r => { if (r.url.includes('/config?')) throw new TypeError('Failed to fetch'); return json(fullResponse(general.body)) }
    await assert.rejects(actions.previewMode('assisted'), (e: unknown) => e instanceof Error && e.message === WIRE.unreachable)
    assert.equal(posts(f).length, 0)
    f.feed.dispose()
  })

  it('the consent click posts the open setup approval and its nonce', async () => {
    const notSetUp = split(snapshotAt('scn=notinit'))
    const f = makeFeed({ handler: r => (r.method === 'POST' ? json({ ok: true, rev: 1 }) : json(fullResponse(notSetUp.body))) })
    const actions = createPaneActions({ sessionId: 's1', fetch: f.fetch.fetch, feed: f.feed, execute: async () => null, openResource: () => undefined, cwd: () => undefined, isFullscreen: () => false, focusMiniChat: () => undefined, focusMainComposer: () => undefined, openSession: () => undefined })
    f.feed.setLive(notSetUp.live)
    await settle(); f.frames.flush()
    const open = f.feed.get().snapshot!.approvals.find(a => a.kind === 'setup')!
    await actions.setup(false)
    const p = f.fetch.requests.find(r => r.method === 'POST')!
    assert.equal(p.url, `${API_BASE}/setup`)
    assert.deepEqual(p.body, { session: 's1', approval: open.id, nonce: open.nonce })
    f.feed.dispose()
  })
})

describe('lazy reads are validated', () => {
  it('a task detail that matches the contract passes; one that does not is an error', async () => {
    const { f, actions } = setup()
    const task = general.body.tasks![0]!
    const detail: TaskDetail = { v: 1, id: task.id, task, findings: [], acceptance: [{ text: 'a', done: true }], overview: null, as_of: null }
    f.fetch.handler = r => (r.url.includes('/task?') ? json(detail) : json(fullResponse(general.body)))
    assert.deepEqual(await actions.fetchTask(task.id), detail)
    assert.ok(f.fetch.requests.some(r => r.url === `${API_BASE}/task?session=s1&id=${String(task.id)}`))
    f.fetch.handler = r => (r.url.includes('/task?') ? json({ v: 1, id: 'x' }) : json(fullResponse(general.body)))
    await assert.rejects(actions.fetchTask(task.id))
    f.feed.dispose()
  })

  it('documents come as JSON text or plain text; paths are encoded', async () => {
    const { f, actions } = setup()
    f.fetch.handler = r => (r.url.includes('/doc?') ? json({ v: 1, path: 'docs/design.md', text: '# Design' }) : json(fullResponse(general.body)))
    assert.equal(await actions.fetchDoc('docs/design a.md'), '# Design')
    assert.ok(f.fetch.requests.some(r => r.url === `${API_BASE}/doc?session=s1&path=docs%2Fdesign%20a.md`))
    f.fetch.handler = r => (r.url.includes('/doc?') ? new Response('plain', { headers: { 'content-type': 'text/plain' } }) : json(fullResponse(general.body)))
    assert.equal(await actions.fetchDoc('x.md'), 'plain')
    f.feed.dispose()
  })

  it('every request stays on the same origin under /api/aidlc/', async () => {
    const { f, actions } = setup()
    f.fetch.handler = () => json({ ok: true, rev: 1 })
    await actions.approve(APPROVAL); await actions.stopCampaign(); await actions.resumeRun(); await actions.setup(false)
    await actions.fetchUnit('poly::clip').catch(() => undefined); await actions.fetchRequirement('REQ-001').catch(() => undefined)
    for (const r of f.fetch.requests) assert.ok(r.url.startsWith(`${API_BASE}/`), r.url)
    f.feed.dispose()
  })
})

describe('app actions', () => {
  it('Answer in chat: the mini chat in full screen, the main composer docked', () => {
    let full = false
    const { f, calls, actions } = setup({ isFullscreen: () => full })
    actions.answerInChat(); full = true; actions.answerInChat()
    assert.deepEqual(calls, ['main', 'mini'])
    f.feed.dispose()
  })

  it('a failed Turn on now is told, not only logged (H5-21)', async () => {
    const refusedOn = setup({ execute: async () => 'AIDLC is switched off on the Plugins page (plugin-off)' })
    assert.equal(await refusedOn.actions.turnOn(), 'AIDLC could not be turned on: AIDLC is switched off on the Plugins page (plugin-off)')
    assert.deepEqual(refusedOn.calls, ['warn turning AIDLC on failed: AIDLC is switched off on the Plugins page (plugin-off)'])
    refusedOn.f.feed.dispose()
    const thrown = setup({ execute: async () => { throw new Error('remote closed') } })
    assert.equal(await thrown.actions.turnOn(), 'AIDLC could not be turned on: remote closed', 'never rejects')
    thrown.f.feed.dispose()
    const bare = setup({ execute: async () => '  ' })
    assert.equal(await bare.actions.turnOn(), WIRE.turnOnFailedBare, 'no empty reason')
    bare.f.feed.dispose()
    const fine = setup()
    assert.equal(await fine.actions.turnOn(), null)
    assert.deepEqual(fine.calls, ['execute /aidlc on'])
    fine.f.feed.dispose()
  })

  it('Turn on now runs /aidlc on; open file and open agent use the app', async () => {
    const { f, calls, actions } = setup()
    void actions.turnOn()
    await settle()
    actions.openFile('aidlc/tasks/task-41.md')
    actions.openAgent('child-7')
    assert.deepEqual(calls, ['execute /aidlc on', 'open cortex-resource://file/session/s1/aidlc/tasks/task-41.md', 'session child-7'])
    f.feed.dispose()
  })

  it('file addresses follow fileAddressFor', () => {
    assert.equal(fileAddressFor('s 1', undefined, 'docs/a b#c.md'), 'cortex-resource://file/session/s%201/docs/a%20b%23c.md')
    assert.equal(fileAddressFor('s1', 'C:\\work\\billing', 'C:\\work\\billing\\aidlc\\plan.md'), 'cortex-resource://file/session/s1/aidlc/plan.md')
    assert.equal(fileAddressFor('s1', '/home/me/w', '/home/me/w/aidlc/x.md'), 'cortex-resource://file/session/s1/aidlc/x.md')
    assert.equal(fileAddressFor('s1', '/home/me/w', '/etc/hosts'), 'cortex-resource://file/session/s1//etc/hosts')
    assert.equal(fileAddressFor('s1', undefined, './aidlc/x.md'), 'cortex-resource://file/session/s1/aidlc/x.md')
  })
})
