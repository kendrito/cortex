/**
 * The campaign's Now cards (FINAL-DESIGN 8.6, 5.4, the mockup's translation script and `campNow`)
 * and its line of the `aidlc:resume` state reminder. Pure: everything comes in as plain values.
 * Working cards outrank the core's working card; the toolchain stop is a problem card; the campaign
 * design approval card carries the campaign's own approval (approval.ts; or, when a kit task for
 * the campaign design has an open kit design approval, that one) with the campaign wording, above
 * the loop's generic approval card. A unit loop that does not advance is a problem card (L6).
 */

import type { AidlcBody, Approval, Campaign, CampaignStage, NowCard, Task } from '../../contract/index.js'
import { NOW_CARDS } from '../../pane/model/copy.js'
import type { DoneReview } from '../../pane/model/copy.js'
import { NOW_PRIORITY, clip } from '../internal.js'
import { HOST_FAULT_LEAD, SUBAGENT_POOL, SUITE_SANDBOX_LEAD } from './failures.js'
import { noEndPeriod, plural, unitWords } from './ports.js'

/**
 * R2-10: what integration is, told to the orchestrator model step by step (the reminder line and
 * `campaign_status`): the tools by name, who may do it, and what closes the run. R3-5: only the
 * orchestrator reports integration (the engine starts no integrator agent, and `campaign_unit`
 * refuses the report of any other agent), so the steps say so.
 */
export const INTEGRATE_STEPS = 'Integrate the target: campaign_build with no unit (the whole target), then campaign_run with command "test" when the campaign is checked by its carried tests. An agent you start may run these two for you and report the result. Then you yourself call campaign_unit with action "report", outcome "integrated" and the module id, once per module (an agent cannot make this call). Then close the module tasks and the plan.'

export const CAMPAIGN_PRIORITY = {
  working: NOW_PRIORITY.working + 5,
  approval: NOW_PRIORITY.approval + 1,
  problem: NOW_PRIORITY.problem + 5,
  done: NOW_PRIORITY.done + 5,
} as const

export interface NowInput {
  id: string
  stage: CampaignStage
  pair: { from: string; to: string }
  approved: boolean
  designFile: string | null
  unsafeBudget: number
  policy: 'exact' | 'intent'
  stop: { code: 'tier' | 'toolchain' | 'agents' | 'provider' | 'integrity' | 'baseline' | 'setup'; message: string } | null
  missingTools: string[]
  counts: { verified: number; total: number; inFlight: number; parked: number; working: number }
  block: Campaign | null
  /** The open design approval of the campaign (its own, or the kit's for the campaign's design task), while the design waits for the person. */
  approval: Approval | null
  /** The design task's other design references (ADR, LLD, mapping drafts) shown after the design file. */
  refs: { label: string; path: string }[]
  /** Golden-harness adapters run a differential check; test-suite adapters run the carried suite. */
  harness: 'golden' | 'test-suite'
  /** A planner agent is live (the mockup's design working card names it). */
  plannerLive: boolean
  decision: string | null
  runFinished: boolean
  paused: boolean
  at: string
  /** The newest G-VAL check (integration and before done); a failing one keeps the done card back. */
  gval?: { pass: boolean; findings: string[] } | null
  /** This session only shows a campaign another session or window drives (S2-1). */
  viewOnly?: 'fork' | 'other-session' | 'other-window' | null
  /** The view's writer is gone: no live session and no fresh lock drive the campaign now (R2-8). */
  viewFree?: boolean
  /** Units wait for an agent slot while the agents of the orchestrator hold the whole pool (P3R2-5). */
  slotStarved?: boolean
  /** Why no unit advanced and no role agent ran for minutes while units are left (L6), or null. */
  stalled?: string | null
  /** Why the last done check refused (units left, the whole-program check of the final target fails), or null (N10, R3-5). */
  doneProblem?: string | null
  /** The plan has skeleton units (forwarding stubs to remove at integration); false for a pair without them (js->ts, R3-7). */
  skeletons?: boolean
  /** A cancelled campaign was stopped by the person (not a take-over, not a view): the stopped card (L7-aw1). */
  stoppedByPerson?: boolean
  /** The loop's G-VAL waiver approval of this run while only G-VAL stands in the way (N15), or null. */
  waiver?: string | null
  /** The Integration and Audit gates as the profile has them, for the done card (N18), or null. */
  review?: DoneReview | null
  /** The network choice of the design as the record has it (pass 1 R4-3: the card says what is approved). */
  network?: 'allow-listed' | 'offline-only'
  /** The bridge label of the pair (`PairAdapter.bridge`): the cards say "FFI" only for a real FFI bridge (H3-7, H5-3, H6-6). */
  bridge?: string | null
  /** The campaign reached done through the person's acceptance of evidence that does not pass (H5-4, H6-5). */
  waived?: boolean
  /** A campaign the person stopped: the ordinary run after the stop did not start, so nothing runs (H1-01). */
  stoppedIdle?: boolean
  /** An in-place refactor (the adapter `refactor:in-place`): nothing is translated, so no card says so (R3-3). */
  refactor?: boolean
}

