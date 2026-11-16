// Per-repo settings in the contract (MASTER-PLAN A.8b): the vocabulary, the value helpers, the
// RepoConfig and RepoConfigValues validators, and the PaneActions methods. The type checks at the
// bottom run in `npm run typecheck`; the value checks run here.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ARTIFACT_KEYS, CONFIG_CAPS, CONFIG_KEYS, CONFIG_PRESETS, CONFIG_PROFILES, GATE_KEYS, GATE_LEVELS, MAX_PROBLEMS, PRESET_PROFILE,
  configValueOf, differingKeys, presetOfProfile, sameConfigValue, validateRepoConfig, validateRepoConfigValues,
} from '../../src/contract/index.js'
import type {
  ActionResult, ConfigKey, GateMode, PaneActions, RepoConfig, RepoConfigValues, SetupPlan, Validation,
} from '../../src/contract/index.js'
import type { RepoConfig as HostRepoConfig, RepoConfigValues as HostRepoConfigValues } from '../../src/host/config.js'
import { BALANCED, CUSTOM, LIGHT, PRESET_VALUES, STRICT, customConfig, notSetUpConfig, presetConfig } from '../fixtures/contract/config.js'

const problems = (result: Validation<unknown>): string[] => (result.ok ? [] : result.problems)
const ok = (result: Validation<unknown>, label: string): void => assert.deepEqual(problems(result), [], label)
const fails = (result: Validation<unknown>, pattern: RegExp, label: string): void => {
  assert.equal(result.ok, false, `${label}: expected a validation failure`)
  assert.ok(problems(result).some(line => pattern.test(line)), `${label}: no problem matched ${String(pattern)}: ${problems(result).join(' | ')}`)
}
/** Lets a test write a value outside the declared types. */
const loose = (value: unknown): any => value
const label = (value: unknown): string => JSON.stringify(value).slice(0, 100)

test('the vocabulary: managed keys in section order, presets and profiles one to one', () => {
  assert.equal(CONFIG_KEYS.length, 2 + GATE_KEYS.length + ARTIFACT_KEYS.length + 6)
  assert.equal(new Set(CONFIG_KEYS).size, CONFIG_KEYS.length, 'no key twice')
  assert.deepEqual(CONFIG_KEYS.slice(0, 2), ['profile', 'mode'])
  assert.deepEqual(CONFIG_KEYS.slice(2, 10), GATE_KEYS.map(key => `gates.${key}`), 'gates in lifecycle order')
  assert.deepEqual(CONFIG_KEYS.slice(10, 18), ARTIFACT_KEYS.map(key => `artifacts.${key}`))
  assert.deepEqual(CONFIG_KEYS.slice(18), ['human_required_gates', 'design_precondition', 'test_results', 'prompt_log.enabled', 'prompt_log.versioned', 'audit_since'])
  assert.deepEqual(GATE_LEVELS, ['hard', 'soft', 'off'])
  assert.deepEqual(CONFIG_PRESETS.map(preset => PRESET_PROFILE[preset]), CONFIG_PROFILES, 'Light = minimal, Balanced = standard, Strict = full')
  for (const preset of CONFIG_PRESETS) assert.equal(presetOfProfile(PRESET_PROFILE[preset]), preset)
})

test('configValueOf reads every managed key; differingKeys lists the differences in section order', () => {
  for (const key of CONFIG_KEYS) assert.notEqual(configValueOf(STRICT, key), undefined, key)
  assert.equal(configValueOf(BALANCED, 'gates.intake'), 'hard')
  assert.equal(configValueOf(BALANCED, 'artifacts.agent_manifest'), 'optional')
  assert.equal(configValueOf(LIGHT, 'prompt_log.versioned'), false)
  assert.deepEqual(configValueOf(STRICT, 'human_required_gates'), ['design'])
  assert.deepEqual(differingKeys(LIGHT, LIGHT), [])
  assert.deepEqual(differingKeys(CUSTOM, LIGHT), ['gates.validation', 'human_required_gates'])
  assert.deepEqual(differingKeys(LIGHT, { ...LIGHT, mode: 'governance', audit_since: null }), ['mode', 'audit_since'])
  assert.ok(differingKeys(LIGHT, STRICT).includes('profile'))
  assert.equal(sameConfigValue(['design', 'validation'], ['design', 'validation']), true)
  assert.equal(sameConfigValue(['design', 'validation'], ['validation', 'design']), false, 'lists compare in order')
  assert.equal(sameConfigValue([], null), false)
  assert.equal(sameConfigValue(null, null), true)
  assert.equal(sameConfigValue('off', 'off'), true)
})

