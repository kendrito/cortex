// Per-repo AIDLC settings (MASTER-PLAN A.8b, OWNER-repo-settings item 1): preset matching both
// ways, the comment-preserving write of the managed keys (round trip of the kit's consumer
// template), the profile and mode change paths, rollback on a kit error, the refusals of a save,
// `GET /api/aidlc/config` answering the client's RepoConfig, the setup preview choice, the prompt
// log switch, and that no model tool reaches the save. Round s-r2: the kit's line ends put back,
// Strict refused without components, "Keep full responses in git" applied to .gitignore, a linked
// config told apart from a missing one, ID-format questions and migrate notes, a hung kit, the
// regression cases of each. Everything runs on in-memory fakes and the template is read from the
// vendored kit; only the node file system case writes, into a temporary folder it removes.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { validateRepoConfig } from '../../src/client/config.js'
import { CONFIG_CAPS, GATE_KEYS, GATE_TABLE } from '../../src/contract/index.js'
import type { GateKey, SetupPlan } from '../../src/contract/index.js'
import type { KitCallKind, KitOutcome, RunOptions } from '../../src/kit/index.js'
import { PROFILE_GATES } from '../../src/snapshot/index.js'
import {
  applyEdit, changeSummary, CONFIG_PRESETS, configFacts, configNonceId, confirmQuestions, diffValues, hashOf, idFormatChanges, localDay, loadRepoConfig,
  matchPreset, mergeValues, migrateWarnings, nodeConfigFs, presetValues, profileUnavailable, PROMPT_LOG_IGNORE, PROMPT_LOG_IGNORE_COMMENT, promptLogIgnoreText,
  readConfigText, readValuesInput, saveRepoConfig, scanStatements, STATUS_TIMEOUT_MS, TomlEditError, withStyleOf, writeManagedKeys,
  newRepoConfig, OVERRIDDEN_READ_ONLY, setupProfile, STRICT_SETUP_BALANCED, TEST_RESULTS_LIST,
  auditSinceReadOnly, capRepoConfig, readAuditSince, testResultsReadOnly,
} from '../../src/host/config.js'
import { runCommand } from '../../src/host/commands.js'
import type { ConfigDeps, ConfigFs, ConfigKitCall, FileState, RepoConfig, RepoConfigValues } from '../../src/host/config.js'
import { CORE_TOOL_NAMES } from '../../src/host/tools.js'
import { CONFIG, generalWorkspace } from '../fixtures/workspaces/general.js'
import { activeAgent, flush, generalAnswer, KIT, packageRoot, PYTHON, setupHost } from './helpers.js'

const BOM = String.fromCharCode(0xfeff)
const TEMPLATE = readFileSync(join(packageRoot(), 'kit', 'aidlc', 'templates', 'aidlc.config.toml'), 'utf8')
const MORE = { test_results: 'build/junit.xml', prompt_log: { enabled: true, versioned: false }, audit_since: null }
const ID_OF = Object.fromEntries(GATE_TABLE.map(gate => [gate.key, gate.id])) as Record<GateKey, string>

