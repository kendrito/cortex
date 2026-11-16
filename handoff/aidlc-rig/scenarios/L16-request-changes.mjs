// L16 (MASTER-PLAN F.2, A.5 item 7): request-changes loop. At the design approval of a small run, "Request changes"
// with a note, then approve the revised design. The note reaches the orchestrator as the person's message, the design
// is revised, a new approval with a fresh nonce appears, and every decision leaves its three traces (host/loop/actions.ts
// "Three traces a person sees"): the transcript card, the kit's review record and a run record in the session log.
// Light asks for no design approval (A.8b), so the repo is set up with a person's design sign-off on the setup card
// (common.mjs setUpWithDesignSignoff; requests/A23.md item 9).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { sessionId, sleep, waitIdle } from '../lib/app.mjs'
import { PANE } from '../lib/probes.mjs'
import { click, needPaneClient, nowIs, openWorkspaceSession, prompt, setUpWithDesignSignoff, showPane, transcript, waitPane } from './common.mjs'
import { personMessage } from './L09-fullscreen-chat.mjs'

export const meta = {
  id: 'L16', title: 'Request changes, then approve the revision',
  proves: `the note reaches the orchestrator as the person's message, design revised, new approval with a fresh nonce, three traces each time`,
  needs: ['A10', 'A11', 'A20'], minutes: 30,
  server: {},
}
const NOTE = 'Please store the data in a single JSON file instead of SQLite, and keep the CLI to two commands.'
/** Clock slack between the rig and the kit's file write (same machine; file times are coarse on some disks). */
const SLACK_MS = 2000

/** The open design approval of a snapshot body, or null. */
const designApproval = body => (body?.full?.approvals ?? []).find(a => a.kind === 'design') ?? null

/** The run record note the approve route writes (host/loop/ports.ts approvalTraceNote). */
export const traceNote = (task, changes) => `Design for Task ${task} ${changes ? 'sent back with changes' : 'approved'} from the pane`
/** The transcript card summary the approve route writes (host/loop/actions.ts). */
export const cardSummary = changes => (changes ? 'Changes requested' : 'Approved from the pane')

/**
 * The three traces of one design decision taken at `since` (epoch ms) on task `task` (`changes`: Request changes, else
 * Approve design). `users`: the root log's user/message records; `runs`: its plugin:aidlc/run records; `review`: the
 * kit record file `{ text, mtime }` or null. Pure.
 * @returns {{ card: boolean|null, record: boolean, run: boolean|null, detail: object }} (null: that log was unreadable)
 */
export function decisionTraces({ users, runs, review, since, task, changes }) {
  const after = x => (x?.time ?? 0) >= since - SLACK_MS
  const card = Array.isArray(users)
    ? users.some(u => after(u) && u.data?.source?.kind === 'aidlc' && u.data.source.form === 'notice' && u.data.source.summary === cardSummary(changes))
    : null
  const run = Array.isArray(runs) ? runs.some(x => after(x) && x.data?.note === traceNote(task, changes)) : null
  const verdict = changes ? 'REQUEST_CHANGES' : 'APPROVE'
  const record = !!review && review.mtime >= since - SLACK_MS && new RegExp(`## Verdict:\\s*\\n\\s*${verdict}\\b`, 'u').test(review.text)
  return { card, record, run, detail: { verdict, reviewWritten: review ? new Date(review.mtime).toISOString() : null } }
}

/**
 * Markdown files of the workspace (task files and design documents) changed after `t` (epoch ms), outside the kit's
 * review records, prompt logs, node_modules and .git: the kit's own bookkeeping cannot pass for a revised design.
 */
export function changedSince(ws, t) {
  const out = []
  const walk = d => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      if (e.isDirectory()) { if (!/^(node_modules|\.git|reviews|prompt[-_]?logs?|prompts)$/iu.test(e.name)) walk(p) }
      else if (/\.md$/iu.test(e.name) && statSync(p).mtimeMs > t) out.push(relative(ws, p).replace(/\\/gu, '/'))
    }
  }
  if (existsSync(ws)) walk(ws)
  return out
}

/** The answer of the pane's POST /api/aidlc/<route> (watched from before the click), or null within 2 minutes. */
const answered = (r, route) => r.page.waitForResponse(x => x.request().method() === 'POST' && new RegExp(`/api/aidlc/${route}(\\?|$)`, 'u').test(x.url()), { timeout: 120000 }).catch(() => null)
/** Records that the action route answered 2xx (the kit record and the card are written before it answers). */
async function routeAnswered(r, route, pending) {
  const res = await pending
  r.check(`POST /api/aidlc/${route} answered 2xx`, !!res && res.status() >= 200 && res.status() < 300, res ? `status ${res.status()}` : 'no answer within 2 min', { on: 'product' })
}

