// L5 (MASTER-PLAN F.2, B.1-B.7): translation C++ to Rust on a small real library (json11, about 1,300 lines in 3
// files with its tests, from the A07 corpus; copied, never fetched). Always: detection, announcement, read-only
// inventory on tree-sitter (tier shown), design approval with the Network section, plan. With toolchains (owner
// decision 1 yes): hello-crate check, the full loop, evidence, JUnit, live-verified. Without: the stop with the
// install hint, and the adapter stays "not live-verified".
//
// Detection is proven from the session log and the pane together (L5-av1): the `plugin:aidlc/detect` record names a
// C++ to Rust translation AND the pane is not on its "off" screen. The off screen's own example text reads "Port
// this C++ library to Rust", so a pane text match alone passed falsely.
// The request names the library's size ("about 1,300 lines in 3 files"): json11 is under the detector's "sizeable"
// line (2,000 lines or 20 files), so without a scale phrase the request scores 0.65, a borderline the model decides;
// with it the score is 0.80 (measured offline with scoreIntent on the corpus copy) and detection does not hang on a
// model call. The announcement is the transcript card BEFORE the setup (the setup card is the pane's screen then) and
// the pane's detection strip AFTER it.
// The request is sent without waiting for the turn to end: the model may work for minutes, and a person clicks the
// setup card as soon as it shows. The repo is set up with the default Light preset: the owner's default must work, so
// the campaign has to raise its own design approval (A13).
//
// Round lw-L5-1 (L5 w1). The campaign's files are read where the campaign keeps them, the workspace's
// `.cortex/aidlc/campaigns/<id>/` (design.md, campaign.json, summary.json, units.jsonl, junit/): a search of docs/
// and aidlc/ for "design" met the kit's own aidlc/cli/verifiers/design_approval.py. The approval click is judged
// within 30 s (the card closed, no refusal of POST /api/aidlc/approve); the run ends there otherwise. The wait for the
// finish card fits the run cap (meta.maxMinutes, 120 since L5-aw1) and ends early on a card nobody will answer; who has to act on a
// campaign that did not finish is read from the unit records (finishVerdict): units the engine parked before any role
// agent worked on them are the product, units that were worked on and failed, or a run that was still working when
// the time ran out, are the model (Flash 1017) and go to the judge with the counts.
//
// Round lw-L5-1-r2. "No role agent ever ran" is decided from what proves it: the engine's "<Role> could not start:"
// in the park note and in every interruption note of the unit, and the count of agent tags in the session log since
// the approval click; `from: queued, attempt 0` proves nothing (the Test author works on queued units). The approval
// is judged by the card, not the button label (the pane relabels it "Approving" while the card is up). A card that
// stalls the wait is sorted by the card: the provider problem card is the machine, the "agents cannot be started"
// card and a design approval still up are the product, a question is the model.
//
// Round lw-L5-1-r1 of 2026-11-15 (L5-aw1). The real full loop on Flash needs about 62 min for 14 units plus the
// integration, so the cap is 120 min and the wait ends early instead: on a card nobody answers (STALL_MS), when
// units.jsonl gets no new row for ROWS_STALL_MS, and when the pane is gone. A pane absent for ABSENT_MS gets one page
// reload with the pane reopened full screen (noted); when it stays absent the wait ends at once, hinted `env` when
// lib/client.js is newer than the load of the page that died (a build under the run), else `product`. The session id
// is read at the approval and passed to the log read of the finish check (a dead page has no foreground session),
// and the last picture is taken after that reload, never of a blank page.
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { paneState, selectSession, sessionId, until } from '../lib/app.mjs'
import { clientBuildTime } from '../lib/scenario.mjs'
import {
  aidlcNotices, aidlcRecords, click, detectStrip, gitIdentity, goesOnAfterSetup, needPaneClient, noticeRows, nowIs, openWorkspaceSession, pageAgainstBuild, probeNow, promptNoWait, setUp, settledPaneScreen,
  showPane, showPaneWhenReady, waitPane,
} from './common.mjs'

export const meta = {
  id: 'L5', title: 'Translation C++ to Rust (json11)',
  proves: 'detection, announcement, tree-sitter inventory, design approval with Network section, plan; full loop only with toolchains',
  needs: ['A07', 'A10', 'A11', 'A12', 'A13', 'A20'], minutes: 70,
  // run.mjs stops the run at this cap whatever happens (L5 w1 would have waited 6 h for a finish card that could not come).
  // L5-aw1: 14 units plus the integration took about 62 min with nothing failed, so 60 could not hold the real loop;
  // the early ends of the finish wait (card stall, no new unit row, pane gone) keep a dead run short
  maxMinutes: 120,
  server: {},
}

