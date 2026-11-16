/**
 * Runtime validators for every contract shape: the snapshot, the body, patches, responses, the
 * folded live state, the five records, the agent activity, the pane input, the lazy route
 * payloads and the per-repo settings (A.8b). Producers (host, fake source) and readers (projection fold, real source) call these;
 * tests call them on every fixture and every scripted step.
 */

import { ACTIVITY_STATUSES, NODE_STATUSES } from './agents.js'
import type { AgentActivity, AgentNode } from './agents.js'
import {
  CAMPAIGN_CAPS, CAMPAIGN_STAGES, EVIDENCE_LEVELS, STEP_STATUSES, UNIT_CHARS, UNIT_OF_CHAR, UNIT_STATES, UNIT_STRING_MAX,
} from './campaign.js'
import type { Campaign, CampaignPatch, UnitState } from './campaign.js'
import {
  arr, bool, hasOwn, int, isPlainObject, iso, jsonBytes, lit, nullable, num, obj, partialRecord, problem, refine, run, str,
} from './check.js'
import type { Check, Shape, Validation } from './check.js'
import {
  ARTIFACT_KEYS, ARTIFACT_LEVELS, CONFIG_CAPS, CONFIG_KEYS, CONFIG_MODES, CONFIG_PRESETS, CONFIG_PROFILES, DESIGN_PRECONDITIONS, GATE_LEVELS,
  PRESET_PROFILE, REVIEW_GATES, differingKeys, presetOfProfile,
} from './config.js'
import type { RepoConfig, RepoConfigValues } from './config.js'
import type { PaneInput, RequirementDetail, SetupPlan, TaskDetail, UnitEvidence } from './pane.js'
import { BODY_BLOCKS, PATCH_RING, RECORD_CAPS, RECORD_MAX_BYTES, RECORD_TYPES, SETTABLE_BODY_KEYS } from './records.js'
import type { AidlcBody, AidlcLive, AidlcRecords, AidlcRecordType, SnapshotPatch, SnapshotResponse } from './records.js'
import {
  AGENT_GLYPHS, CAPS, GATE_IDS, GATE_KEYS, GATE_STATUSES, GATE_TABLE, NOW_ACTION_IDS, NOW_KINDS, RUN_STATES, TASK_STATUSES,
  UNAVAILABLE_BLOCKS,
} from './snapshot.js'
import type { AidlcSnapshot, Task } from './snapshot.js'

const { title, finding, detail, path, id, name } = CAPS
const idText = str(id, true)
const nameText = str(name)
const pathText = str(path)
const count = int()
const gateKey = lit(...GATE_KEYS)
const gateId = lit(...GATE_IDS)
const gateStatus = lit(...GATE_STATUSES)
const gateMode = lit('hard', 'soft', 'off')
const runState = lit(...RUN_STATES)
const reason = obj({ code: str(name, true), message: str(finding) })
const findingShape = obj({ level: lit('error', 'warning', 'info'), message: str(finding), location: nullable(pathText) })
const done = obj({ done: count, total: count })

const gateMatches = (value: { key: string; id: string }): string | undefined =>
  GATE_TABLE.some(gate => gate.key === value.key && gate.id === value.id) ? undefined : 'key and id name different gates'

const gateDef = refine(obj({ key: gateKey, id: gateId, label: str(name, true), state: gateMode }), gateMatches)
const taskGate = refine(obj({
  key: gateKey, id: gateId, state: gateMode, status: gateStatus, top: nullable(findingShape), findingCount: count,
  source: lit('check', 'resume', 'review', 'derived'), as_of: nullable(iso), attempt: count,
  previous: arr(obj({ status: gateStatus, message: str(finding), at: iso, attempt: count }), 20),
}), gateMatches)
const review = obj({
  gate: gateKey, state: lit('missing', 'unsealed', 'approve', 'blocked', 'stale'), verdict: nullable(str(title)),
  sealed_at: nullable(iso), mode: nullable(lit('human', 'headless')),
})
const shortText = str(40)

