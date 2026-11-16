/**
 * Per-repo AIDLC settings layer (MASTER-PLAN A.8b; owner addition, no mockup counterpart: a DEVIATIONS line,
 * requests/A08a.md). Opened from the header gear ("AIDLC settings for this repo", docked and full screen) and
 * from the setup card's "Change". It is the pane's Layer pattern (FINAL-DESIGN 3.1, 5.8: slides 24 px from
 * the right over 280 ms, focus to its close button, Escape closes, focus goes back to the control that
 * opened it); docked it covers the pane body like the drill-in layer, from 640 px of pane width it is a
 * 480 px sheet at the right edge with the pane beside it dimmed. Unlike the drill-in layer the sheet itself
 * never fades (live scenario L1-av1: the setup card showed through a half-faded sheet): it is opaque from
 * its first frame and only its contents fade in (SETTINGS_CSS). Tokens, type scale and motion only.
 *
 * Sections, top to bottom: Preset (four cards, Custom chosen by itself), Mode, Checkpoints (eight gates,
 * Blocks / Warns / Off), Required documents, Reviews and approvals, More (test results file, prompt log,
 * audit start date, read-only paths and ID formats). Footer: where it is saved, Cancel, Save. A save that
 * turns a gate off or removes a sign-off shows its questions first ("Turn off Validation checks?"); a mode
 * change always does, with the files the kit would add ("Change the mode to With agent team? The kit adds
 * 14 files: aidlc/ 14 files").
 *
 * The state machine and every rule are in `settings.ts` (pure, unit-tested); this file draws it. The pane
 * holds one `SettingsController` (`useRepoSettings`), drawn through its update gate (one render per frame).
 */

