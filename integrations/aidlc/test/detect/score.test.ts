import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decideDetection, ENTER_POINTS, scoreGeneral, scoreIntent, summarizeEntries, toDetectRecord } from '../../src/detect/index.js'
import type { IntentResult } from '../../src/detect/index.js'
import { validateRecord } from '../../src/contract/index.js'
import { FIXTURES } from './fixtures/workspaces.js'
import type { FixtureName } from './fixtures/workspaces.js'

const SNIPPET_30 = [
  '```cpp',
  ...Array.from({ length: 30 }, (_, index) => `  total += values[${String(index)}] * weight; // step ${String(index)}`),
  '```',
].join('\n')
const SNIPPET_20_UNFENCED = Array.from({ length: 20 }, (_, index) => `int helper${String(index)}(int a) { return a + ${String(index)}; }`).join('\n')

interface Row {
  id: number
  prompt: string
  fixture: FixtureName
  trigger: boolean
  band?: 'enter' | 'borderline' | 'below'
  kind?: 'translation' | 'refactor'
  pair?: [string, string]
  scope?: 'unit' | 'module' | 'project'
  points?: number
}

// maps/translation.md section 4, all 18 rows.
const CAMPAIGN_TABLE: Row[] = [
  { id: 1, prompt: 'Port this whole codebase from C++ to Rust and keep behaviour identical.', fixture: 'A', trigger: true, kind: 'translation', pair: ['C++', 'Rust'], scope: 'project', points: 95 },
  { id: 2, prompt: "We need to migrate the engine to memory-safe Rust, it's about 50k lines of C++.", fixture: 'A', trigger: true, kind: 'translation', pair: ['C++', 'Rust'], points: 95 },
  { id: 3, prompt: 'Rewrite src/net in Rust, one module at a time, with FFI so the rest keeps working.', fixture: 'A', trigger: true, kind: 'translation', pair: ['C++', 'Rust'], scope: 'module', points: 80 },
  { id: 4, prompt: 'Convert our JavaScript project to TypeScript with strict mode.', fixture: 'C', trigger: true, kind: 'translation', pair: ['JavaScript', 'TypeScript'], points: 70 },
  { id: 5, prompt: 'Translate the data pipeline from Python to Go.', fixture: 'B', trigger: true, band: 'borderline', kind: 'translation', pair: ['Python', 'Go'], scope: 'module', points: 55 },
  { id: 6, prompt: 'Replace every use of the old logging library with the new one across the repo.', fixture: 'A', trigger: true, kind: 'refactor', points: 95 },
  { id: 7, prompt: 'Upgrade all class components to hooks across the app.', fixture: 'C', trigger: true, kind: 'refactor', pair: ['class components', 'hooks'], points: 95 },
  { id: 8, prompt: 'Change all int32 IDs to int64 throughout the project.', fixture: 'A', trigger: true, kind: 'refactor', pair: ['int32', 'int64'], points: 95 },
  { id: 9, prompt: "What's the Rust equivalent of std::shared_ptr?", fixture: 'A', trigger: false },
  { id: 10, prompt: `Convert this function to Rust:\n${SNIPPET_30}`, fixture: 'A', trigger: false },
  { id: 11, prompt: 'Refactor parse_header to remove the duplicated branch.', fixture: 'A', trigger: false },
  { id: 12, prompt: 'Write a new CLI in Rust that resizes images.', fixture: 'D', trigger: false },
  { id: 13, prompt: 'Port the C++ code to Rust.', fixture: 'D', trigger: false, pair: ['C++', 'Rust'], points: 20 },
  { id: 14, prompt: 'Explain how C2Rust works.', fixture: 'A', trigger: false },
  { id: 15, prompt: 'Fix the failing test in poly_test.cpp.', fixture: 'A', trigger: false },
  { id: 16, prompt: 'Can you translate the README to Spanish?', fixture: 'B', trigger: false },
  { id: 17, prompt: 'Should we move from C++ to Rust? Give me pros and cons.', fixture: 'A', trigger: false, pair: ['C++', 'Rust'], points: 30 },
  { id: 18, prompt: 'Gradually move the codebase to Rust, start with the leaf utilities.', fixture: 'A', trigger: true, kind: 'translation', pair: ['C++', 'Rust'], scope: 'project', points: 70 },
]

const bandOfPoints = (points: number): 'enter' | 'borderline' | 'below' => (points >= 70 ? 'enter' : points >= 45 ? 'borderline' : 'below')
const describe = (result: IntentResult): string => `${String(result.points)} [${result.signals.map(signal => `${signal.id}:${String(signal.points)}`).join(', ')}]`

/** A model double for the borderline call: says translation at module scope for row 5, as L7 expects of the live model. */
const AGREES = { ok: true as const, verdict: { intent: 'translation' as const, source: 'Python', target: 'Go', scope: 'module' as const, confidence: 0.85 } }

test('campaign table: 18 of 18 rows decide as maps/translation.md section 4 says', () => {
  let passed = 0
  for (const row of CAMPAIGN_TABLE) {
    const summary = FIXTURES[row.fixture]()
    const result = scoreIntent(row.prompt, summary)
    const label = `row ${String(row.id)}: ${describe(result)}`
    if (row.points !== undefined) assert.equal(result.points, row.points, label)
    assert.equal(bandOfPoints(result.points), row.band ?? (row.trigger ? 'enter' : 'below'), label)
    if (row.kind) assert.equal(result.kind, row.kind, label)
    if (row.pair) assert.deepEqual(result.pair, { from: row.pair[0], to: row.pair[1] }, label)
    if (row.scope) assert.equal(result.scope, row.scope, label)
    // The decision: score alone for the clear rows, the borderline call (a double here, live in L7) for row 5.
    const first = decideDetection({ text: row.prompt, campaign: result, general: scoreGeneral(row.prompt, summary) })
    const decision = first.action === 'ask' ? decideDetection({ text: row.prompt, campaign: result, general: scoreGeneral(row.prompt, summary), verdict: AGREES }) : first
    const entered = decision.action === 'enter' && decision.track === 'campaign'
    assert.equal(entered, row.trigger, `${label}: decision ${decision.action}`)
    if (row.band === 'borderline') assert.equal(first.action, 'ask', `${label}: the borderline row asks the model`)
    passed += 1
  }
  assert.equal(passed, 18)
})

