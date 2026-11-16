/**
 * The campaign view in a DOM (jsdom): the wafer is one tab stop that the arrow keys move (mockup keydown
 * handler) and that follows a full-screen unit selection; a cell opens its unit, a grouped row opens the
 * module's unit list; the unit view fetches its evidence when it opens and when the unit's state changes,
 * fills its rows in place and opens the target file, and names the evidence level only from a record of
 * the unit's current state; a failed fetch keeps the rows; bench, parked and module rows open what they
 * name (also through the lanes' slot, mounted as Lane.tsx mounts it); an expanded module lane's cells are
 * one tab stop that the arrow keys and clicks move; the tab
 * stop survives a remount (the shell's `ui.waferFocus`); a unit that leaves the active set keeps its last
 * record while it is fetched again by index; an update that does not touch the campaign changes nothing
 * in its DOM (D.1: structural sharing plus memo); parked rows come and go by key; the docked bench moves
 * on the live engine (faked layout, frames driven by hand): it grows in whole when it appears, a slot
 * glides to a new height, a hole takes over from the row it replaced, and the "more in flight" link folds
 * out where it was, none of it moving anything by more than the column budget in one frame.
 */

import { env } from '../pane-shell/dom-env.js'
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { act, type ReactNode } from 'react'
import { UNIT_CHARS, type Campaign, type PaneInput, type UnitEvidence } from '../../src/contract/index.js'
import { BenchRegion, CampaignBlock, CampaignDetail, CampaignRegion, ModuleDetail, ParkedRegion } from '../../src/pane/components/campaign/index.js'
import { LANE_SLOTS } from '../../src/pane/components/lanes/slots.js'
import { CAMP, type PaneView } from '../../src/pane/model/index.js'
import { MotionEngine } from '../../src/pane/motion/engine.js'
import { MotionColumn, MotionContext } from '../../src/pane/motion/react.js'
import { LM_DT, LM_V } from '../../src/pane/motion/rules.js'
import { Provide, SESSION_MODEL, bigInput, evidence, recorder, translationInput, viewOf, type Recorder } from './helpers.js'

after(() => { env.cleanup() })

async function mount(node: (r: Recorder) => ReactNode, rec: Recorder = recorder()) {
  const { createRoot } = await import('react-dom/client')
  const doc = env.window.document
  const host = doc.createElement('div'); doc.body.appendChild(host)
  const root = createRoot(host)
  const render = async (n: ReactNode): Promise<void> => { await act(async () => { root.render(<Provide cmds={rec.cmds}>{n}</Provide>) }) }
  await render(node(rec))
  const q = <T extends Element = HTMLElement>(sel: string): T => { const el = host.querySelector<T>(sel); assert.ok(el, `no ${sel}`); return el }
  const click = async (sel: string): Promise<void> => { await act(async () => { q(sel).dispatchEvent(new env.window.MouseEvent('click', { bubbles: true })) }) }
  const key = async (el: Element, k: string): Promise<void> => { await act(async () => { el.dispatchEvent(new env.window.KeyboardEvent('keydown', { key: k, bubbles: true })) }) }
  const unmount = async (): Promise<void> => { await act(async () => { root.unmount() }); host.remove() }
  return { host, q, click, key, render, unmount, rec }
}
type Mounted = Awaited<ReturnType<typeof mount>>

async function withMount(node: (r: Recorder) => ReactNode, body: (m: Mounted) => Promise<void>, rec?: Recorder): Promise<void> {
  const m = await mount(node, rec)
  try { await body(m) } finally { await m.unmount() }
}

const block = (v: PaneView, follow: number | null = null) => <CampaignBlock campaign={v.campaign!} inPlan={false} selected={null} follow={follow} />
const active = (): Element | null => env.window.document.activeElement
/** Lets a resolved fetch land: its state update may be scheduled outside act, so wait one macrotask inside act. */
const settle = async (): Promise<void> => { await act(async () => { await new Promise<void>(r => { setImmediate(r) }) }) }