/**
 * The Now card of a campaign the person stopped (FINAL-DESIGN 9.8, the mockup's nowCard for
 * `r.stopped`): the run goes on as an ordinary plan, so the card is a working card the pane reads as
 * "Planning". `at` is the stop time, so a rebuild never moves it. Shown until a later run record of
 * the session (the ordinary run) supersedes it (L7-aw1).
 */
export function stoppedNow(at: string, refactor = false): { card: NowCard; priority: number } {
  return { priority: CAMPAIGN_PRIORITY.working, card: NOW_CARDS.stopped({ at, refactor }) }
}

/** The words of the card of a stopped campaign after which nothing runs (H1-01). */
export const STOPPED_IDLE_TITLE = 'Campaign stopped'
export const STOPPED_IDLE_DETAIL = 'Nothing was deleted. Say "start campaign" to resume, or send a request to go on with ordinary tasks.'

/**
 * H1-01: the Now card of a campaign the person stopped when no ordinary run goes on after it (the
 * loop started none, or the session was restarted before one was written). Nothing runs then, so
 * the card is a paused card that says so, never "Running the port as an ordinary task".
 */
export function stoppedIdleNow(id: string, at: string): { card: NowCard; priority: number } {
  return {
    priority: NOW_PRIORITY.paused,
    card: { key: key(id, 'stopped-idle'), kind: 'paused', at, title: STOPPED_IDLE_TITLE, detail: STOPPED_IDLE_DETAIL, ask: null, refs: [], stats: [], actions: [] },
  }
}

/** The problem card when no agent slot was free for minutes (P3R2-5). */
export const SLOT_STARVED_TITLE = 'No agent slot is free'
export const SLOT_STARVED_DETAIL = `The agents of the orchestrator hold all ${String(SUBAGENT_POOL)} agent slots, so no unit can start. The engine starts the next unit as soon as one of them finishes; nothing is parked for it.`

/**
 * The working card of a read-only campaign view (a fork, or a second session or window on the
 * workspace). `free`: nothing drives the campaign now (its writer stopped, finished or went away),
 * so the card offers to continue it here (R2-8).
 */
export function viewCard(id: string, why: 'fork' | 'other-session' | 'other-window', at: string, free = false, refactor = false): { card: NowCard; priority: number } {
  if (free) {
    return {
      priority: CAMPAIGN_PRIORITY.working,
      card: NOW_CARDS.working({
        key: key(id, `view:${why}:free`), at, title: 'No session drives this campaign now',
        detail: 'The session or window that ran it stopped or went away. Say "start campaign" to continue it in this session.',
      }),
    }
  }
  const title = why === 'fork' ? 'This campaign runs in the session it was forked from'
    : why === 'other-session' ? 'This campaign runs in another session'
      : 'Another Cortex window on this computer runs this campaign'
  const detail = why === 'fork'
    ? 'This fork shows the campaign without driving it. Once the original session stops it, say "start campaign" here to continue it in this session.'
    : `This session shows the campaign without driving it, so the units are never ${refactor ? 'changed' : 'translated'} twice. Stop it where it runs to continue it here.`
  return { priority: CAMPAIGN_PRIORITY.working, card: NOW_CARDS.working({ key: key(id, `view:${why}`), at, title, detail }) }
}

const key = (id: string, part: string): string => `campaign:${id}:${part}`

/** The problem card when units are left and nothing advanced for minutes (L6): never shown as healthy work. */
export const STALLED_TITLE = 'The campaign is not making progress'
export const STALLED_ASK = 'check again, or stop the campaign.'