test('row 13 says no C++ was found, and row 17 counts the advice as a negative', () => {
  const absent = scoreIntent('Port the C++ code to Rust.', FIXTURES.D())
  assert.ok(absent.signals.some(signal => signal.id === 'source-absent' && signal.text === 'No C++ files were found in this workspace.'))
  const advice = scoreIntent('Should we move from C++ to Rust? Give me pros and cons.', FIXTURES.A())
  assert.ok(advice.signals.some(signal => signal.id === 'question' && signal.points === -40))
})

test('row 1 lists its signals in plain words, strongest first', () => {
  const result = scoreIntent('Port this whole codebase from C++ to Rust and keep behaviour identical.', FIXTURES.A())
  assert.deepEqual(result.signals.map(signal => signal.id), ['pair', 'scale', 'source-sizeable', 'verification', 'fresh-target', 'build-system'])
  assert.deepEqual(result.signals.map(signal => signal.text), [
    'You asked to port the code from C++ to Rust.',
    'The request covers the whole codebase.',
    'The workspace has 48,210 lines of C++ in 312 files.',
    'You asked for identical behaviour, which needs output checks.',
    'There is no Rust project here yet.',
    'A build system was found (CMake).',
  ])
  assert.equal(result.adapter, 'cpp->rust')
  assert.deepEqual(result.sides, { from: { id: 'cpp', name: 'C++' }, to: { id: 'rust', name: 'Rust' } })
  const record = toDetectRecord(result, FIXTURES.A(), '2026-11-13T10:00:00.000Z')
  assert.equal(validateRecord('plugin:aidlc/detect', record).ok, true)
  assert.deepEqual({ lines: record.lines, files: record.files, score: record.score }, { lines: 48_210, files: 312, score: 0.95 })
})

// Twenty ordinary prompts (a coding session's usual traffic): none may trigger or even reach the band.
const ORDINARY: [string, FixtureName][] = [
  ['Fix the null pointer crash in parser.cpp when the input is empty.', 'A'],
  ['Add a unit test for the tokenizer edge case with trailing whitespace.', 'A'],
  ['Why does the build fail on Windows?', 'A'],
  ['Rename the variable tmp to buffer in this function.', 'A'],
  ['Explain what the Session class does.', 'A'],
  ['Can you update the README with the new install steps?', 'C'],
  ['Write a commit message for these changes.', 'A'],
  ['Make the login button blue.', 'C'],
  ['Bump the version to 1.2.3 in package.json.', 'C'],
  ['How do I convert a std::string to an int in C++?', 'A'],
  ['Translate the error message into French.', 'C'],
  ['Convert this CSV to JSON.', 'B'],
  ['Run the tests and tell me what fails.', 'A'],
  ['Update the logging library to the latest version.', 'A'],
  ['Move the helper functions from utils.py to helpers.py.', 'B'],
  ['What is the difference between Rust and Go for this kind of service?', 'A'],
  ['Refactor this function to use early returns.', 'A'],
  [`Port the sort helper to Rust:\n${SNIPPET_20_UNFENCED}`, 'A'],
  ['Change the port from 8080 to 3000 in the server config.', 'C'],
  ['Switch the default branch name from master to main in the CI script.', 'A'],
]

test('20 ordinary prompts: 0 false triggers, all under 0.45', () => {
  assert.equal(ORDINARY.length, 20)
  for (const [prompt, fixture] of ORDINARY) {
    const summary = FIXTURES[fixture]()
    const result = scoreIntent(prompt, summary)
    assert.ok(result.points < 45, `${prompt.split('\n')[0] ?? ''}: ${describe(result)}`)
    const decision = decideDetection({ text: prompt, campaign: result, general: null })
    assert.equal(decision.action, 'none', prompt)
  }
})

test('edge rule: human languages never count as languages', () => {
  for (const prompt of [
    'Translate the README from English to Spanish across the whole repo.',
    'Translate all the comments in the codebase to German.',
    'Convert the docs from French to English.',
  ]) {
    const result = scoreIntent(prompt, FIXTURES.A())
    assert.equal(result.pair, null, prompt)
    assert.ok(result.points < 45, `${prompt}: ${describe(result)}`)
  }
  assert.ok(scoreIntent('Can you translate the README to Spanish?', FIXTURES.A()).signals.some(signal => signal.id === 'human-language'))
})

test('edge rule: file formats never count, but do not hide a real pair', () => {
  const formats = scoreIntent('Convert CSV to JSON for every file in the data folder.', FIXTURES.A())
  assert.equal(formats.pair, null)
  assert.ok(formats.signals.some(signal => signal.id === 'file-format'))
  assert.equal(formats.core, false, 'a format conversion across files is not a refactor campaign')
  assert.ok(formats.points < 45)
  const real = scoreIntent('Convert the CSV parser from Python to Rust.', FIXTURES.B())
  assert.deepEqual(real.pair, { from: 'Python', to: 'Rust' })
})

test('edge rule: "C" and "Go" count only where they read as languages', () => {
  assert.deepEqual(scoreIntent('Port the C library to Rust.', FIXTURES.A()).pair, { from: 'C', to: 'Rust' })
  assert.equal(scoreIntent('Pick option C and port it to Rust.', FIXTURES.A()).pair, null)
  const goAhead = scoreIntent('Go ahead and port the whole codebase to Rust.', FIXTURES.A())
  assert.deepEqual(goAhead.pair, { from: 'C++', to: 'Rust' })
  assert.ok(goAhead.points >= 70, describe(goAhead))
  assert.deepEqual(scoreIntent('Rewrite the Go service in Rust.', FIXTURES.A()).pair, { from: 'Go', to: 'Rust' })
})