test('the fixtures validate: each preset, a Custom read with every host extra, a repo not set up', () => {
  for (const [name, values] of Object.entries(PRESET_VALUES)) ok(validateRepoConfigValues(values), name)
  ok(validateRepoConfigValues(CUSTOM), 'custom values')
  ok(validateRepoConfig(customConfig()), 'custom read')
  for (const preset of CONFIG_PRESETS) ok(validateRepoConfig(presetConfig(preset)), `${preset} read without extras`)
  ok(validateRepoConfig(notSetUpConfig()), 'not set up')
  ok(validateRepoConfig(JSON.parse(JSON.stringify(customConfig())) as unknown), 'survives JSON')
  ok(validateRepoConfigValues({ ...LIGHT, mode: 'orchestrated' }), 'a repo may already use orchestrated')
  ok(validateRepoConfigValues({ ...LIGHT, audit_since: null }), 'audit rules off')
  ok(validateRepoConfigValues({ ...LIGHT, audit_since: '2028-02-29' }), 'a leap day')
  ok(validateRepoConfigValues({ ...LIGHT, test_results: '' }), 'no test results file')
  const governance = { ...LIGHT, mode: 'governance' as const }
  ok(validateRepoConfig({ ...notSetUpConfig(), values: governance, preset: 'custom', differs: ['mode'] }), 'a default mode other than assisted is Custom')
  ok(validateRepoConfig(customConfig({ overridden: ['test_results'], readOnly: undefined })), 'an older host sends overridden without readOnly')
  ok(validateRepoConfig(customConfig({ kit: { ok: false, message: 'The kit could not read the file.' } })), 'kit status failed, file read anyway')
})

