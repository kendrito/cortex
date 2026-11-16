/**
 * The lanes in the mockup's markup (prefixed names), rendered statically from the scripted scenarios the
 * harness plays: the orchestrator row, task lanes in flight (ring, rail, status word, reserved fold
 * count, chevron, aria names, `aria-controls` to the detail), agent rows (at most four, "+n more agents",
 * name line with the handoff tag, failed activity in `bad-text`, no fill token as an inline text colour),
 * the staff lane, the empty sentence, the inline task detail, "Up next" and "Complete" (compact lines,
 * "Show all n"), module lanes, and the rings' geometry against the mockup's own formula. No banned words;
 * every class is a pane class.
 */

import { env } from '../pane-shell/dom-env.js'
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import type { GateKey, GateStatus, PaneInput } from '../../src/contract/index.js'
import { DEFAULT_UI, GATES, derive, taskDetail, type LaneView, type ModuleLaneView, type PaneView, type TaskLaneView } from '../../src/pane/model/index.js'
import { GateRail, GateRing, GateRingSvg, Lane, LaneTree, Lists, ModRing, TaskDetail, laneDomKey, laneFlip, paint } from '../../src/pane/components/lanes/index.js'
import { count, findChainedStep, findStep, parse, recordingActions, renderWith, stubCommands, viewAt } from './helpers.js'

after(() => { env.cleanup() })

const isTask = (l: LaneView): l is TaskLaneView => l.kind === 'task'
const isModule = (l: LaneView): l is ModuleLaneView => l.kind === 'module'
const flightTasks = (v: PaneView): TaskLaneView[] => v.lanes.filter(isTask)

const lanesHtml = (v: PaneView): string => renderWith(<LaneTree view={v} />)
const listsHtml = (v: PaneView): string => renderWith(<Lists view={v} />)

/**
 * The mockup's gateRingSVG (mockup.html), segment by segment: what the pane's ring must draw. One change: an
 * off gate (`skip`) is `idle` at 60 % as FINAL-DESIGN 6.1 r2 and MASTER-PLAN A.8b say (the mockup strokes it
 * in `line`; C.1 puts FINAL-DESIGN over the mockup).
 */
const GCOL: Record<string, string> = { pass: 'var(--ok)', warn: 'var(--wait-fill)', fail: 'var(--bad)', running: 'var(--run)', waiting: 'var(--wait-fill)', skip: 'var(--idle)', unknown: 'var(--ink-3-mark)' }
function mockupRing(st: readonly GateStatus[], size: number): { d: string; stroke: string; sw: number; dash: string | null; op: string | null; run: boolean }[] {
  const polar = (cx: number, cy: number, r: number, a: number): [number, number] => { const t = a * Math.PI / 180; return [cx + r * Math.cos(t), cy + r * Math.sin(t)] }
  const arc = (cx: number, cy: number, r: number, a0: number, a1: number): string => { const [x0, y0] = polar(cx, cy, r, a0), [x1, y1] = polar(cx, cy, r, a1); return `M${x0.toFixed(2)} ${y0.toFixed(2)} A${String(r)} ${String(r)} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}` }
  const sw = size < 20 ? 2.4 : 3; const c = size / 2, rr = size / 2 - sw / 2 - 2; const gap = size >= 40 ? 10 : size >= 20 ? 14 : 20
  return st.map((s, i) => {
    const a0 = -90 + i * 45 + gap / 2, a1 = -90 + (i + 1) * 45 - gap / 2
    return { d: arc(c, c, rr, a0, a1), stroke: GCOL[s] ?? 'var(--idle-mark)', sw, dash: s === 'unknown' ? (size < 20 ? '1.2 1.2' : '2 1.6') : null, op: s === 'waiting' ? '.55' : s === 'skip' ? '.6' : null, run: s === 'running' }
  })
}

