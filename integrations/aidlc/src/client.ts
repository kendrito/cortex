/**
 * Browser half of the AIDLC integration:
 *
 * - an "AIDLC" chip in the composer's left controls, shown only while the plugin is switched
 *   on and the session is still blank; it turns the session's lifecycle on or off;
 * - the first time it is turned on in a workspace without AIDLC, a popover lists what the
 *   kit's install would write (its own dry run) and installs only after Apply;
 * - a read-only "AIDLC" badge in the session header once an AIDLC session has started;
 * - the AIDLC card on the Plugins page: the on/off switch and the kit settings.
 */
import { createElement as h, useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { AidlcView, InitPlan } from './view.js'
import { readView } from './view.js'

export const name = '@cortex/aidlc'
export const inject = ['slots', 'remote', 'remote.commands', 'configForms']

const NS = 'aidlc'
const API = '/api/aidlc'
const CLASS = 'cortex-aidlc'
const TOOLTIP = 'Run this session under the AIDLC lifecycle'

/** The settings form the Host serves for this plugin's namespace. */
export interface SettingsScope {
  getSnapshot(): { status: string; value?: Record<string, unknown> | undefined; writable?: boolean; revision?: number | undefined }
  subscribe(listener: () => void): () => void
  mutate(ops: { op: 'set'; path: string[]; value: unknown }[], revision?: number): Promise<boolean>
}

export interface ChipFace {
  scope: SettingsScope | undefined
  execute(sessionId: string, line: string): Promise<string | null>
}

interface SessionSlotProps {
  sessionId: string
  useProjection(key: string): unknown
  useSessions<T>(select: (state: { byId: Record<string, { blank?: boolean } | undefined> }) => T): T
}

const EMPTY_SNAPSHOT = { status: 'unavailable' as string, value: undefined }
const NOOP_SCOPE: SettingsScope = { getSnapshot: () => EMPTY_SNAPSHOT, subscribe: () => () => undefined, mutate: async () => false }

function useSettings(scope: SettingsScope | undefined): Record<string, unknown> | undefined {
  const source = scope ?? NOOP_SCOPE
  return useSyncExternalStore(source.subscribe.bind(source), () => source.getSnapshot()).value
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(API + path, { credentials: 'same-origin', redirect: 'error', ...init })
  const body = await response.json().catch(() => ({ ok: false, error: `HTTP ${response.status}` })) as { ok?: boolean; error?: string }
  if (!response.ok || body.ok === false) throw new Error(body.error ?? `HTTP ${response.status}`)
  return body as T
}

interface PlanBody { installed: boolean; workspace: string; profile?: string; mode?: string; plan?: InitPlan; extras?: string[] }

// ---------------------------------------------------------------------------
// Composer chip and consent popover
// ---------------------------------------------------------------------------

export function AidlcChip(props: SessionSlotProps & ChipFace): ReactNode {
  const { sessionId, useProjection, useSessions, scope, execute } = props
  const settings = useSettings(scope)
  const state: AidlcView = readView(useProjection('aidlc'))
  const blank = useSessions(s => s.byId[sessionId]?.blank)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [consent, setConsent] = useState<{ loading: boolean; body?: PlanBody; error?: string } | null>(null)
  const chipRef = useRef<HTMLButtonElement>(null)
  /** Bumped by Cancel and a session switch, so a plan check that answers late is ignored. */
  const planRequest = useRef(0)

  useEffect(() => { planRequest.current++; setConsent(null); setError(null) }, [sessionId])
  const enabled = settings?.enabled === true
  if (!enabled || blank !== true || state.started) return null

  const run = async (line: string): Promise<void> => {
    setBusy(true); setError(null)
    try { setError(await execute(sessionId, line)) }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { setBusy(false) }
  }

  const onClick = (): void => {
    if (busy) return
    if (state.active) { void run('/aidlc off'); return }
    // First activation: ask what an install would write, and only then turn it on.
    setConsent({ loading: true }); setError(null)
    const ticket = ++planRequest.current
    api<PlanBody>(`/plan?session=${encodeURIComponent(sessionId)}`).then((body) => {
      if (ticket !== planRequest.current) return
      if (body.installed) { setConsent(null); void run('/aidlc on'); return }
      setConsent({ loading: false, body })
    }, (reason: unknown) => {
      if (ticket === planRequest.current) setConsent({ loading: false, error: reason instanceof Error ? reason.message : String(reason) })
    })
  }

  const apply = async (): Promise<void> => {
    setBusy(true)
    try {
      await api('/init', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session: sessionId, confirm: 'install' }) })
      setConsent(null)
      setError(await execute(sessionId, '/aidlc on'))
    } catch (reason) {
      setConsent(current => ({ loading: false, ...current?.body ? { body: current.body } : {}, error: reason instanceof Error ? reason.message : String(reason) }))
    } finally { setBusy(false) }
  }

  return h('span', { className: `${CLASS}__wrap` },
    h('button', {
      ref: chipRef, type: 'button', className: `${CLASS}__chip`, 'data-active': state.active, 'data-testid': 'aidlc-chip',
      'aria-pressed': state.active, title: TOOLTIP, 'aria-label': TOOLTIP, disabled: busy, onClick,
    }, h('span', { className: `${CLASS}__dot`, 'aria-hidden': true }), 'AIDLC'),
    error !== null && h('span', { className: `${CLASS}__error`, role: 'status', title: error }, error),
    consent !== null && h(ConsentPopover, {
      anchor: chipRef.current, consent, busy,
      onCancel: () => { planRequest.current++; setConsent(null) },
      onApply: () => { void apply() },
    }),
  )
}

