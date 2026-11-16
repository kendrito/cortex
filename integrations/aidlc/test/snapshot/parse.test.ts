import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  breakdownIds, checkboxes, clip, configBlock, dependencyIds, firstValue, milestones, normalizeText, parseHandoff, parsePlan,
  parseRequirements, parseReview, parseStatus, parseTask, parseToml, parseTracker, parseWaivedReqs, PROFILE_REQ, reqIdRegex, reqPatternProblem, resolveConfig,
  sectionMap, sections, stripComments, TOML_MAX_DEPTH, tomlGet,
} from '../../src/snapshot/index.js'
import {
  CONFIG, DONE_TASK, HANDOFF_41, HANDOFF_43_YAML, PLAN, REQUIREMENTS, REVIEW_41, REVIEW_42_UNSEALED, REVIEW_43, TASK_SPECS, TRACKER, taskFile,
} from '../fixtures/workspaces/general.js'
import { fixtures } from './helpers.js'

const REQ = /REQ-\d{3}/g

test('text: BOM, CRLF and template mojibake are normalized before sections are read', () => {
  const raw = '\ufeff# Task 1: A\r\n\r\n## Status:\r\npending\r\n\r\n### Sub-Task 1.1 \u00e2\u20ac\u201d Part\r\n'
  const text = normalizeText(raw)
  assert.equal(text.startsWith('# Task 1'), true)
  assert.equal(text.includes('\r'), false)
  assert.equal(text.includes('\u2014 Part'), true)
  assert.equal(firstValue(sectionMap(text).get('Status:')), 'pending')
})

test('text: comments are removed (multi-line and unclosed), headings in fences are not headings', () => {
  assert.equal(stripComments('a <!-- x\ny --> b <!-- open'), 'a  b ')
  const text = '## A\none\n```\n## Not a heading\n```\n## B\ntwo\n'
  assert.deepEqual(sections(text).map(s => s.heading), ['A', 'B'])
  assert.equal(sectionMap(text).get('A')!.includes('Not a heading'), true)
  assert.equal(firstValue('<!-- note -->\n\n- value\n'), 'value')
  assert.deepEqual(checkboxes('- [x] a\n- [ ] b\n<!-- - [x] c -->\n  * [X] d\n'), { done: 2, total: 3 })
  assert.equal(clip('abcdef', 4), 'abc\u2026')
  assert.equal(clip('ab\ud83d\ude00cd', 4), 'ab\u2026')
})

test('toml: the kit config forms (comments, literal strings, multi-line arrays, dotted and hyphenated tables)', () => {
  const { table, problems } = parseToml(`
a = "x # not a comment" # comment
b = 'C:\\path\\REQ-\\d{3}'
c = [
  'one',   # first
  "two",
]
[t.sub-name]
d = true
e = 12_000
f = { g = "h", i = [1, 2] }
[[list]]
n = 1
[[list]]
n = 2
"quoted key" = """multi
line"""
`)
  assert.deepEqual(problems, [])
  assert.equal(tomlGet(table, 'a'), 'x # not a comment')
  assert.equal(tomlGet(table, 'b'), 'C:\\path\\REQ-\\d{3}')
  assert.deepEqual(tomlGet(table, 'c'), ['one', 'two'])
  assert.equal(tomlGet(table, 't.sub-name.d'), true)
  assert.equal(tomlGet(table, 't.sub-name.e'), 12000)
  assert.deepEqual(tomlGet(table, 't.sub-name.f'), Object.assign(Object.create(null), { g: 'h', i: [1, 2] }))
  const list = tomlGet(table, 'list') as unknown[]
  assert.equal(list.length, 2)
  assert.equal((list[1] as Record<string, unknown>)['quoted key'], 'multi\nline')
})

test('toml: a bad line is reported and skipped, the rest is read; __proto__ is an ordinary key', () => {
  const { table, problems } = parseToml('a = 1\nb = what\nc = "ok"\n__proto__ = "x"\nd = [1,\n')
  assert.equal(tomlGet(table, 'a'), 1)
  assert.equal(tomlGet(table, 'c'), 'ok')
  assert.equal(tomlGet(table, '__proto__'), 'x')
  assert.equal(Object.getPrototypeOf(table), null)
  assert.equal(problems.length, 2)
  assert.match(problems[0]!, /^line 2:/u)
})

