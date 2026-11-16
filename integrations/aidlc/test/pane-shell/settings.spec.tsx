/**
 * The per-repo settings layer (MASTER-PLAN A.8b; requests/OWNER-repo-settings.md item 3, A10 items 15, 17,
 * 23, A20 item 16, A23 item 8): the preset match both ways, the confirm-step questions in the host's words,
 * the state machine (read, edit, read-only and unavailable refusals, confirm, save, a refused save read
 * again with the person's edits kept, the setup card's held choice, a session switch), and the layer in a
 * DOM: the gear and its name, radio and radiogroup roles and names, the confirm step, Save, the setup card's
 * preset line and "Change", Escape and focus, and no gear when the actions have no settings.
 */

import { env } from './dom-env.js'
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { act } from 'react'
import { GATE_TABLE } from '../../src/contract/index.js'
import type { ActionResult, GateKey, GateMode, PaneActions, PaneInput, RepoConfig, RepoConfigValues, SetupPlan } from '../../src/contract/index.js'
import { Pane } from '../../src/pane/components/shell/Pane.js'
import { MotionEngine } from '../../src/pane/motion/engine.js'
import { MotionColumn } from '../../src/pane/motion/react.js'
import { SHELL_CSS } from '../../src/pane/styles/shell.js'
import { RepoSettingsLayer } from '../../src/pane/components/shell/RepoSettings.js'
import {
  SETTINGS, SettingsController, applyPreset, confirmQuestions, initialSettings, matchPreset, rebase, sameValues, settingsActions, setupPresetName, setupProfileOf, type SettingsState,
} from '../../src/pane/components/shell/settings.js'
import { fixedSource, sourceAt, spyActions, stepWith } from './helpers.js'

after(() => { env.cleanup() })

/* ---------------------------------------------------------------- a repo config like the host answers */

const GATES: Readonly<Record<'minimal' | 'standard' | 'full', Record<GateKey, GateMode>>> = {
  minimal: { intake: 'off', design: 'off', planning: 'soft', implementation: 'soft', validation: 'off', integration: 'off', deployment: 'off', audit: 'soft' },
  standard: { intake: 'hard', design: 'soft', planning: 'hard', implementation: 'hard', validation: 'soft', integration: 'hard', deployment: 'soft', audit: 'hard' },
  full: { intake: 'hard', design: 'hard', planning: 'hard', implementation: 'hard', validation: 'hard', integration: 'hard', deployment: 'hard', audit: 'hard' },
}
const ARTS: Readonly<Record<'minimal' | 'standard' | 'full', RepoConfigValues['artifacts']>> = {
  minimal: { hld: 'optional', lld: 'optional', adr: 'optional', runbook: 'optional', agent_manifest: 'off', hotfix: 'off', rtm: 'off', review: 'off' },
  standard: { hld: 'required', lld: 'required', adr: 'required', runbook: 'optional', agent_manifest: 'optional', hotfix: 'optional', rtm: 'required', review: 'optional' },
  full: { hld: 'required', lld: 'required', adr: 'required', runbook: 'required', agent_manifest: 'required', hotfix: 'required', rtm: 'required', review: 'required' },
}
type More = Pick<RepoConfigValues, 'test_results' | 'prompt_log' | 'audit_since'>
const MORE: More = { test_results: 'build/junit.xml', prompt_log: { enabled: true, versioned: false }, audit_since: '2026-11-02' }

function values(profile: 'minimal' | 'standard' | 'full', more: Partial<More> = {}): RepoConfigValues {
  return {
    profile, mode: 'assisted', gates: { ...GATES[profile] }, artifacts: { ...ARTS[profile] },
    human_required_gates: profile === 'full' ? ['design'] : [], design_precondition: profile === 'minimal' ? 'off' : profile === 'standard' ? 'status' : 'record',
    test_results: more.test_results ?? MORE.test_results, prompt_log: { ...(more.prompt_log ?? MORE.prompt_log) },
    audit_since: more.audit_since !== undefined ? more.audit_since : MORE.audit_since,
  }
}

function config(v: RepoConfigValues, extra: Partial<RepoConfig> = {}): RepoConfig {
  const more: More = { test_results: v.test_results, prompt_log: v.prompt_log, audit_since: v.audit_since }
  const presets = { light: values('minimal', more), balanced: values('standard', more), strict: values('full', more) }
  const m = matchPreset(v, presets)
  return {
    v: 1, path: 'aidlc/aidlc.config.toml', exists: true, preset: m.preset, base: m.base, differs: [...m.differs], values: v, presets,
    fixed: [{ label: 'Requirement IDs', value: 'REQ-\\d{3}' }], nonce: 'n-1', hash: 'sha256:aa', as_of: null, ...extra,
  }
}

/** A controller with scripted answers; `published` records every state it draws. */
function harness(reads: (() => RepoConfig | Error)[], saves: ActionResult[] = [], previews: (SetupPlan | Error)[] | null = []) {
  const published: SettingsState[] = []
  const toasts: string[] = []
  const calls: { name: string; args: unknown[] }[] = []
  const ctl = new SettingsController('s1', s => { published.push(s) }, m => { toasts.push(m) })
  ctl.setActions({
    loadConfig: () => {
      calls.push({ name: 'loadConfig', args: [] })
      const next = reads.shift()
      if (next === undefined) return Promise.reject(new Error('no more reads'))
      const r = next()
      return r instanceof Error ? Promise.reject(r) : Promise.resolve(r)
    },
    saveConfig: (c, v) => { calls.push({ name: 'saveConfig', args: [c, v] }); return Promise.resolve(saves.shift() ?? { ok: true, rev: 9 }) },
    // null: actions with no preview route
    previewMode: previews === null ? null : mode => {
      calls.push({ name: 'previewMode', args: [mode] })
      const next = previews.shift()
      if (next === undefined) return Promise.reject(new Error('no more previews'))
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next)
    },
  })
  return { ctl, published, toasts, calls }
}

