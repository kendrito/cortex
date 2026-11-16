// L17 (MASTER-PLAN F.2, A.3 failure handling): fork an AIDLC session mid-run and reopen the original; then turn the
// plugin off in settings while the fork runs. The fork starts with AIDLC state replayed and no second driver on the
// original's goal; the running session keeps its guards until its run ends; the pane shows off for new sessions only.
// "No second driver": the goal's continuation rounds are user/message records with source { kind: 'goal', goalId,
// round } (@cortex/goal GoalMessageSource); one driver admits each round of a goal once, in order, so the original's
// log after the fork must show strictly increasing rounds per goal (goalRoundsVerdict). "Keeps its guards": the host
// governs a session while `active && (enabled || run open)` (host/activation.ts isGoverned), read from
// GET /api/aidlc/state for the original (enabled false, active true) and for a new session (active false).
import { newSession, openPane, paneState, selectSession, sessionId, sleep, until, visible } from '../lib/app.mjs'
import { approveUntil, earlyEnd, needPaneClient, openWorkspaceSession, prompt, setAidlcSetting, setUp, showPane } from './common.mjs'

export const meta = {
  id: 'L17', title: 'Fork and resume, plugin off mid-run',
  proves: 'fork replays AIDLC state with no second driver; running session keeps its guards; off only for new sessions',
  needs: ['A10', 'A11', 'A20'], minutes: 35,
  server: {},
}
/** How long the original may take to admit a goal round after the fork (its current round may be long). */
const ROUND_WAIT_MS = 6 * 60000

/**
 * The goal rounds of one session log admitted at or after `since` (epoch ms): `users` are its user/message records.
 * ok when every goal's rounds are strictly increasing in log order (one driver), fail on a repeated or lower round
 * (two drivers admitting the same goal), pending when the log is unreadable or no round was admitted. Pure.
 * @returns {{ verdict: 'ok'|'fail'|'pending', detail: string, rounds: number }}
 */
export function goalRoundsVerdict(users, since) {
  if (!Array.isArray(users)) return { verdict: 'pending', detail: 'the session log could not be read', rounds: 0 }
  const rounds = users
    .filter(u => (u?.time ?? 0) >= since && u.data?.source?.kind === 'goal' && Number.isFinite(Number(u.data.source.round)))
    .map(u => ({ goal: String(u.data.source.goalId ?? ''), round: Number(u.data.source.round), time: u.time }))
    .sort((a, b) => a.time - b.time)
  if (rounds.length === 0) return { verdict: 'pending', detail: 'not exercised: no goal round was admitted after the fork', rounds: 0 }
  const last = new Map(); const bad = []
  for (const x of rounds) {
    const prev = last.get(x.goal)
    if (prev !== undefined && !(x.round > prev)) bad.push(`round ${x.round} after round ${prev}`)
    last.set(x.goal, x.round)
  }
  const seen = [...last].map(([g, n]) => `${g.slice(0, 12)}: last round ${n}`).join('; ')
  return bad.length
    ? { verdict: 'fail', detail: `a goal round admitted twice or out of order (${bad.slice(0, 4).join(', ')}); ${seen}`, rounds: rounds.length }
    : { verdict: 'ok', detail: `${rounds.length} round(s), each goal strictly increasing (${seen})`, rounds: rounds.length }
}

/** Forks the foreground session from its sidebar row menu (as apps/web/tests/message-actions.e2e.ts does). */
async function forkCurrent(page) {
  const row = page.locator('[role="treeitem"][aria-selected="true"]').first()
  const box = await row.boundingBox(); if (!box) throw new Error('no selected session row')
  const btn = row.locator('button[aria-label^="Session actions for "]').first()
  await row.hover({ position: { x: box.width - 16, y: box.height / 2 } })
  await until(() => btn.isVisible(), { timeout: 4000, every: 100 })
  const b = await btn.boundingBox(); if (!b) throw new Error('the session row action has no layout box')
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2)
  await page.getByRole('menuitem', { name: 'Fork session' }).click()
}
const goalBar = async page => { const g = visible(page, '[data-goal-bar]'); return (await g.count()) ? (await g.innerText()).replace(/\s+/gu, ' ') : '' }

