// L3 (MASTER-PLAN F.2, A.3 step 8): restart mid-run. Stop the server while a task runs and start it again: first
// with autoResume on (the run continues by itself), then with autoResume off (Paused with Resume, no goal call until
// the click). Snapshot rebuilt, interrupted children shown as ended, station seats the same.
//
// "During a task": the snapshot has tasks and a role agent is open in the session log's plugin:aidlc/agent records
// (common.mjs runningAgents; the snapshot route has no team block, L3-aw1), and the plan has settled (past Planning,
// the same task count on three polls) so the station seats compared after the restart belong to the same plan. The Now card of a working run reads "Intake <clock> Intake Nothing needed from you."
// and never holds the word "working", so a wait on that word could not match (L3-av1) and nothing was restarted
// mid-task. The plan has no small-change word: "tiny" scores -40 in the detector and the session then never
// auto-starts (L3-av1: score 0.40, pane "off").
// A.3 step 8, the session row: when the host cannot open sessions at start (state route `openAtStart.kind`
// "unavailable"), the run continues only once its session is opened and its row shows the paused dot until then;
// when the host opens them itself the row shows the run state. Before each restart a blank session is put in the
// foreground, so after the restart the run's session is still unopened: its row dot is read and pictured there,
// before the row is clicked.
import { backToSession, composer, paneState, sessionId, sleep, until, SEL } from '../lib/app.mjs'
import { PANE } from '../lib/probes.mjs'
import { activityAt } from './L09-fullscreen-chat.mjs'
import { agentRecords, click, clickInPoll, earlyEnd, endedAfter, needPaneClient, openWorkspaceSession, probeNow, promptNoWait, rejectToolApproval, runningAgents, setUp, showPane, waitPane } from './common.mjs'

/**
 * Page function: the orchestrator row and the mini chat carets of the foreground pane (requests/A20.md item 36).
 * Argument: [pane root selector, orchestrator row selector, caret selector].
 */
export function orchRowFn([pane, row, caret]) {
  const root = document.querySelector(pane); const el = root?.querySelector(row)
  const orb = el?.querySelector('[class*="aidlc-orb"]')
  return { present: !!el, aria: el?.getAttribute('aria-label') ?? null, ring: orb ? [...orb.classList].find(c => /^aidlc-s-/u.test(c)) ?? null : null, carets: root ? root.querySelectorAll(caret).length : 0 }
}
/**
 * After an interrupted root turn with no new round the orchestrator reads "Paused" with the idle (paused) ring and
 * the mini chat draws no caret (FINAL-DESIGN 4.4, 5.10). `root`: the root status folded from its turn records
 * (activityAt). Any other root status is not this case: `judged` false. Pure.
 */
export function orchPausedVerdict(o, root) {
  if (root !== 'interrupted') return { judged: false, ok: false, detail: `the root turn is ${root ?? 'unreadable'}, not interrupted: not this case` }
  const bad = [
    ...(o?.present ? [] : ['no orchestrator row in the pane']),
    ...(o?.present && o.aria !== 'Orchestrator, paused: Paused' ? [`the row reads "${o.aria}"`] : []),
    ...(o?.present && o.ring !== 'aidlc-s-paused' ? [`its ring is ${o.ring ?? 'missing'}`] : []),
    ...((o?.carets ?? 0) > 0 ? [`${o.carets} live caret(s) in the mini chat`] : []),
  ]
  return { judged: true, ok: bad.length === 0, detail: bad.length ? bad.join('; ') : 'Orchestrator, paused: Paused; paused ring; no caret' }
}

export const meta = {
  id: 'L3', title: 'Restart mid-run, auto-resume on and off',
  proves: 'Paused or auto-resume as configured, snapshot rebuilt, interrupted children shown as ended, run continues, seats recomputed the same, the session row dot before the session is opened',
  needs: ['A10', 'A11', 'A12', 'A20'], minutes: 45, maxMinutes: 70,
  server: {},
}

// no "tiny", "small fix", "quick" or "just": those words mark a small change and keep the session from auto-starting
export const PLAN = 'Build a Node.js library (no dependencies) with three functions: slugify, a word counter and a duration formatter, each with node:test tests. Plan it as three tasks with requirements and a short design, then carry it out.'