test('values: every managed key is checked, and nothing else is accepted', () => {
  const wrong: [unknown, RegExp][] = [
    [{ ...LIGHT, gates: { ...LIGHT.gates, audit: 'auto' } }, /\.gates\.audit: must be one of/u],
    [{ ...LIGHT, gates: { planning: 'soft' } }, /\.gates\.intake: is required/u],
    [{ ...LIGHT, gates: { ...LIGHT.gates, review: 'soft' } }, /\.gates\.review: is not part of the contract/u],
    [{ ...LIGHT, artifacts: { ...LIGHT.artifacts, rtm: 'maybe' } }, /\.artifacts\.rtm/u],
    [{ ...LIGHT, artifacts: { ...LIGHT.artifacts, tests: 'off' } }, /\.artifacts\.tests: is not part of the contract/u],
    [{ ...LIGHT, human_required_gates: ['planning'] }, /\.human_required_gates\[0\]/u],
    [{ ...LIGHT, human_required_gates: ['design', 'design'] }, /\.human_required_gates: must not list an item twice/u],
    [{ ...LIGHT, human_required_gates: 'design' }, /\.human_required_gates: must be an array/u],
    [{ ...LIGHT, design_precondition: 'auto' }, /\.design_precondition/u],
    [{ ...LIGHT, profile: 'strict' }, /\.profile/u],
    [{ ...LIGHT, profile: 'maintainer' }, /\.profile/u],
    [{ ...LIGHT, mode: 'agents' }, /\.mode/u],
    [{ ...LIGHT, test_results: null }, /\.test_results: must be a string/u],
    [{ ...LIGHT, test_results: 'x'.repeat(CONFIG_CAPS.value + 1) }, /\.test_results: must be at most/u],
    [{ ...LIGHT, prompt_log: { enabled: true } }, /\.prompt_log\.versioned: is required/u],
    [{ ...LIGHT, prompt_log: { enabled: 'yes', versioned: false } }, /\.prompt_log\.enabled: must be a boolean/u],
    [{ ...LIGHT, audit_since: '14/11/2026' }, /\.audit_since: must be a YYYY-MM-DD date/u],
    [{ ...LIGHT, audit_since: '2026-02-30' }, /\.audit_since: must be a calendar day/u],
    [{ ...LIGHT, audit_since: '2026-13-01' }, /\.audit_since: must be a calendar day/u],
    [{ ...LIGHT, audit_since: 20261114 }, /\.audit_since: must be a YYYY-MM-DD date/u],
    [{ ...LIGHT, humanRequiredGates: [] }, /\.humanRequiredGates: is not part of the contract/u],
    [null, /must be an object/u],
    [[LIGHT], /must be an object/u],
  ]
  for (const [values, pattern] of wrong) {
    fails(validateRepoConfigValues(values), pattern, label(values))
    assert.equal(validateRepoConfig(customConfig({ values: loose(values) })).ok, false, `inside a read: ${label(values)}`)
    assert.equal(validateRepoConfig(customConfig({ presets: { ...customConfig().presets, balanced: loose(values) } })).ok, false, `as a preset: ${label(values)}`)
  }
  const { audit_since: _dropped, ...missing } = LIGHT
  fails(validateRepoConfigValues(missing), /\.audit_since: is required/u, 'audit_since missing')
  fails(validateRepoConfigValues(JSON.parse(`{"__proto__":{"x":1},${JSON.stringify(LIGHT).slice(1)}`) as unknown), /__proto__: is not part of the contract/u, 'parsed __proto__')
})

test('the envelope is checked, field by field', () => {
  const bad: [Partial<Record<keyof RepoConfig | 'version', unknown>>, RegExp][] = [
    [{ v: 2 }, /\$\.v/u], [{ path: '' }, /\$\.path: must not be empty/u], [{ exists: 'yes' }, /\$\.exists/u],
    [{ preset: 'heavy' }, /\$\.preset/u], [{ base: 'custom' }, /\$\.base/u],
    [{ differs: [1] }, /\$\.differs\[0\]/u], [{ differs: ['gates.nope'] }, /\$\.differs\[0\]/u],
    [{ differs: ['gates.validation', 'gates.validation'] }, /\$\.differs: must not list an item twice/u],
    [{ presets: { light: LIGHT, balanced: BALANCED } }, /\$\.presets\.strict: is required/u],
    [{ fixed: [{ label: 'x' }] }, /\$\.fixed\[0\]\.value: is required/u], [{ fixed: [{ label: '', value: 'v' }] }, /\$\.fixed\[0\]\.label/u],
    [{ fixed: Array.from({ length: CONFIG_CAPS.fixed + 1 }, () => ({ label: 'x', value: 'y' })) }, /\$\.fixed: must have at most/u],
    [{ nonce: '' }, /\$\.nonce/u], [{ hash: 3 }, /\$\.hash/u], [{ hash: '' }, /\$\.hash/u], [{ as_of: '2026-11-14' }, /\$\.as_of/u],
    [{ version: 1 }, /\$\.version: is not part of the contract/u],
  ]
  for (const [over, pattern] of bad) fails(validateRepoConfig({ ...customConfig(), ...over }), pattern, label(over))
  fails(validateRepoConfig(null), /must be an object/u, 'null')
  fails(validateRepoConfig([]), /must be an object/u, 'array')
})

