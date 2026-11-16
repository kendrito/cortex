// The general role table, reading a delegation, and the two guidance sections (MASTER-PLAN E.2
// A12 "child guidance", FINAL-DESIGN 4.4 role names).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AGENT_GLYPHS } from '../../src/contract/index.js'
import { ROLES as PANE_ROLES } from '../../src/pane/model/vocab.js'
import { estimateTokens } from '../../src/host/guide.js'
import { GENERAL_ROLES, generalRole, generalScopes, readDelegation, roleSectionText, taskIdIn, teamSectionText, writesText } from '../../src/host/agents/roles.js'

test("every general role has a display name, a glyph of the contract and a scope; the pane's names agree", () => {
  assert.equal(new Set(GENERAL_ROLES.map(role => role.id)).size, GENERAL_ROLES.length)
  for (const role of GENERAL_ROLES) {
    assert.ok(AGENT_GLYPHS.includes(role.glyph), role.id)
    assert.ok(role.display.length > 0 && role.display.length <= 80)
    assert.ok(Array.isArray(generalScopes(role.id)), role.id)
    const pane = PANE_ROLES[role.id]
    if (pane !== undefined) assert.deepEqual([role.display, role.glyph], [pane[0], pane[1]], `pane vocabulary for ${role.id}`)
  }
  assert.equal(generalScopes('campaign-translator'), undefined, "campaign roles are A13's table")
  assert.equal(generalScopes('nobody'), undefined)
})

test('scopes: reviewers, testers and classifiers write nothing; test authors tests only; planners lifecycle and docs; developers code but not the records', () => {
  for (const id of ['correctness-reviewer', 'test-reviewer', 'security-reviewer', 'tester', 'failure-classifier', 'reconciler', 'triage']) {
    assert.deepEqual(generalScopes(id), [], id)
    assert.equal(writesText(id), 'nothing')
  }
  const planner = generalScopes('planner', { aidlcRoot: 'lifecycle', requirements: 'reqs', design: ['design/hld'] })!
  assert.ok(planner.includes('lifecycle/tasks/**') && planner.includes('reqs/**') && planner.includes('design/hld/**') && planner.includes('docs/**'))
  const dev = generalScopes('python-developer')!
  assert.equal(dev[0], '**')
  for (const blocked of ['!aidlc/reviews/**', '!aidlc/plans/**', '!aidlc/agent-handoffs/**', '!aidlc/aidlc.config.toml', '!**/*.env', '!**/secrets/**', '!.git/**']) {
    assert.ok(dev.includes(blocked), blocked)
  }
  assert.ok(generalScopes('test-author')!.includes('**/*.test.*'))
})

test('a delegation names its role and task, or words decide; anything else is a developer', () => {
  const cases: [string, string, string, string | null][] = [
    ['python-developer: Task 42 add the CSV writer', '', 'python-developer', 'task:42'],
    ['[test-author] Task 41: parity tests', '', 'test-author', 'task:41'],
    ['Test author: tests for the writer', '', 'test-author', null],
    ['Review the streaming writer diff', 'Task 42', 'correctness-reviewer', 'task:42'],
    ['Security review of the export endpoint', '', 'security-reviewer', null],
    ['Review the tests of task 43', '', 'test-reviewer', 'task:43'],
    ['Classify the failure in task-43', '', 'failure-classifier', 'task:43'],
    ['Write tests for the token bucket', '', 'test-author', null],
    ['Run the export test suite', '', 'tester', null],
    ['Write the plan for export v2', '', 'planner', null],
    ['Add migration 0031 for the cursor table', 'Task 43', 'database-developer', 'task:43'],
    ['Build the React download button', '', 'react-developer', null],
    ['Implement the audit hook', 'role: integrator', 'integrator', null],
    ['Implement the audit hook for Task #45', '', 'developer', 'task:45'],
    ['Fix the pytest fixture loader', '', 'python-developer', null],
  ]
  for (const [description, prompt, role, station] of cases) {
    const read = readDelegation(description, prompt)
    assert.deepEqual([read.role, read.station], [role, station], description)
  }
  assert.equal(readDelegation('python-developer: x', '').named, true)
  assert.equal(readDelegation('Implement x', '').named, false)
  // A task the workspace does not know is no station.
  assert.equal(readDelegation('developer: Task 999 x', '', id => id < 100).station, null)
  assert.equal(taskIdIn('see task 7 and Task 8'), 7)
  assert.equal(taskIdIn('no id here'), null)
})