export const taskCheck: Check = refine(obj({
  id: int(1), file: pathText, title: str(title), type: nullable(nameText), scope: nullable(str(title)), priority: nullable(nameText),
  milestone: nullable(str(title)), status: lit(...TASK_STATUSES), since: nullable(shortText), commit: nullable(str(64)),
  requirements: arr(shortText, 200), design_refs: arr(pathText, 100), depends_on: arr(int(1), 200), deps_complete: bool,
  subtasks: arr(obj({ id: shortText, title: str(title), done: count, total: count }), 100), acceptance: done,
  gates: arr(taskGate, 8),
  blocking: nullable(obj({ gate: gateKey, message: str(finding), human_step: bool })),
  reviews: arr(review, 16),
  handoff: nullable(obj({ agent: str(id), role: nameText, commits: count, tests_run: count })),
  tracker: obj({ row: bool, ticked: bool }), module: nullable(str(id)),
}), (task: Task) => task.gates.length === 8 && task.gates.every((gate, i) => gate.key === GATE_KEYS[i])
  ? undefined : 'gates must list all eight gates in lifecycle order')

export const requirementCheck: Check = obj({
  id: str(40, true), title: str(title), file: pathText, tasks: arr(int(1), 400),
  covered: lit('passed', 'failed', 'static', 'not_run', 'unknown'),
})
const milestone = obj({ name: str(title), due: nullable(shortText), tasks: arr(int(1), 400), complete: count, members: count, overdue: bool })
const approval = obj({
  id: idText, nonce: str(id), kind: lit('design', 'checkpoint', 'question', 'setup'), task: nullable(int(1)), gate: nullable(gateKey),
  run: nullable(str(id)), node: nullable(str(id)), question: nullable(str(1000)), options: arr(str(title), 10), command: nullable(str(finding)),
})
const nowCard = obj({
  key: idText, kind: lit(...NOW_KINDS), title: str(title), detail: str(detail), ask: nullable(str(finding)), at: iso,
  refs: arr(obj({ label: str(title), path: pathText }), 10),
  actions: arr(obj({ id: lit(...NOW_ACTION_IDS), label: str(name, true), primary: bool }, { approval: idText }), 6),
  stats: arr(obj({ label: nameText, value: nameText }), 8),
})

/** Null or a non-empty record id: an empty string never stands for "no agent" or "no station". */
const recordIdOrNull = nullable(str(RECORD_CAPS.id, true))
const tagShape = {
  agentId: str(RECORD_CAPS.id, true), role: str(RECORD_CAPS.name, true), display: str(RECORD_CAPS.name, true), glyph: lit(...AGENT_GLYPHS),
  station: recordIdOrNull, gate: nullable(gateKey), attempt: int(1), retryOf: recordIdOrNull, handoffFrom: recordIdOrNull, unit: recordIdOrNull,
}
export const agentTagCheck: Check = obj(tagShape)
const detectShapeOf = (strict: boolean) => ({
  kind: lit('translation', 'refactor', 'general'),
  pair: nullable(obj({ from: str(RECORD_CAPS.language, true), to: str(RECORD_CAPS.language, true) }, {}, strict)),
  lines: count, files: count, score: num(0, 1), signals: arr(str(RECORD_CAPS.signal), RECORD_CAPS.signals),
  reversible: bool, at: iso, stopped: bool,
})
export const detectCheck: Check = obj(detectShapeOf(true))
const segment = obj({
  agentId: idText, role: nameText, display: nameText, station: nullable(str(id)), from: iso, to: nullable(iso),
  outcome: lit('running', 'done', 'failed', 'moved'), parent: nullable(str(id)), retryOf: nullable(str(id)),
})
const edge = obj({ from: idText, to: idText, kind: lit('spawned', 'handoff', 'review'), at: iso })
export const teamCheck: Check = obj({
  live: arr(agentTagCheck, CAPS.live), history: arr(segment, CAPS.history), edges: arr(edge, CAPS.edges),
  registry: arr(obj({ id: idText, name: nameText, role: nameText }), CAPS.registry),
})
export const runCheck: Check = obj({
  id: idText, kind: lit('general', 'translation'), state: runState, phase: nullable(lit(...GATE_KEYS, 'approval')),
  started_at: iso, ended_at: nullable(iso), retries: count,
})