const tick = (): Promise<void> => new Promise(r => { setTimeout(r, 0) })

/* ---------------------------------------------------------------- pure rules */

describe('settings: preset match and questions', () => {
  it('matches each preset, and Custom as soon as a preset key differs (both ways)', () => {
    const c = config(values('minimal'))
    assert.equal(matchPreset(values('minimal'), c.presets).preset, 'light')
    assert.equal(matchPreset(values('standard'), c.presets).preset, 'balanced')
    assert.equal(matchPreset(values('full'), c.presets).preset, 'strict')
    const custom = { ...values('minimal'), gates: { ...GATES.minimal, validation: 'soft' as const } }
    const m = matchPreset(custom, c.presets)
    assert.equal(m.preset, 'custom')
    assert.equal(m.base, 'light')
    assert.deepEqual([...m.differs], ['gates.validation'])
    // back to the preset value: the preset again
    assert.equal(matchPreset({ ...custom, gates: { ...GATES.minimal } }, c.presets).preset, 'light')
  })
  it('the More values are no part of a preset (a More edit alone never makes Custom)', () => {
    const c = config(values('standard'))
    const v = { ...values('standard'), test_results: 'out/results.xml', audit_since: null, prompt_log: { enabled: false, versioned: true } }
    assert.equal(matchPreset(v, c.presets).preset, 'balanced')
  })
  it('a preset pick keeps the More values and takes the profile', () => {
    const c = config(values('minimal', { test_results: 'x.xml' }))
    const v = applyPreset(c.values, c.presets, 'balanced')
    assert.equal(v.profile, 'standard')
    assert.equal(v.test_results, 'x.xml')
    assert.equal(v.gates.intake, 'hard')
    assert.equal(matchPreset(v, c.presets).preset, 'balanced')
  })
  it("asks in the host's words: a gate turned off, a sign-off removed, design approval off, and a preset's ID-format question", () => {
    const c = config(values('full'), { presetQuestions: { balanced: ['Change the test ID format to TEST-(UNIT|INT|E2E)-\\d{4}? Existing test tags will no longer match.'] } })
    const draft = { ...values('full'), gates: { ...GATES.full, validation: 'off' as const }, human_required_gates: [], design_precondition: 'off' as const }
    assert.deepEqual(confirmQuestions(c, draft), ['Turn off Validation checks?', 'Stop requiring a sign-off for Design?', 'Stop requiring design approval before building?'])
    const balanced = applyPreset(c.values, c.presets, 'balanced')
    assert.deepEqual(confirmQuestions(c, balanced), ['Stop requiring a sign-off for Design?', 'Change the test ID format to TEST-(UNIT|INT|E2E)-\\d{4}? Existing test tags will no longer match.'])
    // turning a gate on, or Warns to Blocks, asks nothing
    assert.deepEqual(confirmQuestions(config(values('minimal')), { ...values('minimal'), gates: { ...GATES.minimal, validation: 'hard' as const } }), [])
  })
  it('a newer read keeps the person edits and takes every other value from it', () => {
    const from = values('standard')
    const draft = { ...from, gates: { ...from.gates, validation: 'off' as const } }
    const next = { ...from, gates: { ...from.gates, audit: 'soft' as const }, test_results: 'new.xml' }
    const out = rebase(from, draft, next)
    assert.equal(out.gates.validation, 'off')
    assert.equal(out.gates.audit, 'soft')
    assert.equal(out.test_results, 'new.xml')
  })
  it('actions without loadConfig or saveConfig give no settings (no gear)', () => {
    assert.equal(settingsActions({} as PaneActions), null)
    assert.ok(settingsActions(spyActions().actions) !== null)
  })
})

/* ---------------------------------------------------------------- the state machine */

