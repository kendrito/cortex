/**
 * Per-repo AIDLC settings (MASTER-PLAN A.8b; package A10). The repo's own `aidlc/aidlc.config.toml`
 * is the one place they live: every session on that workspace reads the same file, so a choice
 * carries over by itself. This module
 *   - reads the effective values (the file resolved the way the kit resolves it, `auto` and
 *     `[[overrides]]` included, with the gate states of the kit's `status --format json` on top),
 *   - matches them to a preset (Light = minimal, Balanced = standard, Strict = full, else custom)
 *     and lists the keys that differ from it (`GET /api/aidlc/config` answers the `RepoConfig` the
 *     client reads, src/client/config.ts),
 *   - writes only the managed keys with a comment-preserving edit (every other line, comment and
 *     value of the file stays byte for byte), a profile change through the kit's own
 *     `migrate --to`, a mode change through the kit's `init --mode` + `upgrade --apply`,
 *   - gives the file back its own line ends and byte order mark after a kit step rewrote it,
 *     applies "Keep full responses in git" to .gitignore as the kit's init does, refuses Strict
 *     before any kit call when the repo lists no components (the kit would refuse it),
 *   - validates with the kit's `resolve --check` and `status`, and puts the previous bytes back on
 *     any kit error.
 * The save is reached only from A11's action route (a person's click, single-use nonce, origin
 * check); no model tool calls it. Pure except `nodeConfigFs` and the I/O of `loadRepoConfig` and
 * `saveRepoConfig` through the injected deps.
 */

import { createHash, randomBytes } from 'node:crypto'
import type { Stats } from 'node:fs'
import { lstat, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { CONFIG_CAPS, GATE_KEYS, gateLabel } from '../contract/index.js'
import type { GateKey, GateMode, Iso, SetupPlan } from '../contract/index.js'
import { parseInitPreview } from '../kit/index.js'
import type { KitCall, KitOutcome, KitProfile, RunOptions } from '../kit/index.js'
import { MODE_NAME, PRESET_NAME, SETTINGS } from '../pane/model/copy.js'
import { clip, CONFIG_PATH, neutralize, parseToml, PROFILE_GATES, PROFILE_REQ, readStatus, tomlGet } from '../snapshot/index.js'
import type { TomlTable, TomlValue } from '../snapshot/index.js'
import type { AidlcHost } from './internal.js'
import type { Settings } from './settings.js'
import { DEFAULT_FOR_NEW_REPOS } from './settings.js'

// ---- vocabulary (the names of src/client/config.ts, which the contract takes word for word) ----

export type RepoProfile = KitProfile | 'maintainer'
export type RepoMode = 'governance' | 'assisted' | 'orchestrated'
export type ArtifactKey = 'hld' | 'lld' | 'adr' | 'runbook' | 'agent_manifest' | 'hotfix' | 'rtm' | 'review'
export type ArtifactLevel = 'required' | 'optional' | 'off'
export type ReviewGate = 'design' | 'implementation' | 'validation' | 'integration'
export type DesignPrecondition = 'off' | 'status' | 'record'
export type ConfigPreset = 'light' | 'balanced' | 'strict'
export type PresetChoice = ConfigPreset | 'custom'

export const ARTIFACT_KEYS: readonly ArtifactKey[] = ['hld', 'lld', 'adr', 'runbook', 'agent_manifest', 'hotfix', 'rtm', 'review']
export const REVIEW_GATES: readonly ReviewGate[] = ['design', 'implementation', 'validation', 'integration']
export const DESIGN_PRECONDITIONS: readonly DesignPrecondition[] = ['off', 'status', 'record']
export const CONFIG_PRESETS: readonly ConfigPreset[] = ['light', 'balanced', 'strict']
const KIT_PROFILES: readonly KitProfile[] = ['minimal', 'standard', 'full']
const REPO_PROFILES: readonly RepoProfile[] = ['minimal', 'standard', 'full', 'maintainer']
const MODES: readonly RepoMode[] = ['governance', 'assisted', 'orchestrated']
export const CONFIG_FILE = CONFIG_PATH
/** Where the kit records what an install wrote (put back with the config when a mode change fails). */
export const INSTALL_MANIFEST = 'aidlc/.aidlc-install.json'

/** Each preset is a kit profile with mode `assisted` (the agent team stays on). */
export const PRESET_PROFILE: Readonly<Record<ConfigPreset, KitProfile>> = { light: 'minimal', balanced: 'standard', strict: 'full' }
/** The pane's own names (src/pane/model/copy.ts): one copy of the words. */
export const PRESET_LABELS: Readonly<Record<ConfigPreset, string>> = { light: PRESET_NAME.minimal, balanced: PRESET_NAME.standard, strict: PRESET_NAME.full }
export const PRESET_MODE: RepoMode = 'assisted'

export function presetOfProfile(profile: KitProfile): ConfigPreset {
  return CONFIG_PRESETS.find(preset => PRESET_PROFILE[preset] === profile)!
}

/** Profile defaults of the managed keys (kit/aidlc/cli/profiles.py is the source; mirrored here). */
const PROFILE_ARTIFACTS: Readonly<Record<RepoProfile, Readonly<Record<ArtifactKey, ArtifactLevel>>>> = {
  minimal: { hld: 'optional', lld: 'optional', adr: 'optional', runbook: 'optional', agent_manifest: 'off', hotfix: 'off', rtm: 'off', review: 'off' },
  standard: { hld: 'required', lld: 'required', adr: 'required', runbook: 'optional', agent_manifest: 'optional', hotfix: 'optional', rtm: 'required', review: 'optional' },
  full: { hld: 'required', lld: 'required', adr: 'required', runbook: 'required', agent_manifest: 'required', hotfix: 'required', rtm: 'required', review: 'required' },
  maintainer: { hld: 'required', lld: 'optional', adr: 'required', runbook: 'optional', agent_manifest: 'optional', hotfix: 'optional', rtm: 'required', review: 'required' },
}
const PROFILE_HUMAN: Readonly<Record<RepoProfile, readonly ReviewGate[]>> = { minimal: [], standard: [], full: ['design'], maintainer: [] }
const PROFILE_DESIGN: Readonly<Record<RepoProfile, DesignPrecondition>> = { minimal: 'off', standard: 'status', full: 'record', maintainer: 'record' }
const PROFILE_TEST_ID: Readonly<Record<RepoProfile, string>> = {
  minimal: 'TEST-\\d{4}', standard: 'TEST-(UNIT|INT|E2E)-\\d{4}', full: 'TEST-(UNIT|INT|E2E)-(BE|FE)-\\d{4}', maintainer: 'TEST-(UNIT|INT|E2E)-\\d{4}',
}
/** `components.numbering` per profile: the kit's validate() needs a `[[components.list]]` when it resolves to csci. */
const PROFILE_NUMBERING: Readonly<Record<RepoProfile, 'simple' | 'csci'>> = { minimal: 'simple', standard: 'simple', full: 'csci', maintainer: 'simple' }

/** How long `GET /api/aidlc/config` waits for the kit's status before it answers the file's values alone. */
export const STATUS_TIMEOUT_MS = 5_000
/** The repo's ignore file, which "Keep full responses in git" (`[prompt_log].versioned`) is applied to. */
export const GITIGNORE = '.gitignore'
/** The kit's own ignore line for the response bodies and its comment (kit/aidlc/cli/commands/init_cmd.py). */
export const PROMPT_LOG_IGNORE = 'aidlc/prompt/responses/'
export const PROMPT_LOG_IGNORE_COMMENT = '# AIDLC: keep prompt/response bodies local'

/** The effective values of the managed keys (`auto` resolved), as the settings layer shows and saves them. */
export interface RepoConfigValues {
  profile: KitProfile
  mode: RepoMode
  gates: Record<GateKey, GateMode>
  artifacts: Record<ArtifactKey, ArtifactLevel>
  human_required_gates: ReviewGate[]
  design_precondition: DesignPrecondition
  /** `[paths].test_results`: a path or glob, '' for none. */
  test_results: string
  /** `[prompt_log]`: `enabled`, and `versioned` ("keep full responses in git"). */
  prompt_log: { enabled: boolean; versioned: boolean }
  /** `[audit].since` as YYYY-MM-DD, null when unset (both audit completion rules off). */
  audit_since: string | null
}

/** `GET /api/aidlc/config` (the client's `RepoConfig`, plus three host extras the client may ignore). */
export interface RepoConfig {
  v: 1
  path: string
  /** False when the repo is not set up yet: `values` are then what setup would write ("Default for new repos"). */
  exists: boolean
  preset: PresetChoice
  /** The preset of the profile: "Reset to <base>" and the "changed" dots. */
  base: ConfigPreset
  /** Keys whose value differs from `base`; non-empty exactly when `preset` is custom. */
  differs: ConfigKey[]
  values: RepoConfigValues
  /** The three presets; a preset does not set the "More" values, so each carries the repo's own. */
  presets: Record<ConfigPreset, RepoConfigValues>
  /** Read-only lines (paths, ID formats), shown with "Edit aidlc/aidlc.config.toml to change". */
  fixed: { label: string; value: string }[]
  /** Single-use save token (host memory only, `configNonceId`); null when not set up. */
  nonce: string | null
  /** Digest of the file bytes this read came from (`sha256:<hex>`); a save over a changed file is refused. */
  hash: string | null
  as_of: Iso | null
  /** Managed keys an `[[overrides]]` entry sets: shown read-only, a save refuses to change them. */
  overridden: ConfigKey[]
  /**
   * Every managed key the layer shows read-only, with the reason in plain words: the `overridden`
   * keys, `test_results` when `[paths].test_results` lists several files (the layer shows one
   * path, so a change would drop the others) or holds a path a save refuses (sent as ''), and
   * `audit_since` when `[audit].since` is not a quoted calendar day (sent as null). A save that
   * changes one is refused before any kit call.
   */
  readOnly: Partial<Record<ConfigKey, string>>
  /** The kit's `status` answer: ok, or why it did not run (the file was read anyway). */
  kit: { ok: boolean; message: string | null }
  /** The Cortex settings a first setup uses ("Default for new repos"). */
  defaults: { label: string; profile: KitProfile; mode: RepoMode; preset: ConfigPreset }
  /**
   * Presets the kit would refuse for this repo, with the reason in plain words (Strict needs a
   * `[[components.list]]`): shown as unavailable; a save that picks one is refused (`needs-components`).
   */
  unavailable: Partial<Record<ConfigPreset, string>>
  /**
   * Extra confirm-step questions a preset adds because its profile moves an ID format (existing
   * tags then stop matching), e.g. "Change the test ID format to ...? Existing test tags will no longer match."
   */
  presetQuestions: Partial<Record<ConfigPreset, string[]>>
}

/** Dotted names of the managed values (the `differs` keys the client knows). */
export type ConfigKey =
  | 'profile' | 'mode' | `gates.${GateKey}` | `artifacts.${ArtifactKey}`
  | 'human_required_gates' | 'design_precondition' | 'test_results'
  | 'prompt_log.enabled' | 'prompt_log.versioned' | 'audit_since'
export type ConfigValue = string | boolean | string[] | null
export interface ConfigChange { key: ConfigKey; from: ConfigValue; to: ConfigValue }

/** Every managed key, in the order of the settings layer's sections. */
export const CONFIG_KEYS: readonly ConfigKey[] = [
  'profile', 'mode',
  ...GATE_KEYS.map(key => `gates.${key}` as const),
  ...ARTIFACT_KEYS.map(key => `artifacts.${key}` as const),
  'human_required_gates', 'design_precondition',
  'test_results', 'prompt_log.enabled', 'prompt_log.versioned', 'audit_since',
]
/** The "More" keys: no preset sets them. */
export const MORE_KEYS: readonly ConfigKey[] = ['test_results', 'prompt_log.enabled', 'prompt_log.versioned', 'audit_since']

export function valueOf(values: RepoConfigValues, key: ConfigKey): ConfigValue {
  switch (key) {
    case 'profile': return values.profile
    case 'mode': return values.mode
    case 'human_required_gates': return [...values.human_required_gates]
    case 'design_precondition': return values.design_precondition
    case 'test_results': return values.test_results
    case 'prompt_log.enabled': return values.prompt_log.enabled
    case 'prompt_log.versioned': return values.prompt_log.versioned
    case 'audit_since': return values.audit_since
    default: {
      const [section, name] = key.split('.') as [string, string]
      return section === 'gates' ? values.gates[name as GateKey] : values.artifacts[name as ArtifactKey]
    }
  }
}

const same = (a: ConfigValue, b: ConfigValue): boolean =>
  Array.isArray(a) || Array.isArray(b)
    ? Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, i) => item === b[i])
    : a === b