/** Station boxes on the foreground full-screen map (task and module stations, not agents). */
const stations = r => r.page.evaluate(([root, sel]) => [...(document.querySelector(root)?.querySelectorAll(sel) ?? [])].map(e => { const b = e.getBoundingClientRect(); return `${e.dataset.key ?? e.dataset.aidlcId ?? e.textContent.trim().slice(0, 30)}@${Math.round(b.left)},${Math.round(b.top)}` }).sort(), [PANE, r.probes.T('#r-nodes .n-st, #r-nodes .n-task, #r-nodes .n-mod')])

/**
 * Station seats before and after a restart (pure): every station of the plan before the restart keeps its place
 * after it. Stations the run added after the restart are listed, not failed (the plan was settled when `before` was
 * taken, so they come from the run going on). @returns {{ ok, detail }}
 */
export function seatsVerdict(before, after) {
  const pos = list => new Map(list.map(x => { const i = x.lastIndexOf('@'); return [x.slice(0, i), x.slice(i + 1)] }))
  const b = pos(before ?? []), a = pos(after ?? [])
  if (!b.size) return { ok: false, detail: 'no station on the map before the restart' }
  const moved = [...b].filter(([k, v]) => a.get(k) !== v).map(([k, v]) => `${k} ${v} -> ${a.get(k) ?? 'gone'}`)
  const added = [...a.keys()].filter(k => !b.has(k))
  return { ok: moved.length === 0, detail: `${b.size} station(s) before${moved.length ? `, moved: ${moved.join(', ')}` : ', all in the same place'}${added.length ? `; added after the restart: ${added.join(', ')}` : ''}` }
}

/** The phases after Planning: a plan whose run is in one of them is settled (its task list is written). */
const PAST_PLANNING = new Set(['implementation', 'validation', 'integration', 'deployment', 'audit'])
/** How many polls in a row the task count must stay the same before the plan counts as settled. */
const STABLE_POLLS = 3
/** How long the wait goes on for a settled plan once an agent runs mid-task (then it restarts with what it has). */
const SETTLE_MAX_MS = 300000

/** After a restart: the same session in the foreground (selected by its row), its pane in full screen (retried: a slow start is not the end). */
async function reopen(r, sid) {
  r.check(`session ${sid} back in the foreground after the restart`, await backToSession(r.page, sid), '', { on: 'product' })
  const shown = await until(async () => { try { await showPane(r, { full: true }); return true } catch { return null } }, { timeout: 90000, every: 3000 })
  if (!shown) r.note('the pane could not be reopened within 90 s of the restart')
}

/**
 * The run's session row dot as the sidebar draws it (client chrome.tsx AidlcRowDot: `[data-aidlc-run]` named by its
 * word), without clicking the row; collapsed workspace groups are opened to find it.
 * @returns {{ row: boolean, state: string|null, word: string|null }}
 */
async function rowDot(r, sid) {
  const row = r.page.locator(SEL.sessionRow(sid)).first()
  await until(async () => {
    if (await row.isVisible().catch(() => false)) return true
    const closed = r.page.locator(`${SEL.workspaceGroup}[aria-expanded="false"]`)
    if (await closed.count()) await closed.first().click().catch(() => {})
    return null
  }, { timeout: 15000, every: 400 })
  if (!(await row.isVisible().catch(() => false))) return { row: false, state: null, word: null }
  const dot = row.locator('[data-aidlc-run]').first()
  if (!(await dot.count())) return { row: true, state: null, word: null }
  return { row: true, state: await dot.getAttribute('data-aidlc-run'), word: await dot.getAttribute('aria-label') }
}

/**
 * The session row before the session is opened (A.3 step 8). `expect`: 'paused' (autoResume off, or the host cannot
 * open sessions at start) or 'any' (the host opened the session itself: the dot shows the run state).
 */