describe('gate ring, rail and module ring', () => {
  const statuses: GateStatus[] = ['pass', 'warn', 'fail', 'running', 'waiting', 'skip', 'unknown', 'pending']
  for (const size of [16, 26, 48]) {
    it(`draws the mockup's eight segments at ${String(size)} px`, () => {
      const el = parse(renderWith(<GateRingSvg statuses={statuses} size={size} />))
      const svg = el.querySelector('svg')!
      assert.equal(svg.getAttribute('width'), String(size))
      assert.equal(svg.getAttribute('viewBox'), `0 0 ${String(size)} ${String(size)}`)
      assert.equal(svg.getAttribute('aria-hidden'), 'true')
      const paths = Array.from(el.querySelectorAll('path'))
      const want = mockupRing(statuses, size)
      assert.equal(paths.length, 8)
      paths.forEach((p, i) => {
        const w = want[i]!
        assert.equal(p.getAttribute('data-g'), String(i))
        assert.equal(p.getAttribute('d'), w.d, `segment ${String(i)} path`)
        assert.equal(p.getAttribute('stroke'), paint(w.stroke))
        assert.ok(p.getAttribute('stroke')!.startsWith('var(--aidlc-'), 'stroke is a pane token')
        assert.equal(Number(p.getAttribute('stroke-width')), w.sw)
        assert.equal(p.getAttribute('stroke-dasharray'), w.dash)
        assert.equal(p.getAttribute('stroke-opacity') === null ? null : Number(p.getAttribute('stroke-opacity')), w.op === null ? null : Number(w.op))
        assert.equal(p.getAttribute('stroke-linecap'), 'butt')
        assert.equal(p.getAttribute('fill'), 'none')
        assert.equal(p.classList.contains('aidlc-ringrun'), w.run)
        if (w.run) assert.match(p.getAttribute('style') ?? '', /animation:\s*aidlc-pulse 1\.6s ease-in-out infinite/u)
      })
    })
  }

  it('boxes the lane ring in a kit-derived span of its size', () => {
    const h = renderWith(<GateRing statuses={statuses} size={26} />)
    assert.match(h, /^<span class="aidlc-kd" style="width:26px;height:26px;display:block;flex:none"><svg width="26"/u)
  })

  it('draws the rail: eight pills in gate order with the reserved label row, hidden from screen readers', () => {
    const el = parse(renderWith(<GateRail statuses={statuses} />))
    const w = el.firstElementChild!
    assert.equal(w.className, 'aidlc-railw aidlc-kd')
    assert.equal(w.getAttribute('aria-hidden'), 'true')
    assert.deepEqual(Array.from(w.querySelectorAll('.aidlc-rail i')).map(i => i.className), statuses.map(s => 'aidlc-' + s))
    assert.deepEqual(Array.from(w.querySelectorAll('.aidlc-raillb span')).map(s => s.textContent), GATES.map(g => g.abbr))
    assert.equal(parse(renderWith(<GateRail statuses={statuses} labels={false} />)).querySelector('.aidlc-raillb'), null)
  })

  it('draws a module ring on its hairline track with the mockup arcs', () => {
    const el = parse(renderWith(<ModRing stats={{ total: 10, verified: 5, active: 2, failed: 1, parked: 1 }} size={26} />))
    const circle = el.querySelector('circle')!
    assert.equal(circle.getAttribute('stroke'), 'var(--aidlc-line-2)')
    assert.equal(circle.getAttribute('r'), String(26 / 2 - 3.5))
    const strokes = Array.from(el.querySelectorAll('path')).map(p => [p.getAttribute('stroke'), p.getAttribute('stroke-width')])
    assert.deepEqual(strokes, [['var(--aidlc-ok)', '3'], ['var(--aidlc-run)', '3'], ['var(--aidlc-bad)', '3'], ['var(--aidlc-wait-fill)', '2']])
    const full = parse(renderWith(<ModRing stats={{ total: 4, verified: 4, active: 0, failed: 0, parked: 0 }} size={16} />))
    assert.equal(full.querySelectorAll('circle').length, 2, 'a whole sweep is a second circle, as in the mockup')
  })
})