test('edge rule: overlapping names resolve to the longest (Objective-C, C/C++, JavaScript, C2Rust, Node.js)', () => {
  assert.deepEqual(scoreIntent('Port the Objective-C app to Swift.', FIXTURES.A()).pair, { from: 'Objective-C', to: 'Swift' })
  assert.deepEqual(scoreIntent('Migrate our C/C++ sources to Rust.', FIXTURES.A()).pair, { from: 'C++', to: 'Rust' })
  assert.deepEqual(scoreIntent('Convert the JavaScript project to Java.', FIXTURES.C()).pair, { from: 'JavaScript', to: 'Java' })
  assert.deepEqual(scoreIntent('Rewrite the Node.js backend in Go.', FIXTURES.C()).pair, { from: 'JavaScript', to: 'Go' })
  assert.equal(scoreIntent('Explain how C2Rust works.', FIXTURES.A()).pair, null)
})

test('version, framework, arrow and construct pairs', () => {
  const python = scoreIntent('Migrate the project from Python 2 to 3.', FIXTURES.B())
  assert.deepEqual(python.pair, { from: 'Python 2', to: 'Python 3' })
  assert.equal(python.adapter, 'framework:python@2->python@3')
  assert.deepEqual(scoreIntent('Upgrade from Java 8 to Java 21 across all services.', FIXTURES.A()).pair, { from: 'Java 8', to: 'Java 21' })
  const angular = scoreIntent('Rewrite the AngularJS frontend in React.', FIXTURES.C())
  assert.deepEqual(angular.pair, { from: 'AngularJS', to: 'React' })
  assert.equal(angular.adapter, 'framework:angularjs->react')
  assert.deepEqual(scoreIntent('Python -> Go for the whole pipeline module.', FIXTURES.B()).pair, { from: 'Python', to: 'Go' })
  assert.deepEqual(scoreIntent('Convert all callbacks to async/await across the codebase.', FIXTURES.C()).pair, { from: 'callbacks', to: 'async/await' })
  assert.deepEqual(scoreIntent('Switch every test from Mocha to Vitest in the repo.', FIXTURES.C()).pair, { from: 'Mocha', to: 'Vitest' })
  assert.equal(scoreIntent('Change all int32 IDs to int64 throughout the project.', FIXTURES.A()).adapter, 'refactor:in-place')
})

test('a target alone takes the main language only with a scope word and a workspace', () => {
  assert.equal(scoreIntent('Rewrite the parser helper in Rust.', FIXTURES.A()).pair, null)
  assert.deepEqual(scoreIntent('Rewrite the networking module in Rust.', FIXTURES.A()).pair, { from: 'C++', to: 'Rust' })
  assert.equal(scoreIntent('Gradually move the codebase to Rust, start with the leaf utilities.', null).pair, null)
  // A source in another sentence counts when it reads as code.
  assert.deepEqual(scoreIntent('We have 50k lines of C++. Port it all to Rust.', FIXTURES.A()).pair, { from: 'C++', to: 'Rust' })
  assert.deepEqual(scoreIntent('Port the parser to Rust. The Python scripts stay.', FIXTURES.A()).pair, null)
})

/** A workspace whose main language is `main` (6,000 lines in 60 files) with a sizeable JavaScript front end (2,400 lines in 30 files). */
function mainWithJavaScript(ext: string, project: string): ReturnType<typeof summarizeEntries> {
  const entries = [
    ...Array.from({ length: 60 }, (_, index) => ({ path: `src/core/part${String(index)}${ext}`, lines: 100 })),
    ...Array.from({ length: 30 }, (_, index) => ({ path: `web/static/ui${String(index)}.js`, lines: 80 })),
    { path: project }, { path: 'web/package.json' },
  ]
  return summarizeEntries(entries, { source: 'git' })
}

test('a target that is already the main language never takes another language as the source', () => {
  const python = mainWithJavaScript('.py', 'pyproject.toml')
  assert.deepEqual(python.languages.map(language => language.id), ['python', 'javascript'])
  const upgrade = scoreIntent('Upgrade the whole project to Python 3.12.', python)
  assert.notEqual(upgrade.pair?.from, 'JavaScript', describe(upgrade))
  assert.ok(!upgrade.signals.some(signal => signal.text.includes('JavaScript')), describe(upgrade))
  // A versioned target stays a version migration of the same language.
  assert.deepEqual(upgrade.pair, { from: 'Python', to: 'Python 3.12' })
  assert.equal(upgrade.adapter, 'framework:python->python@3.12')

  const java = mainWithJavaScript('.java', 'build.gradle')
  assert.deepEqual(java.languages.map(language => language.id), ['java', 'javascript'])
  const migrate = scoreIntent('Migrate the codebase to Java 21', java)
  assert.notEqual(migrate.pair?.from, 'JavaScript', describe(migrate))
  assert.deepEqual(migrate.pair, { from: 'Java', to: 'Java 21' })
  assert.equal(migrate.adapter, 'framework:java->java@21')

  // No version: no pair at all.
  assert.equal(scoreIntent('Rewrite the whole codebase in Python.', python).pair, null)

  // Rows 3 and 18 are unchanged: C++ is the main language and not the target.
  const row3 = scoreIntent('Rewrite src/net in Rust, one module at a time, with FFI so the rest keeps working.', FIXTURES.A())
  assert.deepEqual([row3.pair, row3.points], [{ from: 'C++', to: 'Rust' }, 80])
  const row18 = scoreIntent('Gradually move the codebase to Rust, start with the leaf utilities.', FIXTURES.A())
  assert.deepEqual([row18.pair, row18.points], [{ from: 'C++', to: 'Rust' }, 70])
})

