// Hand-off round q-handoff-r1 of A13. Nothing here was run live.
//   H3-1 (A11 request 58 a)  "stop campaign" with the REAL loop export `startAfterCampaignStop` and a real LoopHost
//   R3-3 (A03 request 79)    the stopped card of an in-place refactor says "refactor"
//   R3-3 (A13 request 82 a)  the texts the orchestrator model reads say "refactor" for an in-place refactor
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AidlcBody } from '../../src/contract/index.js'
import {
  CAMPAIGN_STARTED_TEXT, DESIGN_PENDING_DENY, DESIGN_WAIT_TEXT, ENGINE_OWNED_DENY, ENGINE_OWNS_TEXT, ORDINARY_WHY, ORDINARY_WHY_REFACTOR,
  campaignStartedText, designPendingDeny, designWaitText, engineOwnedDeny, engineOwnsText,
} from '../../src/host/campaign/host.js'
import { campaignNow, reminderLine, stoppedNow } from '../../src/host/campaign/now.js'
import type { NowInput } from '../../src/host/campaign/now.js'
import { unitWords } from '../../src/host/campaign/ports.js'
import { ENGINE_CLAIM_REFUSAL, engineClaimRefusal, nextStepOf } from '../../src/host/campaign/tools.js'
import { startAfterCampaignStop } from '../../src/host/loop/loop.js'
import { generalResumeJson } from '../fixtures/workspaces/general.js'
import { generalAnswer, ok } from '../host/helpers.js'
import type { Answer } from '../host/helpers.js'
import { runRecords, setupLoop } from '../loop/helpers.js'
import { AT, detectFor, inner, rig, runningCampaign, syntheticPlan } from './helpers.js'

const versions = (req: { argv: readonly string[] }): { stdout: string } | Record<string, never> => (inner(req.argv).includes('--version') ? { stdout: '1.0.0' } : {})

function quietResume(): unknown {
  const resume = structuredClone(generalResumeJson()) as { runs: unknown[]; next: { human: string[] }; tasks: { blocking: unknown }[] }
  resume.runs = []
  resume.next.human = []
  for (const task of resume.tasks) task.blocking = null
  return resume
}
/** The general workspace without open approvals or kit run questions. */
const quiet: Answer = (workspace, call, signal) => (call.kind === 'resume' ? ok('resume', JSON.stringify(quietResume()), quietResume()) : generalAnswer(workspace, call, signal))

type RunRecord = { id: string; kind?: string; state: string; phase: unknown; goal: unknown; note: unknown; code?: string }

test('H3-1: "stop campaign" with the real loop: the goal is not paused, a general run starts with the reason, and it supersedes the stopped card', async () => {
  // Two real hosts, each over its own fakes: the campaign host (its rig) and the loop (its rig). The
  // run records of the session are carried between the two session logs here, as the one shared
  // session log does in the product; everything else is the real code on both sides.
  const s = await setupLoop({ answer: quiet })
  const loopAgent = await s.root()
  const emptied = { ...structuredClone(s.setup.runtime.body(loopAgent.session)!), tasks: [], approvals: [] } as AidlcBody
  s.setup.runtime.body = () => emptied
  s.loop.reconcileNow(loopAgent.session)
  await s.settle()

  let toLoop = 0
  let toCampaign = 0
  const seen: { key: string | undefined; title: string | undefined }[] = []
  const r = rig({
    answer: versions,
    ordinary: async (_agent, why) => {
      // The stopped card stands while the ordinary run starts.
      const card = r.campaigns.contribution(r.root.session, r.host.live(r.root.session), null)?.now?.card
      seen.push({ key: card?.key, title: card?.title })
      // The campaign records, the stop record last, reach the loop.
      const mine = r.host.appended.filter(entry => entry.session === 's1' && entry.type === 'plugin:aidlc/run')
      for (const entry of mine.slice(toLoop)) s.setup.runtime.append(loopAgent.session, 'plugin:aidlc/run', { ...entry.data as RunRecord, goal: s.goals.get(loopAgent)?.id ?? null } as never)
      toLoop = mine.length
      await s.settle()
      const before = runRecords(s, 's1').length
      const started = await startAfterCampaignStop(s.loop.host, loopAgent, why)
      await s.settle()
      // What the loop wrote reaches the campaign host.
      for (const record of runRecords(s, 's1').slice(before)) { r.host.face.append(r.root.session, 'plugin:aidlc/run', { ...record, goal: r.goals.get(r.root)?.id ?? null } as never); toCampaign++ }
      return started
    },
  })
  await r.campaigns.startFromDetect(r.root, detectFor({ from: 'JavaScript', to: 'TypeScript' }), false)
  await r.campaigns.idle()
  const run = r.campaigns.campaigns.get('s1')!
  assert.equal(run.stage, 'design')

  const answer = await r.campaigns.stop(r.root)
  await r.campaigns.idle()
  assert.equal(answer.kind, 'success')
  assert.equal(answer.text, 'Campaign stopped. Nothing was deleted. Say "start campaign" to resume.')
  assert.deepEqual(seen, [{ key: 'stopped', title: 'Running the port as an ordinary task' }])

  // The loop: a general run with the reason, driving.
  const loopRuns = runRecords(s, 's1') as RunRecord[]
  const general = loopRuns.at(-1)!
  assert.equal(general.kind, 'general')
  assert.equal(general.state, 'running')
  assert.notEqual(general.id, run.id)
  assert.equal(loopRuns.some(record => record.id === general.id && record.note === `Run started: ${ORDINARY_WHY}`), true, 'the run-started record carries the reason')
  assert.equal(ORDINARY_WHY, 'The campaign was stopped; planning the port as ordinary tasks')
  assert.equal(s.goals.get(loopAgent)?.phase, 'active')
  assert.equal(s.loop.memoryOf('s1').waitingForRequest, false)

  // The campaign host: its goal is not paused and the ordinary run supersedes the stopped card.
  assert.ok(toCampaign > 0)
  assert.notEqual(r.goals.get(r.root)!.phase, 'paused')
  assert.equal(r.campaigns.contribution(r.root.session, r.host.live(r.root.session), null)?.now, undefined, 'the ordinary run supersedes the stopped card')
  assert.equal(r.campaigns.campaigns.get('s1'), undefined)
  for (const cleanup of s.cleanups) cleanup()
})