// Campaign (FINAL-DESIGN 12.2)
const unitState = lit(...UNIT_STATES)
const unitCounts = partialRecord(UNIT_STATES, count)
const moduleCheck = obj({ id: idText, name: str(title), order: count, total: count, verified: count, parked: count, in_flight: count, counts: unitCounts })
const stepStatus = lit(...STEP_STATUSES)
const activeCheck = refine(obj({
  id: idText, index: count, name: str(title), module: idText, step: unitState, state_by_step: arr(stepStatus, 5),
  agent: nullable(str(id)), attempt: count, round: nullable(count), pairs: nullable(count), message: nullable(str(finding)),
}), (unit: { state_by_step: unknown[] }) => unit.state_by_step.length === 5 ? undefined : 'state_by_step must have five steps')
const parkedCheck = obj({ id: idText, index: count, name: str(title), module: idText, reason: str(finding), bridge: nullable(nameText) })
const pairCheck = obj({ from: str(RECORD_CAPS.language, true), to: str(RECORD_CAPS.language, true) })
const unitIndex = arr(obj({ module: idText, count }), CAMPAIGN_CAPS.modules)
const totals = obj({ queued: count, captured: count, in_progress: count, verified: count, integrated: count, parked: count, failed: count, stale: count })
const evidence = obj({
  golden: obj({ matched: count, total: count }), mismatches: arr(obj({ unit: idText, summary: str(finding) }), CAMPAIGN_CAPS.mismatches),
  fuzz_seconds: count, coverage_src: nullable(num(0, 100)), tests_carried: count, lint: obj({ tool: nullable(nameText), warnings: nullable(count) }),
})
const unsafe = obj({ budget: count, used: nullable(count), justified: count }, { worst: nullable(count), over: nullable(count) })
const repairRounds = nullable(count)
const indexTier = nullable(obj({ tier: lit(1, 2, 3, 4), label: nameText }))
const unitAlphabet = new Set(Object.values(UNIT_CHARS))
const unitString = (value: unknown, at: string, out: string[]): void => {
  str(UNIT_STRING_MAX)(value, at, out)
  if (typeof value === 'string' && value.length <= UNIT_STRING_MAX && ![...value].every(ch => unitAlphabet.has(ch))) {
    problem(out, at, 'must use only unit state characters')
  }
}
const campaignFields = {
  id: idText, stage: lit(...CAMPAIGN_STAGES), pair: pairCheck, files: count, loc: obj({ total: count, verified: count }),
  eta_minutes: nullable(num(0)), totals, modules: arr(moduleCheck, CAMPAIGN_CAPS.modules), units: nullable(unitString), unit_index: unitIndex,
  active: arr(activeCheck, CAMPAIGN_CAPS.active), parked: arr(parkedCheck, CAMPAIGN_CAPS.parked), evidence, unsafe,
  index_tier: indexTier, live_verified: bool, as_of: nullable(iso),
}
export const campaignCheck: Check = refine(obj(campaignFields, { repair_rounds: repairRounds }), (campaign: Campaign) => {
  if (campaign.units === null) return undefined
  const indexed = campaign.unit_index.reduce((sum, entry) => sum + entry.count, 0)
  return indexed === campaign.units.length ? undefined : 'unit_index counts must add up to the unit string length'
})

const unitRun = obj({ at: count, n: int(1), c: lit(...Object.values(UNIT_CHARS)) })
export const campaignPatchCheck: Check = obj({}, {
  replace: campaignCheck,
  set: obj({}, {
    id: idText, stage: lit(...CAMPAIGN_STAGES), pair: pairCheck, files: count, loc: obj({ total: count, verified: count }),
    eta_minutes: nullable(num(0)), totals, evidence, unsafe, repair_rounds: repairRounds, index_tier: indexTier, live_verified: bool, as_of: nullable(iso), unit_index: unitIndex,
  }),
  modules: obj({}, { order: arr(idText, CAMPAIGN_CAPS.modules), upsert: arr(moduleCheck, CAMPAIGN_CAPS.modules), remove: arr(idText, CAMPAIGN_CAPS.modules) }),
  units: (value, at, out) => {
    if (isPlainObject(value) && hasOwn(value, 'full')) obj({ full: nullable(unitString) })(value, at, out)
    else refine(obj({ length: int(0, UNIT_STRING_MAX), runs: arr(unitRun, CAMPAIGN_CAPS.runs) }),
      (units: { length: number; runs: { at: number; n: number }[] }) => units.runs.every(r => r.at + r.n <= units.length)
        ? undefined : 'a run reaches past length')(value, at, out)
  },
  active: arr(activeCheck, CAMPAIGN_CAPS.active),
  parked: obj({}, { upsert: arr(parkedCheck, CAMPAIGN_CAPS.parked), remove: arr(idText, CAMPAIGN_CAPS.parked) }),
})