/** N1: the title of the stop when the sandbox refused the child processes of the test runner (whatever its stop code). */
export const SUITE_SANDBOX_TITLE = 'The carried tests cannot run in the sandbox'
/** Titles of the problem card per stop that has no card of its own (R2-1 integrity hold, R2-7 baseline). */
export const STOP_TITLES: Readonly<Partial<Record<'tier' | 'toolchain' | 'agents' | 'provider' | 'integrity' | 'baseline' | 'setup', string>>> = {
  tier: 'The campaign stopped at the inventory',
  integrity: 'The approved checks were changed outside Cortex',
  baseline: 'The carried tests could not be measured',
  setup: 'The target project does not build',
  agents: 'Campaign agents cannot be started',
}

/** The end of the G-VAL card's detail while no acceptance is offered yet (H6-10: said to the person, who has nothing to do then). */
export const GVAL_WAIT_DETAIL = "The orchestrator is integrating; you can accept the evidence here once the run's own checks have passed."

/** The title of the problem card when a step failed for a reason outside every unit and the project setup (H3-5). */
export const HOST_FAULT_TITLE = 'A step of the campaign could not finish'

/** The problem card when the run was closed but the campaign is not done (N10, R3-5). */
export const NOT_DONE_TITLE = 'The campaign is not done yet'