describe('the lane tree (docked general run)', () => {
  const step = findStep('general', v => flightTasks(v).some(l => l.agents.length > 0))
  assert.ok(step, 'a step with a task lane and agents')
  const { view } = viewAt(`scn=general&at=${String(step)}`)
  const el = parse(lanesHtml(view))

  it('draws the orchestrator row with its state ring, name, activity and accessible name', () => {
    const o = el.querySelector<HTMLButtonElement>('[data-aidlc-id="lane-orch"]')!
    assert.equal(o.tagName, 'BUTTON')
    assert.equal(o.className, 'aidlc-orchrow')
    assert.equal(o.getAttribute('data-open'), 'orch')
    assert.equal(o.getAttribute('aria-label'), view.orch.aria)
    assert.ok(o.querySelector(`.aidlc-orb.aidlc-s-${view.orch.status}`))
    assert.equal(o.querySelector('.aidlc-who')!.textContent, 'Orchestrator')
    assert.equal(o.querySelector('.aidlc-act .aidlc-swap')!.textContent, view.orch.activity)
  })

  it("opens with a visually hidden level 3 heading \"Tasks\" before the orchestrator row (FINAL-DESIGN 13, P6-15)", () => {
    const h = el.querySelector('[data-aidlc-id="lane-h3"]')!
    assert.ok(h, 'the heading is drawn')
    assert.equal(h.tagName, 'H3')
    assert.equal(h.className, 'aidlc-sr', 'hidden by the base sheet rule, so nothing drawn moves')
    assert.equal(h.textContent, 'Tasks')
    const o = el.querySelector('[data-aidlc-id="lane-orch"]')!
    assert.ok(h.compareDocumentPosition(o) & 4, 'the heading comes before the orchestrator row')
  })

  it('puts every lane in flight on the trunk, keyed per section', () => {
    const box = el.querySelector('[data-aidlc-id="lanebox"]')!
    assert.equal(box.getAttribute('role'), 'group')
    const lanes = Array.from(box.children) as HTMLElement[]
    assert.deepEqual(lanes.map(l => l.getAttribute('data-key')), view.lanes.map(l => l.key))
    assert.deepEqual(lanes.map(l => l.getAttribute('data-flip')), view.lanes.map(l => laneFlip('flight', l.key)))
    for (const l of lanes) assert.equal(l.className, 'aidlc-lane')
  })

  it('draws a task lane header as the mockup does, with aria-expanded and aria-controls', () => {
    for (const lane of flightTasks(view)) {
      const h = el.querySelector<HTMLButtonElement>(`button[data-lane="${lane.key}"]`)!
      assert.ok(h, `header of ${lane.key}`)
      assert.equal(h.className, 'aidlc-lane-h')
      assert.equal(h.getAttribute('data-aidlc-id'), `lh-${laneDomKey('flight', lane.key)}`)
      assert.equal(h.getAttribute('aria-expanded'), 'false')
      assert.equal(h.getAttribute('aria-label'), lane.aria)
      assert.match(lane.aria, /^Task \d+, .+\. \d of 8 gates passed\.$/u)
      const ld = el.querySelector(`[id="${h.getAttribute('aria-controls')!}"]`)!
      assert.ok(ld, 'aria-controls names the detail')
      assert.equal(ld.className, 'aidlc-ld')
      assert.equal(ld.parentElement, h.parentElement)
      assert.equal(h.querySelector('.aidlc-kd svg')!.getAttribute('width'), '26')
      const l1 = h.querySelector('.aidlc-l1')!
      assert.equal(l1.querySelector('.aidlc-who .aidlc-n')!.textContent, String(lane.id))
      assert.equal(l1.querySelector('.aidlc-who')!.textContent, `${String(lane.id)}${lane.title}`)
      assert.equal(l1.querySelector('.aidlc-fold.aidlc-rsv')!.textContent, lane.foldedText, 'the fold count is reserved from the start')
      assert.ok(l1.lastElementChild!.classList.contains('aidlc-chev'))
      const l2 = h.querySelector('.aidlc-l2')!
      assert.ok(l2.querySelector('.aidlc-railw'))
      const st = l2.querySelector('.aidlc-st')!
      assert.equal(st.textContent, lane.word)
      assert.ok(st.classList.contains(`aidlc-tone-${lane.tone}`))
    }
  })

  it('hangs at most four agent rows under a lane, each a button that opens its agent', () => {
    for (const lane of flightTasks(view)) {
      const rows = Array.from(el.querySelectorAll(`[data-key="${lane.key}"] > .aidlc-agents > .aidlc-arow`))
      assert.equal(rows.length, lane.agents.length)
      assert.ok(rows.length <= 4)
      rows.forEach((r, i) => {
        const a = lane.agents[i]!
        assert.equal(r.getAttribute('data-key'), a.key)
        assert.equal(r.getAttribute('data-open'), `agent:${a.id}`)
        assert.equal(r.getAttribute('aria-label'), a.aria)
        assert.ok(r.classList.contains(`aidlc-s-${a.status}`))
        assert.equal(r.classList.contains('aidlc-linger'), a.linger)
        assert.ok(r.querySelector(`.aidlc-anode.aidlc-s-${a.status} svg`))
        assert.equal(r.querySelector('.aidlc-nm .aidlc-rn')!.textContent, a.name)
        assert.equal(r.querySelector('.aidlc-l2 .aidlc-act .aidlc-swap')!.textContent, a.activity)
        assert.equal(r.querySelector('.aidlc-l2 .aidlc-el')!.textContent, a.elapsed)
      })
    }
  })

  it('draws no detail and no empty sentence while the plan has tasks', () => {
    assert.equal(el.querySelector('.aidlc-gl'), null)
    assert.equal(el.querySelector('.aidlc-empty-line'), null)
    const w = el.querySelector('[data-aidlc-id="lane-emptyw"]')!
    assert.equal(w.getAttribute('data-flip'), 'empty')
    assert.equal(w.getAttribute('data-ah'), '')
  })
})

