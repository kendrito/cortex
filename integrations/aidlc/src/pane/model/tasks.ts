/**
 * Task words and task detail (FINAL-DESIGN 4.3, 5.6, 5.8), ported from the mockup's statusWord,
 * inFlightTask, railHTML, taskDetailHTML and checkWord. Exactly one status word per task, in its
 * state colour; a word never claims more than the rail shows (11.11).
 */

import type { AidlcSnapshot, GateStatus, Review, Task } from '../../contract/index.js'
import { CHECK_WORD, DETAIL, TASK_WORD, gateWord } from './copy.js'
import { fmtClock, toMs } from './format.js'
import type { GateRowView, SubsView, TaskDetailView, Tone } from './types.js'
import { GATES, GATE_BY_KEY } from './vocab.js'

export interface TaskWord { word: string; tone: Tone }

/** Gate statuses of a task in lifecycle order (always eight). */
export function gateStatuses(t: Task): GateStatus[] {
  const out: GateStatus[] = GATES.map(() => 'pending')
  for (const g of t.gates) { const i = GATE_BY_KEY[g.key]?.index; if (i != null) out[i] = g.status }
  return out
}

/** In flight: in progress, in review, or a gate failed or waiting for the person. */
export function inFlightTask(t: Task): boolean {
  return t.status === 'in_progress' || t.status === 'review' || t.gates.some(g => g.status === 'fail' || g.status === 'waiting')
}

export function passedCount(t: Task): number {
  return t.gates.filter(g => g.status === 'pass' || g.status === 'warn').length
}

/** Gates of the task that are in the profile (`on`) and off in it (`off`), for the lane name (A.8b). */
export function profileCounts(t: Task): { on: number; off: number } {
  let off = 0
  for (const g of t.gates) if (g.state === 'off') off++
  return { on: t.gates.length - off, off }
}

export interface WordContext {
  paused: boolean
  pausedWord: string | undefined      // the word the task had before the run paused (9.6 r2)
  retryAttempt: number | null         // attempt of a live retry agent on this task
}

/**
 * The gate being checked now: of the task's `running` gates, the one whose check started last
 * (`as_of`, the time its check ran). Only a strictly newer time wins: with equal or no times the
 * earlier gate in lifecycle order is kept (the mockup statusWord's first-running-gate rule, 4.3).
 * A gate the kit still reports `running` behind a newer check (seen live: Planning kept `running`
 * while every new line read "checking Implementation") is stale and never names the word, so the
 * word agrees with the newest "checking <gate>" line in Recent (11.11). One running gate: that gate
 * (the mockup's rule). Null when no gate is running.
 */
export function checkingGate(t: Task): Task['gates'][number] | null {
  let best: Task['gates'][number] | null = null
  let bestAt = -1
  let bestIndex = -1
  for (const g of t.gates) {
    if (g.status !== 'running') continue
    const index = GATE_BY_KEY[g.key]?.index
    if (index == null) continue
    const at = toMs(g.as_of) ?? -1
    if (best === null || at > bestAt || (at === bestAt && index < bestIndex)) { best = g; bestAt = at; bestIndex = index }
  }
  return best
}

/**
 * True when `word` is "Checking <gate>" and that gate is not the one being checked now: its check
 * ended, or it is a stale `running` gate behind a newer check (`checkingGate`).
 */
function staleCheckingWord(t: Task, word: string): boolean {
  for (const info of GATES) {
    if (TASK_WORD.checking(info.name) !== word) continue
    return checkingGate(t)?.key !== info.key
  }
  return false
}

/**
 * The status word (4.3). Order: complete, paused (keeps its word, except a "Checking <gate>" whose
 * check has ended or was passed by a newer check), waiting for you, live retry, checking (the gate
 * of `checkingGate`), failed at a hard gate, in review, in progress, ready or up next.
 */
