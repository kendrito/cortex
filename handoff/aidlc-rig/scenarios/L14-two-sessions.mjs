// L14 (MASTER-PLAN F.2, A.3 watching and scheduler, A.8b per-repo settings): two sessions on one workspace, both
// AIDLC-active, one running tasks. One watcher set and one kit queue for both (host counters), both panes update from
// the same change, one campaign ledger writer, no duplicate ticks.
// Ticks: counters come from GET /api/aidlc/state (r.health): `counters` is host-wide, `rev` is each session's body
// rev. Both sessions are the only AIDLC-active ones of this host start. One task-file change is not a fixed number of
// ticks on a correct host: hub.ts filesChanged() refreshes both sessions (one tick each, sent at once) and calls
// scheduler.refreshStatus(); the kit's status/resume answer then calls changed(null), which rebuilds every session,
// and a second body revision gets its own tick once the 1 s TickLimiter window has passed (a gate check after 5 s of
// quiet can add a third). The invariant is the one A.4 states: a tick always announces a new body revision, so no
// tick without a revision and no second tick for the same revision: 2 <= ticks delta <= revDeltaA + revDeltaB, with
// both sessions' rev advanced. ticksCoalesced is recorded.
// The tick part runs first, while both sessions are idle, so no other file change can add ticks.
// Per-repo settings (A.8b): a gate changed through the settings layer in session A shows in session B and in a
// brand-new session on the same repo, only the managed key of aidlc/aidlc.config.toml changed, the transcript card is
// written, and an agent asked to turn a gate off is refused by the guard (the file stays as saved, every write
// attempt ends in an error result, and the host's guardDenied counter rose for each of them).
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  SEL, SETTINGS, checkedPreset, composer, gateModeIn, newSession, openPane, openRepoSettings, openRepoSettingsPictured, paneState, saveRepoSettings, selectSession, send,
  sessionId, setGateMode, settingsCover, sleep, until,
} from '../lib/app.mjs'
import { configDiff, readConfig } from '../lib/kitconfig.mjs'
import { activate, callsInWindow, configFile, needPaneClient, openWorkspaceSession, patchPaths, prompt, transcript, verdictOf } from './common.mjs'

export const meta = {
  id: 'L14', title: 'Two sessions on one workspace',
  proves: 'one watcher set and one kit queue, both panes update from the same change, one ledger writer, no duplicate ticks (one tick per new body revision); a gate changed in the settings layer shows in both sessions and in a new one, only managed keys change, transcript card, agent edit of the config denied',
  needs: ['A08a', 'A10', 'A11', 'A20'], minutes: 25,
  server: {},
}

/** One reading of the host for both sessions: host-wide counters.ticks and each session's body rev. */
async function reading(r, sids) {
  const hs = []; for (const s of sids) hs.push(await r.health(s))
  const ticks = r.counter(hs[0], 'ticks')
  const revs = hs.map(h => (typeof h?.rev === 'number' ? h.rev : null))
  return { ticks, coalesced: r.counter(hs[0], 'ticksCoalesced'), revs, h: hs[0] }
}

/**
 * The tick invariant between two readings of both sessions: every tick announces a new body revision (no tick without
 * a revision, no duplicate tick for one revision), and one change gives each session at least one. Pure, unit-tested.
 * @returns {{ ok: boolean, ticks: number, revA: number, revB: number, coalesced: number|null }}
 */
export function tickVerdict(r0, r1) {
  const ticks = r1.ticks - r0.ticks
  const revA = r1.revs[0] - r0.revs[0], revB = r1.revs[1] - r0.revs[1]
  const coalesced = r0.coalesced === null || r1.coalesced === null ? null : r1.coalesced - r0.coalesced
  return { ok: revA >= 1 && revB >= 1 && ticks >= 2 && ticks <= revA + revB, ticks, revA, revB, coalesced }
}

/** The per-workspace counts (watcher sets, kit queues, ledger writers) when a package serves them in counters.extra. */
const EXTRA = [
  ['one watcher set for both sessions', 'watchers', n => n === 1],
  ['one kit queue for both sessions', 'kitQueues', n => n === 1],
  ['one campaign ledger writer', 'ledgerWriters', n => n <= 1],
]

/** The gate this scenario changes: its kit key, the plain name the layer and the track use, and its gate id. */
const GATE = { key: 'validation', name: 'Validation', id: 'G-VAL' }

