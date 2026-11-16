/**
 * Per-repo AIDLC settings (MASTER-PLAN A.8b): the pure part of the settings layer. What the layer reads
 * (`GET /api/aidlc/config`, A10) and saves (`PaneActions.saveConfig`, A20/A11), the preset match the layer
 * shows while the person edits and the confirm-step questions. Every sentence of the layer is in the model's
 * copy.ts (`SETTINGS`), re-exported here under the same names.
 *
 * The shapes are the contract's (`src/contract/config.ts`: `RepoConfig` with its optional host extras
 * `readOnly`, `overridden`, `unavailable`, `presetQuestions`, `defaults`; `PaneActions.loadConfig` /
 * `saveConfig` / `setup(preview, choice?)`).
 *
 * Rules mirrored from the host (src/host/config.ts), so the layer and the save agree:
 * - Custom and the "changed" dots are over the preset keys only (mode, gates, artifacts, sign-offs, design
 *   approval); the "More" values are no part of a preset (requests/A10.md item 15).
 * - The base of the values is the preset of their profile; "Reset to <base>" puts the preset keys back.
 * - The confirm step asks one question per gate turned off, sign-off removed or design approval turned off,
 *   in the host's own words (`confirmQuestions`), plus the questions the host lists for a preset change
 *   (`presetQuestions`, an ID format the new profile moves).
 * - A mode change writes kit files into the repo, so it always goes through the confirm step, with the
 *   files the kit would add listed first (the same preview-then-consent path as the setup and the upgrade,
 *   MASTER-PLAN A.8b; hand-off review H1-02). A preview that fails shows the kit message and saves nothing.
 */

import { ARTIFACT_KEYS, ARTIFACT_LEVELS, CONFIG_MODES, CONFIG_PRESETS, DESIGN_PRECONDITIONS, GATE_LEVELS, GATE_TABLE, PRESET_PROFILE, REVIEW_GATES, gateLabel, presetOfProfile } from '../../../contract/index.js'
import type {
  ArtifactKey, ArtifactLevel, ConfigKey, ConfigMode, ConfigPreset, DesignPrecondition, GateKey, GateLevel, PaneActions, PresetChoice, RepoConfig, RepoConfigValues, ReviewGate, SetupPlan,
} from '../../../contract/index.js'
import { PREVIEW_FAILED, READ_FAILED, SAVE_FAILED, SETTINGS, TOAST } from '../../model/copy.js'

export type SettingsValues = RepoConfigValues
export type SettingsPreset = ConfigPreset
export type SettingsChoice = PresetChoice
export type SettingsMode = ConfigMode
export type SettingsGateLevel = GateLevel
export type SettingsArtifact = ArtifactKey
export type SettingsArtifactLevel = ArtifactLevel
export type SettingsReviewGate = ReviewGate
export type SettingsDesign = DesignPrecondition
/** Dotted names of the managed values. */
export type SettingsKey = ConfigKey
/** The read the layer works from (`GET /api/aidlc/config`). */
export type SettingsConfig = RepoConfig

/**
 * The preview of a mode change (`GET /api/aidlc/config?preview=<mode>`): what the kit would add to the repo
 * for that mode. Writes nothing; rejects (or answers `ok: false`) with the kit message.
 */
export type PreviewMode = (mode: ConfigMode) => Promise<SetupPlan | { ok: false; message: string }>

/** What the layer needs of the actions (`previewMode` is null on an actions object that has none). */
export type SettingsActions = Pick<PaneActions, 'loadConfig' | 'saveConfig'> & { previewMode: PreviewMode | null }

/**
 * The settings actions, or null when the actions object has none (a harness or test stub written before
 * the contract named them): then the pane draws no gear, no preset line and no layer.
 */
