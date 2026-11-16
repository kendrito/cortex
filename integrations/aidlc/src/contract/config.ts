/**
 * Per-repo AIDLC settings (MASTER-PLAN A.8b): the vocabulary, the values the settings layer reads and
 * saves, and the `GET /api/aidlc/config` answer. The settings live in the repo's own
 * `aidlc/aidlc.config.toml`; the host reads them (A10) and writes only the managed keys through the
 * action route (A11). Pure: types, constant lists and value helpers; the validators are in validate.ts.
 *
 *   GET  /api/aidlc/config?session=<id>                     -> RepoConfig
 *   POST /api/aidlc/config { session, nonce, hash, values } -> ActionResult   (values: the whole RepoConfigValues)
 *   POST /api/aidlc/setup  { session, approval, nonce, config? }               (config: the choice held on the setup card)
 */

import { CAPS, GATE_KEYS } from './snapshot.js'
import type { GateKey, GateMode, Iso } from './snapshot.js'

export type ConfigPreset = 'light' | 'balanced' | 'strict'
export const CONFIG_PRESETS: readonly ConfigPreset[] = ['light', 'balanced', 'strict']
/** The preset the values match, or `custom` as soon as any value differs from it. */
export type PresetChoice = ConfigPreset | 'custom'

export type ConfigProfile = 'minimal' | 'standard' | 'full'
export const CONFIG_PROFILES: readonly ConfigProfile[] = ['minimal', 'standard', 'full']
/** Kit profile behind each preset (Light = minimal, Balanced = standard, Strict = full). */
export const PRESET_PROFILE: Readonly<Record<ConfigPreset, ConfigProfile>> = { light: 'minimal', balanced: 'standard', strict: 'full' }

/** `orchestrated` is read (a repo may already use it) but the layer shows it disabled. */
export type ConfigMode = 'governance' | 'assisted' | 'orchestrated'
export const CONFIG_MODES: readonly ConfigMode[] = ['governance', 'assisted', 'orchestrated']
/** `[gates]`: Blocks / Warns / Off (the snapshot's gate mode). */
export type GateLevel = GateMode
export const GATE_LEVELS: readonly GateLevel[] = ['hard', 'soft', 'off']
/** `[artifacts]`, in the kit's own key names. */
export type ArtifactKey = 'hld' | 'lld' | 'adr' | 'runbook' | 'agent_manifest' | 'hotfix' | 'rtm' | 'review'
export const ARTIFACT_KEYS: readonly ArtifactKey[] = ['hld', 'lld', 'adr', 'runbook', 'agent_manifest', 'hotfix', 'rtm', 'review']
export type ArtifactLevel = 'required' | 'optional' | 'off'
export const ARTIFACT_LEVELS: readonly ArtifactLevel[] = ['required', 'optional', 'off']
/** The reviewable gates a person may be asked to sign off (`[review].human_required_gates`). */
export type ReviewGate = 'design' | 'implementation' | 'validation' | 'integration'
export const REVIEW_GATES: readonly ReviewGate[] = ['design', 'implementation', 'validation', 'integration']
/** `[review].design_precondition`: Off / Approved status on design docs / A sign-off record. */
export type DesignPrecondition = 'off' | 'status' | 'record'
export const DESIGN_PRECONDITIONS: readonly DesignPrecondition[] = ['off', 'status', 'record']

/** Dotted names of the managed values (the keys of `differs`, `overridden` and `readOnly`). */
export type ConfigKey =
  | 'profile' | 'mode' | `gates.${GateKey}` | `artifacts.${ArtifactKey}`
  | 'human_required_gates' | 'design_precondition' | 'test_results'
  | 'prompt_log.enabled' | 'prompt_log.versioned' | 'audit_since'
/** Every managed key, in the order of the settings layer sections. */
export const CONFIG_KEYS: readonly ConfigKey[] = [
  'profile', 'mode',
  ...GATE_KEYS.map(key => `gates.${key}` as const),
  ...ARTIFACT_KEYS.map(key => `artifacts.${key}` as const),
  'human_required_gates', 'design_precondition',
  'test_results', 'prompt_log.enabled', 'prompt_log.versioned', 'audit_since',
]

/** Size caps of the settings shapes (validators enforce them; producers clip to them). */
export const CONFIG_CAPS = {
  fixed: 50,                 // read-only { label, value } lines
  label: CAPS.title,         // a fixed line label
  value: CAPS.path,          // a fixed line value (a path or an ID format), the test results path
  reason: CAPS.detail,       // a read-only or unavailable reason, one preset question
  questions: 10,             // preset questions per preset
  kitMessage: 2000,          // the kit status message (producers clip to it)
  token: CAPS.id,            // nonce and file digest
} as const