test('config: the real recorded config resolves like the kit (standard, orchestrated, status precondition)', () => {
  const raw = readFileSync(fixtures('recorded', 'proj', 'aidlc', 'aidlc.config.toml'), 'utf8')
  const config = resolveConfig(raw)
  assert.deepEqual(config.problems, [])
  assert.equal(config.profile, 'standard')
  assert.equal(config.mode, 'orchestrated')
  assert.equal(config.designApproval, 'status')
  assert.equal(config.review, 'optional')
  assert.equal(config.kitVersion, '0.2.0')
  assert.equal(config.projectName, 'demo')
  assert.deepEqual(config.gates, {
    intake: 'hard', design: 'soft', planning: 'hard', implementation: 'hard', validation: 'soft', integration: 'hard', deployment: 'soft', audit: 'hard',
  })
  assert.equal(config.reqIdFormat, 'REQ-\\d{3}')
  assert.deepEqual(config.paths, {
    aidlcRoot: 'aidlc', requirements: 'docs/requirements', designHld: 'docs/design/hld', designLld: 'docs/design/lld',
    adrs: 'docs/architecture', rtm: 'docs/verification/RTM.md', rtmWaivers: 'docs/verification/RTM-waivers.md',
  })
  const block = configBlock(config)
  assert.equal(block.gates.length, 8)
  assert.deepEqual(block.gates[0], { key: 'intake', id: 'G-REQ', label: 'Intake', state: 'hard' })
})

test('config: auto takes the profile default; unknown values fall back and are reported', () => {
  const minimal = resolveConfig('profile = "minimal"\n[gates]\nintake = "auto"\ndesign = "hard"\n')
  assert.equal(minimal.gates.intake, 'off')
  assert.equal(minimal.gates.design, 'hard')
  assert.equal(minimal.designApproval, 'off')
  assert.equal(minimal.mode, 'governance')
  const full = resolveConfig('profile = "full"\n[review]\ndesign_precondition = "auto"\n')
  assert.equal(full.designApproval, 'record')
  assert.equal(full.reqIdFormat, 'REQ-CSCI-\\d{2}-\\d{3}')
  assert.equal(Object.values(full.gates).every(mode => mode === 'hard'), true)
  const odd = resolveConfig('profile = "extreme"\n[gates]\naudit = "maybe"\n[adoption]\nmode = "swarm"\n[paths]\nrequirements = "..\\\\outside"\n')
  assert.equal(odd.profile, 'standard')
  assert.equal(odd.gates.audit, 'hard')
  assert.equal(odd.mode, 'governance')
  assert.equal(odd.problems.length, 3)
  assert.equal(odd.paths.requirements, '../outside')
  assert.equal(resolveConfig(CONFIG).gates.audit, 'hard')
  assert.equal(resolveConfig(CONFIG).designApproval, 'record')
})

test('config: requirement id regex compiles from the kit pattern, falls back when it cannot', () => {
  assert.deepEqual('REQ-001 and REQ-12 and REQ-123'.match(reqIdRegex({ reqIdFormat: 'REQ-\\d{3}', profile: 'standard' })), ['REQ-001', 'REQ-123'])
  assert.equal(reqIdRegex({ reqIdFormat: '(?P<x>REQ)-\\d+', profile: 'standard' }).source, '(?<x>REQ)-\\d+')
  assert.equal(reqIdRegex({ reqIdFormat: '([', profile: 'full' }).source, 'REQ-CSCI-\\d{2}-\\d{3}')
  assert.equal(reqIdRegex({ reqIdFormat: 'x*', profile: 'standard' }).source, 'REQ-\\d{3}')
})

