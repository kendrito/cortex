/**
 * Auto-open once per Session (FINAL-DESIGN 14 "Mount", MASTER-PLAN A.7; the watchFirstWorkflowRun pattern):
 * on activation or campaign detection, never when already open, never again after the person closed it,
 * never for a Session that was already engaged when first seen.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { AidlcLive, Detect } from '../../src/contract/index.js'
import { INITIAL_LIVE } from '../../src/contract/index.js'
import type { OpenTabRow } from '../../src/client/ctx.js'
import { engaged, watchAidlcEngagement } from '../../src/client/auto-open.js'
import { Box } from './helpers.js'

const ON: AidlcLive = { ...INITIAL_LIVE, active: true, mode: 'auto' }
const detect = (kind: Detect['kind'], stopped = false): Detect => ({ kind, pair: kind === 'general' ? null : { from: 'cpp', to: 'rust' }, lines: 100, files: 3, score: 0.9, signals: [], reversible: true, at: '2026-11-13T10:00:00.000Z', stopped })

function rig(initial: Record<string, unknown> = {}) {
  const mounted = new Box<string | undefined>(undefined)
  const openTabs = new Box<readonly OpenTabRow[]>([])
  const faces = new Map<string, Box<unknown>>()
  for (const [id, v] of Object.entries(initial)) faces.set(id, new Box<unknown>(v))
  let opened = 0
  const stop = watchAidlcEngagement({
    kind: 'aidlc', mounted, openTabs,
    faceOf: id => faces.get(id),
    retainInfo: () => undefined,
    open: () => { opened++; openTabs.set([...openTabs.getSnapshot(), { sessionId: mounted.getSnapshot()!, kind: 'aidlc' }]) },
  })
  return { mounted, openTabs, faces, opened: () => opened, stop }
}

describe('engaged', () => {
  it('is activation, or a translation or refactor campaign that was not stopped', () => {
    assert.equal(engaged(INITIAL_LIVE), false)
    assert.equal(engaged(ON), true)
    assert.equal(engaged({ ...INITIAL_LIVE, detect: detect('translation') }), true)
    assert.equal(engaged({ ...INITIAL_LIVE, detect: detect('refactor') }), true)
    assert.equal(engaged({ ...INITIAL_LIVE, detect: detect('general') }), false)
    assert.equal(engaged({ ...INITIAL_LIVE, detect: detect('translation', true) }), false)
  })
})

describe('auto-open', () => {
  it('opens once when the on-screen Session engages', () => {
    const r = rig({ s1: INITIAL_LIVE })
    r.mounted.set('s1')
    assert.equal(r.opened(), 0)
    r.faces.get('s1')!.set(ON)
    assert.equal(r.opened(), 1)
    r.faces.get('s1')!.set({ ...ON, rev: 3 })
    assert.equal(r.opened(), 1, 'once')
    r.stop()
  })

  it('opens on campaign detection', () => {
    const r = rig({ s1: INITIAL_LIVE })
    r.mounted.set('s1')
    r.faces.get('s1')!.set({ ...INITIAL_LIVE, detect: detect('translation') })
    assert.equal(r.opened(), 1)
    r.stop()
  })

  it('never for a Session already engaged when first seen', () => {
    const r = rig({ s1: ON })
    r.mounted.set('s1')
    assert.equal(r.opened(), 0)
    r.stop()
  })

  it('waits for the first value: undefined is not a baseline', () => {
    const r = rig({ s1: undefined })
    r.mounted.set('s1')
    r.faces.get('s1')!.set(ON)
    assert.equal(r.opened(), 0, 'the first defined value is the baseline')
    r.stop()
  })

  it('never when the pane is already open for the Session', () => {
    const r = rig({ s1: INITIAL_LIVE })
    r.openTabs.set([{ sessionId: 's1', kind: 'aidlc' }])
    r.mounted.set('s1')
    r.faces.get('s1')!.set(ON)
    assert.equal(r.opened(), 0)
    r.stop()
  })

  it('never again after the person closed it, also after switching Sessions', () => {
    const r = rig({ s1: INITIAL_LIVE, s2: INITIAL_LIVE })
    r.mounted.set('s1')
    r.faces.get('s1')!.set(ON)
    assert.equal(r.opened(), 1)
    r.openTabs.set([]) // the person closed it
    r.faces.get('s1')!.set({ ...ON, rev: 9 })
    r.mounted.set('s2'); r.mounted.set('s1')
    r.faces.get('s1')!.set({ ...INITIAL_LIVE }); r.faces.get('s1')!.set(ON)
    assert.equal(r.opened(), 1)
    r.stop()
  })

  it('stops listening when the Session leaves the screen and on dispose', () => {
    const r = rig({ s1: INITIAL_LIVE })
    r.mounted.set('s1')
    assert.equal(r.faces.get('s1')!.listeners, 1)
    r.mounted.set(undefined)
    assert.equal(r.faces.get('s1')!.listeners, 0)
    r.mounted.set('s1')
    r.stop()
    assert.equal(r.faces.get('s1')!.listeners, 0)
    assert.equal(r.mounted.listeners, 0)
  })
})
