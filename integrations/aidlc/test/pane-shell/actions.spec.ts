/**
 * The shell's pure decisions: where a target opens (mockup open()), the task behind "Show what is
 * missing", the Escape order (FINAL-DESIGN 13), the in-flight rule (MASTER-PLAN A.5 item 5), the mockup
 * `data-act` names for every contract action, and the setup preview toast.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it } from 'node:test'
import { NOW_ACTION_IDS, type AidlcSnapshot } from '../../src/contract/index.js'
import { DEFAULT_UI, TOAST } from '../../src/pane/model/index.js'
import { DATA_ACT, NOTE_MAX, NO_APPROVAL, cardAct, errorText, escapeStep, initialPaneUi, inFlightDone, IN_FLIGHT_MS, isWaiver, openTarget, resumeToast, taskForNow, approvalFor } from '../../src/pane/components/shell/actions.js'
import * as shellPane from '../../src/pane/components/shell/Pane.js'
import { FOCUS_CHAT_EVENT as CHAT_FOCUS } from '../../src/pane/chat/events.js'
import { FOCUS_CHAT_EVENT } from '../../src/pane/dev/props.js'
import { DEMO_LINGER } from '../../src/pane/dev/index.js'
import { sourceAt, stepWith } from './helpers.js'

describe('open()', () => {
  const ui = { ...DEFAULT_UI }
  it('docked: a task or module expands its lane in place and is focused; no layer', () => {
    assert.deepEqual(openTarget('task:43', ui, true), { patch: { layer: null, open: 't:43' }, focusLane: 't:43' })
    assert.deepEqual(openTarget('mod:poly', ui, true), { patch: { layer: null, open: 'm:poly' }, focusLane: 'm:poly' })
  })
  it('docked: everything else opens as a layer; a group opens nothing', () => {
    for (const t of ['agent:d1', 'orch', 'req:REQ-001', 'reqs', 'log', 'unit:92', 'inflight']) assert.deepEqual(openTarget(t, ui, true), { patch: { layer: t }, focusLane: null }, t)
    assert.equal(openTarget('group:complete', ui, true), null)
    assert.deepEqual(openTarget('modlist:poly', ui, true), { patch: { layer: 'mod:poly' }, focusLane: null })
  })
  it('full screen: every target is a selection in the inspector; a unit also moves the wafer focus', () => {
    assert.deepEqual(openTarget('task:43', ui, false), { patch: { sel: 'task:43' }, focusLane: null })
    assert.deepEqual(openTarget('modlist:poly', ui, false), { patch: { sel: 'mod:poly' }, focusLane: null })
    assert.deepEqual(openTarget('unit:92', ui, false), { patch: { sel: 'unit:92', waferFocus: 92 }, focusLane: null })
    assert.deepEqual(openTarget('group:complete', ui, false), { patch: { sel: 'group:complete' }, focusLane: null })
  })
})

describe('Escape order (13)', () => {
  it('tooltip, then popover, then layer, then selection; never full screen', () => {
    const all = { ...DEFAULT_UI, whyOpen: true, layer: 'log', sel: 'task:41' }
    assert.equal(escapeStep(all, true).step, 'tooltip')
    assert.deepEqual(escapeStep(all, false), { step: 'why', patch: { whyOpen: false } })
    assert.deepEqual(escapeStep({ ...all, whyOpen: false }, false), { step: 'layer', patch: { layer: null } })
    assert.deepEqual(escapeStep({ ...all, whyOpen: false, layer: null }, false), { step: 'selection', patch: { sel: null } })
    assert.equal(escapeStep(DEFAULT_UI, false).step, 'none')
  })
})

describe('in flight (A.5 item 5)', () => {
  it('stays disabled until a snapshot at or past the returned rev, or 10 s', () => {
    assert.equal(inFlightDone(null, 4, 0, 100), 'waiting', 'no rev yet')
    assert.equal(inFlightDone(5, 4, 0, 100), 'waiting')
    assert.equal(inFlightDone(5, 5, 0, 100), 'landed')
    assert.equal(inFlightDone(5, 6, 0, 100), 'landed')
    assert.equal(inFlightDone(5, 4, 0, IN_FLIGHT_MS), 'timeout')
  })
})

describe('actions', () => {
  it('every contract Now action has the mockup data-act name', () => {
    for (const id of NOW_ACTION_IDS) assert.ok(DATA_ACT[id], id)
    assert.equal(DATA_ACT.approve, 'approve')
    assert.equal(DATA_ACT['request-changes'], 'changes')
    assert.equal(DATA_ACT['show-error'], 'showerr')
    assert.equal(DATA_ACT['show-task'], 'showmissing')
    assert.equal(DATA_ACT['retry-kit'], 'retry')
    assert.equal(DATA_ACT['show-kit'], 'kitinfo')
  })
  it('the load-failed card retry is the mockup retryload; every other card keeps its action', () => {
    assert.equal(cardAct('loadfail', 'retry-kit'), 'retryload')
    assert.equal(DATA_ACT[cardAct('loadfail', 'retry-kit')], 'retryload')
    assert.equal(cardAct('kit', 'retry-kit'), 'retry-kit')
    assert.equal(cardAct('loadfail', 'resume'), 'resume')
  })
  it('"Show what is missing" opens the held task', () => {
    const s = sourceAt('scn=held')
    const snap = s.source.get().snapshot
    s.dispose()
    const t = taskForNow(snap)
    assert.equal(t, 43, 'the mockup opens task 43')
  })
  it('a task file reference wins, then the approval, then a task held for a person', () => {
    const snap = { now: { refs: [{ label: 'x', path: 'aidlc/tasks/m1/task-007.md' }] }, approvals: [{ task: 3 }], tasks: [{ id: 7, blocking: null }, { id: 9, blocking: { human_step: true } }] } as unknown as AidlcSnapshot
    assert.equal(taskForNow(snap), 7)
    assert.equal(taskForNow({ ...snap, now: { refs: [] } } as unknown as AidlcSnapshot), 3)
    assert.equal(taskForNow({ ...snap, now: null, approvals: [] } as unknown as AidlcSnapshot), 9)
    assert.equal(taskForNow(null), null)
  })
  it('an approval action finds its approval by id, else the first open one', () => {
    const at = stepWith('general', i => i.snapshot?.now?.kind === 'approval')
    assert.ok(at !== null)
    const s = sourceAt(`scn=general&at=${String(at)}`)
    const snap = s.source.get().snapshot!
    s.dispose()
    const id = snap.now!.actions.find(a => a.approval)?.approval ?? null
    assert.equal(approvalFor(snap, id)?.kind, 'design')
    assert.equal(approvalFor(snap, 'no-such')?.id, snap.approvals[0]!.id)
  })
  it('the setup preview toast counts files per top folder', () => {
    const plan = { v: 1 as const, kind: 'init' as const, workspace: '/w', profile: 'standard', mode: 'assisted', agent: 'generic' as const, count: 3, notes: [],
      files: [{ path: 'aidlc/a.md', action: 'create' as const }, { path: 'aidlc/b.md', action: 'update' as const }, { path: 'docs/c.md', action: 'create' as const }, { path: 'docs/d.md', action: 'keep' as const }] }
    assert.equal(TOAST.preview(plan), 'aidlc/ 2 files, docs/ 1 file')
  })
  it('the harness focus event is declared by the chat leaf only: the shell exports no copy', () => {
    assert.equal(CHAT_FOCUS, FOCUS_CHAT_EVENT)
    assert.equal('FOCUS_CHAT_EVENT' in shellPane, false)
  })
})

describe('the first interface state (initialPaneUi)', () => {
  const chat = { get: () => null, subscribe: () => () => undefined, send: () => null }
  const dev = (linger?: { doneMs: number; failedMs: number }) => ({ chat, clock: () => 0, ui: { view: 'timeline' as const, open: 't:43', sel: null }, approveRoute: false, ...(linger ? { linger } : {}) })
  it('without dev: the product defaults (20 s and 60 s linger windows, approve route on)', () => {
    const u = initialPaneUi(undefined)
    assert.deepEqual(u, { ...DEFAULT_UI, approveRoute: true, view: DEFAULT_UI.view, open: null })
    assert.equal(u.lingerMs, DEFAULT_UI.lingerMs); assert.equal(u.failedLingerMs, DEFAULT_UI.failedLingerMs)
  })
  it('the harness linger windows reach the model (DEMO_LINGER, non-finite: the source folds)', () => {
    const u = initialPaneUi(dev(DEMO_LINGER))
    assert.equal(u.lingerMs, Infinity); assert.equal(u.failedLingerMs, Infinity)
    assert.equal(u.approveRoute, false); assert.equal(u.view, 'timeline'); assert.equal(u.open, 't:43')
  })
  it('a dev without linger keeps the product windows; initialUi wins over everything', () => {
    assert.equal(initialPaneUi(dev()).lingerMs, DEFAULT_UI.lingerMs)
    const u = initialPaneUi(dev(DEMO_LINGER), { lingerMs: 5, paneWidth: 1440 })
    assert.equal(u.lingerMs, 5); assert.equal(u.failedLingerMs, Infinity); assert.equal(u.paneWidth, 1440)
  })
})

describe('toasts and the note limit (hand-off review H5-5, H5-6)', () => {
  it('the approve toast names what was approved: a design, a checkpoint, the evidence of a waiver', () => {
    assert.equal(TOAST.approvedFor('design', false), 'Design approved')
    assert.equal(TOAST.approvedFor('checkpoint', false), 'Checkpoint approved')
    assert.equal(TOAST.approvedFor('checkpoint', true), 'Evidence accepted')
    assert.equal(isWaiver({ id: 'gval-waiver-r1', node: null }), true)
    assert.equal(isWaiver({ id: 'a1', node: 'gval' }), true)
    assert.equal(isWaiver({ id: 'a1', node: 'design' }), false)
    assert.equal(isWaiver({ id: 'a1', node: null }), false)
  })
  it('a resume action labelled Resume toasts "Resumed"; "Check again" and "Retry" toast "Checking again"', () => {
    assert.equal(resumeToast('Resume'), 'resumed')
    assert.equal(resumeToast('Resume the run'), 'resumed')
    assert.equal(resumeToast(undefined), 'resumed')
    assert.equal(resumeToast('Check again'), 'checking')
    assert.equal(resumeToast('Retry'), 'checking')
    assert.equal(TOAST.checking, 'Checking again')
  })
  it('the note field stops at the host note limit and the no-approval words are the host words', () => {
    const host = readFileSync(resolve(process.cwd(), 'src', 'host', 'loop', 'actions.ts'), 'utf8')
    const m = /export const NOTE_MAX = (\d+)/u.exec(host)
    assert.ok(m, 'the host exports NOTE_MAX')
    assert.equal(NOTE_MAX, Number(m[1]))
    assert.equal(NO_APPROVAL, 'This approval is no longer open.')
    assert.equal(errorText(new Error('lost')), 'lost')
    assert.equal(errorText('plain'), 'plain')
  })
})