describe('the wafer', () => {
  const { view } = viewOf(translationInput())
  it('is one tab stop that the arrow keys move: one cell left and right, 20 up and down, clamped', async () => {
    await withMount(() => block(view), async m => {
      const cell = (i: number): HTMLElement => m.q(`button[data-cell="${String(i)}"]`)
      assert.equal(m.host.querySelectorAll('button[data-cell][tabindex="0"]').length, 1)
      assert.equal(cell(0).tabIndex, 0)
      cell(0).focus()
      await m.key(cell(0), 'ArrowRight')
      assert.equal(active()?.getAttribute('data-cell'), '1')
      assert.equal(cell(1).tabIndex, 0); assert.equal(cell(0).tabIndex, -1)
      await m.key(cell(1), 'ArrowDown')
      assert.equal(active()?.getAttribute('data-cell'), '21')
      await m.key(cell(21), 'ArrowUp')
      assert.equal(active()?.getAttribute('data-cell'), '1')
      await m.key(cell(1), 'ArrowLeft'); await m.key(cell(0), 'ArrowLeft')
      assert.equal(active()?.getAttribute('data-cell'), '0')
      await m.key(cell(0), 'Enter')
      assert.equal(active()?.getAttribute('data-cell'), '0')
      assert.deepEqual(m.rec.ui.map(u => u.waferFocus), [1, 21, 1, 0, 0])
      assert.equal(m.host.querySelectorAll('button[data-cell][tabindex="0"]').length, 1)
    })
  })
  it('a cell opens its unit', async () => {
    await withMount(() => block(view), async m => {
      await m.click('button[data-cell="92"]')
      assert.deepEqual(m.rec.opened, ['unit:92'])
    })
  })
  it('the tab stop follows a full-screen unit selection', async () => {
    await withMount(() => block(view), async m => {
      await m.render(block(view, 50))
      assert.equal(m.q<HTMLElement>('button[data-cell="50"]').tabIndex, 0)
      assert.equal(m.host.querySelectorAll('button[data-cell][tabindex="0"]').length, 1)
    })
  })
  it('full screen, a repeat open of the selected unit puts the tab stop back on it (mockup open())', async () => {
    await withMount(() => block(view, 92), async m => {
      const cell = (i: number): HTMLElement => m.q(`button[data-cell="${String(i)}"]`)
      assert.equal(cell(92).tabIndex, 0)
      cell(92).focus()
      await m.key(cell(92), 'ArrowRight')
      assert.equal(cell(93).tabIndex, 0)
      await m.click('button[data-cell="92"]')
      assert.deepEqual(m.rec.opened, ['unit:92'])
      assert.equal(cell(92).tabIndex, 0, 'the stop is back on the opened unit')
      assert.equal(m.host.querySelectorAll('button[data-cell][tabindex="0"]').length, 1)
    })
  })
  it('docked, a click leaves the tab stop where it is (mockup open() sets it in full screen only)', async () => {
    await withMount(() => block(view), async m => {
      const cell = (i: number): HTMLElement => m.q(`button[data-cell="${String(i)}"]`)
      cell(0).focus()
      await m.key(cell(0), 'ArrowRight')
      await m.click('button[data-cell="92"]')
      assert.equal(cell(1).tabIndex, 0)
      assert.equal(cell(92).tabIndex, -1)
      assert.equal(m.host.querySelectorAll('button[data-cell][tabindex="0"]').length, 1)
    })
  })
  it("the tab stop survives a remount: it starts where the shell's ui.waferFocus left it", async () => {
    let kept = -1
    await withMount(() => block(view), async m => {
      const cell = (i: number): HTMLElement => m.q(`button[data-cell="${String(i)}"]`)
      cell(0).focus()
      await m.key(cell(0), 'ArrowRight')
      await m.key(cell(1), 'ArrowDown')
      assert.equal(cell(21).tabIndex, 0)
      kept = m.rec.ui[m.rec.ui.length - 1]?.waferFocus ?? -1
    })
    assert.equal(kept, 21)
    await withMount(() => block(view), async m => {
      assert.equal(m.q<HTMLElement>('button[data-cell="21"]').tabIndex, 0)
      assert.equal(m.q<HTMLElement>('button[data-cell="0"]').tabIndex, -1)
      assert.equal(m.host.querySelectorAll('button[data-cell][tabindex="0"]').length, 1)
    }, recorder(translationInput(), undefined, { waferFocus: kept }))
    await withMount(() => block(view, 50), async m => {
      assert.equal(m.q<HTMLElement>('button[data-cell="50"]').tabIndex, 0, 'a full-screen selection still leads')
    }, recorder(translationInput(), undefined, { waferFocus: kept }))
  })
  it("grouped (1,800 units): a row opens the module's unit list", async () => {
    const big = viewOf(bigInput(1800)).view
    await withMount(() => block(big), async m => {
      assert.equal(m.host.querySelectorAll('button[data-cell]').length, 0)
      await m.click('button[data-open="modlist:poly"]')
      assert.deepEqual(m.rec.opened, ['modlist:poly'])
    })
  })
})

describe('an update that does not touch the campaign (D.1)', () => {
  it('keeps the campaign view and its DOM as they were', async () => {
    const a = viewOf(translationInput())
    const input: PaneInput = translationInput()
    input.snapshot!.now = { ...input.snapshot!.now!, detail: 'Another sentence in the Now card.' }
    const b = viewOf(input, {}, a.memo)
    assert.notEqual(a.view.now, b.view.now, 'the update reached the view')
    assert.equal(b.view.campaign, a.view.campaign, 'structurally shared')
    assert.equal(b.view.bench, a.view.bench)
    assert.equal(b.view.parked, a.view.parked)
    const both = (v: PaneView) => <><CampaignRegion view={v} inPlan={false} /><BenchRegion view={v} /><ParkedRegion view={v} /></>
    await withMount(() => both(a.view), async m => {
      let n = 0
      const mo = new env.window.MutationObserver(r => { n += r.length })
      mo.observe(m.host, { subtree: true, childList: true, attributes: true, characterData: true })
      await m.render(both(b.view))
      n += mo.takeRecords().length
      mo.disconnect()
      assert.equal(n, 0)
    })
  })
})