/** The effective values of the managed keys ("auto" already resolved by the kit). */
export interface RepoConfigValues {
  profile: ConfigProfile
  mode: ConfigMode
  gates: Record<GateKey, GateLevel>
  artifacts: Record<ArtifactKey, ArtifactLevel>
  human_required_gates: ReviewGate[]
  design_precondition: DesignPrecondition
  /** `[paths].test_results`: a path or a glob ('' = none). */
  test_results: string
  /** `[prompt_log]`: `enabled`, and `versioned` ("keep full responses in git"). */
  prompt_log: { enabled: boolean; versioned: boolean }
  /** `[audit].since` as YYYY-MM-DD, or null (unset: both audit completion rules off). */
  audit_since: string | null
}

/** `GET /api/aidlc/config`: what the settings layer shows. */
export interface RepoConfig {
  v: 1
  /** Repo-relative path of the file, `aidlc/aidlc.config.toml`. */
  path: string
  /** False when the repo is not set up yet: `values` are then what setup would write ("Default for new repos"). */
  exists: boolean
  /** The preset the values match, or `custom`. */
  preset: PresetChoice
  /** The preset of `values.profile`, which Custom is measured against: "Reset to <base>" and the "changed" dots. */
  base: ConfigPreset
  /** Keys whose value differs from `base`; non-empty exactly when `preset` is custom. */
  differs: ConfigKey[]
  values: RepoConfigValues
  /** Each preset's values (a preset does not set the "More" values, so each carries the repo's own). */
  presets: Record<ConfigPreset, RepoConfigValues>
  /** Read-only lines (paths, ID formats), shown with "Edit aidlc/aidlc.config.toml to change". */
  fixed: { label: string; value: string }[]
  /** Single-use save token (host memory only); null when the file cannot be saved from here (not set up). */
  nonce: string | null
  /** Digest of the file bytes this read came from (a save over a changed file is refused); null when there is no file. */
  hash: string | null
  as_of: Iso | null
  // Host extras. Optional: an older host leaves them out, and the layer then shows nothing read-only
  // or unavailable and asks no preset question.
  /** Managed keys an `[[overrides]]` entry sets (a save refuses to change them). `readOnly` is the superset to show. */
  overridden?: ConfigKey[]
  /**
   * Every managed key the layer shows read-only, with the reason in plain words as its help text: the
   * `overridden` keys, and `test_results` when the file lists several result files. A save that changes
   * one is refused (`overridden` or `read-only`, same words).
   */
  readOnly?: Partial<Record<ConfigKey, string>>
  /**
   * Presets the kit would refuse for this repo, with the reason (today Strict without a
   * `[[components.list]]`): shown disabled with the reason as help text; a save that picks one is
   * refused (`needs-components`, same words).
   */
  unavailable?: Partial<Record<ConfigPreset, string>>
  /** Extra confirm-step questions a preset adds (an ID format its profile moves), shown with the gate and sign-off questions. */
  presetQuestions?: Partial<Record<ConfigPreset, string[]>>
  /** The kit status answer behind the read: ok, or why it did not run (the file was read anyway). */
  kit?: { ok: boolean; message: string | null }
  /** The Cortex settings a first setup uses ("Default for new repos"). */
  defaults?: { label: string; profile: ConfigProfile; mode: ConfigMode; preset: ConfigPreset }
}

/** The preset of a kit profile (the `base` of a RepoConfig). */
export function presetOfProfile(profile: ConfigProfile): ConfigPreset {
  return CONFIG_PRESETS.find(preset => PRESET_PROFILE[preset] === profile) ?? 'light'
}

/** One managed value, read by its dotted key. */
export type ConfigValue = string | boolean | string[] | null

export function configValueOf(values: RepoConfigValues, key: ConfigKey): ConfigValue {
  switch (key) {
    case 'profile': return values.profile
    case 'mode': return values.mode
    case 'human_required_gates': return values.human_required_gates
    case 'design_precondition': return values.design_precondition
    case 'test_results': return values.test_results
    case 'prompt_log.enabled': return values.prompt_log.enabled
    case 'prompt_log.versioned': return values.prompt_log.versioned
    case 'audit_since': return values.audit_since
    default: return key.startsWith('gates.') ? values.gates[key.slice(6) as GateKey] : values.artifacts[key.slice(10) as ArtifactKey]
  }
}

/** Equal managed values; lists compare item by item in order (the order the file holds them in). */
export function sameConfigValue(a: ConfigValue, b: ConfigValue): boolean {
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, i) => item === b[i])
  return a === b
}

/** The managed keys whose values differ, in section order (`differs` is this against `presets[base]`). */
export function differingKeys(a: RepoConfigValues, b: RepoConfigValues): ConfigKey[] {
  return CONFIG_KEYS.filter(key => !sameConfigValue(configValueOf(a, key), configValueOf(b, key)))
}
