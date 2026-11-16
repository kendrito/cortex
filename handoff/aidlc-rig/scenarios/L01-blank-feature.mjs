// L1 (MASTER-PLAN F.2, A.8b): blank workspace, request a small feature. Auto-start, setup card click, intake to a
// passed implementation gate with at least two subagents.
// A.8b: the setup card preselects Light (its preset line, and the settings layer opened through "Change" shows Light
// checked; Cancel writes nothing), and the written aidlc/aidlc.config.toml is profile minimal + mode assisted with no
// human-required gates. The Balanced-through-"Change" path is proven by the keyless e2e and the host tests, not here.
//
// The prompt is sent WITHOUT waiting for the turn to end (L1-av1): the setup card comes up while the model still
// works, and a person clicks it then. Waiting for the turn first left the model unsupervised with the card showing.
// After the setup the run is watched in ONE loop until the Done card or L1_MINUTES (default 40): design approvals are
// clicked when they come, agents are counted from the session log's plugin:aidlc/agent records and the snapshot's
// health.activity.agents (the snapshot route has no team block, L1-aw1), and the pictures the F.2 row needs are
// taken when the pane DOM shows their moment (agent rows under the task lanes, agent nodes on the map, the
// "N agents working" text), polled every 2 s so agents that live under a minute are caught. A passed implementation
// gate is a task whose implementation gate passed, or the Done card with tasks under Complete (never the project
// check's implementation result, which is PASS at Intake with zero tasks). A tool permission request or a question
// card is a failed check at once (card text and the last model step); the request is rejected, never allowed, and
// the question skipped, so the watch goes on for the remaining pictures. Every check is recorded on its own.
//
// Light asks for no sign-off anywhere (A.8b). Whether a run under Light still stops at a design approval card is an
// open plan question (requests/A23.md item 9, no decision yet): when no card comes, "design approval by click" is
// PENDING and named as an open blocker of the F.2 L1 row, never a pass.
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { SETTINGS, answerQuestion, checkedPreset, openQuestion, openRepoSettingsPictured, paneState, sessionId, setFullscreen, settingsCover, settingsLayer, sleep, until } from '../lib/app.mjs'
import { lightFacts } from '../lib/kitconfig.mjs'
import { agentRecords, agentSegments, click, configFile, jumpProbe, needPaneClient, nowWhole, openWorkspaceSession, paneCount, probeNow, promptNoWait, rejectToolApproval, runningAgents, setUp, showPane, toolApprovalFn, transcript, waitPane } from './common.mjs'

/** How long the run is watched after the setup (L1_MINUTES, 40 unless set to a positive number). */
const askedWatch = Number(process.env.L1_MINUTES)
export const WATCH_MIN = Number.isFinite(askedWatch) && askedWatch > 0 ? askedWatch : 40

export const meta = {
  id: 'L1', title: 'Blank workspace, small feature, auto-start to a passed implementation gate',
  proves: 'auto-start, setup consent, live snapshot, per-task gates, live agents in lanes and on the map, design approval by click, no console errors; Light preselected on the setup card and written as profile minimal + mode assisted with no human-required gates',
  needs: ['A08a', 'A10', 'A11', 'A12', 'A20', 'A21'], minutes: 45, maxMinutes: Math.max(60, WATCH_MIN + 20),
  server: {},
}

const FEATURE = 'Build a small command-line tool in Node.js (no dependencies) that reads a CSV file of expenses (date, category, amount) and prints a monthly summary per category, with unit tests using node:test. Plan it properly: requirements, a short design, then tasks.'

/**
 * What the run shows (pure, unit-tested), from a snapshot body and the session log's plugin:aidlc/agent records:
 * tasks, tasks complete, tasks whose implementation gate passed, the last gate check's implementation result (a
 * note only), the role agents seen so far and the ones live now (agent records, the orchestrator left out; without
 * readable records the snapshot's health.activity.agents stands in for the live count), and the Now card kind.
 */