describe('lane states', () => {
  it('says when tasks will appear before the plan is written', () => {
    const step = findStep('general', v => v.laneEmpty !== null)
    assert.ok(step)
    const { view } = viewAt(`scn=general&at=${String(step)}`)
    const p = parse(lanesHtml(view)).querySelector('[data-aidlc-id="lane-emptyw"] > p.aidlc-empty-line')!
    assert.equal(p.textContent, 'Tasks appear here once the design is approved and the plan is written.')
  })

  it('hangs agents with no task under the staff lane, which is not a button', () => {
    const step = findStep('general', v => v.lanes.some(l => l.kind === 'staff'))
    assert.ok(step)
    const { view } = viewAt(`scn=general&at=${String(step)}`)
    const staff = view.lanes.find(l => l.kind === 'staff')!
    const lane = parse(lanesHtml(view)).querySelector('[data-key="staff"]')!
    const h = lane.querySelector('.aidlc-lane-h')!
    assert.equal(h.tagName, 'DIV')
    assert.equal(h.querySelector('.aidlc-who')!.textContent, staff.kind === 'staff' ? staff.label : '')
    assert.equal(h.querySelector('.aidlc-st.aidlc-tone-idle')!.textContent, 'No task yet')
    assert.equal(lane.querySelectorAll('.aidlc-agents > .aidlc-arow').length, staff.agents.length)
  })

  it('folds a crowd into "+n more agents", which opens the activity list', () => {
    const step = findStep('general', v => v.lanes.some(l => l.more > 0), '&crowd=20')
    assert.ok(step)
    const { view } = viewAt(`scn=general&at=${String(step)}&crowd=20`)
    const lane = view.lanes.find(l => l.more > 0)!
    const box = parse(lanesHtml(view)).querySelector(`[data-key="${lane.key}"] > .aidlc-agents`)!
    assert.equal(box.querySelectorAll(':scope > .aidlc-arow').length, 4)
    const more = box.lastElementChild!
    assert.equal(more.className, 'aidlc-more-row')
    assert.equal(more.getAttribute('data-key'), 'more')
    assert.equal(more.getAttribute('data-open'), 'log')
    assert.equal(more.textContent, `+${String(lane.more)} more agent${lane.more > 1 ? 's' : ''}`)
    assert.equal(more.getAttribute('aria-label'), lane.moreAria)
  })

  it('shows the handoff tag whole and as a glyph with the whole text as its name', () => {
    // the tag shows for two revisions after a handoff, so it needs the model's memory of the step before
    // (the scripts hand off d3 <- t1 on task 42, c1 <- d2 and d2 <- c1 on task 43)
    const at = findChainedStep('general', v => v.lanes.some(l => l.agents.some(a => a.from !== null)))
    assert.ok(at, 'a step where an agent first shows its handoff')
    const view = at.view
    const a = view.lanes.flatMap(l => l.agents).find(x => x.from !== null)!
    assert.match(a.from ?? '', /^from /u)
    const nm = parse(lanesHtml(view)).querySelector(`.aidlc-arow[data-key="${a.key}"] .aidlc-nm`)
    assert.ok(nm, 'the agent row is drawn')
    assert.equal(nm.className, 'aidlc-who aidlc-nm')
    assert.equal(nm.querySelector('.aidlc-from')!.textContent, a.from)
    const hg = nm.querySelector('.aidlc-hg')
    assert.ok(hg, 'the handoff glyph is drawn')
    assert.equal(hg.getAttribute('role'), 'img')
    assert.equal(hg.getAttribute('aria-label'), a.fromLabel)
    assert.equal(hg.getAttribute('title'), a.fromLabel)
    assert.match(a.fromLabel ?? '', /^From /u)
  })

  it("never colours text with a status fill token in an inline style (text takes the -text forms)", () => {
    // The shell contrast suite checks the sheets; inline styles are the lanes' own, so they are checked here.
    // Fills (bad, ok, run, wait-fill) are below 4.5:1 as text on some surfaces; text uses bad-text, ok-text,
    // run-text or wait (tokens.ts, FINAL-DESIGN 2 "text uses the text values").
    const FILL_TEXT = /(?:^|;)\s*color:\s*var\(--aidlc-(?:bad|ok|run|wait-fill)\)/u
    const steps = new Set<number>([1])
    for (let s = 4; s <= 80; s += 4) steps.add(s)
    const failed = findStep('general', v => v.lanes.some(l => l.agents.some(a => a.failed)))
    if (failed) steps.add(failed)
    let styled = 0
    for (const step of steps) {
      const { view } = viewAt(`scn=general&at=${String(step)}`)
      for (const html of [lanesHtml(view), listsHtml(view)]) {
        for (const el of Array.from(parse(html).querySelectorAll<HTMLElement>('[style]'))) {
          const st = el.getAttribute('style') ?? ''
          if (!/(?:^|;)\s*color:/u.test(st)) continue
          styled++
          assert.doesNotMatch(st, FILL_TEXT, `step ${String(step)}: ${el.getAttribute('class') ?? ''} has a fill token as its text colour: ${st}`)
        }
      }
    }
    assert.ok(styled > 0, 'some inline text colours were checked')
  })

  it("draws a failed agent's activity in bad-text and an attempt after the name", () => {
    const step = findStep('general', v => v.lanes.some(l => l.agents.some(a => a.failed)))
    assert.ok(step, 'a step with a failed agent')
    const { view } = viewAt(`scn=general&at=${String(step)}`)
    const a = view.lanes.flatMap(l => l.agents).find(x => x.failed)!
    const row = parse(lanesHtml(view)).querySelector(`.aidlc-arow[data-key="${a.key}"]`)!
    assert.match(row.querySelector('.aidlc-act')!.getAttribute('style') ?? '', /(?:^|;)\s*color:\s*var\(--aidlc-bad-text\)/u)
    const retry = findStep('general', v => v.lanes.some(l => l.agents.some(x => x.attempt !== null)))
    assert.ok(retry, 'a step with a retry')
    const r = viewAt(`scn=general&at=${String(retry)}`).view
    const b = r.lanes.flatMap(l => l.agents).find(x => x.attempt !== null)!
    const em = parse(lanesHtml(r)).querySelector(`.aidlc-arow[data-key="${b.key}"] .aidlc-nm em`)!
    assert.equal(em.textContent, `attempt ${String(b.attempt)}`)
  })
})

