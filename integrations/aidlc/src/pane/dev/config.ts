/**
 * The scripted repo settings of the dev harness (MASTER-PLAN A.8b, owner request item 6): what the
 * fake actions answer for `loadConfig`, how `saveConfig` and `setup(preview, choice)` change it, and how
 * the snapshot's `config` block and task gates follow a saved choice, so the settings layer and the
 * off-gate drawing can be seen without a host.
 *
 * The preset tables mirror the host's (`src/host/config.ts` `presetValues`, the kit's profiles); the
 * pane-dev suite compares them so the fixture cannot drift. Pure: no timer, no I/O.
 *
 * States (`cfg=` URL parameter, `DevConfigName`):
 * - absent: the scripted runs' own settings, the ones the mockup's snapshot implies (gates of the
 *   standard profile, design approval by record, the run's mode); the snapshot stays the mockup's;
 * - `light`, `balanced`, `strict`: that preset; `custom`: Light with Validation set to Warns and a
 *   person's sign-off on Design (the Custom card selected, two "changed" dots). With any of these the
 *   snapshot's config block and the task gates follow the values (an Off gate is `off` / `skip`).
 * A repo that is not set up (the `notinit` scenario) answers what setup would write: Light, mode
 * "With agent team", no nonce and no hash, Strict unavailable (the host's `newRepoConfig`).
 * A set-up repo keeps its ID formats on auto: its read-only lines show the profile's formats and each preset of
 * another profile asks the host's ID-format questions on save (`devPresetQuestions`). Saved settings with no
 * design sign-off (`designSignoff` false: design approval Off and no sign-off on Design, as Light) make the scripted
 * general run close its design approval at once. A translation campaign always asks for its design approval under
 * every setting (A.8b exception, B.4 network consent: the one ask before any build tool or registry fetch).
 */

import { CONFIG_PRESETS, GATE_TABLE, PRESET_PROFILE, differingKeys, presetOfProfile } from '../../contract/index.js'
import type {
  AidlcSnapshot, ArtifactKey, ArtifactLevel, ConfigMode, ConfigPreset, ConfigProfile, DesignPrecondition, GateKey, GateMode,
  RepoConfig, RepoConfigValues, ReviewGate,
} from '../../contract/index.js'

export type DevConfigName = 'light' | 'balanced' | 'strict' | 'custom'
const DEV_CONFIG_NAMES: readonly DevConfigName[] = ['light', 'balanced', 'strict', 'custom']
export const isDevConfigName = (v: string): v is DevConfigName => (DEV_CONFIG_NAMES as readonly string[]).includes(v)

/** The repo-relative file the settings live in. */
const DEV_CONFIG_PATH = 'aidlc/aidlc.config.toml'

/** Kit profile gate modes (kit/aidlc/cli/profiles.py, as `src/snapshot/config.ts` PROFILE_GATES). */
export const DEV_PROFILE_GATES: Readonly<Record<ConfigProfile, Readonly<Record<GateKey, GateMode>>>> = {
  minimal: { intake: 'off', design: 'off', planning: 'soft', implementation: 'soft', validation: 'off', integration: 'off', deployment: 'off', audit: 'soft' },
  standard: { intake: 'hard', design: 'soft', planning: 'hard', implementation: 'hard', validation: 'soft', integration: 'hard', deployment: 'soft', audit: 'hard' },
  full: { intake: 'hard', design: 'hard', planning: 'hard', implementation: 'hard', validation: 'hard', integration: 'hard', deployment: 'hard', audit: 'hard' },
}
const PROFILE_ARTIFACTS: Readonly<Record<ConfigProfile, Readonly<Record<ArtifactKey, ArtifactLevel>>>> = {
  minimal: { hld: 'optional', lld: 'optional', adr: 'optional', runbook: 'optional', agent_manifest: 'off', hotfix: 'off', rtm: 'off', review: 'off' },
  standard: { hld: 'required', lld: 'required', adr: 'required', runbook: 'optional', agent_manifest: 'optional', hotfix: 'optional', rtm: 'required', review: 'optional' },
  full: { hld: 'required', lld: 'required', adr: 'required', runbook: 'required', agent_manifest: 'required', hotfix: 'required', rtm: 'required', review: 'required' },
}
const PROFILE_HUMAN: Readonly<Record<ConfigProfile, readonly ReviewGate[]>> = { minimal: [], standard: [], full: ['design'] }
const PROFILE_DESIGN: Readonly<Record<ConfigProfile, DesignPrecondition>> = { minimal: 'off', standard: 'status', full: 'record' }
const PROFILE_TEST_ID: Readonly<Record<ConfigProfile, string>> = { minimal: 'TEST-\\d{4}', standard: 'TEST-(UNIT|INT|E2E)-\\d{4}', full: 'TEST-(UNIT|INT|E2E)-(BE|FE)-\\d{4}' }
/** Requirement ID formats per profile (the kit's auto formats, as `src/snapshot/config.ts` PROFILE_REQ). */
const PROFILE_REQ: Readonly<Record<ConfigProfile, string>> = { minimal: 'REQ-\\d{3}', standard: 'REQ-\\d{3}', full: 'REQ-CSCI-\\d{2}-\\d{3}' }
/** Every preset sets the agent team mode. */
const PRESET_MODE: ConfigMode = 'assisted'

