import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bandOf, scoreGeneral } from '../../src/detect/index.js'
import type { IntentResult } from '../../src/detect/index.js'
import { FIXTURES } from './fixtures/workspaces.js'
import type { FixtureName } from './fixtures/workspaces.js'

const describe = (result: IntentResult): string => `${String(result.points)} [${result.signals.map(signal => `${signal.id}:${String(signal.points)}`).join(', ')}]`

// General auto-start table (MASTER-PLAN A.8): band per prompt, with the exact points where they pin a weight.
const GENERAL_TABLE: { prompt: string; fixture: FixtureName; band: 'enter' | 'borderline' | 'below'; points?: number; openTasks?: number }[] = [
  { prompt: 'Plan and implement a user settings page: requirements first, then the API, the database migration and the UI, with tests.', fixture: 'C', band: 'enter', points: 100 },
  { prompt: 'Build a small inventory app with a backend API, a React frontend and a SQLite database, step by step.', fixture: 'D', band: 'enter', points: 75 },
  { prompt: 'Write the requirements and a plan for adding offline sync, then implement it.', fixture: 'C', band: 'enter', points: 80 },
  { prompt: 'Continue with the next task in the plan.', fixture: 'E', band: 'enter', points: 70 },
  { prompt: 'Implement the login, signup and password reset flows across the frontend and backend, and add tests for each.', fixture: 'C', band: 'enter', points: 85 },
  { prompt: 'Set up CI, write the deployment scripts, and document the release process, in that order.', fixture: 'B', band: 'enter', points: 75 },
  { prompt: 'Build a REST API with user authentication, a Postgres schema and an admin dashboard.', fixture: 'D', band: 'borderline', points: 55 },
  { prompt: 'Create a plugin system for the editor and document it.', fixture: 'C', band: 'borderline', points: 55 },
  { prompt: 'Add dark mode to the app.', fixture: 'C', band: 'below', points: 35 },
  { prompt: 'What is the plan for the next release?', fixture: 'C', band: 'below', points: 0 },
  { prompt: 'Fix the typo in the README.', fixture: 'C', band: 'below', points: 0 },
  { prompt: 'Make the login button blue.', fixture: 'C', band: 'below' },
  { prompt: 'Add a unit test for parse_header.', fixture: 'A', band: 'below', points: 0 },
  { prompt: 'Run the tests and tell me what fails.', fixture: 'A', band: 'below', points: 0 },
  { prompt: 'Rename foo to bar.', fixture: 'A', band: 'below', points: 0 },
  { prompt: 'Why does the build fail on Windows?', fixture: 'A', band: 'below', points: 0 },
  { prompt: 'Implement the parse_header function.', fixture: 'A', band: 'below', points: 0 },
  { prompt: 'Port this whole codebase from C++ to Rust and keep behaviour identical.', fixture: 'A', band: 'below', points: 0 },
  { prompt: 'Write a new CLI in Rust that resizes images.', fixture: 'D', band: 'below', points: 35 },
  { prompt: 'thanks', fixture: 'A', band: 'below', points: 0 },
]

test('general auto-start table', () => {
  for (const row of GENERAL_TABLE) {
    const result = scoreGeneral(row.prompt, FIXTURES[row.fixture](), row.openTasks === undefined ? {} : { openTasks: row.openTasks })
    const label = `${row.prompt}: ${describe(result)}`
    if (row.points !== undefined) assert.equal(result.points, row.points, label)
    assert.equal(bandOf(result.points), row.band, label)
    assert.equal(result.kind, 'general')
    assert.equal(result.track, 'general')
    assert.equal(result.pair, null)
  }
})

test('open AIDLC tasks count from the snapshot when the host knows them, else from the task files', () => {
  const fromFiles = scoreGeneral('Continue with the next task in the plan.', FIXTURES.E())
  assert.ok(fromFiles.signals.some(signal => signal.id === 'open-tasks' && signal.text.includes('3 task files')))
  const none = scoreGeneral('Continue with the next task in the plan.', FIXTURES.E(), { openTasks: 0 })
  assert.equal(none.points, 55)
  const known = scoreGeneral('Continue with the next task in the plan.', FIXTURES.B(), { openTasks: 2 })
  assert.equal(known.points, 70)
})

test('modifiers only count for a core request', () => {
  // Several parts and several verbs, but no build request, plan or lifecycle words.
  const result = scoreGeneral('Run the frontend and backend tests, then deploy and check the logs.', FIXTURES.C())
  assert.equal(result.core, false)
  assert.equal(result.points, 0, describe(result))
})

test('a question about planned work does not promote', () => {
  const result = scoreGeneral('How would I plan and build a payments service with a backend and a dashboard?', FIXTURES.C())
  assert.ok(result.points < 45, describe(result))
})