import { createContext, memo, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, type ChangeEvent, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from 'react'
import { GATE_TABLE } from '../../../contract/index.js'
import type { PaneActions } from '../../../contract/index.js'
import type { FrameGate } from '../../motion/gate.js'
import { useFrameState } from '../../motion/react.js'
import { aid, cx } from '../../styles/cls.js'
import { Icon } from './Icon.js'
import {
  ARTIFACT_KEYS, ARTIFACT_LEVELS, DESIGN_RULES, GATE_LEVELS, MODE_AVAILABLE, REVIEW_GATES, SETTINGS, SETTINGS_MODES, SETTINGS_PRESETS,
  SettingsController, gateLabel, matchPreset, presetName, readOnlyReason, sameValue, setupPresetName, settingsActions, toggleSignoff, unavailableReason,
  type SettingsConfig, type SettingsKey, type SettingsPreset, type SettingsState, type SettingsValue, type SettingsValues,
} from './settings.js'

/** The pane's settings controller (stable for the life of a pane); null outside a pane. */
export const RepoSettingsContext = createContext<SettingsController | null>(null)
/** The settings state as drawn in the pane's current render. */
export const SettingsStateContext = createContext<SettingsState | null>(null)

export interface RepoSettingsWiring {
  ctl: SettingsController
  /** The state for this render (a session switch draws the fresh state at once). */
  state: SettingsState
}

/**
 * The pane's settings state (called once in `Pane.tsx`, above its hidden-tab return). Every change is drawn
 * through the pane's update gate. `actions` without `loadConfig`/`saveConfig` (a harness that predates them)
 * leave the controller unavailable: no gear, no preset line, no layer.
 */
export function useRepoSettings(opts: { gate: FrameGate; actions: PaneActions; sessionId: string; toast: (message: string) => void }): RepoSettingsWiring {
  const { gate, actions, sessionId, toast } = opts
  const [drawn, setDrawn] = useFrameState<SettingsState | null>(gate, null)
  const ctl = useMemo(() => new SettingsController(sessionId, () => undefined, () => undefined), [])   // one per pane
  ctl.setPublish(s => { setDrawn(s) }, toast)
  ctl.setActions(useMemo(() => settingsActions(actions), [actions]))
  const now = ctl.session(sessionId)
  // the drawn state belongs to this session, else the controller's (a switch: the fresh state, no publish)
  const state = drawn !== null && drawn.sid === sessionId ? drawn : now
  return { ctl, state }
}

/* ---------------------------------------------------------------- entry points */

/** The header gear (docked head and the full-screen band). Nothing when the settings are not available. */
export const SettingsGear = memo(function SettingsGear() {
  const ctl = useContext(RepoSettingsContext)
  const st = useContext(SettingsStateContext)
  if (ctl === null || !ctl.available) return null
  return (
    <button type="button" className={cx('iconbtn set-gear')} data-act="settings" aria-label={SETTINGS.gear} aria-haspopup="dialog" aria-expanded={st?.open === true}
      onClick={(e: MouseEvent<HTMLButtonElement>) => { ctl.open('header', e.currentTarget) }}>
      <Icon name="gear" size={16} />
    </button>
  )
})

/** The setup card's preset line: "Preset: Light" and "Change" (the choice is held on the card). */
export const SetupPresetLine = memo(function SetupPresetLine() {
  const ctl = useContext(RepoSettingsContext)
  const st = useContext(SettingsStateContext)
  // one read for the name (also after a session switch, which starts the state over)
  const sid = st?.sid
  useEffect(() => { ctl?.prime() }, [ctl, sid])
  if (ctl === null || !ctl.available || st === null) return null
  const name = setupPresetName(st)
  return (
    <p className={cx('preset')} {...aid('setup-preset')}>
      <span className={cx('pl', name === null && 'wait')}>{SETTINGS.setupLine}: <b>{name ?? ''}</b></span>
      <button type="button" className={cx('link')} data-act="settings-change" aria-label={SETTINGS.changeLabel} aria-haspopup="dialog"
        onClick={(e: MouseEvent<HTMLButtonElement>) => { ctl.open('setup', e.currentTarget) }}>{SETTINGS.change}</button>
    </p>
  )
})

/* ---------------------------------------------------------------- the layer */

export interface RepoSettingsLayerProps { ctl: SettingsController; state: SettingsState }

export const RepoSettingsLayer = memo(function RepoSettingsLayer({ ctl, state }: RepoSettingsLayerProps) {
  const ref = useRef<HTMLDivElement>(null)
  const { open, config, draft, step, status, error } = state
  const wasOpen = useRef(false)
  // opening: focus to the close button (the Layer pattern); closing: back to the control that opened it
  useEffect(() => {
    let frame: number | null = null
    if (open && !wasOpen.current) {
      const el = ref.current
      const raf = (globalThis as unknown as { requestAnimationFrame?: (cb: () => void) => number }).requestAnimationFrame
      // only while the layer is still open: Escape or a session switch before this frame has already returned focus to the opener
      const focus = (): void => { if (el && !el.hidden) el.querySelector<HTMLElement>('[data-act="settings-close"]')?.focus({ preventScroll: true }) }
      if (raf) frame = raf(focus); else focus()
    } else if (!open && wasOpen.current) {
      const back = ctl.opener
      ctl.opener = null
      const inside = ref.current?.contains(ref.current.ownerDocument.activeElement) === true
      if (back?.isConnected && (inside || ref.current?.ownerDocument.activeElement === ref.current?.ownerDocument.body)) back.focus({ preventScroll: true })
    }
    wasOpen.current = open
    return () => { if (frame !== null) (globalThis as unknown as { cancelAnimationFrame?: (id: number) => void }).cancelAnimationFrame?.(frame) }
  }, [open, ctl])
  // the confirm step takes focus (its questions are read first); Back, and a file listing that failed,
  // return it to Save
  const confirmRef = useRef<HTMLDivElement>(null)
  const prevStep = useRef(step)
  useLayoutEffect(() => {
    if (step === 'confirm' && prevStep.current !== 'confirm') confirmRef.current?.focus({ preventScroll: true })
    else if (step === 'edit' && (prevStep.current === 'confirm' || prevStep.current === 'preview')) ref.current?.querySelector<HTMLElement>('[data-act="settings-save"]')?.focus({ preventScroll: true })
    prevStep.current = step
  }, [step])
  // a closed layer starts at the top next time
  useLayoutEffect(() => { if (!open) ref.current?.querySelector('[data-aidlc-id="set-b"]')?.scrollTo?.(0, 0) }, [open])

  const onKeyDown = useCallback((e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return
    e.preventDefault()
    if (ctl.state.step === 'confirm') ctl.back(); else ctl.close()
  }, [ctl])

  // the Layer pattern: the closed container is always there (the slide-in starts from the closed state), but
  // its header, body and footer exist only once the layer has been opened in this session; they stay while it
  // slides out. A pane that never opens the settings carries no hidden Save / Cancel / close markup.
  const shown = useRef(false)
  const shownSid = useRef(state.sid)
  if (shownSid.current !== state.sid) { shownSid.current = state.sid; shown.current = false }
  if (open) shown.current = true

  const ready = config !== null && draft !== null
  // a save or the file listing of a mode change is in flight: the form waits
  const saving = step === 'saving' || step === 'preview'
  const setup = config !== null && !config.exists
  let body: ReactNode
  if (!open && !ready) body = null
  else if (status === 'error' && !ready) body = (
    <div className={cx('set-err')} role="alert">
      <span>{error}</span>
      <button type="button" className={cx('link')} data-act="settings-retry" onClick={() => { ctl.retry() }}>{SETTINGS.retry}</button>
    </div>
  )
  else if (!ready) body = <p className={cx('muted set-wait')} role="status">{SETTINGS.loading}</p>
  else if (step === 'confirm') body = <Confirm questions={state.questions} boxRef={confirmRef} />
  else body = <SettingsForm ctl={ctl} config={config} draft={draft} error={error} disabled={saving} />

  return (
    <div ref={ref} className={cx('layer settings')} {...aid('r-settings')} hidden={!open} role="dialog" aria-modal={open} aria-label={SETTINGS.title} aria-busy={status === 'loading' || saving} onKeyDown={onKeyDown}>
      {shown.current && (<>
      <div className={cx('layer-h')}>
        <button type="button" className={cx('iconbtn')} data-act="settings-close" aria-label={SETTINGS.close} disabled={step === 'saving'} onClick={() => { ctl.close() }}><Icon name="close" size={16} /></button>
        <h2 className={cx('set-t')}>{SETTINGS.title}</h2>
      </div>
      <div className={cx('set-b')} {...aid('set-b')} data-window-drag-exclude="">{body}</div>
      <div className={cx('set-f')}>
        {setup && <p>{SETTINGS.setupNote}</p>}
        <p>{SETTINGS.footer}</p>
        <div className={cx('acts')}>
          {step === 'confirm' ? (
            <>
              <button type="button" className={cx('btn ghost')} data-act="settings-back" onClick={() => { ctl.back() }}>{SETTINGS.back}</button>
              <button type="button" className={cx('btn primary')} data-act="settings-confirm" onClick={() => { ctl.confirm() }}>{SETTINGS.confirmSave}</button>
            </>
          ) : (
            <>
              <button type="button" className={cx('btn ghost')} data-act="settings-cancel" disabled={step === 'saving'} onClick={() => { ctl.close() }}>{SETTINGS.cancel}</button>
              <button type="button" className={cx('btn primary')} data-act="settings-save" disabled={!ready || saving || status !== 'ready'} onClick={() => { ctl.save() }}>{step === 'saving' ? SETTINGS.saving : step === 'preview' ? SETTINGS.previewing : SETTINGS.save}</button>
            </>
          )}
        </div>
      </div>
      </>)}
    </div>
  )
})

function Confirm({ questions, boxRef }: { questions: readonly string[]; boxRef: RefObject<HTMLDivElement> }) {
  const id = useId()
  return (
    <div ref={boxRef} className={cx('set-q')} {...aid('set-confirm')} tabIndex={-1} role="group" aria-labelledby={`${id}-h`}>
      <h3 id={`${id}-h`}>{SETTINGS.confirmTitle}</h3>
      <ul>{questions.map((q, i) => <li key={i}>{q}</li>)}</ul>
    </div>
  )
}

/* ---------------------------------------------------------------- the form */

interface FormProps { ctl: SettingsController; config: SettingsConfig; draft: SettingsValues; error: string | null; disabled: boolean }

function SettingsForm({ ctl, config, draft, error, disabled }: FormProps) {
  const id = useId()
  const match = matchPreset(draft, config.presets)
  const ro = (k: SettingsKey): string | null => readOnlyReason(config, k)
  const changed = (k: SettingsKey): boolean => match.differs.has(k)
  const edit = (k: SettingsKey, v: SettingsValue): void => { ctl.edit(k, v) }
  const signoffChanged = changed('human_required_gates')
  return (
    <>
      {error !== null && <p className={cx('set-err')} role="alert">{error}</p>}

      <section className={cx('set-sec')} aria-labelledby={`${id}-p`}>
        <h3 className={cx('set-h')}>
          <span id={`${id}-p`}>{SETTINGS.sections.preset}</span>
          {match.preset === 'custom' && <button type="button" className={cx('link')} data-act="settings-reset" disabled={disabled} onClick={() => { ctl.reset() }}>{SETTINGS.reset(presetName(match.base))}</button>}
        </h3>
        <div className={cx('set-presets')} role="radiogroup" aria-labelledby={`${id}-p`}>
          {SETTINGS_PRESETS.map(p => (
            <PresetCard key={p} name={`${id}-preset`} preset={p} on={match.preset === p} reason={unavailableReason(config, p)} disabled={disabled} onPick={() => { ctl.pickPreset(p) }} />
          ))}
          <PresetCard name={`${id}-preset`} preset="custom" on={match.preset === 'custom'} reason={null} disabled={disabled || match.preset !== 'custom'} onPick={() => undefined} />
        </div>
      </section>

      <section className={cx('set-sec')} aria-labelledby={`${id}-m`}>
        <h3 className={cx('set-h')} id={`${id}-m`}><span className={cx('hl')}><Lbl text={SETTINGS.sections.mode} changed={changed('mode')} /></span></h3>
        <div className={cx('set-opts')} role="radiogroup" aria-labelledby={`${id}-m`} aria-describedby={ro('mode') !== null ? `${id}-m-ro` : undefined}>
          {SETTINGS_MODES.map(m => (
            <Option key={m} name={`${id}-mode`} label={SETTINGS.modes[m]} help={SETTINGS.modeHelp[m]} on={draft.mode === m}
              disabled={disabled || ro('mode') !== null || !MODE_AVAILABLE[m]} onPick={() => { edit('mode', m) }} />
          ))}
        </div>
        <ReadOnly id={`${id}-m-ro`} reason={ro('mode')} />
      </section>

      <section className={cx('set-sec')} aria-labelledby={`${id}-c`}>
        <h3 className={cx('set-h')} id={`${id}-c`}>{SETTINGS.sections.checkpoints}</h3>
        {GATE_TABLE.map(g => {
          const k = `gates.${g.key}` as const
          return (
            <Segmented key={g.key} id={`${id}-g-${g.key}`} label={g.label} changed={changed(k)} reason={ro(k)} disabled={disabled}
              options={GATE_LEVELS.map(l => ({ value: l, label: SETTINGS.levels[l] }))} value={draft.gates[g.key]} onPick={v => { edit(k, v) }} />
          )
        })}
      </section>

      <section className={cx('set-sec')} aria-labelledby={`${id}-d`}>
        <h3 className={cx('set-h')} id={`${id}-d`}>{SETTINGS.sections.documents}</h3>
        {ARTIFACT_KEYS.map(a => {
          const k = `artifacts.${a}` as const
          return (
            <Segmented key={a} id={`${id}-a-${a}`} label={SETTINGS.artifacts[a]} changed={changed(k)} reason={ro(k)} disabled={disabled}
              options={ARTIFACT_LEVELS.map(l => ({ value: l, label: SETTINGS.artifactLevels[l] }))} value={draft.artifacts[a]} onPick={v => { edit(k, v) }} />
          )
        })}
      </section>

      <section className={cx('set-sec')} aria-labelledby={`${id}-r`}>
        <h3 className={cx('set-h')} id={`${id}-r`}>{SETTINGS.sections.reviews}</h3>
        <div className={cx('set-grp')} role="group" aria-labelledby={`${id}-so`} aria-describedby={`${id}-so-h${ro('human_required_gates') !== null ? ` ${id}-so-ro` : ''}`}>
          <span className={cx('set-l')} id={`${id}-so`}><Lbl text={SETTINGS.signoff} changed={signoffChanged} /></span>
          <span className={cx('set-help')} id={`${id}-so-h`}>{SETTINGS.signoffHelp}</span>
          <div className={cx('set-chks')}>
            {REVIEW_GATES.map(g => (
              <label key={g} className={cx('set-chk')}>
                <input type="checkbox" checked={draft.human_required_gates.includes(g)} disabled={disabled || ro('human_required_gates') !== null}
                  onChange={(e: ChangeEvent<HTMLInputElement>) => { edit('human_required_gates', toggleSignoff(draft.human_required_gates, g, e.currentTarget.checked)) }} />
                <span>{gateLabel(g)}</span>
              </label>
            ))}
          </div>
          <ReadOnly id={`${id}-so-ro`} reason={ro('human_required_gates')} />
        </div>
        <div className={cx('set-grp')}>
          <span className={cx('set-l')} id={`${id}-dp`}><Lbl text={SETTINGS.design} changed={changed('design_precondition')} /></span>
          <div className={cx('set-opts')} role="radiogroup" aria-labelledby={`${id}-dp`} aria-describedby={ro('design_precondition') !== null ? `${id}-dp-ro` : undefined}>
            {DESIGN_RULES.map(r => (
              <Option key={r} name={`${id}-design`} label={SETTINGS.designRules[r]} help={null} on={draft.design_precondition === r}
                disabled={disabled || ro('design_precondition') !== null} onPick={() => { edit('design_precondition', r) }} />
            ))}
          </div>
          <ReadOnly id={`${id}-dp-ro`} reason={ro('design_precondition')} />
        </div>
      </section>

      <section className={cx('set-sec')} aria-labelledby={`${id}-x`}>
        <h3 className={cx('set-h')} id={`${id}-x`}>{SETTINGS.sections.more}</h3>
        <More id={id} draft={draft} ro={ro} disabled={disabled} edit={edit} />
        {config.fixed.length > 0 && (
          <div className={cx('set-grp')}>
            <dl className={cx('set-fixed')}>
              {config.fixed.map((f, i) => <div key={i}><dt>{f.label}</dt><dd>{f.value}</dd></div>)}
            </dl>
            <span className={cx('set-help')}>{SETTINGS.fixedNote}</span>
          </div>
        )}
      </section>
    </>
  )
}

function More({ id, draft, ro, disabled, edit }: { id: string; draft: SettingsValues; ro: (k: SettingsKey) => string | null; disabled: boolean; edit: (k: SettingsKey, v: SettingsValue) => void }) {
  const testKey: SettingsKey = 'test_results', logKey: SettingsKey = 'prompt_log.enabled', versionedKey: SettingsKey = 'prompt_log.versioned', auditKey: SettingsKey = 'audit_since'
  const tr = ro(testKey)
  const lr = ro(logKey)
  const vr = ro(versionedKey)
  const ar = ro(auditKey)
  return (
    <>
      <div className={cx('set-grp')}>
        <label className={cx('set-l')} htmlFor={`${id}-tr`}>{SETTINGS.testResults}</label>
        <input id={`${id}-tr`} className={cx('set-in code')} type="text" spellCheck={false} autoComplete="off" value={draft.test_results}
          readOnly={tr !== null} disabled={disabled} aria-describedby={`${id}-tr-h${tr !== null ? ` ${id}-tr-ro` : ''}`}
          onChange={(e: ChangeEvent<HTMLInputElement>) => { edit(testKey, e.currentTarget.value) }} />
        <span className={cx('set-help')} id={`${id}-tr-h`}>{SETTINGS.testResultsHelp}</span>
        <ReadOnly id={`${id}-tr-ro`} reason={tr} />
      </div>
      <div className={cx('set-grp')} role="group" aria-labelledby={`${id}-pl`}>
        <span className={cx('set-l')} id={`${id}-pl`}>{SETTINGS.promptLog}</span>
        <label className={cx('set-chk')}>
          <input type="checkbox" checked={draft.prompt_log.enabled} disabled={disabled || lr !== null} aria-describedby={lr !== null ? `${id}-pl-ro` : undefined}
            onChange={(e: ChangeEvent<HTMLInputElement>) => { edit(logKey, e.currentTarget.checked) }} />
          <span>{SETTINGS.promptLogOn}</span>
        </label>
        <ReadOnly id={`${id}-pl-ro`} reason={lr} />
        <label className={cx('set-chk')}>
          <input type="checkbox" checked={draft.prompt_log.versioned} disabled={disabled || vr !== null} aria-describedby={vr !== null ? `${id}-pv-ro` : undefined}
            onChange={(e: ChangeEvent<HTMLInputElement>) => { edit(versionedKey, e.currentTarget.checked) }} />
          <span>{SETTINGS.versioned}</span>
        </label>
        <ReadOnly id={`${id}-pv-ro`} reason={vr} />
      </div>
      <div className={cx('set-grp')}>
        <label className={cx('set-l')} htmlFor={`${id}-au`}>{SETTINGS.auditSince}</label>
        <input id={`${id}-au`} className={cx('set-in date')} type="date" value={draft.audit_since ?? ''}
          readOnly={ar !== null} disabled={disabled} aria-describedby={`${id}-au-h${ar !== null ? ` ${id}-au-ro` : ''}`}
          onChange={(e: ChangeEvent<HTMLInputElement>) => { const v = e.currentTarget.value; edit(auditKey, /^\d{4}-\d{2}-\d{2}$/u.test(v) ? v : null) }} />
        <span className={cx('set-help')} id={`${id}-au-h`}>{SETTINGS.auditHelp}</span>
        <ReadOnly id={`${id}-au-ro`} reason={ar} />
      </div>
    </>
  )
}

/* ---------------------------------------------------------------- controls */

/** A label with the "changed from the preset" dot (visible dot, words for screen readers). */
function Lbl({ text, changed }: { text: string; changed: boolean }) {
  return <>{text}{changed && <><i className={cx('set-dot')} aria-hidden="true" /><span className={cx('sr')}>{`, ${SETTINGS.changed}`}</span></>}</>
}

function ReadOnly({ id, reason }: { id: string; reason: string | null }) {
  return reason === null ? null : <span className={cx('set-help ro')} id={id}>{reason}</span>
}

function PresetCard({ name, preset, on, reason, disabled, onPick }: { name: string; preset: SettingsPreset | 'custom'; on: boolean; reason: string | null; disabled: boolean; onPick: () => void }) {
  const id = useId()
  const off = reason !== null
  return (
    <label className={cx('set-card', on && 'on', (off || (disabled && !on)) && 'dis')}>
      <input type="radio" name={name} value={preset} checked={on} disabled={disabled || off} aria-labelledby={`${id}-n`} aria-describedby={`${id}-t${off ? ` ${id}-w` : ''}`}
        onChange={() => { if (!on) onPick() }} />
      <b id={`${id}-n`}>{SETTINGS.presets[preset].name}</b>
      <span id={`${id}-t`}>{SETTINGS.presets[preset].text}</span>
      {off && <span className={cx('set-why')} id={`${id}-w`}>{reason}</span>}
    </label>
  )
}

function Option({ name, label, help, on, disabled, onPick }: { name: string; label: string; help: string | null; on: boolean; disabled: boolean; onPick: () => void }) {
  const id = useId()
  return (
    <label className={cx('set-opt', on && 'on', disabled && !on && 'dis')}>
      <input type="radio" name={name} checked={on} disabled={disabled} aria-labelledby={`${id}-l`} aria-describedby={help !== null ? `${id}-h` : undefined} onChange={() => { if (!on) onPick() }} />
      <span className={cx('ot')}><span id={`${id}-l`}>{label}</span>{help !== null && <span className={cx('set-help')} id={`${id}-h`}>{help}</span>}</span>
    </label>
  )
}

interface SegmentedProps<T extends string> {
  id: string
  label: string
  changed: boolean
  reason: string | null
  disabled: boolean
  options: readonly { value: T; label: string }[]
  value: T
  onPick: (v: T) => void
}

/** One row: the plain name (with its "changed" dot) and a three-way segmented control of native radios. */
function Segmented<T extends string>({ id, label, changed, reason, disabled, options, value, onPick }: SegmentedProps<T>) {
  const locked = disabled || reason !== null
  return (
    <div className={cx('set-row')}>
      <span className={cx('set-l')} id={`${id}-l`}><Lbl text={label} changed={changed} /></span>
      <div className={cx('set-seg')} role="radiogroup" aria-labelledby={`${id}-l`} aria-describedby={reason !== null ? `${id}-ro` : undefined}>
        {options.map(o => (
          <label key={o.value} className={cx(sameValue(o.value, value) && 'on', locked && 'dis')}>
            <input type="radio" name={id} value={o.value} checked={o.value === value} disabled={locked} onChange={() => { if (o.value !== value) onPick(o.value) }} />
            <span>{o.label}</span>
          </label>
        ))}
      </div>
      <ReadOnly id={`${id}-ro`} reason={reason} />
    </div>
  )
}