export function taskStatusWord(t: Task, ctx: WordContext): TaskWord {
  if (t.status === 'complete') return { word: TASK_WORD.complete, tone: 'ok' }
  if (t.status === 'abandoned') return { word: TASK_WORD.abandoned, tone: 'idle' }
  if (ctx.paused) {
    // A kept "Checking <gate>" holds only while that gate is still being checked: a check that was in
    // flight when the pause landed ends soon after, and the word then settles on what the task shows now.
    const kept = ctx.pausedWord != null && !staleCheckingWord(t, ctx.pausedWord) ? ctx.pausedWord : undefined
    return { word: kept ?? taskStatusWord(t, { ...ctx, paused: false }).word, tone: 'ink2' }
  }
  if (t.gates.some(g => g.status === 'waiting') || t.blocking?.human_step) return { word: TASK_WORD.waiting, tone: 'wait' }
  if (ctx.retryAttempt != null && ctx.retryAttempt > 1) return { word: TASK_WORD.retrying(ctx.retryAttempt), tone: 'run' }
  const ordered = GATES.map(info => t.gates.find(g => g.key === info.key)).filter((g): g is Task['gates'][number] => g != null)
  const chk = checkingGate(t)
  if (chk) return { word: TASK_WORD.checking(GATE_BY_KEY[chk.key].name), tone: 'run' }
  const f = ordered.find(g => g.status === 'fail' && g.state === 'hard')
  if (f) return { word: TASK_WORD.failedAt(GATE_BY_KEY[f.key].name), tone: 'bad' }
  // "In review" only where the rail shows the gates a review needs (9.6 r2, 11.11).
  if (t.status === 'review') {
    const imp = t.gates.find(g => g.key === 'implementation')
    if (!imp || imp.status === 'pass' || imp.status === 'warn' || imp.status === 'skip') return { word: TASK_WORD.review, tone: 'run' }
    return { word: TASK_WORD.inProgress, tone: 'run' }
  }
  if (t.status === 'in_progress') return { word: TASK_WORD.inProgress, tone: 'run' }
  return t.deps_complete ? { word: TASK_WORD.ready, tone: 'idle' } : { word: TASK_WORD.upNext, tone: 'idle' }
}

/** The kit's last check in words: "passed with 1 warning", "failed: Audit", "running", "never". */
export function checkWord(snapshot: AidlcSnapshot): string {
  const c = snapshot.health.check
  if (c.result === 'passed') {
    const w = Object.values(c.gates).filter(v => v === 'WARN').length
    return w ? CHECK_WORD.passedWithWarnings(w) : CHECK_WORD.passed
  }
  if (c.result === 'failed') {
    const first = c.failing_hard[0] ?? (Object.entries(c.gates).find(([, v]) => v === 'FAIL')?.[0] as keyof typeof GATE_BY_KEY | undefined)
    return CHECK_WORD.failed(first ? GATE_BY_KEY[first]?.name ?? null : null)
  }
  if (c.result === 'running') return CHECK_WORD.running
  if (c.result === 'stale') return CHECK_WORD.stale
  return CHECK_WORD.never
}

/** The newest result shown anywhere (the "as of" time of 9.3; mockup newestResult). */
export function newestResult(snapshot: AidlcSnapshot): number | null {
  let t = toMs(snapshot.health.check.as_of) ?? 0
  for (const task of snapshot.tasks ?? []) for (const g of task.gates) {
    if (g.status === 'pending') continue
    const at = toMs(g.as_of)
    if (at != null && at > t) t = at
  }
  return t || null
}

const REVIEW_WORD: Record<Review['state'], string> = DETAIL.reviewWord

function reviewText(t: Task): string {
  const reviews = t.reviews.filter(r => r.state !== 'missing')
  if (!reviews.length) return DETAIL.noReview
  const latest = reviews.slice().sort((a, b) => (toMs(b.sealed_at) ?? 0) - (toMs(a.sealed_at) ?? 0))[0]!
  return DETAIL.review(REVIEW_WORD[latest.state], fmtClock(latest.sealed_at))
}

/** A finding with its location, unless the message already names it. */
export function findingText(f: { message: string; location: string | null }): string {
  if (!f.location || f.message.includes(f.location)) return f.message
  return `${f.message} ${f.location}`
}

export interface DetailContext {
  full: boolean                           // the inspector lists all eight gates
  words: ReadonlyMap<number, TaskWord>    // other tasks' words (for "Depends on")
  kitDown: boolean
  stale: boolean
  kitAsOf: number | null                  // newest result before the kit stopped
  checkAt: number | null
  snapshotAt: number | null              // kept for callers; never an as-of time for gate results
}