export function settingsActions(actions: PaneActions): SettingsActions | null {
  const a = actions as Partial<PaneActions>
  if (typeof a.loadConfig !== 'function' || typeof a.saveConfig !== 'function') return null
  const load = a.loadConfig
  const save = a.saveConfig
  const preview = a.previewMode
  return {
    loadConfig: () => load.call(actions),
    saveConfig: (c, v) => save.call(actions, c, v),
    previewMode: typeof preview === 'function' ? mode => preview.call(actions, mode) : null,
  }
}

/* ---------------------------------------------------------------- vocabulary */

export const SETTINGS_PRESETS: readonly SettingsPreset[] = CONFIG_PRESETS
export const SETTINGS_MODES: readonly SettingsMode[] = CONFIG_MODES
export const DESIGN_RULES: readonly SettingsDesign[] = DESIGN_PRECONDITIONS
export { ARTIFACT_KEYS, ARTIFACT_LEVELS, GATE_LEVELS, PRESET_PROFILE, REVIEW_GATES }
/** The modes the layer offers; `orchestrated` is shown disabled ("Not available in Cortex yet"). */
export const MODE_AVAILABLE: Readonly<Record<SettingsMode, boolean>> = { governance: true, assisted: true, orchestrated: false }

/** The keys a preset sets (Custom and the "changed" dots are measured over these only). */
export const PRESET_KEYS: readonly SettingsKey[] = [
  'mode',
  ...GATE_TABLE.map(g => `gates.${g.key}` as const),
  ...ARTIFACT_KEYS.map(k => `artifacts.${k}` as const),
  'human_required_gates', 'design_precondition',
]
/** The "More" keys (no preset sets them). */
export const MORE_KEYS: readonly SettingsKey[] = ['test_results', 'prompt_log.enabled', 'prompt_log.versioned', 'audit_since']
/** Every managed key, in section order. */
export const SETTINGS_KEYS: readonly SettingsKey[] = ['profile', ...PRESET_KEYS, ...MORE_KEYS]

/* ---------------------------------------------------------------- copy (held by the model's copy.ts; same names here) */

export { SETTINGS, READ_FAILED, PREVIEW_FAILED, SAVE_FAILED }
export { gateLabel }
export const presetName = (p: SettingsChoice): string => SETTINGS.presets[p].name

/* ---------------------------------------------------------------- values */

export type SettingsValue = string | boolean | readonly string[] | null

export function valueOf(v: SettingsValues, key: SettingsKey): SettingsValue {
  switch (key) {
    case 'profile': return v.profile
    case 'mode': return v.mode
    case 'human_required_gates': return v.human_required_gates
    case 'design_precondition': return v.design_precondition
    case 'test_results': return v.test_results
    case 'prompt_log.enabled': return v.prompt_log.enabled
    case 'prompt_log.versioned': return v.prompt_log.versioned
    case 'audit_since': return v.audit_since
    default: {
      const dot = key.indexOf('.')
      const section = key.slice(0, dot)
      const name = key.slice(dot + 1)
      return section === 'gates' ? v.gates[name as GateKey] : v.artifacts[name as SettingsArtifact]
    }
  }
}

/** A copy of `v` with one key set (immutable; the layer keeps every draft as a new object). */
export function withValue(v: SettingsValues, key: SettingsKey, value: SettingsValue): SettingsValues {
  switch (key) {
    case 'profile': return { ...v, profile: value as SettingsValues['profile'] }
    case 'mode': return { ...v, mode: value as SettingsMode }
    case 'human_required_gates': return { ...v, human_required_gates: [...(value as readonly SettingsReviewGate[])] }
    case 'design_precondition': return { ...v, design_precondition: value as SettingsDesign }
    case 'test_results': return { ...v, test_results: value as string }
    case 'prompt_log.enabled': return { ...v, prompt_log: { ...v.prompt_log, enabled: value as boolean } }
    case 'prompt_log.versioned': return { ...v, prompt_log: { ...v.prompt_log, versioned: value as boolean } }
    case 'audit_since': return { ...v, audit_since: value as string | null }
    default: {
      const dot = key.indexOf('.')
      const section = key.slice(0, dot)
      const name = key.slice(dot + 1)
      if (section === 'gates') {
        const gates = { ...v.gates }
        gates[name as GateKey] = value as SettingsGateLevel
        return { ...v, gates }
      }
      const artifacts = { ...v.artifacts }
      artifacts[name as SettingsArtifact] = value as SettingsArtifactLevel
      return { ...v, artifacts }
    }
  }
}