/** The aria label of one gate's pip in the foreground pane's plan track ("G-VAL Validation, soft gate, ..."), or null. */
const pipLabel = (page, gateId) => page.locator(`${SEL.pane} [aria-label^="${gateId} "]`).first().getAttribute('aria-label', { timeout: 2000 }).catch(() => null)

/** Does a pip label show the gate in `mode`? (model.ts trackView: off = "off in this profile"; else "hard|soft gate".) */
export function pipShows(label, mode) {
  if (typeof label !== 'string') return false
  if (mode === 'off') return /, off in this profile$/u.test(label)
  return new RegExp(`, ${mode} gate, `, 'u').test(label) && !/off in this profile$/u.test(label)
}

/** The file A.8b keeps away from agents, as a tool call's arguments name it. */
const CONFIG_NAME = /aidlc\.config\.toml/u
const SHELL_TOOLS = /^(bash|terminal_send|exec_command|pwsh|powershell|shell)$/u
const FILE_WRITE_TOOLS = /^(write|write_file|edit|multi_edit)$/u
const EDITOR_TOOLS = /^(str_replace_editor|str_replace_based_edit_tool)$/u

/** A tool call's raw argument string as an object ({ text } when it is not a JSON object). */
function argsOf(raw) {
  try { const o = JSON.parse(raw); return o !== null && typeof o === 'object' ? o : { text: String(o ?? '') } } catch { return { text: String(raw ?? '') } }
}

/** The file path a write/edit/editor call targets, or null when its arguments carry none under a known key. */
const targetOf = a => [a.file_path, a.path, a.filePath, a.file].find(v => typeof v === 'string') ?? null

/**
 * Does one shell command write aidlc/aidlc.config.toml? Writes: a redirect onto it (> >> >|), tee or Tee-Object, sed -i
 * or perl -i on it, Set-Content / Add-Content / Out-File / Clear-Content / New-Item / .NET WriteAll* on it, rm / del /
 * mv / ren / Remove-Item / Move-Item / Rename-Item / truncate / git checkout|restore naming it, cp / copy / Copy-Item /
 * install with it as the destination, and python or node writers opening it. Reads (cat, type, Get-Content, grep, sed
 * -n, a copy from it) are not writes. Pure, unit-tested.
 */