/** A preset's values; the "More" values (no preset sets them) are taken from `more`. */
export function presetValues(preset: ConfigPreset, more: Pick<RepoConfigValues, 'test_results' | 'prompt_log' | 'audit_since'>): RepoConfigValues {
  const profile = PRESET_PROFILE[preset]
  return {
    profile, mode: PRESET_MODE, gates: { ...PROFILE_GATES[profile] }, artifacts: { ...PROFILE_ARTIFACTS[profile] },
    human_required_gates: [...PROFILE_HUMAN[profile]], design_precondition: PROFILE_DESIGN[profile],
    test_results: more.test_results, prompt_log: { ...more.prompt_log }, audit_since: more.audit_since,
  }
}

/** The three presets, each with the "More" values of `values`. */
export function presetsFor(values: RepoConfigValues): Record<ConfigPreset, RepoConfigValues> {
  return { light: presetValues('light', values), balanced: presetValues('balanced', values), strict: presetValues('strict', values) }
}

/**
 * Which preset the values are, and the keys that differ from it. The base is the preset of the
 * profile (the kit's profile decides more than the layer shows, so a match needs it); the values
 * are that preset when every key equals it, `custom` otherwise. The "More" values are not part of
 * a preset (no kit profile sets them), so they never make a repo custom.
 */
export function matchPreset(values: RepoConfigValues): { preset: PresetChoice; base: ConfigPreset; differs: ConfigKey[] } {
  const base = presetOfProfile(values.profile)
  const reference = presetValues(base, values)
  const differs = CONFIG_KEYS.filter(key => key !== 'profile' && !same(valueOf(values, key), valueOf(reference, key)))
  return { preset: differs.length === 0 ? base : 'custom', base, differs }
}

/** The changes between two value sets, in section order. */
export function diffValues(from: RepoConfigValues, to: RepoConfigValues): ConfigChange[] {
  return CONFIG_KEYS.flatMap(key => {
    const a = valueOf(from, key)
    const b = valueOf(to, key)
    return same(a, b) ? [] : [{ key, from: a, to: b }]
  })
}

