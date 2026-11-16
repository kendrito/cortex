/**
 * The mockup's URL parameters (its `boot()`), parsed the same way: `scn`, `at`, `mode`, `theme`, `speed`,
 * `rm`, `view`, `tasks`, `open`, `crowd`, `units`, `noroute`, `pw`, `sel`. The names MASTER-PLAN C.4
 * uses are accepted as aliases (`scenario` and `state` for `scn`, `step` for `at`), and so is the
 * in-app switch `aidlcScenario`. Clamps and defaults are the mockup's.
 * Dev extras (not in the mockup): `unverified=1` shows the campaign block per-pair "full loop not live-verified"
 * label of MASTER-PLAN B.6; `endurance=1` is the D.1 long-run probe mode: it lifts the mockup's clamps on
 * `speed` (0.5 to 4 becomes 0.5 to 120) and `crowd` (0 to 40 becomes 0 to 500) so the "4 hours at speed 60,
 * 400 agents, 2,000 events" run can be driven (`cortex-next/parity/endurance.cjs`), and on the general
 * scenario the source plays the endurance tail on the same run instead of the demo loop (`source.ts`,
 * `scripts.ts enduranceTick`). Every default stays the mockup's (speed 1, crowd 0).
 * Per-repo settings (MASTER-PLAN A.8b, no mockup counterpart): `cfg=light|balanced|strict|custom` sets the
 * scripted repo's saved settings (`config.ts`; the snapshot's gates follow them), `layer=settings` opens the
 * settings layer on load, and the `settings` scenario (`scn=settings`) is the finished run with the Custom
 * settings and the layer open (`cfg` and `layer` may still be given to change it).
 * Tool permission request (requests/A11.md item 46, no mockup counterpart): the scenario name `permission`
 * (`scn=permission`, the only way in; no separate flag, so the rig's scenario keys cover it) is the question state with
 * the open question replaced by a tool permission request of the developer on Task 44, carded by the host's own
 * `permissionCard` (DEVIATIONS.md row 97).
 */

import { isDevConfigName } from './config.js'
import type { DevConfigName } from './config.js'
import { clamp } from './mock.js'
import { isScenario } from './player.js'
import type { ScenarioName } from './player.js'

export interface DevParams {
  scenario: ScenarioName
  /** Fast-forward to this step on load, holding at an approval that lands on it (0: play from the start). */
  at: number
  mode: 'docked' | 'full'
  theme: 'auto' | 'light' | 'dark'
  speed: number
  reducedMotion: boolean
  view: 'map' | 'timeline' | null
  tasks: number
  /** Lane to open: 't:<task id>' or 'm:<module id>'. */
  open: string | null
  crowd: number
  units: number
  noRoute: boolean
  /** Docked pane width in px (review probes), null for the default 420. */
  paneWidth: number | null
  /** Selection to open on load ('task:43', 'agent:d2', 'unit:12', ...). */
  sel: string | null
  unverified: boolean
  /** D.1 endurance probe: the speed and crowd clamps are lifted to `ENDURANCE_LIMITS`; general plays the endurance tail instead of the loop. */
  endurance: boolean
  /** Saved repo settings of the scripted repo (`config.ts`); null: the scripted runs' own (the mockup's gates). */
  cfg: DevConfigName | null
  /** A layer to open on load: the per-repo settings layer (the pane reads it as `dev.ui.layer`). */
  layer: 'settings' | null
  /** The question state shows a tool permission request instead of the orchestrator's question (dev only). */
  permission: boolean
}

/** The scenario name that boots the settings layer: the finished run, Custom settings, layer open. */
const SETTINGS_SCENARIO = 'settings'
/** The scenario name that boots the question state with a tool permission request (requests/A11.md item 46). */
export const PERMISSION_SCENARIO = 'permission'

/** The mockup's clamps (its `boot()`). */
export const PARAM_LIMITS = { speed: [0.5, 4], crowd: [0, 40] } as const
/** The clamps with `endurance=1` (dev only; the D.1 memory run is speed 60 with 400 agents). */
export const ENDURANCE_LIMITS = { speed: [0.5, 120], crowd: [0, 500] } as const

const ALIASES: Readonly<Record<string, ScenarioName>> = { 'not-set-up': 'notinit', 'notsetup': 'notinit', 'kit-problem': 'kit', 'done': 'finished', 'run': 'general' }