test('the host extras are optional, and checked when present', () => {
  const bad: [Record<string, unknown>, RegExp][] = [
    [{ overridden: ['gates.review'] }, /\$\.overridden\[0\]/u], [{ overridden: 'gates.validation' }, /\$\.overridden: must be an array/u],
    [{ readOnly: { 'gates.nope': 'why' } }, /\$\.readOnly\.gates\.nope: is not a known key/u], [{ readOnly: { mode: '' } }, /\$\.readOnly\.mode: must not be empty/u],
    [{ readOnly: { mode: 1 } }, /\$\.readOnly\.mode: must be a string/u], [{ readOnly: [] }, /\$\.readOnly: must be an object/u],
    [{ unavailable: { custom: 'why' } }, /\$\.unavailable\.custom/u], [{ unavailable: { strict: '' } }, /\$\.unavailable\.strict/u],
    [{ unavailable: null }, /\$\.unavailable: must be an object/u],
    [{ presetQuestions: { strict: 'one question' } }, /\$\.presetQuestions\.strict: must be an array/u],
    [{ presetQuestions: { strict: [''] } }, /\$\.presetQuestions\.strict\[0\]/u], [{ presetQuestions: { heavy: ['q?'] } }, /\$\.presetQuestions\.heavy/u],
    [{ presetQuestions: { strict: Array.from({ length: CONFIG_CAPS.questions + 1 }, () => 'q?') } }, /\$\.presetQuestions\.strict: must have at most/u],
    [{ unavailable: { strict: 'x'.repeat(CONFIG_CAPS.reason + 1) } }, /\$\.unavailable\.strict: must be at most/u],
    [{ kit: { ok: 'yes', message: null } }, /\$\.kit\.ok/u], [{ kit: { ok: false, message: 'x'.repeat(CONFIG_CAPS.kitMessage + 1) } }, /\$\.kit\.message/u],
    [{ defaults: { label: 'Default for new repos', profile: 'minimal', mode: 'assisted', preset: 'custom' } }, /\$\.defaults\.preset/u],
    [{ defaults: { label: 'Default for new repos', profile: 'minimal', mode: 'assisted' } }, /\$\.defaults\.preset: is required/u],
  ]
  for (const [over, pattern] of bad) fails(validateRepoConfig({ ...customConfig(), ...over }), pattern, label(over))
  const bare = customConfig()
  for (const key of ['overridden', 'readOnly', 'unavailable', 'presetQuestions', 'kit', 'defaults'] as const) {
    const { [key]: _gone, ...rest } = bare
    ok(validateRepoConfig(rest), `without ${key}`)
    ok(validateRepoConfig({ ...bare, [key]: undefined }), `${key} undefined`)
  }
  ok(validateRepoConfig(customConfig({ overridden: [], readOnly: {}, unavailable: {}, presetQuestions: {} })), 'empty extras')
})

test('the read is consistent: base, presets, differs and preset agree with the values', () => {
  const cases: [RepoConfig, RegExp, string][] = [
    [customConfig({ base: 'balanced' }), /base must be light/u, 'base is not the preset of the profile'],
    [customConfig({ presets: { ...customConfig().presets, light: { ...BALANCED } } }), /presets\.light must use the minimal profile/u, 'a preset with the wrong profile'],
    [customConfig({ differs: ['gates.validation'] }), /differs must list exactly/u, 'a difference left out'],
    [customConfig({ differs: ['gates.validation', 'human_required_gates', 'mode'] }), /differs must list exactly/u, 'a difference that is not one'],
    [customConfig({ presets: { ...customConfig().presets, light: { ...LIGHT, mode: 'governance' } } }), /differs must list exactly/u, 'differs measured against presets.base'],
    [customConfig({ preset: 'light' }), /preset must be base/u, 'a preset named while values differ'],
    [{ ...presetConfig('light'), preset: 'custom' }, /preset must be base/u, 'custom with nothing different'],
    [{ ...presetConfig('light'), preset: 'balanced' }, /preset must be base/u, 'a preset other than the base'],
    [{ ...notSetUpConfig(), nonce: 'cfg-n9' }, /a repo not set up has no nonce/u, 'a nonce before setup'],
    [{ ...notSetUpConfig(), hash: 'sha256:00' }, /a repo not set up has no nonce/u, 'a hash before setup'],
    [customConfig({ overridden: ['gates.validation', 'artifacts.hld'] }), /every overridden key must be in readOnly/u, 'readOnly is the superset'],
  ]
  for (const [config, pattern, name] of cases) fails(validateRepoConfig(config), pattern, name)
  ok(validateRepoConfig(customConfig({ differs: ['human_required_gates', 'gates.validation'] })), 'differs in any order')
})