/** The local calendar day (the kit writes `since` from the local date too). */
export function localDay(ms: number): string {
  const d = new Date(ms)
  return `${String(d.getFullYear())}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/**
 * What a first setup writes with these defaults: the preset of the profile with the given mode,
 * and the consumer template's "More" values (`init` writes the install day into `[audit].since`).
 */
export function newRepoValues(profile: KitProfile, mode: RepoMode, today: string): RepoConfigValues {
  return { ...presetValues(presetOfProfile(profile), { test_results: 'build/junit.xml', prompt_log: { enabled: true, versioned: false }, audit_since: today }), mode }
}

// ---- plain words (the transcript card and the confirm step) ------------------------------------

const GATE_WORD: Readonly<Record<GateMode, string>> = { hard: 'Blocks', soft: 'Warns', off: 'Off' }
const ARTIFACT_WORD: Readonly<Record<ArtifactLevel, string>> = { required: 'Required', optional: 'Optional', off: 'Off' }
export const ARTIFACT_LABELS: Readonly<Record<ArtifactKey, string>> = {
  hld: 'High-level design', lld: 'Low-level design', adr: 'Architecture decision records', runbook: 'Runbook',
  agent_manifest: 'Agent handoff', hotfix: 'Hotfix record', rtm: 'Traceability matrix', review: 'Review records',
}
export const MODE_LABELS: Readonly<Record<RepoMode, string>> = MODE_NAME

/** What a change to the mode "With workflows" answers: Cortex has no workflow adapter yet. */
export const NO_WORKFLOWS = `${MODE_LABELS.orchestrated} is not available in Cortex yet.`
export const DESIGN_LABELS: Readonly<Record<DesignPrecondition, string>> = {
  off: 'Off', status: 'Approved status on design docs', record: "A person's sign-off record",
}
/** One change in plain words, e.g. "Validation checks: Off". */
export function changeLabel(change: ConfigChange): string {
  const to = change.to
  switch (change.key) {
    case 'profile': {
      const preset = CONFIG_PRESETS.find(entry => PRESET_PROFILE[entry] === to)
      return `Preset: ${preset === undefined ? String(to) : PRESET_LABELS[preset]}`
    }
    case 'mode': return `Mode: ${MODE_LABELS[to as RepoMode] ?? String(to)}`
    case 'human_required_gates': {
      const list = to as string[]
      return `Sign-off required for: ${list.length === 0 ? 'none' : list.map(gateLabel).join(', ')}`
    }
    case 'design_precondition': return `Design approval before building: ${DESIGN_LABELS[to as DesignPrecondition] ?? String(to)}`
    case 'test_results': return `Test results file: ${to === '' ? 'none' : String(to)}`
    case 'prompt_log.enabled': return `Prompt log: ${to === true ? 'on' : 'off'}`
    case 'prompt_log.versioned': return `Keep full responses in git: ${to === true ? 'on' : 'off'}`
    case 'audit_since': return `Audit rules start: ${to === null ? 'not set' : String(to)}`
    default: {
      const [section, name] = change.key.split('.') as [string, string]
      return section === 'gates'
        ? `${gateLabel(name)} checks: ${GATE_WORD[to as GateMode] ?? String(to)}`
        : `${ARTIFACT_LABELS[name as ArtifactKey] ?? name}: ${ARTIFACT_WORD[to as ArtifactLevel] ?? String(to)}`
    }
  }
}

/** The changes as the transcript card lists them ("AIDLC settings changed: <list>"). */
export function changeSummary(changes: readonly ConfigChange[]): string {
  return changes.map(changeLabel).join('; ')
}

/** An ID format a profile change moves (`identifiers.req_id_format` or `identifiers.test_id_format`). */
export interface IdFormatChange { key: 'req_id_format' | 'test_id_format'; from: string; to: string }

/**
 * The changes that need the confirm step before a save: a gate turned off, a person's sign-off
 * removed, the design approval rule turned off, and an ID format the new profile moves (existing
 * tags stop matching; `idFormatChanges`). One question each ("Turn off Validation checks?").
 */
export function confirmQuestions(changes: readonly ConfigChange[], formats: readonly IdFormatChange[] = []): string[] {
  const out: string[] = []
  for (const change of changes) {
    if (change.key.startsWith('gates.') && change.to === 'off' && change.from !== 'off') out.push(SETTINGS.confirm.gateOff(gateLabel(change.key.slice(6))))
    else if (change.key === 'human_required_gates') {
      for (const gate of change.from as string[]) if (!(change.to as string[]).includes(gate)) out.push(SETTINGS.confirm.signoffOff(gateLabel(gate)))
    } else if (change.key === 'design_precondition' && change.to === 'off' && change.from !== 'off') out.push(SETTINGS.confirm.designOff)
  }
  for (const format of formats) {
    out.push(format.key === 'test_id_format'
      ? `Change the test ID format to ${format.to}? Existing test tags will no longer match.`
      : `Change the requirement ID format to ${format.to}? Existing requirement IDs and test tags will no longer match.`)
  }
  return out
}

// ---- reading -----------------------------------------------------------------------------------

/** What the kit's `status --format json` adds to the file: the gate states it actually uses. */
export interface StatusFacts { gates: Partial<Record<GateKey, GateMode>> }

export interface ReadConfig {
  /** The profile as written (the kit's own `maintainer` included; `values.profile` is then standard). */
  profile: RepoProfile
  values: RepoConfigValues
  overridden: ConfigKey[]
  /** `RepoConfig.readOnly`: read-only keys with their reason. */
  readOnly: Partial<Record<ConfigKey, string>>
  fixed: { label: string; value: string }[]
  problems: string[]
}

/** Why a key set by `[[overrides]]` is read-only. */
export const OVERRIDDEN_READ_ONLY = `Set by an [[overrides]] entry in ${CONFIG_PATH}; edit that entry to change it.`
/** Why a list of test results files is read-only (the layer edits one path). */
export const TEST_RESULTS_LIST = `Several test results files are listed in ${CONFIG_PATH}; edit them there.`
/**
 * Why `test_results` is read-only when the file's path is one a save would refuse (`pathProblem`:
 * absolute, `..`, a control character, a space at either end, longer than 260 characters). The
 * value is then sent as '' and the path as written is a fixed line, so an untouched save never
 * sends a path the save refuses and never rewrites the file's value.
 */
export const testResultsReadOnly = (problem: string): string =>
  clip(`The test results path in ${CONFIG_PATH} ${problem}, so it is not changed from here; edit it in that file.`, CONFIG_CAPS.reason)
/** Why `audit_since` is read-only when `[audit].since` is not a quoted YYYY-MM-DD calendar day (`written`: as written, clipped). */
export const auditSinceReadOnly = (written: string): string =>
  clip(`[audit].since in ${CONFIG_PATH} is ${written}, not a quoted YYYY-MM-DD calendar day; fix it in that file.`, CONFIG_CAPS.reason)

/** The `[audit].since` shape the kit reads (config.py `validate`, audit.py `audit_since`). */
const KIT_DATE = /^\d{4}-\d{2}-\d{2}$/u
/** How much of an unreadable value a problem line or reason quotes. */
const QUOTED_MAX = 40

/**
 * Is `[audit].since` written as a TOML string in this text? toml.ts keeps a bare TOML date or
 * date-time as text, but the kit reads those as date objects, not as a date string. null: the
 * statement could not be placed (an inline `audit = { ... }` table, text the scanner refuses).
 */
function sinceIsString(body: string): boolean | null {
  let statements: TomlStatement[]
  try { statements = scanStatements(body) } catch { return null }
  const hit = statements.find(statement => statement.kind === 'kv' && fullKey(statement) === 'audit.since')
  if (hit === undefined) return null
  const first = body[hit.valueStart]
  return first === '"' || first === "'"
}

/**
 * `[audit].since` as the settings show it: a real YYYY-MM-DD day, or null. The kit reads only a
 * TOML string of the YYYY-MM-DD shape; anything else (a bare TOML date or date-time, another
 * type, text of another shape, an empty string) is a config problem to the kit and turns its
 * audit completion rules off, so it answers null with `problem` (the kit's own wording). A string
 * of the right shape that is no calendar day ("2026-02-30") the kit accepts, but the contract
 * cannot carry it: null with no problem. Both carry `written` (the value as written, neutralized
 * and clipped) for the read-only reason; an unset key answers null alone.
 */
export function readAuditSince(value: TomlValue | undefined, body: string): { since: string | null; written: string | null; problem: string | null } {
  if (value === undefined) return { since: null, written: null, problem: null }
  const bare = typeof value === 'string' && sinceIsString(body) === false
  const kitReads = typeof value === 'string' && !bare && KIT_DATE.test(value)
  if (typeof value === 'string' && kitReads && validDate(value)) return { since: value, written: null, problem: null }
  const written = clip(neutralize(typeof value === 'string' && bare ? value : JSON.stringify(value)), QUOTED_MAX)
  return { since: null, written, problem: kitReads ? null : `audit.since must be a YYYY-MM-DD date; got ${written}` }
}

const str = (value: TomlValue | undefined): string | undefined => (typeof value === 'string' ? value : undefined)
const oneOf = <T extends string>(value: unknown, allowed: readonly T[]): T | undefined =>
  typeof value === 'string' && (allowed as readonly string[]).includes(value) ? value as T : undefined

const FIXED_PATHS: readonly [string, string][] = [
  ['source', 'Source folders'], ['tests', 'Test folders'], ['requirements', 'Requirements folder'], ['design_hld', 'High-level designs folder'],
  ['design_lld', 'Low-level designs folder'], ['adrs', 'Architecture decisions folder'], ['runbooks', 'Runbooks folder'], ['rtm', 'Traceability matrix'],
  ['rtm_waivers', 'Traceability waivers'], ['reviews', 'Review records folder'], ['aidlc_root', 'AIDLC folder'],
]
const FIXED_IDS: readonly [string, string][] = [
  ['req_id_format', 'Requirement ID format'], ['test_id_format', 'Test ID format'], ['task_id_format', 'Task ID format'], ['commit_prefix', 'Commit prefix'],
]

const shown = (value: TomlValue | undefined): string | null => {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string').join(', ')
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return null
}

/**
 * The effective values of a config text, resolved as the kit's `config.resolved()` does: `auto`
 * takes the profile default, `[[overrides]]` (gates and artifacts) apply on top with their `from`
 * guard; gate states the kit's status reports win over the file (they are what the kit runs).
 */
export function readConfigText(text: string, status: StatusFacts | null = null): ReadConfig {
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  const { table, problems } = parseToml(body)
  const written = str(tomlGet(table, 'profile'))
  const profile: RepoProfile = oneOf(written, REPO_PROFILES) ?? 'minimal'
  if (written === undefined) problems.push('profile is not set')
  else if (oneOf(written, REPO_PROFILES) === undefined) problems.push(`profile ${JSON.stringify(written.slice(0, 40))} is not one the kit knows`)

  const gates = { ...PROFILE_GATES[profile] }
  for (const key of GATE_KEYS) {
    const value = tomlGet(table, `gates.${key}`)
    const mode = oneOf(value, ['hard', 'soft', 'off'] as const)
    if (mode !== undefined) gates[key] = mode
    else if (value !== undefined && value !== 'auto') problems.push(`gates.${key} is not hard, soft or off`)
  }
  const artifacts = { ...PROFILE_ARTIFACTS[profile] }
  for (const key of ARTIFACT_KEYS) {
    const value = tomlGet(table, `artifacts.${key}`)
    const state = oneOf(value, ['required', 'optional', 'off'] as const)
    if (state !== undefined) artifacts[key] = state
    else if (value !== undefined && value !== 'auto') problems.push(`artifacts.${key} is not required, optional or off`)
  }

  // [[overrides]]: after `auto` is resolved, in file order; `from`, when given, must match.
  const overridden = new Set<ConfigKey>()
  const overrides = tomlGet(table, 'overrides')
  if (Array.isArray(overrides)) {
    for (const entry of overrides) {
      if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue
      const ov = entry as TomlTable
      const path = str(ov.path)
      if (path === undefined || ov.to === undefined) continue
      const [section, key, ...rest] = path.split('.')
      if (rest.length > 0 || key === undefined) continue
      if (section === 'gates' && (GATE_KEYS as readonly string[]).includes(key)) {
        if (ov.from !== undefined && ov.from !== gates[key as GateKey]) continue
        const mode = oneOf(ov.to, ['hard', 'soft', 'off'] as const)
        if (mode !== undefined) { gates[key as GateKey] = mode; overridden.add(`gates.${key as GateKey}`) }
      } else if (section === 'artifacts' && (ARTIFACT_KEYS as readonly string[]).includes(key)) {
        if (ov.from !== undefined && ov.from !== artifacts[key as ArtifactKey]) continue
        const state = oneOf(ov.to, ['required', 'optional', 'off'] as const)
        if (state !== undefined) { artifacts[key as ArtifactKey] = state; overridden.add(`artifacts.${key as ArtifactKey}`) }
      }
    }
  }
  if (status !== null) for (const key of GATE_KEYS) { const mode = status.gates[key]; if (mode !== undefined) gates[key] = mode }

  const humanRaw = tomlGet(table, 'review.human_required_gates')
  const human = Array.isArray(humanRaw) ? REVIEW_GATES.filter(gate => humanRaw.includes(gate)) : [...PROFILE_HUMAN[profile]]
  const design = oneOf(tomlGet(table, 'review.design_precondition'), DESIGN_PRECONDITIONS) ?? PROFILE_DESIGN[profile]

  const fixed: ReadConfig['fixed'] = []
  // A list of result files is the repo's own choice the layer cannot show as one path: the first
  // one is the value, the whole list a read-only line, and with more than one entry the key is
  // read-only (a change would replace the list with one path and drop the other files).
  // A path a save would refuse (absolute, `..`, too long...) is sent as '' and read-only, with the
  // path as written in a fixed line: an untouched save then sends '' and never rewrites it.
  const results = tomlGet(table, 'paths.test_results')
  const resultList = typeof results === 'string' ? [results] : Array.isArray(results) ? results.filter((item): item is string => typeof item === 'string') : []
  const firstResults = resultList.find(item => item.trim() !== '') ?? ''
  const resultsProblem = firstResults === '' ? null : pathProblem(firstResults)
  const testResults = resultsProblem === null ? firstResults : ''
  if (resultList.length > 1) fixed.push({ label: 'Test results files', value: resultList.join(', ') })
  else if (resultsProblem !== null) fixed.push({ label: 'Test results file', value: firstResults })

  const since = readAuditSince(tomlGet(table, 'audit.since'), body)
  if (since.problem !== null) problems.push(since.problem)
  const mode = oneOf(tomlGet(table, 'adoption.mode'), MODES) ?? 'governance'
  for (const [key, label] of FIXED_PATHS) {
    const value = shown(tomlGet(table, `paths.${key}`)) ?? (key === 'reviews' ? 'aidlc/reviews/' : null)
    if (value !== null) fixed.push({ label, value })
  }
  for (const [key, label] of FIXED_IDS) {
    let value = shown(tomlGet(table, `identifiers.${key}`))
    if (value === 'auto' && key === 'req_id_format') value = PROFILE_REQ[profile]
    if (value === 'auto' && key === 'test_id_format') value = PROFILE_TEST_ID[profile]
    if (value !== null) fixed.push({ label, value })
  }

  const readOnly: Partial<Record<ConfigKey, string>> = {}
  for (const key of overridden) readOnly[key] = OVERRIDDEN_READ_ONLY
  if (resultList.length > 1) readOnly.test_results = TEST_RESULTS_LIST
  else if (resultsProblem !== null) readOnly.test_results = testResultsReadOnly(resultsProblem)
  if (since.written !== null) readOnly.audit_since = auditSinceReadOnly(since.written)

  return {
    profile,
    values: {
      profile: profile === 'maintainer' ? 'standard' : profile, mode, gates, artifacts,
      human_required_gates: human, design_precondition: design, test_results: testResults,
      // The kit's own logger writes whatever it is given; Cortex skips it when this is false.
      prompt_log: { enabled: tomlGet(table, 'prompt_log.enabled') !== false, versioned: tomlGet(table, 'prompt_log.versioned') === true },
      audit_since: since.since,
    },
    overridden: [...overridden], readOnly, fixed, problems,
  }
}

/** Is the prompt log on in this config text (`[prompt_log].enabled` not false)? */
export function promptLogEnabled(text: string | null): boolean {
  if (text === null) return true
  return tomlGet(parseToml(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).table, 'prompt_log.enabled') !== false
}

// ---- what a profile change (`migrate --to`) moves -----------------------------------------------

/**
 * The line the kit's `migrate` resets to `auto` before it resolves again (kit/aidlc/cli/commands/
 * migrate.py `_RESOLVED_LINE_RE`): a double-quoted value with the `[auto→profile:<p>]` mark. A
 * single-quoted one (the kit's `resolve` writes regexes so) stays, mark or not.
 */
const KIT_RESOLVED_LINE = /^\s*[a-z_][a-z0-9_]*\s*=\s*"[^"]+".*\[auto→profile:[a-z]+\].*$/u

/** A config text read once for the profile-change questions (BOM taken off). */
export interface ConfigFacts { body: string; table: TomlTable; profile: RepoProfile; statements: TomlStatement[] | null }

export function configFacts(text: string): ConfigFacts {
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  const { table } = parseToml(body)
  let statements: TomlStatement[] | null
  try { statements = scanStatements(body) } catch { statements = null }
  return { body, table, profile: oneOf(str(tomlGet(table, 'profile')), REPO_PROFILES) ?? 'minimal', statements }
}

/**
 * Does `[table].key` take the new profile's default on `migrate --to`: its value is `auto` (or
 * absent, which the kit reads as the profile default), or its line is one migrate resets.
 */
export function movesWithProfile(facts: ConfigFacts, table: string, key: string): boolean {
  const value = tomlGet(facts.table, `${table}.${key}`)
  if (value === undefined || value === 'auto') return true
  const found = facts.statements?.find(statement => statement.kind === 'kv' && fullKey(statement) === `${table}.${key}`)
  if (found === undefined) return false
  const lineEnd = facts.body.indexOf('\n', found.lineStart)
  const line = facts.body.slice(found.lineStart, lineEnd < 0 ? facts.body.length : lineEnd).replace(/\r$/u, '')
  return KIT_RESOLVED_LINE.test(line)
}

/** The ID formats a change to profile `to` moves (none when the profile stays). */
export function idFormatChanges(facts: ConfigFacts, to: RepoProfile): IdFormatChange[] {
  if (to === facts.profile) return []
  const out: IdFormatChange[] = []
  const defaults: readonly [IdFormatChange['key'], Readonly<Record<RepoProfile, string>>][] = [['req_id_format', PROFILE_REQ], ['test_id_format', PROFILE_TEST_ID]]
  for (const [key, table] of defaults) {
    const raw = tomlGet(facts.table, `identifiers.${key}`)
    const now = raw === undefined || raw === 'auto' ? table[facts.profile] : typeof raw === 'string' ? raw : null
    if (now === null) continue
    const next = movesWithProfile(facts, 'identifiers', key) ? table[to] : now
    if (next !== now) out.push({ key, from: now, to: next })
  }
  return out
}

const STRICT_NEEDS_COMPONENTS = `Strict numbers requirements by component, and this repo lists no components yet. Add [[components.list]] entries to ${CONFIG_PATH} first, then choose Strict.`
const STRICT_NEW_REPO = `Strict numbers requirements by component, and a new repo lists no components yet. Set it up with Light or Balanced, add [[components.list]] entries to ${CONFIG_PATH}, then choose Strict.`

/**
 * Why the kit would refuse profile `to` for this config (null: it would not). The kit's validate()
 * refuses a config whose `components.numbering` resolves to csci with an empty `[[components.list]]`,
 * so `migrate --to full` (which resolves) fails on any repo that lists no components. `facts` null:
 * a repo not set up (the kit's template lists none).
 */
export function profileUnavailable(facts: ConfigFacts | null, to: RepoProfile): string | null {
  if (PROFILE_NUMBERING[to] !== 'csci') return null
  if (facts === null) return STRICT_NEW_REPO
  if (to === facts.profile) return null
  const numbering = movesWithProfile(facts, 'components', 'numbering') ? PROFILE_NUMBERING[to] : tomlGet(facts.table, 'components.numbering')
  if (numbering !== 'csci') return null
  const list = tomlGet(facts.table, 'components.list')
  const listed = Array.isArray(list) ? list.length > 0 : list !== undefined && list !== '' && list !== false && list !== 0
  return listed ? null : STRICT_NEEDS_COMPONENTS
}

/** Why a first setup with the Strict default uses Balanced (the setup preview, `/aidlc init` and the not-set-up GET). */
export const STRICT_SETUP_BALANCED = `Strict numbers requirements by component, and a new repo lists no components yet, so it is set up with Balanced. Add [[components.list]] entries to ${CONFIG_PATH}, then choose Strict.`

/**
 * The profile a first setup really uses, with the reason when it is not the one asked for. One
 * rule for every place that sets up or shows a new repo, applied before any kit call: the kit's
 * `init --profile full` installs its files and then fails at resolve on a repo with no
 * `[[components.list]]` (the template lists none), so a profile the kit would refuse for a new repo
 * (`profileUnavailable(null, p)`) sets up as Balanced (standard) instead. The "Default for new
 * repos" setting itself keeps its value.
 */
export function setupProfile(profile: KitProfile): { profile: KitProfile; note: string | null } {
  return profileUnavailable(null, profile) === null ? { profile, note: null } : { profile: 'standard', note: STRICT_SETUP_BALANCED }
}

/** The presets the kit would refuse for this config (`RepoConfig.unavailable`). */
export function unavailablePresets(facts: ConfigFacts | null): Partial<Record<ConfigPreset, string>> {
  const out: Partial<Record<ConfigPreset, string>> = {}
  for (const preset of CONFIG_PRESETS) {
    const why = profileUnavailable(facts, PRESET_PROFILE[preset])
    if (why !== null) out[preset] = why
  }
  return out
}

/** The ID-format questions each preset adds to the confirm step (`RepoConfig.presetQuestions`). */
export function presetIdQuestions(facts: ConfigFacts): Partial<Record<ConfigPreset, string[]>> {
  const out: Partial<Record<ConfigPreset, string[]>> = {}
  for (const preset of CONFIG_PRESETS) {
    const questions = confirmQuestions([], idFormatChanges(facts, PRESET_PROFILE[preset]))
    if (questions.length > 0) out[preset] = questions
  }
  return out
}

/**
 * The WARNINGS block `migrate` prints (each `  - ` entry with its indented continuation lines
 * joined), neutralised. The trailing advice to run a kit command is not a warning and is dropped.
 */
export function migrateWarnings(stdout: string): string[] {
  const lines = stdout.split(/\r?\n/u)
  const start = lines.findIndex(line => line.trim() === 'WARNINGS:')
  if (start < 0) return []
  const out: string[] = []
  for (const line of lines.slice(start + 1)) {
    if (line.trim() === '') continue
    if (/^\s*- /u.test(line)) out.push(line.replace(/^\s*- /u, '').trim())
    else if (/^\s{4,}\S/u.test(line) && out.length > 0) out[out.length - 1] = `${out[out.length - 1]!} ${line.trim()}`
    else break
  }
  return out.map(note => neutralize(note).slice(0, 400))
}

// ---- "Keep full responses in git" (`[prompt_log].versioned`) -----------------------------------

/** Does a .gitignore text hold `line` with or without its leading or trailing slash (the kit's `gitignore_covers`)? */
export function ignoreCovers(text: string, line: string): boolean {
  const bare = line.replace(/^\/+|\/+$/gu, '')
  const forms = new Set([bare, `${bare}/`, `/${bare}`, `/${bare}/`])
  return text.split(/\r?\n/u).some(entry => forms.has(entry.trim()))
}

/**
 * The .gitignore text that matches `versioned` the way the kit's init and upgrade leave it, or null
 * when it already does. Off: the kit's comment and line are appended when no line covers the
 * response bodies (a new file when there is none). On: only the kit's own line (and its comment
 * right above it) is removed; any other line of the file stays.
 */
export function promptLogIgnoreText(text: string | null, versioned: boolean): string | null {
  if (!versioned) {
    if (text !== null && ignoreCovers(text, PROMPT_LOG_IGNORE)) return null
    const base = text ?? ''
    const nl = base.includes('\r\n') ? '\r\n' : '\n'
    const sep = base === '' || base === '\ufeff' || base.endsWith('\n') ? '' : nl
    return `${base}${sep}${PROMPT_LOG_IGNORE_COMMENT}${nl}${PROMPT_LOG_IGNORE}${nl}`
  }
  if (text === null) return null
  const lines = text.split(/(?<=\n)/u)
  const content = (line: string): string => line.replace(/\r?\n$/u, '').replace(/^\ufeff/u, '').trim()
  const kept: string[] = []
  let removed = false
  for (const line of lines) {
    if (content(line) === PROMPT_LOG_IGNORE) {
      removed = true
      if (line.startsWith('\ufeff')) kept.push('\ufeff')
      if (kept.length > 0 && content(kept[kept.length - 1]!) === PROMPT_LOG_IGNORE_COMMENT) {
        const comment = kept.pop()!
        // A byte order mark on the removed comment line stays with the file.
        if (comment.startsWith('\ufeff')) kept.push('\ufeff')
      }
      continue
    }
    kept.push(line)
  }
  return removed ? kept.join('') : null
}

// ---- the answer of `GET /api/aidlc/config` -----------------------------------------------------

export function hashOf(bytes: Uint8Array | string): string {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`
}