describe('settings: the state machine', () => {
  it('open reads the config; the draft is its values; Cancel closes without a write', async () => {
    const h = harness([() => config(values('minimal'))])
    h.ctl.open('header')
    assert.equal(h.ctl.state.status, 'loading')
    await tick()
    assert.equal(h.ctl.state.status, 'ready')
    assert.ok(h.ctl.state.draft && sameValues(h.ctl.state.draft, values('minimal')))
    h.ctl.edit('gates.validation', 'soft')
    h.ctl.close()
    assert.equal(h.ctl.state.open, false)
    assert.equal(h.calls.filter(c => c.name === 'saveConfig').length, 0)
  })
  it('a read-only key, an unavailable preset and an unavailable mode are refused', async () => {
    const h = harness([() => config(values('standard'), { readOnly: { 'gates.audit': 'Set by an [[overrides]] entry.' }, unavailable: { strict: 'Strict needs components.' } })])
    h.ctl.open('header'); await tick()
    const before = h.ctl.state.draft
    h.ctl.edit('gates.audit', 'off')
    h.ctl.pickPreset('strict')
    h.ctl.edit('mode', 'orchestrated')
    assert.equal(h.ctl.state.draft, before)
    // a preset pick keeps the read-only key at its value
    h.ctl.pickPreset('light')
    assert.equal(h.ctl.state.draft?.gates.audit, 'hard')
    assert.equal(h.ctl.state.draft?.profile, 'minimal')
  })
  it('a gate turned off shows the confirm step first; Confirm saves the read and the values; the layer closes with a toast', async () => {
    const h = harness([() => config(values('standard'))], [{ ok: true, rev: 12 }])
    h.ctl.open('header'); await tick()
    h.ctl.edit('gates.validation', 'off')
    h.ctl.save()
    assert.equal(h.ctl.state.step, 'confirm')
    assert.deepEqual(h.ctl.state.questions, ['Turn off Validation checks?'])
    assert.equal(h.calls.filter(c => c.name === 'saveConfig').length, 0, 'nothing written before the answer')
    h.ctl.back()
    assert.equal(h.ctl.state.step, 'edit')
    h.ctl.save(); h.ctl.confirm()
    assert.equal(h.ctl.state.step, 'saving')
    await tick()
    const save = h.calls.find(c => c.name === 'saveConfig')
    assert.ok(save)
    assert.equal((save.args[0] as RepoConfig).nonce, 'n-1')
    assert.equal((save.args[1] as RepoConfigValues).gates.validation, 'off')
    assert.equal(h.ctl.state.open, false)
    assert.deepEqual(h.toasts, [SETTINGS.saved])
  })
  it('a save with no question writes at once; nothing changed closes without a write', async () => {
    const h = harness([() => config(values('minimal')), () => config(values('minimal'))])
    h.ctl.open('header'); await tick()
    h.ctl.save()
    assert.equal(h.ctl.state.open, false)
    assert.equal(h.calls.filter(c => c.name === 'saveConfig').length, 0)
    h.ctl.open('header'); await tick()
    h.ctl.edit('gates.validation', 'hard')
    h.ctl.save()
    assert.equal(h.ctl.state.step, 'saving')
    await tick()
    assert.equal(h.calls.filter(c => c.name === 'saveConfig').length, 1)
  })
  it('a mode change alone lists the kit files and opens the confirm step; Back and Cancel write nothing; Confirm saves (H1-02)', async () => {
    const plan: SetupPlan = {
      v: 1, kind: 'init', workspace: '/w', profile: 'minimal', mode: 'governance', agent: 'generic', count: 3,
      files: [{ path: 'aidlc/agents/a.md', action: 'create' }, { path: 'aidlc/agents/b.md', action: 'update' }, { path: 'docs/team.md', action: 'create' }, { path: 'aidlc/keep.md', action: 'keep' }],
      notes: [],
    }
    const h = harness([() => config(values('minimal')), () => config(values('minimal'))], [{ ok: true, rev: 3 }], [plan, plan])
    h.ctl.open('header'); await tick()
    h.ctl.edit('mode', 'governance')
    h.ctl.save()
    assert.equal(h.ctl.state.step, 'preview', 'the kit lists the files first')
    h.ctl.edit('gates.validation', 'hard')
    assert.equal(h.ctl.state.draft?.gates.validation, values('minimal').gates.validation, 'no edit while the list is read')
    await tick()
    assert.deepEqual(h.calls.filter(c => c.name === 'previewMode').map(c => c.args[0]), ['governance'])
    assert.equal(h.ctl.state.step, 'confirm')
    assert.deepEqual(h.ctl.state.questions, ['Change the mode to Process only? The kit adds 3 files: aidlc/ 2 files, docs/ 1 file'])
    assert.equal(h.calls.filter(c => c.name === 'saveConfig').length, 0, 'nothing written before the answer')
    h.ctl.back()
    assert.equal(h.ctl.state.step, 'edit')
    h.ctl.close()
    assert.equal(h.ctl.state.open, false)
    await tick()
    assert.equal(h.calls.filter(c => c.name === 'saveConfig').length, 0, 'Cancel writes nothing')
    // again, this time confirmed: the save carries the new mode
    h.ctl.open('header'); await tick()
    h.ctl.edit('mode', 'governance')
    h.ctl.save(); await tick()
    h.ctl.confirm(); await tick()
    const save = h.calls.find(c => c.name === 'saveConfig')
    assert.equal((save?.args[1] as RepoConfigValues).mode, 'governance')
    assert.equal(h.ctl.state.open, false)
  })
  it('a mode change with a gate turned off asks both, the mode first', async () => {
    const plan: SetupPlan = { v: 1, kind: 'init', workspace: '/w', profile: 'standard', mode: 'governance', agent: 'generic', count: 0, files: [], notes: [] }
    const h = harness([() => config(values('standard'))], [], [plan])
    h.ctl.open('header'); await tick()
    h.ctl.edit('mode', 'governance'); h.ctl.edit('gates.validation', 'off')
    h.ctl.save(); await tick()
    assert.deepEqual(h.ctl.state.questions, ['Change the mode to Process only? The kit adds no files.', 'Turn off Validation checks?'])
  })
  it('a file list that fails shows the kit message and saves nothing; Cancel during the listing drops its answer', async () => {
    const h = harness([() => config(values('minimal')), () => config(values('minimal'))], [], [new Error('The kit could not list the files: init failed.')])
    h.ctl.open('header'); await tick()
    h.ctl.edit('mode', 'governance')
    h.ctl.save(); await tick()
    assert.equal(h.ctl.state.step, 'edit')
    assert.equal(h.ctl.state.error, 'The kit could not list the files: init failed.')
    assert.equal(h.ctl.state.draft?.mode, 'governance', 'the edit is kept')
    assert.equal(h.ctl.state.open, true)
    assert.equal(h.calls.filter(c => c.name === 'saveConfig').length, 0)
    // a listing that never answers does not hold the layer: Cancel closes it
    h.ctl.save()
    assert.equal(h.ctl.state.step, 'preview')
    h.ctl.close()
    assert.equal(h.ctl.state.open, false)
    await tick()
    assert.equal(h.ctl.state.step, 'edit')
    assert.equal(h.calls.filter(c => c.name === 'saveConfig').length, 0)
  })
  it('actions with no preview route still ask before a mode change', async () => {
    const h = harness([() => config(values('minimal'))], [], null)
    h.ctl.open('header'); await tick()
    h.ctl.edit('mode', 'governance')
    h.ctl.save()
    assert.equal(h.ctl.state.step, 'confirm')
    assert.deepEqual(h.ctl.state.questions, ['Change the mode to Process only? The kit adds the files that mode needs.'])
    assert.equal(h.calls.filter(c => c.name === 'saveConfig').length, 0)
  })
  it('a refused save shows the message and reads again, keeping the person edits on the newer values', async () => {
    const newer = { ...values('standard'), test_results: 'changed.xml' }
    const h = harness([() => config(values('standard')), () => config(newer, { nonce: 'n-2' })], [{ ok: false, code: 'config-changed', message: 'The settings file changed since it was read. Open the settings again.' }])
    h.ctl.open('header'); await tick()
    h.ctl.edit('gates.audit', 'soft')
    h.ctl.save()
    await tick(); await tick()
    const s = h.ctl.state
    assert.equal(s.open, true)
    assert.equal(s.status, 'ready')
    assert.equal(s.error, 'The settings file changed since it was read. Open the settings again.')
    assert.equal(s.config?.nonce, 'n-2')
    assert.equal(s.draft?.gates.audit, 'soft')
    assert.equal(s.draft?.test_results, 'changed.xml')
    h.ctl.save(); await tick()
    assert.equal((h.calls.filter(c => c.name === 'saveConfig')[1]?.args[0] as RepoConfig).nonce, 'n-2', 'the second save uses the new read')
  })
  it('a repo that is not set up keeps the choice on the setup card and writes nothing', async () => {
    const fresh = config(values('minimal', { audit_since: '2026-11-14' }), { exists: false, nonce: null, hash: null, unavailable: { strict: 'Strict needs components.' } })
    const h = harness([() => fresh, () => fresh])
    h.ctl.prime(); await tick()
    assert.equal(setupPresetName(h.ctl.state), 'Light')
    h.ctl.open('setup'); await tick()
    h.ctl.pickPreset('strict')
    assert.equal(h.ctl.state.draft?.profile, 'minimal', 'Strict is unavailable on a new repo')
    h.ctl.pickPreset('balanced')
    h.ctl.save()
    assert.equal(h.ctl.state.open, false)
    assert.equal(h.ctl.choice()?.profile, 'standard')
    assert.equal(setupPresetName(h.ctl.state), 'Balanced')
    assert.equal(h.calls.filter(c => c.name === 'saveConfig').length, 0)
  })
  it('the setup profile for the card body: null before the read and on a set-up repo, else the held choice or the defaults', async () => {
    const fresh = config(values('minimal'), { exists: false, nonce: null, hash: null })
    const h = harness([() => fresh, () => fresh])
    assert.equal(setupProfileOf(h.ctl.state), null, 'not read yet')
    h.ctl.prime(); await tick()
    assert.equal(setupProfileOf(h.ctl.state), 'minimal', 'the Default for new repos')
    h.ctl.open('setup'); await tick()
    h.ctl.pickPreset('balanced')
    assert.equal(setupProfileOf(h.ctl.state), 'minimal', 'an unsaved draft is not the choice')
    h.ctl.save()
    assert.equal(setupProfileOf(h.ctl.state), 'standard', 'the held choice')
    const set = harness([() => config(values('standard'))])
    set.ctl.prime(); await tick()
    assert.equal(setupProfileOf(set.ctl.state), null, 'a set-up repo names its own profile from the snapshot')
  })
  it('a read that fails shows the message; Try again reads once more', async () => {
    const h = harness([() => new Error('No session'), () => config(values('minimal'))])
    h.ctl.open('header'); await tick()
    assert.equal(h.ctl.state.status, 'error')
    assert.equal(h.ctl.state.error, 'No session')
    h.ctl.retry(); await tick()
    assert.equal(h.ctl.state.status, 'ready')
  })
  it('a session switch starts over, and the answer of a read made before it is dropped', async () => {
    const h = harness([() => config(values('standard'))])
    h.ctl.open('header')
    h.ctl.session('s2')
    await tick()
    assert.equal(h.ctl.state.sid, 's2')
    assert.equal(h.ctl.state.open, false)
    assert.equal(h.ctl.state.config, null)
  })
})