test('config: the maintainer profile reads REQ-AIDLC-NNN ids like the kit (profiles.py)', () => {
  const maintainer = resolveConfig('profile = "maintainer"\n[identifiers]\nreq_id_format = "auto"\n')
  assert.equal(maintainer.reqIdFormat, 'REQ-(?:\\d{3}|AIDLC-\\d{3})')
  assert.deepEqual(maintainer.problems, [])
  const regex = reqIdRegex(maintainer)
  assert.deepEqual('REQ-001, REQ-AIDLC-009 and REQ-AIDLC-9'.match(regex), ['REQ-001', 'REQ-AIDLC-009'])
  const task = parseTask('# Task 5: Kit work\n\n## Status:\npending\n\n## Requirements\n- REQ-AIDLC-012\n- REQ-003\n', 'task-5-kit-work.md', regex)!
  assert.deepEqual(task.requirements, ['REQ-AIDLC-012', 'REQ-003'])
  assert.deepEqual(parseRequirements('### REQ-AIDLC-001: Kit namespace\n\n### REQ-002: Plain\n', regex), [
    { id: 'REQ-AIDLC-001', title: 'Kit namespace' }, { id: 'REQ-002', title: 'Plain' },
  ])
})

test('config: a requirement id pattern that could freeze the host is refused, reported, and the profile default used', () => {
  // The kit's four profile patterns pass (kit/aidlc/cli/profiles.py).
  for (const pattern of ['REQ-\\d{3}', 'REQ-CSCI-\\d{2}-\\d{3}', 'REQ-(?:\\d{3}|AIDLC-\\d{3})']) assert.equal(reqPatternProblem(pattern), null, pattern)
  for (const profile of ['minimal', 'standard', 'full', 'maintainer'] as const) {
    assert.equal(reqPatternProblem(PROFILE_REQ[profile]), null, profile)
    assert.deepEqual(resolveConfig(`profile = "${profile}"\n`).problems, [], profile)
  }
  // Other ordinary forms pass too (a repeated group without a quantifier or alternation inside is linear).
  for (const pattern of ['REQ-[A-Z]+-\\d+', '(?P<id>REQ-\\d{3})', 'REQ-\\d{3}(?:\\.\\d+)?', '[A-Z]{2,5}-\\d{1,4}', '(?:REQ-\\d{3}){1,}']) {
    assert.equal(reqPatternProblem(pattern), null, pattern)
  }
  // Refused: nested or ambiguous quantifiers, backreferences, too long, does not compile, matches "".
  const refused = [
    '(R+)+E$', '(a*)*b', '(?:\\d+)*x', '(a|aa)+$', '(x+){2,9}', '\\d+\\d+', '.*.*=', '(R)\\1', '(?<a>R)\\k<a>', '(?P<a>R)(?P=a)',
    `REQ-${'\\d'.repeat(60)}`, '([', 'x*',
  ]
  for (const pattern of refused) assert.notEqual(reqPatternProblem(pattern), null, pattern)
  // Side by side: unbounded neighbours whose characters cannot overlap pass (REQ12-style ids);
  // neighbours that can overlap, or that are not a known set, stay refused.
  for (const pattern of ['[A-Z]+\\d+', '[A-Z]+-?\\d+', '[A-Za-z]+\\d+', 'REQ\\d+', '[A-Z]+_\\d+', '\\d+[a-z]+', '[A-Z]+(?:-\\d{3})+', '[A-Z]+\\s+\\d+']) {
    assert.equal(reqPatternProblem(pattern), null, pattern)
  }
  for (const pattern of ['\\w+\\d+', '.+.+', '[A-Z0-9]+\\d+', '\\d+\\d+', '\\d+-?\\d+', '\\d+\\d\\d+', '[^-]+\\d+', '\\d+(\\d+)', '(\\d+)\\d+', '\\w+[A-Z]+']) {
    assert.match(reqPatternProblem(pattern) ?? '', /side by side/u, pattern)
  }
  // A repeated group whose parts vary in length is refused too (`(?:\d\d?)+` splits a digit run many ways).
  assert.equal(reqPatternProblem('(?:\\d\\d?)+x'), 'a repeated group holds a quantifier or an alternation')
  assert.equal(reqPatternProblem('(?:\\d+){2}'), 'a repeated group holds a quantifier or an alternation')
  for (const profile of ['minimal', 'standard', 'full', 'maintainer'] as const) assert.equal(reqPatternProblem(PROFILE_REQ[profile]), null, profile)
  // Every part whose count varies counts, not only unbounded ones: a chain of `\d?` or `\d{0,99}`
  // splits a digit run in exponentially many ways. Optional groups and groups with their own
  // alternation are parts of varying length too, and an unread `(?` group head is refused.
  // (These are never run against input here.)
  const varying = [
    '\\d?'.repeat(39) + 'x', '\\d{0,99}'.repeat(6) + 'x', '\\d{1,9}'.repeat(13) + 'x', '\\d?\\d?', '\\d{1,9}\\d{1,9}x',
    '(\\d)?'.repeat(23) + 'x', '(\\d|)'.repeat(23) + 'x', '(\\d)?(\\d)?x', '(\\d|)(\\d|)x', '\\d?(\\d)?x', '\\d?(\\d)?\\d?(\\d)?x',
  ]
  for (const pattern of varying) assert.match(reqPatternProblem(pattern) ?? '', /side by side/u, pattern)
  // Two alternatives of one group that can match the same input multiply the paths group by group
  // even when the sets change from group to group: an alternative that starts with characters an
  // earlier one starts with, or two that can match nothing, are refused (never run here either).
  const sameAlternatives = [
    '(|)'.repeat(39) + 'x', '(?:|)'.repeat(23) + 'x', [...'abcdefghijklmnopqrs'].map(letter => `(${letter}?|)`).join('') + 'x',
    '(\\d|\\d)(\\s|\\s)'.repeat(8) + 'x', '(\\d|\\d|\\d)(\\s|\\s|\\s)'.repeat(5) + 'x', '(\\d|\\w)(\\s|\\s)x', '(a|a)(b|b)x',
    '(?:\\d(?:x|)|\\dx)y', '(?=(\\d|\\d)(\\s|\\s))REQ-\\d+', '(?:\\d|\\d\\d)(?:\\d|\\d\\d)x',
  ]
  for (const pattern of sameAlternatives) {
    assert.ok(pattern.length <= 120, pattern)
    assert.equal(reqPatternProblem(pattern), 'two alternatives of a group can match the same characters', pattern)
  }
  for (const pattern of ['\\d+(?<$a>\\d+)x', '\\d+(?<$a>\\d+)(?<$b>\\d+)(?<$c>\\d+)x', '\\d+(?<\u00f1>\\d+)x', '(?i)REQ-\\d+', '(?i:REQ)-\\d+']) {
    assert.equal(reqPatternProblem(pattern), 'it uses a group form the host does not read', pattern)
  }
  for (const pattern of [
    '[A-Z]{2,5}-\\d{1,4}', '[A-Z]{2,5}\\d{1,4}', 'REQ-?\\d+', 'REQ-\\d{3}[a-z]?', '\\d\\d?', 'REQ-(?:\\d{3}|AIDLC-\\d{3})',
    'REQ-\\d{3}(?:\\.\\d+)?', 'REQ-\\d+(?:-\\d+)?', '(?:REQ|FR|NFR)-\\d+', '(?:REQ|FR)\\d+', 'REQ(?:-[A-Z]+)?-\\d+', '(?P<id>REQ-\\d{3})',
    '(?<id>REQ-\\d{3})', '(?:REQ-\\d{3}){1,}',
    // Alternatives that are plain literal strings, all different, pass even when they share a start;
    // the top level's own alternatives are not compared.
    '(?:REQ|RFC)-\\d+', '(?:REQ|REQ-AIDLC)-\\d{3}', 'REQ-\\d+|FR-\\d+',
  ]) assert.equal(reqPatternProblem(pattern), null, pattern)
  for (const profile of ['minimal', 'standard', 'full', 'maintainer'] as const) assert.equal(reqPatternProblem(PROFILE_REQ[profile]), null, profile)
  const chain = resolveConfig(`profile = "standard"\n[identifiers]\nreq_id_format = '${'\\d?'.repeat(39)}x'\n`)
  assert.equal(chain.reqIdFormat, 'REQ-\\d{3}')
  assert.deepEqual(chain.problems, [
    'identifiers.req_id_format is not used (two parts of varying length that can match the same characters stand side by side); the standard default is used',
  ])
  const emptyChain = resolveConfig(`profile = "standard"\n[identifiers]\nreq_id_format = '${'(|)'.repeat(39)}x'\n`)
  assert.equal(emptyChain.reqIdFormat, 'REQ-\\d{3}')
  assert.deepEqual(emptyChain.problems, [
    'identifiers.req_id_format is not used (two alternatives of a group can match the same characters); the standard default is used',
  ])
  // An accepted id format is used as written, with no problem reported.
  const req12 = resolveConfig("profile = \"standard\"\n[identifiers]\nreq_id_format = '[A-Z]+\\d+'\n")
  assert.deepEqual(req12.problems, [])
  assert.equal(req12.reqIdFormat, '[A-Z]+\\d+')
  assert.deepEqual('REQ12, AB7 and req3'.match(reqIdRegex(req12)), ['REQ12', 'AB7'])
  const config = resolveConfig('profile = "full"\n[identifiers]\nreq_id_format = "(R+)+E$"\n')
  assert.equal(config.reqIdFormat, 'REQ-CSCI-\\d{2}-\\d{3}')
  assert.deepEqual(config.problems, ['identifiers.req_id_format is not used (a repeated group holds a quantifier or an alternation); the full default is used'])
  assert.equal(reqIdRegex({ reqIdFormat: '(R+)+E$', profile: 'standard' }).source, 'REQ-\\d{3}')
  // The refused pattern is never run, so input that would backtrack for minutes is harmless.
  const started = performance.now()
  assert.equal(`${'R'.repeat(5000)}x`.match(reqIdRegex(config)), null)
  assert.ok(performance.now() - started < 1000)
})