/** Records the three trace checks of one decision. */
function traces(r, label, ws, { sid, since, task, changes }) {
  const path = r.logPath(sid)
  const users = r.records('user/message', path)
  const runs = r.records('plugin:aidlc/run', path)
  const file = join(ws, 'aidlc', 'reviews', `review-${task}-design.md`)
  const review = existsSync(file) ? { text: readFileSync(file, 'utf8').replace(/\r\n/gu, '\n'), mtime: statSync(file).mtimeMs } : null
  const t = decisionTraces({ users, runs, review, since, task, changes })
  const card = `${label}: trace 1, the transcript card "${cardSummary(changes)}"`
  if (t.card === null) r.pending(card, 'session log not readable', { on: 'script' })
  else r.check(card, t.card, '', { on: 'product' })
  r.check(`${label}: trace 2, the kit record aidlc/reviews/review-${task}-design.md says ${t.detail.verdict}`, t.record, t.detail, { on: 'product' })
  const run = `${label}: trace 3, the run record "${traceNote(task, changes)}"`
  if (t.run === null) r.pending(run, 'session log not readable', { on: 'script' })
  else r.check(run, t.run, '', { on: 'product' })
}

export async function run(r) {
  if (!(await needPaneClient(r))) return
  const ws = await openWorkspaceSession(r, 'l16-notes')
  await prompt(r, 'Build a tiny note-taking CLI in Node.js that stores notes in SQLite, with add, list, search and delete commands and tests. Plan it properly with requirements and a short design.', { timeout: 300000 })
  await showPane(r)
  // a new workspace: the setup card, set up with a person's design sign-off; the run stops on anything else
  if (!(await setUpWithDesignSignoff(r, ws))) return
  const sid = await sessionId(r.page)
  const a1 = await waitPane(r, 'first design approval', nowIs('approval'), { on: 'model', timeout: 1500000, every: 5000 })
  if (!a1) return
  await r.shot('01-first-approval', { pane: true })
  const first = designApproval((await r.snapshot(-1, sid)).body)
  if (!r.check('the approval is a design approval naming its task', !!first && Number.isInteger(first.task), first ? `task ${first.task}` : 'no design approval in the snapshot', { on: 'product' })) return

  // ---- Request changes with a note
  await click(r, 'Request changes')
  const pane = r.page.locator(PANE).first()
  await pane.getByRole('textbox', { name: 'Note for the planner' }).first().fill(NOTE)
  const tc = Date.now()
  const sentNote = answered(r, 'request-changes')
  await pane.getByRole('button', { name: 'Send to the planner', exact: true }).first().click()
  await routeAnswered(r, 'request-changes', sentNote)
  await sleep(2000)   // the log is flushed in frames
  traces(r, 'request changes', ws, { sid, since: tc, task: first.task, changes: true })
  const msg = personMessage(r.records('user/message', r.logPath(sid)), NOTE, tc - SLACK_MS)
  const reached = `the note reaches the orchestrator as the person's message (user/message, source user)`
  if (msg === null) r.pending(reached, 'session log not readable', { on: 'script' })
  else r.check(reached, !!msg, msg ? '' : 'no user message with the note in the root log', { on: 'product' })
  r.check('the note is in the transcript', (await transcript(r)).includes(NOTE), '', { on: 'product' })

  // ---- the revised design comes back with a fresh nonce. The host may show the "revised" card as soon as the note is
  // taken (cards.ts designCard, memory.revised), so the wait also needs the planner's revision on disk before approving.
  const a2 = await waitPane(r, 'a revised design comes back for approval (card "revised", design files changed)',
    s => s.now?.kind === 'approval' && /revised design/iu.test(s.now.text) && changedSince(ws, tc).length > 0, { on: 'model', timeout: 1500000, every: 5000 })
  const revised = changedSince(ws, tc)
  r.check('the design was revised after the note (task or design files changed)', revised.length > 0, revised.slice(0, 8).join(', ') || 'no file changed', { on: 'model' })
  if (!a2) return
  // the planner's turn ends at the gate (goal blocked for the approval): approve only once it has finished writing
  const idle = await waitIdle(r.page, { timeout: 600000, settle: 5000 })
  r.note(`the main turn was idle ${idle < 0 ? 'NOT within 10 min (approving anyway)' : `after ${idle.toFixed(0)} s`} before the second approval`)
  const second = designApproval((await r.snapshot(-1, sid)).body)
  r.check('the new approval carries a fresh nonce', !!second && !!first.nonce && !!second.nonce && second.nonce !== first.nonce, 'nonces compared, not printed', { on: 'product' })
  await r.shot('02-revised-approval', { pane: true })

  // ---- approve the revision
  const ta = Date.now()
  const sentApproval = answered(r, 'approve')
  await click(r, 'Approve design')
  await routeAnswered(r, 'approve', sentApproval)
  await waitPane(r, 'the approval closes', s => s.now?.kind !== 'approval', { on: 'product', timeout: 60000, every: 1000 })
  await sleep(3000)
  traces(r, 'approve', ws, { sid, since: ta, task: second?.task ?? first.task, changes: false })
  await r.shot('03-after-approval', { pane: true })
}
