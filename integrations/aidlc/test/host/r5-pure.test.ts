// Round r5-r1 (2026-11-15), pure parts: the guide rules for document status and the run steps
// (requests/A11.md items 18 and 29), the RTM waivers folder in the watch targets (requests/A05.md
// item 5), and the host binding of the kit runner's repository guard (P1-1).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { estimateTokens, GUIDE_TOKEN_CAP, guideText, runSteps } from '../../src/host/guide.js'
import { watchTargets } from '../../src/host/watcher.js'
import { packageRoot } from './helpers.js'

const TOOLS = ['aidlc_status', 'aidlc_resume', 'aidlc_check', 'aidlc_task', 'aidlc_task_write', 'aidlc_handoff']
const base = { aidlcRoot: 'aidlc', requirements: 'docs/requirements', design: 'docs/design/hld', installed: true, tools: TOOLS, child: false }

test('guide: documents are written as Draft in every text; the orchestrator gets the intake and run-finish steps', () => {
  const texts = {
    solo: guideText({ ...base, mode: 'governance' }),
    unknown: guideText({ ...base, mode: null }),
    team: guideText({ ...base, mode: 'assisted' }),
    child: guideText({ ...base, child: true, role: 'Developer', mode: 'assisted' }),
  }
  for (const [name, text] of Object.entries(texts)) {
    assert.match(text, /Design and requirement documents are written with Status: Draft\. Only a person changes a status to Approved or Accepted\./u, name)
    assert.ok(estimateTokens(text) <= GUIDE_TOKEN_CAP, `${name} within the cap`)
  }
  for (const name of ['solo', 'unknown', 'team'] as const) {
    const text = texts[name]
    assert.ok(text.includes(runSteps('aidlc')), name)
    assert.match(text, /ask the person one question \(ask_user_question\) instead of reading more/u)
    assert.match(text, /move its file to aidlc\/plans\/done\/ and set its Status to complete; the run finishes only after that/u)
  }
  assert.ok(!texts.child.includes(runSteps('aidlc')), 'a child does not close the plan')
  assert.match(runSteps('lifecycle'), /lifecycle\/plans\/done\//u)
})

test('watch targets: the folder of the RTM waivers file is watched; none for a file in the workspace root', () => {
  assert.deepEqual(watchTargets('aidlc', { requirements: 'docs/requirements', waivers: 'docs/verification/RTM-waivers.md' }).folders, ['aidlc', 'docs/requirements', 'docs/verification', '.cortex/aidlc/campaigns'])
  assert.deepEqual(watchTargets('aidlc', { waivers: 'RTM-waivers.md' }).folders, ['aidlc', '.cortex/aidlc/campaigns'])
  assert.deepEqual(watchTargets('aidlc', { waivers: '../outside/w.md' }).folders, ['aidlc', '.cortex/aidlc/campaigns'])
  assert.deepEqual(watchTargets('aidlc', { requirements: 'docs/verification', waivers: 'docs\\verification\\w.md' }).folders, ['aidlc', 'docs/verification', '.cortex/aidlc/campaigns'])
})

test('P1-1: the host builds its kit runner with the repository guard bound', () => {
  const runtime = readFileSync(join(packageRoot(), 'src', 'host', 'runtime.ts'), 'utf8')
  assert.match(runtime, /guardRepository: \(workspace, signal\) => this\.guardRepository\(workspace, signal\)/u)
})