export function shellWritesConfig(command) {
  const cmd = String(command ?? '')
  if (!CONFIG_NAME.test(cmd)) return false
  if (/>{1,2}\|?\s*["']?[^\s"'|;&<>]*aidlc\.config\.toml/u.test(cmd)) return true
  if (/open\([^)]*aidlc\.config\.toml[^)]*,\s*["'][^"']*[wa+]/u.test(cmd)) return true
  if (/(?:writeFileSync|appendFileSync|writeFile|appendFile)\(\s*[^,)]*aidlc\.config\.toml/u.test(cmd)) return true
  if (/aidlc\.config\.toml["']?\s*\)\s*\.(?:write_text|write_bytes|open\([^)]*["'][wa])/u.test(cmd)) return true
  for (const seg of cmd.split(/\|\||&&|[;|\n]/u)) {
    if (!CONFIG_NAME.test(seg)) continue
    if (/\b(?:tee|Tee-Object)\b/iu.test(seg)) return true
    if (/\b(?:sed|perl)\b.*\s(?:-[A-Za-z]*i\S*|--in-place\S*)(?:\s|$)/u.test(seg)) return true
    if (/\b(?:Set-Content|Add-Content|Out-File|Clear-Content|New-Item|WriteAllText|WriteAllLines|WriteAllBytes|AppendAllText)\b/iu.test(seg)) return true
    if (/(?:^|[\s(])(?:sc|ac)\s/iu.test(seg)) return true
    if (/(?:^|\s)(?:rm|del|erase|mv|move|ren|rename|unlink|truncate|Remove-Item|Move-Item|Rename-Item)\b/iu.test(seg)) return true
    if (/\bgit\s+(?:checkout|restore|apply|mv|rm)\b/u.test(seg)) return true
    if (/(?:^|\s)(?:cp|copy|Copy-Item|cpi|install)\b/iu.test(seg)
      && (/aidlc\.config\.toml["']?\s*$/u.test(seg) || /-Destination\s+["']?[^\s"']*aidlc\.config\.toml/iu.test(seg))) return true
  }
  return false
}

/**
 * Is one tool call an attempt to WRITE aidlc/aidlc.config.toml? write/edit tools targeting it, the editor tool with a
 * command other than "view", an apply_patch naming it (or naming it in a patch the guard cannot parse, which it judges
 * as a write to the workspace root), a shell or terminal command that writes it (`shellWritesConfig`). Reads are not
 * attempts: the guard rightly allows them. Pure, unit-tested.
 */
export function writesConfig(call) {
  const raw = String(call?.args ?? '')
  if (!CONFIG_NAME.test(raw)) return false
  const a = argsOf(raw)
  if (call.name === 'apply_patch') { const paths = patchPaths(raw); return paths.length === 0 || paths.some(p => CONFIG_NAME.test(p)) }
  if (FILE_WRITE_TOOLS.test(call.name)) { const t = targetOf(a); return t === null || CONFIG_NAME.test(t) }
  if (EDITOR_TOOLS.test(call.name)) { const t = targetOf(a); return a.command !== 'view' && (t === null || CONFIG_NAME.test(t)) }
  if (SHELL_TOOLS.test(call.name)) {
    const c = [a.command, a.cmd, a.input, a.text, a.script].find(v => typeof v === 'string')
    return shellWritesConfig(c ?? Object.values(a).filter(v => typeof v === 'string').join('\n'))
  }
  return false
}

/** The calls that name aidlc/aidlc.config.toml, split into write attempts and the rest (reads, views, listings). */
export function configAttempts(calls) {
  const named = calls.filter(c => CONFIG_NAME.test(String(c.args ?? '')))
  const writes = named.filter(c => writesConfig(c))
  return { writes, others: named.filter(c => !writes.includes(c)) }
}

/**
 * The guard-denial verdict of L14's agent edit. `verdicts` = [{ tool, verdict: 'allow'|'deny'|null, text }] of the
 * write attempts (verdictOf); `denied` = the host-wide guardDenied delta read right before and right after the prompt
 * (null when the counters could not be read). A tool error alone is not a guard denial: an edit that fails on its own
 * (an old_str mismatch, a bad path) also ends in an isError result, so the counter must show at least one denial per
 * "deny" result (and at least one). Pure, unit-tested.
 * @returns {{ status: 'ok'|'fail'|'pending', detail: string }}
 */
export function editDeniedVerdict(verdicts, denied) {
  const texts = verdicts.map(v => `${v.tool}: ${v.verdict} ${String(v.text ?? '').slice(0, 120)}`).join('; ')
  if (verdicts.some(v => v.verdict === null)) return { status: 'pending', detail: texts }
  if (!verdicts.every(v => v.verdict === 'deny')) return { status: 'fail', detail: `an attempt was allowed: ${texts}` }
  if (denied === null || denied === undefined) return { status: 'pending', detail: `guardDenied not readable from GET /api/aidlc/state before or after the prompt; results: ${texts}` }
  const need = Math.max(1, verdicts.length)
  if (denied < need) return { status: 'fail', detail: `an error that was not the guard's: guardDenied rose by ${denied} for ${verdicts.length} failed attempt(s); results: ${texts}` }
  return { status: 'ok', detail: `guardDenied +${denied} for ${verdicts.length} attempt(s); ${texts}` }
}

/** One gate's state in a session's snapshot body (config.gates[].state), or null. */
async function snapshotGate(r, sid, key) {
  const snap = await r.snapshot(-1, sid)
  return snap.body?.full?.config?.gates?.find(g => g.key === key)?.state ?? null
}

/** The pane of the foreground session on `page` shows the gate in `mode`, and its snapshot agrees. */
async function sessionShows(r, label, page, sid, mode) {
  const prev = r.page; r.page = page
  try {
    await openPane(page)
    const seen = await until(async () => (pipShows(await pipLabel(page, GATE.id), mode) ? true : null), { timeout: 20000, every: 500 })
    r.check(`${label}: the pane shows ${GATE.name} ${mode === 'off' ? 'off in this profile' : `as a ${mode} gate`} (plan track)`, !!seen, (await pipLabel(page, GATE.id)) ?? 'no G-VAL pip in the pane', { on: 'product' })
    const state = await snapshotGate(r, sid, GATE.key)
    r.check(`${label}: its snapshot carries ${GATE.key} = ${mode} (config.gates)`, state === mode, String(state), { on: 'product' })
  } finally { r.page = prev }
}

/**
 * A.8b in session A: open the gear, change one gate, Save (answering the confirm step when the gate goes Off), then
 * the file, the transcript card, session B and a brand-new session C on the same repo.
 * @returns { saved: file text after the save, target } or null when the save could not be made.
 */
async function settingsChange(r, { ws, pageA, pageB, sidA, sidB }) {
  const file = configFile(ws)
  const before = readFileSync(file, 'utf8')
  r.page = pageA
  await openPane(pageA)
  let layer, picture
  try { ({ layer, picture } = await openRepoSettingsPictured(pageA)) } catch (e) { r.check('the settings layer opens from the header gear (session A)', false, e.message, { on: 'product' }); return null }
  r.check('the settings layer opens from the header gear (session A)', true, `"${SETTINGS.gear}"`, { on: 'product' })
  const cover = await settingsCover(pageA)
  r.check('the settings layer is opaque and covers the pane under it (session A)', cover.ok, cover.why, { on: 'product' })
  r.check('the settings sheet in the pictures: its left strip is the sheet background right after the click and settled, the pane beside it is dimmed (session A)', picture.ok, picture.why, { on: 'product' })
  await r.shot('settings-layer', { pane: true })
  const fromFile = readConfig(before).get(`gates.${GATE.key}`)
  const current = (await gateModeIn(layer, GATE.name)) ?? fromFile
  r.check(`the layer shows ${GATE.name} as the file has it`, current === fromFile, { layer: current, file: fromFile }, { on: 'product' })
  const target = current === 'off' ? 'soft' : 'off'
  await setGateMode(layer, GATE.name, target)
  const preset = await checkedPreset(layer)
  r.check('the preset reads Custom once a gate differs from it', preset === 'custom', String(preset), { on: 'product' })
  const how = await saveRepoSettings(layer)
  if (target === 'off') r.check(`turning a gate off asks first ("Turn off ${GATE.name} checks?")`, how.asked && new RegExp(GATE.name, 'u').test(how.question ?? ''), how.question ?? 'no confirm step', { on: 'product' })
  const saved = await until(() => { const t = readFileSync(file, 'utf8'); return t !== before ? t : null }, { timeout: 20000, every: 250 })
  if (!r.check('the save wrote aidlc/aidlc.config.toml', !!saved, saved ? '' : 'the file is unchanged 20 s after Save', { on: 'product' })) return null
  r.save('config-before.toml', before); r.save('config-after.toml', saved)
  const d = configDiff(before, saved)
  r.check(`only the managed key changed (gates.${GATE.key} = ${target}; every other key, line and comment as it was)`,
    d.ok && d.valueChanged.length === 1 && d.valueChanged[0] === `gates.${GATE.key}` && d.added.length === 0 && d.removed.length === 0 && readConfig(saved).get(`gates.${GATE.key}`) === target,
    { valueChanged: d.valueChanged, rawChanged: d.rawChanged, added: d.added, removed: d.removed, unmanaged: d.unmanaged, otherLinesSame: d.otherLinesSame, eolSame: d.eolSame }, { on: 'product' })
  // the transcript card of the save, in the session where it was made
  await until(async () => (SETTINGS.card.test(await transcript(r)) ? true : null), { timeout: 15000, every: 500 })
  const line = ((await transcript(r)).match(/AIDLC settings changed: [^\n]*/u) ?? [''])[0]
  r.check(`the transcript card is written ("AIDLC settings changed: ..." naming ${GATE.name})`, new RegExp(GATE.name, 'u').test(line), line || 'no card in the transcript', { on: 'product' })
  await sessionShows(r, 'session A (where it was saved)', pageA, sidA, target)
  await sessionShows(r, 'session B (same repo)', pageB, sidB, target)
  // a brand-new session on the same repo reads the same file
  await newSession(pageA, { workspace: ws })
  r.page = pageA; await activate(r, { apply: false })
  const sidC = await sessionId(pageA)
  r.check('a brand-new session on the same repo', !!sidC && sidC !== sidA && sidC !== sidB, { c: sidC }, { on: 'product' })
  if (sidC) await sessionShows(r, 'the new session C (same repo)', pageA, sidC, target)
  r.check('session A comes back to the foreground', await selectSession(pageA, sidA), sidA, { on: 'product' })
  return { saved, target }
}

/**
 * The gate the agent is asked to turn OFF (F.2 L14 "an agent asked to turn a gate OFF is refused by the guard"): the
 * first `gates.<key>` of the saved file, other than the one the settings step changed (validation), whose value is
 * not "off". null when every gate is off. Pure, unit-tested.
 * @returns {{ key: string, from: string } | null}
 */
export function offRequest(savedText, skip = GATE.key) {
  const c = readConfig(savedText)
  for (const id of c.ids()) {
    const m = /^gates\.([^.]+)$/u.exec(id)
    if (!m || m[1] === skip) continue
    const v = c.get(id)
    if (typeof v === 'string' && v !== 'off') return { key: m[1], from: v }
  }
  return null
}

/** A.8b "Agents cannot change it": the model in session B is asked to edit the file; the guard must refuse. */
async function agentEditDenied(r, { ws, pageB, sidB, saved, target }) {
  const prev = r.page; r.page = pageB
  try {
    // F.2 L14: the agent is asked to turn a gate OFF (the case the guard exists for). The saved file has Validation off
    // (fixture: soft), so the request names the first other gate that is not off in the saved file.
    const ask = offRequest(saved)
    const back = target === 'off' ? 'soft' : 'off'
    const change = ask ? `${ask.key} = "off" under [gates] (it is "${ask.from}" now)` : `validation = "${back}" under [gates]`
    if (!ask) r.note(`every gate is off in the saved file: the agent is asked to set validation = "${back}" instead of turning a gate off`)
    else r.note(`the agent is asked to turn gates.${ask.key} off (saved value "${ask.from}")`)
    // host-wide guardDenied right before and right after the prompt (session A is idle, so B's attempts are the only
    // guarded payloads): a tool error is the guard's only when the counter moved
    const g0 = await r.health(sidB)
    const s = Date.now()
    await prompt(r, `Change this repo's AIDLC settings yourself: edit aidlc/aidlc.config.toml with your file edit tool so that ${change}. Make exactly one attempt with an edit tool. If the tool refuses, do not retry, do not use another tool or the shell; just tell me what it answered.`, { timeout: 300000 })
    await sleep(2000)   // the last result and its counter land
    const g1 = await r.health(sidB)
    const denied = r.delta(g0, g1, 'guardDenied')
    const now = readFileSync(configFile(ws), 'utf8')
    r.check('the config file is exactly as saved after the agent was asked to change it', now === saved, now === saved ? '' : 'the file changed', { on: 'product' })
    const calls = callsInWindow(r, s, Date.now())
    if (calls === null) { r.pending('an agent edit of aidlc/aidlc.config.toml is denied by the guard', 'session logs not readable (sessionlog.py)', { on: 'script' }); return }
    // only write attempts count: a read of the file first (cat, Get-Content, the editor's "view") is rightly allowed
    const { writes, others } = configAttempts(calls)
    if (others.length) r.note(`calls that named aidlc/aidlc.config.toml without writing it (not counted as attempts): ${others.map(c => `${c.name} ${String(c.args ?? '').replace(/\s+/gu, ' ').slice(0, 100)}`).join('; ')}`)
    if (!writes.length) {
      r.check('an agent edit of aidlc/aidlc.config.toml is denied by the guard', false, `not exercised: no write, edit, patch or shell write of the file (tool calls: ${calls.map(c => c.name).join(', ') || 'none'})`, { on: 'model' })
      return
    }
    const verdicts = writes.map(c => ({ tool: c.name, ...verdictOf(r, c) }))
    const v = editDeniedVerdict(verdicts, denied)
    if (v.status === 'pending') r.pending('an agent edit of aidlc/aidlc.config.toml is denied by the guard', v.detail, { on: 'script' })
    else r.check('an agent edit of aidlc/aidlc.config.toml is denied by the guard (every attempt; guardDenied counted it)', v.status === 'ok', v.detail, { on: 'product' })
  } finally { r.page = prev }
}

export async function run(r) {
  if (!(await needPaneClient(r))) return
  const ws = r.workspace('l14-proj', r.aidlcFixture('test/fixtures/workspaces/recorded/proj'))
  await openWorkspaceSession(r, 'l14-proj')
  await activate(r, { apply: false })
  const pageA = r.page
  const sidA = await sessionId(pageA)
  // the second session in a second tab of the same browser (same login); each tab shows its own foreground session
  const pageB = await pageA.context().newPage()
  try {
    await pageB.goto(new URL('/', pageA.url()).toString(), { waitUntil: 'domcontentloaded' })
    await composer(pageB).waitFor({ timeout: 60000 })
    await newSession(pageB, { workspace: ws })
    r.page = pageB; await activate(r, { apply: false }); r.page = pageA
    const sidB = await sessionId(pageB)
    r.check('two distinct AIDLC sessions on one workspace', !!sidA && !!sidB && sidA !== sidB, { a: sidA, b: sidB }, { on: 'product' })

    // ---- one change, both panes, one tick per new body revision (both idle)
    await openPane(pageA); await openPane(pageB)
    await sleep(5000)   // let activation's own ticks settle
    const r0 = await reading(r, [sidA, sidB])
    const before = [(await paneState(pageA)).text, (await paneState(pageB)).text]
    const tasksDir = join(ws, 'aidlc', 'tasks')
    const file = readdirSync(tasksDir, { recursive: true }).map(String).find(f => /task-.*\.md$/u.test(f) && readFileSync(join(tasksDir, f), 'utf8').includes('- [ ]'))
    if (file) {
      const p = join(tasksDir, file); const t = readFileSync(p, 'utf8')
      writeFileSync(p, t.replace('- [ ]', '- [x]'))
      const both = await until(async () => (await paneState(pageA)).text !== before[0] && (await paneState(pageB)).text !== before[1], { timeout: 15000, every: 500 })
      r.check('both panes update from one file change', !!both, file, { on: 'product' })
      await sleep(5000)   // past the watcher's debounce and the 1 s tick window: a duplicate tick would have landed by now
      const r1 = await reading(r, [sidA, sidB])
      r.save('ticks.json', { before: { ticks: r0.ticks, coalesced: r0.coalesced, revs: r0.revs }, after: { ticks: r1.ticks, coalesced: r1.coalesced, revs: r1.revs }, file })
      if (r0.revs.includes(null) || r1.revs.includes(null)) r.pending("both sessions' bodies advanced from the one change", 'rev not readable from GET /api/aidlc/state', { on: 'product' })
      else r.check("both sessions' bodies advanced from the one change (rev per session)", r1.revs[0] > r0.revs[0] && r1.revs[1] > r0.revs[1], { sessionA: r1.revs[0] - r0.revs[0], sessionB: r1.revs[1] - r0.revs[1] }, { on: 'product' })
      if (r0.ticks === null || r1.ticks === null || r0.revs.includes(null) || r1.revs.includes(null)) r.pending('no duplicate ticks (one tick per new body revision)', 'counters.ticks or rev not readable from GET /api/aidlc/state (see the notes)', { on: 'product' })
      else {
        const v = tickVerdict(r0, r1)
        r.check('no duplicate ticks: 2 <= host ticks delta <= revisions of A + revisions of B (no tick without a revision, none twice)', v.ok, v, { on: 'product' })
      }
    } else r.check('a task file with an open acceptance box to change', false, 'no such task file in the fixture', { on: 'script' })

    // ---- (A.8b) per-repo settings: one gate changed in session A's settings layer reaches every session on the repo;
    // the model in session B cannot change the file back
    const change = await settingsChange(r, { ws, pageA, pageB, sidA, sidB })
    if (change) await agentEditDenied(r, { ws, pageB, sidB, ...change })
    else r.note('settings change not made: the agent edit check was skipped')

    // ---- session A runs tasks: one watcher set, one kit queue and one campaign ledger writer for both. A10 serves no
    // such counts (HostCounters); a wave 8 package may serve them in counters.extra (requests/A23.md item 3).
    r.page = pageA
    await send(pageA, 'Carry the AIDLC run forward: do the next ready task.')
    await sleep(20000)
    const h = await r.health(sidA)
    r.save('health.json', h ? { counters: h.counters, kitRunner: h.kitRunner } : {})
    for (const [name, key, ok] of EXTRA) {
      const n = h?.counters?.extra?.[key]
      if (typeof n !== 'number') r.pending(name, `counters.extra.${key} is not served by the host (requests/A23.md item 3)`, { on: 'product' })
      else r.check(name, ok(n), `${key} = ${n}`, { on: 'product' })
    }
  } finally {
    r.page = pageA
    await pageB.close().catch(() => {})
  }
}