test('a role named at the start of the prompt counts as named; a description that starts with the verb Plan is a planner (fix L3-aw1)', () => {
  // The live run: description "Plan text-kit library", prompt "planner: ..." was drawn as a Developer.
  const live = readDelegation('Plan text-kit library', 'planner: write the requirements, a short design and a three-task plan for text-kit.')
  assert.deepEqual([live.role, live.named, live.station], ['planner', true, null])
  // Each half on its own.
  assert.deepEqual([readDelegation('Plan text-kit library', '').role, readDelegation('Plan text-kit library', '').named], ['planner', false])
  assert.deepEqual([readDelegation('Do the next part', 'planner: split the request into tasks').role, readDelegation('Do the next part', 'planner: x').named], ['planner', true])
  assert.equal(readDelegation('Task 41 work', '[test-author] parity tests for Task 41').role, 'test-author')
  assert.equal(readDelegation('Task 42 work', 'Security reviewer - check the export endpoint').role, 'security-reviewer')
  assert.equal(readDelegation('Planning the export v2 work', '').role, 'planner')
  // The description still wins over the prompt head.
  assert.equal(readDelegation('python-developer: Task 42 writer', 'tester: run the suite afterwards').role, 'python-developer')
  // A leading word that is no role names nothing; words decide as before.
  assert.equal(readDelegation('Implement the CSV writer', 'Context: the writer streams rows.').role, 'developer')
  assert.equal(readDelegation('Implement the CSV writer', 'Goal: run the export test suite').role, 'tester')
  // "Plan and implement" is not a planning job; "plan" later in a text is not the verb at its start.
  assert.equal(readDelegation('Plan and implement the CSV writer', '').role, 'developer')
  assert.equal(readDelegation('Build the export as the plan says', '').role, 'developer')
})

test('the guidance sections are short, stable and name no other product', () => {
  const team = teamSectionText()
  assert.equal(team, teamSectionText())
  assert.ok(estimateTokens(team) <= 300, `team section ${String(estimateTokens(team))} tokens`)
  assert.match(team, /run_in_background: true/u)
  assert.match(team, /python-developer: Task 42/u)
  // A campaign's module tasks belong to the campaign engine, not to the orchestrator's delegations (R2-1).
  assert.ok(team.split('\n').includes('In a translation or refactor campaign the campaign engine works the module tasks with its own agents: do not do or delegate them; follow the Campaign line of the state reminder and campaign_status.'))
  for (const role of GENERAL_ROLES) {
    const text = roleSectionText(role.id, role.display, 'task:42')
    assert.ok(text.startsWith(`## Your role: ${role.display}`), role.id)
    assert.ok(estimateTokens(text) <= 200, role.id)
    if (writesText(role.id) === 'nothing') assert.match(text, /You change no files/u)
    else if (role.kind === 'planner') {
      // A planner runs no test and a handoff needs a test command that was run: it is not sent to one (H6-9).
      assert.doesNotMatch(text, /aidlc_handoff/u)
      assert.match(text, /End with a short report/u)
    } else {
      assert.match(text, /aidlc_handoff/u)
      assert.match(text, /If you ran no test, write no handoff and never invent a command/u)
    }
    // The one case a tool result asks for shell git is named wherever shell git is forbidden (H6-15).
    if (writesText(role.id) !== 'nothing') assert.match(text, /Never run git init, add, commit, checkout or branch in a shell unless a result of aidlc_task_write tells you to commit with your own shell/u)
  }
  assert.match(team, /Never run git init, add, commit, checkout or branch in a shell unless a result of aidlc_task_write tells you to, and never ask for more access/u)
  assert.equal(roleSectionText('campaign-translator', 'Translator', null), '')
  assert.equal(generalRole('planner')?.gate, 'planning')
  for (const text of [team, ...GENERAL_ROLES.map(role => roleSectionText(role.id, role.display, null))]) {
    assert.doesNotMatch(text, /claude|anthropic|openai|codex|gpt/iu)
  }
})