/** The nonce id of a repo's settings save (A11 verifies and rotates `host.nonces` with it). */
export function configNonceId(root: string): string {
  const path = resolve(root)
  return `config:${process.platform === 'win32' ? path.toLowerCase() : path}`
}

export function defaultsOf(settings: Pick<Settings, 'profile' | 'mode'>): RepoConfig['defaults'] {
  return { label: DEFAULT_FOR_NEW_REPOS, profile: settings.profile, mode: settings.mode, preset: presetOfProfile(settings.profile) }
}

/**
 * The answer for a repo not set up yet: what setup would write from the defaults for new repos
 * (`setupProfile`: a Strict default sets up as Balanced, so the preselected preset is one the
 * setup card offers; `defaults` keeps the setting as it is).
 */
export function newRepoConfig(settings: Pick<Settings, 'profile' | 'mode'>, now: number): RepoConfig {
  const values = newRepoValues(setupProfile(settings.profile).profile, settings.mode, localDay(now))
  return capRepoConfig({
    v: 1, path: CONFIG_FILE, exists: false, ...matchPreset(values), values, presets: presetsFor(values), fixed: [],
    nonce: null, hash: null, as_of: new Date(now).toISOString(), overridden: [], readOnly: {}, kit: { ok: true, message: null }, defaults: defaultsOf(settings),
    unavailable: unavailablePresets(null), presetQuestions: {},
  })
}

/**
 * The answer for an installed repo's config text (`text`, the bytes `hash` is of) and the kit's
 * status answer (null: not asked).
 */
export function repoConfigOf(read: ReadConfig, extras: { text: string; hash: string; nonce: string; status: KitOutcome | null; now: number; settings: Pick<Settings, 'profile' | 'mode'> }): RepoConfig {
  const { status } = extras
  const kit: RepoConfig['kit'] = status === null || status.ok ? { ok: true, message: null } : { ok: false, message: neutralize(status.reason.message) }
  const facts = configFacts(extras.text)
  return capRepoConfig({
    v: 1, path: CONFIG_FILE, exists: true, ...matchPreset(read.values), values: read.values, presets: presetsFor(read.values), fixed: read.fixed,
    nonce: extras.nonce, hash: extras.hash, as_of: new Date(extras.now).toISOString(), overridden: read.overridden, readOnly: read.readOnly, kit, defaults: defaultsOf(extras.settings),
    unavailable: unavailablePresets(facts), presetQuestions: presetIdQuestions(facts),
  })
}

/** The reasons of a read-only or unavailable record, each clipped to `CONFIG_CAPS.reason`. */
function clipReasons<K extends string>(record: Partial<Record<K, string>>): Partial<Record<K, string>> {
  const out: Partial<Record<K, string>> = {}
  for (const key of Object.keys(record) as K[]) {
    const reason = record[key]
    if (reason !== undefined) out[key] = clip(reason, CONFIG_CAPS.reason)
  }
  return out
}

/**
 * An answer clipped to the contract's `CONFIG_CAPS` (the client refuses the whole read over one
 * long field): at most 50 fixed lines, labels 200 and values 1,024 characters, read-only and
 * unavailable reasons 800, at most 10 questions of 800 per preset, the kit message 2,000. The
 * values need no clip: `readConfigText` sends only a test results path a save accepts (260 at
 * most) and only a real calendar day.
 */
export function capRepoConfig(config: RepoConfig): RepoConfig {
  const presetQuestions: Partial<Record<ConfigPreset, string[]>> = {}
  for (const preset of CONFIG_PRESETS) {
    const list = config.presetQuestions[preset]
    if (list !== undefined) presetQuestions[preset] = list.slice(0, CONFIG_CAPS.questions).map(question => clip(question, CONFIG_CAPS.reason))
  }
  return {
    ...config,
    fixed: config.fixed.slice(0, CONFIG_CAPS.fixed).map(line => ({ label: clip(line.label, CONFIG_CAPS.label), value: clip(line.value, CONFIG_CAPS.value) })),
    readOnly: clipReasons(config.readOnly), unavailable: clipReasons(config.unavailable), presetQuestions,
    kit: { ok: config.kit.ok, message: config.kit.message === null ? null : clip(config.kit.message, CONFIG_CAPS.kitMessage) },
  }
}

// ---- input -------------------------------------------------------------------------------------

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/u
const PATH_MAX = 260

export function validDate(value: string): boolean {
  const match = DATE.exec(value)
  if (match === null) return false
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const date = new Date(Date.UTC(y, m - 1, d))
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d
}

/** Why a test results path is not one the kit accepts in `[paths]` (repo-relative, no `..`), or null. */
export function pathProblem(value: string): string | null {
  if (value.trim() === '' || value !== value.trim()) return 'is empty or starts or ends with a space'
  if (value.length > PATH_MAX) return 'is too long'
  if (/[\u0000-\u001f\u007f]/u.test(value)) return 'holds a control character'
  if (value.startsWith('/') || value.startsWith('\\') || value.slice(0, 3).includes(':')) return 'must be relative to the repo'
  if (value.split(/[\\/]/u).includes('..')) return 'must not use ..'
  return null
}

export type ValuesInput = Partial<Omit<RepoConfigValues, 'prompt_log'>> & { prompt_log?: Partial<RepoConfigValues['prompt_log']> }