/* ---------------------------------------------------------------- in a DOM */

function inputAt(query: string): PaneInput {
  const s = sourceAt(query)
  const input = s.source.get()
  s.dispose()
  return input
}

async function mount(input: PaneInput, actions: PaneActions, paneWidth = 420) {
  const { createRoot } = await import('react-dom/client')
  const doc = env.window.document
  const host = doc.createElement('div'); doc.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => { root.render(<Pane source={fixedSource(input)} actions={actions} initialUi={{ paneWidth }} />) })
  const q = <T extends Element = HTMLElement>(sel: string): T => { const el = host.querySelector<T>(sel); assert.ok(el, `no ${sel}`); return el }
  const settle = async (): Promise<void> => { await act(async () => { await new Promise(r => { setTimeout(r, 60) }) }) }
  const click = async (sel: string | Element): Promise<void> => {
    const el = typeof sel === 'string' ? q(sel) : sel
    // click(): the activation behaviour of a radio or checkbox runs as for a person's click
    await act(async () => { (el as HTMLElement).click() })
    await settle()
  }
  const unmount = async (): Promise<void> => { await act(async () => { root.unmount() }); host.remove() }
  return { host, q, click, settle, unmount }
}

/** The accessible name of an element named by `aria-labelledby` (or its label, or `aria-label`). */
function nameOf(el: Element): string {
  const doc = el.ownerDocument
  const by = el.getAttribute('aria-labelledby')
  if (by) return by.split(/\s+/u).map(id => doc.getElementById(id)?.textContent ?? '').join(' ').trim()
  const aria = el.getAttribute('aria-label')
  if (aria) return aria
  return (el.closest('label')?.textContent ?? '').trim()
}

