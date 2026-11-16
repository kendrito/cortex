/**
 * The campaign's model tools (MASTER-PLAN A.8, B.4, E.5): `campaign_status`, `campaign_unit`
 * (claim, report, park), `campaign_build` and `campaign_run`. Builds and runs go through
 * confine-then-spawn with the CALLING agent's policy, one build at a time per target folder, the
 * pair adapter's fixed argv templates and the network rules (nothing before the design approval,
 * offline first, a fetch only when allowed and recorded). No tool can approve, attest, resume the
 * goal or start and stop the campaign: those stay with the person.
 *
 * The orchestrator model is told what is its to do (L5, L6): `campaign_status` carries a `next`
 * line per stage, and `campaign_unit` "claim" is refused for it while the engine translates the
 * units (a model that claims a unit goes on to translate it itself).
 */

import { join } from 'node:path'
import type { UnitState } from '../../contract/index.js'
import { BLOCKED_BEFORE_APPROVAL, HARNESS_BASE_ENV, HARNESS_OUT_ENV, afterOfflineFailure, buildAllowed, fetchRecord, firstBuild, harnessOutPath, interpreterFor, judgeBuild, moduleTasks, pythonCommand, setupProblem } from '../../campaign/index.js'
import type { AgentLike, HostTool } from '../internal.js'
import { clip } from '../internal.js'
import type { CampaignRun, RoleWorker } from './engine.js'
import { SPAWN_EPERM, STAGE_WORD } from './engine.js'
import { insideWorkspace, unitDirOf } from './roles.js'
import type { BuildLock, ConfinedRunner, RunResult } from './spawn.js'
import { DEFAULT_DEADLINE_MS, campaignsFolder } from './spawn.js'
import { INTEGRATE_STEPS } from './now.js'
import { noEndPeriod, unitWords } from './ports.js'

/**
 * Pass 5 R4-4: the environment of a campaign_run harness run: the pair's cache variables and the
 * unit's build output folder in the workspace cache (`CORTEX_HARNESS_OUT`), as the engine's own runs have.
 * H3-2: both start from A07's `HARNESS_BASE_ENV` (UTF-8 output on every platform, no bytecode
 * files beside the sources, no colour codes), so a harness that prints a character outside the
 * console code page never fails on encoding.
 */
export function harnessEnv(run: CampaignRun, file: string): Record<string, string> {
  const env = { ...HARNESS_BASE_ENV, ...run.adapter.cacheEnv(run.workspace) }
  const rel = insideWorkspace(run.workspace, join(run.workspace, file))
  const base = `${run.relDir}/harness/`
  const unitDir = rel !== null && rel.startsWith(base) ? rel.slice(base.length).split('/')[0] ?? '' : ''
  return unitDir === '' ? env : { ...env, [HARNESS_OUT_ENV]: harnessOutPath(run.workspace, unitDir) }
}

export interface CampaignToolHost {
  /** The campaign governing this agent (its own session's, or its AIDLC root's). */
  campaignFor(agent: AgentLike): CampaignRun | null
  /** The engine-started role worker this agent is, or null. */
  workerOf(agent: AgentLike): RoleWorker | null
  /** True for the campaign root's own agent. */
  isRoot(agent: AgentLike): boolean
  /** The orchestrator revises the design after the person asked for changes. */
  revising?(run: CampaignRun): boolean
  runner: ConfinedRunner
  lock: BuildLock
  now(): number
}

const text = { schema: { type: 'string' as const }, render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }] }
const json = (value: unknown): string => JSON.stringify(value, null, 2)
const tail = (s: string, n: number): string => (s.length <= n ? s : `…${s.slice(s.length - n)}`)

function need(host: CampaignToolHost, agent: AgentLike): CampaignRun {
  const run = host.campaignFor(agent)
  if (run === null) throw new Error('No campaign runs in this session.')
  return run
}

/** The unit a call is about: the argument, or the caller's own unit. */
function unitOf(run: CampaignRun, worker: RoleWorker | null, raw: unknown): string | null {
  const id = typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : worker?.unit ?? null
  if (id === null) return null
  if (run.unit(id) === undefined) throw new Error(`Not a unit of this campaign: ${clip(id, 80)}. Leave unit out for your own unit; for a whole module give module, as campaign_status lists it.`)
  return id
}