/** Why Strict cannot be the first setup (the host's words for a repo that lists no components). */
export const DEV_STRICT_NEW_REPO = `Strict numbers requirements by component, and a new repo lists no components yet. Set it up with Light or Balanced, add [[components.list]] entries to ${DEV_CONFIG_PATH}, then choose Strict.`

type More = Pick<RepoConfigValues, 'test_results' | 'prompt_log' | 'audit_since'>
/** The "More" values of the scripted repo (billing-service) and of a new one: no preset sets them. */
export const DEV_MORE: More = { test_results: 'build/junit.xml', prompt_log: { enabled: true, versioned: false }, audit_since: '2026-11-02' }

/** A preset's values, with the "More" values taken from `more` (the host's `presetValues`). */
export function devPresetValues(preset: ConfigPreset, more: More = DEV_MORE): RepoConfigValues {
  const profile = PRESET_PROFILE[preset]
  return {
    profile, mode: PRESET_MODE, gates: { ...DEV_PROFILE_GATES[profile] }, artifacts: { ...PROFILE_ARTIFACTS[profile] },
    human_required_gates: [...PROFILE_HUMAN[profile]], design_precondition: PROFILE_DESIGN[profile],
    test_results: more.test_results, prompt_log: { ...more.prompt_log }, audit_since: more.audit_since,
  }
}

const presetsFor = (v: RepoConfigValues): Record<ConfigPreset, RepoConfigValues> =>
  ({ light: devPresetValues('light', v), balanced: devPresetValues('balanced', v), strict: devPresetValues('strict', v) })

/** A deep copy (the values a caller holds never alias the store's). */
export const cloneValues = (v: RepoConfigValues): RepoConfigValues => ({
  ...v, gates: { ...v.gates }, artifacts: { ...v.artifacts }, human_required_gates: [...v.human_required_gates], prompt_log: { ...v.prompt_log },
})

/**
 * The values of a named state. `scripted` (no `cfg=`) is what the mockup's runs imply: the standard
 * gates (`mock.ts` GATES: Intake, Planning, Implementation, Integration and Audit block), design approval
 * by record, and the run's mode (`orchestrated` in the scripts, decision 10 of notes/A04.md).
 */
export function devConfigValues(name: DevConfigName | 'scripted', runMode: string = 'orchestrated'): RepoConfigValues {
  if (name === 'scripted') {
    const v = devPresetValues('balanced')
    v.design_precondition = 'record'
    v.mode = runMode === 'governance' || runMode === 'assisted' || runMode === 'orchestrated' ? runMode : 'orchestrated'
    return v
  }
  if (name !== 'custom') return devPresetValues(name)
  const v = devPresetValues('light')
  v.gates.validation = 'soft'
  v.human_required_gates = ['design']
  return v
}

/**
 * Does a run under these settings hold for the person's design approval? Yes whenever design approval is not
 * Off (`status`, as Balanced: the kit's design_approval verifier still blocks building until a sealed record exists
 * or every cited document says "Status: Approved", and the scripted design's LLD has no Status line; `record`, as
 * Strict), when Design needs a person's sign-off (Custom with a Design sign-off), and without saved settings
 * (`null`: the scripted runs, the mockup's approval flow). Only design approval Off with no Design sign-off (Light,
 * or a Custom state like it) needs none (A.8b). This only skips the general run's design approval: a translation
 * campaign always asks once (A.8b exception, B.4 network consent), whatever this answers.
 */