test('two listed names are not a pair; a direction word or "from" is needed', () => {
  for (const [prompt, fixture] of [
    ['Convert the Python and Go services to use gRPC.', 'A'],
    ['Convert the Python and Go services to use gRPC and keep behaviour identical.', 'A'],
    ['Move the Java and Kotlin modules into one Gradle build.', 'A'],
  ] as const) {
    const result = scoreIntent(prompt, FIXTURES[fixture]())
    assert.equal(result.pair, null, `${prompt}: ${describe(result)}`)
    assert.ok(result.points < 45, `${prompt}: ${describe(result)}`)
  }
  // Arrow, version and "from X to Y" forms still pair.
  assert.deepEqual(scoreIntent('Python -> Go for the whole pipeline module.', FIXTURES.B()).pair, { from: 'Python', to: 'Go' })
  assert.deepEqual(scoreIntent('Migrate the project from Python 2 to 3.', FIXTURES.B()).pair, { from: 'Python 2', to: 'Python 3' })
  assert.deepEqual(scoreIntent('Translate the data pipeline from Python to Go.', FIXTURES.B()).pair, { from: 'Python', to: 'Go' })
  // "instead of C++" is a source, so the other name is the target even with no "to".
  assert.deepEqual(scoreIntent('Rewrite the parser using Rust instead of C++.', FIXTURES.A()).pair, { from: 'C++', to: 'Rust' })
})

test('a sentence-initial "Go to" is the imperative, not the language', () => {
  const port = scoreIntent('Go to the networking module and port it to Rust.', FIXTURES.A())
  assert.deepEqual(port.pair, { from: 'C++', to: 'Rust' }, describe(port))
  assert.equal(port.points, 70, describe(port))
  assert.ok(!port.signals.some(signal => signal.id === 'source-absent'), describe(port))
  const settings = scoreIntent('Go to settings and convert the config to TypeScript', FIXTURES.C())
  assert.ok(settings.pair === null || settings.pair.from !== 'Go', describe(settings))
  assert.ok(!settings.signals.some(signal => /\bGo\b/u.test(signal.text)), describe(settings))
  // "Go -> Rust" and "from Go to Rust" still name Go.
  assert.deepEqual(scoreIntent('Go -> Rust for the whole service.', FIXTURES.A()).pair, { from: 'Go', to: 'Rust' })
  assert.deepEqual(scoreIntent('Port the backend from Go to Rust.', FIXTURES.A()).pair, { from: 'Go', to: 'Rust' })
})

test('a whole-project request with both sides named is not narrowed by an incidental identifier or code span', () => {
  const strict = scoreIntent('Convert our project from JavaScript to TypeScript with strictNullChecks enabled.', FIXTURES.C())
  assert.deepEqual(strict.pair, { from: 'JavaScript', to: 'TypeScript' })
  assert.ok(strict.points >= 70, describe(strict))
  assert.ok(!strict.signals.some(signal => signal.id === 'narrow'), describe(strict))
  assert.equal(strict.scope, 'project')
  const bridge = scoreIntent('Port our app from C++ to Rust and use `cxx` for the bridge', FIXTURES.A())
  assert.deepEqual(bridge.pair, { from: 'C++', to: 'Rust' })
  assert.ok(bridge.points >= 70, describe(bridge))
  // The explicit narrow words still count: "the X function" is one function, whatever else is said.
  const one = scoreIntent('Port the parse_header function of our app from C++ to Rust.', FIXTURES.A())
  assert.ok(one.signals.some(signal => signal.id === 'narrow'), describe(one))
  assert.ok(one.points < 45, describe(one))
  // Rows 9, 10, 11 and 15 stay below.
  for (const id of [9, 10, 11, 15]) {
    const row = CAMPAIGN_TABLE.find(candidate => candidate.id === id)
    assert.ok(row)
    const result = scoreIntent(row.prompt, FIXTURES[row.fixture]())
    assert.ok(result.points < 45, `row ${String(id)}: ${describe(result)}`)
  }
})

test('a sentence-initial contextual name before "to <language>" is the source, not the imperative', () => {
  const headline = scoreIntent('Go to Rust: migrate the whole service.', FIXTURES.A())
  assert.deepEqual(headline.pair, { from: 'Go', to: 'Rust' }, describe(headline))
  assert.notEqual(headline.pair?.from, 'C++', describe(headline))
  assert.ok(!headline.signals.some(signal => signal.id === 'inferred-pair'), describe(headline))
  assert.ok(headline.points < 70, describe(headline))
  const c = scoreIntent('C to Rust migration of the whole engine.', FIXTURES.A())
  assert.deepEqual(c.pair, { from: 'C', to: 'Rust' }, describe(c))
  const pascal = scoreIntent('Pascal to C# port of the whole app.', FIXTURES.A())
  assert.deepEqual(pascal.pair, { from: 'Pascal', to: 'C#' }, describe(pascal))
  // The imperatives keep their round-2 results.
  const port = scoreIntent('Go to the networking module and port it to Rust.', FIXTURES.A())
  assert.deepEqual([port.pair, port.points], [{ from: 'C++', to: 'Rust' }, 70], describe(port))
  const settings = scoreIntent('Go to settings and convert the config to TypeScript', FIXTURES.C())
  assert.ok(settings.pair === null || settings.pair.from !== 'Go', describe(settings))
  assert.ok(!settings.signals.some(signal => /\bGo\b/u.test(signal.text)), describe(settings))
})