const health = obj({
  check: obj({
    result: lit('passed', 'failed', 'stale', 'running', 'never'), as_of: nullable(iso), head: nullable(str(64)),
    failing_hard: arr(gateKey, 8), gates: partialRecord(GATE_KEYS, lit('PASS', 'WARN', 'FAIL', 'SKIP')),
  }),
  uncommitted: count, tracker_drift: arr(int(1), CAPS.tasks),
  guards: obj({ failOpen: count, denied: count, lastDenial: nullable(str(finding)) }),
  stopHeld: nullable(str(finding)), errors: arr(reason, 20), unavailable: partialRecord(UNAVAILABLE_BLOCKS, reason),
  activity: obj({ events: count, agents: count, tokens: count }),
})

/** Every body block except v, rev, at, tasks, requirements and campaign, keyed for `set`. */
const settable: Readonly<Record<(typeof SETTABLE_BODY_KEYS)[number], Check>> = {
  workspace: obj({ root: pathText, name: str(title), installed: bool }),
  kit: obj({
    ok: bool, version: nullable(nameText), source: lit('setting', 'env', 'bundled', 'none'), python: nullable(pathText),
    warning: nullable(reason), as_of: nullable(iso),
  }),
  config: nullable(obj({ profile: nameText, mode: nameText, design_approval: lit('off', 'status', 'record'), gates: arr(gateDef, 8) })),
  now: nullable(nowCard),
  plan: nullable(obj({
    file: pathText, title: str(title), status: nameText, progress: obj({ complete: count, members: count }),
    milestones: arr(milestone, 200), next_milestone: nullable(obj({ name: str(title), due: nullable(shortText) })),
  })),
  tasks_omitted: count,
  done_count: count,
  approvals: arr(approval, 50),
  health,
}
const uniqueIds = (items: { id: unknown }[]): string | undefined =>
  new Set(items.map(item => item.id)).size === items.length ? undefined : 'ids must be unique'
const bodyShape = {
  v: lit(1), rev: count, at: iso, ...settable,
  requirements: nullable(refine(arr(requirementCheck, 2000), uniqueIds)),
  tasks: nullable(refine(arr(taskCheck, CAPS.tasks), uniqueIds)),
  campaign: nullable(campaignCheck),
}
export const bodyCheck: Check = obj(bodyShape)
export const snapshotCheck: Check = obj({
  ...bodyShape,
  session: obj({ id: idText, active: bool, mode: lit('auto', 'manual'), campaign: nullable(lit('translation', 'refactor')) }),
  run: nullable(runCheck), detect: nullable(detectCheck), team: teamCheck,
})

export const patchCheck: Check = refine(obj({ v: lit(1), rev: count, base: count, at: iso }, {
  set: obj({}, settable),
  tasks: nullable(obj({}, { order: arr(int(1), CAPS.tasks), upsert: arr(taskCheck, CAPS.tasks), remove: arr(int(1), CAPS.tasks) })),
  requirements: nullable(obj({}, { upsert: arr(requirementCheck, 2000), remove: arr(str(40, true), 2000) })),
  campaign: nullable(campaignPatchCheck),
}), (patch: SnapshotPatch) => patch.rev === patch.base + 1 ? undefined : 'rev must be base + 1')

export const responseCheck: Check = refine(obj({
  epoch: str(100, true), rev: count, full: nullable(bodyCheck), patches: arr(patchCheck, PATCH_RING),
}), (response: SnapshotResponse) => {
  for (let i = 1; i < response.patches.length; i++) {
    if (response.patches[i]!.base !== response.patches[i - 1]!.rev) return 'patches must chain'
  }
  const last = response.patches.at(-1)
  if (last !== undefined && last.rev !== response.rev) return 'the last patch must end at rev'
  if (response.full !== null && response.full.rev !== response.rev) return 'full.rev must equal rev'
  return undefined
})

/** One check per top-level field of the folded live state; normalizeLive salvages field by field. */
export const LIVE_FIELDS: Shape = {
  v: lit(2), active: bool, mode: lit('auto', 'manual'), started: bool, campaign: nullable(lit('translation', 'refactor')),
  run: nullable(runCheck), detect: nullable(detectCheck), team: teamCheck, rev: count,
  pending: nullable(obj({ commandId: str(id), wanted: bool })), skipped: count,
}
export const liveCheck: Check = obj(LIVE_FIELDS)