/** `campaign_status` "next" of a paused campaign (R2-10). */
export const PAUSED_NEXT = 'The campaign is paused; the person resumes it. Do nothing for it and end your turn.'

/** What a held campaign adds to the error of a build or run it refuses (R2-10): the model must not go around it. */
export const HELD_SUFFIX = ' Do not retry and do not work around it; tell the person in one sentence and end your turn.'

/** The error of campaign_build and campaign_run while the campaign is held. */
export function heldError(run: CampaignRun): Error {
  return new Error(`${noEndPeriod(run.hostFields.stop?.message ?? 'The campaign is held')}.${HELD_SUFFIX}`)
}

/** The answer to an orchestrator that claims a unit while the engine translates the units (L6). */
export function engineClaimRefusal(refactor = false): string {
  const w = unitWords(refactor)
  return `The campaign engine ${w.verbs} the units with its own agents; the orchestrator does not claim a unit. Use campaign_status to see where the units stand. Do not ${w.verb}, edit, build or test units yourself; end your turn unless a decision is asked.`
}
export const ENGINE_CLAIM_REFUSAL = engineClaimRefusal()

/**
 * What the orchestrator does next, per stage (L5, L6): one plain sentence in `campaign_status`, so a
 * model that reads the status knows what is its to do and what is the engine's or the person's.
 */
export function nextStepOf(run: CampaignRun, revising = false): string {
  const stop = run.hostFields.stop
  // R3-4, R3-18: the stop message is the person's repair text; it ends in a period before the instruction.
  if (stop !== null) return `The campaign is stopped: ${noEndPeriod(clip(stop.message, 300))}. The person fixes this. Tell the person in one sentence, do nothing else for the campaign and end your turn.`
  const w = unitWords(run.isRefactor)
  switch (run.stage) {
    case 'inventory': return `The engine is indexing the source and drafts the design. Do not ${w.port}, write or build any code yourself; end your turn.`
    case 'design':
      if (run.approved) return `The design is approved. Write one task per module with the titles in modules[].task, then end your turn. The engine ${w.verbs} the units with its own agents; do not ${w.verb}, edit or build code yourself.`
      if (revising) return `The person asked for changes to the design. Revise ${run.record.design.file ?? 'the campaign design'} only (no code, no builds), then end your turn; the design goes back to the person.`
      return `The design is drafted and waits for the person, who approves it in the AIDLC pane or by typing "approve design". You cannot approve it. Do not ${w.verb}, write or build any code yourself; end your turn.`
    case 'running': return `The engine ${w.verbs} the units with its own agents. Do nothing unless a decision is asked; do not ${w.verb}, edit, build or test units yourself.`
    // R2-10: a paused campaign translates nothing; the model is not asked to wait for the engine.
    case 'paused': return PAUSED_NEXT
    case 'integrating':
      // R3-5: a done check that refused says what is still wrong with the final target.
      if (run.doneProblem !== null) return `The run was closed but the campaign is not done: ${noEndPeriod(clip(run.doneProblem, 240))}. Fix that first. ${INTEGRATE_STEPS}`
      return `Every unit is verified or parked. ${INTEGRATE_STEPS}`
    default: return 'Nothing to do.'
  }
}

/** `campaign_status`: where the campaign stands, for the orchestrator and the role agents. */
export function statusOf(run: CampaignRun, worker: RoleWorker | null, revising = false): Record<string, unknown> {
  const counts = run.counts()
  const plan = run.plan
  const tasks = plan === null ? [] : moduleTasks(plan, run.record.pair)
  const report = run.record.toolchain
  return {
    id: run.id, pair: run.record.pair, stage: run.stage, stageWord: STAGE_WORD[run.stage],
    designApproved: run.approved, network: run.record.design.network, designFile: run.record.design.file,
    // What the orchestrator does next (a role agent follows its own prompt).
    ...(worker === null ? { next: nextStepOf(run, revising) } : {}),
    toolchain: report === null ? null : { ok: report.ok, present: report.present, missing: report.missing.map(m => ({ name: m.name, purpose: m.purpose, hint: m.hint, role: m.role })) },
    index: run.record.index.primary,
    counts,
    stop: run.hostFields.stop,
    // What integration still needs (B.2, B.6): the newest whole build, carried tests, differential run and G-VAL.
    integration: { build: run.hostFields.lastWholeBuild, tests: run.hostFields.lastWholeTest, differential: run.hostFields.lastWholeDifferential, gval: run.hostFields.gval },
    modules: plan === null ? [] : plan.modules.map(m => {
      const units = plan.units.filter(u => u.module === m.id && u.kind === 'body')
      const state = (s: UnitState): number => units.filter(u => run.stateOf(u.id) === s).length
      return { id: m.id, name: m.name, wave: m.wave, task: tasks.find(t => t.module === m.id)?.title ?? null, units: units.length, verified: state('verified') + state('integrated'), parked: state('parked') }
    }),
    parked: plan === null ? [] : plan.units.filter(u => run.stateOf(u.id) === 'parked').slice(0, 50).map(u => ({ unit: u.id, reason: run.fold?.units.get(u.id)?.note ?? null })),
    ...(worker === null ? {} : { you: { role: worker.role, unit: worker.unit, module: worker.module } }),
  }
}