describe('the inline task detail', () => {
  const step = findStep('general', v => flightTasks(v).some(l => l.agents.length > 0))
  assert.ok(step, 'a step with a task lane and agents')
  const first = flightTasks(viewAt(`scn=general&at=${String(step)}`).view)[0]!
  const { view } = viewAt(`scn=general&at=${String(step)}`, { open: first.key })
  const lane = flightTasks(view).find(l => l.key === first.key)!
  const el = parse(lanesHtml(view))
  const d = lane.detail!

  it('opens the lane: aria-expanded, the detail grid open, the gate list named for the task', () => {
    assert.ok(d, "the model fills the open lane's detail")
    const h = el.querySelector(`button[data-lane="${lane.key}"]`)!
    assert.equal(h.getAttribute('aria-expanded'), 'true')
    const ld = el.querySelector(`[id="${h.getAttribute('aria-controls')!}"]`)!
    assert.equal(ld.className, 'aidlc-ld aidlc-open')
    const gl = ld.querySelector('.aidlc-ldi > ul.aidlc-gl')!
    assert.equal(gl.getAttribute('aria-label'), `Gates for task ${String(lane.id)}`)
    assert.equal(gl.classList.contains('aidlc-stale-times'), d.staleTimes)
    assert.equal(gl.querySelectorAll(':scope > li.aidlc-gr').length, d.gates.length)
  })

  it('draws each gate row: dot, id, name with hard or soft, word, finding and history', () => {
    const rows = Array.from(el.querySelectorAll('ul.aidlc-gl > li'))
    rows.forEach((r, i) => {
      const g = d.gates[i]!
      assert.equal(r.getAttribute('aria-label'), g.aria)
      assert.equal(r.children[0]!.className, `aidlc-gm aidlc-${g.status}`)
      assert.equal(r.querySelector('.aidlc-gid')!.textContent, g.id)
      assert.equal(r.querySelector('.aidlc-gn')!.textContent, g.mode === 'off' ? g.name : `${g.name} ${g.mode === 'hard' ? 'hard' : 'soft'}`)
      assert.equal(r.querySelector('.aidlc-gs')!.className, `aidlc-gs aidlc-${g.status}`)
      assert.equal(r.querySelector('.aidlc-gs')!.textContent, g.word)
      assert.equal(r.querySelectorAll('.aidlc-gf').length, g.finding ? 1 : 0)
      assert.deepEqual(Array.from(r.querySelectorAll('.aidlc-gh')).map(x => x.textContent), g.history)
    })
  })

  it('draws the folded lines, the facts grid and the as-of line', () => {
    const ldi = el.querySelector(`[data-key="${lane.key}"] .aidlc-ldi`)!
    const lines = Array.from(ldi.querySelectorAll(':scope > .aidlc-fold-line')).map(x => x.textContent)
    assert.deepEqual(lines, [d.notYetChecked, d.offInProfile].filter((x): x is string => x !== null))
    assert.deepEqual(Array.from(ldi.querySelectorAll('dl.aidlc-facts > dt')).map(x => x.textContent), ['Requirements', 'Sub-tasks', 'Depends on', 'Review', 'File'])
    const pills = Array.from(ldi.querySelectorAll('.aidlc-pills > button.aidlc-pill.aidlc-req'))
    assert.deepEqual(pills.map(p => p.getAttribute('data-open')), d.requirements.map(q => `req:${q}`))
    assert.equal(ldi.querySelector('.aidlc-subs > span')!.textContent, d.subs.text)
    const seg = ldi.querySelector('.aidlc-subseg')!
    assert.equal(seg.getAttribute('role'), 'img')
    assert.equal(seg.querySelectorAll(':scope > i').length, Math.min(6, d.subs.segments.length))
    const file = ldi.querySelector('button.aidlc-link.aidlc-code.aidlc-ell')!
    assert.equal(file.textContent, d.file)
    assert.equal(ldi.lastElementChild!.className, 'aidlc-asof')
    assert.equal(ldi.lastElementChild!.textContent, d.asOf)
    assert.match(d.asOf, /^Gate results as of /u)
  })

  it('shows the whole title while open (the model marks the lane expanded; the sheet unclamps it)', () => {
    assert.equal(lane.expanded, true)
  })

  it('lists all eight gates in the inspector form, with no folded lines', () => {
    const task = viewAt(`scn=general&at=${String(step)}`).input.snapshot!.tasks!.find(t => t.id === lane.id)!
    const full = taskDetail(task, { full: true, words: new Map(), kitDown: false, stale: false, kitAsOf: null, checkAt: null, snapshotAt: null })
    const x = parse(renderWith(<TaskDetail detail={full} />))
    assert.equal(x.querySelectorAll('ul.aidlc-gl > li').length, 8)
    assert.equal(x.querySelectorAll('.aidlc-fold-line').length, 0)
  })
})