/** The Now card the campaign contributes, with its priority, or null. */
export function campaignNow(input: NowInput): { card: NowCard; priority: number } | null {
  const at = input.at
  if (input.stage === 'cancelled') {
    if (input.stoppedByPerson !== true || (input.viewOnly ?? null) !== null) return null
    return input.stoppedIdle === true ? stoppedIdleNow(input.id, at) : stoppedNow(at, input.refactor === true)
  }
  const refactor = input.refactor === true
  if (input.viewOnly !== undefined && input.viewOnly !== null) return viewCard(input.id, input.viewOnly, at, input.viewFree === true, refactor)
  if (input.stop !== null) {
    if (input.stop.code === 'provider') {
      return {
        priority: CAMPAIGN_PRIORITY.problem,
        card: {
          key: key(input.id, 'provider'), kind: 'problem', at,
          title: 'The model provider is failing',
          detail: clip(`No new unit starts until it answers again; units in flight return to their last durable state and nothing is parked for it. ${input.stop.message}`, 400),
          ask: 'retry once the provider answers again.', refs: [], stats: [],
          actions: [{ id: 'resume', label: 'Retry', primary: true }],
        },
      }
    }
    if (input.stop.code === 'toolchain') {
      const names = input.missingTools.length > 0 ? input.missingTools.join(', ') : 'the target toolchain'
      return {
        priority: CAMPAIGN_PRIORITY.problem,
        card: {
          key: key(input.id, 'toolchain'), kind: 'problem', at,
          // R3-10: with no tool named the subject is "the target toolchain", which is singular.
          title: input.missingTools.length === 0 ? 'The target toolchain was not found' : `${clip(names, 80)} ${input.missingTools.length === 1 ? 'was' : 'were'} not found`,
          detail: clip(`Inventory, design and plan are done; ${refactor ? 'the refactor' : 'translating'} needs the ${input.pair.to} toolchain. ${input.stop.message}`, 400),
          ask: 'install the missing tool, then check again.', refs: [], stats: [],
          actions: [{ id: 'resume', label: 'Check again', primary: true }],
        },
      }
    }
    return {
      priority: CAMPAIGN_PRIORITY.problem,
      card: {
        key: key(input.id, input.stop.code), kind: 'problem', at,
        // H3-5: a fault outside every unit and outside the project setup is not "the target project does not build".
        title: input.stop.message.startsWith(HOST_FAULT_LEAD) ? HOST_FAULT_TITLE : input.stop.message.startsWith(SUITE_SANDBOX_LEAD) ? SUITE_SANDBOX_TITLE : STOP_TITLES[input.stop.code] ?? (refactor ? 'Units cannot be refactored' : 'Units cannot be translated'),
        detail: clip(input.stop.message, 400), ask: 'fix the cause and check again, or stop the campaign.', refs: [], stats: [],
        actions: [{ id: 'resume', label: 'Check again', primary: true }],
      },
    }
  }
  const gvalFails = input.gval !== undefined && input.gval !== null && !input.gval.pass
  if (gvalFails && input.stage === 'integrating') {
    // S1-3: the campaign cannot report done while G-VAL fails; the findings say why.
    return {
      priority: CAMPAIGN_PRIORITY.problem,
      card: {
        key: key(input.id, 'gval'), kind: 'problem', at,
        title: 'The evidence does not pass G-VAL yet',
        // N15: the waiver is offered only with its action (the loop's waiver approval of this run).
        // H6-10: without it nothing is asked of the person (integrating is the orchestrator's work).
        detail: typeof input.waiver === 'string'
          ? clip(input.gval!.findings.join('; '), 400)
          : `${clip(input.gval!.findings.join('; '), 400 - GVAL_WAIT_DETAIL.length - 1)} ${GVAL_WAIT_DETAIL}`,
        ask: typeof input.waiver === 'string' ? 'fix the parked or weakly checked units, or accept the evidence as it is.' : null,
        refs: [], stats: [],
        actions: typeof input.waiver === 'string' ? [{ id: 'approve', label: 'Accept the evidence', primary: true, approval: input.waiver }] : [],
      },
    }
  }
  // N10: the done card is the engine's verdict (the stage), never the run record alone: a run closed
  // with units still in work, or with a failing whole-program check, is not a verified translation.
  if (input.stage === 'done') {
    const block = input.block
    const cases = block?.evidence.golden.matched ?? 0
    const card = NOW_CARDS.doneTranslation({
      key: key(input.id, 'done'), at, verified: input.counts.verified, total: input.counts.total, target: input.pair.to, parked: input.counts.parked,
      // H3-7, H5-3, H6-6: the pair's own bridge label; H5-4, H6-5: a waived campaign is never "verified".
      bridge: input.bridge ?? null, waived: input.waived === true, refactor,
      // N19: a test-suite pair (js->ts, refactor in place) has no differential cases; its carried tests are the check.
      tests: input.harness === 'test-suite' ? block?.evidence.tests_carried ?? 0 : null,
      // N11: null until the engine measured unsafe blocks once ("not measured yet", never 0).
      linesVerified: block?.loc.verified ?? 0, cases, unsafeUsed: block === null ? null : block.unsafe.used, unsafeBudget: block?.unsafe.budget ?? input.unsafeBudget,
      // N18: the merge and audit sentence says what the profile really ran.
      review: input.review ?? null,
    })
    return { priority: CAMPAIGN_PRIORITY.done, card }
  }
  // N16: drawn only while integrating: once the engine takes units back, the working cards say what goes on.
  if (typeof input.doneProblem === 'string' && input.doneProblem !== '' && input.stage === 'integrating' && !input.paused) {
    return {
      priority: CAMPAIGN_PRIORITY.problem,
      card: {
        key: key(input.id, 'not-done'), kind: 'problem', at, title: NOT_DONE_TITLE,
        // H6-10, R3-9: the reader is the person, of whom nothing is asked here (no "Needed from you" line).
        detail: `${clip(`The run was closed, but the campaign is not done: ${noEndPeriod(input.doneProblem)}`, 370)}. The orchestrator fixes it.`,
        ask: null,
        refs: [], stats: [], actions: [],
      },
    }
  }
  switch (input.stage) {
    case 'inventory':
      return {
        priority: CAMPAIGN_PRIORITY.working,
        card: NOW_CARDS.working({ key: key(input.id, 'inventory'), at, title: refactor ? 'Reading the code base before planning the refactor' : 'Reading the code base before planning the translation', detail: 'A read-only inventory of symbols, the call graph and the existing tests. Nothing in your source changes.' }),
      }
    case 'design':
      if (input.approval !== null && !input.approved) {
        const refs = [...(input.designFile === null ? [] : [{ label: 'Campaign design', path: input.designFile }]), ...input.refs].slice(0, 3)
        return {
          priority: CAMPAIGN_PRIORITY.approval,
          card: NOW_CARDS.approval({
            key: key(input.id, `approval:${input.approval.id}`), at, approval: input.approval.id, refs,
            title: 'The campaign design is ready for your approval',
            // R3-3: a refactor has change rules and no unsafe budget.
            detail: `${refactor
              ? `The refactor starts once you approve the change rules, the module layout and the ${input.policy === 'exact' ? 'exact-behaviour' : 'intent'} policy.`
              : `Translation starts once you approve the mapping rules, the module layout, the ${input.policy === 'exact' ? 'exact-behaviour' : 'intent'} policy and an unsafe budget of ${plural(input.unsafeBudget, 'block')}.`}${input.network === undefined ? '' : input.network === 'offline-only' ? ' Compiling runs offline only.' : ' Compiling may download from the listed registries, offline first.'}`,
          }),
        }
      }
      if (input.approved) {
        return { priority: CAMPAIGN_PRIORITY.working, card: NOW_CARDS.working({ key: key(input.id, 'plan'), at, title: 'Planning the units, leaves first', detail: `The orchestrator writes one task per module; ${refactor ? 'the refactor' : 'translation'} starts when the plan is written.` }) }
      }
      return {
        priority: CAMPAIGN_PRIORITY.working,
        card: NOW_CARDS.working({
          key: key(input.id, 'design'), at, title: refactor ? 'Designing the refactor' : 'Designing the translation',
          detail: refactor
            ? (input.plannerLive
                ? 'The planner is writing the change rules and the module layout.'
                : 'The change rules and the module layout are being written. Nothing in your source changes until you approve the design.')
            : input.plannerLive
              ? 'The planner is writing the mapping rules, the module layout and the unsafe budget.'
              : 'The mapping rules, the module layout and the unsafe budget are being written. Nothing in your source changes until you approve the design.',
        }),
      }
    case 'running':
    case 'paused': {
      if (input.paused) return null
      if (input.slotStarved === true) {
        return {
          priority: CAMPAIGN_PRIORITY.problem,
          card: {
            key: key(input.id, 'slots'), kind: 'problem', at, title: SLOT_STARVED_TITLE, detail: SLOT_STARVED_DETAIL,
            ask: 'let the running agents finish, or stop some of them.', refs: [], stats: [], actions: [],
          },
        }
      }
      if (typeof input.stalled === 'string' && input.stalled !== '') {
        return {
          priority: CAMPAIGN_PRIORITY.problem,
          card: {
            key: key(input.id, 'stalled'), kind: 'problem', at, title: STALLED_TITLE,
            detail: clip(`No unit advanced and no agent ran for several minutes. ${input.stalled}`, 400),
            ask: STALLED_ASK, refs: [], stats: [],
            actions: [{ id: 'resume', label: 'Check again', primary: true }],
          },
        }
      }
      const mismatch = input.block?.evidence.mismatches[0] ?? null
      // "Every unit is verified or parked" only when it is true: units waiting to be claimed count as work.
      const settled = input.counts.verified + input.counts.parked >= input.counts.total
      const counts = settled ? input.counts : { ...input.counts, working: Math.max(1, input.counts.working) }
      const card = NOW_CARDS.campaignWorking({ key: key(input.id, 'units'), at, ...counts, mismatch, bridge: input.bridge ?? null, refactor })
      return { priority: CAMPAIGN_PRIORITY.working, card }
    }
    case 'integrating':
      return {
        priority: CAMPAIGN_PRIORITY.working,
        card: NOW_CARDS.working({
          key: key(input.id, 'integrating'), at, title: 'Integrating the verified units',
          // R3-7: no stub wording for a plan without skeleton units.
          detail: input.skeletons === false
            ? (input.harness === 'golden' ? 'The integrator runs a whole build and a whole-program differential check.' : `The integrator runs a whole build and the carried tests on the ${refactor ? 'refactored' : 'translated'} code.`)
            : input.harness === 'golden'
              ? 'The integrator removes the forwarding stubs and runs a whole-program differential check.'
              : 'The integrator removes the forwarding stubs and runs a whole-program check.',
        }),
      }
    default:
      return null
  }
}