describe('the unit view (8.5)', () => {
  const unitView = (ui: { layer: string }, edit?: Parameters<typeof translationInput>[0]) => {
    const { view } = viewOf(translationInput(edit), ui)
    return <CampaignDetail view={view} selection={view.layer!.view} inspector={false} />
  }
  const dd = (m: Mounted, label: string): string => {
    const dt = Array.from(m.host.querySelectorAll('dt')).find(d => d.textContent === label)
    assert.ok(dt, `no ${label}`)
    return dt.nextElementSibling?.textContent ?? ''
  }
  const heading = (m: Mounted): string => m.q('.aidlc-h4').textContent ?? ''
  it('fetches the evidence when it opens and fills the rows in place', async () => {
    const rec = recorder(translationInput(), () => Promise.resolve(evidence()))
    await withMount(() => unitView({ layer: 'unit:92' }), async m => {
      await settle()
      assert.deepEqual(m.rec.fetched, ['poly::clip_ring'])
      assert.equal(heading(m), 'Evidence: static', "the record's own level")
      assert.equal(dd(m, 'Golden pairs'), '214 of 217 match')
      assert.ok(m.q('dd .aidlc-tone-bad'))
      assert.equal(dd(m, 'Attempts'), '2, 2 repair rounds')
      assert.equal(dd(m, 'Target'), 'src/poly/clip_ring.rs')
      assert.equal(dd(m, 'Model'), SESSION_MODEL, 'the session model label over the record model (FINAL-DESIGN 5.8)')
      assert.equal(m.host.querySelectorAll('dt').length, 9)
      await m.click('dd button[data-act="noop"]')
      assert.deepEqual(m.rec.files, ['src/poly/clip_ring.rs'])
    }, rec)
  })
  it("fetches again when the unit's state changes", async () => {
    let state: UnitEvidence['state'] = 'failed'
    const rec = recorder(translationInput(), () => Promise.resolve(evidence({ state })))
    await withMount(() => unitView({ layer: 'unit:92' }), async m => {
      await settle()
      state = 'equivalence'
      await m.render(unitView({ layer: 'unit:92' }, c => { const u = c.active.find(x => x.index === 92)!; u.step = 'equivalence'; u.message = null }))
      await settle()
      assert.deepEqual(m.rec.fetched, ['poly::clip_ring', 'poly::clip_ring'])
      await m.render(unitView({ layer: 'unit:92' }, c => { const u = c.active.find(x => x.index === 92)!; u.step = 'equivalence'; u.message = null }))
      assert.equal(m.rec.fetched.length, 2, 'not on a render that changes nothing')
    }, rec)
  })
  it('a unit no agent works on is fetched by its index', async () => {
    const rec = recorder(translationInput(), id => Promise.resolve(evidence({ id, state: 'verified', level: 'differential+fuzz' })))
    await withMount(() => unitView({ layer: 'unit:5' }), async m => {
      await settle()
      assert.deepEqual(m.rec.fetched, ['5'])
      assert.equal(heading(m), 'Evidence: differential and fuzz')
    }, rec)
  })
  it('a verified unit checked by its test suite (JS to TS) reads tests only, as its record says', async () => {
    const rec = recorder(translationInput(), id => Promise.resolve(evidence({ id, state: 'verified', level: 'tests-only', golden: { matched: 0, total: 0 }, mismatches: [] })))
    await withMount(() => unitView({ layer: 'unit:5' }), async m => {
      await settle()
      assert.equal(heading(m), 'Evidence: tests only')
      assert.equal(dd(m, 'Golden pairs'), 'Not compared yet')
    }, rec)
  })
  it('names no level while the record is on its way', async () => {
    const gate: { release?: (e: UnitEvidence) => void } = {}
    const rec = recorder(translationInput(), () => new Promise<UnitEvidence>(r => { gate.release = r }))
    await withMount(() => unitView({ layer: 'unit:5' }), async m => {
      await settle()
      assert.equal(heading(m), 'Evidence: not read yet', 'a verified unit is not called differential and fuzz before its record')
      const release = gate.release
      assert.ok(release)
      await act(async () => { release(evidence({ id: '5', state: 'verified', level: 'differential' })) })
      await settle()
      assert.equal(heading(m), 'Evidence: differential')
    }, rec)
  })
  describe('a unit that leaves the active set (its fetch id turns from the contract id to the index)', () => {
    const verified = (c: Campaign): void => {
      c.active = c.active.filter(u => u.index !== 92)
      c.units = c.units!.slice(0, 92) + UNIT_CHARS.verified + c.units!.slice(93)
    }
    const noDash = (m: Mounted): void => {
      const values = Array.from(m.host.querySelectorAll('dd')).map(d => d.textContent ?? '')
      assert.equal(values.length, 9)
      assert.ok(!values.includes(CAMP.pending), `no row blanked: ${values.join(' | ')}`)
    }
    it('keeps the last record until the new one resolves, then fills it in place', async () => {
      const gate: { release?: (e: UnitEvidence) => void } = {}
      const rec = recorder(translationInput(), id => (id === 'poly::clip_ring' ? Promise.resolve(evidence()) : new Promise<UnitEvidence>(r => { gate.release = r })))
      await withMount(() => unitView({ layer: 'unit:92' }), async m => {
        await settle()
        assert.equal(dd(m, 'Golden pairs'), '214 of 217 match')
        await m.render(unitView({ layer: 'unit:92' }, verified))
        await settle()
        assert.deepEqual(m.rec.fetched, ['poly::clip_ring', '92'])
        assert.equal(dd(m, 'Golden pairs'), '214 of 217 match', 'the old record stays')
        assert.equal(heading(m), 'Evidence: not read yet', 'but not its level: it is of an earlier state')
        noDash(m)
        const release = gate.release
        assert.ok(release)
        await act(async () => { release(evidence({ id: '92', state: 'verified', level: 'differential+fuzz', golden: { matched: 217, total: 217 }, mismatches: [], fuzz_seconds: 60, coverage_src: 92 })) })
        await settle()
        assert.equal(dd(m, 'Golden pairs'), '217 of 217 match')
        assert.equal(heading(m), 'Evidence: differential and fuzz')
        assert.equal(dd(m, 'Coverage'), '92% of the source unit')
        noDash(m)
      }, rec)
    })
    it('keeps the last record when the new fetch fails (the host serves no index yet)', async () => {
      const rec = recorder(translationInput(), id => (id === 'poly::clip_ring' ? Promise.resolve(evidence()) : Promise.reject(new Error('not served yet'))))
      await withMount(() => unitView({ layer: 'unit:92' }), async m => {
        await settle()
        await m.render(unitView({ layer: 'unit:92' }, verified))
        await settle()
        assert.deepEqual(m.rec.fetched, ['poly::clip_ring', '92'])
        assert.equal(dd(m, 'Golden pairs'), '214 of 217 match')
        assert.equal(heading(m), 'Evidence: could not be read', 'the failed read is named; the level of the failed record is not carried over to verified')
        noDash(m)
      }, rec)
    })
  })
  it('a failed fetch keeps the provisional rows and says that the evidence could not be read', async () => {
    await withMount(() => unitView({ layer: 'unit:92' }), async m => {
      await settle()
      assert.equal(heading(m), 'Evidence: could not be read')
      assert.equal(m.host.querySelectorAll('dt').length, 9)
      assert.equal(dd(m, 'Golden pairs'), '–')
      assert.equal(dd(m, 'Agent').length > 0, true)
    })
  })
})

describe('rows open what they name', () => {
  it('bench rows, the "more in flight" link, parked rows, module cells and the unit list link', async () => {
    const big = viewOf(bigInput(1800), { layer: 'mod:poly' }).view
    const fixture = viewOf(translationInput(), { layer: 'mod:poly' }).view
    const fsel = fixture.layer!.view
    const bsel = big.layer!.view
    assert.ok(fsel.kind === 'mod' && bsel.kind === 'mod')
    await withMount(() => <>
      <BenchRegion view={big} />
      <ParkedRegion view={fixture} />
      <ModuleDetail moduleId="poly" detail={fsel.detail} names={fixture.campaign!.wafer!.names} />
      <div className="g"><ModuleDetail moduleId="poly" detail={bsel.detail} /></div>
    </>, async m => {
      await m.click('[data-aidlc-id="rs-bench"] button.aidlc-urow')
      await m.click('button.aidlc-more-fl')
      await m.click('button[data-flip="pk:168"]')
      await m.click('.aidlc-cells button[data-open="unit:62"]')
      await m.click('.g button[data-open="modlist:poly"]')
      assert.equal(m.rec.opened.length, 5)
      assert.match(m.rec.opened[0]!, /^unit:\d+$/u)
      assert.deepEqual(m.rec.opened.slice(1), ['inflight', 'unit:168', 'unit:62', 'modlist:poly'])
    })
  })
})