test('a one-file request is narrowed even when it says "the code"', () => {
  const python = mainWithJavaScript('.py', 'pyproject.toml')
  for (const [prompt, summary] of [
    ['Port the code in `parser.cpp` from C++ to Rust.', FIXTURES.A()],
    ['Convert the code in `utils.py` from Python 2 to Python 3.', python],
    ['Port the code from C++ to Rust in parse_header', FIXTURES.A()],
  ] as const) {
    const result = scoreIntent(prompt, summary)
    assert.ok(result.pair !== null, `${prompt}: ${describe(result)}`)
    assert.ok(result.signals.some(signal => signal.id === 'narrow'), `${prompt}: ${describe(result)}`)
    assert.ok(result.points < 45, `${prompt}: ${describe(result)}`)
    assert.equal(result.scope, 'unit', `${prompt}: ${describe(result)}`)
  }
  const file = scoreIntent('Port the code in `parser.cpp` from C++ to Rust.', FIXTURES.A())
  assert.ok(file.signals.some(signal => signal.text === 'The request is about one file.'), describe(file))
  // A file-name span narrows even in a whole-project request.
  const span = scoreIntent('Port our app from C++ to Rust, starting with the code in `net/socket.cpp`.', FIXTURES.A())
  assert.ok(span.signals.some(signal => signal.id === 'narrow'), describe(span))
  // The two round-2 whole-project prompts still enter.
  const strict = scoreIntent('Convert our project from JavaScript to TypeScript with strictNullChecks enabled.', FIXTURES.C())
  assert.ok(strict.points >= 70, describe(strict))
  const bridge = scoreIntent('Port our app from C++ to Rust and use `cxx` for the bridge', FIXTURES.A())
  assert.ok(bridge.points >= 70, describe(bridge))
})

/** A workspace with two sizeable languages: `main` first (6,000 lines in 60 files), `second` after it (5,000 lines in 50 files). */
function twoLanguages(main: string, second: string, projectFiles: readonly string[]): ReturnType<typeof summarizeEntries> {
  const entries = [
    ...Array.from({ length: 60 }, (_, index) => ({ path: `src/main/part${String(index)}${main}`, lines: 100 })),
    ...Array.from({ length: 50 }, (_, index) => ({ path: `tools/part${String(index)}${second}`, lines: 100 })),
    ...projectFiles.map(path => ({ path })),
  ]
  return summarizeEntries(entries, { source: 'git' })
}

test('a versioned target whose language is sizeable but not the main one is a version upgrade of it', () => {
  for (const [ext, mainId, mainName, projectFiles] of [
    ['.ts', 'typescript', 'TypeScript', ['tsconfig.json', 'package.json', 'pyproject.toml']],
    ['.js', 'javascript', 'JavaScript', ['package.json', 'pyproject.toml']],
  ] as const) {
    const summary = twoLanguages(ext, '.py', projectFiles)
    assert.deepEqual(summary.languages.map(language => language.id), [mainId, 'python'])
    const upgrade = scoreIntent('Upgrade the whole codebase to Python 3.12.', summary)
    assert.deepEqual(upgrade.pair, { from: 'Python', to: 'Python 3.12' }, describe(upgrade))
    assert.equal(upgrade.adapter, 'framework:python->python@3.12')
    assert.ok(!upgrade.signals.some(signal => signal.text.includes(mainName)), describe(upgrade))
  }
  // A versioned target whose language is absent still takes the main language (C++ to Python 3.12 on A).
  assert.deepEqual(scoreIntent('Upgrade the whole codebase to Python 3.12.', FIXTURES.A()).pair, { from: 'C++', to: 'Python 3.12' })
})

test('two names with no direction word pair only through "from"/"of" or a replacement connector', () => {
  const python = mainWithJavaScript('.py', 'pyproject.toml')
  assert.ok((python.languages[0]?.lines ?? 0) >= 2000)
  for (const prompt of [
    'Rewrite the Python wrapper around the C++ library.',
    'Move the Python scripts that wrap the Rust CLI into tools/.',
    'Convert the Python tests that exercise the Rust extension to pytest.',
  ]) {
    const result = scoreIntent(prompt, python)
    assert.equal(result.pair, null, `${prompt}: ${describe(result)}`)
    assert.ok(result.points < 45, `${prompt}: ${describe(result)}`)
  }
  assert.deepEqual(scoreIntent('Port the renderer and replace the C++ engine with Rust.', FIXTURES.A()).pair, { from: 'C++', to: 'Rust' })
  assert.deepEqual(scoreIntent('Rewrite the C++ engine using Rust.', FIXTURES.A()).pair, { from: 'C++', to: 'Rust' })
  assert.deepEqual(scoreIntent('Rewrite the C++ engine in favour of Rust.', FIXTURES.A()).pair, { from: 'C++', to: 'Rust' })
  assert.deepEqual(scoreIntent('Rewrite the parser using Rust instead of C++.', FIXTURES.A()).pair, { from: 'C++', to: 'Rust' })
})

test('"with"/"by" pairs only under a replacement verb, "using"/"via" only right before the name, never across a clause', () => {
  const python = mainWithJavaScript('.py', 'pyproject.toml')
  for (const prompt of [
    'Rewrite the Python client that talks with the Rust server.',
    'Convert the Python tests used by the Rust extension to pytest.',
    'Migrate the Python jobs to run with the Java scheduler.',
    'Rewrite the Python scripts that work with the Go service.',
  ]) {
    const result = scoreIntent(prompt, python)
    assert.equal(result.pair, null, `${prompt}: ${describe(result)}`)
    assert.ok(result.points < 45, `${prompt}: ${describe(result)}`)
  }
  // The replacement phrasings still pair.
  for (const prompt of [
    'Port the renderer and replace the C++ engine with Rust.',
    'Port the renderer and replace the C++ engine by Rust.',
    'Rewrite the C++ engine using Rust.',
    'Rewrite the C++ engine via Rust.',
    'Rewrite the parser using Rust instead of C++.',
    'Rewrite the C++ engine in favour of Rust.',
  ]) {
    assert.deepEqual(scoreIntent(prompt, FIXTURES.A()).pair, { from: 'C++', to: 'Rust' }, prompt)
  }
})