// The five records: lenient objects (unknown fields tolerated), same rules as the records package.
const recordChecks: Readonly<Record<AidlcRecordType, Check>> = {
  'plugin:aidlc/activate': obj({ on: bool, by: lit('user', 'auto'), reason: nullable(str(RECORD_CAPS.note)) }, {}, false),
  'plugin:aidlc/run': obj({
    id: str(RECORD_CAPS.id, true), kind: lit('general', 'translation'), state: runState, phase: nullable(lit(...GATE_KEYS, 'approval')),
    goal: recordIdOrNull, note: nullable(str(RECORD_CAPS.note)),
  }, { code: str(RECORD_CAPS.name, true) }, false),
  'plugin:aidlc/agent': refine(obj({ op: lit('tag', 'end', 'move', 'handoff'), agentId: str(RECORD_CAPS.id, true) }, {
    tag: obj(tagShape, {}, false), outcome: lit('done', 'failed', 'moved'), to: recordIdOrNull, from: str(RECORD_CAPS.id, true),
  }, false), (data: AidlcRecords['plugin:aidlc/agent']) => {
    if (data.tag !== undefined && data.tag.agentId !== data.agentId) return 'tag.agentId must equal agentId'
    if (data.op === 'tag' && data.tag === undefined) return 'a tag operation needs a tag'
    if (data.op === 'end' && data.outcome === undefined) return 'an end operation needs an outcome'
    if (data.op === 'move' && data.to === undefined) return 'a move operation needs a destination'
    if (data.op === 'handoff' && data.from === undefined) return 'a handoff operation needs a source'
    return undefined
  }),
  'plugin:aidlc/detect': obj(detectShapeOf(false), {}, false),
  'plugin:aidlc/tick': refine(obj({ rev: count, blocks: arr(lit(...BODY_BLOCKS), BODY_BLOCKS.length) }, {}, false),
    (data: { blocks: string[] }) => new Set(data.blocks).size === data.blocks.length ? undefined : 'blocks must be distinct'),
}

export type RecordValidation<K extends AidlcRecordType = AidlcRecordType> =
  | { ok: true; type: K; data: AidlcRecords[K]; bytes: number }
  | { ok: false; problems: string[] }

export function isRecordType(type: string): type is AidlcRecordType {
  return (RECORD_TYPES as readonly string[]).includes(type)
}

/** Validates one record payload: known type, JSON, at most 16 KiB, and its shape. */
export function validateRecord(type: string, data: unknown): RecordValidation {
  if (!isRecordType(type)) return { ok: false, problems: [`$: unknown AIDLC record type ${JSON.stringify(type)}`] }
  const bytes = jsonBytes(data)
  if (bytes === undefined) return { ok: false, problems: ['$: payload is not JSON-serializable'] }
  if (bytes > RECORD_MAX_BYTES) return { ok: false, problems: [`$: payload is ${String(bytes)} bytes, over the ${String(RECORD_MAX_BYTES)} byte cap`] }
  const result = run<AidlcRecords[typeof type]>(recordChecks[type], data)
  return result.ok ? { ok: true, type, data: result.value, bytes } : result
}

// Agent tree
const activityCurrent = nullable(obj({ tool: nullable(nameText), text: str(CAPS.activity), since: num(0) }))
const recent = arr(obj({ text: str(CAPS.activity), at: num(0) }), CAPS.recent)
export const activityCheck: Check = obj({
  v: lit(1), status: lit(...ACTIVITY_STATUSES), current: activityCurrent, steps: count, toolCalls: count,
  startedAt: nullable(num(0)), endedAt: nullable(num(0)), lastError: nullable(str(finding)), recent,
})
let nodeShape: Check | undefined
export const nodeCheck: Check = (value, at, out) => (nodeShape ??= obj({
  id: idText, parentId: nullable(str(id)), depth: count, label: str(title), status: lit(...NODE_STATUSES), activity: activityCurrent,
  recent, steps: count, toolCalls: count, tokens: count, model: nullable(str(title)), startedAt: num(0), endedAt: nullable(num(0)),
  lastError: nullable(str(finding)), tag: nullable(agentTagCheck), children: arr(nodeCheck, 1000),
}))(value, at, out)