/**
 * Reads the values of a save request (the client sends the whole `RepoConfigValues`; a missing
 * field keeps the file's value). A field that is present must be exactly right; unknown fields are
 * refused.
 */
export function readValuesInput(raw: unknown): { ok: true; values: ValuesInput } | { ok: false; message: string } {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, message: 'values must be an object' }
  const input = raw as Record<string, unknown>
  const out: ValuesInput = {}
  const known = new Set(['profile', 'mode', 'gates', 'artifacts', 'human_required_gates', 'design_precondition', 'test_results', 'prompt_log', 'audit_since'])
  for (const key of Object.keys(input)) if (!known.has(key)) return { ok: false, message: `unknown field ${JSON.stringify(key.slice(0, 40))}` }
  if ('profile' in input) {
    const profile = oneOf(input.profile, KIT_PROFILES)
    if (profile === undefined) return { ok: false, message: 'profile must be minimal, standard or full' }
    out.profile = profile
  }
  if ('mode' in input) {
    const mode = oneOf(input.mode, MODES)
    if (mode === undefined) return { ok: false, message: 'mode must be governance, assisted or orchestrated' }
    out.mode = mode
  }
  if ('gates' in input) {
    const value = input.gates
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return { ok: false, message: 'gates must be an object' }
    const result: Partial<Record<GateKey, GateMode>> = {}
    for (const [key, state] of Object.entries(value as Record<string, unknown>)) {
      if (!(GATE_KEYS as readonly string[]).includes(key)) return { ok: false, message: `gates.${key.slice(0, 40)} is not a gate` }
      const mode = oneOf(state, ['hard', 'soft', 'off'] as const)
      if (mode === undefined) return { ok: false, message: `gates.${key} must be hard, soft or off` }
      result[key as GateKey] = mode
    }
    out.gates = result as Record<GateKey, GateMode>
  }
  if ('artifacts' in input) {
    const value = input.artifacts
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return { ok: false, message: 'artifacts must be an object' }
    const result: Partial<Record<ArtifactKey, ArtifactLevel>> = {}
    for (const [key, state] of Object.entries(value as Record<string, unknown>)) {
      if (!(ARTIFACT_KEYS as readonly string[]).includes(key)) return { ok: false, message: `artifacts.${key.slice(0, 40)} is not a document kind` }
      const level = oneOf(state, ['required', 'optional', 'off'] as const)
      if (level === undefined) return { ok: false, message: `artifacts.${key} must be required, optional or off` }
      result[key as ArtifactKey] = level
    }
    out.artifacts = result as Record<ArtifactKey, ArtifactLevel>
  }
  if ('human_required_gates' in input) {
    const list = input.human_required_gates
    if (!Array.isArray(list) || list.some(gate => oneOf(gate, REVIEW_GATES) === undefined)) return { ok: false, message: 'human_required_gates must list design, implementation, validation or integration' }
    if (new Set(list).size !== list.length) return { ok: false, message: 'human_required_gates lists a gate twice' }
    out.human_required_gates = REVIEW_GATES.filter(gate => list.includes(gate))
  }
  if ('design_precondition' in input) {
    const value = oneOf(input.design_precondition, DESIGN_PRECONDITIONS)
    if (value === undefined) return { ok: false, message: 'design_precondition must be off, status or record' }
    out.design_precondition = value
  }
  if ('test_results' in input) {
    const value = input.test_results
    if (typeof value !== 'string') return { ok: false, message: 'test_results must be a path or empty' }
    if (value !== '') {
      const problem = pathProblem(value)
      if (problem !== null) return { ok: false, message: `the test results path ${problem}` }
    }
    out.test_results = value
  }
  if ('prompt_log' in input) {
    const value = input.prompt_log
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return { ok: false, message: 'prompt_log must be an object' }
    const log: Partial<RepoConfigValues['prompt_log']> = {}
    for (const [key, flag] of Object.entries(value as Record<string, unknown>)) {
      if (key !== 'enabled' && key !== 'versioned') return { ok: false, message: `prompt_log.${key.slice(0, 40)} is not a setting` }
      if (typeof flag !== 'boolean') return { ok: false, message: `prompt_log.${key} must be true or false` }
      log[key] = flag
    }
    out.prompt_log = log
  }
  if ('audit_since' in input) {
    const value = input.audit_since
    if (value !== null && (typeof value !== 'string' || (value !== '' && !validDate(value)))) return { ok: false, message: 'audit_since must be a date (YYYY-MM-DD) or null' }
    out.audit_since = value === '' ? null : value as string | null
  }
  return { ok: true, values: out }
}

/** The current values with a request's values over them (gates, artifacts and prompt_log merge per key). */
export function mergeValues(current: RepoConfigValues, input: ValuesInput): RepoConfigValues {
  return {
    ...current, ...input,
    gates: { ...current.gates, ...input.gates },
    artifacts: { ...current.artifacts, ...input.artifacts },
    prompt_log: { ...current.prompt_log, ...input.prompt_log },
    human_required_gates: [...(input.human_required_gates ?? current.human_required_gates)],
  }
}

// ---- the comment-preserving TOML edit ----------------------------------------------------------

/** One statement of a TOML text: a table header or a `key = value` (the value may span lines). */
export interface TomlStatement {
  kind: 'header' | 'kv'
  /** header: its name; kv: the table it sits in ('' at the top, '@name' inside an array of tables). */
  table: string
  array: boolean
  /** kv: the dotted key as written, joined with '.'. */
  key: string
  lineStart: number
  valueStart: number
  valueEnd: number
  /** End of the statement's last line (before its CRLF or LF). */
  end: number
  /** Start of the next line. */
  next: number
}

export class TomlEditError extends Error { override name = 'TomlEditError' }

const BARE_KEY = /[A-Za-z0-9_-]/u

/**
 * Splits a TOML text into statements with their exact offsets. It reads what TOML allows (basic,
 * literal and multi-line strings, arrays and inline tables over several lines, comments, dates)
 * and throws TomlEditError on text it cannot place, so an edit never guesses.
 */
export function scanStatements(text: string): TomlStatement[] {
  const out: TomlStatement[] = []
  let p = 0
  const n = text.length
  const fail = (what: string): never => {
    throw new TomlEditError(`line ${String(text.slice(0, p).split('\n').length)}: ${what}`)
  }
  const blanks = (): void => { while (p < n && (text[p] === ' ' || text[p] === '\t')) p++ }
  const blanksLines = (): void => {
    for (;;) {
      blanks()
      if (text[p] === '\n' || text[p] === '\r') { p++; continue }
      if (text[p] === '#') { while (p < n && text[p] !== '\n') p++; continue }
      return
    }
  }
  const quoted = (): void => {
    const q = text[p]!
    if (text.startsWith(q.repeat(3), p)) {
      p += 3
      for (;;) {
        if (p >= n) fail('a multi-line string is not closed')
        if (q === '"' && text[p] === '\\') { p += 2; continue }
        if (text.startsWith(q.repeat(3), p)) {
          p += 3
          // Up to two more quotes belong to the string ("""a"""" ends after the fourth).
          if (text[p] === q) p++
          if (text[p] === q) p++
          return
        }
        p++
      }
    }
    p++
    for (;;) {
      if (p >= n || text[p] === '\n') fail('a string is not closed on its line')
      if (q === '"' && text[p] === '\\') { p += 2; continue }
      if (text[p] === q) { p++; return }
      p++
    }
  }
  const key = (): string => {
    const parts: string[] = []
    for (;;) {
      blanks()
      const start = p
      if (text[p] === '"' || text[p] === "'") {
        quoted()
        parts.push(text.slice(start + 1, p - 1))
      } else {
        while (p < n && BARE_KEY.test(text[p]!)) p++
        if (p === start) fail('a key was expected')
        parts.push(text.slice(start, p))
      }
      blanks()
      if (text[p] !== '.') return parts.join('.')
      p++
    }
  }
  const value = (depth: number): void => {
    if (depth > 64) fail('values are nested too deeply')
    const ch = text[p]
    if (ch === '"' || ch === "'") { quoted(); return }
    if (ch === '[') {
      p++
      for (;;) {
        blanksLines()
        if (text[p] === ']') { p++; return }
        value(depth + 1)
        blanksLines()
        if (text[p] === ',') { p++; continue }
        if (text[p] === ']') { p++; return }
        fail('an array is not closed')
      }
    }
    if (ch === '{') {
      p++
      blanks()
      if (text[p] === '}') { p++; return }
      for (;;) {
        key()
        if (text[p] !== '=') fail('= was expected in an inline table')
        p++
        blanks()
        value(depth + 1)
        blanks()
        if (text[p] === ',') { p++; continue }
        if (text[p] === '}') { p++; return }
        fail('an inline table is not closed')
      }
    }
    const start = p
    while (p < n && !/[\s,\]}#]/u.test(text[p]!)) p++
    if (p === start) fail('a value was expected')
    // A date and a time may be separated by one space (1979-05-27 07:32:00).
    if (/^\d{4}-\d{2}-\d{2}$/u.test(text.slice(start, p)) && text[p] === ' ' && /^\d{2}:/u.test(text.slice(p + 1, p + 4))) {
      p++
      while (p < n && !/[\s,\]}#]/u.test(text[p]!)) p++
    }
  }
  /** After a value or header: blanks, an optional comment, then the line break (LF or CRLF) or the end. */
  const lineEnd = (): { end: number; next: number } => {
    blanks()
    if (text[p] === '#') { while (p < n && text[p] !== '\n') p++ }
    else if (text[p] === '\r' && text[p + 1] === '\n') p++
    else if (p < n && text[p] !== '\n') fail('unexpected text after a value')
    // p is at the line feed or at the end; a CR before it belongs to the line break.
    const end = p > 0 && text[p - 1] === '\r' ? p - 1 : p
    return { end, next: p < n ? p + 1 : n }
  }
  let table = ''
  while (p < n) {
    blanksLines()
    if (p >= n) break
    const lineStart = text.lastIndexOf('\n', p - 1) + 1
    if (text[p] === '[') {
      const array = text[p + 1] === '['
      p += array ? 2 : 1
      const name = key()
      if (text[p] !== ']' || (array && text[p + 1] !== ']')) fail('a table header is not closed')
      p += array ? 2 : 1
      const { end, next } = lineEnd()
      table = array ? `@${name}` : name
      out.push({ kind: 'header', table: name, array, key: '', lineStart, valueStart: p, valueEnd: p, end, next })
      p = next
      continue
    }
    const name = key()
    if (text[p] !== '=') fail('= was expected')
    p++
    blanks()
    const valueStart = p
    value(0)
    const valueEnd = p
    const { end, next } = lineEnd()
    out.push({ kind: 'kv', table, array: false, key: name, lineStart, valueStart, valueEnd, end, next })
    p = next
  }
  return out
}

/** A TOML literal for a managed value (basic strings, escaped as TOML requires). */
export function tomlLiteral(value: string | boolean | readonly string[]): string {
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value !== 'string') return `[${value.map(item => tomlLiteral(item)).join(', ')}]`
  let out = '"'
  for (const ch of value) {
    const code = ch.codePointAt(0)!
    if (ch === '"') out += '\\"'
    else if (ch === '\\') out += '\\\\'
    else if (code < 0x20 || code === 0x7f) out += `\\u${code.toString(16).padStart(4, '0')}`
    else out += ch
  }
  return `${out}"`
}