test('a sentence-initial "Go to the <language> <code noun>" is the imperative', () => {
  const python = mainWithJavaScript('.py', 'pyproject.toml')
  const bindings = scoreIntent('Go to the Python bindings and port them to Rust.', python)
  assert.deepEqual(bindings.pair, { from: 'Python', to: 'Rust' }, describe(bindings))
  assert.ok(!bindings.signals.some(signal => /\bGo\b/u.test(signal.text)), describe(bindings))
  assert.ok(!bindings.signals.some(signal => signal.id === 'source-absent'), describe(bindings))
  const rustModule = scoreIntent('Go to the Rust module and port it to C#.', FIXTURES.A())
  assert.ok(rustModule.pair !== null, describe(rustModule))
  assert.notEqual(rustModule.pair.from, 'Go', describe(rustModule))
  assert.deepEqual(rustModule.pair, { from: 'Rust', to: 'C#' }, describe(rustModule))
  // The round-3 headlines and the round-2 imperatives keep their results.
  assert.deepEqual(scoreIntent('Go to Rust: migrate the whole service.', FIXTURES.A()).pair, { from: 'Go', to: 'Rust' })
  assert.deepEqual(scoreIntent('C to Rust migration of the whole engine.', FIXTURES.A()).pair, { from: 'C', to: 'Rust' })
  assert.deepEqual(scoreIntent('Pascal to C# port of the whole app.', FIXTURES.A()).pair, { from: 'Pascal', to: 'C#' })
  const port = scoreIntent('Go to the networking module and port it to Rust.', FIXTURES.A())
  assert.deepEqual([port.pair, port.points], [{ from: 'C++', to: 'Rust' }, 70], describe(port))
  const settings = scoreIntent('Go to settings and convert the config to TypeScript', FIXTURES.C())
  assert.ok(settings.pair === null || settings.pair.from !== 'Go', describe(settings))
  assert.ok(!settings.signals.some(signal => /\bGo\b/u.test(signal.text)), describe(settings))
})

test('"using"/"via" pairs only when the name stands alone, not when it modifies a noun', () => {
  const python = mainWithJavaScript('.py', 'pyproject.toml')
  for (const prompt of [
    'Convert the Python tests using the Rust extension to pytest.',
    'Rewrite the Python client using the Rust SDK.',
    'Port the Python scripts via the Go service to the new layout.',
  ]) {
    const result = scoreIntent(prompt, python)
    assert.equal(result.pair, null, `${prompt}: ${describe(result)}`)
    assert.ok(result.points < 45, `${prompt}: ${describe(result)}`)
  }
  for (const prompt of [
    'Rewrite the C++ engine using Rust.',
    'Rewrite the C++ engine via Rust.',
    'Rewrite the C++ engine using Rust and keep behaviour identical.',
    'Rewrite the parser using Rust instead of C++.',
  ]) {
    assert.deepEqual(scoreIntent(prompt, FIXTURES.A()).pair, { from: 'C++', to: 'Rust' }, prompt)
  }
})

test('a sentence-initial "Go to" before a hyphenated name is the imperative; a spaced dash still ends the headline', () => {
  const python = mainWithJavaScript('.py', 'pyproject.toml')
  const based = scoreIntent('Go to the Python-based bindings and port them to Rust.', python)
  assert.deepEqual(based.pair, { from: 'Python', to: 'Rust' }, describe(based))
  assert.ok(!based.signals.some(signal => /\bGo\b/u.test(signal.text)), describe(based))
  assert.ok(!based.signals.some(signal => signal.id === 'source-absent'), describe(based))
  const side = scoreIntent('Go to the Rust-side module and port it to C#.', FIXTURES.A())
  assert.deepEqual(side.pair, { from: 'Rust', to: 'C#' }, describe(side))
  const dash = scoreIntent('Go to Rust - migrate the whole service.', FIXTURES.A())
  assert.deepEqual(dash.pair, { from: 'Go', to: 'Rust' }, describe(dash))
})

test('without a summary the workspace signals are skipped, not guessed', () => {
  const result = scoreIntent('Port this whole codebase from C++ to Rust and keep behaviour identical.', null)
  assert.equal(result.points, 70)
  assert.ok(!result.signals.some(signal => ['source-sizeable', 'source-absent', 'fresh-target', 'build-system'].includes(signal.id)))
})

test('an ordinary message in a large repository gets no workspace points', () => {
  const result = scoreIntent('Keep behaviour identical while you tidy the whole codebase.', FIXTURES.A())
  assert.equal(result.core, false)
  assert.equal(result.points, 0, describe(result))
})

test('a pasted block of 200 lines or more is not a snippet', () => {
  const block = ['```cpp', ...Array.from({ length: 220 }, (_, index) => `int f${String(index)}();`), '```'].join('\n')
  const result = scoreIntent(`Port this to Rust, the whole engine:\n${block}`, FIXTURES.A())
  assert.ok(!result.signals.some(signal => signal.id === 'narrow'), describe(result))
})

test('scores are exact on the 0.70 line (integer points)', () => {
  const four = scoreIntent('Convert our JavaScript project to TypeScript with strict mode.', FIXTURES.C())
  assert.equal(four.points, 70)
  assert.equal(four.score, 0.7)
})

/**
 * The L6 workspace (aidlc-rig fixtures js-units plus the TypeScript-ready overlay): one npm package
 * at the root, 7 source and 2 test files of JavaScript, 263 lines, a tsconfig and no TypeScript yet.
 */
function onePackage(extra: { path: string; lines?: number }[] = []): ReturnType<typeof summarizeEntries> {
  const files: [string, number][] = [
    ['src/csv.js', 37], ['src/duration.js', 35], ['src/index.js', 6], ['src/money.js', 30], ['src/signature.js', 8],
    ['src/slug.js', 30], ['src/table.js', 23], ['test/signature.test.js', 23], ['test/units.test.js', 71],
  ]
  return summarizeEntries([
    ...files.map(([path, lines]) => ({ path, lines })),
    { path: 'package.json' }, { path: 'package-lock.json' }, { path: 'tsconfig.json' }, ...extra,
  ], { source: 'git' })
}