export const paneInputCheck: Check = obj({
  snapshot: nullable(snapshotCheck), tree: nullable(nodeCheck),
  session: obj({ id: idText, title: str(title), running: bool, modelLabel: nullable(str(title)) }),
  host: obj({ fullscreen: bool, visible: bool, reducedMotion: bool }),
})

// Lazy routes and the setup preview
export const taskDetailCheck: Check = obj({
  v: lit(1), id: int(1), task: nullable(taskCheck),
  findings: arr(obj({ level: lit('error', 'warning', 'info'), message: str(finding), location: nullable(pathText), gate: gateKey }), 500),
  acceptance: arr(obj({ text: str(finding), done: bool }), 200), overview: nullable(str(20_000)), as_of: nullable(iso),
})
export const requirementDetailCheck: Check = obj({
  v: lit(1), id: str(40, true), requirement: nullable(requirementCheck), text: str(50_000),
  tests: arr(obj({ id: str(id, true), file: nullable(pathText), status: lit('passed', 'failed', 'static', 'not_run', 'unknown') }), 1000),
  as_of: nullable(iso),
})
export const unitEvidenceCheck: Check = obj({
  v: lit(1), id: idText, name: str(title), module: idText, state: unitState, level: lit(...EVIDENCE_LEVELS),
  tests: obj({ carried: count, generated: count, passed: count, failed: count }), golden: obj({ matched: count, total: count }),
  coverage_src: nullable(num(0, 100)), fuzz_seconds: count,
  mismatches: arr(obj({ input: str(finding), expected: str(finding), got: str(finding) }), CAMPAIGN_CAPS.mismatches),
  compile_rounds: count, lint_warnings: nullable(count), unsafe: nullable(obj({ blocks: count, justified: count })), attempts: count,
  model: nullable(str(title)), tokens: count, duration_ms: count, source_hash: nullable(str(128)),
  source_files: arr(pathText, 200), target_files: arr(pathText, 200),
  network: arr(obj({ registry: str(title, true), command: str(finding), at: iso }), 200), as_of: nullable(iso),
}, { null_check: lit('ran', 'could-not-tell', 'skipped') })
export const setupPlanCheck: Check = obj({
  v: lit(1), kind: lit('init', 'upgrade'), workspace: pathText, profile: nameText, mode: nameText, agent: lit('generic'),
  count, files: arr(obj({ path: pathText, action: lit('create', 'update', 'keep') }), 2000), notes: arr(str(finding), 50),
})

// Per-repo settings (A.8b): GET /api/aidlc/config and the values a save posts
const CALENDAR_DAY = /^(\d{4})-(\d{2})-(\d{2})$/u
/** A real calendar day written YYYY-MM-DD (the kit writes `[audit].since` this way). */
const calendarDay: Check = (value, at, out) => {
  const match = typeof value === 'string' ? CALENDAR_DAY.exec(value) : null
  if (match === null) { problem(out, at, 'must be a YYYY-MM-DD date'); return }
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const day = new Date(Date.UTC(y, m - 1, d))
  if (day.getUTCFullYear() !== y || day.getUTCMonth() !== m - 1 || day.getUTCDate() !== d) problem(out, at, 'must be a calendar day')
}
const distinct = (items: readonly unknown[]): string | undefined => new Set(items).size === items.length ? undefined : 'must not list an item twice'
const configKey = lit(...CONFIG_KEYS)
const configKeys = refine(arr(configKey, CONFIG_KEYS.length), distinct)
const configPreset = lit(...CONFIG_PRESETS)
const configProfile = lit(...CONFIG_PROFILES)
const configMode = lit(...CONFIG_MODES)
const configReason = str(CONFIG_CAPS.reason, true)
const configToken = str(CONFIG_CAPS.token, true)
const keyed = (keys: readonly string[], check: Check): Shape => Object.fromEntries(keys.map(key => [key, check]))

export const repoConfigValuesCheck: Check = obj({
  profile: configProfile, mode: configMode,
  gates: obj(keyed(GATE_KEYS, lit(...GATE_LEVELS))),
  artifacts: obj(keyed(ARTIFACT_KEYS, lit(...ARTIFACT_LEVELS))),
  human_required_gates: refine(arr(lit(...REVIEW_GATES), REVIEW_GATES.length), distinct),
  design_precondition: lit(...DESIGN_PRECONDITIONS),
  test_results: str(CONFIG_CAPS.value),
  prompt_log: obj({ enabled: bool, versioned: bool }),
  audit_since: nullable(calendarDay),
})