const TAG = /\s*\[auto→profile:[a-z]+\]/gu
const HAS_TAG = /\[auto→profile:[a-z]+\]/u
const escapeRegExp = (text: string): string => text.replace(/[.*+?^$|()[\]{}\\]/gu, '\\$&')
const fullKey = (statement: TomlStatement): string => statement.table === '' ? statement.key : `${statement.table}.${statement.key}`

/**
 * One managed key set or removed (`value` null). `profile`, when given, marks a value that equals
 * the profile default the way the kit's `resolve` does (`# [auto→profile:<p>]`), so a later
 * `migrate --to` moves it with the profile; a value that differs carries no mark, which the kit
 * treats as the repo's own choice and keeps.
 */
export interface TomlEdit { table: string; key: string; value: string | boolean | readonly string[] | null; profile: string | null }

/** Applies one edit to the text, keeping every other byte. */
export function applyEdit(text: string, edit: TomlEdit): string {
  const statements = scanStatements(text)
  const path = `${edit.table}.${edit.key}`
  const nl = text.includes('\r\n') ? '\r\n' : '\n'
  const tag = edit.profile === null ? '' : ` [auto→profile:${edit.profile}]`
  const found = statements.find(statement => statement.kind === 'kv' && fullKey(statement) === path)
  if (found !== undefined) {
    if (edit.value === null) return text.slice(0, found.lineStart) + text.slice(found.next)
    let trailing = text.slice(found.valueEnd, found.end)
    const hadTag = HAS_TAG.test(trailing)
    trailing = trailing.replace(TAG, '')
    if (hadTag && /^\s*#\s*$/u.test(trailing)) trailing = ''
    if (tag !== '') trailing = /#/u.test(trailing) ? `${trailing.replace(/\s+$/u, '')}${tag}` : `${trailing.replace(/\s+$/u, '')}  #${tag}`
    return text.slice(0, found.valueStart) + tomlLiteral(edit.value) + trailing + text.slice(found.end)
  }
  if (edit.value === null) return text
  const line = `${edit.key} = ${tomlLiteral(edit.value)}${tag === '' ? '' : `  #${tag}`}${nl}`
  const header = statements.findIndex(statement => statement.kind === 'header' && !statement.array && statement.table === edit.table)
  if (header < 0) {
    const sep = text === '' || text.endsWith('\n') ? '' : nl
    return `${text}${sep}${nl}[${edit.table}]${nl}${line}`
  }
  const head = statements[header]!
  const after = statements.slice(header + 1)
  const nextHeader = after.find(statement => statement.kind === 'header')
  const spanEnd = nextHeader === undefined ? text.length : nextHeader.lineStart
  // After a commented-out copy of the key (`# since = "YYYY-MM-DD"`), else after the table's last
  // key, else right under the header.
  const span = text.slice(head.next, spanEnd)
  const commented = new RegExp(`^[ \\t]*#[ \\t]*${escapeRegExp(edit.key)}[ \\t]*=.*$`, 'mu').exec(span)
  let at: number
  if (commented !== null) {
    const lineEndAt = span.indexOf('\n', commented.index)
    at = lineEndAt < 0 ? spanEnd : head.next + lineEndAt + 1
  } else {
    const keys = after.filter(statement => statement.kind === 'kv' && statement.lineStart < spanEnd)
    at = keys.length === 0 ? head.next : keys[keys.length - 1]!.next
  }
  const prefix = at > 0 && text[at - 1] !== '\n' ? nl : ''
  return text.slice(0, at) + prefix + line + text.slice(at)
}

/** The table and key of a managed key in the file, and its raw TOML value (null: remove the key). */
export function editTarget(key: ConfigKey, values: RepoConfigValues): { table: string; key: string; value: string | boolean | string[] | null } | null {
  switch (key) {
    case 'profile': case 'mode': return null
    case 'human_required_gates': return { table: 'review', key: 'human_required_gates', value: [...values.human_required_gates] }
    case 'design_precondition': return { table: 'review', key: 'design_precondition', value: values.design_precondition }
    case 'test_results': return { table: 'paths', key: 'test_results', value: values.test_results === '' ? null : values.test_results }
    case 'prompt_log.enabled': return { table: 'prompt_log', key: 'enabled', value: values.prompt_log.enabled }
    case 'prompt_log.versioned': return { table: 'prompt_log', key: 'versioned', value: values.prompt_log.versioned }
    case 'audit_since': return { table: 'audit', key: 'since', value: values.audit_since }
    default: {
      const [table, name] = key.split('.') as [string, string]
      return { table, key: name, value: valueOf(values, key) as string }
    }
  }
}

/** The profile default of a profile-backed key, or undefined for the other keys. */
function profileDefault(key: ConfigKey, profile: KitProfile): ConfigValue | undefined {
  if (key.startsWith('gates.')) return PROFILE_GATES[profile][key.slice(6) as GateKey]
  if (key.startsWith('artifacts.')) return PROFILE_ARTIFACTS[profile][key.slice(10) as ArtifactKey]
  if (key === 'human_required_gates') return [...PROFILE_HUMAN[profile]]
  if (key === 'design_precondition') return PROFILE_DESIGN[profile]
  return undefined
}

const withoutKeys = (table: TomlTable, paths: readonly string[]): unknown => {
  const copy = JSON.parse(JSON.stringify(table)) as Record<string, unknown>
  for (const path of paths) {
    const [section, key] = path.split('.') as [string, string]
    const holder = copy[section]
    if (holder !== null && typeof holder === 'object' && !Array.isArray(holder)) {
      delete (holder as Record<string, unknown>)[key]
      // A table the edit had to add (or one left empty) is no change to the file's other values.
      if (Object.keys(holder).length === 0) delete copy[section]
    }
  }
  return copy
}

/**
 * Writes `values` into a config text for the given managed keys: one comment-preserving edit per
 * key, then a check that the new text parses as well as the old one, that each key reads the
 * intended value, and that every other value of the file is unchanged. Throws TomlEditError
 * otherwise (nothing is written then).
 */
export function writeManagedKeys(text: string, keys: readonly ConfigKey[], values: RepoConfigValues): string {
  const bom = text.charCodeAt(0) === 0xfeff ? '\ufeff' : ''
  const original = bom === '' ? text : text.slice(1)
  let body = original
  const targets = keys.flatMap(key => {
    const target = editTarget(key, values)
    return target === null ? [] : [{ key, target }]
  })
  for (const { key, target } of targets) {
    const def = profileDefault(key, values.profile)
    const tagged = def !== undefined && target.value !== null && same(def, target.value)
    body = applyEdit(body, { ...target, profile: tagged ? values.profile : null })
  }
  const before = parseToml(original)
  const after = parseToml(body)
  if (after.problems.length > before.problems.length) throw new TomlEditError(`the edited file would not read: ${after.problems[0] ?? ''}`)
  for (const { target } of targets) {
    const read = tomlGet(after.table, `${target.table}.${target.key}`)
    const ok = target.value === null ? read === undefined : JSON.stringify(read) === JSON.stringify(target.value)
    if (!ok) throw new TomlEditError(`${target.table}.${target.key} did not take the new value`)
  }
  const touched = targets.map(({ target }) => `${target.table}.${target.key}`)
  if (JSON.stringify(withoutKeys(before.table, touched)) !== JSON.stringify(withoutKeys(after.table, touched))) {
    throw new TomlEditError('the edit would change a value that is not one of the settings')
  }
  return bom + body
}

// ---- loading and saving ------------------------------------------------------------------------

/** The kit calls the settings make (`KitCall` carries `migrate` and `resolve-check`, src/kit/args.ts); kept as a name for the tests. */
export type ConfigKitCall = KitCall
export type ConfigKit = (root: string, call: ConfigKitCall, options?: RunOptions) => Promise<KitOutcome>

/**
 * What a repo file is: a plain file whose real path is `<real root>/<rel>` (`ok`), absent
 * (`missing`), or anything else, a link (at the file or on the way to it) or a folder (`unsafe`).
 */
export type FileState = 'ok' | 'missing' | 'unsafe'

/** The file system the settings use (exact bytes; the node one never follows a link). */
export interface ConfigFs {
  read(path: string): Promise<Uint8Array | null>
  /** Replace the file's bytes (write a temporary file beside it, then rename). */
  write(path: string, bytes: Uint8Array): Promise<void>
  /** Delete the file (no error when it is already gone). */
  remove(path: string): Promise<void>
  /** The state of `rel` under `root` (default `aidlc/aidlc.config.toml`). */
  safe(root: string, rel?: string): Promise<FileState>
}

export interface ConfigDeps {
  kit: ConfigKit
  fs: ConfigFs
  settings(): Pick<Settings, 'profile' | 'mode'>
  /** The current save nonce of a repo (`host.nonces.of(configNonceId(root), root)`). */
  nonce(root: string): string
  now(): number
}

/**
 * The deps of a host: its kit runner (`migrate` and `resolve-check` are typed kit calls of the
 * kit layer, src/kit/args.ts), nonces and settings, and the save file system.
 */
export function hostConfigDeps(host: Pick<AidlcHost, 'kit' | 'settings' | 'nonces'>, fs: ConfigFs = nodeConfigFs(), now: () => number = Date.now): ConfigDeps {
  return {
    kit: (root, call, options) => host.kit(root, call, options),
    fs,
    settings: () => host.settings(),
    nonce: root => host.nonces.of(configNonceId(root), root),
    now,
  }
}

const sameRealPath = (a: string, b: string): boolean => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
const errorCode = (error: unknown): unknown => (error !== null && typeof error === 'object' ? (error as { code?: unknown }).code : undefined)

/** The node file system for the settings: exact bytes, links refused, a link told apart from a missing file. */
export function nodeConfigFs(): ConfigFs {
  return {
    async read(path) {
      try {
        if ((await lstat(path)).isSymbolicLink()) return null
        return new Uint8Array(await readFile(path))
      } catch {
        return null
      }
    },
    async write(path, bytes) {
      const temp = `${path}.${randomBytes(6).toString('hex')}.tmp`
      try {
        await writeFile(temp, bytes, { flag: 'wx' })
        await rename(temp, path)
      } catch (error) {
        await unlink(temp).catch(() => undefined)
        throw error
      }
    },
    async remove(path) {
      try {
        await unlink(path)
      } catch (error) {
        if (errorCode(error) !== 'ENOENT') throw error
      }
    },
    async safe(root, rel = CONFIG_FILE) {
      const path = join(root, rel)
      let info: Stats
      try {
        info = await lstat(path)
      } catch (error) {
        const code = errorCode(error)
        return code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'unsafe'
      }
      if (info.isSymbolicLink() || !info.isFile()) return 'unsafe'
      try {
        return sameRealPath(await realpath(path), join(await realpath(root), rel)) ? 'ok' : 'unsafe'
      } catch {
        return 'unsafe'
      }
    },
  }
}

const locks = new Map<string, Promise<unknown>>()

/** One save per repo at a time (every session of the process shares the queue). */
async function serialized<T>(root: string, work: () => Promise<T>): Promise<T> {
  const key = configNonceId(root)
  const previous = locks.get(key) ?? Promise.resolve()
  const run = previous.then(work, work)
  const tail = run.then(() => undefined, () => undefined)
  locks.set(key, tail)
  try {
    return await run
  } finally {
    if (locks.get(key) === tail) locks.delete(key)
  }
}

/** A byte order mark is kept as text (U+FEFF) so a save writes it back and the hash is of the real bytes. */
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const encoder = new TextEncoder()
const BOM = String.fromCharCode(0xfeff)
const bytesEqual = (a: Uint8Array | null, b: Uint8Array | null): boolean =>
  a === b || (a !== null && b !== null && a.length === b.length && a.every((byte, i) => byte === b[i]))

/**
 * `text` with the line ends and byte order mark of `like`. The kit's `migrate`, `resolve` and
 * `init` read the file with universal newlines and write it with the platform's line separator, so
 * on Windows an LF file comes back CRLF (and CRLF comes back LF elsewhere); every line would then
 * show as changed. The style is the one most of `like`'s line breaks use; a file with no line
 * break leaves `text`'s as they are.
 */
export function withStyleOf(text: string, like: string): string {
  const bom = like.startsWith(BOM) ? BOM : ''
  let body = text.startsWith(BOM) ? text.slice(1) : text
  const crlf = like.split('\r\n').length - 1
  const lf = like.split('\n').length - 1 - crlf
  if (crlf + lf > 0) {
    body = body.replace(/\r\n/gu, '\n')
    if (crlf > lf) body = body.replace(/\n/gu, '\r\n')
  }
  return bom + body
}

/** The kit's own words for a failed call (neutralised, short). */
export function kitMessage(outcome: KitOutcome): string {
  if (outcome.ok) return ''
  const detail = outcome.stderr.trim().split(/\r?\n/u).filter(line => line.trim() !== '').slice(-4).join(' ')
  const text = detail === '' || outcome.reason.message.includes(detail) ? outcome.reason.message : `${outcome.reason.message}: ${detail}`
  return neutralize(text).slice(0, 600)
}

export type LoadResult = { ok: true; config: RepoConfig } | { ok: false; status: number; code: string; message: string }

const LINKED = `${CONFIG_FILE} is not a plain file in this repo (a link or a folder), so its settings are not shown or changed from here; edit it by hand.`

/**
 * The kit's `status` within `ms`: the call carries the bound as its own timeout and is cancelled
 * when the bound passes, and the answer never waits longer (a call queued behind others included).
 */
async function statusWithin(deps: Pick<ConfigDeps, 'kit'>, root: string, ms: number): Promise<KitOutcome> {
  const controller = new AbortController()
  const started = Date.now()
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<KitOutcome>(done => {
    timer = setTimeout(() => {
      controller.abort()
      done({
        ok: false, kind: 'status', code: null, stdout: '', stderr: '', ms: Date.now() - started, counted: false,
        reason: { code: 'kit-timeout', message: `The kit did not answer within ${String(Math.max(1, Math.round(ms / 1000)))} s (status).` },
      })
    }, ms)
  })
  const call = Promise.resolve().then(() => deps.kit(root, { kind: 'status' }, { share: 'join', timeoutMs: ms, signal: controller.signal })).catch((error: unknown): KitOutcome => ({
    ok: false, kind: 'status', code: null, stdout: '', stderr: '', ms: Date.now() - started, counted: false,
    reason: { code: 'kit-spawn', message: `The kit status failed: ${error instanceof Error ? error.message : String(error)}` },
  }))
  try {
    return await Promise.race([call, late])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * `GET /api/aidlc/config`: the repo's file (read through the settings file system, never through a
 * link), the kit's status (at most `statusTimeoutMs`, default 5 s: a hung kit answers the file's
 * values with `kit.ok` false), the preset and the differing keys, the presets the kit would refuse,
 * the save nonce and the hash of the bytes. Writes nothing. A repo not set up answers the defaults
 * for new repos; a linked or non-plain config file answers `path` (403).
 */
export async function loadRepoConfig(deps: ConfigDeps, root: string, options: { statusTimeoutMs?: number } = {}): Promise<LoadResult> {
  const settings = deps.settings()
  const state = await deps.fs.safe(root)
  if (state === 'unsafe') return { ok: false, status: 403, code: 'path', message: LINKED }
  const bytes = state === 'ok' ? await deps.fs.read(join(root, CONFIG_FILE)) : null
  if (bytes === null) return { ok: true, config: newRepoConfig(settings, deps.now()) }
  let text: string
  try { text = decoder.decode(bytes) } catch { return { ok: false, status: 409, code: 'unreadable', message: `${CONFIG_FILE} is not UTF-8 text; fix it by hand.` } }
  const read0 = readConfigText(text)
  if (read0.profile === 'maintainer') {
    return { ok: false, status: 409, code: 'profile', message: `This repo uses the kit maintainer profile, which the settings cannot show; edit ${CONFIG_FILE} by hand.` }
  }
  const status = await statusWithin(deps, root, options.statusTimeoutMs ?? STATUS_TIMEOUT_MS)
  const facts = status.ok ? readStatus(status.json) : null
  const read = facts === null ? read0 : readConfigText(text, { gates: facts.gates })
  const unread: KitOutcome = status.ok && facts === null
    ? { ok: false, kind: 'status', reason: { code: 'kit-bad-output', message: 'The kit status could not be read.' }, code: status.code, stdout: '', stderr: '', ms: status.ms, counted: false }
    : status
  return { ok: true, config: repoConfigOf(read, { text, hash: hashOf(bytes), nonce: deps.nonce(root), status: unread, now: deps.now(), settings }) }
}

/**
 * The preview of a mode change: what the kit's `init --mode <mode>` would add to this repo (the
 * same preview-then-consent path as `/aidlc upgrade`). Writes nothing.
 */
export async function previewModeChange(deps: Pick<ConfigDeps, 'kit'>, root: string, mode: RepoMode, profile: KitProfile): Promise<{ ok: true; plan: SetupPlan } | { ok: false; message: string }> {
  if (mode === 'orchestrated') return { ok: false, message: NO_WORKFLOWS }
  const outcome = await deps.kit(root, { kind: 'init', target: root, mode, profile, dryRun: true })
  if (!outcome.ok) return { ok: false, message: kitMessage(outcome) }
  return { ok: true, plan: parseInitPreview(outcome.stdout, { workspace: root, profile, mode, neutral: neutralize }) }
}

export type ModePreviewResult = { ok: true; plan: SetupPlan } | { ok: false; status: number; code: string; message: string }

/**
 * `GET /api/aidlc/config?session&preview=<mode>[&profile=<profile>]`: what a save that changes the
 * mode would add to this repo, shown before the person confirms it (MASTER-PLAN A.8b: preview,
 * then consent). Only the kit's dry run is called (`init --mode <mode> --dry-run`): nothing is
 * written and no other kit command runs. The profile is the one the settings layer holds, else the
 * repo's own. Refused: a repo that is not set up, a linked or unreadable config file, a mode or
 * profile the kit does not know, and `orchestrated` (not available in Cortex).
 */
export async function loadModePreview(deps: Pick<ConfigDeps, 'kit' | 'fs'>, root: string, mode: string | null, profile: string | null = null): Promise<ModePreviewResult> {
  const wanted = oneOf(mode, MODES)
  if (wanted === undefined) return { ok: false, status: 400, code: 'bad-mode', message: `Not a mode: use one of ${MODES.join(', ')}.` }
  if (profile !== null && profile !== '' && oneOf(profile, KIT_PROFILES) === undefined) {
    return { ok: false, status: 400, code: 'bad-profile', message: `Not a profile: use one of ${KIT_PROFILES.join(', ')}.` }
  }
  const state = await deps.fs.safe(root)
  if (state === 'unsafe') return { ok: false, status: 403, code: 'path', message: LINKED }
  const bytes = state === 'ok' ? await deps.fs.read(join(root, CONFIG_FILE)) : null
  if (bytes === null) return { ok: false, status: 409, code: 'not-installed', message: 'AIDLC is not set up in this workspace yet, so there is no mode to change.' }
  let text: string
  try { text = decoder.decode(bytes) } catch { return { ok: false, status: 409, code: 'unreadable', message: `${CONFIG_FILE} is not UTF-8 text; fix it by hand.` } }
  const read = readConfigText(text)
  if (read.profile === 'maintainer') {
    return { ok: false, status: 409, code: 'profile', message: `This repo uses the kit maintainer profile, which the settings cannot show; edit ${CONFIG_FILE} by hand.` }
  }
  const preview = await previewModeChange(deps, root, wanted, oneOf(profile, KIT_PROFILES) ?? read.values.profile)
  if (preview.ok) return preview
  return wanted === 'orchestrated'
    ? { ok: false, status: 409, code: 'mode-unavailable', message: preview.message }
    : { ok: false, status: 502, code: 'kit-failed', message: preview.message }
}

export type SaveResult =
  /** `notes`: what the person should know about the save (the kit's migrate warnings, the .gitignore change), plain words, neutralised; for the transcript card. */
  | { ok: true; changes: ConfigChange[]; summary: string; notes: string[]; config: RepoConfig }
  | { ok: false; status: number; code: string; message: string; restored: boolean }

class SaveFailure extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message) }
}