function ConsentPopover({ anchor, consent, busy, onCancel, onApply }: {
  anchor: HTMLElement | null
  consent: { loading: boolean; body?: PlanBody; error?: string }
  busy: boolean
  onCancel: () => void
  onApply: () => void
}): ReactNode {
  const [place, setPlace] = useState<{ left: number; bottom: number } | null>(null)
  const [showAll, setShowAll] = useState(false)
  const place_ = useCallback(() => {
    if (anchor === null) return
    const rect = anchor.getBoundingClientRect()
    const width = Math.min(440, window.innerWidth - 32)
    setPlace({ left: Math.max(16, Math.min(rect.left, window.innerWidth - width - 16)), bottom: window.innerHeight - rect.top + 8 })
  }, [anchor])
  useEffect(() => {
    place_()
    window.addEventListener('resize', place_)
    const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape') onCancel() }
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('resize', place_); window.removeEventListener('keydown', onKey) }
  }, [place_, onCancel])

  const body = consent.body
  const plan = body?.plan
  const total = plan?.files.length ?? 0
  return h('div', {
    className: `${CLASS}__popover`, role: 'dialog', 'aria-label': 'Install AIDLC in this workspace', 'data-testid': 'aidlc-consent',
    style: place === null ? { visibility: 'hidden' } : { left: `${place.left}px`, bottom: `${place.bottom}px` },
  },
    h('h3', { className: `${CLASS}__title` }, 'Install AIDLC in this workspace?'),
    consent.loading && h('p', { className: `${CLASS}__muted` }, 'Checking what the AIDLC kit would write…'),
    body !== undefined && h('p', { className: `${CLASS}__muted` },
      'AIDLC is not set up in ', h('code', null, body.workspace), ' yet. Turning it on first runs the kit\'s install with profile ',
      h('b', null, body.profile ?? 'minimal'), ' and mode ', h('b', null, body.mode ?? 'governance'), '. Nothing is written until you apply.'),
    plan !== undefined && h('div', { className: `${CLASS}__plan` },
      h('div', { className: `${CLASS}__planhead` },
        h('span', null, `${total} files to ${Object.keys(plan.counts).join(' / ') || 'create'}`),
        h('button', { type: 'button', className: `${CLASS}__link`, onClick: () => setShowAll(v => !v) }, showAll ? 'Show folders' : 'Show every file')),
      h('ul', { className: `${CLASS}__list` }, showAll
        ? plan.files.map(file => h('li', { key: file.path }, h('span', { className: `${CLASS}__act` }, file.action), h('code', null, file.path)))
        : plan.groups.map(group => h('li', { key: group.dir }, h('code', null, group.dir), h('span', { className: `${CLASS}__count` }, String(group.count))))),
    ),
    body?.extras !== undefined && h('p', { className: `${CLASS}__muted` }, `Install also writes ${body.extras.join(', ')}.`),
    consent.error !== undefined && h('p', { className: `${CLASS}__error`, role: 'alert' }, consent.error),
    h('div', { className: `${CLASS}__actions` },
      h('button', { type: 'button', className: `${CLASS}__btn`, onClick: onCancel, disabled: busy }, 'Cancel'),
      h('button', {
        type: 'button', className: `${CLASS}__btn ${CLASS}__btn--primary`, onClick: onApply,
        disabled: busy || plan === undefined, 'data-testid': 'aidlc-apply',
      }, busy ? 'Installing…' : 'Apply and turn on'),
    ),
  )
}