/** The template as `aidlc init` leaves it: the profile written and every `auto` resolved with the kit's mark. */
function installed(profile: 'minimal' | 'standard' | 'full', mode = 'assisted'): string {
  const values = presetValues(profile === 'minimal' ? 'light' : profile === 'standard' ? 'balanced' : 'strict', MORE)
  let section = ''
  const lines = TEMPLATE.replace(/^profile = "[^"]*"/mu, `profile = "${profile}"`).split('\n').map(line => {
    const header = /^\[([^\]]+)\]/u.exec(line)
    if (header !== null) { section = header[1]!; return line }
    const auto = /^(\w+)(\s*=\s*)"auto"(.*)$/u.exec(line)
    if (auto === null) return line
    const [, key, eq, rest] = auto as unknown as [string, string, string, string]
    let literal: string | null = null
    if (section === 'gates') literal = `"${values.gates[key as GateKey]}"`
    else if (section === 'artifacts') literal = `"${values.artifacts[key as keyof RepoConfigValues['artifacts']]}"`
    else if (section === 'review' && key === 'human_required_gates') literal = `[${values.human_required_gates.map(g => `"${g}"`).join(', ')}]`
    else if (section === 'review' && key === 'design_precondition') literal = `"${values.design_precondition}"`
    if (literal === null) return line
    const trailing = rest.trimStart().startsWith('#') ? `${rest} [auto→profile:${profile}]` : `  # [auto→profile:${profile}]`
    return `${key}${eq}${literal}${trailing}`
  })
  return lines.join('\n').replace(/^\[adoption\]\r?\n((?:#.*\r?\n|\r?\n)*)mode = "[^"]*"/mu, (_all, comments: string) => `[adoption]\n${comments}mode = "${mode}"`)
}

// ---- presets ------------------------------------------------------------------------------------

test('presets: each preset matches itself, one change makes it custom, the profile decides the base', () => {
  for (const preset of CONFIG_PRESETS) {
    const values = presetValues(preset, MORE)
    assert.deepEqual(matchPreset(values), { preset, base: preset, differs: [] })
    const changed = { ...values, gates: { ...values.gates, validation: values.gates.validation === 'off' ? 'hard' as const : 'off' as const } }
    assert.deepEqual(matchPreset(changed), { preset: 'custom', base: preset, differs: ['gates.validation'] })
    assert.deepEqual(matchPreset({ ...values, mode: 'governance' }).differs, ['mode'])
    // The "More" values are not part of a preset.
    assert.equal(matchPreset({ ...values, test_results: '', prompt_log: { enabled: false, versioned: true }, audit_since: '2026-11-14' }).preset, preset)
  }
  const light = presetValues('light', MORE)
  assert.equal(light.profile, 'minimal')
  assert.equal(light.mode, 'assisted')
  assert.deepEqual(light.human_required_gates, [])
  assert.equal(light.design_precondition, 'off')
  assert.deepEqual(GATE_KEYS.filter(gate => light.gates[gate] === 'off'), ['intake', 'design', 'validation', 'integration', 'deployment'], 'Light: five gates off')
  // Balanced values on the minimal profile are not Balanced: the base is the profile's preset.
  const balancedOnMinimal = { ...presetValues('balanced', MORE), profile: 'minimal' as const }
  const match = matchPreset(balancedOnMinimal)
  assert.equal(match.preset, 'custom')
  assert.equal(match.base, 'light')
  assert.ok(match.differs.includes('gates.intake') && !match.differs.includes('profile'))
})

test('preset matching from files: the installed template on each profile is that preset, both ways', () => {
  for (const [profile, preset] of [['minimal', 'light'], ['standard', 'balanced'], ['full', 'strict']] as const) {
    const read = readConfigText(installed(profile))
    assert.deepEqual(read.problems, [])
    assert.equal(read.values.profile, profile)
    assert.deepEqual(matchPreset(read.values), { preset, base: preset, differs: [] }, profile)
    // The raw template (every value "auto") resolves to the same values.
    const raw = readConfigText(TEMPLATE.replace(/^profile = "[^"]*"/mu, `profile = "${profile}"`).replace(/^mode = "governance"/mu, 'mode = "assisted"'))
    assert.deepEqual(raw.values.gates, PROFILE_GATES[profile])
    assert.equal(matchPreset(raw.values).preset, preset)
  }
  // The general fixture: standard with a sealed design record rule is Balanced plus one difference.
  const general = readConfigText(CONFIG)
  assert.deepEqual(matchPreset(general.values), { preset: 'custom', base: 'balanced', differs: ['design_precondition'] })
  // [[overrides]] apply on top, with their from guard, and are reported.
  const withOverride = `${installed('minimal')}\n[[overrides]]\npath = "gates.validation"\nfrom = "off"\nto = "hard"\nreason = "x"\n\n[[overrides]]\npath = "gates.audit"\nfrom = "hard"\nto = "off"\nreason = "stale"\n`
  const read = readConfigText(withOverride)
  assert.equal(read.values.gates.validation, 'hard')
  assert.equal(read.values.gates.audit, 'soft', 'a stale from guard does not apply')
  assert.deepEqual(read.overridden, ['gates.validation'])
  assert.deepEqual(read.readOnly, { 'gates.validation': OVERRIDDEN_READ_ONLY }, 'and shown read-only with the reason')
  // The kit status wins for gate states.
  assert.equal(readConfigText(installed('minimal'), { gates: { planning: 'hard' } }).values.gates.planning, 'hard')
})

// ---- the comment-preserving write -------------------------------------------------------------

/** The lines of a text with the managed key lines taken out (what must stay byte for byte). */
function unmanagedLines(text: string): string[] {
  let section = ''
  const out: string[] = []
  for (const line of text.split('\n')) {
    const header = /^\[([^\]]+)\]/u.exec(line)
    if (header !== null) section = header[1]!
    const key = /^(\w+)\s*=/u.exec(line)?.[1]
    const managed = key !== undefined && (
      section === 'gates' || section === 'artifacts' || (section === 'review' && (key === 'human_required_gates' || key === 'design_precondition'))
      || (section === 'paths' && key === 'test_results') || (section === 'prompt_log' && (key === 'enabled' || key === 'versioned'))
      || (section === 'audit' && key === 'since'))
    if (!managed) out.push(line)
  }
  return out
}

test('comment-preserving round trip of the template: only managed key lines change, comments and other lines stay', () => {
  const before = installed('minimal')
  const current = readConfigText(before).values
  const desired: RepoConfigValues = {
    ...current,
    gates: { ...current.gates, validation: 'hard', intake: 'soft', planning: 'off' },
    artifacts: { ...current.artifacts, hld: 'required', rtm: 'optional' },
    human_required_gates: ['design', 'integration'], design_precondition: 'record',
    test_results: 'reports/junit-*.xml', prompt_log: { enabled: false, versioned: true }, audit_since: '2026-11-14',
  }
  const changes = diffValues(current, desired)
  const after = writeManagedKeys(before, changes.map(change => change.key), desired)
  assert.deepEqual(readConfigText(after).values, desired, 'every managed key reads back as written')
  assert.deepEqual(unmanagedLines(after), unmanagedLines(before), 'every other line and comment is unchanged, in order')
  assert.match(after, /^validation\s+= "hard"\s+# G-VAL — tagged tests ran and passed, RTM regen clean$/mu, 'the inline comment stays, the profile mark goes')
  assert.match(after, /^planning\s+= "off"\s+# G-PLN — task schema valid, deps resolved$/mu)
  assert.match(after, /^# since = "YYYY-MM-DD"\nsince = "2026-11-14"$/mu, 'since goes under its commented example')
  // Back to the original values: the values round-trip and the profile marks return.
  const back = writeManagedKeys(after, diffValues(desired, current).map(change => change.key), current)
  assert.deepEqual(readConfigText(back).values, current)
  assert.deepEqual(unmanagedLines(back), unmanagedLines(before))
  assert.match(back, /^validation\s+= "off"\s+# G-VAL — tagged tests ran and passed, RTM regen clean \[auto→profile:minimal\]$/mu)
  assert.match(back, /^human_required_gates = \[\]\s+# \[auto→profile:minimal\]$/mu)
  assert.ok(!/^since = /mu.test(back), 'an unset since is removed')
})

test('edits keep CRLF line ends and the byte order mark; a missing table is added; a value with quotes is escaped', () => {
  const crlf = `\ufeff${installed('standard').replace(/\n/gu, '\r\n')}`
  const current = readConfigText(crlf).values
  const desired = { ...current, gates: { ...current.gates, deployment: 'off' as const }, test_results: 'out/"junit".xml' }
  const after = writeManagedKeys(crlf, ['gates.deployment', 'test_results'], desired)
  assert.equal(after.charCodeAt(0), 0xfeff)
  assert.ok(!/[^\r]\n/u.test(after), 'no bare LF line end')
  assert.equal(readConfigText(after).values.test_results, 'out/"junit".xml')
  assert.match(after, /^test_results = "out\/\\"junit\\".xml"\r$/mu)
  // A file without [audit]: the table is appended.
  const noAudit = 'schema_version = 1\nprofile = "minimal"\n\n[gates]\naudit = "soft"\n'
  const added = applyEdit(noAudit, { table: 'audit', key: 'since', value: '2026-11-14', profile: null })
  assert.equal(added, `${noAudit}\n[audit]\nsince = "2026-11-14"\n`)
  // A key missing in an existing table goes after its last key (multi-line arrays included).
  const arrays = "[prompt_log]\nredact_patterns = [\n  'a',  # one\n  'b',\n]\n\n[hooks]\nx = 1\n"
  assert.equal(applyEdit(arrays, { table: 'prompt_log', key: 'enabled', value: false, profile: null }), "[prompt_log]\nredact_patterns = [\n  'a',  # one\n  'b',\n]\nenabled = false\n\n[hooks]\nx = 1\n")
})

test('the scanner reads the whole template and every value form; text it cannot place stops the edit', () => {
  const statements = scanStatements(TEMPLATE)
  assert.ok(statements.some(s => s.kind === 'kv' && s.table === 'prompt_log' && s.key === 'redact_patterns'))
  assert.ok(statements.some(s => s.kind === 'header' && s.table === 'orchestration.tiers.claude-code'))
  const forms = `a = """x\ny"""\nb = '''z'''\nc = { d = 1, e = [1, 2] }\nf = 1979-05-27 07:32:00Z\n"g.h" = true\n[[t]]\ni = 1\n[gates]\naudit = "soft" # x\n`
  assert.deepEqual(scanStatements(forms).filter(s => s.kind === 'kv').map(s => `${s.table}|${s.key}`), ['|a', '|b', '|c', '|f', '|g.h', '@t|i', 'gates|audit'])
  assert.throws(() => scanStatements('[gates]\naudit = "soft" trailing\n'), TomlEditError)
  assert.throws(() => scanStatements('[gates\n'), TomlEditError)
  assert.throws(() => writeManagedKeys('[gates]\naudit = "soft\n', ['gates.audit'], readConfigText(installed('minimal')).values), TomlEditError)
  // A key with the same name in an array of tables is not the managed one.
  const tricky = '[[overrides]]\npath = "gates.audit"\nsince = "x"\n\n[audit]\n'
  const edited = applyEdit(tricky, { table: 'audit', key: 'since', value: '2026-01-02', profile: null })
  assert.equal(edited, '[[overrides]]\npath = "gates.audit"\nsince = "x"\n\n[audit]\nsince = "2026-01-02"\n')
})

test('readValuesInput: whole client values pass, wrong or unknown fields are refused', () => {
  const light = presetValues('light', MORE)
  const whole = readValuesInput(light)
  assert.ok(whole.ok)
  assert.deepEqual(mergeValues(readConfigText(installed('standard')).values, whole.values), light)
  const bad: unknown[] = [
    null, [], { colour: 'red' }, { profile: 'maintainer' }, { mode: 'fast' }, { gates: { intake: 'maybe' } }, { gates: { nope: 'off' } },
    { artifacts: { hld: 'yes' } }, { human_required_gates: ['intake'] }, { human_required_gates: ['design', 'design'] },
    { design_precondition: 'always' }, { test_results: '/etc/junit.xml' }, { test_results: '../x.xml' }, { test_results: 'C:/x.xml' },
    { test_results: 'a\nb' }, { prompt_log: { enabled: 'yes' } }, { prompt_log: { other: true } }, { audit_since: '2026-02-30' }, { audit_since: 5 },
  ]
  for (const value of bad) assert.equal(readValuesInput(value).ok, false, JSON.stringify(value))
  const partial = readValuesInput({ gates: { validation: 'hard' }, audit_since: '' })
  assert.ok(partial.ok)
  assert.deepEqual(partial.values, { gates: { validation: 'hard' }, audit_since: null })
})

test('change words: the card summary and the confirm questions', () => {
  const light = presetValues('light', MORE)
  const balanced = presetValues('balanced', MORE)
  const strict = presetValues('strict', MORE)
  assert.match(changeSummary(diffValues(light, balanced)), /^Preset: Balanced; Intake checks: Blocks; Design checks: Warns; Planning checks: Blocks;/u)
  assert.deepEqual(confirmQuestions(diffValues(balanced, light)), [
    'Turn off Intake checks?', 'Turn off Design checks?', 'Turn off Validation checks?', 'Turn off Integration checks?', 'Turn off Deploy readiness checks?',
    'Stop requiring design approval before building?',
  ])
  assert.deepEqual(confirmQuestions(diffValues(strict, { ...strict, human_required_gates: [] })), ['Stop requiring a sign-off for Design?'])
  assert.deepEqual(confirmQuestions(diffValues(light, strict)), [], 'turning things on needs no confirm step')
  assert.equal(changeSummary(diffValues(light, { ...light, mode: 'governance', prompt_log: { enabled: false, versioned: false }, audit_since: '2026-11-14' })),
    'Mode: Process only; Prompt log: off; Audit rules start: 2026-11-14')
})

// ---- saving -----------------------------------------------------------------------------------

const ROOT_DIR = 'C:/repo'
const FILE = `${ROOT_DIR}/aidlc/aidlc.config.toml`
const MANIFEST = `${ROOT_DIR}/aidlc/.aidlc-install.json`
const enc = new TextEncoder()
const dec = new TextDecoder('utf-8', { ignoreBOM: true })
const IGNORE = `${ROOT_DIR}/.gitignore`

class MemoryConfigFs implements ConfigFs {
  files = new Map<string, Uint8Array>()
  writes: string[] = []
  removed: string[] = []
  /** Forced states by repo-relative path (a link is 'unsafe', and then `read` answers null as the node one does). */
  states = new Map<string, FileState>()
  private key(path: string): string { return path.replace(/\\/gu, '/') }
  private linked(path: string): boolean {
    const key = this.key(path)
    return [...this.states].some(([rel, state]) => state === 'unsafe' && key === `${ROOT_DIR}/${rel}`)
  }
  async read(path: string): Promise<Uint8Array | null> {
    if (this.linked(path)) return null
    const bytes = this.files.get(this.key(path))
    return bytes === undefined ? null : new Uint8Array(bytes)
  }
  async write(path: string, bytes: Uint8Array): Promise<void> { this.writes.push(this.key(path)); this.files.set(this.key(path), new Uint8Array(bytes)) }
  async remove(path: string): Promise<void> { this.removed.push(this.key(path)); this.files.delete(this.key(path)) }
  async safe(root: string, rel = 'aidlc/aidlc.config.toml'): Promise<FileState> {
    return this.states.get(rel) ?? (this.files.has(`${this.key(root)}/${rel}`) ? 'ok' : 'missing')
  }
  text(path: string): string { return dec.decode(this.files.get(path)!) }
  set(path: string, text: string): void { this.files.set(path, enc.encode(text)) }
}

const done = (kind: string, stdout = '', json?: unknown, code = 0): KitOutcome =>
  ({ ok: true, kind: kind as KitCallKind, code, stdout, stderr: '', json, ms: 1, kit: KIT, python: PYTHON })
const refused = (kind: string, message: string, stderr = ''): KitOutcome =>
  ({ ok: false, kind: kind as KitCallKind, reason: { code: 'kit-refused', message }, code: 2, stdout: '', stderr, ms: 1, counted: false })

interface SaveRig {
  fs: MemoryConfigFs
  calls: ConfigKitCall[]
  deps: ConfigDeps
  fail: Partial<Record<string, KitOutcome>>
  /** The line end the kit writes the config with (Python writes os.linesep), or null to keep the file's. */
  kitEol: string | null
  /** True: the kit's rewrite drops a byte order mark. */
  kitDropsBom: boolean
  /** What `migrate` prints. */
  migrateOut: (to: string) => string
}

/** A repo with the installed template and a kit that acts like the real one on the config file. */
function saveRig(text = installed('minimal')): SaveRig {
  const fs = new MemoryConfigFs()
  fs.set(FILE, text)
  fs.set(MANIFEST, '{"mode": "assisted"}')
  /** The kit rewrites the whole file (universal newlines in, the platform's line separator out). */
  const kitWrite = (next: string): void => {
    let out = rig.kitDropsBom && next.startsWith(BOM) ? next.slice(1) : next
    if (rig.kitEol !== null) out = out.replace(/\r\n/gu, '\n').replace(/\n/gu, rig.kitEol)
    fs.set(FILE, out)
  }
  const rig: SaveRig = {
    fs, calls: [], fail: {}, kitEol: null, kitDropsBom: false,
    migrateOut: to => `aidlc migrate: profile -> ${to}`,
    deps: {
      settings: () => ({ profile: 'minimal', mode: 'assisted' }),
      nonce: () => 'nonce-1',
      now: () => Date.parse('2026-11-14T08:00:00.000Z'),
      fs,
      kit: async (_root, call) => {
        rig.calls.push(call)
        const failure = rig.fail[call.kind]
        if (call.kind === 'migrate') {
          // The kit rewrites the profile line (and its marked lines) before it can fail.
          kitWrite(fs.text(FILE).replace(/^profile = "[^"]*"/mu, `profile = "${call.to}"`))
          return failure ?? done('migrate', rig.migrateOut(call.to))
        }
        if (call.kind === 'init') {
          const current = fs.text(FILE)
          const bom = current.startsWith(BOM) ? BOM : ''
          kitWrite(bom + applyEdit(current.slice(bom.length), { table: 'adoption', key: 'mode', value: call.mode, profile: null }))
          fs.set(MANIFEST, JSON.stringify({ mode: call.mode }))
          return failure ?? done('init')
        }
        if (failure !== undefined) return failure
        if (call.kind === 'status') {
          const gates = readConfigText(fs.text(FILE)).values.gates
          const json = { schema_version: 1, profile: 'x', gates: Object.fromEntries(GATE_KEYS.map(key => [ID_OF[key], gates[key]])), active_tasks: [] }
          return done('status', JSON.stringify(json), json)
        }
        return done(call.kind)
      },
    },
  }
  return rig
}

/** A config that lists components (so Strict, whose numbering is csci, passes the kit's validate). */
const withComponents = (text: string): string => `${text}\n[[components.list]]\nid = 1\nname = "domain"\ndescription = "Domain models"\n`

test('save: a gate change writes one line, validates with resolve --check and status, and answers the new config', async () => {
  const rig = saveRig()
  const before = rig.fs.text(FILE)
  const current = readConfigText(before).values
  const result = await saveRepoConfig(rig.deps, ROOT_DIR, { values: { ...current, gates: { ...current.gates, validation: 'hard' } }, hash: hashOf(enc.encode(before)) })
  assert.ok(result.ok, JSON.stringify(result))
  assert.deepEqual(result.changes, [{ key: 'gates.validation', from: 'off', to: 'hard' }])
  assert.equal(result.summary, 'Validation checks: Blocks')
  assert.deepEqual(rig.calls.map(call => call.kind), ['resolve-check', 'status'])
  const after = rig.fs.text(FILE)
  const changed = before.split('\n').flatMap((line, i) => line === after.split('\n')[i] ? [] : [line])
  assert.equal(changed.length, 1, 'one line changed')
  assert.equal(result.config.preset, 'custom')
  assert.deepEqual(result.config.differs, ['gates.validation'])
  assert.equal(result.config.hash, hashOf(enc.encode(after)))
  assert.equal(validateRepoConfig(result.config).ok, true)
  // Nothing to change: no write, no kit call.
  rig.calls.length = 0
  rig.fs.writes.length = 0
  const same = await saveRepoConfig(rig.deps, ROOT_DIR, { values: readConfigText(after).values })
  assert.ok(same.ok)
  assert.deepEqual(same.changes, [])
  assert.deepEqual(rig.calls, [])
  assert.deepEqual(rig.fs.writes, [])
})

test('save: a profile change runs migrate --to first; a mode change runs init --mode then upgrade --apply', async () => {
  const rig = saveRig()
  const balanced = presetValues('balanced', readConfigText(rig.fs.text(FILE)).values)
  const result = await saveRepoConfig(rig.deps, ROOT_DIR, { values: balanced })
  assert.ok(result.ok, JSON.stringify(result))
  assert.deepEqual(rig.calls.map(call => call.kind), ['migrate', 'resolve-check', 'status'])
  assert.deepEqual(rig.calls[0], { kind: 'migrate', to: 'standard' })
  assert.equal(result.config.preset, 'balanced')
  const text = rig.fs.text(FILE)
  assert.match(text, /^profile = "standard"$/mu)
  assert.match(text, /^intake\s+= "hard"\s+# G-REQ — REQ-ID exists for the task \[auto→profile:standard\]$/mu, 'profile defaults carry the new mark, so the next migrate moves them')

  const modeRig = saveRig()
  const values = readConfigText(modeRig.fs.text(FILE)).values
  const governance = await saveRepoConfig(modeRig.deps, ROOT_DIR, { values: { ...values, mode: 'governance' } })
  assert.ok(governance.ok, JSON.stringify(governance))
  assert.deepEqual(modeRig.calls.map(call => call.kind), ['init', 'upgrade', 'resolve-check', 'status'])
  assert.deepEqual(modeRig.calls[0], { kind: 'init', target: ROOT_DIR, mode: 'governance', profile: 'minimal' })
  assert.deepEqual(modeRig.calls[1], { kind: 'upgrade', apply: true })
  assert.equal(readConfigText(modeRig.fs.text(FILE)).values.mode, 'governance')
  assert.deepEqual(governance.config.differs, ['mode'])
})

test('save: a kit error puts the previous bytes back (config and install record)', async () => {
  for (const [kind, outcome] of [
    ['resolve-check', refused('resolve-check', 'aidlc resolve: config has problems', '  - gates.audit: must be auto/off/soft/hard')],
    ['status', refused('status', 'status failed')],
    ['migrate', refused('migrate', 'kit command not allowed: migrate')],
    ['upgrade', refused('upgrade', 'upgrade failed')],
  ] as const) {
    const rig = saveRig(withComponents(installed('minimal')))
    const original = rig.fs.text(FILE)
    const manifest = rig.fs.text(MANIFEST)
    rig.fail[kind] = outcome
    const current = readConfigText(original).values
    const result = await saveRepoConfig(rig.deps, ROOT_DIR, { values: { ...presetValues('strict', current), mode: 'governance', gates: { ...presetValues('strict', current).gates, audit: 'soft' } } })
    assert.equal(result.ok, false, kind)
    assert.ok(!result.ok)
    assert.equal(result.code, 'kit-rejected', kind)
    assert.equal(result.restored, true)
    assert.equal(rig.fs.text(FILE), original, `${kind}: the config bytes are back`)
    assert.equal(rig.fs.text(MANIFEST), manifest, `${kind}: the install record is back`)
  }
  // A repo with a config but no install record (older kit, or aidlc/ copied by hand): the kit's
  // init of a mode change writes a record; when a later step fails, that record is removed.
  for (const kind of ['upgrade', 'resolve-check'] as const) {
    const rig = saveRig()
    rig.fs.files.delete(MANIFEST)
    const originalBytes = new Uint8Array(rig.fs.files.get(FILE)!)
    rig.fail[kind] = refused(kind, `${kind} failed`)
    const current = readConfigText(rig.fs.text(FILE)).values
    const result = await saveRepoConfig(rig.deps, ROOT_DIR, { values: { ...current, mode: 'governance' } })
    assert.ok(!result.ok, kind)
    assert.equal(result.code, 'kit-rejected', kind)
    assert.equal(result.restored, true, kind)
    assert.ok(rig.calls.some(call => call.kind === 'init'), `${kind}: the kit init ran and wrote a record`)
    assert.equal(rig.fs.files.has(MANIFEST), false, `${kind}: the record the save created is removed`)
    assert.deepEqual(rig.fs.removed, [MANIFEST], `${kind}: only the record is removed`)
    assert.deepEqual([...rig.fs.files.get(FILE)!], [...originalBytes], `${kind}: the config bytes are back`)
  }
  // The kit message reaches the person, neutralised.
  const rig = saveRig()
  rig.fail['resolve-check'] = refused('resolve-check', 'aidlc resolve: config has problems', '  - gates.audit: must be auto/off/soft/hard')
  const current = readConfigText(rig.fs.text(FILE)).values
  const result = await saveRepoConfig(rig.deps, ROOT_DIR, { values: { ...current, gates: { ...current.gates, audit: 'hard' } } })
  assert.ok(!result.ok)
  assert.match(result.message, /^The kit rejected the settings: aidlc resolve: config has problems: - gates\.audit: must be auto\/off\/soft\/hard$/u)
  // The kit reading a gate differently than saved is a rejection too.
  const lying = saveRig()
  const lyingText = lying.fs.text(FILE)
  lying.fail.status = done('status', '{}', { schema_version: 1, gates: { 'G-AUD': 'soft' }, active_tasks: [] })
  const values = readConfigText(lyingText).values
  const wrong = await saveRepoConfig(lying.deps, ROOT_DIR, { values: { ...values, gates: { ...values.gates, audit: 'hard' } } })
  assert.ok(!wrong.ok)
  assert.match(wrong.message, /reads Audit checks as Warns, not Blocks/u)
  assert.equal(lying.fs.text(FILE), lyingText)
})

test('save refuses a changed file, a key set by overrides, With workflows, a repo not set up and a linked file', async () => {
  const rig = saveRig()
  const values = readConfigText(rig.fs.text(FILE)).values
  const stale = await saveRepoConfig(rig.deps, ROOT_DIR, { values: { ...values, gates: { ...values.gates, audit: 'hard' } }, hash: 'sha256:old' })
  assert.ok(!stale.ok)
  assert.equal(stale.code, 'config-changed')
  assert.equal(stale.status, 409)
  const orchestrated = await saveRepoConfig(rig.deps, ROOT_DIR, { values: { ...values, mode: 'orchestrated' } })
  assert.ok(!orchestrated.ok)
  assert.match(orchestrated.message, /With workflows is not available in Cortex yet/u)
  const invalid = await saveRepoConfig(rig.deps, ROOT_DIR, { values: { gates: { audit: 'loud' } } })
  assert.ok(!invalid.ok)
  assert.equal(invalid.code, 'bad-values')
  assert.deepEqual(rig.calls, [], 'no kit call for a refused save')
  assert.deepEqual(rig.fs.writes, [], 'and no write')

  const overridden = saveRig(`${installed('minimal')}\n[[overrides]]\npath = "gates.validation"\nto = "hard"\nreason = "compliance"\n`)
  const ov = readConfigText(overridden.fs.text(FILE)).values
  const locked = await saveRepoConfig(overridden.deps, ROOT_DIR, { values: { ...ov, gates: { ...ov.gates, validation: 'off' } } })
  assert.ok(!locked.ok)
  assert.equal(locked.code, 'overridden')
  assert.match(locked.message, /^Validation checks is set by an \[\[overrides\]\] entry/u)

  const linked = saveRig()
  linked.fs.states.set('aidlc/aidlc.config.toml', 'unsafe')
  const link = await saveRepoConfig(linked.deps, ROOT_DIR, { values: { ...values, gates: { ...values.gates, audit: 'hard' } } })
  assert.ok(!link.ok)
  assert.equal(link.code, 'path', 'a link is not a repo that is not set up')
  assert.equal(link.status, 403)
  assert.deepEqual(linked.calls, [])

  const empty = saveRig()
  empty.fs.files.delete(FILE)
  const missing = await saveRepoConfig(empty.deps, ROOT_DIR, { values })
  assert.ok(!missing.ok)
  assert.equal(missing.code, 'not-set-up')
})

test('saves of one repo run one at a time', async () => {
  const rig = saveRig()
  let active = 0
  let most = 0
  const kit = rig.deps.kit
  rig.deps.kit = async (root, call, options) => {
    active += 1
    most = Math.max(most, active)
    await new Promise(resolve => setImmediate(resolve))
    try { return await kit(root, call, options) } finally { active -= 1 }
  }
  const [a, b] = await Promise.all([
    saveRepoConfig(rig.deps, ROOT_DIR, { values: { gates: { audit: 'hard' } } }),
    saveRepoConfig(rig.deps, ROOT_DIR, { values: { gates: { intake: 'soft' } } }),
  ])
  assert.ok(a.ok && b.ok)
  assert.equal(most, 1)
  const final = readConfigText(rig.fs.text(FILE)).values.gates
  assert.equal(final.audit, 'hard')
  assert.equal(final.intake, 'soft')
})

// ---- the host routes --------------------------------------------------------------------------

test('GET /api/aidlc/config answers the client RepoConfig: values, preset, differs, nonce and hash', async () => {
  const setup = await setupHost()
  const agent = setup.fake.makeAgent('s1')
  await setup.runtime.agentCreated(agent, 'new')
  const answer = await setup.fake.get('/api/aidlc/config', { session: agent.id })
  assert.equal(answer.status, 200)
  const config = answer.json as RepoConfig
  assert.equal(validateRepoConfig(config).ok, true, JSON.stringify(validateRepoConfig(config)))
  assert.equal(config.exists, true)
  assert.equal(config.path, 'aidlc/aidlc.config.toml')
  assert.equal(config.values.profile, 'standard')
  assert.equal(config.preset, 'custom')
  assert.equal(config.base, 'balanced')
  assert.deepEqual(config.differs, ['design_precondition'])
  assert.equal(config.hash, hashOf(enc.encode(CONFIG)))
  assert.equal(config.nonce, setup.runtime.nonces.of(configNonceId(setup.runtime.rootOf(agent.session)), setup.runtime.rootOf(agent.session)))
  assert.equal(config.defaults.label, 'Default for new repos')
  assert.deepEqual(config.presets.light.test_results, config.values.test_results, 'presets carry the repo own More values')
  assert.ok(config.fixed.some(line => line.label === 'Requirements folder' && line.value === 'docs/requirements/'))
  assert.deepEqual(setup.runner.calls.map(call => call.call.kind), ['status'])
  assert.equal((await setup.fake.get('/api/aidlc/config', { session: 'nobody' })).status, 404)
})

test('GET /api/aidlc/config for a repo not set up answers the Light defaults for new repos, without a nonce', async () => {
  const files = generalWorkspace()
  delete files['aidlc/aidlc.config.toml']
  const setup = await setupHost({ files })
  const agent = setup.fake.makeAgent('s1')
  await setup.runtime.agentCreated(agent, 'new')
  const config = (await setup.fake.get('/api/aidlc/config', { session: agent.id })).json as RepoConfig
  assert.equal(validateRepoConfig(config).ok, true)
  assert.equal(config.exists, false)
  assert.equal(config.preset, 'light')
  assert.deepEqual(config.differs, [])
  assert.equal(config.values.profile, 'minimal')
  assert.equal(config.values.mode, 'assisted')
  assert.deepEqual(config.values.human_required_gates, [])
  assert.equal(config.values.audit_since, localDay(setup.clock.now()), 'init writes the install day')
  assert.equal(config.nonce, null)
  assert.equal(config.hash, null)
  assert.deepEqual(Object.keys(config.unavailable), ['strict'], 'the kit template lists no components, so Strict cannot be set up')
  assert.deepEqual(config.presetQuestions, {})
  assert.deepEqual(setup.runner.calls, [], 'no kit call for a repo not set up')
})

test('GET /api/aidlc/setup preview takes the profile and mode chosen on the setup card', async () => {
  const files = generalWorkspace()
  delete files['aidlc/aidlc.config.toml']
  const dry = '  create    aidlc/README.md  - governance mode\n  create    aidlc/core/gates.yml\n'
  const setup = await setupHost({ files, answer: (ws, call) => call.kind === 'init' ? done('init', dry) : generalAnswer(ws, call) })
  const agent = setup.fake.makeAgent('s1')
  await setup.runtime.agentCreated(agent, 'new')
  const chosen = await setup.fake.get('/api/aidlc/setup', { session: agent.id, preview: 1, profile: 'standard', mode: 'governance' })
  assert.equal(chosen.status, 200)
  assert.equal((chosen.json as SetupPlan).profile, 'standard')
  assert.deepEqual((chosen.json as SetupPlan).notes, [])
  assert.deepEqual(setup.runner.calls.at(-1)!.call, { kind: 'init', target: setup.runtime.rootOf(agent.session), mode: 'governance', profile: 'standard', dryRun: true })
  // Strict chosen for a new repo previews the Balanced setup that can succeed, and says why.
  const strict = await setup.fake.get('/api/aidlc/setup', { session: agent.id, preview: 1, profile: 'full', mode: 'assisted' })
  assert.equal(strict.status, 200)
  assert.equal((strict.json as SetupPlan).profile, 'standard')
  assert.equal((strict.json as SetupPlan).notes[0], STRICT_SETUP_BALANCED)
  assert.deepEqual(setup.runner.calls.at(-1)!.call, { kind: 'init', target: setup.runtime.rootOf(agent.session), mode: 'assisted', profile: 'standard', dryRun: true })
  await setup.fake.get('/api/aidlc/setup', { session: agent.id, preview: 1, profile: 'huge', mode: 'orchestrated' })
  assert.deepEqual(setup.runner.calls.at(-1)!.call, { kind: 'init', target: setup.runtime.rootOf(agent.session), mode: 'assisted', profile: 'minimal', dryRun: true }, 'unknown values fall back to the defaults for new repos')
})

test('prompt log: a repo that turned it off gets no kit log call', async () => {
  const prompt = { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'add the export' }] } }
  const on = await setupHost()
  const onAgent = await activeAgent(on)
  on.fake.commit(onAgent.session, prompt)
  await flush(16)
  assert.equal(on.runner.calls.filter(call => call.call.kind === 'log').length, 1)

  const files = generalWorkspace()
  files['aidlc/aidlc.config.toml'] = CONFIG.replace('[prompt_log]\n', '[prompt_log]\nenabled = false\n')
  const off = await setupHost({ files })
  const offAgent = await activeAgent(off)
  off.fake.commit(offAgent.session, prompt)
  await flush(16)
  assert.equal(off.runner.calls.filter(call => call.call.kind === 'log').length, 0)
})

test('no model tool reaches the settings save', () => {
  const root = join(packageRoot(), 'src', 'host')
  const files: string[] = []
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) walk(path)
      else if (/\.tsx?$/u.test(name)) files.push(path)
    }
  }
  walk(root)
  for (const file of files) {
    const text = readFileSync(file, 'utf8')
    const rel = file.slice(root.length + 1).replace(/\\/gu, '/')
    if (rel === 'config.ts' || rel.startsWith('loop/')) continue
    assert.ok(!/saveRepoConfig\s*\(/u.test(text), `${rel} calls the save (only the loop action route may)`)
  }
  assert.ok(!/from '\.\/config\.js'/u.test(readFileSync(join(root, 'tools.ts'), 'utf8')), 'the core tools do not import the settings')
  assert.ok(CORE_TOOL_NAMES.every(name => !/config|setting/iu.test(name)))
})

// ---- round s-r2: line ends, Strict, .gitignore, links, ID formats, a hung kit -----------------

/** The lines that differ between two texts of the same length (split on LF; a CR stays with its line). */
function changedLines(before: string, after: string): string[] {
  const a = before.split('\n')
  const b = after.split('\n')
  assert.equal(b.length, a.length, 'same number of lines')
  return a.flatMap((line, i) => (line === b[i] ? [] : [`${line} => ${b[i]!}`]))
}

test('withStyleOf gives a text the line ends and byte order mark of another', () => {
  assert.equal(withStyleOf('a\r\nb\r\n', 'x\ny\n'), 'a\nb\n')
  assert.equal(withStyleOf('a\nb\n', 'x\r\ny\r\n'), 'a\r\nb\r\n')
  assert.equal(withStyleOf('a\r\nb\n', 'x\r\ny\r\nz\n'), 'a\r\nb\r\n', 'the style most line breaks use')
  assert.equal(withStyleOf('a\nb\n', `${BOM}x\ny\n`), `${BOM}a\nb\n`, 'the mark is put back')
  assert.equal(withStyleOf(`${BOM}a\nb\n`, 'x\ny\n'), 'a\nb\n', 'and not added')
  assert.equal(withStyleOf('a\r\nb', 'x'), 'a\r\nb', 'no line break to copy')
})

test('save: the kit rewrites the file with other line ends; only the managed lines differ from the original', async () => {
  // LF file, the kit writes CRLF (Windows): a profile change plus a gate change.
  const rig = saveRig()
  rig.kitEol = '\r\n'
  const before = rig.fs.text(FILE)
  assert.ok(!before.includes('\r'))
  const balanced = presetValues('balanced', readConfigText(before).values)
  const result = await saveRepoConfig(rig.deps, ROOT_DIR, { values: { ...balanced, gates: { ...balanced.gates, audit: 'hard' } } })
  assert.ok(result.ok, JSON.stringify(result))
  const after = rig.fs.text(FILE)
  assert.ok(!after.includes('\r'), 'LF again')
  assert.equal(after.split('\n').length, before.split('\n').length)
  assert.deepEqual(unmanagedLines(after.replace(/^profile = "standard"$/mu, 'profile = "minimal"')), unmanagedLines(before), 'only managed lines and the profile line differ')

  // A mode change leaves no managed key to edit: the file is still written back in its own style.
  const modeRig = saveRig()
  modeRig.kitEol = '\r\n'
  const original = modeRig.fs.text(FILE)
  const values = readConfigText(original).values
  const mode = await saveRepoConfig(modeRig.deps, ROOT_DIR, { values: { ...values, mode: 'governance' } })
  assert.ok(mode.ok, JSON.stringify(mode))
  const modeAfter = modeRig.fs.text(FILE)
  assert.ok(!modeAfter.includes('\r'))
  const changed = changedLines(original, modeAfter)
  assert.equal(changed.length, 1, changed.join(' | '))
  assert.match(changed[0]!, /^mode = "assisted".* => mode = "governance"/u)
  assert.ok(modeRig.fs.writes.includes(FILE), 'written although no managed key was left to change')

  // CRLF file, the kit writes LF (elsewhere): CRLF stays, only managed lines differ.
  const crlf = installed('minimal').replace(/\n/gu, '\r\n')
  const crlfRig = saveRig(crlf)
  crlfRig.kitEol = '\n'
  const crlfValues = readConfigText(crlf).values
  const crlfResult = await saveRepoConfig(crlfRig.deps, ROOT_DIR, { values: { ...crlfValues, mode: 'governance', gates: { ...crlfValues.gates, validation: 'hard' } } })
  assert.ok(crlfResult.ok, JSON.stringify(crlfResult))
  const crlfAfter = crlfRig.fs.text(FILE)
  assert.ok(!/[^\r]\n/u.test(crlfAfter), 'no bare LF line end')
  const crlfChanged = changedLines(crlf, crlfAfter)
  assert.equal(crlfChanged.length, 2, crlfChanged.join(' | '))
  assert.ok(crlfChanged.some(line => line.startsWith('mode = ')) && crlfChanged.some(line => line.startsWith('validation ')))
})

test('save: a byte order mark survives the kit and the save, and the GET hash is of the real bytes', async () => {
  const rig = saveRig(`${BOM}${installed('minimal')}`)
  rig.kitDropsBom = true
  const loaded = await loadRepoConfig(rig.deps, ROOT_DIR)
  assert.ok(loaded.ok)
  assert.equal(loaded.config.hash, hashOf(rig.fs.files.get(FILE)!))
  const values = readConfigText(rig.fs.text(FILE)).values
  const gate = await saveRepoConfig(rig.deps, ROOT_DIR, { values: { ...values, gates: { ...values.gates, audit: 'hard' } }, hash: loaded.config.hash })
  assert.ok(gate.ok, JSON.stringify(gate))
  assert.deepEqual([...rig.fs.files.get(FILE)!.slice(0, 3)], [0xef, 0xbb, 0xbf], 'a plain edit keeps the mark')
  const mode = await saveRepoConfig(rig.deps, ROOT_DIR, { values: { ...values, gates: { ...values.gates, audit: 'hard' }, mode: 'governance' } })
  assert.ok(mode.ok, JSON.stringify(mode))
  assert.deepEqual([...rig.fs.files.get(FILE)!.slice(0, 3)], [0xef, 0xbb, 0xbf], 'and so does a kit rewrite that dropped it')
})

test('Strict needs a components list: a save is refused before any kit call, and GET shows Strict as unavailable', async () => {
  const rig = saveRig()
  const before = rig.fs.text(FILE)
  const strict = presetValues('strict', readConfigText(before).values)
  const refusedStrict = await saveRepoConfig(rig.deps, ROOT_DIR, { values: strict })
  assert.ok(!refusedStrict.ok)
  assert.equal(refusedStrict.code, 'needs-components')
  assert.equal(refusedStrict.status, 409)
  assert.equal(refusedStrict.restored, false)
  assert.match(refusedStrict.message, /^Strict numbers requirements by component, and this repo lists no components yet\./u)
  assert.ok(!/python|aidlc\/cli|retrofit|`/u.test(refusedStrict.message), 'plain words, no kit command')
  assert.deepEqual(rig.calls, [], 'no kit call')
  assert.deepEqual(rig.fs.writes, [], 'nothing written')
  assert.equal(rig.fs.text(FILE), before)

  const loaded = await loadRepoConfig(rig.deps, ROOT_DIR)
  assert.ok(loaded.ok)
  assert.deepEqual(loaded.config.unavailable, { strict: refusedStrict.message })
  assert.equal(validateRepoConfig(loaded.config).ok, true)

  // With a component list Strict is offered and saves through migrate.
  const listed = saveRig(withComponents(installed('minimal')))
  const listedLoad = await loadRepoConfig(listed.deps, ROOT_DIR)
  assert.ok(listedLoad.ok)
  assert.deepEqual(listedLoad.config.unavailable, {})
  // The GET asked the kit for status; only the save's calls count below.
  listed.calls.length = 0
  const saved = await saveRepoConfig(listed.deps, ROOT_DIR, { values: strict })
  assert.ok(saved.ok, JSON.stringify(saved))
  assert.deepEqual(listed.calls.map(call => call.kind), ['migrate', 'resolve-check', 'status'])
  assert.deepEqual(listed.calls[0], { kind: 'migrate', to: 'full' })
  assert.equal(readConfigText(listed.fs.text(FILE)).values.profile, 'full')

  // Numbering that does not move with the profile decides by itself; a marked double-quoted one moves.
  const numbering = (line: string): string | undefined =>
    profileUnavailable(configFacts(installed('minimal').replace(/^numbering = "auto"/mu, line)), 'full') ?? undefined
  assert.equal(numbering('numbering = "simple"'), undefined, 'a hand-set simple numbering stays')
  assert.match(numbering('numbering = "simple"  # [auto→profile:minimal]') ?? '', /lists no components/u)
  assert.equal(numbering("numbering = 'simple'  # [auto→profile:minimal]"), undefined, 'migrate keeps a single-quoted value')
  assert.equal(profileUnavailable(configFacts(installed('minimal')), 'standard'), null, 'Balanced numbers simply')
  // A repo not set up: the template lists no components.
  assert.match(profileUnavailable(null, 'full') ?? '', /^Strict numbers requirements by component, and a new repo lists no components yet\./u)
})

test('Keep full responses in git changes .gitignore the way the kit does; a failed save puts .gitignore back', async () => {
  const kitBlock = `${PROMPT_LOG_IGNORE_COMMENT}\n${PROMPT_LOG_IGNORE}\n`
  const sessions = '# AIDLC: the per-session prompt index stays local (`aidlc log rollup`)\naidlc/prompt/sessions/\n'
  const rig = saveRig()
  rig.fs.set(IGNORE, `node_modules/\n${kitBlock}${sessions}`)
  const values = readConfigText(rig.fs.text(FILE)).values
  const on = await saveRepoConfig(rig.deps, ROOT_DIR, { values: { ...values, prompt_log: { ...values.prompt_log, versioned: true } } })
  assert.ok(on.ok, JSON.stringify(on))
  assert.equal(rig.fs.text(IGNORE), `node_modules/\n${sessions}`, 'only the kit line and its comment go')
  assert.deepEqual(on.notes, [`Removed ${PROMPT_LOG_IGNORE} from .gitignore: full responses can now be committed.`])
  assert.equal(readConfigText(rig.fs.text(FILE)).values.prompt_log.versioned, true)
  const off = await saveRepoConfig(rig.deps, ROOT_DIR, { values: { ...values, prompt_log: { ...values.prompt_log, versioned: false } } })
  assert.ok(off.ok, JSON.stringify(off))
  assert.equal(rig.fs.text(IGNORE), `node_modules/\n${sessions}${kitBlock}`, 'the kit lines are appended again')
  assert.match(off.notes[0] ?? '', /^Added aidlc\/prompt\/responses\/ to \.gitignore: /u)

  // No .gitignore yet: turning it off creates one with the kit lines.
  const fresh = saveRig(installed('minimal').replace(/^versioned = false$/mu, 'versioned = true'))
  const freshValues = readConfigText(fresh.fs.text(FILE)).values
  assert.equal(freshValues.prompt_log.versioned, true)
  const created = await saveRepoConfig(fresh.deps, ROOT_DIR, { values: { ...freshValues, prompt_log: { ...freshValues.prompt_log, versioned: false } } })
  assert.ok(created.ok, JSON.stringify(created))
  assert.equal(fresh.fs.text(IGNORE), kitBlock)

  // A failed save puts the previous .gitignore back, and removes one it created.
  for (const prior of [`node_modules/\n${kitBlock}`, null]) {
    const failing = saveRig(prior === null ? installed('minimal').replace(/^versioned = false$/mu, 'versioned = true') : undefined)
    if (prior !== null) failing.fs.set(IGNORE, prior)
    failing.fail['resolve-check'] = refused('resolve-check', 'aidlc resolve: config has problems')
    const current = readConfigText(failing.fs.text(FILE)).values
    const result = await saveRepoConfig(failing.deps, ROOT_DIR, { values: { ...current, prompt_log: { ...current.prompt_log, versioned: !current.prompt_log.versioned } } })
    assert.ok(!result.ok)
    assert.equal(result.restored, true)
    if (prior === null) assert.equal(failing.fs.files.has(IGNORE), false, 'the created .gitignore is removed')
    else assert.equal(failing.fs.text(IGNORE), prior, 'the previous .gitignore bytes are back')
  }

  // A linked .gitignore is not changed from here; nothing runs.
  const linked = saveRig()
  linked.fs.states.set('.gitignore', 'unsafe')
  const linkedValues = readConfigText(linked.fs.text(FILE)).values
  const refusal = await saveRepoConfig(linked.deps, ROOT_DIR, { values: { ...linkedValues, prompt_log: { ...linkedValues.prompt_log, versioned: true } } })
  assert.ok(!refusal.ok)
  assert.equal(refusal.code, 'path')
  assert.deepEqual(linked.calls, [])
  assert.deepEqual(linked.fs.writes, [])

  // A line Cortex did not add keeps ignoring the bodies: the note says so.
  const own = saveRig()
  own.fs.set(IGNORE, '/aidlc/prompt/responses\n')
  const ownValues = readConfigText(own.fs.text(FILE)).values
  const kept = await saveRepoConfig(own.deps, ROOT_DIR, { values: { ...ownValues, prompt_log: { ...ownValues.prompt_log, versioned: true } } })
  assert.ok(kept.ok)
  assert.equal(own.fs.text(IGNORE), '/aidlc/prompt/responses\n', 'a line the person wrote stays')
  assert.match(kept.notes.join(' '), /still ignores aidlc\/prompt\/responses\/ through a line Cortex did not add/u)
})

test('promptLogIgnoreText matches the kit lines: append with the file line ends, remove only the kit line and its comment', () => {
  assert.equal(promptLogIgnoreText(null, true), null)
  assert.equal(promptLogIgnoreText(null, false), `${PROMPT_LOG_IGNORE_COMMENT}\n${PROMPT_LOG_IGNORE}\n`)
  assert.equal(promptLogIgnoreText('dist', false), `dist\n${PROMPT_LOG_IGNORE_COMMENT}\n${PROMPT_LOG_IGNORE}\n`, 'a missing last line end is added first')
  assert.equal(promptLogIgnoreText('dist\r\n', false), `dist\r\n${PROMPT_LOG_IGNORE_COMMENT}\r\n${PROMPT_LOG_IGNORE}\r\n`)
  assert.equal(promptLogIgnoreText('aidlc/prompt/responses\n', false), null, 'a covering line is enough (the kit accepts it)')
  assert.equal(promptLogIgnoreText(`a\r\n${PROMPT_LOG_IGNORE_COMMENT}\r\n${PROMPT_LOG_IGNORE}\r\nb\r\n`, true), 'a\r\nb\r\n')
  assert.equal(promptLogIgnoreText(`# mine\n${PROMPT_LOG_IGNORE}\n`, true), '# mine\n', 'a comment that is not the kit one stays')
  assert.equal(promptLogIgnoreText('dist\n', true), null)
})

test('a linked config file answers path on GET (403) and on a save, never not set up', async () => {
  const rig = saveRig()
  rig.fs.states.set('aidlc/aidlc.config.toml', 'unsafe')
  const loaded = await loadRepoConfig(rig.deps, ROOT_DIR)
  assert.ok(!loaded.ok)
  assert.equal(loaded.code, 'path')
  assert.equal(loaded.status, 403)
  const saved = await saveRepoConfig(rig.deps, ROOT_DIR, { values: { gates: { audit: 'hard' } } })
  assert.ok(!saved.ok)
  assert.equal(saved.code, 'path')
  assert.equal(saved.status, 403)
  assert.deepEqual(rig.calls, [])
  assert.deepEqual(rig.fs.writes, [])

  // Through the host route.
  const link: ConfigFs = { read: async () => null, write: async () => undefined, remove: async () => undefined, safe: async (): Promise<FileState> => 'unsafe' }
  const setup = await setupHost({ deps: { configFs: link } })
  const agent = setup.fake.makeAgent('s1')
  await setup.runtime.agentCreated(agent, 'new')
  const answer = await setup.fake.get('/api/aidlc/config', { session: agent.id })
  assert.equal(answer.status, 403)
  assert.equal((answer.json as { code: string }).code, 'path')
})

test('the node settings file system tells a plain file, a missing one and a link apart', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-config-'))
  try {
    const fs = nodeConfigFs()
    const repo = join(dir, 'repo')
    mkdirSync(join(repo, 'aidlc'), { recursive: true })
    assert.equal(await fs.safe(repo), 'missing')
    assert.equal(await fs.safe(join(dir, 'nowhere')), 'missing')
    writeFileSync(join(repo, 'aidlc', 'aidlc.config.toml'), 'profile = "minimal"\n')
    assert.equal(await fs.safe(repo), 'ok')
    assert.equal(await fs.safe(repo, '.gitignore'), 'missing')
    await fs.write(join(repo, '.gitignore'), new TextEncoder().encode('x\n'))
    assert.equal(await fs.safe(repo, '.gitignore'), 'ok')
    await fs.remove(join(repo, '.gitignore'))
    await fs.remove(join(repo, '.gitignore'))
    assert.equal(await fs.safe(repo, '.gitignore'), 'missing', 'removed, and a second remove is no error')

    // A linked aidlc folder (a junction on Windows, which needs no extra rights): the file is not the repo's own.
    const other = join(dir, 'other')
    mkdirSync(join(other, 'aidlc'), { recursive: true })
    writeFileSync(join(other, 'aidlc', 'aidlc.config.toml'), 'profile = "minimal"\n')
    const viaFolder = join(dir, 'via-folder')
    mkdirSync(viaFolder)
    symlinkSync(join(other, 'aidlc'), join(viaFolder, 'aidlc'), 'junction')
    assert.equal(await fs.safe(viaFolder), 'unsafe')

    // A folder where the file should be.
    const folder = join(dir, 'folder')
    mkdirSync(join(folder, 'aidlc', 'aidlc.config.toml'), { recursive: true })
    assert.equal(await fs.safe(folder), 'unsafe')

    // A linked file (Windows needs the symlink right; without it this part is skipped).
    const viaFile = join(dir, 'via-file')
    mkdirSync(join(viaFile, 'aidlc'), { recursive: true })
    let linked = true
    try { symlinkSync(join(other, 'aidlc', 'aidlc.config.toml'), join(viaFile, 'aidlc', 'aidlc.config.toml'), 'file') } catch { linked = false }
    if (linked) {
      assert.equal(await fs.safe(viaFile), 'unsafe')
      assert.equal(await fs.read(join(viaFile, 'aidlc', 'aidlc.config.toml')), null)
    } else {
      t.diagnostic('file links cannot be made here; the linked-file case was skipped')
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a profile change asks before it moves an ID format, and the kit migrate warnings that hold come back as notes', async () => {
  // installed() leaves the identifiers "auto": Light to Balanced moves the test ID format, not the requirement one.
  const auto = configFacts(installed('minimal'))
  const testFormat = { key: 'test_id_format', from: String.raw`TEST-\d{4}`, to: String.raw`TEST-(UNIT|INT|E2E)-\d{4}` }
  assert.deepEqual(idFormatChanges(auto, 'standard'), [testFormat])
  assert.deepEqual(idFormatChanges(auto, 'minimal'), [])
  assert.deepEqual(idFormatChanges(auto, 'full').map(change => change.key), ['req_id_format', 'test_id_format'])
  assert.deepEqual(confirmQuestions([], idFormatChanges(auto, 'standard')), [String.raw`Change the test ID format to TEST-(UNIT|INT|E2E)-\d{4}? Existing test tags will no longer match.`])
  assert.match(confirmQuestions([], idFormatChanges(auto, 'full'))[0] ?? '', /^Change the requirement ID format to REQ-CSCI-.*\? Existing requirement IDs and test tags will no longer match\.$/u)
  // The kit resolve writes regexes single-quoted, and migrate resets only double-quoted marked lines: such a format stays.
  const withTestLine = (line: string): ReturnType<typeof configFacts> => configFacts(installed('minimal').replace(/^test_id_format = "auto"/mu, line))
  assert.deepEqual(idFormatChanges(withTestLine(String.raw`test_id_format = 'TEST-\d{4}'  # [auto→profile:minimal]`), 'standard'), [])
  assert.deepEqual(idFormatChanges(withTestLine(String.raw`test_id_format = "TEST-\\d{4}"  # [auto→profile:minimal]`), 'standard'), [testFormat])
  assert.deepEqual(idFormatChanges(withTestLine(String.raw`test_id_format = "TEST-\\d{4}"`), 'standard'), [], 'a hand-set format stays')

  // GET carries the questions per preset.
  const rig = saveRig(withComponents(installed('minimal')))
  const loaded = await loadRepoConfig(rig.deps, ROOT_DIR)
  assert.ok(loaded.ok)
  assert.deepEqual(Object.keys(loaded.config.presetQuestions), ['balanced', 'strict'])
  assert.equal(loaded.config.presetQuestions.strict?.length, 2)

  // The save returns the kit migrate warnings that hold, neutralised, without the advice to run a kit command.
  const kitOut = (to: string): string => [
    '', `aidlc migrate: profile minimal -> ${to}`, "  reset 3 resolved value(s) to 'auto'", '  re-resolved against profile defaults', '', 'WARNINGS:',
    String.raw`  - TEST-ID format changed: 'TEST-\\d{4}' -> 'TEST-(UNIT|INT|E2E)-\\d{4}'`, '      Existing TEST-IDs may not match. Renumber manually.', '',
    'Run `python aidlc/cli check` to see what is now failing.', '',
  ].join('\n')
  rig.migrateOut = kitOut
  const balanced = presetValues('balanced', readConfigText(rig.fs.text(FILE)).values)
  const saved = await saveRepoConfig(rig.deps, ROOT_DIR, { values: balanced })
  assert.ok(saved.ok, JSON.stringify(saved))
  assert.equal(saved.notes.length, 1)
  assert.match(saved.notes[0]!, /^TEST-ID format changed: .* Existing TEST-IDs may not match\. Renumber manually\.$/u)
  assert.ok(!saved.notes.join(' ').includes('python'))
  // A format that did not move (single-quoted, kept by migrate): the kit warning about it is dropped.
  const keptRig = saveRig(installed('minimal').replace(/^test_id_format = "auto"/mu, String.raw`test_id_format = 'TEST-\d{4}'  # [auto→profile:minimal]`))
  keptRig.migrateOut = kitOut
  const keptSave = await saveRepoConfig(keptRig.deps, ROOT_DIR, { values: presetValues('balanced', readConfigText(keptRig.fs.text(FILE)).values) })
  assert.ok(keptSave.ok, JSON.stringify(keptSave))
  assert.deepEqual(keptSave.notes, [])
  // The parser itself: entries with their continuation lines, nothing without a WARNINGS block.
  assert.deepEqual(migrateWarnings('aidlc migrate: already on profile=minimal; nothing to do\n'), [])
  assert.deepEqual(migrateWarnings('WARNINGS:\r\n  - REQ-ID format changed: a -> b\r\n      Existing REQ definitions and test tags will not match the new\r\n      regex.\r\n  - TEST-ID format changed: c -> d\r\n'), [
    'REQ-ID format changed: a -> b Existing REQ definitions and test tags will not match the new regex.', 'TEST-ID format changed: c -> d',
  ])
})

test('GET /api/aidlc/config answers within its bound when the kit hangs: the file values with kit.ok false', async () => {
  const rig = saveRig()
  let seen: RunOptions | undefined
  rig.deps.kit = (_root, _call, options) => { seen = options; return new Promise<KitOutcome>(() => undefined) }
  const started = Date.now()
  const loaded = await loadRepoConfig(rig.deps, ROOT_DIR, { statusTimeoutMs: 50 })
  assert.ok(Date.now() - started < 2_000, 'answered within the bound')
  assert.ok(loaded.ok)
  assert.equal(loaded.config.kit.ok, false)
  assert.match(loaded.config.kit.message ?? '', /did not answer within 1 s \(status\)/u)
  assert.deepEqual(loaded.config.values, readConfigText(rig.fs.text(FILE)).values, 'the file values')
  assert.equal(seen?.timeoutMs, 50, 'the kit call carries the bound as its own timeout')
  assert.equal(seen?.signal?.aborted, true, 'and is cancelled when the bound passes')
  // The default bound is short, and a normal status joins a flight with that timeout.
  assert.ok(STATUS_TIMEOUT_MS <= 5_000)
  const normal = saveRig()
  const kit = normal.deps.kit
  let options: RunOptions | undefined
  normal.deps.kit = (root, call, given) => { options = given; return kit(root, call, given) }
  const answer = await loadRepoConfig(normal.deps, ROOT_DIR)
  assert.ok(answer.ok)
  assert.equal(answer.config.kit.ok, true)
  assert.equal(options?.timeoutMs, STATUS_TIMEOUT_MS)
  assert.equal(options?.share, 'join')
})

// ---- round s-r3: mixed line ends, Strict as the default for new repos, several result files ---

test('save with no kit step on a file with mixed line ends changes only the managed line, byte for byte', async () => {
  const lines = installed('minimal').split('\n')
  // Every third line (and the validation line) ends CRLF, the rest LF: LF is the majority style.
  const mixed = lines.map((line, i) => (i === lines.length - 1 || !(i % 3 === 0 || /^validation\s/u.test(line)) ? line : `${line}\r`)).join('\n')
  const crlf = mixed.split('\r\n').length - 1
  const lf = mixed.split('\n').length - 1 - crlf
  assert.ok(crlf > 0 && lf > crlf, 'a mixed file with an LF majority')
  const rig = saveRig(mixed)
  rig.kitEol = '\r\n'
  const values = readConfigText(mixed).values
  const result = await saveRepoConfig(rig.deps, ROOT_DIR, { values: { ...values, gates: { ...values.gates, validation: 'hard' } }, hash: hashOf(enc.encode(mixed)) })
  assert.ok(result.ok, JSON.stringify(result))
  assert.deepEqual(rig.calls.map(call => call.kind), ['resolve-check', 'status'], 'no kit step rewrote the file')
  const after = rig.fs.text(FILE)
  const changed = changedLines(mixed, after)
  assert.equal(changed.length, 1, changed.join(' | '))
  assert.match(changed[0]!, /^validation\s+= "off".*\r => validation\s+= "hard".*\r$/u, 'the gate line keeps its own CRLF')
  // Every other line, its line end included, is the one that was read.
  const before = mixed.split('\n')
  const now = after.split('\n')
  assert.deepEqual(now.filter((_line, i) => !/^validation\s/u.test(before[i]!)), before.filter(line => !/^validation\s/u.test(line)))
  assert.equal(after.split('\r\n').length - 1, crlf, 'no line end restyled')
})

test('Strict as the default for new repos sets a new repo up as Balanced: the GET values, the preview and /aidlc init agree', async () => {
  assert.deepEqual(setupProfile('full'), { profile: 'standard', note: STRICT_SETUP_BALANCED })
  assert.deepEqual(setupProfile('minimal'), { profile: 'minimal', note: null })
  assert.deepEqual(setupProfile('standard'), { profile: 'standard', note: null })
  assert.match(STRICT_SETUP_BALANCED, /^Strict numbers requirements by component, and a new repo lists no components yet, so it is set up with Balanced\./u)

  const now = Date.parse('2026-11-14T08:00:00.000Z')
  const config = newRepoConfig({ profile: 'full', mode: 'assisted' }, now)
  assert.equal(validateRepoConfig(config).ok, true, JSON.stringify(validateRepoConfig(config)))
  assert.equal(config.values.profile, 'standard')
  assert.equal(config.preset, 'balanced', 'the preselected preset is one the setup card offers')
  assert.equal(config.base, 'balanced')
  assert.deepEqual(config.differs, [])
  assert.ok(config.unavailable.strict !== undefined, 'Strict stays unavailable for a new repo')
  assert.deepEqual(config.values, newRepoConfig({ profile: 'standard', mode: 'assisted' }, now).values)
  assert.deepEqual(config.defaults, { label: 'Default for new repos', profile: 'full', mode: 'assisted', preset: 'strict' }, 'the setting keeps its value')

  const files = generalWorkspace()
  delete files['aidlc/aidlc.config.toml']
  const dry = '  create    aidlc/README.md  - assisted mode\n  create    aidlc/core/gates.yml\n'
  const setup = await setupHost({
    files, settings: { profile: 'full' },
    answer: (ws, call) => call.kind === 'init' ? done('init', call.dryRun === true ? dry : 'installed 250 kit files') : generalAnswer(ws, call),
  })
  const agent = setup.fake.makeAgent('s1')
  await setup.runtime.agentCreated(agent, 'new')
  const root = setup.runtime.rootOf(agent.session)

  const got = (await setup.fake.get('/api/aidlc/config', { session: agent.id })).json as RepoConfig
  assert.equal(got.exists, false)
  assert.equal(got.preset, 'balanced')
  assert.equal(got.values.profile, 'standard')
  assert.equal(got.defaults.profile, 'full')

  const preview = await setup.fake.get('/api/aidlc/setup', { session: agent.id, preview: 1 })
  assert.equal(preview.status, 200)
  const plan = preview.json as SetupPlan
  assert.equal(plan.profile, 'standard')
  assert.equal(plan.notes[0], STRICT_SETUP_BALANCED)
  assert.deepEqual(setup.runner.calls.at(-1)!.call, { kind: 'init', target: root, mode: 'assisted', profile: 'standard', dryRun: true })

  const text = await runCommand('init', agent, setup.runtime.commandOps(), setup.runtime.registries)
  assert.ok(text.text.includes(`Note: ${STRICT_SETUP_BALANCED}`), text.text)
  assert.match(text.text, /Profile standard, mode assisted\./u)
  const applied = await runCommand('init apply', agent, setup.runtime.commandOps(), setup.runtime.registries)
  assert.equal(applied.kind, 'success', applied.text)
  assert.ok(applied.text.includes(STRICT_SETUP_BALANCED), applied.text)
  assert.deepEqual(setup.runner.calls.filter(c => c.call.kind === 'init' && c.call.dryRun !== true).map(c => c.call), [{ kind: 'init', target: root, mode: 'assisted', profile: 'standard' }])
  assert.ok(setup.runner.calls.every(c => c.call.kind !== 'init' || c.call.profile === 'standard'), 'the kit is never asked for init --profile full')
})

test('several test results files: the key is read-only, a gate save keeps the list, a change is refused before any kit call', async () => {
  const list = 'test_results = ["build/junit.xml", "build/e2e.xml"]'
  const text = installed('minimal').replace('test_results = "build/junit.xml"', list)
  assert.notEqual(text, installed('minimal'))
  const read = readConfigText(text)
  assert.deepEqual(read.problems, [])
  assert.equal(read.values.test_results, 'build/junit.xml')
  assert.deepEqual(read.readOnly, { test_results: TEST_RESULTS_LIST })
  assert.equal(TEST_RESULTS_LIST, 'Several test results files are listed in aidlc/aidlc.config.toml; edit them there.')
  assert.ok(read.fixed.some(line => line.label === 'Test results files' && line.value === 'build/junit.xml, build/e2e.xml'))
  // A one-entry list (or a plain path) stays editable.
  assert.deepEqual(readConfigText(installed('minimal').replace('test_results = "build/junit.xml"', 'test_results = ["build/junit.xml"]')).readOnly, {})
  assert.deepEqual(readConfigText(installed('minimal')).readOnly, {})

  const rig = saveRig(text)
  const loaded = await loadRepoConfig(rig.deps, ROOT_DIR)
  assert.ok(loaded.ok)
  assert.deepEqual(loaded.config.readOnly, { test_results: TEST_RESULTS_LIST })
  assert.equal(validateRepoConfig(loaded.config).ok, true)

  // A gate save (the client sends every value, test_results as shown) leaves the list as it is.
  rig.calls.length = 0
  const gate = await saveRepoConfig(rig.deps, ROOT_DIR, { values: { ...read.values, gates: { ...read.values.gates, validation: 'hard' } }, hash: loaded.config.hash })
  assert.ok(gate.ok, JSON.stringify(gate))
  const after = rig.fs.text(FILE)
  const changed = changedLines(text, after)
  assert.equal(changed.length, 1, changed.join(' | '))
  assert.match(changed[0]!, /^validation\s/u)
  assert.ok(after.split('\n').includes(list), 'the list is untouched')
  assert.deepEqual(gate.config.readOnly, { test_results: TEST_RESULTS_LIST })

  // A change of the path (or clearing it) is refused in plain words, before any kit call, with no write.
  const saved = readConfigText(after).values
  for (const next of ['reports/junit.xml', '']) {
    rig.calls.length = 0
    rig.fs.writes.length = 0
    const refusedPath = await saveRepoConfig(rig.deps, ROOT_DIR, { values: { ...saved, test_results: next } })
    assert.ok(!refusedPath.ok)
    assert.equal(refusedPath.status, 409)
    assert.equal(refusedPath.code, 'read-only')
    assert.equal(refusedPath.message, TEST_RESULTS_LIST)
    assert.equal(refusedPath.restored, false)
    assert.deepEqual(rig.calls, [], 'no kit call')
    assert.deepEqual(rig.fs.writes, [], 'nothing written')
    assert.equal(rig.fs.text(FILE), after)
  }
})

// Round q-w78-r1 (requests/A01.md items 15 and 18): every GET answer passes the client validator.

/** The installed minimal config with `[audit].since` written as `line` (a TOML value as written). */
const withSince = (line: string): string => {
  const text = installed('minimal').replace('# since = "YYYY-MM-DD"', `since = ${line}`)
  assert.notEqual(text, installed('minimal'))
  return text
}

test('[audit].since the kit or the contract cannot read: null, read-only with a reason, a problem line when the kit refuses it', async () => {
  // Read as a date: a quoted YYYY-MM-DD day, in basic or literal quotes.
  for (const line of ['"2026-11-14"', "'2026-11-14'"]) {
    const read = readConfigText(withSince(line))
    assert.equal(read.values.audit_since, '2026-11-14', line)
    assert.deepEqual(read.problems, [], line)
    assert.deepEqual(read.readOnly, {}, line)
  }
  assert.equal(readConfigText(installed('minimal')).values.audit_since, null, 'unset')
  assert.equal(readAuditSince(undefined, '').problem, null)
  // The kit refuses these (config.py validate) and runs no audit completion rules: a bare TOML date or
  // date-time is a date object to the kit, not a string.
  const refusedByKit: [string, string][] = [
    ['"2026-11"', '"2026-11"'], ['2026-11-14', '2026-11-14'], ['2026-11-14T09:00:00Z', '2026-11-14T09:00:00Z'],
    ['"2026-11-14T09:00:00Z"', '"2026-11-14T09:00:00Z"'], ['5', '5'], ['""', '""'], ['true', 'true'],
  ]
  for (const [line, written] of refusedByKit) {
    const read = readConfigText(withSince(line))
    assert.equal(read.values.audit_since, null, line)
    assert.deepEqual(read.problems, [`audit.since must be a YYYY-MM-DD date; got ${written}`], line)
    assert.deepEqual(read.readOnly, { audit_since: auditSinceReadOnly(written) }, line)
  }
  // A string of the right shape that is no calendar day: the kit takes it, the contract cannot carry it.
  const notADay = readConfigText(withSince('"2026-02-30"'))
  assert.equal(notADay.values.audit_since, null)
  assert.deepEqual(notADay.problems, [])
  assert.deepEqual(notADay.readOnly, { audit_since: auditSinceReadOnly('"2026-02-30"') })
  assert.equal(auditSinceReadOnly('"2026-02-30"'), '[audit].since in aidlc/aidlc.config.toml is "2026-02-30", not a quoted YYYY-MM-DD calendar day; fix it in that file.')
  // A long value is quoted clipped.
  const long = readConfigText(withSince(`"${'9'.repeat(500)}"`))
  assert.ok(long.problems[0]!.length < 100, long.problems[0])
  assert.ok(long.readOnly.audit_since!.length <= CONFIG_CAPS.reason)

  // GET answers every case, and the answer passes the client validator.
  for (const line of ['"2026-11-14"', '"2026-11"', '2026-11-14', '2026-11-14T09:00:00Z', '"2026-02-30"', '5', `"${'9'.repeat(500)}"`]) {
    const rig = saveRig(withSince(line))
    const loaded = await loadRepoConfig(rig.deps, ROOT_DIR)
    assert.ok(loaded.ok, line)
    assert.equal(validateRepoConfig(loaded.config).ok, true, `${line}: ${JSON.stringify(validateRepoConfig(loaded.config))}`)
  }

  // A day the kit takes but the contract cannot carry: a gate save leaves the since line as written.
  const rig = saveRig(withSince('"2026-02-30"'))
  const loaded = await loadRepoConfig(rig.deps, ROOT_DIR)
  assert.ok(loaded.ok)
  const before = rig.fs.text(FILE)
  const values = loaded.config.values
  const gate = await saveRepoConfig(rig.deps, ROOT_DIR, { values: { ...values, gates: { ...values.gates, validation: 'hard' } }, hash: loaded.config.hash })
  assert.ok(gate.ok, JSON.stringify(gate))
  const changed = changedLines(before, rig.fs.text(FILE))
  assert.equal(changed.length, 1, changed.join(' | '))
  assert.match(changed[0]!, /^validation\s/u)
  assert.ok(rig.fs.text(FILE).split('\n').includes('since = "2026-02-30"'))
  // Setting a day there is refused before any kit call.
  rig.calls.length = 0
  const set = await saveRepoConfig(rig.deps, ROOT_DIR, { values: { ...values, audit_since: '2026-03-01' } })
  assert.ok(!set.ok)
  assert.equal(set.code, 'read-only')
  assert.deepEqual(rig.calls, [])

  // A value the kit refuses: every save is refused in plain words until it is fixed by hand.
  const bad = saveRig(withSince('2026-11-14'))
  const badLoaded = await loadRepoConfig(bad.deps, ROOT_DIR)
  assert.ok(badLoaded.ok)
  bad.calls.length = 0
  const badValues = badLoaded.config.values
  const refusedSave = await saveRepoConfig(bad.deps, ROOT_DIR, { values: { ...badValues, gates: { ...badValues.gates, validation: 'hard' } } })
  assert.ok(!refusedSave.ok)
  assert.equal(refusedSave.code, 'unreadable')
  assert.match(refusedSave.message, /fix them by hand first: audit\.since must be a YYYY-MM-DD date; got 2026-11-14$/u)
  assert.deepEqual(bad.calls, [], 'no kit call')
})

test('a test results path a save would refuse: sent empty and read-only, shown as a fixed line, never rewritten', async () => {
  const long = `build/${'a'.repeat(1990)}.xml`
  const cases: [string, string, string][] = [
    ['"../out/junit.xml"', '../out/junit.xml', 'must not use ..'],
    ['"/abs/junit.xml"', '/abs/junit.xml', 'must be relative to the repo'],
    [`"${long}"`, long, 'is too long'],
    [`"build/${'b'.repeat(300)}.xml"`, `build/${'b'.repeat(300)}.xml`, 'is too long'],
  ]
  for (const [literal, path, problem] of cases) {
    const text = installed('minimal').replace('test_results = "build/junit.xml"', `test_results = ${literal}`)
    assert.notEqual(text, installed('minimal'))
    const read = readConfigText(text)
    assert.equal(read.values.test_results, '', literal)
    assert.deepEqual(read.problems, [], 'the kit reads it; saves of other keys go on')
    assert.deepEqual(read.readOnly, { test_results: testResultsReadOnly(problem) })
    assert.ok(read.fixed.some(line => line.label === 'Test results file' && line.value === path))

    const rig = saveRig(text)
    const loaded = await loadRepoConfig(rig.deps, ROOT_DIR)
    assert.ok(loaded.ok)
    assert.equal(validateRepoConfig(loaded.config).ok, true, JSON.stringify(validateRepoConfig(loaded.config)))
    const shownLine = loaded.config.fixed.find(line => line.label === 'Test results file')!
    assert.ok(shownLine.value.length <= CONFIG_CAPS.value)
    assert.equal(shownLine.value, path.length <= CONFIG_CAPS.value ? path : `${path.slice(0, CONFIG_CAPS.value - 1)}…`)

    // The untouched value goes back as sent: a gate save writes one line and leaves the path.
    const values = loaded.config.values
    const gate = await saveRepoConfig(rig.deps, ROOT_DIR, { values: { ...values, gates: { ...values.gates, validation: 'hard' } }, hash: loaded.config.hash })
    assert.ok(gate.ok, JSON.stringify(gate))
    const changed = changedLines(text, rig.fs.text(FILE))
    assert.equal(changed.length, 1, changed.join(' | '))
    assert.match(changed[0]!, /^validation\s/u)
    // A new path is refused with the reason, before any kit call.
    rig.calls.length = 0
    const moved = await saveRepoConfig(rig.deps, ROOT_DIR, { values: { ...readConfigText(rig.fs.text(FILE)).values, test_results: 'reports/junit.xml' } })
    assert.ok(!moved.ok)
    assert.equal(moved.code, 'read-only')
    assert.equal(moved.message, testResultsReadOnly(problem))
    assert.deepEqual(rig.calls, [])
  }
  assert.equal(testResultsReadOnly('must not use ..'), 'The test results path in aidlc/aidlc.config.toml must not use .., so it is not changed from here; edit it in that file.')
  // A list whose files are long: the joined fixed line is clipped too.
  const list = `test_results = ["build/junit.xml", "${'c'.repeat(1200)}.xml"]`
  const rig = saveRig(installed('minimal').replace('test_results = "build/junit.xml"', list))
  const loaded = await loadRepoConfig(rig.deps, ROOT_DIR)
  assert.ok(loaded.ok)
  assert.equal(validateRepoConfig(loaded.config).ok, true)
  assert.equal(loaded.config.values.test_results, 'build/junit.xml')
  assert.deepEqual(loaded.config.readOnly, { test_results: TEST_RESULTS_LIST })
})

test('GET answers stay within CONFIG_CAPS: a long kit message, long fixed lines, reasons and questions are clipped', async () => {
  const rig = saveRig()
  rig.fail.status = refused('status', `aidlc status: ${'x'.repeat(5000)}`)
  const loaded = await loadRepoConfig(rig.deps, ROOT_DIR)
  assert.ok(loaded.ok)
  assert.equal(loaded.config.kit.ok, false)
  assert.equal(loaded.config.kit.message!.length, CONFIG_CAPS.kitMessage)
  assert.ok(loaded.config.kit.message!.startsWith('aidlc status: xxx') && loaded.config.kit.message!.endsWith('…'))
  assert.equal(validateRepoConfig(loaded.config).ok, true, JSON.stringify(validateRepoConfig(loaded.config)))

  // Every capped field at once, through capRepoConfig.
  const base = newRepoConfig({ profile: 'standard', mode: 'assisted' }, Date.parse('2026-11-14T08:00:00.000Z'))
  const big = capRepoConfig({
    ...base,
    fixed: Array.from({ length: 60 }, (_, i) => ({ label: `L${String(i)} ${'l'.repeat(300)}`, value: 'v'.repeat(3000) })),
    readOnly: { test_results: 'r'.repeat(900) },
    unavailable: { strict: 'u'.repeat(900) },
    presetQuestions: { strict: Array.from({ length: 12 }, () => 'q'.repeat(900)) },
    kit: { ok: false, message: 'k'.repeat(3000) },
  })
  assert.equal(big.fixed.length, CONFIG_CAPS.fixed)
  assert.ok(big.fixed.every(line => line.label.length <= CONFIG_CAPS.label && line.value.length <= CONFIG_CAPS.value && line.label.startsWith('L')))
  assert.equal(big.readOnly.test_results!.length, CONFIG_CAPS.reason)
  assert.equal(big.unavailable.strict!.length, CONFIG_CAPS.reason)
  assert.equal(big.presetQuestions.strict!.length, CONFIG_CAPS.questions)
  assert.ok(big.presetQuestions.strict!.every(question => question.length === CONFIG_CAPS.reason))
  assert.equal(big.kit.message!.length, CONFIG_CAPS.kitMessage)
  assert.equal(validateRepoConfig(big).ok, true, JSON.stringify(validateRepoConfig(big)))
  // Within the caps nothing changes.
  assert.deepEqual(capRepoConfig(base), base)
})