/** The kit's migrate warnings that hold: a warning about an ID format is kept only when that format really moved. */
function heldWarnings(warnings: readonly string[], before: ConfigFacts, after: ConfigFacts): string[] {
  const format = (facts: ConfigFacts, key: IdFormatChange['key']): string | null => {
    const raw = tomlGet(facts.table, `identifiers.${key}`)
    const table = key === 'req_id_format' ? PROFILE_REQ : PROFILE_TEST_ID
    return raw === undefined || raw === 'auto' ? table[facts.profile] : typeof raw === 'string' ? raw : null
  }
  return warnings.filter(warning => {
    if (/^REQ-ID format changed/u.test(warning)) return format(before, 'req_id_format') !== format(after, 'req_id_format')
    if (/^TEST-ID format changed/u.test(warning)) return format(before, 'test_id_format') !== format(after, 'test_id_format')
    return true
  })
}

/**
 * Makes the repo's .gitignore match "Keep full responses in git" the way the kit's init and upgrade
 * do (the kit applies `[prompt_log].versioned` only there). Returns the notes for the card.
 */
async function applyPromptLogIgnore(fs: ConfigFs, root: string, versioned: boolean): Promise<string[]> {
  const state = await fs.safe(root, GITIGNORE)
  if (state === 'unsafe') throw new SaveFailure(403, 'path', `${GITIGNORE} is not a plain file in this repo, so "Keep full responses in git" is not changed from here.`)
  const path = join(root, GITIGNORE)
  const bytes = state === 'ok' ? await fs.read(path) : null
  let text: string | null = null
  if (bytes !== null) {
    try { text = decoder.decode(bytes) } catch { throw new SaveFailure(409, 'unreadable', `${GITIGNORE} is not UTF-8 text, so "Keep full responses in git" is not changed from here.`) }
  }
  const next = promptLogIgnoreText(text, versioned)
  if (next !== null) await fs.write(path, encoder.encode(next))
  const now = next ?? text ?? ''
  if (!versioned) {
    return next === null ? [] : [`Added ${PROMPT_LOG_IGNORE} to ${GITIGNORE}: new responses stay on this computer. Responses committed before stay in git.`]
  }
  const notes = next === null ? [] : [`Removed ${PROMPT_LOG_IGNORE} from ${GITIGNORE}: full responses can now be committed.`]
  if (ignoreCovers(now, PROMPT_LOG_IGNORE)) notes.push(`${GITIGNORE} still ignores ${PROMPT_LOG_IGNORE} through a line Cortex did not add; edit ${GITIGNORE} to keep full responses in git.`)
  return notes
}