test('R3-3: the stopped card and the stop reason of an in-place refactor say "refactor"', async () => {
  assert.equal(stoppedNow(AT).card.title, 'Running the port as an ordinary task')
  assert.equal(stoppedNow(AT, true).card.title, 'Running the refactor as an ordinary task')
  const cancelled = { id: 'c1', at: AT, stage: 'cancelled', stoppedByPerson: true, refactor: true } as unknown as NowInput
  assert.equal(campaignNow(cancelled)?.card.title, 'Running the refactor as an ordinary task')

  const asked: string[] = []
  const r = rig({ ordinary: async (_agent, why) => { asked.push(why); return true } })
  await runningCampaign(r, syntheticPlan(2), 'refactor:in-place')
  await r.campaigns.stop(r.root)
  await r.campaigns.idle()
  assert.deepEqual(asked, [ORDINARY_WHY_REFACTOR])
  const card = r.campaigns.contribution(r.root.session, r.host.live(r.root.session), null)?.now?.card
  assert.equal(card?.title, 'Running the refactor as an ordinary task')
})

test('R3-3: the texts the orchestrator reads name the refactor, never a translation, for an in-place refactor', async () => {
  // The translation words are unchanged.
  assert.equal(engineOwnedDeny(), ENGINE_OWNED_DENY)
  assert.equal(designPendingDeny(), DESIGN_PENDING_DENY)
  assert.equal(campaignStartedText(), CAMPAIGN_STARTED_TEXT)
  assert.equal(designWaitText(), DESIGN_WAIT_TEXT)
  assert.equal(engineOwnsText(), ENGINE_OWNS_TEXT)
  assert.equal(engineClaimRefusal(), ENGINE_CLAIM_REFUSAL)
  assert.match(ENGINE_OWNS_TEXT, /now translates the units/u)
  assert.equal(unitWords(false).port, 'port')

  const wrong = /translat|\bport\b/iu
  for (const text of [engineOwnedDeny(true), designPendingDeny(true), campaignStartedText(true), designWaitText(true), engineOwnsText(true), engineClaimRefusal(true)]) {
    assert.doesNotMatch(text, wrong, text)
    assert.match(text, /refactor/u, text)
  }
  const counts = { total: 4, verified: 1, inFlight: 1, parked: 0 } as NowInput['counts']
  const pair = { from: 'JavaScript', to: 'JavaScript' }
  for (const [stage, approved] of [['inventory', false], ['design', false], ['design', true], ['running', true]] as const) {
    const line = reminderLine({ stage, pair, counts, decision: null, stop: null, approved, refactor: true })!
    assert.doesNotMatch(line, wrong, line)
    const plain = reminderLine({ stage, pair, counts, decision: null, stop: null, approved })!
    assert.match(plain, /translate|port/u, plain)
  }

  const r = rig()
  const run = await runningCampaign(r, syntheticPlan(2), 'refactor:in-place')
  assert.equal(run.isRefactor, true)
  assert.doesNotMatch(nextStepOf(run), wrong)
  const other = rig()
  const translation = await runningCampaign(other, syntheticPlan(2))
  assert.equal(translation.isRefactor, false)
  assert.match(nextStepOf(translation), /translate/u)
  run.detach()
  translation.detach()
})