export function sameValue(a: SettingsValue, b: SettingsValue): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    // sign-offs are a set: the order the person ticked them in is no change
    const sa = [...(a as readonly string[])].sort()
    const sb = [...(b as readonly string[])].sort()
    return sa.every((x, i) => x === sb[i])
  }
  return a === b
}

export function sameValues(a: SettingsValues, b: SettingsValues): boolean {
  return SETTINGS_KEYS.every(k => sameValue(valueOf(a, k), valueOf(b, k)))
}

/** The keys whose value differs between two value sets, in section order. */
export function changedKeys(from: SettingsValues, to: SettingsValues): SettingsKey[] {
  return SETTINGS_KEYS.filter(k => !sameValue(valueOf(from, k), valueOf(to, k)))
}

/** The preset whose profile the values have (the contract's `presetOfProfile`: the RepoConfig `base`). */
export function baseOf(v: SettingsValues): SettingsPreset {
  return presetOfProfile(v.profile)
}

/**
 * Which preset the values are: their base when every preset key equals it, Custom otherwise, and the preset
 * keys that differ (the "changed" dots). The More values never make a repo Custom.
 */
export function matchPreset(v: SettingsValues, presets: Readonly<Record<SettingsPreset, SettingsValues>>): { preset: SettingsChoice; base: SettingsPreset; differs: ReadonlySet<SettingsKey> } {
  const base = baseOf(v)
  const ref = presets[base]
  const differs = new Set(PRESET_KEYS.filter(k => !sameValue(valueOf(v, k), valueOf(ref, k))))
  return { preset: differs.size === 0 ? base : 'custom', base, differs }
}

/** The values with a preset picked: the preset keys and profile from the preset, the More values kept. */
export function applyPreset(v: SettingsValues, presets: Readonly<Record<SettingsPreset, SettingsValues>>, preset: SettingsPreset): SettingsValues {
  const p = presets[preset]
  let out: SettingsValues = { ...v, profile: p.profile }
  for (const k of PRESET_KEYS) out = withValue(out, k, valueOf(p, k))
  return out
}

/**
 * The person's edits carried onto a newer read: every key the person changed against the read they edited
 * (`from`) keeps the person's value; every other key takes the newer read's value. A save retried after a
 * refusal (`config-changed`, `kit-rejected`) then never writes back a value someone else changed meanwhile.
 */
export function rebase(from: SettingsValues, draft: SettingsValues, next: SettingsValues): SettingsValues {
  let out = next
  for (const k of changedKeys(from, draft)) out = withValue(out, k, valueOf(draft, k))
  return out
}

/** Why a key is read-only, or null (the host's `readOnly` first; an older host answers only `overridden`). */
export function readOnlyReason(config: SettingsConfig, key: SettingsKey): string | null {
  const r = config.readOnly?.[key]
  if (typeof r === 'string' && r !== '') return r
  return config.overridden?.includes(key) ? SETTINGS.overridden : null
}

/** Why a preset cannot be picked here, or null. */
export function unavailableReason(config: SettingsConfig, preset: SettingsPreset): string | null {
  const r = config.unavailable?.[preset]
  return typeof r === 'string' && r !== '' ? r : null
}

/**
 * The confirm-step questions of a save (the host's `confirmQuestions` words): a gate turned off, a person's
 * sign-off removed, the design approval rule turned off, then the ID-format questions of a preset change.
 * Empty: the save needs no confirm step.
 */