describe('the module lane slot (A08b lanes/slots.ts)', () => {
  it("mounted as Lane.tsx mounts it (moduleId and detail, no names): labels from the detail's names, cells and rows open", async () => {
    const fixture = viewOf(translationInput(), { layer: 'mod:poly' }).view
    const sel = fixture.layer!.view
    assert.ok(sel.kind === 'mod')
    const r = sel.detail.rows[0]!
    const before = LANE_SLOTS.ModuleDetail
    LANE_SLOTS.ModuleDetail = ModuleDetail
    try {
      const Slot = LANE_SLOTS.ModuleDetail
      await withMount(() => <div className="aidlc-ldi"><Slot moduleId="poly" detail={sel.detail} /></div>, async m => {
        assert.ok(m.q('.aidlc-ldi').firstElementChild?.classList.contains('aidlc-fold-line'), 'a fragment: no wrapper')
        assert.ok(m.q(`.aidlc-cells button[data-open="unit:${String(r.index)}"]`).getAttribute('aria-label')!.startsWith(`${r.name}, `))
        await m.click('.aidlc-cells button[data-open="unit:62"]')
        await m.click(`.aidlc-ldi > button.aidlc-urow[data-open="unit:${String(r.index)}"]`)
        assert.deepEqual(m.rec.opened, ['unit:62', `unit:${String(r.index)}`])
      })
    } finally { LANE_SLOTS.ModuleDetail = before }
  })
  it('its cells are a group with one tab stop that the arrow keys and clicks move (the wafer pattern)', async () => {
    const fixture = viewOf(translationInput(), { layer: 'mod:poly' }).view
    const sel = fixture.layer!.view
    assert.ok(sel.kind === 'mod')
    const first = sel.detail.offset
    const last = first + sel.detail.cells.length - 1
    await withMount(() => <ModuleDetail moduleId="poly" detail={sel.detail} />, async m => {
      const group = m.q('.aidlc-cells')
      assert.equal(group.getAttribute('role'), 'group')
      assert.equal(group.getAttribute('aria-label'), 'Units in poly')
      const cell = (i: number): HTMLElement => m.q(`.aidlc-cells button[data-open="unit:${String(i)}"]`)
      const stops = (): string[] => Array.from(m.host.querySelectorAll('.aidlc-cells button[tabindex="0"]')).map(b => b.getAttribute('data-open')!)
      assert.deepEqual(stops(), [`unit:${String(first)}`])
      cell(first).focus()
      await m.key(cell(first), 'ArrowRight')
      assert.equal(active(), cell(first + 1))
      assert.deepEqual(stops(), [`unit:${String(first + 1)}`])
      await m.key(cell(first + 1), 'ArrowDown')
      assert.equal(active(), cell(first + 21))
      await m.key(cell(first + 21), 'ArrowDown')
      assert.equal(active(), cell(last), 'clamped to the last cell of the module')
      await m.key(cell(last), 'ArrowLeft')
      assert.equal(active(), cell(last - 1))
      await m.key(cell(last - 1), 'ArrowUp')
      assert.equal(active(), cell(last - 21))
      await m.key(cell(last - 21), 'Enter')
      assert.deepEqual(stops(), [`unit:${String(last - 21)}`], 'other keys leave it')
      assert.deepEqual(m.rec.opened, [], 'arrow keys open nothing')
      await m.click(`.aidlc-cells button[data-open="unit:${String(first + 3)}"]`)
      assert.deepEqual(stops(), [`unit:${String(first + 3)}`], 'a click puts the stop on the clicked cell')
      assert.deepEqual(m.rec.opened, [`unit:${String(first + 3)}`])
    })
  })
})

describe('the index tier line (F.2 L5 "tier shown")', () => {
  it('keeps its element when the plan arrives in the design stage and leaves once the run is approved', async () => {
    const tiered = { tier: 2 as const, label: 'Parser (tree-sitter)' }
    const unplanned = viewOf(translationInput(c => { c.stage = 'design'; c.modules = []; c.units = ''; c.unit_index = []; c.active = []; c.parked = []; c.index_tier = tiered; c.live_verified = true })).view
    const plannedDesign = viewOf(translationInput(c => { c.stage = 'design'; c.index_tier = tiered; c.live_verified = true })).view
    const approved = viewOf(translationInput(c => { c.stage = 'running'; c.index_tier = tiered; c.live_verified = true })).view
    await withMount(() => block(unplanned), async m => {
      const tierLine = (): Element | null => Array.from(m.host.querySelectorAll('p')).find(p => p.textContent === 'Index: Parser (tree-sitter)') ?? null
      const first = tierLine()
      assert.ok(first, 'shown before the plan')
      await m.render(block(plannedDesign))
      assert.ok(m.host.querySelector('.aidlc-wafer'), 'the plan is drawn')
      assert.equal(tierLine(), first, 'the same element, still the last line of the block')
      assert.equal(m.host.querySelector('.aidlc-camp')!.lastElementChild, first)
      await m.render(block(approved))
      assert.equal(tierLine(), null, 'approved: the mockup block')
    })
  })
})