export const designSignoff = (v: RepoConfigValues | null): boolean =>
  v === null || v.design_precondition !== 'off' || v.human_required_gates.includes('design')

/** What a first setup writes when nothing is chosen on the setup card: Light (the default for new repos). */
export function newRepoValues(): RepoConfigValues { return devPresetValues('light', { ...DEV_MORE, audit_since: '2026-11-12' }) }

/** Read-only lines of the scripted repo ("Edit aidlc/aidlc.config.toml to change"). */
function fixedLines(v: RepoConfigValues): RepoConfig['fixed'] {
  return [
    { label: 'Source folders', value: 'src' }, { label: 'Test folders', value: 'tests' },
    { label: 'Requirements folder', value: 'docs/requirements' }, { label: 'High-level designs folder', value: 'docs/design/hld' },
    { label: 'Review records folder', value: 'aidlc/reviews/' },
    { label: 'Requirement ID format', value: PROFILE_REQ[v.profile] }, { label: 'Test ID format', value: PROFILE_TEST_ID[v.profile] },
  ]
}

/**
 * The ID-format questions each preset adds to the confirm step of a set-up repo (`RepoConfig.presetQuestions`),
 * in the host's words (`src/host/config.ts` presetIdQuestions: idFormatChanges, then confirmQuestions). The
 * scripted repo keeps both ID formats on auto (its read-only lines follow the profile), so a preset of another
 * profile moves every format its profile changes: the requirement ID question first, then the test ID one.
 */
export function devPresetQuestions(profile: ConfigProfile): Partial<Record<ConfigPreset, string[]>> {
  const out: Partial<Record<ConfigPreset, string[]>> = {}
  for (const preset of CONFIG_PRESETS) {
    const to = PRESET_PROFILE[preset]
    if (to === profile) continue
    const questions: string[] = []
    if (PROFILE_REQ[to] !== PROFILE_REQ[profile]) questions.push(`Change the requirement ID format to ${PROFILE_REQ[to]}? Existing requirement IDs and test tags will no longer match.`)
    if (PROFILE_TEST_ID[to] !== PROFILE_TEST_ID[profile]) questions.push(`Change the test ID format to ${PROFILE_TEST_ID[to]}? Existing test tags will no longer match.`)
    if (questions.length > 0) out[preset] = questions
  }
  return out
}

/**
 * A `RepoConfig` answer for these values (`GET /api/aidlc/config`). `exists` false is a repo not set up:
 * no nonce, no hash, no read-only lines, Strict unavailable. `nonce` and `hash` are the store's.
 */
export function devRepoConfig(values: RepoConfigValues, opts: { exists: boolean; nonce: string | null; hash: string | null; asOf: string | null }): RepoConfig {
  const v = cloneValues(values)
  const base = presetOfProfile(v.profile)
  const presets = presetsFor(v)
  const differs = differingKeys(v, presets[base])
  return {
    v: 1, path: DEV_CONFIG_PATH, exists: opts.exists, preset: differs.length === 0 ? base : 'custom', base, differs, values: v, presets,
    fixed: opts.exists ? fixedLines(v) : [],
    nonce: opts.exists ? opts.nonce : null, hash: opts.exists ? opts.hash : null, as_of: opts.asOf,
    overridden: [], readOnly: {}, unavailable: opts.exists ? {} : { strict: DEV_STRICT_NEW_REPO },
    // a repo not set up has nothing to migrate (the host's newRepoConfig answers none)
    presetQuestions: opts.exists ? devPresetQuestions(v.profile) : {},
    kit: { ok: true, message: null },
    defaults: { label: 'Default for new repos', profile: 'minimal', mode: 'assisted', preset: 'light' },
  }
}

/** The snapshot's `config` block for saved values (the gate modes the pane draws, Off included). */
export function configBlock(v: RepoConfigValues): NonNullable<AidlcSnapshot['config']> {
  return {
    profile: v.profile, mode: v.mode, design_approval: v.design_precondition,
    gates: GATE_TABLE.map(g => ({ key: g.key, id: g.id, label: g.label, state: v.gates[g.key] })),
  }
}
