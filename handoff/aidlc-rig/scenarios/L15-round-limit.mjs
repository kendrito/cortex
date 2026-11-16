// L15 (MASTER-PLAN F.2, A.3 step 2): maxRounds set to 6 on a plan that needs more. The run pauses with the "Round
// limit reached" card, nothing loops, "Raise the limit and resume" continues it (a person's click only).
import { paneState, sessionId, sleep } from '../lib/app.mjs'
import { approveUntil, click, earlyEnd, needPaneClient, openWorkspaceSession, prompt, setUp, showPane, waitPane } from './common.mjs'

export const meta = {
  id: 'L15', title: 'Round limit',
  proves: 'the run pauses with the Round limit card, nothing loops, Raise the limit and resume continues it',
  needs: ['A10', 'A11', 'A20'], minutes: 30, maxMinutes: 45,
  server: { aidlc: { maxRounds: 6 } },
}
/** The Now card of the cap (maxRounds 6). */
export const LIMIT_CARD = /Round limit reached \(6 rounds\)/u
/** The longest the wait for the card takes (under meta.maxMinutes, which also covers the 2 min window and the raise). */
export const LIMIT_WAIT_MS = 30 * 60000
const PLAN = 'Build a small Node.js toolkit (no dependencies) with five parts, each with node:test tests: slug, money, duration, csv and table helpers. Plan five tasks with requirements and a short design, then carry them out one by one.'
const usage = (r, sid) => { const pc = sid ? r.projcache(sid) : null; return pc?.tokenUsage ?? pc?.projections?.tokenUsage ?? null }

export async function run(r) {
  if (!(await needPaneClient(r))) return
  await openWorkspaceSession(r, 'l15-toolkit')
  await prompt(r, PLAN, { timeout: 300000 })
  await showPane(r)
  // a new workspace: the setup card is expected; setUp reads the SETTLED screen and stops the run on anything else
  if (!(await setUp(r))) return
  // Light asks for no design approval (A.8b); one that comes anyway is clicked on the way (not what L15 proves)
  // the card cannot come once the run finished, paused for another reason or asked a question: the wait then ends
  // (pending "not exercised", never a pass) instead of running to its timeout
  const isLimit = s => s.now?.kind === 'paused' && LIMIT_CARD.test(s.now.text ?? '')
  const early = earlyEnd({ awaited: isLimit })
  const { state: lim, stopped } = await approveUntil(r, 'Round limit reached card', isLimit, { on: 'model', timeout: LIMIT_WAIT_MS, every: 10000, stopWhen: s => { const why = early(s); return why ? `the run ended before round 6: ${why}` : null } })
  await r.shot(stopped ? '01-no-round-limit' : '01-round-limit', { pane: true })
  if (!lim) return
  r.check('the card offers "Raise the limit and resume" and "Show task"', lim.now.buttons.includes('Raise the limit and resume') && lim.now.buttons.includes('Show task'), lim.now.buttons, { on: 'product' })
  // nothing loops at the cap: no root model request over 2 min (session log; pending, never ok, when unreadable)
  const sid = await sessionId(r.page)
  const w0 = Date.now(); const u0 = usage(r, sid); await sleep(120000); const u1 = usage(r, sid)
  await r.checkNoRootTokens('nothing loops at the cap (no root model request for 2 min)', { from: w0, to: Date.now(), sid, usageBefore: u0, usageAfter: u1 })
  r.check('still paused after 2 min (no silent raise)', (await paneState(r.page)).now?.kind === 'paused', '', { on: 'product' })
  await click(r, 'Raise the limit and resume')
  await waitPane(r, 'the run continues after the raise', s => s.now?.kind !== 'paused', { on: 'product', timeout: 300000, every: 3000 })
  await r.shot('02-resumed', { pane: true })
}