describe('parked rows by key', () => {
  it('a new parked unit is added in order and one that leaves goes', async () => {
    const one = viewOf(translationInput()).view
    const two = viewOf(translationInput(c => { c.parked.push({ id: 'cli::parse_args', index: 192, name: 'cli::parse_args', module: 'cli', reason: 'Reads the process environment', bridge: null }) })).view
    await withMount(() => <ParkedRegion view={one} />, async m => {
      const keys = (): string[] => Array.from(m.host.querySelectorAll('[data-key]')).map(e => e.getAttribute('data-key')!)
      assert.deepEqual(keys(), ['pk:168'])
      const first = m.q('[data-key="pk:168"]')
      await m.render(<ParkedRegion view={two} />)
      assert.deepEqual(keys(), ['pk:168', 'pk:192'])
      assert.equal(m.q('[data-key="pk:168"]'), first, 'the row keeps its element')
      assert.ok(!m.q('[data-key="pk:192"]').textContent!.includes('FFI stub'), 'no bridge is never a default label')
      assert.equal(m.q('[data-key="pk:192"]').getAttribute('aria-label'), 'cli::parse_args, parked. ' + two.parked!.rows[1]!.reason)
      assert.equal(first.getAttribute('aria-label'), one.parked!.rows[0]!.name + ', parked. FFI stub. ' + one.parked!.rows[0]!.reason)
      assert.equal(m.q('[data-key="pk:192"]').getAttribute('tabindex'), null, 'a row that stays is an ordinary tab stop (only a folding row gets -1)')
      await m.render(<ParkedRegion view={one} />)
      assert.deepEqual(keys(), ['pk:168'])
    })
  })
  it('a parked unit that folds out is no tab stop while it folds (defect pass 6 R3-2)', async () => {
    const one = viewOf(translationInput()).view
    const two = viewOf(translationInput(c => { c.parked.push({ id: 'cli::parse_args', index: 192, name: 'cli::parse_args', module: 'cli', reason: 'Reads the process environment', bridge: null }) })).view
    // frames that never tick: a fold that starts stays in flight
    const engine = new MotionEngine({ frames: { now: () => 0, raf: () => 1, caf: () => undefined }, reduced: () => false })
    const live = (v: PaneView): ReactNode => <MotionContext.Provider value={engine}><ParkedRegion view={v} /></MotionContext.Provider>
    // jsdom has no layout: every box is 20 px unless the engine drew a height, so a fold lasts
    const proto = env.window.HTMLElement.prototype
    const saved = Object.getOwnPropertyDescriptor(proto, 'offsetHeight')
    Object.defineProperty(proto, 'offsetHeight', { configurable: true, get(this: HTMLElement) { return this.style.height ? parseFloat(this.style.height) : 20 } })
    try {
      await withMount(() => live(two), async m => {
        engine.arm()
        await m.render(live(two))
        assert.equal(m.q('[data-key="pk:192"]').getAttribute('tabindex'), null, 'at rest the row is an ordinary tab stop')
        await m.render(live(one))
        const gone = m.q('[data-key="pk:192"]')
        assert.ok(gone.classList.contains('aidlc-folding'), 'the row that left is still drawn, folding out')
        assert.equal(gone.getAttribute('tabindex'), '-1', 'a folding row is out of the Tab order')
        assert.equal(m.q('[data-key="pk:168"]').getAttribute('tabindex'), null, 'the row that stays keeps its tab stop')
      })
    } finally {
      engine.dispose()
      if (saved) Object.defineProperty(proto, 'offsetHeight', saved); else delete (proto as unknown as Record<string, unknown>).offsetHeight
    }
  })
})