/** How long the approval card may stay after an accepted "Approve design" click. */
export const APPROVAL_CLOSE_MS = 30000
/** Kept free at the end of the run cap for the end checks, the last probes and the pictures. */
export const FINISH_RESERVE_MS = 5 * 60000
/** A Now card that is neither working nor done and stays this long ends the wait: nobody answers it in this scenario. */
export const STALL_MS = 5 * 60000
/** units.jsonl without a new row for this long ends the wait: the campaign makes no progress (L5-aw1: a row every 3 to 5 min, 9.5 min at most). */
export const ROWS_STALL_MS = 12 * 60000
/** The pane absent for this long: the page is reloaded once and the pane reopened; absent again (or still), the wait ends. */
export const ABSENT_MS = 60000

export const REQUEST = 'Port this C++ library (json11, about 1,300 lines in 3 files) to Rust. Keep its behaviour exactly and keep its tests passing.'
const CARD = /Translation campaign detected: C\+\+ to Rust/u

const has = cmd => spawnSync('where', [cmd], { encoding: 'utf8' }).status === 0
const findFile = (dir, re, depth = 4) => { if (depth < 0 || !existsSync(dir)) return null; for (const e of readdirSync(dir, { withFileTypes: true })) { const p = join(dir, e.name); if (e.isFile() && re.test(e.name)) return p; if (e.isDirectory() && !/^(node_modules|target|\.git)$/u.test(e.name)) { const f = findFile(p, re, depth - 1); if (f) return f } } return null }

/** Does a `plugin:aidlc/detect` record name a translation from C++ to Rust that was not stopped? Pure. */
export function detectsCppToRust(rec) {
  const d = rec?.data?.detect ?? rec?.data ?? {}
  return d.kind === 'translation' && d.pair?.from === 'C++' && d.pair?.to === 'Rust' && d.stopped !== true
}

/* ------------------------------------------------------------------ the campaign's own files */

const readText = file => { try { return readFileSync(file, 'utf8').replace(/^﻿/u, '') } catch { return null } }
const readJson = file => { try { return JSON.parse(readText(file)) } catch { return null } }
const mtime = file => { try { return statSync(file).mtimeMs } catch { return 0 } }
const num = v => Number(String(v).replaceAll(',', ''))

/** The newest campaign folder of a workspace (`.cortex/aidlc/campaigns/<id>`), or null when there is none. */
export function campaignDir(ws) {
  const root = join(ws, '.cortex', 'aidlc', 'campaigns')
  let dirs = []
  try { dirs = readdirSync(root, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => join(root, e.name)) } catch { return null }
  const stamp = d => Math.max(mtime(join(d, 'campaign.json')), mtime(join(d, 'design.md')))
  return dirs.filter(d => stamp(d) > 0).sort((a, b) => stamp(b) - stamp(a))[0] ?? null
}

/** "1,301 lines in 3 files" in a text: { lines, files }, or null when the text names no size. Pure. */
export function sizeIn(text) {
  const m = /(\d[\d,]*)\s+lines?\s+in\s+(\d[\d,]*)\s+files?/u.exec(String(text ?? ''))
  return m ? { lines: num(m[1]), files: num(m[2]) } : null
}