describe('gates off in the profile (Light preset: five of eight off)', () => {
  // Light = kit profile minimal: Planning, Implementation and Audit stay on, the other five are off (A.8b)
  const OFF: readonly GateKey[] = ['intake', 'design', 'validation', 'integration', 'deployment']
  const off = GATES.filter(g => OFF.includes(g.key))
  const offIdx = off.map(g => g.index)
  /** The scripted input as the host sends it for a Light repo: each off gate is `state: off`, `status: skip`, no result. */
  function light(input: PaneInput): PaneInput {
    const next = structuredClone(input)
    const snap = next.snapshot!
    if (snap.config) snap.config = { ...snap.config, profile: 'minimal', mode: 'assisted', design_approval: 'off', gates: snap.config.gates.map(d => (OFF.includes(d.key) ? { ...d, state: 'off' as const } : d)) }
    for (const t of snap.tasks ?? []) {
      t.gates = t.gates.map(g => (OFF.includes(g.key) ? { ...g, state: 'off' as const, status: 'skip' as const, top: null, findingCount: 0, source: 'derived' as const, as_of: null, attempt: 0, previous: [] } : g))
      if (t.blocking && OFF.includes(t.blocking.gate)) t.blocking = null
    }
    for (const k of OFF) snap.health.check.gates[k] = 'SKIP'
    snap.health.check.failing_hard = snap.health.check.failing_hard.filter(k => !OFF.includes(k))
    return next
  }
  const step = findStep('general', v => flightTasks(v).some(l => l.agents.length > 0) && v.upNext.rows.length > 0 && v.complete.rows.length > 0, '&tasks=14')
  assert.ok(step, 'a step with a lane in flight, Up next and Complete')
  const at = viewAt(`scn=general&at=${String(step)}&tasks=14`)
  const input = light(at.input)
  const first = flightTasks(at.view)[0]!
  const view = derive(input, { ...DEFAULT_UI, paneWidth: 420, open: first.key }, at.clock, null).view
  const lanesEl = parse(lanesHtml(view))
  const listsEl = parse(listsHtml(view))
  const taskLanes = [...view.lanes, ...view.upNext.rows, ...view.complete.rows].filter(isTask)

  it('the model hands every task lane its off gates as skip, in the ring and the rail', () => {
    assert.ok(taskLanes.length >= 3)
    for (const l of taskLanes) for (const i of offIdx) {
      assert.equal(l.ring[i], 'skip', `task ${String(l.id)} ring segment ${String(i)}`)
      assert.equal(l.rail[i], 'skip', `task ${String(l.id)} rail pill ${String(i)}`)
    }
  })

  it('draws every off segment in idle at 60 %: not dashed, not pulsing, never the pending or failed colour', () => {
    let rings = 0
    for (const root of [lanesEl, listsEl]) {
      for (const svg of Array.from(root.querySelectorAll('svg')).filter(s => s.querySelector('path[data-g]'))) {
        rings++
        for (const i of offIdx) {
          const p = svg.querySelector(`path[data-g="${String(i)}"]`)!
          assert.equal(p.getAttribute('stroke'), 'var(--aidlc-idle)')
          assert.equal(Number(p.getAttribute('stroke-opacity')), 0.6)
          assert.equal(p.getAttribute('stroke-dasharray'), null)
          assert.equal(p.classList.contains('aidlc-ringrun'), false)
        }
      }
    }
    assert.equal(rings, taskLanes.length, 'one ring per task lane, in flight and on the list lines')
  })

  it('draws every off pill as skip (the faint outline at 60 % of the sheet)', () => {
    const rails = Array.from(lanesEl.querySelectorAll('.aidlc-rail'))
    assert.ok(rails.length > 0)
    for (const r of rails) {
      const pills = Array.from(r.querySelectorAll('i'))
      for (const i of offIdx) assert.equal(pills[i]!.className, 'aidlc-skip')
    }
  })

  it('no status word names an off gate (never checking, failed or waiting on one)', () => {
    for (const l of taskLanes) for (const g of off) assert.ok(!l.word.includes(g.name), `task ${String(l.id)}: ${l.word}`)
  })

  it('the open lane folds the off gates into "Off in this profile" and lists none of them as rows or as not yet checked', () => {
    const lane = flightTasks(view).find(l => l.key === first.key)!
    const d = lane.detail!
    assert.ok(d, 'the open lane has its detail')
    assert.equal(d.offInProfile, `Off in this profile: ${off.map(g => g.name).join(', ')}`)
    const ldi = lanesEl.querySelector(`[data-key="${lane.key}"] .aidlc-ldi`)!
    const lines = Array.from(ldi.querySelectorAll(':scope > .aidlc-fold-line')).map(x => x.textContent ?? '')
    assert.ok(lines.includes(d.offInProfile))
    const notYet = lines.find(x => x.startsWith('Not yet checked'))
    if (notYet !== undefined) for (const g of off) assert.ok(!notYet.includes(g.name), notYet)
    const ids = Array.from(ldi.querySelectorAll('ul.aidlc-gl > li .aidlc-gid')).map(x => x.textContent)
    for (const g of off) assert.ok(!ids.includes(g.id), `no row for ${g.id}`)
  })

  it('the inspector form draws the off rows with the faint dot, "Off in this profile" and no hard or soft', () => {
    const task = input.snapshot!.tasks!.find(t => t.id === first.id)!
    const full = taskDetail(task, { full: true, words: new Map(), kitDown: false, stale: false, kitAsOf: null, checkAt: null, snapshotAt: null })
    const x = parse(renderWith(<TaskDetail detail={full} />))
    const rows = Array.from(x.querySelectorAll('ul.aidlc-gl > li'))
    assert.equal(rows.length, 8)
    for (const g of off) {
      const r = rows[g.index]!
      assert.equal(r.querySelector('.aidlc-gid')!.textContent, g.id)
      assert.equal(r.children[0]!.className, 'aidlc-gm aidlc-skip')
      assert.equal(r.querySelector('.aidlc-gs')!.textContent, 'Off in this profile')
      assert.equal(r.querySelector('.aidlc-gn')!.textContent, g.name)
      assert.equal(r.querySelector('.aidlc-gn em'), null)
      assert.equal(r.querySelectorAll('.aidlc-gf').length, 0)
      assert.equal(r.querySelector('button[data-act="morefindings"]'), null)
    }
  })
})