export function confirmQuestions(config: SettingsConfig, draft: SettingsValues): string[] {
  const from = config.values
  const out: string[] = []
  for (const g of GATE_TABLE) {
    if (draft.gates[g.key] === 'off' && from.gates[g.key] !== 'off') out.push(SETTINGS.confirm.gateOff(g.label))
  }
  for (const g of from.human_required_gates) {
    if (!draft.human_required_gates.includes(g)) out.push(SETTINGS.confirm.signoffOff(gateLabel(g)))
  }
  if (draft.design_precondition === 'off' && from.design_precondition !== 'off') out.push(SETTINGS.confirm.designOff)
  if (draft.profile !== from.profile) out.push(...(config.presetQuestions?.[baseOf(draft)] ?? []))
  return out
}

/** The message of a refused or failed action, in plain words. */
export function failureText(e: unknown, fallback: string): string {
  if (e instanceof Error && e.message !== '') return e.message
  if (typeof e === 'string' && e !== '') return e
  return fallback
}

/** The confirm-step entry of a mode change, from the kit preview (`plan` null: the files could not be listed). */
export function modeQuestion(mode: SettingsMode, plan: SetupPlan | null): string {
  const label = SETTINGS.modes[mode]
  if (plan === null) return SETTINGS.modeChangeUnlisted(label)
  const count = plan.files.length > 0 ? plan.files.filter(f => f.action !== 'keep').length : plan.count
  return SETTINGS.modeChange(label, count, TOAST.preview(plan))
}

/** The sign-offs in lifecycle order (the order the host writes and the presets carry). */
export function toggleSignoff(list: readonly SettingsReviewGate[], gate: SettingsReviewGate, on: boolean): SettingsReviewGate[] {
  const set = new Set(list)
  if (on) set.add(gate); else set.delete(gate)
  return REVIEW_GATES.filter(g => set.has(g))
}

/* ---------------------------------------------------------------- the layer's state (framework-free) */

export type SettingsFrom = 'header' | 'setup'

export interface SettingsState {
  /** The session this state belongs to (a session switch starts over: no layer, no held choice). */
  sid: string
  open: boolean
  /** What opened the layer: the header gear, or the setup card's "Change" (the choice is held, nothing written). */
  from: SettingsFrom
  /** The read: `loading` also while a read after a refused save runs (the form stays, Save waits). */
  status: 'idle' | 'loading' | 'ready' | 'error'
  /** The last read (kept after the layer closes: the setup card's preset line names it). */
  config: SettingsConfig | null
  /** The values the person is editing; null until the read that the open asked for is in. */
  draft: SettingsValues | null
  /** `preview`: the kit lists the files of a mode change before the confirm step (nothing is written). */
  step: 'edit' | 'preview' | 'confirm' | 'saving'
  questions: readonly string[]
  /** A read failure (status `error`) or the last refused save's message (shown above the form). */
  error: string | null
  /** The choice held on the setup card for a repo that is not set up (null: the Default for new repos). */
  choice: SettingsValues | null
}

export function initialSettings(sid: string): SettingsState {
  return { sid, open: false, from: 'header', status: 'idle', config: null, draft: null, step: 'edit', questions: [], error: null, choice: null }
}

/**
 * The settings layer's state machine. It holds the newest state, calls the actions and publishes every
 * change through `publish` (the pane passes a frame-state setter, so changes are drawn in the pane's next
 * render, one per frame; MASTER-PLAN D.1). Answers of a read or save that a newer open, close or session
 * switch has replaced are dropped (`seq`).
 */
export class SettingsController {
  private s: SettingsState
  private seq = 0
  private actions: SettingsActions | null = null
  private publish: (s: SettingsState) => void
  private toast: (message: string) => void
  /** The control that opened the layer (focus goes back to it on close). */
  opener: HTMLElement | null = null

  constructor(sid: string, publish: (s: SettingsState) => void, toast: (message: string) => void) {
    this.s = initialSettings(sid)
    this.publish = publish
    this.toast = toast
  }

  get state(): SettingsState { return this.s }
  get available(): boolean { return this.actions !== null }

  setActions(a: SettingsActions | null): void { this.actions = a }
  setPublish(publish: (s: SettingsState) => void, toast: (message: string) => void): void { this.publish = publish; this.toast = toast }