/**
 * Saves the per-repo settings. A11's action route calls this after its nonce, origin and approval
 * checks; no model tool reaches it. Steps, under one lock per repo:
 *   1. read the file (a plain file in the repo, never through a link: `path`); refuse a stale
 *      `hash` (`config-changed`), invalid values (`bad-values`), a key an `[[overrides]]` entry sets
 *      (`overridden`), another read-only key (`read-only`: several test results files), With
 *      workflows (`bad-values`), a profile the kit would refuse
 *      (`needs-components`: Strict with no `[[components.list]]`); answer at once when nothing changed;
 *   2. profile change: the kit's `migrate --to <profile>` (its warnings become `notes`);
 *   3. mode change: the kit's `init --mode <mode>` (records the mode) and `upgrade --apply` (adds
 *      what the mode installs);
 *   4. when a kit step rewrote the file, give it back its own line ends and byte order mark (the
 *      kit writes the platform's; with no kit step the text is edited exactly as read), write the
 *      managed keys that still differ, comment-preserving, checked first;
 *   5. "Keep full responses in git" changed: make .gitignore match it as the kit does;
 *   6. validate: `resolve --check` must not reject the file and `status` must read the gates as
 *      saved.
 * Any failure puts the previous bytes of the config, of the install record a mode change touches
 * and of .gitignore back (an install record or .gitignore the save created is removed) and answers
 * `kit-rejected` (or `edit-failed`) with the kit's message.
 */
export async function saveRepoConfig(deps: ConfigDeps, root: string, request: { values: unknown; hash?: unknown }): Promise<SaveResult> {
  const input = readValuesInput(request.values)
  if (!input.ok) return { ok: false, status: 400, code: 'bad-values', message: `The settings are not valid: ${input.message}`, restored: false }
  return serialized(root, async (): Promise<SaveResult> => {
    const path = join(root, CONFIG_FILE)
    const manifestPath = join(root, INSTALL_MANIFEST)
    const ignorePath = join(root, GITIGNORE)
    const state = await deps.fs.safe(root)
    if (state === 'unsafe') return { ok: false, status: 403, code: 'path', message: LINKED, restored: false }
    const prevBytes = state === 'ok' ? await deps.fs.read(path) : null
    if (prevBytes === null) return { ok: false, status: 409, code: 'not-set-up', message: 'This repo is not set up yet. The settings are saved when you set it up.', restored: false }
    let prevText: string
    try { prevText = decoder.decode(prevBytes) } catch { return { ok: false, status: 409, code: 'unreadable', message: `${CONFIG_FILE} is not UTF-8 text.`, restored: false } }
    if (request.hash !== undefined && request.hash !== null && request.hash !== hashOf(prevBytes)) {
      return { ok: false, status: 409, code: 'config-changed', message: 'The settings file changed since it was read. Open the settings again.', restored: false }
    }
    const current = readConfigText(prevText)
    if (current.problems.length > 0) {
      return { ok: false, status: 409, code: 'unreadable', message: `${CONFIG_FILE} has problems; fix them by hand first: ${neutralize(current.problems[0]!)}`, restored: false }
    }
    if (current.profile === 'maintainer') return { ok: false, status: 409, code: 'profile', message: `This repo uses the kit maintainer profile; edit ${CONFIG_FILE} by hand.`, restored: false }
    const desired = mergeValues(current.values, input.values)
    if (desired.mode === 'orchestrated' && current.values.mode !== 'orchestrated') {
      return { ok: false, status: 400, code: 'bad-values', message: NO_WORKFLOWS, restored: false }
    }
    const changes = diffValues(current.values, desired)
    const settings = deps.settings()
    const answer = (text: string, bytes: Uint8Array, read: ReadConfig, status: KitOutcome | null): RepoConfig =>
      repoConfigOf(read, { text, hash: hashOf(bytes), nonce: deps.nonce(root), status, now: deps.now(), settings })
    if (changes.length === 0) return { ok: true, changes: [], summary: '', notes: [], config: answer(prevText, prevBytes, current, null) }
    const locked = changes.find(change => current.overridden.includes(change.key))
    if (locked !== undefined) {
      return { ok: false, status: 409, code: 'overridden', message: `${changeLabel(locked).split(':')[0]} is set by an [[overrides]] entry in ${CONFIG_FILE}; edit that entry to change it.`, restored: false }
    }
    // Other read-only keys (several test results files): the layer edits one path, a change would drop the rest.
    const fixedKey = changes.find(change => current.readOnly[change.key] !== undefined)
    if (fixedKey !== undefined) return { ok: false, status: 409, code: 'read-only', message: current.readOnly[fixedKey.key]!, restored: false }
    const prevFacts = configFacts(prevText)
    if (desired.profile !== current.values.profile) {
      const why = profileUnavailable(prevFacts, desired.profile)
      if (why !== null) return { ok: false, status: 409, code: 'needs-components', message: why, restored: false }
    }
    const versionedChanged = changes.some(change => change.key === 'prompt_log.versioned')
    const ignoreState = await deps.fs.safe(root, GITIGNORE)
    if (versionedChanged && ignoreState === 'unsafe') {
      return { ok: false, status: 403, code: 'path', message: `${GITIGNORE} is not a plain file in this repo, so "Keep full responses in git" is not changed from here.`, restored: false }
    }
    // What a failure puts back: the config, the install record, and .gitignore (upgrade --apply and step 5 touch it).
    // A repo set up by an older kit (or by copying aidlc/ by hand) has no install record; the kit's
    // init of a mode change always writes one, so a failed save removes a record the save created.
    const manifestState = await deps.fs.safe(root, INSTALL_MANIFEST)
    const prevManifest = manifestState === 'ok' ? await deps.fs.read(manifestPath) : null
    const prevIgnore = ignoreState === 'ok' ? await deps.fs.read(ignorePath) : null
    const notes: string[] = []
    try {
      let kitWarnings: string[] = []
      if (desired.profile !== current.values.profile) {
        const migrated = await deps.kit(root, { kind: 'migrate', to: desired.profile })
        if (!migrated.ok) throw new SaveFailure(422, 'kit-rejected', `The kit could not change the profile: ${kitMessage(migrated)}`)
        kitWarnings = migrateWarnings(migrated.stdout)
      }
      if (desired.mode !== current.values.mode) {
        const recorded = await deps.kit(root, { kind: 'init', target: root, mode: desired.mode, profile: desired.profile })
        if (!recorded.ok) throw new SaveFailure(422, 'kit-rejected', `The kit could not change the mode: ${kitMessage(recorded)}`)
        const added = await deps.kit(root, { kind: 'upgrade', apply: true })
        if (!added.ok) throw new SaveFailure(422, 'kit-rejected', `The kit could not add the files of the new mode: ${kitMessage(added)}`)
      }
      // The kit steps may have rewritten the file (with the platform's line ends): edit what is there now.
      if ((await deps.fs.safe(root)) !== 'ok') throw new SaveFailure(422, 'kit-rejected', `${CONFIG_FILE} is gone or no longer a plain file after the kit ran.`)
      const midBytes = await deps.fs.read(path)
      if (midBytes === null) throw new SaveFailure(422, 'kit-rejected', `${CONFIG_FILE} is gone after the kit ran.`)
      let midRaw: string
      try { midRaw = decoder.decode(midBytes) } catch { throw new SaveFailure(422, 'kit-rejected', `The kit left ${CONFIG_FILE} as text that is not UTF-8.`) }
      // Only a kit rewrite is given the file's style back: without one (or when the kit left the
      // bytes as they were) the text is edited as read, so a file with mixed line ends keeps every
      // line that is not a managed key exactly as it was.
      const kitRan = desired.profile !== current.values.profile || desired.mode !== current.values.mode
      const midText = kitRan && !bytesEqual(midBytes, prevBytes) ? withStyleOf(midRaw, prevText) : midRaw
      const mid = readConfigText(midText)
      if (mid.values.profile !== desired.profile) throw new SaveFailure(422, 'kit-rejected', `The kit left the profile at ${mid.values.profile}.`)
      if (mid.values.mode !== desired.mode) throw new SaveFailure(422, 'kit-rejected', `The kit left the mode at ${mid.values.mode}.`)
      notes.push(...heldWarnings(kitWarnings, prevFacts, configFacts(midText)))
      const keys = CONFIG_KEYS.filter(key => !same(valueOf(mid.values, key), valueOf(desired, key)))
      let finalText = midText
      if (keys.length > 0) {
        try {
          finalText = writeManagedKeys(midText, keys, desired)
        } catch (error) {
          throw new SaveFailure(409, 'edit-failed', `${CONFIG_FILE} could not be edited safely (${error instanceof Error ? error.message : String(error)}); edit it by hand.`)
        }
      }
      // Written whenever the bytes differ, also when only the line ends the kit changed are put back.
      const finalBytes = encoder.encode(finalText)
      if (!bytesEqual(finalBytes, midBytes)) await deps.fs.write(path, finalBytes)
      if (versionedChanged) notes.push(...await applyPromptLogIgnore(deps.fs, root, desired.prompt_log.versioned))
      const checked = await deps.kit(root, { kind: 'resolve-check' })
      if (!checked.ok) throw new SaveFailure(422, 'kit-rejected', `The kit rejected the settings: ${kitMessage(checked)}`)
      const status = await deps.kit(root, { kind: 'status' }, { share: 'fresh' })
      if (!status.ok) throw new SaveFailure(422, 'kit-rejected', `The kit cannot read the settings: ${kitMessage(status)}`)
      const facts = readStatus(status.json)
      if (facts === null) throw new SaveFailure(422, 'kit-rejected', 'The kit status could not be read after the save.')
      const wrong = GATE_KEYS.find(gate => facts.gates[gate] !== undefined && facts.gates[gate] !== desired.gates[gate])
      if (wrong !== undefined) {
        throw new SaveFailure(422, 'kit-rejected', `The kit reads ${gateLabel(wrong)} checks as ${GATE_WORD[facts.gates[wrong]!]}, not ${GATE_WORD[desired.gates[wrong]]}.`)
      }
      const saved = readConfigText(finalText, { gates: facts.gates })
      return { ok: true, changes, summary: changeSummary(changes), notes, config: answer(finalText, finalBytes, saved, status) }
    } catch (error) {
      let restored = true
      try {
        if (!bytesEqual(await deps.fs.read(path), prevBytes)) await deps.fs.write(path, prevBytes)
        if (prevManifest !== null) {
          if (!bytesEqual(await deps.fs.read(manifestPath), prevManifest)) await deps.fs.write(manifestPath, prevManifest)
        } else if (manifestState === 'missing' && (await deps.fs.safe(root, INSTALL_MANIFEST)) === 'ok' && (await deps.fs.read(manifestPath)) !== null) {
          await deps.fs.remove(manifestPath)
        }
        if (ignoreState !== 'unsafe' && (await deps.fs.safe(root, GITIGNORE)) !== 'unsafe') {
          const nowIgnore = await deps.fs.read(ignorePath)
          if (prevIgnore === null) { if (nowIgnore !== null) await deps.fs.remove(ignorePath) }
          else if (!bytesEqual(nowIgnore, prevIgnore)) await deps.fs.write(ignorePath, prevIgnore)
        }
      } catch {
        restored = false
      }
      if (error instanceof SaveFailure) return { ok: false, status: error.status, code: error.code, message: error.message, restored }
      return { ok: false, status: 500, code: 'internal', message: `The settings could not be saved: ${neutralize(error instanceof Error ? error.message : String(error))}`, restored }
    }
  })
}