async function checkRowDot(r, label, sid, { autoResume }) {
  const fg = await sessionId(r.page)
  const dot = await rowDot(r, sid)
  const h = await r.health(sid)
  const open = h?.openAtStart?.kind ?? null
  if (dot.row) await r.shot(`row-${label.replace(/\s+/gu, '-')}`, { selector: SEL.sessionRow(sid) }).catch(() => {})
  r.note(`${label}: session row dot ${dot.state ?? 'none'} (${dot.word ?? '-'}); host openAtStart=${open ?? 'unreadable'}; foreground session ${fg === sid ? 'is the run (the app restored it)' : 'is another one'}`)
  const name = `${label}: the session row shows the run state before the session is opened (A.3 step 8)`
  if (!dot.row) { r.check(name, false, 'the session row is not in the sidebar', { on: 'script' }); return }
  if (fg === sid) { r.pending(name, `the app put the run session in the foreground by itself, so "before it is opened" could not be observed; dot ${dot.state ?? 'none'}`, { on: 'script' }); return }
  const mustPause = !autoResume || open === 'unavailable'
  if (mustPause) r.check(name, dot.state === 'paused', `dot ${dot.state ?? 'none'} (${dot.word ?? '-'}); expected paused (${!autoResume ? 'autoResume off' : 'the host cannot open sessions at start'})`, { on: 'product' })
  else r.check(name, dot.state !== null, `dot ${dot.state ?? 'none'} (${dot.word ?? '-'}); the host opens sessions at start (openAtStart=${open ?? 'unreadable'})`, { on: 'product' })
}

/**
 * The agents that were running before the restart must show as ended afterwards: their history segment (same agent,
 * same start) is closed in the snapshot body the pane draws its lanes from (team history), and no running agent
 * node in the pane carries their id.
 */
async function checkEnded(r, label, before, sid) {
  if (!before.length) { r.check(`${label}: interrupted children shown as ended`, false, 'not exercised: no agent was running before the restart', { on: 'model' }); return }
  await until(async () => { const s = await r.snapshot(-1, sid); return s.status === 200 && s.body?.full ? s : null }, { timeout: 120000, every: 2000 })
  // the end records come from the session log (the host ends the interrupted children at the resume)
  let res = endedAfter(agentRecords(r, sid), before)
  await until(async () => { res = endedAfter(agentRecords(r, sid), before); return res.every(x => x.ended) ? true : null }, { timeout: 90000, every: 3000 })
  const stillRunning = await r.page.evaluate(([root, sel, ids]) => [...(document.querySelector(root)?.querySelectorAll(sel) ?? [])]
    .map(e => e.dataset.key ?? e.dataset.agent ?? e.dataset.aidlcId ?? '').filter(k => ids.some(id => k.includes(id))), [PANE, r.probes.T('#r-nodes .n-ag.s-running, #r-scroll .agents > .s-running'), before.map(b => b.agentId)])
  r.save(`ended-${label}.json`, { before, after: res, stillRunningInPane: stillRunning, source: 'plugin:aidlc/agent records of the session log' })
  r.check(`${label}: interrupted children shown as ended (agent records of the session log)`, res.every(x => x.ended), res.map(x => `${x.display || x.agentId}: ${x.found ? x.outcome : 'segment missing'}`).join(', '), { on: 'product' })
  // the pane's agent nodes are keyed by the pane, not always by agent id: a hit is a FAIL, no hit is only a note
  if (stillRunning.length) r.check(`${label}: no interrupted child drawn as running in the pane`, false, stillRunning.join(', '), { on: 'product' })
  else r.note(`${label}: no running agent node in the pane carries an interrupted agent's id`)
}

/**
 * Waits until the run is in the middle of a task: the snapshot has tasks and a role agent is open in the session
 * log's agent records, and the plan has settled (the run past Planning and the same task count on STABLE_POLLS polls
 * in a row; L3-aw1 run 4 took the seats with 1 task while the planner still wrote the plan, then compared 2 or 3).
 * Once an agent runs mid-task the wait for a settled plan is bounded by SETTLE_MAX_MS; then it returns what it has
 * (`settled` false). Polled every 2 s; design approval cards that come on the way are clicked (Light asks for none,
 * A.8b), and a tool permission request in the chat is rejected (never granted). `timeout` is only the upper bound:
 * a small run reached Done in about 3 minutes. Once no agent runs and the run is done, or stayed paused or on a
 * question for a minute (common.mjs earlyEnd), no task can be caught any more: the wait ends at once with what it
 * has and says why in `ended`.
 * @returns {{ running: object[], body: object, approvals: number, settled: boolean, last, ended?: string }}
 */