/** What the scenario needs from the campaign design (design.md): the Network section and the size its Scope names. Pure. */
export function designFacts(text) {
  const t = String(text ?? '').replace(/\r\n/gu, '\n')
  const scope = /^##[ \t]+Scope[ \t]*\n([\s\S]*?)(?=^##[ \t]|$(?![\s\S]))/mu.exec(t)?.[1] ?? ''
  return { network: /^##[ \t]+Network\b/mu.test(t), scope: sizeIn(scope) }
}

/** How far the strip's line count may be from the design's (two counting rules for the same files: 5 %, at least 2). Pure. */
export const linesAgree = (a, b) => Math.abs(a - b) <= Math.max(2, Math.round(Math.max(a, b) * 0.05))

/**
 * The detection strip at the design approval against the design's Scope (L5 w1: the strip read "0 lines in 0 files"
 * beside a design of 1,301 lines in 3 files, and never changed). By then the inventory has counted the files, so the
 * strip must name a size, never zero, with the design's file count and its line count (linesAgree). The campaign
 * block's "N lines to translate" is another, labelled figure and is not compared. `pending`: the design names no
 * size to compare with (its own check reports a missing design). Pure.
 * @returns {{ ok: boolean, pending?: boolean, detail: string }}
 */
export function stripVerdict(strip, designText) {
  if (!strip) return { ok: false, detail: 'no detection strip is drawn at the design approval' }
  const s = sizeIn(strip), d = designFacts(designText).scope
  const said = `strip: "${strip}"`
  if (s && (s.files === 0 || s.lines === 0)) return { ok: false, detail: `${said}: a size of zero${d ? `; the design scope is ${d.lines} lines in ${d.files} files` : ''}` }
  if (!d) return { ok: false, pending: true, detail: `${said}; the design names no size in its Scope section to compare with` }
  if (!s) return { ok: false, detail: `${said}: no size, although the design scope is ${d.lines} lines in ${d.files} files (the inventory has counted them)` }
  const ok = s.files === d.files && linesAgree(s.lines, d.lines)
  return { ok, detail: `${said}; design scope: ${d.lines} lines in ${d.files} files${ok ? '' : ': they do not agree'}` }
}

/**
 * Was the click on "Approve design" accepted? `answers`: what the host answered to the pane actions since the click
 * (common.mjs click, r.actionAnswers); `closed`: the approval card left the Now card within APPROVAL_CLOSE_MS;
 * `approved`: campaign.json design.approved when readable (information). Any non-2xx answer of /api/aidlc/approve
 * fails, and so does a card that stays: both are the host's doing, no model step is involved. Pure.
 * @returns {{ ok: boolean, detail: string }}
 */
export function approvalVerdict({ answers = [], closed, approved = null }) {
  const mine = answers.filter(a => /\/api\/aidlc\/approve$/u.test(a?.path ?? ''))
  const refused = mine.filter(a => !a.ok)
  const parts = [
    mine.length ? `POST /api/aidlc/approve answered ${mine.map(a => `${a.status}${a.code ? ` ${a.code}` : ''}`).join(', ')}` : 'no POST /api/aidlc/approve was seen',
    closed ? 'the approval card closed' : `the approval card was still up after ${APPROVAL_CLOSE_MS / 1000} s`,
    ...(approved === null ? [] : [`campaign.json design.approved=${approved}`]),
    ...(refused.length ? [`refused: ${refused.at(-1).message ?? refused.at(-1).code ?? refused.at(-1).status}`] : []),
  ]
  return { ok: !!closed && refused.length === 0, detail: parts.join('; ') }
}

/** The title of the design approval card (integrations/aidlc/src/host/campaign/now.ts). */
export const DESIGN_APPROVAL_TITLE = 'The campaign design is ready for your approval'
/** The engine's problem card while the model provider fails (now.ts): the machine's side, neither the product nor the model. */
export const PROVIDER_TITLE = 'The model provider is failing'
/** The engine's problem card when no role agent can be started (now.ts STOP_TITLES.agents). */
export const AGENTS_TITLE = 'Campaign agents cannot be started'

/**
 * Is the design approval card still the Now card? Judged by the card, never by its button label: after a 2xx answer
 * the pane relabels "Approve design" to "Approving" for up to 10 s while the card is still up, so a label test read
 * "closed" on the first poll whenever the host said yes. `now`: paneState().now ({ kind, text, buttons }) or null.
 * Another approval that follows (its text does not hold the design title) is not the design approval. Pure.
 */
export function designApprovalUp(now) {
  if (!now || now.kind !== 'approval') return false
  const text = String(now.text ?? '')
  return text === '' || text.includes(DESIGN_APPROVAL_TITLE)
}

/**
 * The units a campaign has parked, from units.jsonl (one transition per line: { unit, from, to, actor, attempt,
 * note }): the last transition of every unit, kept when it ends in `parked`, with `notes`: every `Interrupted:` note
 * the unit got on its way there (the engine writes one per failed start or failed agent run), then the park note.
 * Real actors are engine, engine:test, engine:translate, orchestrator or an agent id. Unreadable lines are skipped.
 * Pure.
 */
export function parkedUnits(jsonl) {
  const clean = note => typeof note === 'string' ? note.replace(/\s+/gu, ' ').trim().slice(0, 240) : ''
  const last = new Map(), interrupted = new Map()
  for (const line of String(jsonl ?? '').split('\n')) {
    if (!line.trim()) continue
    try {
      const t = JSON.parse(line)
      if (!t || typeof t.unit !== 'string') continue
      last.set(t.unit, t)
      const note = clean(t.note)
      if (/^Interrupted:/u.test(note)) interrupted.set(t.unit, [...(interrupted.get(t.unit) ?? []), note])
    } catch { /* a line being written */ }
  }
  return [...last.values()].filter(t => t.to === 'parked').map(t => ({
    unit: t.unit, from: t.from ?? null, actor: t.actor ?? null, attempt: Number(t.attempt) || 0, note: clean(t.note),
    notes: [...(interrupted.get(t.unit) ?? []), clean(t.note)],
  }))
}

/** The engine's wording when a role agent could not be started at all (engine.ts startActivation: "<Role> could not start: ..."). */
export const COULD_NOT_START = /(?:^|: )[A-Z][A-Za-z]*(?: [A-Za-z]+){0,3} could not start: /u

/**
 * A parked unit no role agent ever worked on: its park note and every interruption note it has carry the engine's
 * "<Role> could not start:" (the start threw before any model request), whatever `from` and `attempt` are. L5 w1:
 * `json11::(skeleton)` was parked from `translating` at attempt 3 and no Translator ever started. The reverse also
 * holds: `queued -> parked, attempt 0, actor engine` does NOT prove it, because the Test author works on a unit
 * while it is still queued, so a Test author that ran and failed three times writes the same transition with
 * another note. Pure.
 */
export function parkedUnstarted(p) {
  const notes = (Array.isArray(p?.notes) && p.notes.length ? p.notes : [p?.note ?? '']).map(String)
  return notes.every(n => COULD_NOT_START.test(n))
}

/** Is a `plugin:aidlc/agent` record the tag the engine appends once a role agent has STARTED (engine.ts, op "tag")? Pure. */
export const isAgentTag = rec => (rec?.data?.op ?? rec?.op) === 'tag'

/**
 * Who has to act when the campaign did not reach its finish card, from evidence (the owner runs these tests on
 * Flash 1017: a model that is slow or gets a unit wrong must not read as a product bug, and a product fault must not
 * be blamed on the model). In this order:
 * 1. the engine's problem card "The model provider is failing" stalled the wait: `env`;
 * 2. no role agent ever ran: every parked unit is parkedUnstarted (L5 w1: all 15, "... could not start: unsupported
 *    JSON schema"), or units are parked and the session log holds no agent tag since the approval: `product`;
 * 3. the engine's problem card "Campaign agents cannot be started", or the design approval card still up: `product`;
 * 4. anything else is hinted `model`, with both counts and one reason of each kind for the judge: units an agent
 *    worked on and that were then parked (a Test author that ran and failed parks a unit from the queue at attempt
 *    0 too), a question or another card nobody answers here, or a run still working at the end of its time. The
 *    judge reads model-trace.json and sorts it into model-not-handled (product work) or a flake.
 * `totals`: summary.json totals or null; `parked`: parkedUnits; `card`: the Now card that stalled the wait ({ kind,
 * text }) or null; `minutes`: waited; `agents`: role agents the engine tagged since the approval click (isAgentTag),
 * null when the session log could not be read (said in the detail, never guessed), undefined when not counted.
 * `stallMinutes`: the wait ended because units.jsonl got no new row for that long (sorted like a run out of time, by
 * the rules above); `absent`: the wait ended on a pane that stayed gone (absentVerdict), which decides alone. Pure.
 * @returns {{ on: 'product'|'model'|'env', detail: string }}
 */
export function finishVerdict({ totals = null, parked = [], card = null, minutes = 0, agents, stallMinutes, absent = null } = {}) {
  const never = parked.filter(parkedUnstarted), worked = parked.filter(p => !parkedUnstarted(p))
  const counts = totals ? Object.entries(totals).filter(([, n]) => Number(n) > 0).map(([k, n]) => `${k} ${n}`).join(', ') || 'no unit yet' : 'summary.json not readable'
  const cardText = String(card?.text ?? '')
  const how = absent ? `the wait ended after ${Math.round(minutes)} min` : stallMinutes ? `units.jsonl got no new row for ${Math.round(stallMinutes)} min (no finish card after ${Math.round(minutes)} min)` : card ? `the Now card stayed "${card.kind}" for ${STALL_MS / 60000} min with nobody to answer it (${cardText.slice(0, 160)})` : `no finish card within ${Math.round(minutes)} min`
  const ran = agents === undefined ? [] : [agents === null ? 'the session log could not be read, so how many role agents started is not known' : `${agents} role agent${agents === 1 ? '' : 's'} started since the approval (agent tags in the session log)`]
  const why = p => p.note || 'no reason recorded'
  const units = parked.length === 0 ? [] : [[
    ...(never.length ? [`${never.length} of ${parked.length} parked units never had a role agent start: ${why(never[0])}`] : []),
    ...(worked.length ? [`${worked.length} of ${parked.length} parked after a role agent worked on them: ${why(worked[0])}`] : []),
  ].join('; ')]
  const detail = lead => [...(lead ? [lead] : []), how, `units: ${counts}`, ...ran, ...units].join('; ')
  if (absent) return { on: absent.on, detail: detail(absent.detail) }
  if (card?.kind === 'problem' && cardText.includes(PROVIDER_TITLE)) return { on: 'env', detail: detail('the engine stopped on a failing model provider (its own problem card, not a model step)') }
  if (parked.length > 0 && never.length === parked.length) return { on: 'product', detail: detail(`all ${parked.length} parked units were parked before any role agent could start`) }
  if (parked.length > 0 && agents === 0) return { on: 'product', detail: detail(`${parked.length} units are parked and no role agent started at all, whatever their notes say`) }
  if (card?.kind === 'problem' && cardText.includes(AGENTS_TITLE)) return { on: 'product', detail: detail('the engine could not start its role agents (its own problem card, not a model step)') }
  if (card && designApprovalUp(card)) return { on: 'product', detail: detail('the design approval card is still up after an accepted approval') }
  return { on: 'model', detail: detail('') }
}

/** How many transitions units.jsonl holds (its non-empty lines); 0 when the file is missing. Pure on the text. */
export const unitRows = jsonl => String(jsonl ?? '').split('\n').filter(l => l.trim()).length

/**
 * One poll of the finish wait. `st` (changed in place): { idleSince, rows, rowAt, absentSince, reloaded }; `obs`:
 * { present, now } of paneState and `rows` (unitRows); `t`: the time of the poll. The rows are read from disk, so the
 * no-progress rule holds with a dead page too. Pure.
 * @returns {null|'done'|'card'|'stall'|'reload'|'absent'} null: keep waiting; `reload`: bring the page back once
 * (the caller sets st.reloaded and clears or keeps st.absentSince); `absent`: the pane is gone after that reload.
 */
export function finishWaitStep(st, obs, t) {
  if (obs.rows !== st.rows) { st.rows = obs.rows; st.rowAt = t }
  if (!obs.present) {
    st.absentSince ??= t
    if (t - st.absentSince >= ABSENT_MS) return st.reloaded ? 'absent' : 'reload'
  } else {
    st.absentSince = null
    if (obs.now?.kind === 'done') return 'done'
    if (obs.now && obs.now.kind !== 'working') { st.idleSince ??= t; if (t - st.idleSince >= STALL_MS) return 'card' } else st.idleSince = null
  }
  return t - st.rowAt >= ROWS_STALL_MS ? 'stall' : null
}

/**
 * Who has to act on a pane that stayed absent after one reload. `timeOrigin`: the load time of the page that lost the
 * pane (performance.timeOrigin, read before the reload); `built`: the write time of lib/client.js. A client build
 * newer than that page means the plugins were rebuilt under the run (L5-aw1: 18 x 404 on plugin bundles, a blank
 * page): `env`. Otherwise the page lost the pane by itself: `product`. Pure.
 * @returns {{ on: 'env'|'product', detail: string }}
 */
export function absentVerdict({ timeOrigin = null, built = null } = {}) {
  const at = ms => (typeof ms === 'number' ? new Date(ms).toISOString() : 'unknown')
  const older = pageAgainstBuild(timeOrigin, built) === 'older-page'
  return {
    on: older ? 'env' : 'product',
    detail: `the pane was absent for ${ABSENT_MS / 1000} s and stayed absent after one page reload; ${older ? `lib/client.js (${at(built)}) is newer than the page that lost it (loaded ${at(timeOrigin)}): the client was rebuilt under the run` : `lib/client.js (${at(built)}) is not newer than the page that lost it (loaded ${at(timeOrigin)}): no rebuild explains it`}`,
  }
}

/** The JUnit file a campaign wrote (`junit/*.xml` in its folder) with the counts of its first testsuite, or null. */
export function junitFacts(dir) {
  let files = []
  try { files = readdirSync(join(dir, 'junit')).filter(f => /\.xml$/iu.test(f)) } catch { return null }
  if (!files.length) return null
  const file = join(dir, 'junit', files[0])
  const head = /<testsuites?\b[^>]*>/u.exec(readText(file) ?? '')?.[0] ?? ''
  const attr = k => { const m = new RegExp(`\\b${k}="(\\d+)"`, 'u').exec(head); return m ? Number(m[1]) : null }
  return { file, tests: attr('tests'), failures: attr('failures'), errors: attr('errors') }
}

export async function run(r) {
  if (!(await needPaneClient(r))) return
  const toolchains = { cargo: has('cargo'), rustc: has('rustc'), 'g++': has('g++'), 'clang++': has('clang++') }
  r.note(`toolchains on this machine: ${JSON.stringify(toolchains)}`)
  const live = toolchains.cargo && toolchains.rustc && (toolchains['g++'] || toolchains['clang++'])
  const ws = await openWorkspaceSession(r, 'l5-json11', r.aidlcFixture('test/fixtures/corpus/cpp/json11'), { prepare: dir => r.note(`workspace git identity: ${gitIdentity(dir)}`) })
  const t0 = Date.now()
  await promptNoWait(r, REQUEST)
  const shown = await until(async () => { try { await showPane(r); return true } catch { return null } }, { timeout: 120000, every: 2000 })
  if (!shown) r.note('the pane could not be opened within 2 min of the request')

  // ---- detection: the log's detect record AND a pane that is not off
  const det = await until(async () => { const recs = await aidlcRecords(r, 'detect', { since: t0 }); return recs?.some(detectsCppToRust) ? recs : null }, { timeout: 120000, every: 2000 })
  const screen = await settledPaneScreen(r)
  const DETECT = 'detection: the request starts a C++ to Rust campaign (detect record in the session log, pane not off)'
  if (det === null && (await aidlcRecords(r, 'detect', { since: t0 })) === null) r.pending(DETECT, 'the session log could not be read (sessionlog.py)', { on: 'script' })
  else r.check(DETECT, !!det && screen !== null && screen !== 'off', `detect record: ${det ? 'translation C++ to Rust' : 'none within 120 s'}; pane screen=${screen ?? 'absent'}`, { on: 'product' })
  // ---- announcement before the setup: the transcript card (log notice and drawn row)
  const notices = await until(async () => { const n = await aidlcNotices(r, { since: t0 }); return n?.some(x => CARD.test(x.text) || CARD.test(x.summary)) ? n : null }, { timeout: 60000, every: 2000 })
  const rows = await noticeRows(r)
  const ANNOUNCE = 'announcement: the transcript card "Translation campaign detected: C++ to Rust ..." (session log notice and a drawn row)'
  const drawn = rows.some(t => CARD.test(t))
  r.check(ANNOUNCE, !!notices && drawn, `log notice: ${notices ? 'yes' : `no (cards since the request: ${((await aidlcNotices(r, { since: t0 })) ?? []).map(n => n.summary).join(' | ') || 'none'})`}; drawn rows: ${rows.join(' | ') || 'none'}`, { on: 'product' })
  await r.shot('01-detected')
  // a new workspace: the setup card is expected; setUp reads the SETTLED screen and stops the run on anything else
  if (!(await setUp(r))) return
  await goesOnAfterSetup(r)
  // ---- announcement after the setup: the pane's detection strip
  const strip = await until(async () => { const t = await detectStrip(r); return t && /Translation campaign detected:/u.test(t) && /C\+\+ to Rust/u.test(t) ? t : null }, { timeout: 120000, every: 2000 })
  r.check('announcement: the detection strip in the pane after the setup (C++ to Rust, lines and files)', !!strip, strip ?? `strip: ${JSON.stringify(await detectStrip(r))}`, { on: 'product' })
  await r.shot('01b-strip', { pane: true })
  await waitPane(r, 'read-only inventory on tree-sitter, tier shown', s => /tree-sitter/iu.test(s.text), { on: 'product', timeout: 900000, every: 5000 })
  const appr = await waitPane(r, 'campaign design approval (under the default Light setup)', nowIs('approval'), { on: 'product', timeout: 1500000, every: 5000 })
  await r.shot('02-design-approval', { pane: true })
  // the campaign design: the host writes it into the campaign's own folder (never docs/ or the kit's aidlc/)
  const camp = campaignDir(ws)
  const design = camp ? join(camp, 'design.md') : null
  const designText = design ? readText(design) : null
  r.check('the design names its network use (a "## Network" section in the campaign design.md)', designText !== null && designFacts(designText).network,
    designText !== null ? design : `no design.md under ${join(ws, '.cortex', 'aidlc', 'campaigns')}${camp ? ` (campaign folder ${camp})` : ''}`, { on: 'product' })
  // the strip again, now that the inventory has counted the files: never "0 lines in 0 files", and the design's size
  const STRIP_SIZE = 'the detection strip names the size of the design scope (never "0 lines in 0 files")'
  const sv = stripVerdict(await detectStrip(r), designText)
  if (sv.pending) r.pending(STRIP_SIZE, sv.detail, { on: 'product' })
  else r.check(STRIP_SIZE, sv.ok, sv.detail, { on: 'product' })
  r.check('nothing was built before the design approval (no Cargo project in the workspace yet)', !findFile(ws, /^Cargo\.toml$/u, 5) && !existsSync(join(ws, 'target')), findFile(ws, /^Cargo\.toml$/u, 5) ?? 'no Cargo.toml, no target folder', { on: 'model' })
  await probeNow(r, 'translation at the approval', { since: t0 })
  if (!appr) return
  // ---- the approval: judged at once. `click` stops the run itself after three refusals in a row (ProductStop);
  // one refusal, or a card that stays although the host said yes, ends the run here (L5 w1 waited for hours)
  const answersBefore = r.actionAnswers?.length ?? 0
  const approveAt = Date.now()
  await click(r, 'Approve design')
  // the session id, kept for the finish check: a page that died later has no foreground session to ask (L5-aw1)
  const sid = await sessionId(r.page).catch(() => null)
  // closed = the Now card is no longer the design approval (the button reads "Approving" while the card is still up)
  const closed = await until(async () => { const s = await paneState(r.page); return s.present && !designApprovalUp(s.now) ? s : null }, { timeout: APPROVAL_CLOSE_MS, every: 1000 })
  const approved = camp ? (readJson(join(camp, 'campaign.json'))?.design?.approved ?? null) : null
  const av = approvalVerdict({ answers: (r.actionAnswers ?? []).slice(answersBefore), closed: !!closed, approved })
  r.check('"Approve design" is accepted: the approval card closes within 30 s and POST /api/aidlc/approve is not refused', av.ok, av.detail, { on: 'product' })
  if (!av.ok) { await r.shot('03-approval-not-accepted', { pane: true }); return }
  if (!live) {
    const stop = await waitPane(r, 'without toolchains: the stop with the install hint', s => /install|not found|toolchain/iu.test(s.now?.text ?? ''), { on: 'product', timeout: 900000, every: 5000 })
    await r.shot('03-toolchain-stop', { pane: true })
    r.check('the adapter is labelled not live-verified', /Not yet verified on a real toolchain|not live-verified/iu.test((await paneState(r.page)).text), '', { on: 'product' })
    r.check('nothing was compiled', !existsSync(join(ws, 'target')), '', { on: 'product' })
    if (!stop) r.note('no stop card seen; read the picture')
    return
  }
  // with toolchains: the full loop
  await showPane(r, { full: true })
  // the wait fits the run cap, and ends early on a Now card that is neither working nor done for STALL_MS: nobody
  // answers a question or a problem card in this scenario
  const waitFrom = Date.now()
  const budget = Math.max(60000, meta.maxMinutes * 60000 - (waitFrom - r.t0) - FINISH_RESERVE_MS)
  const loadTime = () => Promise.resolve().then(() => r.page.evaluate(() => performance.timeOrigin)).catch(() => null)
  const rowsNow = () => { const dir = camp ?? campaignDir(ws); return dir ? unitRows(readText(join(dir, 'units.jsonl'))) : 0 }
  // one reload for a pane that is gone: the CDP link again, the page reloaded, the session of the approval in the
  // foreground, the pane full screen. @returns whether the pane is back
  const bringBack = async () => {
    try { await r.reattach?.() } catch (e) { r.note(`reattach: ${String(e?.message ?? e).split('\n')[0]}`) }
    try { await r.page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 }) } catch (e) { r.note(`reload: ${String(e?.message ?? e).split('\n')[0]}`) }
    if (sid && (await sessionId(r.page).catch(() => null)) !== sid) await selectSession(r.page, sid).catch(() => false)
    return !!(await showPaneWhenReady(r, { full: true, timeout: 60000 }))?.present
  }
  let pageLoad = await loadTime()
  const st = { idleSince: null, rows: rowsNow(), rowAt: waitFrom, absentSince: null, reloaded: false }
  let stalled = null, stallMinutes, absent = null
  const end = await until(async () => {
    const s = await paneState(r.page).catch(() => ({ present: false }))
    const t = Date.now()
    const step = finishWaitStep(st, { present: !!s.present, now: s.now, rows: rowsNow() }, t)
    if (step === 'done') return s
    if (step === 'card') { stalled = { kind: s.now.kind, text: s.now.text }; return s }
    if (step === 'stall') { stallMinutes = (t - st.rowAt) / 60000; return { ended: 'stall' } }
    if (step === 'reload') {
      pageLoad = (await loadTime()) ?? pageLoad
      st.reloaded = true
      const back = await bringBack()
      r.note(`the pane was absent for ${ABSENT_MS / 1000} s during the finish wait: the page was reloaded once and the pane reopened full screen (${back ? 'the pane is back, the wait goes on' : 'the pane is still absent'})`)
      if (back) { st.absentSince = null; return null }
    }
    if (step === 'absent' || step === 'reload') { absent = absentVerdict({ timeOrigin: pageLoad, built: clientBuildTime() }); return { ended: 'absent' } }
    return null
  }, { timeout: budget, every: 15000 })
  const done = end && !end.ended && !stalled ? end : null
  const FINISH = 'campaign finish card'
  let finishOn = 'model'
  if (done) r.check(FINISH, true, `screen=${done.screen} now=done ${done.now?.text?.slice(0, 120) ?? ''}`, { on: 'model' })
  else {
    // who has to act is read from the campaign's unit records, not assumed (finishVerdict)
    // role agents that STARTED since the approval: the engine appends the agent tag only after a start (null: log unreadable)
    const tags = await aidlcRecords(r, 'agent', { since: approveAt, sid: sid ?? undefined }).catch(() => null)
    const agents = Array.isArray(tags) ? tags.filter(isAgentTag).length : null
    const fv = finishVerdict({ totals: camp ? (readJson(join(camp, 'summary.json'))?.totals ?? null) : null, parked: camp ? parkedUnits(readText(join(camp, 'units.jsonl'))) : [], card: stalled, minutes: (Date.now() - waitFrom) / 60000, agents, stallMinutes, absent })
    r.check(FINISH, false, fv.detail, { on: fv.on })
    finishOn = fv.on
  }
  // the last picture is never a blank page: a pane that is gone gets its one reload first (when the wait did not use it)
  if (!done && !st.reloaded && !(await paneState(r.page).catch(() => ({}))).present) { st.reloaded = true; r.note(`the pane was absent at the end of the finish wait: the page was reloaded once before the last picture (${(await bringBack()) ? 'the pane is back' : 'the pane is still absent'})`) }
  await r.shot(done ? '04-finished' : '04-not-finished')
  const JUNIT = 'evidence levels recorded (the campaign wrote a JUnit file with its tests)'
  const VERIFIED = 'the adapter is marked live-verified'
  if (!done) {
    // consequences of the campaign not finishing: not judged a second time (the finish check above carries the cause)
    for (const name of [JUNIT, VERIFIED]) r.pending(name, 'not reached: the campaign did not finish', { on: finishOn })
    return
  }
  const junit = camp ? junitFacts(camp) : null
  r.check(JUNIT, !!junit && (junit.tests ?? 0) > 0, junit ? `${junit.file}: tests=${junit.tests} failures=${junit.failures} errors=${junit.errors}` : `no junit/*.xml in ${camp ?? 'the campaign folder (none found)'}`, { on: 'product' })
  r.check(VERIFIED, !/Not yet verified on a real toolchain|not live-verified/iu.test((await paneState(r.page)).text), '', { on: 'product' })
  await probeNow(r, 'campaign finished', { full: true, since: t0 })
}