/** Parses a query string (with or without "?") or URLSearchParams. `viewportWidth` under 768 forces full screen, as the host does. */
export function parseParams(search: string | URLSearchParams, viewportWidth = Infinity): DevParams {
  const q = typeof search === 'string' ? new URLSearchParams(search.startsWith('?') ? search.slice(1) : search) : search
  const get = (...names: string[]): string | null => { for (const n of names) { const v = q.get(n); if (v !== null && v !== '') return v } return null }
  const rawScn = get('scn', 'scenario', 'state', 'aidlcScenario')
  const settings = rawScn === SETTINGS_SCENARIO
  const permission = rawScn === PERMISSION_SCENARIO
  const scn = rawScn === null ? 'general' : settings ? 'finished' : permission ? 'question' : isScenario(rawScn) ? rawScn : ALIASES[rawScn] ?? 'general'
  const cfg = get('cfg'); const layer = get('layer')
  const num = (v: string | null, fallback: number): number => { const n = Number(v); return v === null ? fallback : (n || fallback) }
  const theme = get('theme'); const open = get('open'); const at = Number(get('at', 'step'))
  const pw = get('pw')
  const endurance = get('endurance') !== null
  const lim = endurance ? ENDURANCE_LIMITS : PARAM_LIMITS
  return {
    scenario: scn,
    at: Number.isFinite(at) && at > 0 ? Math.floor(at) : 0,
    mode: viewportWidth < 768 ? 'full' : get('mode') === 'full' ? 'full' : 'docked',
    theme: theme === 'light' || theme === 'dark' ? theme : 'auto',
    speed: get('speed') === null ? 1 : clamp(num(get('speed'), 1), lim.speed[0], lim.speed[1]),
    reducedMotion: get('rm') !== null,
    view: get('view') === null ? null : get('view') === 'timeline' ? 'timeline' : 'map',
    tasks: get('tasks') === null ? 6 : clamp(num(get('tasks'), 6), 6, 14),
    open: open === null ? null : (/^\d+$/u.test(open) ? 't:' : 'm:') + open,
    crowd: get('crowd') === null ? 0 : clamp(num(get('crowd'), 0), lim.crowd[0], lim.crowd[1]),
    units: get('units') === null ? 0 : clamp(num(get('units'), 0), 0, 5000),
    noRoute: get('noroute') !== null,
    paneWidth: pw === null ? null : clamp(num(pw, 420), 300, 900),
    sel: get('sel'),
    unverified: get('unverified') !== null,
    endurance,
    cfg: cfg !== null && isDevConfigName(cfg) ? cfg : settings ? 'custom' : null,
    layer: layer === 'settings' || (layer === null && settings) ? 'settings' : null,
    permission,
  }
}

/** The query string for a parameter set (only what differs from the defaults), for probes and pictures. */
export function formatParams(p: Partial<DevParams>): string {
  const q = new URLSearchParams()
  if (p.permission === true) q.set('scn', PERMISSION_SCENARIO)
  else if (p.scenario !== undefined && p.scenario !== 'general') q.set('scn', p.scenario)
  if (p.at !== undefined && p.at > 0) q.set('at', String(p.at))
  if (p.mode === 'full') q.set('mode', 'full')
  if (p.theme !== undefined && p.theme !== 'auto') q.set('theme', p.theme)
  if (p.speed !== undefined && p.speed !== 1) q.set('speed', String(p.speed))
  if (p.reducedMotion === true) q.set('rm', '1')
  if (p.view !== undefined && p.view !== null) q.set('view', p.view)
  if (p.tasks !== undefined && p.tasks !== 6) q.set('tasks', String(p.tasks))
  if (p.open !== undefined && p.open !== null) q.set('open', p.open.replace(/^[tm]:/u, ''))
  if (p.crowd !== undefined && p.crowd > 0) q.set('crowd', String(p.crowd))
  if (p.units !== undefined && p.units > 0) q.set('units', String(p.units))
  if (p.noRoute === true) q.set('noroute', '1')
  if (p.paneWidth !== undefined && p.paneWidth !== null) q.set('pw', String(p.paneWidth))
  if (p.sel !== undefined && p.sel !== null) q.set('sel', p.sel)
  if (p.unverified === true) q.set('unverified', '1')
  if (p.endurance === true) q.set('endurance', '1')
  if (p.cfg !== undefined && p.cfg !== null) q.set('cfg', p.cfg)
  if (p.layer !== undefined && p.layer !== null) q.set('layer', p.layer)
  return q.toString()
}