/** The tool call was interrupted: nothing is recorded after it (no evidence, no ledger event). */
function cancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw new Error('The call was cancelled; nothing was recorded.')
}

async function build(host: CampaignToolHost, run: CampaignRun, agent: AgentLike, unit: string | null, signal?: AbortSignal): Promise<{ result: RunResult; mode: 'offline' | 'fetch'; fetched: boolean; park: string | null; tree: string | null }> {
  if (!run.approved) throw new Error(BLOCKED_BEFORE_APPROVAL)
  // R2-1: a campaign held for changed checks builds nothing until they are as approved again.
  if (run.held) throw heldError(run)
  if (!buildAllowed(run.stage, run.approved)) throw new Error('Builds run only while units are translated or integrated.')
  const policy = run.networkPolicy()
  const first = firstBuild(policy)
  if ('blocked' in first) throw new Error(first.blocked)
  if ('park' in first) return { result: emptyRun(), mode: 'offline', fetched: false, park: first.park, tree: null }
  const tree = unit === null ? await run.targetTreeHash() : null
  const files = unit === null ? undefined : run.targetsOf(run.unit(unit)!).map(t => (run.record.targetRoot === '.' ? t : t.slice(run.record.targetRoot.length + 1)))
  const once = async (mode: 'offline' | 'fetch'): Promise<RunResult> => {
    const spec = run.adapter.build(run.buildContext(mode, files))
    const out = await host.lock.run(join(run.workspace, run.record.targetRoot), () => host.runner.run({ argv: spec.argv, cwd: spec.cwd, env: spec.env, session: agent.session, timeoutMs: spec.timeoutMs, readOnly: [campaignsFolder(run.workspace)], ...signal === undefined ? {} : { signal } }))
    cancelled(signal)
    return out
  }
  let mode = first.run
  let result = await once(mode)
  let fetched = mode === 'fetch'
  if (result.code !== 0 && mode === 'offline') {
    const after = afterOfflineFailure(policy, `${result.stdout}\n${result.stderr}`)
    if (after !== null) {
      if ('park' in after) return { result, mode, fetched: false, park: after.park, tree }
      if ('blocked' in after) throw new Error(after.blocked)
      mode = after.run
      result = await once(mode)
      fetched = true
    }
  }
  return { result, mode, fetched, park: null, tree }
}

const emptyRun = (): RunResult => ({ code: null, stdout: '', stderr: '', timedOut: false, truncated: false, infrastructure: null, spawned: [], mode: 'workspace-write', ms: 0 })

/**
 * The argv of `campaign_run` "harness" for a file under the campaign's harness folder (fixed
 * interpreters only; the engine's own harness runs use A07's `harnessArgv`). With
 * `ownUnit` (a role agent's unit) the file must sit in that unit's own harness folder, so a
 * verifier's match counts only with its own unit's harness (F.3 item 5); the orchestrator passes null.
 */