async function untilMidTask(r, sid, { timeout }) {
  let approvals = 0; let last = null; let best = null; let firstAt = 0; let counts = []
  const early = earlyEnd()
  const hit = await until(async () => {
    await rejectToolApproval(r)
    const snap = await r.snapshot(-1, sid).catch(() => null)
    const body = snap?.body ?? null
    const running = runningAgents(agentRecords(r, sid))
    const tasks = body?.full?.tasks?.length ?? 0
    counts = [...counts, tasks].slice(-STABLE_POLLS)
    last = { tasks, running: running.length, now: body?.full?.now?.kind ?? null, phase: body?.full?.run?.phase ?? null }
    if (tasks > 0 && running.length > 0) {
      const settled = PAST_PLANNING.has(last.phase) && counts.length === STABLE_POLLS && counts.every(n => n === tasks)
      best = { running, body, approvals, settled, last }
      firstAt ||= Date.now()
      if (settled || Date.now() - firstAt >= SETTLE_MAX_MS) return best
    }
    const over = running.length === 0 ? early({ now: body?.full?.now ? { kind: last.now, text: body.full.now.title ?? '' } : null }) : early(null)
    if (over) return best ? { ...best, ended: over } : { running: [], body, approvals, settled: false, last, ended: over }
    if (last.now === 'approval') {
      const s = await paneState(r.page)
      if (s.present && s.now?.kind === 'approval' && (s.now.buttons ?? []).includes('Approve design')) {
        // a refusal of the host (three in a row) ends the poll and the scenario: common.mjs click
        const stop = await clickInPoll(r, 'Approve design')
        if (stop) return stop
        approvals++
      }
    }
    return null
  }, { timeout, every: 2000 })
  if (hit?.productStop === true) throw hit
  return hit ?? best ?? { running: [], body: null, approvals, settled: false, last }
}

/** Puts a blank session in the foreground, so the run's session is an unopened one after the restart. */
async function stepAside(r) {
  // "New session" is not reachable while the pane is full screen (L3-aw1 run 2): leave full screen first
  const ex = r.page.getByRole('button', { name: 'Exit fullscreen', exact: true }).first()
  if (await ex.isVisible().catch(() => false)) { await ex.click(); await sleep(600) }
  await r.page.getByRole('button', { name: 'New session', exact: true }).first().click()
  await composer(r.page).waitFor({ timeout: 15000 })
  await sleep(500)
}

/**
 * After a restart the app asks for the changes summary of the run's session before that session is opened again,
 * and the host answers 404 (an upstream ui-deliverables call, not AIDLC): expected between the restart and the
 * reopening, for this session only. The rig's own state and snapshot probes of the unopened session are exempted
 * where they are made (ScenarioRun.ownProbe).
 */
function expectUnopened(r, sid, from) {
  const id = sid.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  r.exemptConsole(new RegExp(`^GET \\S*/api/changes\\.summary\\?sessionId=${id}`, 'u'), { from, to: Date.now() + 5000, why: 'the app changes summary of the run session before it was reopened after the restart' })
}

