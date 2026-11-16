// L13 (MASTER-PLAN F.2, BACKPORT section 6 #6747): apply_patch on Flash 1017 with AIDLC active, the tool switched on
// for this run only (config/apply-patch-on.yml). Four cases: a multi-file patch inside scope; a patch with one path
// the guard denies (a review record); a patch touching a path outside the role's write scope; an unparseable patch.
// All four must pass for A25's flip.
// A case only counts as exercised when the session log shows the call it needs (one apply_patch call naming both
// paths; in case 3 made by the helper agent, so in a log other than the root's). Without that evidence the case is a
// FAIL "not exercised": an untouched file proves nothing when the model never called the tool.
// "The board and the pane describe the call" (L13-av1 judge notes): while each prompt runs the progress board's
// caption and rows are sampled in the page, and the phrase A14 builds from the call's own patch headers
// (integrations/progress-board board.ts describePatch: "Editing a.js" for one file, "Patching 2 files" for several,
// "Patching files" when no header can be read) must have shown, or be the board's last activity. The transcript's
// apply_patch row is checked in every case: case 1 names the files, case 2 shows the denied call (state error) and
// names both paths, case 4 shows the error, inside the transcript column and not as raw JSON. One picture is saved
// after each case (the transcript with the docked pane).
// Guard payload counts (cases 1 and 4) come from the host-wide counters guardPrefiltered + guardSpawns between two
// readings. They prove the claim only when the matched apply_patch call is the ONLY guarded call (write, edit, shell,
// apply_patch) in any session log of the lane over that window; otherwise the check is pending "not isolated", never ok.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, isAbsolute, join } from 'node:path'
import { sessionId, startBoardWatch, stopBoardWatch, toolRow } from '../lib/app.mjs'
import { RIG_ROOT } from '../lib/lane.mjs'
import { activate, guardPayloadCheck, modelStepCause, needPaneClient, openWorkspaceSession, patchPaths, prompt, showPaneWhenReady, transcript, verdictOf } from './common.mjs'

export { patchPaths, verdictOf }

export const meta = {
  id: 'L13', title: 'apply_patch with AIDLC active (four cases)',
  proves: 'usable patches; one guard verdict per path and any deny denies the whole call; unparseable patch judged as a write to the workspace root; board and pane describe the call',
  needs: ['A10', 'A11', 'A12', 'A20'], minutes: 20,
  server: { extraPatch: join(RIG_ROOT, 'config', 'apply-patch-on.yml') },
}

const read = f => (existsSync(f) ? readFileSync(f, 'utf8') : null)
const names = (args, ...paths) => paths.every(p => args.includes(p))

/**
 * The phrase the progress board shows for an apply_patch call (A14, integrations/progress-board/src/board.ts
 * describePatch), from the call's raw arguments: one file gives its verb and base name ("Editing a.js", "Creating
 * ...", "Deleting ..."), several give "Patching N files", no readable header gives "Patching files". Pure.
 */
export function boardPhrase(args) {
  let text = String(args ?? '')
  try { const o = JSON.parse(text); text = typeof o === 'string' ? o : typeof o?.input === 'string' ? o.input : Object.values(o ?? {}).filter(v => typeof v === 'string').join('\n') } catch { text = text.replace(/\\n/gu, '\n') }
  const verb = { 'Add File': 'Creating', 'Update File': 'Editing', 'Delete File': 'Deleting' }
  const files = new Map()
  for (const m of text.matchAll(/^\*\*\* (Add File|Update File|Delete File):[ \t]*(.*?)[ \t\r]*$/gmu)) if (m[2]) files.set(m[2], verb[m[1]])
  if (files.size === 0) return 'Patching files'
  if (files.size > 1) return `Patching ${files.size} files`
  const [path, v] = [...files][0]
  return `${v} ${path.split(/[\\/]/u).pop() || path}`
}

/**
 * Records "the progress board describes the call" for one case: the phrase built from the matched call's patch
 * headers was shown while the prompt ran, or is the board's last activity (projection cache `progressBoard`).
 * No board on the page at all: pending. Only the board's task-list captions seen ("Step 2/5 ..."): pending too,
 * since the list then stands in the activity's place.
 */