// ---------------------------------------------------------------------------
// Session header badge
// ---------------------------------------------------------------------------

export function AidlcBadge({ sessionId, useProjection, useSessions }: SessionSlotProps): ReactNode {
  const state = readView(useProjection('aidlc'))
  const blank = useSessions(s => s.byId[sessionId]?.blank)
  const [warning, setWarning] = useState<string | undefined>()
  const visible = state.active && (state.started || blank === false)
  useEffect(() => {
    if (!visible) return undefined
    let alive = true
    const poll = (): void => {
      api<{ warning?: string }>(`/state?session=${encodeURIComponent(sessionId)}`)
        .then(body => { if (alive) setWarning(body.warning) }, () => undefined)
    }
    poll()
    const timer = setInterval(poll, 15_000)
    return () => { alive = false; clearInterval(timer) }
  }, [visible, sessionId])
  if (!visible) return null
  return h('span', {
    className: `${CLASS}__badge`, 'data-warning': warning !== undefined, 'data-testid': 'aidlc-badge',
    title: warning === undefined ? 'This session runs under the AIDLC lifecycle' : `AIDLC: ${warning}`,
  }, 'AIDLC', warning !== undefined && h('span', { 'aria-hidden': true }, ' !'))
}

// ---------------------------------------------------------------------------
// Plugins page card
// ---------------------------------------------------------------------------

const FIELDS: { key: 'kitPath' | 'python'; label: string; hint: string }[] = [
  { key: 'kitPath', label: 'Kit folder', hint: 'Absolute path of an installed AIDLC kit (the folder that holds aidlc/cli). Empty uses the AIDLC_KIT environment variable.' },
  { key: 'python', label: 'Python', hint: 'Python 3.11 or newer used to run the kit.' },
]

export function AidlcCard({ view, scope }: { view: 'summary' | 'page'; scope: SettingsScope | undefined }): ReactNode {
  const source = scope ?? NOOP_SCOPE
  const snapshot = useSyncExternalStore(source.subscribe.bind(source), () => source.getSnapshot())
  const value = snapshot.value ?? {}
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [kit, setKit] = useState<{ ok: boolean; version?: string; reason?: string; root?: string } | null>(null)

  const checkKit = useCallback(() => {
    setKit(null)
    api<{ ok: boolean; version?: string; reason?: string; root?: string }>('/kit').then(setKit, (reason: unknown) => setKit({ ok: false, reason: String(reason) }))
  }, [])
  useEffect(() => { if (view === 'page') checkKit() }, [view, checkKit])

  const enabled = value.enabled === true
  if (view === 'summary') return h('span', null, `Run chosen sessions under the AIDLC lifecycle. ${enabled ? 'On.' : 'Off.'}`)

  const field = (key: string): string => draft[key] ?? String(value[key] ?? '')
  const save = async (ops: { op: 'set'; path: string[]; value: unknown }[]): Promise<void> => {
    setSaving(true); setMessage(null)
    const ok = await source.mutate(ops, snapshot.revision).catch(() => false)
    setSaving(false)
    setMessage(ok ? 'Saved.' : 'Could not save; reload the page and try again.')
    if (ok) { setDraft({}); checkKit() }
  }
  const dirty = Object.keys(draft).some(key => draft[key] !== String(value[key] ?? ''))
  const writable = snapshot.status === 'ready' && snapshot.writable !== false

  return h('div', { className: `${CLASS}__card`, 'data-testid': 'aidlc-card' },
    h('label', { className: `${CLASS}__switchrow` },
      h('input', {
        type: 'checkbox', role: 'switch', checked: enabled, disabled: !writable || saving, 'data-testid': 'aidlc-enabled',
        onChange: (event: { target: { checked: boolean } }) => { void save([{ op: 'set', path: ['enabled'], value: event.target.checked }]) },
      }),
      h('span', null, h('b', null, 'Enable AIDLC'), h('br'),
        h('span', { className: `${CLASS}__muted` }, 'Adds an AIDLC toggle to the composer of new sessions. A session you switch on follows the AIDLC lifecycle of the workspace: lifecycle guidance, status tools, prompt logging and the kit\'s approval guards.')),
    ),
    ...FIELDS.map(item => h('label', { key: item.key, className: `${CLASS}__field` },
      h('span', null, item.label),
      h('input', { type: 'text', value: field(item.key), disabled: !writable, spellCheck: false, onChange: (event: { target: { value: string } }) => setDraft(d => ({ ...d, [item.key]: event.target.value })) }),
      h('small', { className: `${CLASS}__muted` }, item.hint))),
    h('label', { className: `${CLASS}__field` }, h('span', null, 'Profile for a first install'),
      h('select', { value: field('profile') || 'minimal', disabled: !writable, onChange: (event: { target: { value: string } }) => setDraft(d => ({ ...d, profile: event.target.value })) },
        ...['minimal', 'standard', 'full'].map(option => h('option', { key: option, value: option }, option)))),
    h('label', { className: `${CLASS}__field` }, h('span', null, 'Adoption mode for a first install'),
      h('select', { value: field('mode') || 'governance', disabled: !writable, onChange: (event: { target: { value: string } }) => setDraft(d => ({ ...d, mode: event.target.value })) },
        ...['governance', 'assisted', 'orchestrated'].map(option => h('option', { key: option, value: option }, option)))),
    h('p', { className: `${CLASS}__muted`, 'data-testid': 'aidlc-kit' },
      kit === null ? 'Checking the kit…' : kit.ok ? `Kit found: ${kit.version ?? ''} at ${kit.root ?? ''}` : `Kit not usable: ${kit.reason ?? 'unknown'}`),
    h('div', { className: `${CLASS}__actions` },
      message !== null && h('span', { className: `${CLASS}__muted` }, message),
      h('button', {
        type: 'button', className: `${CLASS}__btn ${CLASS}__btn--primary`, disabled: !dirty || saving || !writable,
        onClick: () => { void save(Object.entries(draft).map(([key, text]) => ({ op: 'set' as const, path: [key], value: text.trim() }))) },
      }, saving ? 'Saving…' : 'Save'),
    ),
  )
}