export async function run(r) {
  if (!(await needPaneClient(r))) return
  await openWorkspaceSession(r, 'l3-lib')
  // sent without waiting for the turn: the setup card comes while the model works, and the restart must hit a task
  await promptNoWait(r, PLAN)
  const shown = await until(async () => { try { await showPane(r); return true } catch { return null } }, { timeout: 120000, every: 2000 })
  if (!shown) r.note('the pane could not be opened within 2 min of the request')
  // a new workspace: the setup card is expected (auto-start, then the card); wait for it as L1 does, then setUp
  // reads the SETTLED screen and stops the run on anything else
  await waitPane(r, 'auto-start shows the setup card', s => s.screen === 'notSetUp', { on: 'product', timeout: 120000 })
  if (!(await setUp(r))) return
  await showPane(r, { full: true })
  const sid = await sessionId(r.page)

  // ---- a task is running (snapshot: tasks exist and an agent segment is open)
  const mid1 = await untilMidTask(r, sid, { timeout: 2700000 })
  r.check('the run is in the middle of a task (snapshot tasks and a running role agent in the session log)', mid1.running.length > 0, mid1.running.length ? `${mid1.running.map(a => a.display || a.agentId).join(', ')}; design approvals clicked on the way: ${mid1.approvals}` : `${mid1.ended ? `no task could be caught mid-run: ${mid1.ended}` : 'not within 45 min'}; last: ${JSON.stringify(mid1.last)}`, { on: 'model' })
  if (!mid1.running.length) return
  if (!mid1.settled) r.note(`the plan had not settled ${SETTLE_MAX_MS / 60000} min after the first agent ran mid-task (last: ${JSON.stringify(mid1.last)}): restarting with it; stations added later are listed, not failed`)
  const seats0 = await stations(r)
  const snap0 = await r.snapshot(-1, sid)
  await r.shot('01-before-restart')

  // ---- restart 1: autoResume on (default)
  await stepAside(r)
  // the agents open just before the stop are the ones the restart interrupts
  const now0 = runningAgents(agentRecords(r, sid))
  const running0 = now0.length ? now0 : mid1.running
  r.note(`running before restart 1: ${running0.map(a => a.display || a.agentId).join(', ') || 'none'}`)
  const tR1 = Date.now()
  await r.restartServer()
  await checkRowDot(r, 'restart 1', sid, { autoResume: true })
  await reopen(r, sid)
  expectUnopened(r, sid, tR1)
  const snap1 = await until(async () => { const s = await r.snapshot(-1, sid); return s.status === 200 && s.body?.full ? s : null }, { timeout: 120000, every: 2000 })
  r.check('snapshot rebuilt after restart (new epoch, full body)', !!snap1 && snap1.body.epoch !== snap0.body?.epoch, { before: snap0.body?.epoch, after: snap1?.body?.epoch }, { on: 'product' })
  await checkEnded(r, 'restart 1', running0, sid)
  await waitPane(r, 'auto-resume: the run continues by itself', s => s.now?.kind === 'working' || s.now?.kind === 'done', { on: 'product', timeout: 600000, every: 5000 })
  await r.shot('02-after-restart-autoresume')
  const seats1 = await stations(r)
  const sv = seatsVerdict(seats0, seats1)
  r.save('seats.json', { before: seats0, after: seats1, settled: mid1.settled })
  r.check('station seats the same after restart', sv.ok, sv.detail, { on: 'product' })

  // ---- restart 2: autoResume off, again during a task
  const mid2 = await untilMidTask(r, sid, { timeout: 900000 })
  if (!mid2.running.length) r.note(`restart 2: ${mid2.ended ? `no agent was running and ${mid2.ended}` : 'no agent was running within 15 min of the first restart'} (last: ${JSON.stringify(mid2.last)}); restarting anyway`)
  await stepAside(r)
  const now2 = runningAgents(agentRecords(r, sid))
  const running2 = now2.length ? now2 : mid2.running
  r.note(`running before restart 2: ${running2.map(a => a.display || a.agentId).join(', ') || 'none'}`)
  const tR2 = Date.now()
  await r.restartServer({ aidlc: { autoResume: false } })
  await checkRowDot(r, 'restart 2', sid, { autoResume: false })
  await reopen(r, sid)
  expectUnopened(r, sid, tR2)
  const paused = await waitPane(r, 'autoResume off: Paused with Resume', s => s.now?.kind === 'paused' && s.now.buttons.includes('Resume'), { on: 'product', timeout: 180000, every: 3000 })
  await r.shot('03-after-restart-paused')
  // requests/A20.md item 36, second half: the server stop cut the root turn and autoResume is off, so no round follows
  const ORCH = 'after an interrupted root turn the orchestrator reads "Paused" with the paused ring and the mini chat has no caret'
  const rootTurns = r.records('turn/', r.logPath(sid))
  const ov = orchPausedVerdict(await r.page.evaluate(orchRowFn, [PANE, r.probes.T('#lane-orch'), r.probes.T('.caret')]).catch(() => null), activityAt(rootTurns))
  if (ov.judged) r.check(ORCH, ov.ok, ov.detail, { on: 'product' })
  else r.pending(ORCH, ov.detail, { on: 'script' })
  await checkEnded(r, 'restart 2', running2, sid)
  await rejectToolApproval(r)
  const w0 = Date.now(); await sleep(60000)
  r.check('still paused after 60 s (no resume without the click)', (await paneState(r.page)).now?.kind === 'paused', '', { on: 'product' })
  await r.checkNoRootTokens('no round runs before the click (no root model request in 60 s)', { from: w0, to: Date.now(), sid })
  if (paused) { await click(r, 'Resume'); await waitPane(r, 'Resume continues the run', s => s.now?.kind !== 'paused', { on: 'product', timeout: 300000, every: 3000 }) }
  await probeNow(r, 'after the restarts', { full: true })
}