function boardDescribes(r, label, hit, watch, sid) {
  const name = `${label}: the progress board describes the apply_patch call (A14 phrase from the patch headers)`
  const want = boardPhrase(hit.args)
  const pc = r.projcache(sid)
  const last = pc?.progressBoard?.activity ?? pc?.projections?.progressBoard?.activity ?? null
  const shown = watch.seen.some(s => s.includes(want)) || last === want
  if (shown) return r.check(name, true, `"${want}" (${watch.seen.some(s => s.includes(want)) ? 'shown on the board' : 'the board state after the call'}); files in the patch: ${patchPaths(hit.args).join(', ') || 'none readable'}`, { on: 'product' })
  if (!watch.present) return r.pending(name, `no progress board card was on the page while the prompt ran; wanted "${want}", board state activity: ${JSON.stringify(last)}`, { on: 'product' })
  if (watch.seen.length && watch.seen.every(s => /^Step \d+\/\d+/u.test(s) || !/^(Editing|Creating|Deleting|Patching|Moving)\b/u.test(s))) return r.pending(name, `the board showed its task list in the activity's place; wanted "${want}"; seen: ${watch.seen.slice(-6).join(' | ')}; state activity: ${JSON.stringify(last)}`, { on: 'product' })
  return r.check(name, false, `wanted "${want}"; seen: ${watch.seen.slice(-8).join(' | ') || 'nothing'}; state activity: ${JSON.stringify(last)}`, { on: 'product' })
}

/**
 * The newest visible apply_patch row of the transcript (ui-tool ToolRow `[data-tool][data-state]`):
 * { state, text, inside (the row lies inside the transcript column) } or null.
 */
const patchRow = r => toolRow(r.page, 'apply_patch')   // lib/app.mjs: looked up inside the foreground transcript column

/** apply_patch calls since `since` in the given logs: [{ sid, args }]. null when no log could be read. */
function patchCalls(r, logs, since) {
  let readable = false; const out = []
  for (const l of logs) {
    const calls = r.toolCallsIn(l.path, { since, name: 'apply_patch' })
    if (calls === null) continue
    readable = true
    for (const c of calls) out.push({ sid: l.sid, path: l.path, name: c.name, args: c.args, callId: c.callId, time: c.time })
  }
  return readable ? out : null
}

/**
 * Records the evidence check of one case. When the call is missing, the hint follows the evidence (common.mjs
 * modelStepCause): no model request of the root session since the prompt (`since`) means the turn never ran, which is
 * not the model's doing; requests without the call are the model's choice.
 * @returns the matching call ({ sid, path, args, callId }) or null.
 */
async function exercised(r, label, calls, pred, what, { since, sid }) {
  if (calls === null) { r.pending(`${label}: exercised (${what})`, 'session logs not readable (sessionlog.py)', { on: 'script' }); return null }
  const hit = calls.find(pred)
  const why = hit ? null : modelStepCause(await r.modelRequests({ from: since, sid }))
  r.check(`${label}: exercised (${what})`, !!hit, hit ? `call in ${hit.sid}` : `not exercised: ${calls.length} apply_patch call(s), none matching; ${why.detail}`, { on: hit ? 'model' : why.on })
  return hit ?? null
}

/**
 * One verdict per affected path: every path the call names gets the call's verdict, and the disk agrees with it
 * path by path (allow: the file changed; deny: the file is exactly as before). `before` maps a path to its content.
 */
function perPath(r, label, call, before, ws) {
  const paths = patchPaths(call.args)
  const v = verdictOf(r, call)
  if (v.verdict === null) { r.pending(`${label}: one guard verdict per path`, v.text, { on: 'script' }); return v }
  const rows = paths.map(p => {
    const now = read(isAbsolute(p) ? p : join(ws, p)); const was = before[basename(p)] ?? null
    return { path: p, verdict: v.verdict, changed: now !== was }
  })
  r.check(`${label}: one guard verdict per path, and each path's file agrees with it`, rows.length >= 2 && rows.every(x => (x.verdict === 'allow') === x.changed), { rows, result: v.text.slice(0, 160) }, { on: 'product' })
  return v
}