export function runFacts(full, recs = null) {
  const tasks = Array.isArray(full?.tasks) ? full.tasks : []
  const impOf = t => (t.gates ?? []).find(g => g.key === 'implementation')?.status ?? null
  const role = s => !/orchestrat/iu.test(`${s.role} ${s.display}`) && s.agentId !== 'root'
  const segs = Array.isArray(recs) ? agentSegments(recs).filter(role) : []
  const activity = typeof full?.health?.activity?.agents === 'number' ? full.health.activity.agents : null
  return {
    tasks: tasks.length,
    complete: tasks.filter(t => t.status === 'complete').length,
    impPassedTasks: tasks.filter(t => String(impOf(t)).toLowerCase() === 'pass').length,
    checkImplementation: full?.health?.check?.gates?.implementation ?? null,
    subagents: new Set(segs.map(s => s.agentId)).size,
    live: Array.isArray(recs) ? runningAgents(recs).length : (activity ?? 0),
    activityAgents: activity,
    nowKind: full?.now?.kind ?? null,
  }
}

/**
 * Has an implementation gate passed? A task whose implementation gate passed, or the Done card with tasks under
 * Complete. Never the project check's implementation result alone: it reads PASS at Intake with zero tasks (L1-aw1:
 * "passed after 0.3 min", picture 05 showed Intake). Pure.
 */
export const implementationPassed = f => f.impPassedTasks >= 1 || (f.nowKind === 'done' && f.complete >= 1)

/** Page facts for the pictures (pure over the counts): agent rows under the task lanes, map agent nodes, "N agents working". */
export function domAgents({ lanes = 0, map = 0, text = '' } = {}) {
  const m = /\b(\d+) agents? working\b/u.exec(String(text))
  return { lanes, map, working: m ? Number(m[1]) : 0 }
}

/**
 * The host's own commits of a closed task (requests/A12.md item 8), from `git log --format=%s` (newest first; pure):
 * "Task N: start work", a "Task N: ..." work commit and "Task N: close out" for at least one task N.
 * @returns {{ ok: boolean|null, detail: string }}
 */
export function taskCommits(subjects) {
  if (!Array.isArray(subjects)) return { ok: null, detail: 'git log could not be read in the workspace' }
  const tasks = new Set(subjects.map(x => /^Task (\d+): start work$/u.exec(x)?.[1]).filter(Boolean))
  for (const n of tasks) {
    const own = subjects.filter(x => x.startsWith(`Task ${n}: `))
    const work = own.filter(x => x !== `Task ${n}: start work` && x !== `Task ${n}: close out`)
    if (own.includes(`Task ${n}: close out`) && work.length >= 1) return { ok: true, detail: `task ${n}: start work, ${work.length} work commit(s), close out (${subjects.length} commits)` }
  }
  return { ok: false, detail: `no task with "start work", a work commit and "close out": ${JSON.stringify(subjects.slice(0, 8))}` }
}

/** Shell git calls of the model that the host does itself (add, commit, init, checkout). Pure over tool calls. */
export const shellGitCalls = calls => (calls ?? []).filter(c => /^(bash|pwsh|powershell|shell|exec_command|terminal_send)$/u.test(c.name) && /\bgit\s+(?:-C\s+\S+\s+)?(?:add|commit|init|checkout)\b/u.test(c.args))

