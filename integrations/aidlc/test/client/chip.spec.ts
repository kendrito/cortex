/**
 * The tab chip (FINAL-DESIGN 5.1): every row of the table, and agreement with the pane's own chip
 * (`derive().view.chip`) on every step of the scripted scenarios, so the strip and the pane never say
 * different things (FINAL-DESIGN 11 item 11).
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { AidlcSnapshot, PaneInput } from '../../src/contract/index.js'
import { DevSource, parseParams, SCENARIOS } from '../../src/pane/dev/index.js'
import { derive } from '../../src/pane/model/index.js'
import { chipFor, rowTone } from '../../src/client/chip.js'
import { FakeTimers, snapshotAt } from './helpers.js'

const HOST = { fullscreen: false, visible: true, reducedMotion: false }
const inputOf = (snapshot: AidlcSnapshot | null): PaneInput => ({ snapshot, tree: null, session: { id: 's1', title: 't', running: true, modelLabel: null }, host: HOST })
const paneChip = (snapshot: AidlcSnapshot | null, loadFailed = false) => derive(inputOf(snapshot), { loadFailed }, 1_700_000_000_000).view.chip

describe('FINAL-DESIGN 5.1, row by row', () => {
  const g = snapshotAt('scn=general&at=24')

  it('off and not set up: no dot, no suffix', () => {
    assert.deepEqual(chipFor({ ...g, session: { ...g.session, active: false } }, false), { dot: null, text: '', aria: 'AIDLC' })
    assert.deepEqual(chipFor({ ...g, workspace: { ...g.workspace, installed: false } }, false), { dot: null, text: '', aria: 'AIDLC' })
  })

  it('loading reads Starting; loading failed reads Kit problem', () => {
    assert.deepEqual(chipFor(null, false), { dot: 'run', text: 'Starting', aria: 'AIDLC, Starting' })
    assert.deepEqual(chipFor(null, true), { dot: 'bad', text: 'Kit problem', aria: 'AIDLC, Kit problem' })
  })

  it('kit problem, paused, finished, needs the person', () => {
    assert.equal(chipFor({ ...g, kit: { ...g.kit, ok: false } }, false).text, 'Kit problem')
    assert.equal(chipFor({ ...g, kit: { ...g.kit, ok: false } }, false).dot, 'bad')
    const run = g.run!
    assert.deepEqual([chipFor({ ...g, run: { ...run, state: 'paused' } }, false).dot, chipFor({ ...g, run: { ...run, state: 'paused' } }, false).text], ['idle', 'Paused'])
    assert.deepEqual([chipFor({ ...g, run: { ...run, state: 'finished' } }, false).dot, chipFor({ ...g, run: { ...run, state: 'finished' } }, false).text], ['ok', 'Done'])
    assert.deepEqual([chipFor({ ...g, run: { ...run, state: 'waiting_human' } }, false).dot, chipFor({ ...g, run: { ...run, state: 'waiting_human' } }, false).text], ['wait', 'Needs you'])
  })

  it('tasks running show done/total; before tasks the phase name', () => {
    const c = chipFor(g, false)
    assert.equal(c.dot, 'run')
    assert.match(c.text, /^\d+\/\d+$|^[A-Z][a-z]/u)
    const early: AidlcSnapshot = { ...g, tasks: null, tasks_omitted: 0, done_count: 0, now: null, approvals: [], campaign: null, run: { ...g.run!, state: 'running', phase: 'design' } }
    assert.deepEqual(chipFor(early, false), paneChip(early))
    assert.equal(chipFor(early, false).text, 'Design', 'a phase name before tasks exist')
  })

  it('above the 400 task cap the chip counts done as the pane does, never more than the total', () => {
    // A scripted step that has both complete and open tasks.
    let withTasks: AidlcSnapshot | null = null
    for (let at = 40; at >= 1 && withTasks === null; at--) {
      const s = snapshotAt(`scn=general&at=${String(at)}`)
      const n = (s.tasks ?? []).filter(t => t.status === 'complete').length
      if (s.tasks && n > 0 && n < s.tasks.length) withTasks = s
    }
    assert.ok(withTasks, 'the general scenario has a step with complete and open tasks')
    const tasks = withTasks.tasks ?? []
    const complete = tasks.filter(t => t.status === 'complete').length
    const base: AidlcSnapshot = { ...withTasks, now: null, approvals: [], campaign: null, detect: null, run: { ...withTasks.run!, state: 'running', phase: 'implementation' } }
    const total = tasks.length + 50
    const text = (done: number, of: number): string => `${String(done)}/${String(of)}`
    // The workspace done count includes archived tasks, so it can be far above what this run plans.
    const over: AidlcSnapshot = { ...base, tasks_omitted: 50, done_count: 5000 }
    assert.equal(chipFor(over, false).text, text(complete + 50, total))
    assert.deepEqual(chipFor(over, false), paneChip(over))
    // Fewer done than the complete tasks sent: the sent count stands.
    const under: AidlcSnapshot = { ...base, tasks_omitted: 50, done_count: 0 }
    assert.equal(chipFor(under, false).text, text(complete, total))
    assert.deepEqual(chipFor(under, false), paneChip(under))
    // In between: only the part of the done count beyond the complete tasks sent fills the omitted ones.
    const mid: AidlcSnapshot = { ...base, tasks_omitted: 50, done_count: complete + 20 }
    assert.equal(chipFor(mid, false).text, text(complete + 20, total))
    assert.deepEqual(chipFor(mid, false), paneChip(mid))
    // No omitted tasks: the done count is not read at all.
    const none: AidlcSnapshot = { ...base, tasks_omitted: 0, done_count: 5000 }
    assert.equal(chipFor(none, false).text, text(complete, tasks.length))
    assert.deepEqual(chipFor(none, false), paneChip(none))
  })

  it('a running campaign shows verified/total units', () => {
    for (let at = 20; at <= 60; at += 5) {
      const s = snapshotAt(`scn=translation&at=${String(at)}`)
      if (s.campaign?.stage !== 'running' || s.now?.kind === 'approval' || s.run?.state === 'waiting_human') continue
      assert.match(chipFor(s, false).text, /^[\d,]+\/[\d,]+$/u)
      return
    }
    assert.fail('no running campaign step found')
  })

  it('a finished run whose campaign is not done does not read Done (N14)', () => {
    let live: AidlcSnapshot | null = null
    for (let at = 20; at <= 60 && !live; at += 5) {
      const s = snapshotAt(`scn=translation&at=${String(at)}`)
      if (s.campaign?.stage === 'running' && s.run) live = s
    }
    assert.ok(live?.campaign && live.run, 'no running campaign step found')
    const camp = live.campaign
    const closed: AidlcSnapshot = { ...live, now: null, approvals: [], run: { ...live.run, state: 'finished' } }
    // The run record is closed while the campaign still integrates, runs or waits: never Done, never the ok dot.
    for (const stage of ['integrating', 'running'] as const) {
      const chip = chipFor({ ...closed, campaign: { ...camp, stage } }, false)
      assert.notEqual(chip.text, 'Done', stage)
      assert.notEqual(chip.dot, 'ok', stage)
      assert.ok(!chip.aria.includes('Done'), stage)
    }
    assert.match(chipFor({ ...closed, campaign: { ...camp, stage: 'running' } }, false).text, /^[\d,]+\/[\d,]+$/u)
    // A card that asks for the person still wins over the count.
    const held = snapshotAt('scn=general&at=24').now ?? live.now
    if (held) assert.equal(chipFor({ ...closed, now: { ...held, kind: 'held' }, campaign: { ...camp, stage: 'integrating' } }, false).text, 'Needs you')
    // Done when the campaign is done, and when the campaign no longer counts (cancelled, stopped, none).
    const done = (s: AidlcSnapshot): void => assert.deepEqual([chipFor(s, false).dot, chipFor(s, false).text], ['ok', 'Done'])
    done({ ...closed, campaign: { ...camp, stage: 'done' } })
    done({ ...closed, campaign: { ...camp, stage: 'cancelled' } })
    done({ ...closed, campaign: null })
    if (closed.detect) done({ ...closed, detect: { ...closed.detect, stopped: true }, campaign: { ...camp, stage: 'integrating' } })
  })

  it('the chip of a finished run with an open campaign is the chip of the pane (N14, with the A03 change)', () => {
    let checked = 0
    for (let at = 20; at <= 60; at += 5) {
      const s = snapshotAt(`scn=translation&at=${String(at)}`)
      if (s.campaign?.stage !== 'running' || !s.run) continue
      for (const stage of ['integrating', 'running', 'done'] as const) {
        const closed: AidlcSnapshot = { ...s, now: null, approvals: [], run: { ...s.run, state: 'finished' }, campaign: { ...s.campaign, stage } }
        assert.deepEqual(chipFor(closed, false), paneChip(closed), `at ${String(at)}, stage ${stage}`)
        checked++
      }
    }
    assert.ok(checked > 0, 'no running campaign step found')
  })

  it('the session row dot: only states that ask for a look', () => {
    assert.deepEqual(['running', 'waiting_human', 'held', 'paused', 'failed', 'finished', 'cancelled', null].map(rowTone), ['run', 'wait', 'wait', 'idle', 'bad', null, null, null])
  })
})

describe('agreement with the pane on every scripted step', () => {
  it('equals derive().view.chip for every scenario and step', () => {
    let checked = 0
    for (const scn of SCENARIOS) {
      const max = scn === 'general' ? 40 : scn === 'translation' ? 70 : 1
      for (let at = 0; at <= max; at++) {
        const timers = new FakeTimers()
        const source = new DevSource({ params: parseParams(`scn=${scn}&at=${String(at)}`, 1600), timers })
        const snap = source.get().snapshot
        source.dispose()
        for (const failed of [false, true]) {
          assert.deepEqual(chipFor(snap, failed), paneChip(snap, failed), `${scn} at ${String(at)}${failed ? ' (load failed)' : ''}`)
          checked++
        }
      }
    }
    assert.ok(checked > 200)
  })
})