export const repoConfigCheck: Check = refine(obj({
  v: lit(1), path: str(CAPS.path, true), exists: bool, preset: lit(...CONFIG_PRESETS, 'custom'), base: configPreset,
  differs: configKeys, values: repoConfigValuesCheck, presets: obj(keyed(CONFIG_PRESETS, repoConfigValuesCheck)),
  fixed: arr(obj({ label: str(CONFIG_CAPS.label, true), value: str(CONFIG_CAPS.value) }), CONFIG_CAPS.fixed),
  nonce: nullable(configToken), hash: nullable(configToken), as_of: nullable(iso),
}, {
  overridden: configKeys,
  readOnly: partialRecord(CONFIG_KEYS, configReason),
  unavailable: partialRecord(CONFIG_PRESETS, configReason),
  presetQuestions: partialRecord(CONFIG_PRESETS, arr(configReason, CONFIG_CAPS.questions)),
  kit: obj({ ok: bool, message: nullable(str(CONFIG_CAPS.kitMessage)) }),
  defaults: obj({ label: str(CAPS.name, true), profile: configProfile, mode: configMode, preset: configPreset }),
}), (config: RepoConfig) => {
  const base = presetOfProfile(config.values.profile)
  if (config.base !== base) return `base must be ${base}, the preset of values.profile`
  for (const preset of CONFIG_PRESETS) {
    if (config.presets[preset].profile !== PRESET_PROFILE[preset]) return `presets.${preset} must use the ${PRESET_PROFILE[preset]} profile`
  }
  const expected = differingKeys(config.values, config.presets[base])
  if (expected.length !== config.differs.length || !expected.every(key => config.differs.includes(key))) {
    return `differs must list exactly the keys where values differ from presets.${base} (${expected.length === 0 ? 'none' : expected.join(', ')})`
  }
  if (config.preset === 'custom' ? config.differs.length === 0 : config.preset !== base || config.differs.length > 0) {
    return 'preset must be base when nothing differs, and custom otherwise'
  }
  if (!config.exists && (config.nonce !== null || config.hash !== null)) return 'a repo not set up has no nonce and no hash'
  const { overridden, readOnly } = config
  if (overridden !== undefined && readOnly !== undefined && overridden.some(key => readOnly[key] === undefined)) {
    return 'every overridden key must be in readOnly'
  }
  return undefined
})

export const validateRepoConfigValues = (value: unknown): Validation<RepoConfigValues> => run(repoConfigValuesCheck, value)
export const validateRepoConfig = (value: unknown): Validation<RepoConfig> => run(repoConfigCheck, value)

export const validateSnapshot = (value: unknown): Validation<AidlcSnapshot> => run(snapshotCheck, value)
export const validateBody = (value: unknown): Validation<AidlcBody> => run(bodyCheck, value)
export const validatePatch = (value: unknown): Validation<SnapshotPatch> => run(patchCheck, value)
export const validateResponse = (value: unknown): Validation<SnapshotResponse> => run(responseCheck, value)
export const validateLive = (value: unknown): Validation<AidlcLive> => run(liveCheck, value)
export const validateCampaign = (value: unknown): Validation<Campaign> => run(campaignCheck, value)
export const validateCampaignPatch = (value: unknown): Validation<CampaignPatch> => run(campaignPatchCheck, value)
export const validateActivity = (value: unknown): Validation<AgentActivity> => run(activityCheck, value)
export const validateNode = (value: unknown): Validation<AgentNode> => run(nodeCheck, value)
export const validatePaneInput = (value: unknown): Validation<PaneInput> => run(paneInputCheck, value)
export const validateTaskDetail = (value: unknown): Validation<TaskDetail> => run(taskDetailCheck, value)
export const validateRequirementDetail = (value: unknown): Validation<RequirementDetail> => run(requirementDetailCheck, value)
export const validateUnitEvidence = (value: unknown): Validation<UnitEvidence> => run(unitEvidenceCheck, value)
export const validateSetupPlan = (value: unknown): Validation<SetupPlan> => run(setupPlanCheck, value)

/** The decoded state of a unit string, for producers and tests. */
export function decodeUnits(units: string): UnitState[] {
  return [...units].map(ch => UNIT_OF_CHAR[ch] ?? 'queued')
}