describe('Up next and Complete', () => {
  const step = findStep('general', v => v.upNext.rows.length > 0 && v.complete.rows.length > 0, '&tasks=14')
  assert.ok(step, 'a step with both lists')
  const { view } = viewAt(`scn=general&at=${String(step)}&tasks=14`)
  const el = parse(listsHtml(view))

  it('draws the heads with counts and the milestone', () => {
    const next = el.querySelector('[data-aidlc-id="rs-next"]')!
    assert.equal(next.getAttribute('data-flip'), 'rs-next')
    const head = next.querySelector('.aidlc-cl-head')!
    assert.equal(head.querySelector('b')!.textContent, 'Up next')
    assert.equal(head.firstElementChild!.textContent, `Up next ${view.upNext.head!.count}`)
    assert.equal(head.lastElementChild!.textContent, view.upNext.head!.right ?? '')
    const done = el.querySelector('[data-aidlc-id="rs-done"] .aidlc-cl-head')!
    assert.equal(done.firstElementChild!.textContent, `Complete ${view.complete.head!.count}`)
  })

  it('each head is a level 3 heading of its title and count; the toggle stays outside it (P6-15)', () => {
    for (const [zone, title, count] of [['rs-next', 'Up next', view.upNext.head!.count], ['rs-done', 'Complete', view.complete.head!.count]] as const) {
      const head = el.querySelector(`[data-aidlc-id="${zone}"] .aidlc-cl-head`)!
      const hs = Array.from(head.querySelectorAll('[role="heading"]'))
      assert.equal(hs.length, 1, `${zone}: one heading`)
      assert.equal(hs[0]!.getAttribute('aria-level'), '3')
      assert.equal(hs[0]!.textContent, `${title} ${String(count)}`)
      assert.equal(hs[0]!.querySelector('button'), null, `${zone}: no control inside the heading`)
    }
  })

  it('draws compact lines: 16 px ring, no rail, no agent rows, the right text, one key per section', () => {
    const lines = Array.from(el.querySelectorAll('[data-aidlc-id="rs-nextl"] > .aidlc-lane')) as HTMLElement[]
    assert.equal(lines.length, view.upNext.rows.length)
    lines.forEach((l, i) => {
      const lane = view.upNext.rows[i]!
      assert.equal(l.getAttribute('data-flip'), laneFlip('next', lane.key))
      assert.equal(l.querySelector('.aidlc-kd svg')!.getAttribute('width'), '16')
      assert.equal(l.querySelector('.aidlc-l2'), null)
      assert.equal(l.querySelector('.aidlc-agents'), null)
      assert.equal(l.querySelector('.aidlc-rsv'), null)
      if (isTask(lane) && lane.right) assert.equal(l.querySelector('.aidlc-fold')!.textContent, lane.right)
    })
    const done = Array.from(el.querySelectorAll('[data-aidlc-id="rs-donel"] > .aidlc-lane')) as HTMLElement[]
    done.forEach((l, i) => {
      const lane = view.complete.rows[i]!
      assert.equal(l.getAttribute('data-flip'), laneFlip('done', lane.key))
      if (isTask(lane) && lane.rightCode) assert.equal(l.querySelector('.aidlc-fold.aidlc-code')!.textContent, lane.right)
    })
  })

  it('shows three complete lines, then "Show all n"; with completeAll on, all of them and "Show fewer"', () => {
    // tasks 41 to 44 are complete well before the end of the fourteen-task run
    const many = findStep('general', v => (v.complete.head?.toggle ?? null) !== null, '&tasks=14')
    assert.ok(many, 'a step with more than three complete tasks')
    const v = viewAt(`scn=general&at=${String(many)}&tasks=14`).view
    const x = parse(listsHtml(v))
    assert.equal(x.querySelectorAll('[data-aidlc-id="rs-donel"] > .aidlc-lane').length, 3)
    const b = x.querySelector('[data-aidlc-id="rs-done"] button[data-act="allcomplete"]')!
    assert.equal(b.textContent, `Show all ${v.complete.head!.count}`)
    const all = viewAt(`scn=general&at=${String(many)}&tasks=14`, { completeAll: true }).view
    const y = parse(listsHtml(all))
    assert.ok(y.querySelectorAll('[data-aidlc-id="rs-donel"] > .aidlc-lane').length > 3)
    assert.equal(y.querySelector('button[data-act="allcomplete"]')!.textContent, 'Show fewer')
  })

  it('draws nothing in the heads when the lists are empty', () => {
    const early = findStep('general', v => v.upNext.rows.length === 0 && v.complete.rows.length === 0 && v.screen === 'pane')
    assert.ok(early)
    const x = parse(listsHtml(viewAt(`scn=general&at=${String(early)}`).view))
    assert.equal(x.querySelector('[data-aidlc-id="rs-next"]')!.innerHTML, '')
    assert.equal(x.querySelector('[data-aidlc-id="rs-done"]')!.innerHTML, '')
  })
})