export async function run(r) {
  if (!(await needPaneClient(r))) return
  const ws = await openWorkspaceSession(r, 'l17-lib')
  await prompt(r, 'Build a tiny Node.js library (no dependencies) with a slug helper and a duration parser, each with node:test tests. Plan two tasks with requirements and a short design, then carry them out.', { timeout: 300000 })
  await showPane(r)
  // a new workspace: the setup card is expected; setUp reads the SETTLED screen and stops the run on anything else
  if (!(await setUp(r))) return
  // Light asks for no design approval (A.8b); one that comes anyway is clicked on the way (not what L17 proves)
  // a run that finished, paused or asked a question has no agent left to catch mid-run: the wait ends at once
  // (pending "not exercised") instead of running its 45 minutes
  const early = earlyEnd()
  const { state: working } = await approveUntil(r, 'mid-run: an agent is working', s => /working/iu.test(s.now?.text ?? ''), { on: 'model', timeout: 2700000, stopWhen: s => { const why = early(s); return why ? `the fork needs a run in flight: ${why}` : null } })
  if (!working) return
  const original = await sessionId(r.page)
  const originalGoal = await goalBar(r.page)

  // ---- fork mid-run
  const forkT = Date.now()
  await forkCurrent(r.page)
  const forkId = await until(async () => { const s = await sessionId(r.page); return s && s !== original ? s : null }, { timeout: 15000, every: 250 })
  if (!r.check('the fork is a new session in the foreground', !!forkId, { original, fork: forkId }, { on: 'product' })) return
  await openPane(r.page)
  const fork = await until(async () => { const s = await paneState(r.page); return s.present && s.session === forkId && s.screen === 'pane' ? s : null }, { timeout: 30000, every: 500 })
  r.check('the fork starts with AIDLC state replayed (its pane shows the run)', !!fork, fork ? '' : `last: ${JSON.stringify(await paneState(r.page)).slice(0, 200)}`, { on: 'product' })
  const forkRuns = r.records('plugin:aidlc/run', r.logPath(forkId))
  const replayed = `the fork log holds the original's run records (replayed)`
  if (forkRuns === null) r.pending(replayed, 'the fork session log could not be read', { on: 'script' })
  else r.check(replayed, forkRuns.some(x => (x.time ?? 0) < forkT), `${forkRuns.length} plugin:aidlc/run records`, { on: 'product' })
  await r.shot('01-fork-pane', { pane: true })
  r.note(`fork goal bar: "${await goalBar(r.page)}"; original: "${originalGoal}"`)

  // ---- back to the original: its own run, one driver
  r.check('the original comes back to the foreground', await selectSession(r.page, original), original, { on: 'product' })
  await showPane(r)
  const orig = await paneState(r.page)
  r.check('the original still has its own run', orig.session === original && orig.screen === 'pane', `screen ${orig.screen}`, { on: 'product' })

  // ---- plugin off while the runs are open
  const off = await setAidlcSetting(r, 'enabled', false)
  if (!r.check('the plugin is turned off on the Plugins page (switch, "Saved.")', off, off ? '' : 'switch missing, not editable or not saved', { on: 'product' })) return
  try {
    await showPane(r)
    const kept = await paneState(r.page)
    r.check('the running session keeps AIDLC until its run ends (pane)', kept.session === original && kept.screen === 'pane', `screen ${kept.screen}`, { on: 'product' })
    const h = await r.health(original)
    r.check('the running session keeps its guards (state: enabled false, active true, run open)', !!h && h.enabled === false && h.active === true && !!h.run,
      h ? { enabled: h.enabled, active: h.active, run: h.run?.state ?? null } : 'GET /api/aidlc/state unreadable', { on: 'product' })
    await newSession(r.page, { workspace: ws })
    await openPane(r.page).catch(() => null)
    const freshId = await sessionId(r.page)
    const fresh = await paneState(r.page)
    r.check('a new session shows AIDLC off', !fresh.present || fresh.screen === 'off', `screen ${fresh.screen}`, { on: 'product' })
    const hf = freshId ? await r.health(freshId) : null
    if (hf) r.check('a new session is not governed (state: active false)', hf.active === false, { enabled: hf.enabled, active: hf.active }, { on: 'product' })
    else r.note('state of the new session not read (no session id or no answer); the pane check above stands')
    await r.shot('02-new-session-off', fresh.present ? { pane: true } : {})

    // ---- no second driver on the original's goal: its rounds after the fork, read once it admitted one (or the wait ended)
    const path = r.logPath(original)
    let v = goalRoundsVerdict(r.records('user/message', path), forkT)
    const t0 = Date.now()
    while (v.verdict === 'pending' && v.detail.startsWith('not exercised') && Date.now() - t0 < ROUND_WAIT_MS) {
      await sleep(15000)
      v = goalRoundsVerdict(r.records('user/message', path), forkT)
    }
    const name = `no second driver on the original's goal (rounds admitted once, in order, after the fork)`
    if (v.verdict === 'pending') r.pending(name, v.detail, { on: 'script' })
    else r.check(name, v.verdict === 'ok', v.detail, { on: 'product' })
    const fv = goalRoundsVerdict(r.records('user/message', r.logPath(forkId)), forkT)
    r.note(`fork goal rounds after the fork: ${fv.detail}`)
  } finally {
    await setAidlcSetting(r, 'enabled', true)
  }
}
