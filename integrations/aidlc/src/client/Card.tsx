/**
 * The AIDLC card on the Plugins page (MASTER-PLAN A.7, A.8): the switch, the new settings, the setup
 * defaults, the kit overrides, and the kit source line ("Bundled kit 0.2.0"). The hidden `devScenarios`
 * setting is never shown. Switches save at once; the other fields save with Save, and a switch never
 * drops a field edit that is not saved yet. The kit line is read when the page opens and after a save,
 * never on a timer; only the newest read may write it.
 *
 * Profile and mode are the "Default for new repos" (A.8b): used when a repo is set up; a repo that has
 * `aidlc/aidlc.config.toml` always uses its own file, changed with the gear in the AIDLC pane.
 */

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactElement } from 'react'
import type { SettingsScope } from './ctx.js'
import { CARD } from './strings.js'
import { CLIENT_CLASS } from './styles.js'
import { apiUrl, getJson, messageOf, ROUTES, type FetchLike } from './wire.js'

const C = CLIENT_CLASS

/** Defaults of A.8 (profile and mode as changed by A.8b; shown when the form has no value yet). */
export const SETTING_DEFAULTS = {
  enabled: true, autoStart: 'auto', autoResume: true, campaignDetect: true, campaignWorkers: 4, kitPath: '', python: 'python', profile: 'minimal', mode: 'assisted', maxRounds: 512,
} as const

type Key = keyof typeof SETTING_DEFAULTS
const NUMBERS: Readonly<Partial<Record<Key, { min: number; max: number; label: string }>>> = {
  campaignWorkers: { min: 1, max: 8, label: CARD.campaignWorkers },
  maxRounds: { min: 1, max: 100_000, label: CARD.maxRounds },
}
/** The choices of each select. A stored value that is not one of them shows its default, as the host uses it. */
const OPTIONS: Readonly<Partial<Record<Key, readonly (readonly [string, string])[]>>> = {
  autoStart: CARD.autoStartOptions, profile: CARD.profileOptions, mode: CARD.modeOptions,
}
const isOption = (k: Key, v: string): boolean => OPTIONS[k]?.some(([o]) => o === v) ?? true

export interface KitInfo { ok: boolean; version: string | null; source: string | null; root: string | null; reason: string | null }

/**
 * The kit route's answer (A10 `runtime.kitCheck`), read leniently (older hosts send fewer fields).
 * `reason` is a contract Reason `{ code, message }` (a plain string is still accepted); `version` may be
 * the kit's `--version` output ("aidlc 0.2.0"), so a leading "aidlc " is dropped for "Bundled kit 0.2.0".
 */
export function readKit(v: unknown): KitInfo {
  const o = typeof v === 'object' && v !== null ? v as Record<string, unknown> : {}
  const s = (x: unknown): string | null => (typeof x === 'string' && x.trim() !== '' ? x.trim() : null)
  const why = (x: unknown): string | null => {
    if (typeof x === 'object' && x !== null) { const r = x as Record<string, unknown>; return s(r.message) ?? s(r.code) }
    return s(x)
  }
  const raw = s(o.version)
  const version = raw === null ? null : s(raw.replace(/^aidlc\s+/i, ''))
  return { ok: o.ok === true, version, source: s(o.source), root: s(o.root), reason: why(o.reason) ?? why(o.error) }
}

const NOOP: SettingsScope = { getSnapshot: () => ({ status: 'unavailable' }), subscribe: () => () => undefined, mutate: async () => false }

/** Check a number field; null when it is valid. */
export function numberProblem(key: Key, text: string): string | null {
  const spec = NUMBERS[key]
  if (spec === undefined) return null
  const n = Number(text.trim())
  return Number.isInteger(n) && n >= spec.min && n <= spec.max ? null : CARD.invalidNumber(spec.label, spec.min, spec.max)
}

