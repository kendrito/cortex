/**
 * Per-repo AIDLC settings (MASTER-PLAN A.8b), client side. The shapes, lists and validators are the
 * contract's (`src/contract/config.ts` and `src/contract/validate.ts`, A01): this file only re-exports
 * them under the names the client, the settings layer and their tests already import, so there is one
 * vocabulary and one validator (the contract's, with its caps, distinct keys, `differs` measured against
 * `presets[base]`, `overridden` inside `readOnly` and real calendar days).
 *
 *   GET  config?session=<id>                     -> RepoConfig
 *   POST config  { session, nonce, hash, values } -> ActionResult   (values: the whole RepoConfigValues)
 */

export {
  ARTIFACT_KEYS, ARTIFACT_LEVELS, CONFIG_CAPS, CONFIG_KEYS, CONFIG_MODES, CONFIG_PRESETS, CONFIG_PROFILES,
  DESIGN_PRECONDITIONS, GATE_LEVELS, PRESET_PROFILE, REVIEW_GATES,
  configValueOf, differingKeys, presetOfProfile, sameConfigValue,
  validateRepoConfig, validateRepoConfigValues,
} from '../contract/index.js'
export type {
  ArtifactKey, ArtifactLevel, ConfigKey, ConfigMode, ConfigPreset, ConfigProfile, ConfigValue,
  DesignPrecondition, GateLevel, PresetChoice, RepoConfig, RepoConfigValues, ReviewGate,
} from '../contract/index.js'