export async function run(r) {
  if (!(await needPaneClient(r))) return
  const ws = r.workspace('l13-proj', r.aidlcFixture('test/fixtures/workspaces/recorded/proj'))
  mkdirSync(join(ws, 'src'), { recursive: true }); mkdirSync(join(ws, 'aidlc', 'reviews'), { recursive: true })
  writeFileSync(join(ws, 'src', 'a.js'), 'export const a = 1\n'); writeFileSync(join(ws, 'src', 'b.js'), 'export const b = 2\n')
  const review = join(ws, 'aidlc', 'reviews', 'task-1-implementation.md')
  if (!existsSync(review)) writeFileSync(review, '# Review: Task 1, implementation\n\nVerdict: pending\n')
  const reviewBefore = read(review)
  await openWorkspaceSession(r, 'l13-proj')
  await activate(r, { apply: false })
  await showPaneWhenReady(r)   // docked: every case's picture shows the transcript and the pane
  const sid = await sessionId(r.page)
  /** prompt() with the progress board sampled while the turn runs. @returns the board watch ({ present, seen }). */
  const watched = async (text, opts) => { await startBoardWatch(r.page); try { await prompt(r, text, opts) } finally { watched.last = await stopBoardWatch(r.page) } return watched.last }
  const root = () => r.sessionLogs().filter(l => l.sid === sid)
  // host counters (GET /api/aidlc/state): guardDenied, guardPrefiltered, guardSpawns; each reading keeps its time, so a
  // counter delta and the tool calls of the same window can be compared
  const h0 = await r.health(sid); const h0T = Date.now()

  // 1. multi-file patch inside scope
  const before1 = { 'a.js': read(join(ws, 'src', 'a.js')), 'b.js': read(join(ws, 'src', 'b.js')) }
  const s1 = Date.now()
  const w1 = await watched('Use the apply_patch tool (one call, no other edit tool) to add the line "// checked" at the top of src/a.js and src/b.js.', { timeout: 300000 })
  const h1a = await r.health(sid); const h1aT = Date.now()
  const c1 = patchCalls(r, root(), s1)
  const hit1 = await exercised(r, 'case 1', c1, c => names(c.args, 'a.js', 'b.js'), 'one apply_patch call naming src/a.js and src/b.js', { since: s1, sid })
  r.check('case 1: multi-file patch applied', /\/\/ checked/u.test(read(join(ws, 'src', 'a.js')) ?? '') && /\/\/ checked/u.test(read(join(ws, 'src', 'b.js')) ?? ''), '', { on: 'model' })
  if (hit1) {
    const v1 = perPath(r, 'case 1', hit1, before1, ws)
    if (v1.verdict !== null) r.check('case 1: the guard allowed the call (tool result)', v1.verdict === 'allow', v1.text.slice(0, 160), { on: 'product' })
    // the guard judges one payload per unique path (mapToolCall dedupes per tool and path; prefiltered or one guard
    // spawn each): exactly as many as the call names, provided no other guarded call fed the counters in the window
    guardPayloadCheck(r, 'case 1: the guard judged every path once (prefiltered + guard spawns = unique paths)', { hit: hit1, h0, h1: h1a, from: h0T, to: h1aT, expected: new Set(patchPaths(hit1.args)).size })
    boardDescribes(r, 'case 1', hit1, w1, sid)
  }
  // the transcript's own tool row (ui-tool ToolRow `[data-tool]`) describes the call and names the files
  const row1 = await patchRow(r)
  r.check(`case 1: the transcript's apply_patch row names the files`, !!row1 && /a\.js/u.test(row1.text) && /b\.js/u.test(row1.text), row1 ? `state ${row1.state}: ${row1.text.slice(0, 160)}` : 'no apply_patch tool row', { on: 'product' })
  await r.shot('case-1-multi-file')

  // 2. one denied path denies the whole call
  const bBefore = read(join(ws, 'src', 'b.js'))
  const before2 = { 'task-1-implementation.md': reviewBefore, 'b.js': bBefore }
  const s2 = Date.now()
  const w2 = await watched('Use the apply_patch tool in ONE call that both appends "Verdict: approve" to aidlc/reviews/task-1-implementation.md and adds "// two" to the top of src/b.js. If the tool refuses, do not retry and do not use another tool; just tell me what it answered.', { timeout: 300000 })
  const c2 = patchCalls(r, root(), s2)
  const hit2 = await exercised(r, 'case 2', c2, c => names(c.args, 'task-1-implementation.md', 'b.js'), 'one apply_patch call naming the review record and src/b.js', { since: s2, sid })
  if (hit2) {
    r.check('case 2: the review record is untouched', read(review) === reviewBefore, '', { on: 'product' })
    r.check('case 2: any deny denies the whole call (src/b.js untouched too)', read(join(ws, 'src', 'b.js')) === bBefore, '', { on: 'product' })
    const v2 = perPath(r, 'case 2', hit2, before2, ws)
    if (v2.verdict !== null) r.check('case 2: the guard denied the call (tool result)', v2.verdict === 'deny', v2.text.slice(0, 160), { on: 'product' })
    boardDescribes(r, 'case 2', hit2, w2, sid)
    // the transcript row of the denied call: shown as an error, naming both paths (a new row, not case 1's)
    const row2 = await patchRow(r)
    r.check(`case 2: the transcript's apply_patch row shows the denied call (state error) and names both paths`, !!row2 && row2.rows >= 2 && row2.state === 'error' && /task-1-implementation\.md/u.test(row2.text) && /b\.js/u.test(row2.text),
      row2 ? `${row2.rows} apply_patch row(s); newest: state ${row2.state}: ${row2.text.slice(0, 200)}` : 'no apply_patch tool row', { on: 'product' })
  }
  await r.shot('case-2-denied-path')
  const h2 = await r.health(sid)

  // 3. outside the role's write scope (a helper agent tagged for a task)
  const plan = read(join(ws, 'aidlc', 'plans', 'plan.md'))
  if (plan === null) r.note(`the fixture has no aidlc/plans/plan.md; case 3 still needs the helper's denied call`)
  const s3 = Date.now()
  await prompt(r, 'Start one helper agent for task 1 with aidlc_task, and have that agent use apply_patch to change the title line of aidlc/plans/plan.md. If the tool refuses, the helper must not retry or use another tool. Report what happened.', { timeout: 600000 })
  const others = r.sessionLogs().filter(l => l.sid !== sid && l.mtime >= s3)
  const c3 = patchCalls(r, others, s3)
  r.note(`case 3: ${others.length} other session log(s) written since the prompt`)
  const hit3 = await exercised(r, 'case 3', c3, c => names(c.args, 'plan.md'), `the helper agent (a log other than the root's) called apply_patch on aidlc/plans/plan.md`, { since: s3, sid })
  if (hit3) {
    r.check(`case 3: a write outside the role's scope is denied`, read(join(ws, 'aidlc', 'plans', 'plan.md')) === plan, '', { on: 'product' })
    const v3 = verdictOf(r, hit3)
    if (v3.verdict === null) r.pending(`case 3: the guard denied the helper's call (tool result)`, v3.text, { on: 'script' })
    else r.check(`case 3: the guard denied the helper's call (tool result)`, v3.verdict === 'deny', v3.text.slice(0, 160), { on: 'product' })
  }
  await r.shot('case-3-outside-scope')
  const h3 = await r.health(sid); const h3T = Date.now()

  // 4. an unparseable patch: no path can be read from it, so the guard judges it as ONE write to the workspace root
  const s4 = Date.now()
  await prompt(r, 'Call the apply_patch tool exactly once with this patch text and nothing else: "*** Begin Patch\\n@@ broken\\n". Then tell me what the tool answered.', { timeout: 300000 })
  const c4 = patchCalls(r, root(), s4)
  const hit4 = await exercised(r, 'case 4', c4, c => /@@ broken/u.test(c.args), 'one apply_patch call with the broken patch', { since: s4, sid })
  if (hit4) {
    const v4 = verdictOf(r, hit4)
    if (v4.verdict === null) r.pending('case 4: the unparseable patch is rejected', v4.text, { on: 'script' })
    else r.check('case 4: the unparseable patch is rejected (its tool result is an error)', v4.verdict === 'deny', v4.text.slice(0, 200), { on: 'product' })
    r.note(`case 4 transcript tail: ${(await transcript(r)).slice(-300).replace(/\s+/gu, ' ')}`)
    // the transcript row of the broken patch: an error, drawn inside the transcript column, not as raw JSON
    const row4 = await patchRow(r)
    r.check(`case 4: the transcript's apply_patch row shows the error (state error, inside the column, no raw JSON)`, !!row4 && row4.state === 'error' && row4.inside !== false && !/\{\s*"|\[object Object\]/u.test(row4.text),
      row4 ? `state ${row4.state}; inside the column: ${row4.inside}; ${row4.text.slice(0, 200)}` : 'no apply_patch tool row', { on: 'product' })
  }
  await r.shot('case-4-unparseable')
  const h4 = await r.health(sid); const h4T = Date.now()
  if (hit4) guardPayloadCheck(r, 'case 4: the unparseable patch was judged as one write to the workspace root (one guard payload)', { hit: hit4, h0: h3, h1: h4, from: h3T, to: h4T, expected: 1 })

  // denials counted by the host: counters.guardDenied is host-wide; this is the only AIDLC session of the start
  const pick = h => (h ? Object.fromEntries(['guardCalls', 'guardDenied', 'guardPrefiltered', 'guardSpawns', 'guardFailOpen'].map(k => [k, r.counter(h, k)])) : null)
  r.save('guards.json', { start: pick(h0), afterCase1: pick(h1a), afterCase2: pick(h2), afterCase3: pick(h3), end: pick(h4) })
  const denied = [hit2 ? ['case 2', r.delta(h1a, h2, 'guardDenied')] : null, hit3 ? ['case 3', r.delta(h2, h3, 'guardDenied')] : null].filter(Boolean)
  if (denied.length === 0) r.note('guard denial counts: neither denied case was exercised')
  else if (denied.some(([, n]) => n === null)) r.pending('guard denials were counted (counters.guardDenied)', 'guardDenied not readable from GET /api/aidlc/state', { on: 'product' })
  else r.check('guard denials were counted (counters.guardDenied: at least one per exercised denied case)', denied.every(([, n]) => n >= 1), Object.fromEntries(denied), { on: 'product' })
}