const L6_PROMPT = 'Convert this package from JavaScript to TypeScript. Its tests must keep passing unchanged.'

test('"this package" is the whole project when the workspace root holds the package manifest (L6)', () => {
  const summary = onePackage()
  assert.equal(summary.rootPackage, 'package.json')
  const result = scoreIntent(L6_PROMPT, summary)
  assert.equal(result.kind, 'translation')
  assert.deepEqual(result.pair, { from: 'JavaScript', to: 'TypeScript' })
  assert.equal(result.scope, 'project', describe(result))
  // pair 45 + whole package 15 + verification 10 + fresh target 5 + build system 5
  assert.equal(result.points, 80, describe(result))
  assert.ok(result.points >= ENTER_POINTS, describe(result))
  const scale = result.signals.find(signal => signal.id === 'scale')
  assert.equal(scale?.points, 15)
  assert.equal(scale?.text, 'The request covers the whole package: this workspace is that package (package.json at its root).')
  // The same reading for a crate.
  const crate = summarizeEntries([{ path: 'Cargo.toml' }, ...Array.from({ length: 4 }, (_, index) => ({ path: `src/m${String(index)}.rs`, lines: 50 }))], { source: 'git' })
  assert.equal(crate.rootPackage, 'Cargo.toml')
  const port = scoreIntent('Port this crate from Rust to Go.', crate)
  assert.equal(port.scope, 'project', describe(port))
  assert.ok(port.signals.some(signal => signal.id === 'scale' && signal.text.includes('whole crate')), describe(port))
})

test('"this package" stays module scope in a multi-package repository or without a root manifest', () => {
  const mono = onePackage([{ path: 'packages/extra/package.json' }])
  assert.equal(mono.rootPackage, null)
  const inMono = scoreIntent(L6_PROMPT, mono)
  assert.equal(inMono.scope, 'module', describe(inMono))
  assert.equal(inMono.points, 65, describe(inMono))
  assert.ok(!inMono.signals.some(signal => signal.id === 'scale'), describe(inMono))
  const bare = summarizeEntries([{ path: 'src/a.js', lines: 40 }, { path: 'src/b.js', lines: 40 }], { source: 'git' })
  assert.equal(bare.rootPackage, null)
  assert.equal(scoreIntent(L6_PROMPT, bare).scope, 'module')
  assert.equal(scoreIntent(L6_PROMPT, null).scope, 'module')
})

test('only a stand-alone "this package" names the package; compounds and possessives do not', () => {
  const summary = onePackage()
  for (const prompt of [
    'Convert this package manager script from JavaScript to TypeScript.',
    "Convert this package's build helper from JavaScript to TypeScript.",
    'Convert the package name helper from JavaScript to TypeScript.',
    'Convert the parser package from JavaScript to TypeScript.',
  ]) {
    const result = scoreIntent(prompt, summary)
    assert.ok(!result.signals.some(signal => signal.id === 'scale'), `${prompt} ${describe(result)}`)
  }
  for (const prompt of [
    'Convert the whole package to TypeScript, from JavaScript.',
    'Convert our library from JavaScript to TypeScript.',
    'Convert this package: JavaScript to TypeScript.',
  ]) {
    const result = scoreIntent(prompt, summary)
    assert.ok(result.signals.some(signal => signal.id === 'scale'), `${prompt} ${describe(result)}`)
    assert.equal(result.scope, 'project', `${prompt} ${describe(result)}`)
  }
  // Not a campaign request: the package word alone adds nothing.
  assert.equal(scoreIntent('Publish this package to the registry.', summary).points, 0)
})