export function AidlcCard({ view, scope, fetch: fetchFn }: { view: 'summary' | 'page'; scope: SettingsScope | undefined; fetch: FetchLike }): ReactElement {
  const source = scope ?? NOOP
  const subscribe = useCallback((fn: () => void) => source.subscribe(fn), [source])
  const getSnap = useCallback(() => source.getSnapshot(), [source])
  const snapshot = useSyncExternalStore(subscribe, getSnap, getSnap)
  const value = snapshot.value ?? {}
  const [draft, setDraft] = useState<Partial<Record<Key, string>>>({})
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null)
  const [kit, setKit] = useState<KitInfo | null>(null)
  // reads of the kit route are numbered: only the newest one may write the line, and none after unmount
  const kitSeq = useRef(0)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  const checkKit = useCallback(() => {
    const seq = ++kitSeq.current
    setKit(null)
    const land = (k: KitInfo): void => { if (alive.current && seq === kitSeq.current) setKit(k) }
    getJson(fetchFn, apiUrl(ROUTES.kit)).then(v => { land(readKit(v)) }, (e: unknown) => { land({ ok: false, version: null, source: null, root: null, reason: messageOf(e) }) })
  }, [fetchFn])
  useEffect(() => { if (view === 'page') checkKit() }, [view, checkKit])

  const current = (k: Key): unknown => (value[k] === undefined ? SETTING_DEFAULTS[k] : value[k])
  const enabled = current('enabled') === true
  if (view === 'summary') return <span>{CARD.summary(enabled)}</span>

  const writable = snapshot.status === 'ready' && snapshot.writable !== false
  /**
   * The stored value as the form shows it. For a select, a value that is not one of its options (a legacy
   * `mode: 'orchestrated'`) shows the default the host normalizes it to (A10 settings `oneOf`), so the card
   * never disagrees with what the host uses; it is not written back until a person saves a choice.
   */
  const stored = (k: Key): string => {
    const v = String(current(k) ?? '')
    return isOption(k, v) ? v : String(SETTING_DEFAULTS[k])
  }
  const text = (k: Key): string => {
    const d = draft[k]
    return d !== undefined && isOption(k, d) ? d : stored(k)
  }
  /**
   * Save `ops`. `sent` is the draft text each key had when it was sent (a switch: its value as text). On
   * success a key leaves the draft only while the draft still holds what was saved: a field edited during
   * the save keeps the newer text, and Save stays enabled for it.
   */
  const save = async (ops: { op: 'set'; path: string[]; value: unknown }[], sent?: Partial<Record<Key, string>>): Promise<void> => {
    const sentText = new Map<string, string>(ops.map(o => [o.path[0]!, sent?.[o.path[0] as Key] ?? String(o.value)]))
    setSaving(true); setMessage(null)
    const ok = await source.mutate(ops, snapshot.revision).catch(() => false)
    if (!alive.current) return
    setSaving(false)
    setMessage(ok ? { text: CARD.saved, error: false } : { text: CARD.notSaved, error: true })
    if (!ok) return
    // only what was saved leaves the draft: a switch saved at once keeps every field edit not saved yet,
    // and a key typed again while the save was in flight keeps its newer text
    setDraft(d => {
      const next: Partial<Record<Key, string>> = {}
      for (const k of Object.keys(d) as Key[]) { const v = d[k]; if (v !== undefined && sentText.get(k) !== v) next[k] = v }
      return next
    })
    checkKit()
  }
  const dirtyKeys = (Object.keys(draft) as Key[]).filter(k => draft[k] !== undefined && draft[k] !== stored(k))
  const problems = dirtyKeys.map(k => numberProblem(k, draft[k] ?? '')).filter((p): p is string => p !== null)
  const onSave = (): void => {
    const sent: Partial<Record<Key, string>> = {}
    for (const k of dirtyKeys) { const v = draft[k]; if (v !== undefined) sent[k] = v }
    void save(dirtyKeys.map(k => {
      const raw = (draft[k] ?? '').trim()
      return { op: 'set' as const, path: [k], value: NUMBERS[k] !== undefined ? Number(raw) : raw }
    }), sent)
  }
  const toggle = (k: Key, label: string, hint: string, testid: string): ReactElement => (
    <label className={`${C}__switchrow`}>
      <input type="checkbox" role="switch" checked={current(k) === true} disabled={!writable || saving} data-testid={testid}
        onChange={e => { void save([{ op: 'set', path: [k], value: e.target.checked }]) }} />
      <span><b>{label}</b><br /><span className={`${C}__muted`}>{hint}</span></span>
    </label>
  )
  const field = (k: Key, label: string, hint: string | null, input: 'text' | 'number'): ReactElement => (
    <label className={`${C}__field`}>
      <span>{label}</span>
      <input type={input} value={text(k)} disabled={!writable} spellCheck={false} data-testid={`aidlc-${k}`}
        {...(input === 'number' ? { min: NUMBERS[k]?.min, max: NUMBERS[k]?.max, step: 1 } : {})}
        onChange={e => { const v = e.target.value; setDraft(d => ({ ...d, [k]: v })) }} />
      {hint !== null && <small className={`${C}__muted`}>{hint}</small>}
    </label>
  )
  const select = (k: Key, label: string, hint: string | null): ReactElement => (
    <label className={`${C}__field`}>
      <span>{label}</span>
      <select value={text(k)} disabled={!writable} data-testid={`aidlc-${k}`} onChange={e => { const v = e.target.value; setDraft(d => ({ ...d, [k]: v })) }}>
        {(OPTIONS[k] ?? []).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
      {hint !== null && <small className={`${C}__muted`}>{hint}</small>}
    </label>
  )

  return (
    <div className={`${C}__card`} data-testid="aidlc-card">
      {toggle('enabled', CARD.enabled, CARD.enabledHint, 'aidlc-enabled')}
      {select('autoStart', CARD.autoStart, CARD.autoStartHint)}
      {toggle('autoResume', CARD.autoResume, CARD.autoResumeHint, 'aidlc-autoResume')}
      {toggle('campaignDetect', CARD.campaignDetect, CARD.campaignDetectHint, 'aidlc-campaignDetect')}
      {field('campaignWorkers', CARD.campaignWorkers, CARD.campaignWorkersHint, 'number')}
      {field('maxRounds', CARD.maxRounds, CARD.maxRoundsHint, 'number')}
      <fieldset className={`${C}__group`} data-testid="aidlc-new-repos">
        <legend>{CARD.newRepos}</legend>
        {select('profile', CARD.profile, null)}
        {select('mode', CARD.mode, null)}
        <small className={`${C}__muted`}>{CARD.newReposHint}</small>
      </fieldset>
      {field('kitPath', CARD.kitPath, CARD.kitPathHint, 'text')}
      {field('python', CARD.python, CARD.pythonHint, 'text')}
      <p className={`${C}__muted`} data-testid="aidlc-kit">{kit === null ? CARD.kitChecking : CARD.kitLine(kit)}</p>
      {problems.map(p => <p key={p} className={`${C}__error`} role="alert">{p}</p>)}
      <div className={`${C}__actions`}>
        {message !== null && <span className={message.error ? `${C}__error` : `${C}__muted`} role="status">{message.text}</span>}
        <button type="button" className={`${C}__btn`} disabled={dirtyKeys.length === 0 || problems.length > 0 || saving || !writable} onClick={onSave}>
          {saving ? CARD.saving : CARD.save}
        </button>
      </div>
    </div>
  )
}