describe('the docked bench in motion (live engine, faked layout)', () => {
  // jsdom has no layout. Heights here: the heading 37, a slot 53 (70 when its sentence runs to a second
  // line), the link 28; any other box is the sum of its children; a height the engine drew wins.
  const HEAD = 37, ROW = 53, TALL_ROW = 70, LINK = 28
  const TALL = ', which runs on to a second line'
  /** px: the most one column moves between two frames (0.5 px/ms over a 10 ms step). */
  const BUDGET = LM_V * LM_DT
  const EPS = 0.05

  function fakeHeight(this: HTMLElement): number {
    if (this.style.height) return parseFloat(this.style.height)
    const c = this.classList
    if (c.contains('aidlc-cl-head')) return HEAD
    if (c.contains('aidlc-more-fl')) return LINK
    if (c.contains('aidlc-urow')) return (this.textContent ?? '').includes(TALL) ? TALL_ROW : ROW
    let h = 0
    for (const k of Array.from(this.children)) h += (k as HTMLElement).offsetHeight
    return h
  }

  type Slot = NonNullable<PaneView['bench']>['slots'][number]
  type Row = NonNullable<Slot>
  /** `v` with one bench slot replaced (a taller sentence, or null: a hole) and, optionally, other bench fields. */
  const withSlot = (v: PaneView, i: number, edit: (row: Row) => Slot, over: Partial<NonNullable<PaneView['bench']>> = {}): PaneView =>
    ({ ...v, bench: { ...v.bench!, slots: v.bench!.slots.map((s, j) => (j === i && s ? edit(s) : s)), ...over } })
  const tall = (row: Row): Slot => ({ ...row, sentence: row.sentence + TALL })
  const same = (row: Row): Slot => row
  const hole = (): Slot => null
  /** The drawn distance from the top of the rows to the top of `el` (the heights of the rows before it). */
  const topOf = (el: Element): number => {
    let t = 0
    for (let p = el.previousElementSibling; p; p = p.previousElementSibling) t += (p as HTMLElement).offsetHeight
    return t
  }

  /** Runs `body` with an armed engine whose frames never tick by themselves, inside one motion column. */
  async function live(first: PaneView, body: (m: Mounted, engine: MotionEngine, col: (v: PaneView) => ReactNode) => Promise<void>): Promise<void> {
    const engine = new MotionEngine({ frames: { now: () => 0, raf: () => 1, caf: () => undefined }, reduced: () => false })
    const col = (v: PaneView): ReactNode => <MotionContext.Provider value={engine}><MotionColumn engine={engine}><BenchRegion view={v} /></MotionColumn></MotionContext.Provider>
    const proto = env.window.HTMLElement.prototype
    const saved = Object.getOwnPropertyDescriptor(proto, 'offsetHeight')
    Object.defineProperty(proto, 'offsetHeight', { configurable: true, get: fakeHeight })
    try {
      await withMount(() => col(first), async m => {
        // the first paint never animates; from here on every update is snapped and settled
        engine.arm()
        await m.render(col(first))
        assert.equal(engine.size, 0, 'nothing moves at rest')
        await body(m, engine, col)
      })
    } finally {
      engine.dispose()
      if (saved) Object.defineProperty(proto, 'offsetHeight', saved); else delete (proto as unknown as Record<string, unknown>).offsetHeight
    }
  }

  /** Draws frames until every motion has landed; no reading may change by more than the budget in one frame. */
  async function land(engine: MotionEngine, reads: Record<string, () => number>): Promise<number> {
    const names = Object.keys(reads)
    let prev = names.map(n => reads[n]!())
    let t = 0, frames = 0
    while (engine.size > 0) {
      frames++
      assert.ok(frames < 2000, 'the motion lands')
      t += 16
      await act(async () => { engine.frame(t) })
      const cur = names.map(n => reads[n]!())
      names.forEach((n, i) => {
        const d = cur[i]! - prev[i]!
        assert.ok(Math.abs(d) <= BUDGET + EPS, `${n} moved ${String(d)} px in frame ${String(frames)} (from ${String(prev[i]!)} to ${String(cur[i]!)})`)
      })
      prev = cur
    }
    return frames
  }

  const benchOf = (m: Mounted): HTMLElement => m.q('[data-aidlc-id="rs-bench"]')
  const slotOf = (m: Mounted, i: number): HTMLElement => m.q(`[data-flip="D:b:${String(i)}"]`)

  it('appears at rest: one block grows in from 0 with the heading inside it, never more than the budget per frame', async () => {
    const none = viewOf(translationInput(c => { c.active = [] })).view
    const some = viewOf(translationInput()).view
    assert.equal(none.bench, null)
    await live(none, async (m, engine, col) => {
      const bench = benchOf(m)
      assert.equal(bench.offsetHeight, 0, 'no bench yet')
      await m.render(col(some))
      const full = HEAD + 3 * ROW
      const wrap = m.q('[data-flip="D:bench"]')
      assert.equal(wrap.parentElement, bench)
      assert.ok(wrap.contains(m.q('.aidlc-cl-head')), 'the heading is inside the block that grows in')
      for (const i of [0, 1, 2]) assert.ok(wrap.contains(slotOf(m, i)), `slot ${String(i)} is inside it`)
      const item = engine.itemOf(wrap)
      assert.ok(item, 'the keyed element moves')
      assert.equal(item.mode, 'enter')
      assert.equal(item.cur, 0)
      assert.equal(item.tgt, full)
      // the commit frame: nothing of the bench is drawn at full height
      assert.equal(wrap.offsetHeight, 0)
      assert.equal(bench.offsetHeight, 0, 'what follows the bench has not moved in the commit frame')
      assert.equal(wrap.style.opacity, '0', 'it fades in as it grows')
      assert.equal(engine.itemOf(bench), undefined, 'rs-bench is only a container: it follows the block inside it')
      for (const i of [0, 1, 2]) assert.equal(engine.itemOf(slotOf(m, i)), undefined, `slot ${String(i)} is drawn inside the clip, with no motion of its own`)
      assert.equal(engine.size, 1)
      const frames = await land(engine, { 'the bench height': () => bench.offsetHeight })
      assert.ok(frames >= full / BUDGET, `it took its time (${String(frames)} frames)`)
      assert.equal(bench.offsetHeight, full)
      assert.equal(wrap.style.height, '', 'landed: its own styles are back')
      assert.equal(wrap.style.opacity, '')
      assert.equal(wrap.style.overflow, '')
    })
  })

  it('a slot whose sentence wraps glides from its old height; the rows after it do not move in the commit frame', async () => {
    const some = viewOf(translationInput()).view
    await live(some, async (m, engine, col) => {
      const bench = benchOf(m)
      const slot = slotOf(m, 1), next = slotOf(m, 2)
      const top = topOf(next), whole = bench.offsetHeight
      assert.equal(slot.offsetHeight, ROW)
      await m.render(col(withSlot(some, 1, tall)))
      assert.equal(slotOf(m, 1), slot, 'the slot keeps its element')
      const item = engine.itemOf(slot)
      assert.ok(item, 'the slot moves')
      assert.equal(item.mode, 'size')
      assert.equal(item.cur, ROW, 'from the height it was drawn at')
      assert.equal(item.tgt, TALL_ROW)
      assert.equal(slot.offsetHeight, ROW)
      assert.equal(topOf(next), top, 'the row after it is where it was')
      assert.equal(bench.offsetHeight, whole, 'and so is everything after the bench')
      assert.equal(engine.size, 1, 'the blocks around the slot have no motion of their own: they follow it')
      await land(engine, { 'the row after the slot': () => topOf(next), 'the bench height': () => bench.offsetHeight })
      assert.equal(slot.offsetHeight, TALL_ROW)
      assert.equal(slot.style.height, '')
      assert.equal(topOf(next), top + TALL_ROW - ROW)
      assert.equal(bench.offsetHeight, whole + TALL_ROW - ROW)
    })
  })

  it('a row that gives way to a hole: the hole starts at the height of the row (a replacement, never a row grown in from 0)', async () => {
    const some = viewOf(translationInput()).view
    await live(withSlot(some, 1, tall), async (m, engine, col) => {
      const bench = benchOf(m)
      const row = slotOf(m, 1), next = slotOf(m, 2)
      const top = topOf(next)
      assert.equal(row.tagName, 'BUTTON')
      assert.equal(row.offsetHeight, TALL_ROW)
      await m.render(col(withSlot(some, 1, hole)))
      const blank = slotOf(m, 1)
      assert.notEqual(blank, row)
      assert.equal(blank.tagName, 'DIV')
      assert.equal(blank.getAttribute('aria-hidden'), 'true')
      const item = engine.itemOf(blank)
      assert.ok(item, 'the hole moves')
      assert.equal(item.mode, 'size', 'a replacement, not an entering row')
      assert.equal(item.cur, TALL_ROW, 'from the height of the row it replaced')
      assert.equal(item.tgt, ROW)
      assert.equal(blank.offsetHeight, TALL_ROW)
      assert.equal(topOf(next), top, 'the row after it is where it was')
      await land(engine, { 'the row after the hole': () => topOf(next), 'the bench height': () => bench.offsetHeight })
      assert.equal(blank.offsetHeight, ROW)
      assert.equal(blank.style.height, '')
      assert.equal(blank.style.visibility, 'hidden', 'the hole keeps its own style')
      assert.equal(topOf(next), top - (TALL_ROW - ROW))
    })
  })

  it('a row that gives way to a hole of the same height lands at once with its own styles back', async () => {
    const some = viewOf(translationInput()).view
    await live(some, async (m, engine, col) => {
      const bench = benchOf(m)
      const next = slotOf(m, 2)
      const top = topOf(next), whole = bench.offsetHeight
      await m.render(col(withSlot(some, 1, hole)))
      const blank = slotOf(m, 1)
      assert.equal(blank.tagName, 'DIV')
      const item = engine.itemOf(blank)
      assert.ok(item, 'the engine saw the replacement')
      assert.equal(item.mode, 'size', 'never an entering row')
      assert.equal(item.cur, ROW)
      assert.equal(item.tgt, ROW)
      assert.equal(blank.offsetHeight, ROW, 'drawn at full height in the commit frame: no gap in the list')
      assert.equal(topOf(next), top)
      const frames = await land(engine, { 'the row after the hole': () => topOf(next), 'the bench height': () => bench.offsetHeight })
      assert.equal(frames, 1, 'nothing to move: it lands in the next frame')
      assert.equal(blank.style.height, '')
      assert.equal(blank.style.overflow, '')
      assert.equal(blank.style.opacity, '')
      assert.equal(blank.style.visibility, 'hidden')
      assert.equal(topOf(next), top)
      assert.equal(bench.offsetHeight, whole)
    })
  })

  it('the "more in flight" link that leaves in the commit of a slot height change folds out where it was', async () => {
    const big = viewOf(bigInput(1800)).view
    const slots = big.bench!.slots
    assert.ok(slots.length === 5 && slots.every(s => s !== null), 'five units on the bench')
    assert.ok(big.bench!.more, 'and more in flight')
    // in flight falls to the slot count (the link goes) while the last slot takes a unit with a longer sentence
    const fewer = withSlot(big, 4, tall, { more: null, inFlight: 5 })
    await live(big, async (m, engine, col) => {
      const bench = benchOf(m)
      const link = m.q('button.aidlc-more-fl')
      const last = slotOf(m, 4)
      const whole = bench.offsetHeight
      assert.equal(whole, HEAD + 5 * ROW + LINK)
      assert.equal(link.getAttribute('tabindex'), null, 'at rest the link is an ordinary tab stop')
      await m.render(col(fewer))
      assert.equal(m.q('button.aidlc-more-fl'), link, 'the link is still drawn')
      assert.ok(link.classList.contains('aidlc-folding'), 'folding out')
      assert.equal(link.getAttribute('tabindex'), '-1', 'and out of the Tab order while it folds')
      assert.ok(engine.isFolding(link))
      assert.equal(link.offsetHeight, LINK, 'at its full height in the commit frame')
      const item = engine.itemOf(last)
      assert.ok(item, 'the slot moves in the same commit')
      assert.equal(item.mode, 'size')
      assert.equal(item.cur, ROW)
      assert.equal(item.tgt, TALL_ROW)
      assert.equal(bench.offsetHeight, whole, 'nothing after the bench has moved in the commit frame')
      const linkHeight = (): number => m.host.querySelector<HTMLElement>('.aidlc-more-fl')?.offsetHeight ?? 0
      await land(engine, { 'the space below the last slot': linkHeight, 'the bench height': () => bench.offsetHeight })
      assert.equal(m.host.querySelector('.aidlc-more-fl'), null, 'folded: the link is gone')
      assert.equal(last.offsetHeight, TALL_ROW)
      assert.equal(bench.offsetHeight, HEAD + 4 * ROW + TALL_ROW)
    })
  })

  it('the link that leaves alone folds out too, and grows in from 0 when it comes back', async () => {
    const big = viewOf(bigInput(1800)).view
    const fewer = withSlot(big, 0, same, { more: null, inFlight: 5 })
    await live(big, async (m, engine, col) => {
      const bench = benchOf(m)
      const whole = bench.offsetHeight
      await m.render(col(fewer))
      assert.ok(engine.isFolding(m.q('button.aidlc-more-fl')))
      assert.equal(engine.size, 1, 'only the link moves')
      assert.equal(bench.offsetHeight, whole)
      await land(engine, { 'the bench height': () => bench.offsetHeight })
      assert.equal(m.host.querySelector('.aidlc-more-fl'), null)
      assert.equal(bench.offsetHeight, whole - LINK)
      await m.render(col(big))
      const back = m.q('button.aidlc-more-fl')
      assert.equal(back.getAttribute('tabindex'), null)
      assert.ok(!back.classList.contains('aidlc-folding'))
      assert.equal(engine.itemOf(back)?.mode, 'enter', 'a new row: it grows in')
      assert.equal(back.offsetHeight, 0)
      assert.equal(bench.offsetHeight, whole - LINK, 'nothing has moved in the commit frame')
      await land(engine, { 'the bench height': () => bench.offsetHeight })
      assert.equal(bench.offsetHeight, whole)
      assert.equal(back.style.height, '')
    })
  })
})