describe('module lanes (translation campaign)', () => {
  it('draws modules with live agents in flight, with the proportional ring and the verified line', () => {
    const step = findStep('translation', v => v.lanes.some(isModule))
    assert.ok(step, 'a step with module lanes')
    const { view } = viewAt(`scn=translation&at=${String(step)}`)
    const el = parse(lanesHtml(view))
    for (const m of view.lanes.filter(isModule)) {
      const h = el.querySelector(`button[data-lane="${m.key}"]`)!
      assert.equal(h.getAttribute('aria-label'), m.aria)
      assert.equal(h.querySelector('.aidlc-who .aidlc-code')!.textContent, m.id)
      assert.equal(h.querySelector('.aidlc-l2 .aidlc-st')!.textContent, m.line)
      assert.ok(h.querySelector('.aidlc-l2 .aidlc-st')!.classList.contains(`aidlc-tone-${m.tone}`))
      assert.ok(h.querySelector('svg circle'), 'the hairline track')
    }
  })

  it('draws the module lines of the lists with their percent', () => {
    // the skeleton step plans the units; every module without a live agent is then on a list line
    const step = findStep('translation', v => v.upNext.rows.some(isModule) || v.complete.rows.some(isModule), '', 120)
    assert.ok(step, 'a step with module lines in Up next or Complete')
    const { view } = viewAt(`scn=translation&at=${String(step)}`)
    const m = [...view.upNext.rows, ...view.complete.rows].find(isModule)
    assert.ok(m)
    const h = parse(listsHtml(view)).querySelector(`button[data-lane="${m.key}"]`)
    assert.ok(h, 'the module line is drawn')
    assert.equal(h.querySelector('svg')!.getAttribute('width'), '16', 'the 16 px ring of a list line')
    assert.equal(h.querySelector('.aidlc-fold')!.textContent, `${String(m.pct)}%`)
  })
})

describe('words and names', () => {
  it('has no banned words and only pane classes in any lanes markup', () => {
    const queries = ['scn=general&at=12', 'scn=general&at=24&crowd=20', 'scn=general&at=29&tasks=14', 'scn=translation&at=20', 'scn=translation&at=35', 'scn=held', 'scn=paused', 'scn=kit', 'scn=stale', 'scn=finished']
    for (const q of queries) {
      const { view } = viewAt(q, { open: viewAt(q).view.lanes.find(l => l.kind !== 'staff')?.key ?? null })
      const h = lanesHtml(view) + listsHtml(view)
      assert.ok(!/\b(Claude|Anthropic|OpenAI|ChatGPT|Gemini|DeepSeek|Copilot)\b/u.test(h), `banned word in ${q}`)
      for (const m of h.matchAll(/class="([^"]*)"/gu)) for (const c of m[1]!.split(' ')) assert.ok(c.startsWith('aidlc-'), `class ${c} in ${q}`)
      assert.equal(count(h, 'undefined'), 0, `no "undefined" in ${q}`)
      assert.equal(count(h, 'NaN'), 0, `no NaN in ${q}`)
    }
  })

  it('names a lane for its section in the DOM, as the mockup does', () => {
    assert.equal(laneDomKey('flight', 't:41'), 'f-t-41')
    assert.equal(laneDomKey('next', 'm:geom.core'), 'up-m-geom-core')
    assert.equal(laneFlip('done', 't:40'), 'done:t:40')
    assert.equal(paint('var(--ok)'), 'var(--aidlc-ok)')
    assert.equal(paint('var(--aidlc-ok)'), 'var(--aidlc-ok)')
  })

  it('renders a lane on its own with the stub commands', () => {
    const { view } = viewAt('scn=general&at=24')
    const lane = view.lanes[0]
    assert.ok(lane, 'tasks 41 to 43 are in flight at step 24')
    const { commands } = stubCommands(recordingActions().actions)
    assert.ok(renderWith(<Lane lane={lane} />, commands).startsWith('<div class="aidlc-lane'))
  })
})