/** The title the campaign's design task carries (the design document's own heading). */
export function designTaskTitle(pair: { from: string; to: string }): string {
  return `Campaign design: ${pair.from} to ${pair.to}`
}

const refPath = (ref: string): string => ref.replace(/#.*$/u, '').replace(/[\\]/gu, '/').replace(/^\.\//u, '').trim()
const sameRef = (ref: string, file: string): boolean => {
  const a = refPath(ref).toLowerCase()
  const b = refPath(file).toLowerCase()
  return b !== '' && (a === b || a.endsWith(`/${b}`))
}

/**
 * The campaign's own design task: the task whose design references name the campaign design file,
 * else the task titled `designTaskTitle`. Only its design approval and its sealed review count for
 * the campaign; another task's design approval never approves the campaign.
 */
export function campaignDesignTask(body: AidlcBody | null, designFile: string | null, title: string): Task | null {
  const tasks = body?.tasks ?? []
  if (designFile !== null) {
    const byRef = tasks.find(task => (task.design_refs ?? []).some(ref => sameRef(ref, designFile)))
    if (byRef !== undefined) return byRef
  }
  const wanted = title.trim().toLowerCase()
  return tasks.find(task => task.title.trim().toLowerCase() === wanted) ?? null
}

/** The open kit design approval of the campaign's design task (null without that task). */
export function openDesignApproval(body: AidlcBody | null, taskId: number | null): Approval | null {
  if (taskId === null) return null
  return body?.approvals.find(a => a.kind === 'design' && a.task === taskId) ?? null
}

/** The design task's references other than the design file, as card refs (the card shows three at most). */
export function designRefs(task: Task | null, designFile: string | null): { label: string; path: string }[] {
  const out: { label: string; path: string }[] = []
  const seen = new Set<string>()
  for (const ref of task?.design_refs ?? []) {
    const path = refPath(ref)
    if (path === '' || (designFile !== null && sameRef(path, designFile)) || seen.has(path.toLowerCase())) continue
    seen.add(path.toLowerCase())
    out.push({ label: path.split('/').pop() ?? path, path })
    if (out.length >= 3) break
  }
  return out
}

/**
 * The campaign's line of the `aidlc:resume` reminder (at most about 60 tokens), or null. It tells
 * the orchestrator model what is its to do and what is not (L5, L6: a model that ports the code
 * itself, or claims units the engine owns, is steered here and refused by the guard and the tools).
 */
export function reminderLine(input: { stage: CampaignStage; pair: { from: string; to: string }; counts: NowInput['counts']; decision: string | null; stop: NowInput['stop']; approved: boolean; designFile?: string | null; revising?: boolean; doneProblem?: string | null; refactor?: boolean }): string | null {
  if (input.stage === 'cancelled' || input.stage === 'done') return null
  const w = unitWords(input.refactor === true)
  const pair = `${input.pair.from} to ${input.pair.to}`
  const c = input.counts
  // R3-4: a stop message is written for the person (how they repair it); the model is told what is its to do: nothing but saying so.
  if (input.stop !== null) return clip(`Campaign (${pair}) is stopped: ${noEndPeriod(clip(input.stop.message, 220))}. The person fixes this in the AIDLC pane. Do not fix, install or work around it yourself; tell the person in one sentence and end your turn.`, 420)
  switch (input.stage) {
    case 'inventory': return `Campaign (${pair}): the engine is indexing the source and drafts the design. Do not ${w.port}, write or build any code yourself; end your turn.`
    case 'design':
      if (input.approved) return `Campaign (${pair}): design approved. Write one task per module (campaign_status lists the titles), then end your turn: the engine ${w.verbs} the units with its own agents. Do not ${w.verb}, edit or build code yourself.`
      if (input.revising === true) return clip(`Campaign (${pair}): the person asked for changes to the design. Revise ${input.designFile ?? 'the campaign design'} only (no code, no builds), then end your turn; the design goes back to the person.`, 400)
      return clip(`Campaign (${pair}): the design is drafted${input.designFile ? ` (${input.designFile})` : ''} and waits for the person, who approves it in the AIDLC pane or by typing "approve design". Do not ${w.verb}, write or build any code yourself; end your turn.`, 400)
    case 'running':
    case 'paused': {
      const base = `Campaign (${pair}): ${c.verified} of ${plural(c.total, 'unit')} verified, ${c.inFlight} in flight, ${c.parked} parked; the engine runs the units. Do not ${w.verb}, edit or build them yourself.`
      // R3-1: each line ends with what the orchestrator does now, so a small model does not look for work.
      return input.decision === null ? `${base} If the person wrote, answer them; then end your turn.` : `${base} Decision needed: ${clip(input.decision, 300)} Do that, then end your turn.`
    }
    case 'integrating':
      // R3-5: a done check that refused tells the orchestrator what to fix (it closed the run too early).
      if (typeof input.doneProblem === 'string' && input.doneProblem !== '') return clip(`Campaign (${pair}): the run was closed but the campaign is not done: ${noEndPeriod(clip(input.doneProblem, 240))}. Fix that first. ${INTEGRATE_STEPS}`, 800)
      return `Campaign (${pair}): every unit is verified or parked. ${INTEGRATE_STEPS}`
    default: return null
  }
}