test('toml: values nested deeper than the cap are a reported problem, never a stack overflow', () => {
  const deep = `a = 1\nx = ${'['.repeat(5000)}${']'.repeat(5000)}\nb = "ok"\ny = ${'{ k = '.repeat(5000)}1${' }'.repeat(5000)}\n`
  const { table, problems } = parseToml(deep)
  assert.equal(tomlGet(table, 'a'), 1)
  assert.equal(tomlGet(table, 'b'), 'ok')
  assert.equal(tomlGet(table, 'x'), undefined)
  assert.equal(tomlGet(table, 'y'), undefined)
  assert.deepEqual(problems, ['line 2: a value is nested deeper than 32 levels', 'line 4: a value is nested deeper than 32 levels'])
  // Up to the cap reads normally.
  const ok = parseToml(`x = ${'['.repeat(TOML_MAX_DEPTH)}1${']'.repeat(TOML_MAX_DEPTH)}\n`)
  assert.deepEqual(ok.problems, [])
  let value: unknown = tomlGet(ok.table, 'x')
  for (let i = 0; i < TOML_MAX_DEPTH; i++) value = (value as unknown[])[0]
  assert.equal(value, 1)
  // A config that deep still resolves: the bad line is reported, the rest is read.
  const config = resolveConfig(`profile = "full"\n[gates]\naudit = ${'['.repeat(5000)}\n`)
  assert.equal(config.profile, 'full')
  assert.equal(config.problems.length, 1)
})