export function toolHarnessArgv(run: CampaignRun, file: string, args: readonly string[], ownUnit: string | null = null): string[] {
  const rel = insideWorkspace(run.workspace, join(run.workspace, file))
  const base = `${run.relDir}/harness/`
  if (rel === null || !rel.startsWith(base)) throw new Error(`A harness file must sit under ${base}`)
  if (ownUnit !== null) {
    const own = `${base}${unitDirOf(ownUnit)}/`
    if (!rel.startsWith(own)) throw new Error(`A role agent runs only its own unit's harness folder (${own}): ${rel}`)
  }
  const interpreter = interpreterFor(rel)
  if (interpreter === null) throw new Error('A harness is a .js, .mjs, .cjs or .py file.')
  // H3-2: Python runs with -B (A07's harness rule), so a run never leaves __pycache__ beside the sources.
  // R3-7: started the way the toolchain check found it (python, python3 or py -3), as the engine's own runs.
  return [...interpreter === 'python' ? [...pythonCommand(run.record.toolchain), '-B'] : [interpreter], rel, ...args.map(a => String(a).slice(0, 400)).slice(0, 40)]
}

export function campaignTools(host: CampaignToolHost): HostTool[] {
  const has = (agent: AgentLike): boolean => host.campaignFor(agent) !== null
  return [
    {
      name: 'campaign_status',
      when: agent => has(agent),
      define: agent => ({
        name: 'campaign_status',
        description: 'Where the translation or refactor campaign stands as JSON: stage, design approval, what to do next ("next"), network choice, toolchain, units by module (with the task title each module needs), parked units with reasons. For a role agent, also its own unit. The person approves the campaign design; the engine translates the units with its own agents.',
        parameters: {},
        output: text,
        execute: async () => { const run = need(host, agent); return json(statusOf(run, host.workerOf(agent), host.revising?.(run) === true)) },
        presentCall: () => ({ card: 'generic', title: 'Campaign status', kind: 'read' }),
      }),
    },
    {
      name: 'campaign_unit',
      when: agent => has(agent),
      define: agent => ({
        name: 'campaign_unit',
        description: `One campaign unit. action "claim": for a role agent the engine started, its own unit's brief (definitions with line ranges, target files, golden folder); the orchestrator does not claim units, the engine translates them. action "report": a note on your unit; the orchestrator also reports outcome "integrated" for a verified unit or a whole module after a passing whole build of the target as it is now (and, for a pair checked by its carried tests, a passing campaign_run "test" of that same target; for a golden pair the engine then runs the harness of every verified unit again). action "park": park a unit with a reason (it is not translated: it stays as it is and is listed with its reason).`,
        parameters: {
          action: { type: 'string', required: true, enum: ['claim', 'report', 'park'], description: 'claim, report or park.' },
          unit: { type: 'string', description: 'Unit id (your own unit when left out).' },
          module: { type: 'string', description: 'Module id (report "integrated" for every verified unit of the module).' },
          outcome: { type: 'string', enum: ['note', 'integrated'], description: 'For report: a note (default) or integrated.' },
          note: { type: 'string', description: 'For report and park: the note or the reason, one or two sentences.' },
        },
        output: text,
        execute: async (input: { action?: unknown; unit?: unknown; module?: unknown; outcome?: unknown; note?: unknown }, exec?: { signal?: AbortSignal }) => {
          const run = need(host, agent)
          const worker = host.workerOf(agent)
          const root = host.isRoot(agent)
          const action = typeof input?.action === 'string' ? input.action : ''
          const note = typeof input?.note === 'string' ? clip(input.note.trim(), 400) : ''
          if (action === 'claim') {
            const id = unitOf(run, worker, input?.unit)
            if (id === null) throw new Error('Name the unit to read.')
            if (worker !== null && worker.unit !== id) throw new Error('A role agent works only its own unit.')
            // L6: while the engine translates, a unit is not the orchestrator's (or its helpers') to pick up.
            if (worker === null && run.stage === 'running' && !run.isPaused) throw new Error(engineClaimRefusal(run.isRefactor))
            const unit = run.unit(id)!
            const defs = run.index?.definitions.filter(d => unit.defs.includes(d.id)) ?? []
            return json({
              unit: unit.id, module: unit.module, kind: unit.kind, state: run.stateOf(unit.id), lines: unit.lines,
              sources: unit.files, definitions: defs.slice(0, 60).map(d => ({ name: d.qualified, file: d.file, start: d.start, end: d.end, signature: d.signature })),
              targets: run.targetsOf(unit), golden: `${run.relDir}/golden/${unitDirOf(unit.id)}/`, harness: `${run.relDir}/harness/${unitDirOf(unit.id)}/`,
              policy: run.record.policy, unsafeBudget: run.record.unsafeBudget, readOnly: worker === null,
              // Pass 5 R4-3: why the last capture was refused, so the test author corrects what is there.
              lastCaptureRefusal: run.captureRefusals.get(unit.id) ?? null,
            })
          }
          if (action === 'park') {
            if (!root && worker === null) throw new Error("Only the orchestrator or the unit's own agent parks a unit.")
            const id = unitOf(run, worker, input?.unit)
            if (id === null) throw new Error('Name the unit to park.')
            if (worker !== null && worker.unit !== id) throw new Error('A role agent parks only its own unit.')
            if (note === '') throw new Error('Give the reason: what the unit needs (a person, a stronger model, a missing package).')
            const ok = await run.park(id, note, root ? 'orchestrator' : agent.id)
            return ok ? `Parked ${id}: ${note}` : `${id} cannot be parked from its current state (${run.stateOf(id)}).`
          }
          if (action === 'report') {
            if (input?.outcome === 'integrated') {
              // R3-5: the engine starts no integrator agent, so the report is the orchestrator's alone.
              if (!root) throw new Error('Only the orchestrator reports integration. Say in your report whether the whole build and the tests passed, and end.')
              // R3-3: nothing is integrated on a changed oracle; the campaign is held with its own card.
              const heldFor = await run.oracleHold()
              if (heldFor !== null) throw new Error(heldFor)
              // B.2 integration: a passing whole build of the target as it is now (R2-5: the tree the
              // build saw, not its time), then for test-suite pairs the carried tests on that same
              // tree, and for golden pairs the engine's differential run of every verified unit,
              // all after the units were verified (S3-2). A golden pair has no carried tests on the
              // target side, so it needs no campaign_run "test" (R2-10).
              const last = run.hostFields.lastWholeBuild
              if (last === null || !last.ok) throw new Error('Run a passing whole build with campaign_build (no unit) first.')
              const tree = await run.targetTreeHash()
              if (last.tree !== tree) throw new Error('The target changed after the last whole build: run campaign_build (no unit) again, then report.')
              if (run.adapter.harness === 'test-suite') {
                const tests = run.hostFields.lastWholeTest
                if (tests === null || !tests.ok || tests.at < last.at || tests.tree !== tree) throw new Error('Run the carried tests with campaign_run (command "test") on the target as it is now, after the whole build, and let them pass, first.')
              }
              const ids = typeof input.module === 'string' && input.module !== ''
                ? (run.plan?.units.filter(u => u.module === input.module && u.kind === 'body').map(u => u.id) ?? [])
                : [unitOf(run, worker, input.unit)].filter((x): x is string => x !== null)
              const verifiedAfter = ids.filter(id => { const at = run.fold?.units.get(id)?.verifiedAt; return at !== null && at !== undefined && at <= last.at })
              if (run.adapter.harness !== 'test-suite' && verifiedAfter.length > 0) {
                const differential = await run.wholeDifferential(exec?.signal ?? new AbortController().signal)
                cancelled(exec?.signal)
                if (!differential.ok) throw new Error(clip(`The whole-program differential run found differences, so nothing was integrated: ${differential.failed.slice(0, 5).join('; ')}`, 1_000))
              }
              const n = await run.integrate(verifiedAfter, root ? 'orchestrator' : agent.id)
              return `${n} ${n === 1 ? 'unit' : 'units'} integrated.`
            }
            if (note === '') throw new Error('Give the note.')
            const id = unitOf(run, worker, input?.unit)
            if (id === null) throw new Error('Name the unit.')
            await run.addNote(id, note)
            return `Noted on ${id}.`
          }
          throw new Error('action must be claim, report or park.')
        },
        presentCall: (input: { action?: unknown; unit?: unknown }) => ({ card: 'generic', title: `Campaign unit: ${typeof input?.action === 'string' ? input.action : ''}${typeof input?.unit === 'string' ? ` ${clip(input.unit, 60)}` : ''}`, kind: 'read' }),
      }),
    },
    {
      name: 'campaign_build',
      when: agent => has(agent),
      define: agent => ({
        name: 'campaign_build',
        description: "Compile the campaign target with the pair's fixed build command, inside your sandbox, one build at a time. Give a unit to narrow the check to its files; leave it out for the whole target. Offline first; a download happens only when the approved design allows it, and it is recorded. Returns the exit code and the parsed diagnostics.",
        parameters: { unit: { type: 'string', description: 'Unit id (your own unit when left out; the whole target for the orchestrator).' } },
        output: text,
        execute: async (input: { unit?: unknown }, exec?: { signal?: AbortSignal }) => {
          const run = need(host, agent)
          const worker = host.workerOf(agent)
          const unit = unitOf(run, worker, input?.unit)
          if (worker !== null && unit !== null && unit !== worker.unit) throw new Error('A role agent builds only its own unit.')
          const out = await build(host, run, agent, unit, exec?.signal)
          if (out.park !== null) return json({ ok: false, park: out.park })
          if (out.fetched && run.adapter.ecosystem !== null) {
            const spec = run.adapter.build(run.buildContext('fetch'))
            await run.recordFetch(unit, fetchRecord(run.adapter.ecosystem, spec.argv, new Date(host.now()).toISOString()))
          }
          // R3-7: a unit's build is judged on its own files (`judgeBuild`, as the engine's loop does);
          // the whole target (no unit) is judged whole, so an error one unit causes in another still fails there.
          const files = unit === null ? undefined : run.targetsOf(run.unit(unit)!).map(t => (run.record.targetRoot === '.' ? t : t.slice(run.record.targetRoot.length + 1)))
          const verdict = judgeBuild(run.adapter, { code: out.result.code, stdout: out.result.stdout, stderr: out.result.stderr, ...out.result.timedOut ? { timedOut: true } : {}, ...out.result.truncated ? { truncated: true } : {} }, files)
          const diagnostics = verdict.diagnostics
          const ok = verdict.ok && out.result.infrastructure === null
          // R3-8: a failure that is the project setup's is said so, so the agent does not try to repair it.
          const setup = setupProblem(verdict)
          // R2-5: the tree the build saw (unchanged during the build), else no tree: integration then needs another build.
          if (unit === null) { const after = await run.targetTreeHash(); await run.noteWholeBuild(ok, out.tree === after ? after : null) }
          return json({
            ok, code: out.result.code, network: out.mode, fetched: out.fetched, timedOut: out.result.timedOut, problem: out.result.infrastructure ?? spawnProblem(out.result.stderr, out.result.stdout),
            diagnostics: diagnostics.slice(0, 30), more: Math.max(0, diagnostics.length - 30),
            ...(setup === null ? {} : { setup: `${noEndPeriod(setup)}. This is the project setup, not your code: do not try to repair it; report it and end.` }),
            ...(diagnostics.length === 0 && !ok ? { stderr: tail(out.result.stderr, 2000) } : {}),
          })
        },
        presentCall: (input: { unit?: unknown }) => ({ card: 'generic', title: `Campaign build${typeof input?.unit === 'string' ? `: ${clip(input.unit, 60)}` : ''}`, kind: 'execute' }),
      }),
    },
    {
      name: 'campaign_run',
      when: agent => has(agent),
      define: agent => ({
        name: 'campaign_run',
        description: `Run the campaign's tests or one harness file inside your sandbox. command "test": the carried test suite against code built from the target. command "harness": a .js, .mjs, .cjs or .py file under the campaign harness folder, with arguments (the engine runs the golden comparison itself; this run is for capturing and debugging). Returns the exit code, test counts and the tail of the output.`,
        parameters: {
          command: { type: 'string', required: true, enum: ['test', 'harness'], description: 'test or harness.' },
          unit: { type: 'string', description: 'The unit the run is for (your own when left out).' },
          file: { type: 'string', description: 'For harness: the file, workspace-relative.' },
          args: { type: 'array', items: { type: 'string' }, description: 'For harness: its arguments.' },
        },
        output: text,
        execute: async (input: { command?: unknown; unit?: unknown; file?: unknown; args?: unknown }, exec?: { signal?: AbortSignal }) => {
          const run = need(host, agent)
          if (!run.approved) throw new Error(BLOCKED_BEFORE_APPROVAL)
          if (run.held) throw heldError(run)
          if (!buildAllowed(run.stage, run.approved)) throw new Error('Runs happen only while units are translated or integrated.')
          const raw = input?.command
          if (raw !== 'test' && raw !== 'harness') throw new Error('command must be test or harness.')
          const command: 'test' | 'harness' = raw
          const worker = host.workerOf(agent)
          const unit = unitOf(run, worker, input?.unit)
          // A role agent's runs count for its own unit only (the verifier's harness cross-check, F.3 item 5).
          if (worker !== null && unit !== null && unit !== worker.unit) throw new Error('A role agent runs only its own unit.')
          const signal = exec?.signal
          if (command === 'test') {
            // The carried tests against code built from the target (the adapter's test plan), in the
            // caller's confinement; a run that printed no test result, or fewer passing tests than the
            // untranslated code, never passes (S1-1, S2-6, R2-4). The tree it ran on is kept (R2-5).
            // R3-3: the carried tests are run only as approved; a change holds the campaign.
            const heldFor = await run.oracleHold()
            if (heldFor !== null) throw new Error(heldFor)
            const before = await run.targetTreeHash()
            await run.ensureSuiteBaseline()
            const suite = await run.runSuite(agent.session, signal ?? new AbortController().signal, unit)
            cancelled(signal)
            const after = await run.targetTreeHash()
            await run.noteWholeTest(suite.ok, before === after ? after : null)
            if (unit !== null) run.noteHarnessRun(unit, agent.id, command, suite.ok)
            const out = suite.out
            return json({
              ok: suite.ok, code: out?.code ?? null, tests: suite.counts, timedOut: out?.timedOut ?? false, problem: suite.problem ?? spawnProblem(out?.stderr ?? '', out?.stdout ?? ''),
              // N1: the sandbox refused the child processes of the test runner: nothing in the unit can change that.
              ...(suite.sandbox === true ? { setup: 'This is the sandbox and the test runner, not your code: do not try to repair it and do not change the tests or their configuration; report it and end.' } : {}),
              stdout: tail(out?.stdout ?? '', 4000), stderr: tail(out?.stderr ?? '', 2000),
            })
          }
          if (typeof input.file !== 'string') throw new Error('Name the harness file.')
          const argv = toolHarnessArgv(run, input.file, Array.isArray(input.args) ? input.args.filter((a): a is string => typeof a === 'string') : [], worker === null ? null : worker.unit)
          const result = await host.lock.run(join(run.workspace, run.record.targetRoot), () => host.runner.run({ argv, cwd: run.workspace, env: harnessEnv(run, input.file as string), session: agent.session, timeoutMs: DEFAULT_DEADLINE_MS, readOnly: [campaignsFolder(run.workspace)], ...signal === undefined ? {} : { signal } }))
          cancelled(signal)
          const ok = result.code === 0 && result.infrastructure === null
          if (unit !== null) run.noteHarnessRun(unit, agent.id, command, ok)
          return json({ ok, code: result.code, timedOut: result.timedOut, problem: result.infrastructure ?? spawnProblem(result.stderr, result.stdout), stdout: tail(result.stdout, 4000), stderr: tail(result.stderr, 2000) })
        },
        presentCall: (input: { command?: unknown }) => ({ card: 'generic', title: `Campaign run: ${input?.command === 'harness' ? 'harness' : 'tests'}`, kind: 'execute' }),
      }),
    },
  ]
}