// ---------------------------------------------------------------------------
// Styles and registration
// ---------------------------------------------------------------------------

const STYLES = `
.${CLASS}__wrap { display: inline-flex; align-items: center; gap: 6px; }
.${CLASS}__chip {
  display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 9px; border-radius: var(--dsw-radius-sm, 6px);
  border: 1px solid var(--dsw-alias-border-secondary, rgba(127,127,127,.35)); background: transparent;
  color: var(--dsw-alias-label-secondary, inherit); font-size: 13px; font-weight: 500; line-height: 20px; cursor: pointer;
}
.${CLASS}__chip:hover:not(:disabled) { background: var(--dsw-alias-fill-tsp-secondary, rgba(127,127,127,.12)); }
.${CLASS}__chip[data-active="true"] {
  border-color: transparent; background: var(--dsw-alias-state-business-tertiary, rgba(64,128,255,.14));
  color: var(--dsw-alias-state-business-primary, #3a6df0);
}
.${CLASS}__chip:disabled { opacity: .6; cursor: default; }
.${CLASS}__chip:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, #3a6df0); outline-offset: 2px; }
.${CLASS}__dot { width: 7px; height: 7px; border-radius: 50%; border: 1.5px solid currentColor; box-sizing: border-box; }
.${CLASS}__chip[data-active="true"] .${CLASS}__dot { background: currentColor; }
.${CLASS}__error { color: var(--dsw-alias-state-error-primary, #d33); font-size: 12px; max-width: 280px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.${CLASS}__popover {
  position: fixed; z-index: 1000; box-sizing: border-box; width: min(440px, calc(100vw - 32px)); max-height: min(70vh, 560px); overflow: auto;
  padding: 14px 16px; border-radius: 10px; border: 1px solid var(--dsw-alias-border-secondary, rgba(127,127,127,.3));
  background: var(--dsw-alias-bg-elevated, var(--dsw-alias-bg-primary, #fff)); color: var(--dsw-alias-label-primary, inherit);
  box-shadow: 0 10px 30px rgba(0,0,0,.18); font-size: 13px; line-height: 1.45;
}
.${CLASS}__title { margin: 0 0 6px; font-size: 14px; font-weight: 600; }
.${CLASS}__muted { margin: 6px 0; color: var(--dsw-alias-label-secondary, #666); font-size: 12px; }
.${CLASS}__muted code, .${CLASS}__list code { font-size: 11.5px; word-break: break-all; }
.${CLASS}__plan { margin: 8px 0; border: 1px solid var(--dsw-alias-border-secondary, rgba(127,127,127,.25)); border-radius: 8px; }
.${CLASS}__planhead { display: flex; justify-content: space-between; align-items: center; padding: 6px 10px; font-weight: 500; border-bottom: 1px solid var(--dsw-alias-border-secondary, rgba(127,127,127,.2)); }
.${CLASS}__list { list-style: none; margin: 0; padding: 4px 10px; max-height: 190px; overflow: auto; }
.${CLASS}__list li { display: flex; gap: 8px; justify-content: space-between; padding: 2px 0; }
.${CLASS}__act { color: var(--dsw-alias-state-success-primary, #2a8a4a); font-size: 11px; min-width: 44px; }
.${CLASS}__count { color: var(--dsw-alias-label-tertiary, #888); }
.${CLASS}__link { border: none; background: none; padding: 0; color: var(--dsw-alias-state-business-primary, #3a6df0); cursor: pointer; font-size: 12px; }
.${CLASS}__actions { display: flex; justify-content: flex-end; align-items: center; gap: 8px; margin-top: 10px; }
.${CLASS}__btn {
  height: 30px; padding: 0 12px; border-radius: 6px; font-size: 13px; cursor: pointer;
  border: 1px solid var(--dsw-alias-border-secondary, rgba(127,127,127,.35)); background: transparent; color: inherit;
}
.${CLASS}__btn--primary { border-color: transparent; background: var(--dsw-alias-state-business-primary, #3a6df0); color: #fff; }
.${CLASS}__btn:disabled { opacity: .55; cursor: default; }
.${CLASS}__badge {
  display: inline-flex; align-items: center; height: 22px; padding: 0 7px; border-radius: var(--dsw-radius-xs, 4px); font-size: 12px; font-weight: 600;
  background: var(--dsw-alias-state-business-tertiary, rgba(64,128,255,.14)); color: var(--dsw-alias-state-business-primary, #3a6df0); white-space: nowrap;
}
.${CLASS}__badge[data-warning="true"] { background: var(--dsw-alias-state-warn-tertiary, rgba(230,160,0,.16)); color: var(--dsw-alias-state-warn-primary, #b77b00); }
.${CLASS}__card { display: flex; flex-direction: column; gap: 14px; max-width: 640px; font-size: 13px; }
.${CLASS}__switchrow { display: flex; gap: 10px; align-items: flex-start; }
.${CLASS}__switchrow input { margin-top: 3px; width: 16px; height: 16px; }
.${CLASS}__field { display: flex; flex-direction: column; gap: 4px; }
.${CLASS}__field input, .${CLASS}__field select {
  height: 30px; padding: 0 8px; border-radius: 6px; border: 1px solid var(--dsw-alias-border-secondary, rgba(127,127,127,.35));
  background: transparent; color: inherit; font: inherit;
}
`

function ensureStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(`${CLASS}-styles`)) return
  const style = document.createElement('style')
  style.id = `${CLASS}-styles`
  style.textContent = STYLES
  document.head.appendChild(style)
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export function apply(ctx: any): void {
  ensureStyles()
  const scope = (): SettingsScope | undefined => {
    try { return ctx.configForms?.get(NS) as SettingsScope | undefined } catch { return undefined }
  }
  const execute = async (sessionId: string, line: string): Promise<string | null> => {
    const result = await ctx.remote.commands.execute(sessionId, line, [])
    if (!result.ok) return `${result.error?.message ?? 'failed'}${result.error?.code ? ` (${result.error.code})` : ''}`
    if (result.value === undefined) return `unknown command: ${line}`
    const outcome = result.value.result ?? result.value
    return outcome?.kind === 'error' ? String(outcome.text ?? 'failed') : null
  }
  ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
    name: 'conversation.input.left', id: 'aidlc', order: 10,
    inject: (): ChipFace => ({ scope: scope(), execute }),
  }, AidlcChip))
  ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
    name: 'conversation.session.header.actions', id: 'aidlc', order: -5,
  }, AidlcBadge))
  ctx.slots.inject('plugins.item', () => ctx.slots.register({
    name: 'plugins.item', id: NS, order: 40, label: () => 'AIDLC',
    inject: () => ({ scope: scope() }),
  }, AidlcCard))
}