test('task: status values of the kit (TSK), with since and commit', () => {
  assert.deepEqual(parseStatus('pending'), { status: 'pending', since: null, commit: null, raw: 'pending', valid: true })
  assert.deepEqual(parseStatus('in_progress (2026-11-12)'), { status: 'in_progress', since: '2026-11-12', commit: null, raw: 'in_progress (2026-11-12)', valid: true })
  assert.equal(parseStatus('in_progress').valid, true)
  assert.equal(parseStatus('review').status, 'review')
  assert.deepEqual(parseStatus('complete (commit 1f3a9c2, 2026-11-01)'), { status: 'complete', since: '2026-11-01', commit: '1f3a9c2', raw: 'complete (commit 1f3a9c2, 2026-11-01)', valid: true })
  assert.deepEqual(parseStatus('abandoned (2026-11-02, superseded)').since, '2026-11-02')
  const loose = parseStatus('complete, see PR')
  assert.equal(loose.status, 'complete')
  assert.equal(loose.valid, false)
  assert.equal(parseStatus('done!').status, 'pending')
})

test('task: the recorded task file with a byte order mark keeps its title (the kit returns "")', () => {
  const raw = readFileSync(fixtures('recorded', 'proj', 'aidlc', 'tasks', 'task-2-port-parser.md'), 'utf8')
  const resume = JSON.parse(readFileSync(fixtures('recorded', 'kit', 'proj-resume.json'), 'utf8').replace(/^\ufeff/u, '')) as { tasks: { title: string }[] }
  assert.equal(resume.tasks[0]!.title, '')
  const task = parseTask(raw, 'task-2-port-parser.md', REQ)!
  assert.equal(task.title, 'Port the parser module')
  assert.equal(task.type, 'Feature')
  assert.equal(task.priority, 'Medium')
  assert.equal(task.scope, 'Standard')
  assert.equal(task.phase, 'standalone')
  assert.deepEqual(task.status, { status: 'in_progress', since: '2026-11-12', commit: null, raw: 'in_progress (2026-11-12)', valid: true })
  assert.deepEqual(task.requirements, ['REQ-001'])
  assert.deepEqual(task.designRefs, ['docs/design/lld/example.md#section'])
  assert.deepEqual(task.dependsOn, [])
  assert.deepEqual(task.subtasks, [{ id: '2.1', title: '<description>', done: 0, total: 1 }])
  assert.deepEqual(task.acceptance, { done: 0, total: 3 })
  assert.deepEqual(task.problems, [])
})