  /** The foreground session: a different one starts over (no publish; the caller draws the reset state). */
  session(sid: string): SettingsState {
    if (sid !== this.s.sid) { this.seq++; this.s = initialSettings(sid); this.opener = null }
    return this.s
  }

  /** The choice held for setup (passed to `setup(preview, choice)`), or null for the defaults. */
  choice(): SettingsValues | null { return this.s.choice }

  private set(patch: Partial<SettingsState>): void {
    this.s = { ...this.s, ...patch }
    this.publish(this.s)
  }

  private load(keep: boolean): void {
    const a = this.actions
    if (a === null) return
    const seq = ++this.seq
    this.set(keep ? { status: 'loading' } : { status: 'loading', error: null })
    let p: Promise<SettingsConfig>
    try { p = a.loadConfig() } catch (e: unknown) { p = Promise.reject(e) }
    p.then(config => {
      if (seq !== this.seq) return
      const s = this.s
      let draft: SettingsValues | null = null
      if (s.open) {
        if (keep && s.draft !== null && s.config !== null) draft = rebase(s.config.values, s.draft, config.values)
        else draft = !config.exists && s.choice !== null ? s.choice : config.values
      }
      this.set({ status: 'ready', config, draft })
    }, (e: unknown) => {
      if (seq !== this.seq) return
      this.set({ status: 'error', error: failureText(e, READ_FAILED) })
    })
  }

  /** The setup card's preset line needs the read once (nothing opens; a failure only hides the name). */
  prime(): void {
    if (this.actions === null || this.s.status !== 'idle' || this.s.open) return
    this.load(false)
  }

  open(from: SettingsFrom, opener: HTMLElement | null = null): void {
    if (this.actions === null || this.s.step === 'saving') return
    this.opener = opener
    this.set({ open: true, from, draft: null, step: 'edit', questions: [], error: null })
    this.load(false)
  }

  /** Cancel, Close and Escape. A save in flight finishes first; a file listing in flight is dropped. */
  close(): void {
    if (!this.s.open || this.s.step === 'saving') return
    this.seq++
    this.set({ open: false, step: 'edit', questions: [], error: null, status: this.s.config !== null ? 'ready' : 'idle' })
  }

  /** Read again after a failed read, keeping the person's edits. */
  retry(): void {
    if (!this.s.open || this.s.step === 'saving' || this.s.step === 'preview') return
    this.load(true)
  }

  private editable(): { config: SettingsConfig; draft: SettingsValues } | null {
    const { config, draft, step } = this.s
    if (config === null || draft === null || step !== 'edit') return null
    return { config, draft }
  }

  /** One value changed by the person (read-only keys and unavailable modes are refused). */
  edit(key: SettingsKey, value: SettingsValue): void {
    const e = this.editable()
    if (e === null || readOnlyReason(e.config, key) !== null) return
    if (key === 'mode' && !MODE_AVAILABLE[value as SettingsMode]) return
    if (sameValue(valueOf(e.draft, key), value)) return
    this.set({ draft: withValue(e.draft, key, value) })
  }

  /** A preset card: its values, the More values and every read-only key kept. */
  pickPreset(preset: SettingsPreset): void {
    const e = this.editable()
    if (e === null || unavailableReason(e.config, preset) !== null) return
    let next = applyPreset(e.draft, e.config.presets, preset)
    for (const k of PRESET_KEYS) if (readOnlyReason(e.config, k) !== null) next = withValue(next, k, valueOf(e.draft, k))
    if (sameValues(next, e.draft)) return
    this.set({ draft: next })
  }

  /** "Reset to <base>": the preset keys of the draft's own preset. */
  reset(): void {
    const e = this.editable()
    if (e !== null) this.pickPreset(baseOf(e.draft))
  }