/** What a confined run that could not start a child process is told (L5-aw1): one line the model can act on. */
export const SPAWN_EPERM_PROBLEM = 'The confined process could not start a child process with piped output (spawn EPERM): a confined process cannot pipe to a child. Start the child with inherited stdio (stdio: "inherit"), or hand it file descriptors of files opened under the harness output folder and read those files afterwards; never use pipes, exec or execSync output capture. In Python, pass stdout and stderr to subprocess.run as files opened under that folder, never subprocess.PIPE or capture_output.'

/** The `problem` of a campaign_run or campaign_build result whose output shows a refused child spawn; null otherwise. */
export function spawnProblem(stderr: string, stdout = ''): string | null {
  // H3-8: the program in Node's message is the path the harness passed, which may hold spaces
  // ("C:\Users\Jane Doe\...", "C:\Program Files\..."); a Python harness reports the same refusal
  // as a PermissionError raised from subprocess.
  // N1: also the message with no program in it ("spawn EPERM", a child of the test runner).
  const node = SPAWN_EPERM
  const python = /PermissionError: \[WinError 5\]/u
  for (const text of [stderr, stdout]) {
    if (node.test(text) || (python.test(text) && /subprocess/u.test(text))) return SPAWN_EPERM_PROBLEM
  }
  return null
}