describe('the docked parked block in motion (live engine, faked layout)', () => {
  // jsdom has no layout. Heights here: the heading 37, a parked row 53; any other box is the sum of its
  // children; a height the engine drew wins.
  const HEAD = 37, ROW = 53
  /** px: the most one column moves between two frames (0.5 px/ms over a 10 ms step). */
  const BUDGET = LM_V * LM_DT
  const EPS = 0.05

  function fakeHeight(this: HTMLElement): number {
    if (this.style.height) return parseFloat(this.style.height)
    const c = this.classList
    if (c.contains('aidlc-cl-head')) return HEAD
    if (c.contains('aidlc-urow')) return ROW
    let h = 0
    for (const k of Array.from(this.children)) h += (k as HTMLElement).offsetHeight
    return h
  }

  const none = (): PaneView => viewOf(translationInput(c => { c.parked = [] })).view
  const one = (): PaneView => viewOf(translationInput()).view
  const two = (): PaneView => viewOf(translationInput(c => { c.parked.push({ id: 'cli::parse_args', index: 192, name: 'cli::parse_args', module: 'cli', reason: 'Reads the process environment', bridge: null }) })).view

  /** Runs `body` with an armed engine whose frames never tick by themselves, inside one motion column. */
  async function live(first: PaneView, body: (m: Mounted, engine: MotionEngine, col: (v: PaneView) => ReactNode) => Promise<void>): Promise<void> {
    const engine = new MotionEngine({ frames: { now: () => 0, raf: () => 1, caf: () => undefined }, reduced: () => false })
    const col = (v: PaneView): ReactNode => <MotionContext.Provider value={engine}><MotionColumn engine={engine}><ParkedRegion view={v} /></MotionColumn></MotionContext.Provider>
    const proto = env.window.HTMLElement.prototype
    const saved = Object.getOwnPropertyDescriptor(proto, 'offsetHeight')
    Object.defineProperty(proto, 'offsetHeight', { configurable: true, get: fakeHeight })
    try {
      await withMount(() => col(first), async m => {
        // the first paint never animates; from here on every update is snapped and settled
        engine.arm()
        await m.render(col(first))
        assert.equal(engine.size, 0, 'nothing moves at rest')
        await body(m, engine, col)
      })
    } finally {
      engine.dispose()
      if (saved) Object.defineProperty(proto, 'offsetHeight', saved); else delete (proto as unknown as Record<string, unknown>).offsetHeight
    }
  }

  /** Draws frames until every motion has landed; no reading may change by more than the budget in one frame. */
  async function land(engine: MotionEngine, reads: Record<string, () => number>): Promise<number> {
    const names = Object.keys(reads)
    let prev = names.map(n => reads[n]!())
    let t = 0, frames = 0
    while (engine.size > 0) {
      frames++
      assert.ok(frames < 2000, 'the motion lands')
      t += 16
      await act(async () => { engine.frame(t) })
      const cur = names.map(n => reads[n]!())
      names.forEach((n, i) => {
        const d = cur[i]! - prev[i]!
        assert.ok(Math.abs(d) <= BUDGET + EPS, `${n} moved ${String(d)} px in frame ${String(frames)} (from ${String(prev[i]!)} to ${String(cur[i]!)})`)
      })
      prev = cur
    }
    return frames
  }

  const parkOf = (m: Mounted): HTMLElement => m.q('[data-aidlc-id="rs-park"]')
  const rowOf = (m: Mounted, index: number): HTMLElement => m.q(`[data-key="pk:${String(index)}"]`)

  it('the first parked unit: one block grows in from 0 with the heading and the row inside it, never more than the budget per frame', async () => {
    assert.equal(none().parked, null)
    await live(none(), async (m, engine, col) => {
      const park = parkOf(m)
      assert.equal(park.offsetHeight, 0, 'nothing parked yet')
      assert.equal(m.host.querySelector('[data-flip="D:park"]'), null)
      await m.render(col(one()))
      const full = HEAD + ROW
      const wrap = m.q('[data-flip="D:park"]')
      const row = rowOf(m, 168)
      assert.equal(wrap.parentElement, park)
      assert.ok(wrap.contains(m.q('.aidlc-cl-head')), 'the heading is inside the block that grows in')
      assert.ok(wrap.contains(row), 'and so is the row')
      const item = engine.itemOf(wrap)
      assert.ok(item, 'the keyed element moves')
      assert.equal(item.mode, 'enter')
      assert.equal(item.cur, 0)
      assert.equal(item.tgt, full)
      // the commit frame: neither the heading nor the row is drawn at full height
      assert.equal(wrap.offsetHeight, 0)
      assert.equal(park.offsetHeight, 0, 'what follows the parked block has not moved in the commit frame')
      assert.equal(wrap.style.opacity, '0', 'it fades in as it grows')
      assert.equal(engine.itemOf(park), undefined, 'rs-park is only a container: it follows the block inside it')
      assert.equal(engine.itemOf(row), undefined, 'the row is drawn inside the clip, with no motion of its own')
      assert.equal(engine.size, 1)
      const frames = await land(engine, { 'the parked block height': () => park.offsetHeight })
      assert.ok(frames >= full / BUDGET, `it took its time (${String(frames)} frames)`)
      assert.equal(park.offsetHeight, full)
      assert.equal(wrap.style.height, '', 'landed: its own styles are back')
      assert.equal(wrap.style.opacity, '')
      assert.equal(wrap.style.overflow, '')
    })
  })

  it('a second parked unit: only the new row moves, growing in from 0; the block height is unchanged in the commit frame', async () => {
    await live(one(), async (m, engine, col) => {
      const park = parkOf(m)
      const wrap = m.q('[data-flip="D:park"]')
      const first = rowOf(m, 168)
      const whole = park.offsetHeight
      assert.equal(whole, HEAD + ROW)
      await m.render(col(two()))
      assert.equal(m.q('[data-flip="D:park"]'), wrap, 'the block keeps its element')
      assert.equal(rowOf(m, 168), first, 'the row that stays keeps its element')
      const added = rowOf(m, 192)
      const item = engine.itemOf(added)
      assert.ok(item, 'the new row moves')
      assert.equal(item.mode, 'enter')
      assert.equal(item.cur, 0)
      assert.equal(item.tgt, ROW)
      assert.equal(added.offsetHeight, 0)
      assert.equal(engine.itemOf(wrap), undefined, 'the block follows the row: no motion of its own')
      assert.equal(engine.itemOf(park), undefined)
      assert.equal(engine.itemOf(first), undefined)
      assert.equal(engine.size, 1, 'only the new row moves')
      assert.equal(park.offsetHeight, whole, 'nothing after the parked block has moved in the commit frame')
      await land(engine, { 'the parked block height': () => park.offsetHeight })
      assert.equal(added.offsetHeight, ROW)
      assert.equal(added.style.height, '')
      assert.equal(park.offsetHeight, whole + ROW)
    })
  })

  it('the last parked unit leaves: rs-park folds whole with its content kept, within the budget, and ends at 0', async () => {
    await live(one(), async (m, engine, col) => {
      const park = parkOf(m)
      const whole = park.offsetHeight
      assert.equal(whole, HEAD + ROW)
      await m.render(col(none()))
      const item = engine.itemOf(park)
      assert.ok(item, 'the block itself folds')
      assert.equal(item.mode, 'size')
      assert.equal(item.cur, whole, 'from the height it was drawn at')
      assert.equal(item.tgt, 0)
      assert.equal(park.offsetHeight, whole, 'at its full height in the commit frame')
      const wrap = m.q('[data-flip="D:park"]')
      assert.ok(wrap.contains(m.q('.aidlc-cl-head')) && wrap.contains(rowOf(m, 168)), 'heading and row stay drawn inside it while it folds')
      assert.equal(engine.itemOf(wrap), undefined, 'the content has no motion of its own')
      assert.equal(engine.size, 1)
      const frames = await land(engine, { 'the parked block height': () => park.offsetHeight })
      assert.ok(frames >= whole / BUDGET, `it took its time (${String(frames)} frames)`)
      assert.equal(park.offsetHeight, 0)
    })
  })
})