const paneAt = stepWith('general', i => i.snapshot !== null && i.snapshot.session.active && i.snapshot.workspace.installed)

describe('settings: the layer in a DOM', () => {
  it('the gear opens the layer; presets are radios; each gate is a radiogroup of Blocks, Warns, Off; Off asks first, then saves', async () => {
    const { actions, calls } = spyActions(3, () => config(values('standard')))
    const p = await mount(inputAt(`scn=general&at=${String(paneAt)}`), actions)
    try {
      const gear = p.q('[data-act="settings"]')
      assert.equal(gear.getAttribute('aria-label'), 'AIDLC settings for this repo')
      const layer = p.q('[data-aidlc-id="r-settings"]')
      assert.equal(layer.hidden, true)
      assert.equal(layer.getAttribute('role'), 'dialog')
      await p.click(gear)
      assert.equal(layer.hidden, false)
      assert.match(layer.getAttribute('aria-label') ?? '', /settings/u)
      assert.ok(calls.some(c => c.name === 'loadConfig'))
      // preset cards
      const radios = Array.from(Array.from(layer.querySelectorAll('[role="radiogroup"]'))[0]!.querySelectorAll<HTMLInputElement>('input[type="radio"]'))
      assert.deepEqual(radios.map(r => nameOf(r)), ['Light', 'Balanced', 'Strict', 'Custom'])
      assert.deepEqual(radios.map(r => r.checked), [false, true, false, false])
      // every gate: a radiogroup named by the gate, radios named exactly Blocks, Warns, Off
      const groups = Array.from(layer.querySelectorAll('[role="radiogroup"]')).filter(g => GATE_TABLE.some(t => nameOf(g) === t.label || nameOf(g) === `${t.label}, changed from the preset`))
      assert.equal(groups.length, 8)
      const val = groups.find(g => nameOf(g).startsWith('Validation'))!
      assert.deepEqual(Array.from(val.querySelectorAll('input')).map(r => nameOf(r)), ['Blocks', 'Warns', 'Off'])
      // Validation to Off: Custom is checked, the dot shows, Save asks first
      await p.click(val.querySelectorAll('input')[2]!)
      assert.equal(radios[3]!.checked, true, 'Custom is selected by itself')
      assert.match(nameOf(val), /^Validation, changed from the preset$/u)
      await p.click('[data-act="settings-save"]')
      const confirm = p.q('[data-aidlc-id="set-confirm"]')
      assert.ok(confirm.textContent?.includes('Turn off Validation checks?'))
      assert.equal(calls.filter(c => c.name === 'saveConfig').length, 0)
      assert.equal(p.q('[data-act="settings-confirm"]').textContent, 'Confirm and save')
      await p.click('[data-act="settings-confirm"]')
      const save = calls.find(c => c.name === 'saveConfig')
      assert.ok(save)
      assert.equal((save.args[1] as RepoConfigValues).gates.validation, 'off')
      assert.equal(layer.hidden, true, 'the layer closes after a save')
      assert.equal(p.q('[data-aidlc-id="toast"]').textContent, SETTINGS.saved)
      assert.ok(p.host.textContent?.includes('Saved in aidlc/aidlc.config.toml in this repo. Every chat in this repo uses it.'))
    } finally { await p.unmount() }
  })

  it("full screen: the gear sits in the header band stats, carries the same name and opens the layer", async () => {
    const { actions, calls } = spyActions(3, () => config(values('standard')))
    const p = await mount(inputAt(`scn=general&at=${String(paneAt)}&mode=full`), actions, 1440)
    try {
      assert.ok(p.host.querySelector('.aidlc-fs-main') !== null, 'the full-screen shell')
      const gear = p.q('[data-aidlc-id="r-stats"] [data-act="settings"]')
      assert.equal(gear.getAttribute('aria-label'), 'AIDLC settings for this repo')
      assert.equal(p.host.querySelectorAll('[data-act="settings"]').length, 1, 'one gear')
      const layer = p.q('[data-aidlc-id="r-settings"]')
      assert.equal(layer.hidden, true)
      assert.equal(layer.querySelector('[data-act="settings-save"]'), null, 'no layer content before it is opened')
      await p.click(gear)
      assert.equal(layer.hidden, false)
      assert.equal(gear.getAttribute('aria-expanded'), 'true')
      assert.ok(calls.some(c => c.name === 'loadConfig'))
      assert.ok(layer.querySelector('[data-act="settings-save"]') !== null)
    } finally { await p.unmount() }
  })

  it('the loading screens draw no gear, docked and full screen', async () => {
    for (const [query, width, mark] of [['scn=loading', 420, '.aidlc-dk'], ['scn=loading&mode=full', 1440, '.aidlc-fs-load']] as const) {
      const { actions } = spyActions(3, () => config(values('standard')))
      const p = await mount(inputAt(query), actions, width)
      try {
        assert.ok(p.host.querySelector(mark) !== null, `${query}: the ${mark} loading screen`)
        assert.ok(p.host.textContent?.includes('Reading the plan'), `${query}: loading`)
        assert.equal(p.host.querySelector('[data-act="settings"]'), null, `${query}: no gear`)
      } finally { await p.unmount() }
    }
  })

  it('the closed layer keeps no content: an empty hidden container until it is first opened', async () => {
    const { actions } = spyActions(3, () => config(values('standard')))
    const p = await mount(inputAt(`scn=general&at=${String(paneAt)}`), actions)
    try {
      const layer = p.q('[data-aidlc-id="r-settings"]')
      assert.equal(layer.hidden, true)
      assert.equal(layer.childElementCount, 0)
      assert.equal(p.host.querySelectorAll('.aidlc-primary[data-act^="settings"]').length, 0)
      await p.click('[data-act="settings"]')
      assert.ok(layer.childElementCount > 0)
      await p.click('[data-act="settings-cancel"]')
      assert.equal(layer.hidden, true)
      assert.ok(layer.childElementCount > 0, 'the last content stays while the layer slides out')
    } finally { await p.unmount() }
  })

  it('Escape closes the layer and focus returns to the gear', async () => {
    const { actions } = spyActions(3, () => config(values('minimal')))
    const p = await mount(inputAt(`scn=general&at=${String(paneAt)}`), actions)
    try {
      const gear = p.q('[data-act="settings"]')
      gear.focus()
      await p.click(gear)
      const layer = p.q('[data-aidlc-id="r-settings"]')
      p.q('[data-act="settings-close"]').focus()
      await act(async () => { layer.dispatchEvent(new env.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
      await p.settle()
      assert.equal(layer.hidden, true)
      assert.equal(env.window.document.activeElement, gear)
    } finally { await p.unmount() }
  })

  it('the layer focuses its close button in the next frame only while it is still open, and drops the frame when it closes (R3-5)', async () => {
    const { createRoot } = await import('react-dom/client')
    const g = globalThis as unknown as { requestAnimationFrame: (cb: () => void) => number; cancelAnimationFrame: (id: number) => void }
    const real = { raf: g.requestAnimationFrame, caf: g.cancelAnimationFrame }
    const queued = new Map<number, () => void>()
    let next = 0
    g.requestAnimationFrame = cb => { queued.set(++next, cb); return next }
    g.cancelAnimationFrame = id => { queued.delete(id) }
    const doc = env.window.document
    const host = doc.createElement('div'); doc.body.appendChild(host)
    const gear = doc.createElement('button'); doc.body.appendChild(gear)
    const root = createRoot(host)
    const { ctl } = harness([])
    const closed = initialSettings('s1')
    const opened: SettingsState = { ...closed, open: true, status: 'loading' }
    const draw = async (state: SettingsState): Promise<void> => { await act(async () => { root.render(<RepoSettingsLayer ctl={ctl} state={state} />) }) }
    try {
      await draw(closed)
      ctl.opener = gear
      await draw(opened)
      assert.equal(queued.size, 1, 'one frame is waiting')
      const late = [...queued.values()]
      // Escape (or a session switch) lands before that frame: the layer closes and focus is with the gear again
      gear.focus()
      await draw(closed)
      assert.equal(queued.size, 0, 'the frame was cancelled with the close')
      for (const cb of late) cb() // a host that runs it anyway
      assert.equal(doc.activeElement, gear, 'a closed layer never takes the focus')
      // an open that stays open focuses the close button
      await draw(opened)
      for (const cb of [...queued.values()]) cb()
      assert.equal(doc.activeElement, host.querySelector('[data-act="settings-close"]'))
    } finally {
      await act(async () => { root.unmount() })
      host.remove(); gear.remove()
      g.requestAnimationFrame = real.raf; g.cancelAnimationFrame = real.caf
    }
  })

  it('not set up: the preset line names Light; Change opens the layer; Balanced is held and passed to setup', async () => {
    const fresh = config(values('minimal', { audit_since: '2026-11-14' }), { exists: false, nonce: null, hash: null, unavailable: { strict: 'Strict needs components.' } })
    const { actions, calls } = spyActions(3, () => fresh)
    const p = await mount(inputAt('scn=notinit'), actions)
    try {
      await p.settle()
      const line = p.q('[data-aidlc-id="setup-preset"]')
      assert.match(line.textContent ?? '', /Light/u)
      // the body line names the profile the setup will use, never another one (requests/A03.md item 20)
      assert.ok(p.host.textContent?.includes(', Light preset.'), "the body names the Light preset under Preset: Light")
      assert.equal(p.host.textContent?.includes('Balanced preset.'), false)
      const change = p.q('[data-act="settings-change"]')
      assert.match(nameOf(change), /^Change/u)
      await p.click(change)
      const layer = p.q('[data-aidlc-id="r-settings"]')
      assert.equal(layer.hidden, false)
      const presets = Array.from(layer.querySelectorAll('[role="radiogroup"]'))[0]!.querySelectorAll<HTMLInputElement>('input[type="radio"]')
      assert.equal(presets[2]!.disabled, true, 'Strict is unavailable')
      await p.click(presets[1]!)
      await p.click('[data-act="settings-save"]')
      assert.equal(layer.hidden, true)
      assert.match(line.textContent ?? '', /Balanced/u)
      assert.ok(p.host.textContent?.includes(', Balanced preset.'), "the body follows the held choice: the Balanced preset under Preset: Balanced")
      assert.equal(p.host.textContent?.includes('Light preset.'), false)
      assert.equal(calls.filter(c => c.name === 'saveConfig').length, 0, 'nothing written before Set up AIDLC')
      await p.click('[data-act="setup"]')
      const setup = calls.find(c => c.name === 'setup' && c.args[0] === false)
      assert.ok(setup)
      assert.equal((setup.args[1] as RepoConfigValues).profile, 'standard')
    } finally { await p.unmount() }
  })

  it("docked: the gear sits on the title row inside .tt, after the meta line, so the meta line keeps the whole width (requests/A04.md item 26)", async () => {
    const { actions } = spyActions(3, () => config(values('standard')))
    const p = await mount(inputAt(`scn=general&at=${String(paneAt)}`), actions)
    try {
      const tt = p.q('[data-aidlc-id="r-head"] > .aidlc-tt')
      assert.deepEqual(Array.from(tt.children).map(c => `${c.tagName.toLowerCase()}.${c.className}`), ['h2.aidlc-title', 'p.aidlc-meta aidlc-ell', 'button.aidlc-iconbtn aidlc-set-gear'])
      assert.equal(p.q('[data-aidlc-id="r-head"]').childElementCount, 1, 'the head gives the gear no column of its own')
      // the title row: the title and the gear; the meta line spans both columns
      assert.ok(SHELL_CSS.includes('.dk-head .tt{flex:1;min-width:0;display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:start}'))
      assert.ok(SHELL_CSS.includes('.dk-head .tt > .meta{grid-row:2;grid-column:1 / -1}'))
      assert.ok(SHELL_CSS.includes('.dk-head .tt > .set-gear{grid-row:1;grid-column:2;margin:-4px -4px -4px 10px}'), 'the gear adds no height to the 22 px title row')
    } finally { await p.unmount() }
  })

  it("the harness layer on load (dev.ui.layer = settings) opens the settings layer once, as the header gear would", async () => {
    const s = sourceAt(`scn=general&at=${String(paneAt)}`)
    const source = s.source
    const input = source.get()
    const { createRoot } = await import('react-dom/client')
    const doc = env.window.document
    const devWith = (layer: 'settings' | null) => ({ chat: { get: () => source.getChat(), subscribe: (fn: () => void) => source.subscribeChat(fn), send: (t: string) => source.sendChat(t) }, clock: () => source.clock(), ui: { view: null, open: null, sel: null, layer }, approveRoute: true })
    try {
      for (const layer of ['settings', null] as const) {
        const { actions, calls } = spyActions(3, () => config(values('standard')))
        const host = doc.createElement('div'); doc.body.appendChild(host)
        const root = createRoot(host)
        await act(async () => { root.render(<Pane source={fixedSource(input)} actions={actions} {...({ dev: devWith(layer) } as object)} />) })
        await act(async () => { await new Promise(r => { setTimeout(r, 60) }) })
        const el = host.querySelector<HTMLElement>('[data-aidlc-id="r-settings"]')!
        const gear = host.querySelector<HTMLElement>('[data-act="settings"]')!
        if (layer === 'settings') {
          assert.equal(el.hidden, false, 'open on load')
          assert.equal(gear.getAttribute('aria-expanded'), 'true')
          assert.equal(calls.filter(c => c.name === 'loadConfig').length, 1)
          await act(async () => { host.querySelector<HTMLElement>('[data-act="settings-cancel"]')!.click() })
          await act(async () => { await new Promise(r => { setTimeout(r, 60) }) })
          assert.equal(el.hidden, true, 'Cancel closes it')
          await act(async () => { root.render(<Pane source={fixedSource(input)} actions={actions} {...({ dev: devWith(layer) } as object)} />) })
          assert.equal(el.hidden, true, 'once: a later render never opens it again')
        } else {
          assert.equal(el.hidden, true, 'absent or null: nothing opens')
          assert.equal(calls.filter(c => c.name === 'loadConfig').length, 0)
        }
        await act(async () => { root.unmount() }); host.remove()
      }
    } finally { s.dispose() }
  })

  it("re-entering full screen measures the pane again before the paint: the first full-screen render has the full-screen width, never the docked one (requests/A04.md item 25)", async () => {
    const docked = inputAt(`scn=general&at=${String(paneAt)}`)
    let cur = docked
    const fns = new Set<() => void>()
    const source = { get: () => cur, subscribe: (fn: () => void) => { fns.add(fn); return () => { fns.delete(fn) } } }
    const { createRoot } = await import('react-dom/client')
    const doc = env.window.document
    const host = doc.createElement('div'); doc.body.appendChild(host)
    const root = createRoot(host)
    try {
      await act(async () => { root.render(<Pane source={source} actions={spyActions(3, () => config(values('standard'))).actions} initialUi={{ paneWidth: 420 }} />) })
      const paneRoot = host.querySelector<HTMLElement>('.aidlc-root')!
      let width = 1440 // the host's container is full screen wide when the mode flips (no ResizeObserver here)
      Object.defineProperty(paneRoot, 'clientWidth', { configurable: true, get: () => width })
      const push = async (fullscreen: boolean): Promise<void> => {
        cur = { ...cur, host: { ...cur.host, fullscreen } }
        // one task: the push's render and its layout effects (no frame, no timer, no ResizeObserver in between)
        await act(async () => { for (const f of [...fns]) f() })
      }
      await push(true)
      assert.ok(host.querySelector('.aidlc-fs-main') !== null, 'the full-screen layout, not the docked column')
      assert.equal(host.querySelector('.aidlc-mchat.aidlc-sheet'), null, 'no mini chat sheet (its 46 px bar)')
      assert.equal(paneRoot.getAttribute('data-layout'), 'wide')
      width = 420
      await push(false)
      assert.equal(host.querySelector('.aidlc-fs-main'), null, 'docked again')
      width = 1440 // the container is full screen wide again when the mode flips back
      await push(true)
      assert.ok(host.querySelector('.aidlc-fs-main') !== null, 'and back in full screen with its own width')
      assert.equal(host.querySelector('.aidlc-mchat.aidlc-sheet'), null, 'no mini chat sheet after the second entry')
      assert.equal(paneRoot.getAttribute('data-layout'), 'wide')
    } finally { await act(async () => { root.unmount() }); host.remove() }
  })

  it('actions without the settings: no gear, no preset line, no layer (a harness that predates them)', async () => {
    const { actions } = spyActions(3)
    const bare = { ...actions } as Partial<PaneActions>
    delete bare.loadConfig; delete bare.saveConfig
    const p = await mount(inputAt(`scn=general&at=${String(paneAt)}`), bare as PaneActions)
    try {
      assert.equal(p.host.querySelector('[data-act="settings"]'), null)
      assert.equal(p.host.querySelector('[data-aidlc-id="r-settings"]'), null)
    } finally { await p.unmount() }
  })
})

/* ---------------------------------------------------------------- landmark and drag-exclude marks */

describe('pane landmark and scroll viewports', () => {
  it('the pane is its own landmark in the app and in the app scripted pane (landmark), never in the mockup harness', async () => {
    const s = sourceAt(`scn=general&at=${String(paneAt)}`)
    const input = s.source.get()
    const source = s.source
    const { createRoot } = await import('react-dom/client')
    const doc = env.window.document
    const dev = { chat: { get: () => source.getChat(), subscribe: (fn: () => void) => source.subscribeChat(fn), send: (t: string) => source.sendChat(t) }, clock: () => source.clock(), ui: { view: null, open: null, sel: null }, approveRoute: true }
    for (const [props, want] of [[{}, true], [{ dev }, false], [{ dev, landmark: true }, true]] as const) {
      const host = doc.createElement('div'); doc.body.appendChild(host)
      const root = createRoot(host)
      await act(async () => { root.render(<Pane source={fixedSource(input)} actions={spyActions().actions} {...(props as object)} />) })
      const r = host.querySelector('.aidlc-root')!
      assert.equal(r.getAttribute('role') === 'complementary' && r.getAttribute('aria-label') === 'AIDLC', want, JSON.stringify(Object.keys(props)))
      await act(async () => { root.unmount() }); host.remove()
    }
    s.dispose()
  })
})

/* ---------------------------------------------------------------- the column fits names before it settles a width change */

describe('MotionColumn beforeSettle (requests/A08b.md item 8)', () => {
  it('runs before the settle of an update whose column width changed, once per width', async () => {
    const { createRoot } = await import('react-dom/client')
    const doc = env.window.document
    const host = doc.createElement('div'); doc.body.appendChild(host)
    const engine = new MotionEngine({ reduced: () => false })
    engine.arm()
    const seen: number[] = []
    let width = 300
    const before = (el: HTMLElement): void => { seen.push(el.clientWidth) }
    const root = createRoot(host)
    const draw = async (n: number): Promise<void> => { await act(async () => { root.render(<MotionColumn engine={engine} beforeSettle={before}><p>{`row ${String(n)}`}</p></MotionColumn>) }) }
    try {
      await draw(1)
      const col = host.firstElementChild as HTMLElement
      Object.defineProperty(col, 'clientWidth', { configurable: true, get: () => width })
      await draw(2)
      assert.deepEqual(seen, [300], 'the width moved from the mount (0 in jsdom) to 300')
      await draw(3)
      assert.deepEqual(seen, [300], 'same width: no fit before the settle')
      width = 420
      await draw(4)
      assert.deepEqual(seen, [300, 420])
    } finally {
      await act(async () => { root.unmount() }); host.remove(); engine.dispose()
    }
  })
})