test('task: the same file with BOM and CRLF parses identically to its LF form', () => {
  const spec = TASK_SPECS.find(s => s.id === 42)!
  const lf = parseTask(taskFile(spec), 'task-42-streaming-writer.md', REQ)!
  const crlf = parseTask(`\ufeff${taskFile(spec).replace(/\n/gu, '\r\n')}`, 'task-42-streaming-writer.md', REQ)!
  assert.equal(crlf.hasBom, true)
  assert.deepEqual({ ...crlf, hasBom: false }, lf)
  assert.equal(lf.title, 'Streaming writer for CSV and Parquet')
  assert.deepEqual(lf.subtasks.map(s => [s.id, s.title, s.done, s.total]), [
    ['42.1', 'Row-group writer', 1, 3], ['42.2', 'CSV and Parquet parity test', 0, 2], ['42.3', 'Memory ceiling test', 0, 1],
  ])
  assert.deepEqual(lf.dependsOn, [41])
  assert.deepEqual(lf.requirements, ['REQ-003', 'REQ-004'])
  assert.deepEqual(lf.designRefs, ['docs/design/hld/export-pipeline.md#task-42'])
})

test('task: requirements and dependencies ignore comments; a missing status is a problem; bad names are refused', () => {
  const text = '# Task 9: Nine\n\n## Requirements\n<!-- e.g. REQ-999 -->\n\n## Dependencies\n<!-- Task 1 -->\n- Task 3, then Task 4 and Task 3 again; Task 9 is self\n'
  const task = parseTask(text, 'task-9-nine.md', REQ)!
  assert.deepEqual(task.requirements, [])
  assert.deepEqual(task.dependsOn, [3, 4])
  assert.equal(task.status.status, 'pending')
  assert.equal(task.problems.length, 1)
  assert.equal(parseTask(text, 'task-x.md', REQ), null)
  assert.equal(parseTask(text, 'Task-9-Nine.md', REQ), null)
  assert.deepEqual(dependencyIds('- None', 1), [])
  const prose = parseTask('# Untitled\n\nThis task covers REQ-004.\n## Status:\nreview\n', 'task-5-five.md', REQ)!
  assert.deepEqual(prose.requirements, ['REQ-004'])
  assert.equal(prose.title, 'Untitled')
  assert.equal(parseTask('no heading', 'task-6-six-things.md', REQ)!.title, 'six things')
  assert.equal(parseTask(DONE_TASK, 'task-40-export-v1-cleanup.md', REQ)!.status.commit, '1f3a9c2')
})