test('a package met in passing, or a request that names one file, is not the whole package', () => {
  const summary = onePackage()
  const crate = summarizeEntries([
    { path: 'Cargo.toml' }, { path: 'tools/helpers.py', lines: 40 },
    ...Array.from({ length: 4 }, (_, index) => ({ path: `src/m${String(index)}.rs`, lines: 50 })),
  ], { source: 'git' })
  assert.equal(crate.rootPackage, 'Cargo.toml')
  const cases: [string, ReturnType<typeof summarizeEntries>][] = [
    // The package is where the converted file goes, not the thing converted.
    ['Convert `utils.js` from JavaScript to TypeScript and re-export it from the package.', summary],
    // The library is excluded in so many words.
    ['Port the CLI from Python to Go and leave the library as it is.', summary],
    // The crate receives the ported file.
    ['Port `helpers.py` from Python to Rust and add it to the crate.', crate],
    // The verb takes the package, but the request names one file: it is about that file.
    ['Convert this package from JavaScript to TypeScript, starting with `utils.js`.', summary],
  ]
  for (const [prompt, workspace] of cases) {
    const result = scoreIntent(prompt, workspace)
    assert.ok(!result.signals.some(signal => signal.id === 'scale'), `${prompt} ${describe(result)}`)
    assert.ok(result.points < ENTER_POINTS, `${prompt} ${describe(result)}`)
    assert.notEqual(result.scope, 'project', `${prompt} ${describe(result)}`)
  }
  // pair 45 + fresh target 5 + build system 5, module scope: the score it had before the package rule.
  const utils = scoreIntent('Convert `utils.js` from JavaScript to TypeScript and re-export it from the package.', summary)
  assert.equal(utils.points, 55, describe(utils))
  assert.equal(utils.scope, 'module', describe(utils))
  assert.deepEqual(utils.pair, { from: 'JavaScript', to: 'TypeScript' })

  // A package in a second clause, after the clause that carries the core signal, is not the object
  // of that signal; and a library being swapped or bumped is a dependency, not the workspace.
  // One Python package at the root with a sizeable source (6,000 lines in 60 files), so a target
  // named alone takes Python as its source.
  const python = summarizeEntries([
    { path: 'pyproject.toml' },
    ...Array.from({ length: 60 }, (_, index) => ({ path: `src/core/part${String(index)}.py`, lines: 100 })),
  ], { source: 'git' })
  assert.equal(python.rootPackage, 'pyproject.toml')
  // The last field is the expected points where the row pins it (null: only the equality checks).
  // A module port on this workspace already scores 70 without the package rule (inferred pair 45 +
  // source sizeable 15 + fresh target 5 + build system 5, module scope), as "Go to the networking
  // module and port it to Rust." does on fixture A; before round 8 the first row gained +15 more
  // ("upgrade the library to" matched) and before round 9 the two split rows did ("then refactor
  // the library" in its own sentence), so the equality with `before` tests the rule.
  const second: [string, ReturnType<typeof summarizeEntries>, { from: string; to: string } | null, number | null][] = [
    ['Port the CLI module to Rust and upgrade the library to the latest version.', python, { from: 'Python', to: 'Rust' }, 70],
    ['Port the parser to Rust and refactor the library to use it.', python, { from: 'Python', to: 'Rust' }, 70],
    // The second clause in a sentence of its own is still a second clause.
    ['Port the CLI module to Rust; then refactor the library to use it.', python, { from: 'Python', to: 'Rust' }, 70],
    ['Port the CLI module to Rust. Then refactor the library.', python, { from: 'Python', to: 'Rust' }, 70],
    ['Switch the library to dayjs.', summary, null, null],
    ['Migrate the library from moment to dayjs.', summary, { from: 'moment', to: 'dayjs' }, null],
  ]
  for (const [prompt, workspace, pair, points] of second) {
    const result = scoreIntent(prompt, workspace)
    // The score the prompt had before the package rule: the same workspace without a root package.
    const before = scoreIntent(prompt, { ...workspace, rootPackage: null })
    assert.ok(result.core, `${prompt} ${describe(result)}`)
    assert.deepEqual(result.pair, pair, `${prompt} ${describe(result)}`)
    assert.ok(!result.signals.some(signal => signal.id === 'scale'), `${prompt} ${describe(result)}`)
    assert.notEqual(result.scope, 'project', `${prompt} ${describe(result)}`)
    assert.equal(result.points, before.points, `${prompt} ${describe(result)}`)
    assert.equal(result.scope, before.scope, `${prompt} ${describe(result)}`)
    if (points !== null) assert.equal(result.points, points, `${prompt} ${describe(result)}`)
  }
  // The core signal of the swap without a named pair is the library swap itself.
  assert.ok(scoreIntent('Switch the library to dayjs.', summary).signals.some(signal => signal.id === 'library-swap'))
})

test('the package as the object of the verb is still the whole package (L6, a crate, "all of")', () => {
  const l6 = scoreIntent(L6_PROMPT, onePackage())
  assert.equal(l6.points, 80, describe(l6))
  assert.equal(l6.scope, 'project', describe(l6))
  const crate = summarizeEntries([{ path: 'Cargo.toml' }, ...Array.from({ length: 4 }, (_, index) => ({ path: `src/m${String(index)}.rs`, lines: 50 }))], { source: 'git' })
  const port = scoreIntent('Port this crate from Rust to Go.', crate)
  assert.equal(port.scope, 'project', describe(port))
  assert.ok(port.signals.some(signal => signal.id === 'scale'), describe(port))
  const all = scoreIntent('Rewrite all of our library from JavaScript to TypeScript.', onePackage())
  assert.equal(all.scope, 'project', describe(all))
  assert.ok(all.signals.some(signal => signal.id === 'scale' && signal.text.includes('whole library')), describe(all))
  // The package clause that carries the target is still the object, even after another clause.
  const python = summarizeEntries([
    { path: 'pyproject.toml' },
    ...Array.from({ length: 60 }, (_, index) => ({ path: `src/core/part${String(index)}.py`, lines: 100 })),
  ], { source: 'git' })
  const second = scoreIntent('Port the parser and convert the library to Rust.', python)
  assert.deepEqual(second.pair, { from: 'Python', to: 'Rust' }, describe(second))
  assert.equal(second.scope, 'project', describe(second))
  assert.ok(second.signals.some(signal => signal.id === 'scale' && signal.text.includes('whole library')), describe(second))
  // A truncated listing never claims one package, so the same prompt stays module scope.
  const cut = summarizeEntries([
    { path: 'package.json' }, { path: 'tsconfig.json' }, { path: 'src/a.js', lines: 40 }, { path: 'src/b.js', lines: 40 },
  ], { source: 'git', truncated: true })
  assert.equal(cut.rootPackage, null)
  const truncated = scoreIntent(L6_PROMPT, cut)
  assert.equal(truncated.scope, 'module', describe(truncated))
  assert.ok(!truncated.signals.some(signal => signal.id === 'scale'), describe(truncated))
})

test('the announced lines follow the inventory rule: every source-language file, tests included, whole lines', () => {
  // The campaign inventory counts the same files and lines (indexer summary: countLines per file).
  const summary = onePackage()
  const record = toDetectRecord(scoreIntent(L6_PROMPT, summary), summary, 0)
  assert.equal(record.lines, 263)
  assert.equal(record.files, 9)
})

test('scorer cost: 1,000 prompts well under a second, and a 100 KB message stays fast', () => {
  const summary = FIXTURES.A()
  const prompts = [...CAMPAIGN_TABLE.map(row => row.prompt), ...ORDINARY.map(([prompt]) => prompt)]
  const start = performance.now()
  for (let index = 0; index < 1000; index += 1) scoreIntent(prompts[index % prompts.length] ?? '', summary)
  const elapsed = performance.now() - start
  assert.ok(elapsed < 1000, `1,000 prompts took ${elapsed.toFixed(0)} ms`)
  const long = 'Port the C++ engine to Rust and keep behaviour identical. '.repeat(1800)
  const longStart = performance.now()
  scoreIntent(long, summary)
  scoreGeneral(long, summary)
  assert.ok(performance.now() - longStart < 200, 'a 100 KB message is read in bounded time')
})
