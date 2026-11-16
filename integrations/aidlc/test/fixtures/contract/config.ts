/**
 * Per-repo settings fixtures (MASTER-PLAN A.8b): the three presets with the kit profile defaults
 * (kit/aidlc/cli/profiles.py, mirrored by the host), a Custom read of an installed repo with every host
 * extra, and the answer for a repo not set up yet.
 */

import type { ConfigPreset, RepoConfig, RepoConfigValues } from '../../../src/contract/index.js'

const MORE: Pick<RepoConfigValues, 'test_results' | 'prompt_log' | 'audit_since'> = {
  test_results: 'build/junit.xml', prompt_log: { enabled: true, versioned: false }, audit_since: '2026-11-14',
}

export const LIGHT: RepoConfigValues = {
  profile: 'minimal', mode: 'assisted',
  gates: { intake: 'off', design: 'off', planning: 'soft', implementation: 'soft', validation: 'off', integration: 'off', deployment: 'off', audit: 'soft' },
  artifacts: { hld: 'optional', lld: 'optional', adr: 'optional', runbook: 'optional', agent_manifest: 'off', hotfix: 'off', rtm: 'off', review: 'off' },
  human_required_gates: [], design_precondition: 'off', ...MORE,
}
export const BALANCED: RepoConfigValues = {
  ...LIGHT, profile: 'standard',
  gates: { intake: 'hard', design: 'soft', planning: 'hard', implementation: 'hard', validation: 'soft', integration: 'hard', deployment: 'soft', audit: 'hard' },
  artifacts: { hld: 'required', lld: 'required', adr: 'required', runbook: 'optional', agent_manifest: 'optional', hotfix: 'optional', rtm: 'required', review: 'optional' },
  design_precondition: 'status',
}
export const STRICT: RepoConfigValues = {
  ...LIGHT, profile: 'full',
  gates: { intake: 'hard', design: 'hard', planning: 'hard', implementation: 'hard', validation: 'hard', integration: 'hard', deployment: 'hard', audit: 'hard' },
  artifacts: { hld: 'required', lld: 'required', adr: 'required', runbook: 'required', agent_manifest: 'required', hotfix: 'required', rtm: 'required', review: 'required' },
  human_required_gates: ['design'], design_precondition: 'record',
}
export const PRESET_VALUES: Readonly<Record<ConfigPreset, RepoConfigValues>> = { light: LIGHT, balanced: BALANCED, strict: STRICT }

/** Light with Validation turned to Blocks and a sign-off on Implementation: Custom, two keys differ. */
export const CUSTOM: RepoConfigValues = {
  ...LIGHT, gates: { ...LIGHT.gates, validation: 'hard' }, human_required_gates: ['implementation'],
}

const clone = (values: RepoConfigValues): RepoConfigValues => structuredClone(values)
const presets = (): Record<ConfigPreset, RepoConfigValues> => ({ light: clone(LIGHT), balanced: clone(BALANCED), strict: clone(STRICT) })

/** An installed repo read as Custom, with every host extra. */
export function customConfig(over: Partial<RepoConfig> = {}): RepoConfig {
  return {
    v: 1, path: 'aidlc/aidlc.config.toml', exists: true, preset: 'custom', base: 'light',
    differs: ['gates.validation', 'human_required_gates'], values: clone(CUSTOM), presets: presets(),
    fixed: [{ label: 'Requirements folder', value: 'docs/requirements/' }, { label: 'Test ID format', value: 'TEST-\\d{4}' }],
    nonce: 'cfg-n1', hash: 'sha256:0f3a', as_of: '2026-11-14T08:00:00Z',
    overridden: ['gates.validation'],
    readOnly: {
      'gates.validation': 'Set by an [[overrides]] entry in aidlc/aidlc.config.toml; edit that entry to change it.',
      test_results: 'Several test results files are listed in aidlc/aidlc.config.toml; edit them there.',
    },
    unavailable: { strict: 'Strict numbers requirements by component. Add [[components.list]] entries to aidlc/aidlc.config.toml first.' },
    presetQuestions: { balanced: ['Change the test ID format to TEST-(UNIT|INT|E2E)-\\d{4}? Existing test tags will no longer match.'] },
    kit: { ok: true, message: null },
    defaults: { label: 'Default for new repos', profile: 'minimal', mode: 'assisted', preset: 'light' },
    ...over,
  }
}

/** An installed repo exactly on a preset, without host extras (an older host). */
export function presetConfig(preset: ConfigPreset): RepoConfig {
  return {
    v: 1, path: 'aidlc/aidlc.config.toml', exists: true, preset, base: preset, differs: [], values: clone(PRESET_VALUES[preset]),
    presets: presets(), fixed: [], nonce: 'cfg-n2', hash: 'sha256:9b1c', as_of: null,
  }
}

/** A repo not set up yet: what setup would write from the Default for new repos (Light, assisted). */
export function notSetUpConfig(): RepoConfig {
  return {
    v: 1, path: 'aidlc/aidlc.config.toml', exists: false, preset: 'light', base: 'light', differs: [], values: clone(LIGHT), presets: presets(),
    fixed: [], nonce: null, hash: null, as_of: '2026-11-14T08:00:00Z', overridden: [], readOnly: {},
    unavailable: { strict: 'Strict numbers requirements by component, and a new repo lists no components yet.' }, presetQuestions: {},
    kit: { ok: true, message: null }, defaults: { label: 'Default for new repos', profile: 'minimal', mode: 'assisted', preset: 'light' },
  }
}