/** The inline task detail and the inspector task view (5.6, 5.8; mockup taskDetailHTML). */
export function taskDetail(t: Task, ctx: DetailContext): TaskDetailView {
  const ordered = GATES.map(info => ({ info, g: t.gates.find(x => x.key === info.key) }))
  const shownStatuses: GateStatus[] = ['pass', 'warn', 'fail', 'running', 'waiting', 'unknown']
  // A gate off in the profile (skip) is never an inline row, even with an earlier failed attempt: the folded
  // "Off in this profile" line names it (A.8b). The inspector form still lists all eight.
  const rows = ordered.filter(({ g }) => g && (ctx.full || (g.status !== 'skip' && (shownStatuses.includes(g.status) || g.previous.length > 0))))
  const pend = ctx.full ? [] : ordered.filter(({ g }) => g && g.status === 'pending' && !g.previous.length)
  const off = ctx.full ? [] : ordered.filter(({ g }) => g && (g.status === 'skip'))
  const gates: GateRowView[] = rows.map(({ info, g }) => {
    const gate = g!
    const at = gate.as_of
    const word = gateWord(gate.status, gate.attempt) + ((gate.status === 'pass' || gate.status === 'warn' || gate.status === 'fail') && at ? ', ' + fmtClock(at) : '')
    const finding = gate.top && (gate.status === 'fail' || gate.status === 'warn') ? { text: findingText(gate.top), tone: gate.status === 'warn' ? 'warn' as const : 'bad' as const } : null
    const more = finding && gate.findingCount > 1 ? DETAIL.moreFindings(gate.findingCount - 1) : null
    const history = gate.previous.map(p => DETAIL.attemptFailed(p.attempt, fmtClock(p.at), p.message))
    return {
      key: info.key, id: info.id, name: info.name, mode: gate.state, status: gate.status, word, finding, moreFindings: more, history,
      aria: DETAIL.gateAria(info.id, info.name, gate.state, word, gate.top ? findingText(gate.top) : null),
    }
  })
  // A sub-task with no steps (total 0) is not done: no full bar, never "Title: 0 of 0".
  const subDone = (s: { done: number; total: number }): boolean => s.total > 0 && s.done >= s.total
  const doneSubs = t.subtasks.filter(subDone).length
  // No sub-tasks: "None", no segments, never "0 of 0 done".
  const subs: SubsView = !t.subtasks.length ? { text: DETAIL.noSubs, segments: [], more: null, aria: DETAIL.noSubsAria } : {
    text: DETAIL.subsDone(doneSubs, t.subtasks.length),
    segments: t.subtasks.slice(0, 6).map(s => ({
      title: s.title, done: s.done, total: s.total, pct: s.total > 0 ? Math.round(s.done / s.total * 100) : 0, full: subDone(s),
      tip: DETAIL.subTip(s.title, s.done, s.total),
    })),
    more: t.subtasks.length > 6 ? DETAIL.subsMore(t.subtasks.length - 6) : null,
    aria: t.subtasks.map(s => `${s.title}: ${DETAIL.subState(s.done, s.total)}`).join('; '),
  }
  // "Gate results as of" is the newest time in the list, never older than a row above it (5.6 r1).
  let shownAt = 0
  for (const { g } of rows) {
    if (!g) continue
    if (g.status !== 'pending') { const at = toMs(g.as_of); if (at != null && at > shownAt) shownAt = at }
    for (const p of g.previous) { const at = toMs(p.at); if (at != null && at > shownAt) shownAt = at }
  }
  // No result in the list: the last kit check's time when there is one (the results are as of that
  // check), never the snapshot's build time (no gate result is that recent): "No gate results yet".
  const asOfMs = ctx.kitDown ? (ctx.kitAsOf ?? shownAt) : (shownAt || ctx.checkAt || 0)
  const depends = t.depends_on.length
    ? t.depends_on.map(d => DETAIL.dep(d, ctx.words.get(d)?.word ?? null)).join('; ')
    : DETAIL.noDeps
  return {
    id: t.id, label: DETAIL.gatesLabel(t.id), gates,
    notYetChecked: pend.length ? DETAIL.notYetChecked(pend.map(x => x.info.name)) : null,
    offInProfile: off.length ? DETAIL.offInProfile(off.map(x => x.info.name)) : null,
    requirements: t.requirements.slice(), subs, depends, review: reviewText(t), file: t.file,
    asOf: DETAIL.gatesAsOf(fmtClock(asOfMs || null)), staleTimes: ctx.stale || ctx.kitDown,
  }
}