test('validation stops collecting at the problem cap', () => {
  const broken = loose({ ...customConfig(), v: 2, path: '', exists: 'no', preset: 'x', base: 'y', fixed: 'z', nonce: 1, hash: 2, as_of: 3 })
  broken.values = loose({ ...LIGHT, profile: 1, mode: 2, design_precondition: 3, test_results: 4, audit_since: 5, prompt_log: 6 })
  broken.presets = { light: {}, balanced: {}, strict: {} }
  const result = validateRepoConfig(broken)
  assert.equal(problems(result).length, MAX_PROBLEMS)
})

/** Many keys that are not part of the contract: enough to fill the problem list on their own. */
const junk = (count: number): Record<string, number> => Object.fromEntries(Array.from({ length: count }, (_, i) => [`junk${String(i)}`, i]))
/** Validates a value whose problem list is already full before a later malformed field; it must not throw. */
const saturated = (validate: (value: unknown) => Validation<unknown>, value: unknown, name: string): void => {
  assert.doesNotThrow(() => validate(value), `${name}: threw`)
  const result = validate(value)
  assert.equal(result.ok, false, `${name}: expected a validation failure`)
  assert.equal(problems(result).length, MAX_PROBLEMS, name)
}

test('a full problem list skips the cross rules instead of running them on a malformed value', () => {
  // gates fills the list (8 missing gates, 20 unknown keys); the sign-off list is then not even an array.
  saturated(validateRepoConfigValues, loose({ ...LIGHT, gates: junk(20), human_required_gates: 5 }), 'values: human_required_gates 5')
  saturated(validateRepoConfigValues, loose({ ...LIGHT, gates: junk(20), human_required_gates: null }), 'values: human_required_gates null')
  // values fills the list (9 missing keys, 25 unknown ones); the optional overridden list is then not an array.
  saturated(validateRepoConfig, loose({ ...customConfig(), values: junk(25), overridden: 5 }), 'config: overridden 5')
  saturated(validateRepoConfig, loose({ ...customConfig(), values: junk(25), overridden: { length: 2 } }), 'config: overridden object')
  // Below the cap the same malformed fields are reported, not skipped.
  fails(validateRepoConfigValues(loose({ ...LIGHT, human_required_gates: 5 })), /\$\.human_required_gates: must be an array/u, 'sign-off list alone')
  fails(validateRepoConfig(loose({ ...customConfig(), overridden: 5 })), /\$\.overridden: must be an array/u, 'overridden alone')
})

// ---- types (checked by tsc) ----

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
const typesMatch: [
  Same<HostRepoConfigValues, RepoConfigValues>,
  Same<RepoConfigValues['gates'][keyof RepoConfigValues['gates']], GateMode>,
  Same<(typeof CONFIG_KEYS)[number], ConfigKey>,
  Same<PaneActions['loadConfig'], () => Promise<RepoConfig>>,
  Same<PaneActions['saveConfig'], (config: RepoConfig, values: RepoConfigValues) => Promise<ActionResult>>,
  Same<PaneActions['setup'], (preview: boolean, choice?: RepoConfigValues) => Promise<ActionResult | SetupPlan>>,
] = [true, true, true, true, true, true]
void typesMatch

/** The host answer (A10) is a contract RepoConfig, extras included. */
const hostAnswerIsContract = (answer: HostRepoConfig): RepoConfig => answer
void hostAnswerIsContract

/** A setup written before A.8b (no choice parameter) still fits PaneActions. */
const setupWithoutChoice: PaneActions['setup'] = (_preview: boolean): Promise<ActionResult> => Promise.resolve({ ok: true, rev: 1 })
void setupWithoutChoice