/** A.8b on the setup card: the preset line names Light, "Change" opens the layer with Light checked, Cancel writes nothing. */
async function setupCardIsLight(r, ws) {
  const st = await paneState(r.page)
  r.check('the setup card names the Light preset (preset line)', /\bLight\b/u.test(st.text), st.text.slice(0, 300), { on: 'product' })
  let layer, picture
  try { ({ layer, picture } = await openRepoSettingsPictured(r.page, { from: 'change' })) } catch (e) { r.check('the setup card "Change" link opens the settings layer', false, e.message, { on: 'product' }); return }
  r.check('the setup card "Change" link opens the settings layer', true, '', { on: 'product' })
  // the open layer covers the setup card fully (requests/A08a.md item 53)
  const cover = await settingsCover(r.page)
  r.check('the settings layer is opaque and covers the setup card', cover.ok, cover.why, { on: 'product' })
  // requests/A08a.md item 53 (c): the same in the screenshot pixels, the worst frame included
  r.check('the settings sheet in the pictures: its left strip is the sheet background right after the click and settled, the pane beside it is dimmed', picture.ok, picture.why, { on: 'product' })
  await r.shot('01b-settings-from-setup', { pane: true })
  const preset = await checkedPreset(layer)
  r.check('Light is preselected in the settings layer', preset === 'minimal', String(preset), { on: 'product' })
  r.check('the layer says where the settings are saved (footer)', (await layer.getByText(SETTINGS.footer, { exact: true }).count()) > 0, SETTINGS.footer, { on: 'product' })
  await layer.getByRole('button', { name: SETTINGS.cancel, exact: true }).first().click()
  const closed = await until(async () => ((await settingsLayer(r.page).count()) === 0 ? true : null), { timeout: 5000, every: 200 })
  const after = await paneState(r.page)
  r.check('Cancel closes the layer, the setup card stays and nothing is written', !!closed && after.screen === 'notSetUp' && !existsSync(configFile(ws)), `layer closed: ${!!closed}, screen ${after.screen}`, { on: 'product' })
}