  /**
   * Save. A repo that is not set up keeps the choice on the setup card and writes nothing. Otherwise a save
   * that turns a gate off, removes a sign-off or the design approval rule, or moves an ID format shows the
   * confirm step first; a mode change always does, after the kit has listed the files it would add (a
   * failed listing shows the kit message and saves nothing); nothing changed closes without a write.
   */
  save(): void {
    const s = this.s
    if (!s.open || s.status !== 'ready' || s.config === null || s.draft === null || s.step !== 'edit') return
    if (!s.config.exists) {
      this.seq++
      this.set({ open: false, choice: sameValues(s.draft, s.config.values) ? null : s.draft, questions: [], error: null })
      return
    }
    if (sameValues(s.draft, s.config.values)) { this.close(); return }
    const questions = confirmQuestions(s.config, s.draft)
    if (s.draft.mode !== s.config.values.mode) { this.previewMode(s.draft.mode, questions); return }
    if (questions.length > 0) { this.set({ step: 'confirm', questions }); return }
    this.commit()
  }

  /** A mode change: the kit file list first, then the confirm step with it as the first entry. */
  private previewMode(mode: SettingsMode, questions: readonly string[]): void {
    const preview = this.actions?.previewMode ?? null
    if (preview === null) { this.set({ step: 'confirm', questions: [modeQuestion(mode, null), ...questions] }); return }
    const seq = ++this.seq
    this.set({ step: 'preview', error: null })
    const failed = (message: string): void => {
      if (seq !== this.seq) return
      this.set({ step: 'edit', questions: [], error: message })
    }
    let p: ReturnType<PreviewMode>
    try { p = preview(mode) } catch (e: unknown) { p = Promise.reject(e) }
    p.then(r => {
      if (seq !== this.seq) return
      if ('ok' in r) { failed(r.message !== '' ? r.message : PREVIEW_FAILED); return }
      this.set({ step: 'confirm', questions: [modeQuestion(mode, r), ...questions] })
    }, (e: unknown) => { failed(failureText(e, PREVIEW_FAILED)) })
  }

  /** The confirm step's "Confirm and save". */
  confirm(): void {
    if (this.s.step === 'confirm') this.commit()
  }

  /** The confirm step's Back (and Escape there). */
  back(): void {
    if (this.s.step === 'confirm') this.set({ step: 'edit', questions: [] })
  }

  private commit(): void {
    const a = this.actions
    const { config, draft } = this.s
    if (a === null || config === null || draft === null) return
    const seq = ++this.seq
    this.set({ step: 'saving', error: null })
    const refused = (message: string): void => {
      if (seq !== this.seq) return
      // a read is spent by one save: read again, keeping the person's edits on the newer values
      this.set({ step: 'edit', questions: [], error: message })
      this.load(true)
    }
    let p: ReturnType<SettingsActions['saveConfig']>
    try { p = a.saveConfig(config, draft) } catch (e: unknown) { p = Promise.reject(e) }
    p.then(r => {
      if (seq !== this.seq) return
      if (r.ok) {
        this.set({ open: false, step: 'edit', questions: [], error: null, status: 'idle', draft: null })
        this.toast(SETTINGS.saved)
      } else refused(r.message !== '' ? r.message : SAVE_FAILED)
    }, (e: unknown) => { refused(failureText(e, SAVE_FAILED)) })
  }
}

/** The setup card's preset line: the preset of the held choice, else of the defaults; null until read. */
export function setupPresetName(s: SettingsState): string | null {
  const c = s.config
  if (c === null) return null
  return presetName(matchPreset(s.choice ?? c.values, c.presets).preset)
}

/**
 * The kit profile a setup of a repo that is not set up will use, for the setup card's body line (model
 * `PaneUi.setupProfile`, requests/A03.md item 20): the held choice's profile, else the "Default for new repos"
 * values the read answered (already what setup writes: a Strict default reads as Balanced). Null until the
 * read answers or when the repo is set up (the model then names the snapshot's profile).
 */
export function setupProfileOf(s: SettingsState): string | null {
  const c = s.config
  if (c === null || c.exists) return null
  return (s.choice ?? c.values).profile
}
