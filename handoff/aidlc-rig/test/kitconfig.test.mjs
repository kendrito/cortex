// lib/kitconfig.mjs: the reader L1 and L14 use for aidlc/aidlc.config.toml (MASTER-PLAN A.8b), run against the kit's
// own config as the recorded fixture workspace has it, so every construct of the real file is covered.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { laneConfig } from '../lib/lane.mjs'
import { GATES, configDiff, entriesOf, isManaged, lightFacts, parseValue, readConfig } from '../lib/kitconfig.mjs'

const FIXTURE = join(laneConfig(1).cortex, 'integrations', 'aidlc', 'test', 'fixtures', 'workspaces', 'recorded', 'proj', 'aidlc', 'aidlc.config.toml')
const TEXT = readFileSync(FIXTURE, 'utf8')
/** The fixture with one line replaced (exactly one match required). */
const edit = (from, to) => { assert.equal(TEXT.split(from).length, 2, `one "${from}" in the fixture`); return TEXT.replace(from, to) }

test('readConfig() reads the values A.8b manages from the real kit config', () => {
  const c = readConfig(TEXT)
  assert.equal(c.get('profile'), 'standard')
  assert.equal(c.get('adoption.mode'), 'orchestrated')
  assert.deepEqual(c.get('review.human_required_gates'), [])
  assert.equal(c.get('review.design_precondition'), 'status')
  assert.equal(c.get('paths.test_results'), 'build/junit.xml')
  assert.equal(c.get('prompt_log.enabled'), true)
  assert.equal(c.get('prompt_log.versioned'), false)
  assert.equal(c.get('audit.since'), '2026-11-12')
  for (const [key] of GATES) assert.ok(['hard', 'soft', 'off'].includes(c.get(`gates.${key}`)), key)
  assert.equal(c.get('gates.validation'), 'soft')
  // literal strings keep backslashes, a multi-line array is one value, nested tables keep their full name
  assert.equal(c.get('identifiers.req_id_format'), 'REQ-\\d{3}')
  assert.equal(c.get('prompt_log.redact_patterns').length, 5)
  assert.equal(c.get('orchestration.tiers.codex.fast'), 'gpt-6-luna')
  assert.equal(c.get('no.such.key'), undefined)
})

test('parseValue() and array tables', () => {
  assert.deepEqual(parseValue('["design", "validation"]  '), ['design', 'validation'])
  assert.deepEqual(parseValue("['a#b', 'c']"), ['a#b', 'c'])
  assert.equal(parseValue('"x # not a comment"'), 'x # not a comment')
  assert.equal(parseValue('1_000'), 1000)
  const { entries } = entriesOf('[[overrides]]\nkey = "a"\n[[overrides]]\nkey = "b"  # why\n')
  assert.deepEqual([...entries.keys()], ['overrides#1.key', 'overrides#2.key'])
  assert.equal(entries.get('overrides#2.key').value, '"b"')
})

test('isManaged() is exactly the A.8b key list', () => {
  for (const id of ['profile', 'gates.intake', 'gates.audit', 'artifacts.hld', 'artifacts.review', 'review.human_required_gates', 'review.design_precondition', 'paths.test_results', 'prompt_log.enabled', 'prompt_log.versioned', 'audit.since', 'adoption.mode'])
    assert.ok(isManaged(id), id)
  for (const id of ['kit_version', 'project.name', 'paths.source', 'review.runner', 'review.model_tier', 'prompt_log.redact_patterns', 'hooks.prompt_log', 'orchestration.tiers.codex.fast', 'gates', 'gates.x.y', 'overrides#1.key'])
    assert.ok(!isManaged(id), id)
})

test('configDiff(): one gate changed with its comment kept is the only change', () => {
  const after = edit('validation     = "soft"   # G-VAL', 'validation     = "off"   # G-VAL')
  const d = configDiff(TEXT, after)
  assert.deepEqual(d.valueChanged, ['gates.validation'])
  assert.deepEqual(d.unmanaged, [])
  assert.equal(d.otherLinesSame, true)
  assert.equal(d.ok, true)
  assert.equal(readConfig(after).get('gates.validation'), 'off')
})

test('configDiff(): a managed line may drop its profile note; unmanaged keys and comments may not change', () => {
  const noted = configDiff(TEXT, edit('validation     = "soft"   # G-VAL — tagged tests ran and passed, RTM regen clean [auto→profile:standard]', 'validation     = "soft"   # G-VAL — tagged tests ran and passed, RTM regen clean'))
  assert.deepEqual(noted.valueChanged, [])
  assert.deepEqual(noted.rawChanged, ['gates.validation'])
  assert.equal(noted.ok, true)
  const name = configDiff(TEXT, edit('name        = "demo"', 'name        = "other"'))
  assert.deepEqual(name.unmanaged, ['project.name'])
  assert.equal(name.ok, false)
  const comment = configDiff(TEXT, edit('# Single source of truth for project-specific AIDLC settings.', '# rewritten'))
  assert.equal(comment.otherLinesSame, false)
  assert.equal(comment.ok, false)
  const runner = configDiff(TEXT, edit('runner     = "claude"', 'runner     = "command"'))
  assert.deepEqual(runner.unmanaged, ['review.runner'])
  const added = configDiff(TEXT, TEXT.replace(/\[gates\](\r?\n)/u, '[gates]$1extra = "x"$1'))
  assert.deepEqual(added.added, ['gates.extra'])
  assert.equal(added.ok, true)   // a managed table; the scenario still requires no added key
  // the line endings are part of "every other line as it was"
  const flipped = /\r\n/u.test(TEXT) ? TEXT.replace(/\r\n/gu, '\n') : TEXT.replace(/\n/gu, '\r\n')
  const eol = configDiff(TEXT, flipped)
  assert.equal(eol.eolSame, false)
  assert.equal(eol.ok, false)
  assert.equal(eol.otherLinesSame, true)
})

test('lightFacts(): profile minimal, mode assisted, no human-required gates, design approval off', () => {
  const light = 'profile = "minimal"\n[review]\nhuman_required_gates = []\ndesign_precondition = "off"\n[adoption]\nmode = "assisted"\n'
  assert.equal(lightFacts(light).light, true)
  assert.equal(lightFacts(light.replace('[]', '"auto"').replace('"off"', '"auto"')).light, true)   // auto resolves to none on minimal
  const std = lightFacts(TEXT)
  assert.equal(std.light, false)
  assert.deepEqual(std.why, ['profile is "standard"', '[adoption].mode is "orchestrated"', '[review].design_precondition is "status"'])
  assert.equal(lightFacts(light.replace('[]', '["design"]')).light, false)
  assert.equal(lightFacts(light.replace('"minimal"', '"standard"').replace('[]', '"auto"')).light, false)
})