test('plan: title, status, overview, Task Breakdown ids and milestones (PLN-4.8)', () => {
  const plan = parsePlan(PLAN, 'plan-export-v2.md')
  assert.equal(plan.title, 'Export v2')
  assert.equal(plan.status, 'active')
  assert.equal(plan.statusValid, true)
  assert.equal(plan.overview, 'Ship the v2 invoice export: schema, streaming writer, backfill, rate limits, audit log and rollout.')
  assert.deepEqual(plan.tasks, [41, 42, 43, 44, 45, 46])
  assert.deepEqual(plan.milestones, [
    { name: 'Wave 1', due: '2026-11-12', tasks: [41, 42, 43] },
    { name: 'Wave 2', due: '2026-11-20', tasks: [44, 45, 46] },
  ])
  assert.deepEqual(plan.milestoneProblems, [])
  assert.deepEqual(breakdownIds('## Task Breakdown\n\n| Task | Title |\n|---|---|\n| NN | x |\n| 7 | y |\n'), [7])
})

test('plan: milestone problems match the kit (unknown task, bad date, duplicate name, task twice, no tasks)', () => {
  const text = `## Task Breakdown\n\n| Task | T |\n|---|---|\n| 1 | a |\n| 2 | b |\n\n## Milestones\n\n| Milestone | Due | Tasks |\n|---|---|---|\n| A | 2026-13-45 | 1 |\n| A | 2026-11-01 | 2, 1 |\n| B | 2026-11-02 | 9 |\n| C | 2026-11-03 | none |\n|  | 2026-11-04 | 1 |\n`
  const { milestones: list, problems } = milestones(text)
  assert.deepEqual(list.map(m => m.name), ['A', 'B'])
  assert.equal(problems.length, 6)
  assert.deepEqual(milestones('## Milestones\nNone\n'), { milestones: [], problems: [] })
  assert.equal(parsePlan('# Plan\n\n## Status:\nshipping\n', 'plan-x.md').statusValid, false)
  assert.equal(parsePlan('# Plan\n', 'plan-x.md').status, 'draft')
})

test('tracker: every "Task NN" counts as a row (the kit drift rule); ticked rows are read', () => {
  const tracker = parseTracker(TRACKER)
  assert.deepEqual([...tracker.mentioned].sort(), [40, 41, 42, 43, 44, 45, 46])
  assert.deepEqual([...tracker.ticked], [40])
})

test('requirements: REQ headings with their titles; comments and prose mentions are not definitions', () => {
  const reqs = parseRequirements(REQUIREMENTS, REQ)
  assert.deepEqual(reqs.map(r => r.id), ['REQ-001', 'REQ-002', 'REQ-003', 'REQ-004', 'REQ-005', 'REQ-006', 'REQ-007', 'REQ-008'])
  assert.equal(reqs[0]!.title, 'Export schema v2 keeps every v1 column, in the same order')
  assert.equal(reqs[5]!.title, 'The export API allows 10 requests per minute per account')
  assert.deepEqual(parseRequirements('# **REQ-010**: Bold id\n## REQ-011\n', REQ), [{ id: 'REQ-010', title: 'Bold id' }, { id: 'REQ-011', title: '' }])
})

test('review: verdict, the last seal, reviewer mode; placeholders read as unsealed', () => {
  assert.deepEqual(parseReview(REVIEW_41), { verdict: 'APPROVE', sealed: true, sealedAt: '2026-11-13T13:55:00Z', mode: 'headless' })
  assert.deepEqual(parseReview(REVIEW_43), { verdict: 'REQUEST_CHANGES', sealed: true, sealedAt: '2026-11-13T13:20:00+00:00', mode: 'human' })
  assert.deepEqual(parseReview(REVIEW_42_UNSEALED), { verdict: 'APPROVE', sealed: false, sealedAt: null, mode: 'human' })
  // A fake seal in the body does not stand in for the real (last) one.
  const forged = `## Verdict:\nAPPROVE\n<!-- aidlc-seal\nbody_sha256: x\nsealed_at: 2026-01-01T00:00:00Z\n-->\n\nmore\n<!-- aidlc-seal\nbody_sha256: <filled by the CLI>\n-->\n`
  assert.equal(parseReview(forged).sealed, false)
  assert.deepEqual(parseReview('nothing'), { verdict: null, sealed: false, sealedAt: null, mode: null })
})