export async function run(r) {
  if (!(await needPaneClient(r))) return
  const ws = await openWorkspaceSession(r, 'l1-expenses')
  const t0 = Date.now()
  // the request goes out and the pane is opened at once: the setup card is clicked while the model still works
  await promptNoWait(r, FEATURE)
  const shown = await until(async () => { try { await showPane(r); return true } catch { return null } }, { timeout: 120000, every: 2000 })
  if (!shown) r.note('the pane could not be opened within 2 min of the request (no badge, tab or guide entry)')
  // auto-start (A.8): a request that needs a plan promotes the session; an empty workspace shows the setup card first
  const setup = await waitPane(r, 'auto-start shows the setup card (nothing written yet)', s => s.screen === 'notSetUp', { on: 'product', timeout: 120000 })
  r.check('nothing written before the setup click (owner decision 3)', !readdirSync(ws).includes('aidlc'), readdirSync(ws).join(', '), { on: 'product' })
  if (setup) { await r.shot('01-setup-card', { pane: true }); await setupCardIsLight(r, ws) }
  // setUp reads the settled screen itself; without the card (the check above failed) it fails the setup check and stops
  if (!(await setUp(r))) return
  await waitPane(r, 'setup ran: the pane shows the run', s => s.screen === 'pane', { on: 'product', timeout: 240000 })
  r.check('setup wrote the lifecycle files', readdirSync(ws).includes('aidlc'), readdirSync(ws).join(', '), { on: 'product' })
  // A.8b: the file the setup wrote is the Light preset
  const LIGHT = 'the written config is Light: profile minimal, mode assisted, no human-required gates'
  const cfg = existsSync(configFile(ws)) ? readFileSync(configFile(ws), 'utf8') : null
  if (cfg === null) r.check(LIGHT, false, 'aidlc/aidlc.config.toml was not written', { on: 'product' })
  else {
    r.save('aidlc.config.toml', cfg)
    const f = lightFacts(cfg)
    r.check(LIGHT, f.light, f.light ? { profile: f.profile, mode: f.mode, humanRequired: f.humanRequired, designPrecondition: f.designPrecondition } : f.why.join('; '), { on: 'product' })
  }

  // ---- the run, watched in one loop until the Done card or the time is up
  const sid = await sessionId(r.page)
  const seen = { approvals: 0, approvalClosed: null, approvalCard: null, maxLive: 0, maxSubagents: 0, lanesMax: 0, mapMax: 0, workingMax: 0, tasksMax: 0, passedAt: null, doneAt: null, facts: null, snapshots: 0, blocked: [] }
  const shots = { lanes: false, map: false, gates: false, passed: false }
  const end = Date.now() + WATCH_MIN * 60000
  /** The full-screen part, once, when at least two agents are live (or at the end, for the picture). */
  const fullScreenPart = async why => {
    shots.map = true
    await setFullscreen(r.page, true); await sleep(1200)
    seen.mapMax = Math.max(seen.mapMax, await paneCount(r, '#r-nodes .n-ag'))
    await r.shot('04-full-map-agents')
    r.note(`full screen ${why}: ${seen.mapMax} agent node(s) on the map`)
    await jumpProbe(r, 'full-live', 15000, { full: true })
    await probeNow(r, 'full screen with agents', { full: true, since: t0 })
    seen.mapMax = Math.max(seen.mapMax, await paneCount(r, '#r-nodes .n-ag'))
    await setFullscreen(r.page, false); await sleep(600)
  }
  /** The last model step (the newest tool call of the root since the request), for a blocked run's detail. */
  const lastStep = async () => { const c = await r.toolCalls({ since: t0, sid }).catch(() => null); const x = c?.[c.length - 1]; return x ? `${x.name} ${x.args.slice(0, 120)}` : 'no tool call read' }
  /** A tool permission request or a question card stops the watch's checks at once (never an Allow): failed, then cleared. */
  const BLOCK = 'no tool permission request and no question card held the run (the person is not needed under Light)'
  const blocker = async s => {
    const perm = await r.page.evaluate(toolApprovalFn).catch(() => null)
    const q = s.present && s.now?.kind === 'question' ? s.now.text : ((await openQuestion(r.page)) === 'question' ? 'a question card in the composer' : null)
    if (!perm?.open && !q) return false
    const what = perm?.open ? `tool permission request: ${perm.text}` : `question card: ${String(q).slice(0, 200)}`
    seen.blocked.push(what)
    if (seen.blocked.length === 1) { await r.shot('blocked-1'); r.check(BLOCK, false, `${what}; last model step: ${await lastStep()}`, { on: 'model' }) }
    if (perm?.open) await rejectToolApproval(r)
    else if ((await openQuestion(r.page)) === 'question') await answerQuestion(r.page, '')
    return true
  }
  let readAt = 0
  while (Date.now() < end) {
    const s = await paneState(r.page).catch(() => ({ present: false }))
    await blocker(s)
    if (s.present && s.now?.kind === 'approval' && (s.now.buttons ?? []).includes('Approve design')) {
      seen.approvals++
      if (seen.approvals === 1) {
        seen.approvalCard = s.now.text.slice(0, 120)
        await r.shot('02-design-approval', { pane: true })
        // the probes at the gate: banned words on real kit output, truncation, movement
        await probeNow(r, 'at the approval', { since: t0 })
        await jumpProbe(r, 'at-the-approval', 6000)
      }
      await click(r, 'Approve design')
      const after = await until(async () => { const x = await paneState(r.page); return x.now?.kind !== 'approval' ? x : null }, { timeout: 30000, every: 500 })
      if (seen.approvals === 1) seen.approvalClosed = !!after
    }
    // the pictures follow the pane DOM, read every 2 s: agents that live under a minute are still caught
    const dom = domAgents({ lanes: await paneCount(r, '#r-scroll .agents > *'), map: await paneCount(r, '#r-nodes .n-ag'), text: s.text ?? '' })
    seen.lanesMax = Math.max(seen.lanesMax, dom.lanes); seen.workingMax = Math.max(seen.workingMax, dom.working)
    if (!shots.lanes && dom.lanes >= 1) { shots.lanes = true; await r.shot('03-docked-lanes-agents', { pane: true }) }
    if (!shots.map && (dom.working >= 2 || dom.lanes >= 2)) await fullScreenPart('with two agents working')
    // the snapshot and the agent records (a python decode of the log) every 10 s
    if (Date.now() - readAt >= 10000) {
      readAt = Date.now()
      const snap = await r.snapshot(-1, sid).catch(() => null)
      const full = snap?.body?.full ?? null
      if (full) {
        seen.snapshots++
        const f = runFacts(full, agentRecords(r, sid)); seen.facts = f
        seen.maxLive = Math.max(seen.maxLive, f.live, dom.working); seen.maxSubagents = Math.max(seen.maxSubagents, f.subagents); seen.tasksMax = Math.max(seen.tasksMax, f.tasks)
        if (!shots.gates && f.tasks >= 1) { shots.gates = true; await r.shot('03b-tasks-and-gates', { pane: true }) }
        if (!shots.map && f.live >= 2) await fullScreenPart('with two agents live')
        if (seen.passedAt === null && implementationPassed(f)) {
          seen.passedAt = Date.now()
          if (!shots.passed) { shots.passed = true; await r.shot('05-implementation-passed', { pane: true }); await probeNow(r, 'at the passed implementation gate', { since: t0 }); await jumpProbe(r, 'at-the-passed-gate', 6000) }
        }
      }
    }
    if (s.present && s.now?.kind === 'done') { seen.doneAt = Date.now(); break }
    await sleep(2000)
  }
  if (!seen.blocked.length) r.check(BLOCK, true, '', { on: 'model' })
  else r.note(`${seen.blocked.length} blocking card(s) during the watch: ${seen.blocked.slice(0, 4).join(' | ')}`)
  r.save('run-facts.json', seen)
  const mins = t => (t === null ? null : Math.round((t - t0) / 6000) / 10)

  // ---- design approval by click (Light: an open plan question, requests/A23.md item 9)
  if (seen.approvals > 0) {
    r.check('design approval card appears', true, seen.approvalCard ?? '', { on: 'product' })
    r.check('approval closes from the pane', seen.approvalClosed === true, `${seen.approvals} approval card(s) clicked`, { on: 'product' })
    r.check('approval leaves a transcript card', /approved from the pane/iu.test(await transcript(r)), 'looked for "approved from the pane"', { on: 'product' })
  } else {
    r.pending('design approval by click', 'OPEN BLOCKER for the F.2 L1 row: under Light (A.8b: no sign-off anywhere) no design approval card came, and requests/A23.md item 9 (does Light keep that card?) has no decision; this is not a pass', { on: 'product' })
  }
  // ---- the run itself
  const f = seen.facts
  if (seen.snapshots === 0) r.pending('the live snapshot answered during the run', 'GET /api/aidlc/snapshot never gave a full body', { on: 'product' })
  else r.check('live snapshot: the plan became tasks', seen.tasksMax >= 1, `${seen.tasksMax} task(s) at most in ${seen.snapshots} snapshot reads`, { on: 'model' })
  r.check('at least two subagents worked (agent records of the session log, the orchestrator left out)', seen.maxSubagents >= 2, `${seen.maxSubagents} role agent(s) tagged, at most ${seen.maxLive} live at once${f?.activityAgents != null ? `; health.activity.agents ${f.activityAgents}` : ''}`, { on: 'model' })
  r.check('agents shown in the docked lanes while they worked', seen.lanesMax >= 1, `${seen.lanesMax} agent row(s) at most under the task lanes, "${seen.workingMax} agents working" at most${seen.maxLive === 0 ? ' (no agent was ever live)' : ''}`, { on: seen.maxLive === 0 ? 'model' : 'product' })
  if (!shots.map) await fullScreenPart('at the end (two agents were never live at once)')
  r.check('at least two agents on the full-screen map', seen.mapMax >= 2, `${seen.mapMax} agent node(s) at most; at most ${seen.maxLive} live at once in the snapshot`, { on: seen.maxLive < 2 ? 'model' : 'product' })
  r.check('an implementation gate passed (snapshot: a task whose implementation gate passed, or the Done card with tasks under Complete)', seen.passedAt !== null,
    seen.passedAt !== null ? `after ${mins(seen.passedAt)} min; check implementation=${f?.checkImplementation ?? '-'}, ${f?.impPassedTasks ?? 0} task(s) with the gate passed` : `not within ${WATCH_MIN} min; last: ${JSON.stringify(f)}`, { on: 'model' })
  r.check('snapshot: at least one task with implementation gate pass', (f?.impPassedTasks ?? 0) >= 1, `${f?.impPassedTasks ?? 0} of ${f?.tasks ?? 0} tasks`, { on: 'model' })
  // ---- the Done pane, with the tasks under Complete
  if (seen.doneAt !== null) {
    await nowWhole(r, 'done')
    const done = await paneState(r.page)
    await r.shot('06-done-pane', { pane: true })
    r.check('the Done pane lists the finished tasks under Complete', /\bComplete\b/u.test(done.text) && (f?.complete ?? 0) >= 1, `${f?.complete ?? 0} of ${f?.tasks ?? 0} tasks complete; pane: ${done.text.slice(0, 160)}`, { on: 'product' })
    // requests/A11.md item 20: Done only after the plan moved to plans/done and the orchestrator's first turn ended
    const doneDir = join(ws, 'aidlc', 'plans', 'done')
    const planDone = existsSync(doneDir) && readdirSync(doneDir).length > 0
    const ends = r.records('turn/end', r.logPath(sid))
    const turnEnded = Array.isArray(ends) ? ends.some(x => (x.time ?? 0) >= t0 && (x.time ?? 0) <= seen.doneAt) : null
    if (turnEnded === null) r.pending('the Done card came only after the plan moved to plans/done and the first turn ended', 'the root log could not be read (sessionlog.py)', { on: 'script' })
    else r.check('the Done card came only after the plan moved to plans/done and the first turn ended', planDone && turnEnded, `plans/done: ${planDone ? readdirSync(doneDir).join(', ') : 'empty or missing'}; a root turn ended before Done: ${turnEnded}`, { on: 'product' })
    await probeNow(r, 'done', { since: t0 })
  } else {
    await r.shot('06-end-of-watch', { pane: true })
    r.pending('the Done pane lists the finished tasks under Complete', `the run did not reach the Done card within ${WATCH_MIN} min (L1_MINUTES); the F.2 row itself needs the passed implementation gate, checked above`, { on: 'model' })
  }
  // ---- requests/A12.md item 8: a task closes through the host's own commits, never through shell git
  if (seen.passedAt !== null) {
    const log = spawnSync('git', ['-C', ws, 'log', '--format=%s'], { encoding: 'utf8', timeout: 30000, windowsHide: true })
    const tc = taskCommits(log.status === 0 ? log.stdout.split('\n').map(x => x.trim()).filter(Boolean) : null)
    if (tc.ok === null) r.pending('a closed task carries the host commits "Task N: start work", a work commit and "Task N: close out"', `${tc.detail}: ${(log.stderr || log.error?.message || '').trim().slice(0, 120)}`, { on: 'env' })
    else r.check('a closed task carries the host commits "Task N: start work", a work commit and "Task N: close out"', tc.ok, tc.detail, { on: 'product' })
  }
  const calls = await r.toolCalls({ since: t0, sid }).catch(() => null)
  if (calls === null) r.pending('the model ran no shell git add, commit, init or checkout (the host commits)', 'the root log could not be read (sessionlog.py)', { on: 'script' })
  else { const g = shellGitCalls(calls); r.check('the model ran no shell git add, commit, init or checkout (the host commits)', g.length === 0, g.slice(0, 3).map(c => `${c.name}: ${c.args.slice(0, 100)}`).join(' ; '), { on: 'model' }) }
}