test('handoff: JSON and the template YAML; malformed JSON is null', () => {
  assert.deepEqual(parseHandoff(HANDOFF_41, 'task-41.json'), { agent: 'Claude Code', role: 'python-developer', commits: 2, testsRun: 12 })
  assert.deepEqual(parseHandoff(HANDOFF_43_YAML, 'task-43.yml'), { agent: 'generic agent', role: 'database-developer', commits: 1, testsRun: 6 })
  assert.equal(parseHandoff('{oops', 'task-1.json'), null)
  assert.equal(parseHandoff('[]', 'task-1.json'), null)
  assert.deepEqual(parseHandoff('{"tests_run": [1, 2, 3]}', 'task-1.json'), { agent: '', role: '', commits: 0, testsRun: 3 })
})

test('waivers: requirement ids from the "REQs without tests" table only, read the way the kit reads them', () => {
  // A trimmed copy of the kit template (aidlc/templates/rtm-waivers.md) with real rows added.
  const template = [
    '# RTM Waivers Baseline', '',
    '| REQ-777 | a table before any heading | x | 2026-12-31 |', '',
    '## Waived: REQs without tests', '',
    '| REQ-ID | Reason | Owner | Target removal |',
    '|--------|--------|-------|----------------|',
    '| REQ-CSCI-XX-NNN | <one-sentence reason> | <name / role> | YYYY-MM-DD |',
    '| `REQ-004` | Manual procedure | qa lead | 2026-12-31 |',
    '|| REQ-005 | double pipes are stripped too | qa | 2026-12-31 ||',
    '   | REQ-006 | indented row | qa | 2026-12-31 |',
    '| REQ-007 | three cells only | qa |',
    '| - | a dash row | qa | 2026-12-31 |',
    '| | an empty id | qa | 2026-12-31 |',
    '| REQ-008 |  |  |  |',
    '<!--', '| REQ-009 | inside a comment, still read by the kit | qa | 2026-12-31 |', '-->',
    '', '## Waived: Tests without `Verifies:` tags', '',
    '| Test path | Reason | Owner | Target removal |', '|---|---|---|---|',
    '| `REQ-010` | a test path row | qa | 2026-12-31 |',
    '', '## Waived: Tests verifying unknown REQs', '', '| `REQ-011` | unknown | qa | 2026-12-31 |',
    '', '## Waived: Design references that don’t resolve', '', '| REQ-012 | ref | qa | 2026-12-31 |',
    '', '## Waived: Other RTM violations', '', '| Type | Identifier | Reason | Owner | Target removal |', '| REQ-013 | other | x | qa | 2026-12-31 |',
    '', '### REQs without tests (a third-level heading is not a section)', '| REQ-014 | still other | qa | 2026-12-31 |',
    '', '## reqs WITHOUT tests, again', '', '| REQ-015 | second reqs table | qa | 2026-12-31 |',
  ]
  const expected = ['REQ-CSCI-XX-NNN', 'REQ-004', 'REQ-005', 'REQ-006', 'REQ-008', 'REQ-009', 'REQ-015']
  assert.deepEqual([...parseWaivedReqs(template.join('\n'))], expected)
  // CRLF and the other line breaks Python splitlines honours read the same.
  assert.deepEqual([...parseWaivedReqs(template.join('\r\n'))], expected)
  assert.deepEqual([...parseWaivedReqs(template.join(' '))], expected)
  // A byte order mark keeps the first line from being a heading, as in the kit (it reads utf-8, not utf-8-sig).
  assert.deepEqual([...parseWaivedReqs('﻿## Waived: REQs without tests\n| REQ-001 | r | o | 2026-12-31 |\n')], [])
  assert.deepEqual([...parseWaivedReqs('## Waived: REQs without tests\n| REQ-001 | r | o | 2026-12-31 |\n')], ['REQ-001'])
  // The kit maintainer file: the REQ table is empty.
  assert.deepEqual([...parseWaivedReqs('## Waived: REQs without tests\n\nREQ-AIDLC-026 through REQ-AIDLC-041 were drafted.\n\n| REQ-ID | Reason | Owner | Target removal |\n|--------|--------|-------|----------------|\n\n> Empty means no waivers.\n')], [])
  assert.deepEqual([...parseWaivedReqs('')], [])
})
