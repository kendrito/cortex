// L12 (MASTER-PLAN F.2, BACKPORT-PLAN wave 6 item 7): the backport smoke, repeated at the end on the final tree with
// AIDLC on: a tool-heavy turn, a steer during a job_output wait, a forced provider failure then Continue, a model
// switch with compaction, a subagent run, and an AIDLC turn.
// The model switch goes through the composer's two-level model menu (lib/app.mjs switchModel: trigger, the
// "Model <current>" item, then the second model's radio) after a context fill on the first model, so the second
// route (start.ps1 -SecondModelWindow / -SecondModelMaxTokens) must compact for the next turn.
// Every "the model answered X" check reads the session log's assistant messages (or its tool calls), never the
// transcript: the transcript also shows the prompt. Replies ask for a computed answer the prompt does not contain.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { composer, paneState, send, sessionId, sleep, stopButton, switchModel, until, waitIdle } from '../lib/app.mjs'
import { activate, called, computed, installedReply, numberRe, openWorkspaceSession, prompt, resultsOk, said, transcript } from './common.mjs'

export { installedReply }

export const meta = {
  id: 'L12', title: 'Backport smoke with AIDLC on',
  proves: 'upstream takes still work with AIDLC on',
  needs: [], minutes: 20,
  server: { faultProxy: true, secondModelWindow: 180000, secondModelMaxTokens: 8192 },
}
/** The second route's display name in the model menu (config/cordis.patch.yml: "DeepSeek: DeepSeek V4.1 Flash"). */
export const SECOND_MODEL = /DeepSeek V4\.1 Flash$/u
/**
 * Did a request run on the second route? `m` is the model of a request/context record, `secondId` the second model
 * id of the rig's model route (lanes.json "model".secondId; a provider prefix before the last "/" is not compared,
 * so another route to the same model passes). Pure.
 */
export const onSecondModel = (m, secondId = 'deepseek/deepseek-v4.1-flash') => { const tail = String(secondId).split('/').pop(); return tail.length > 0 && (String(m) === tail || String(m).endsWith(`/${tail}`)) }
/** Workspace folder of the generated files the first model reads before the switch. */
export const FILLER_DIR = 'ledger'
/** The read tool's whole-output cap (packages/fs/tool-fs read-render.ts READ_MAX_BYTES). */
export const READ_CAP = 50 * 1024
const WORDS = ('amber basin cedar delta ember fable glade harbor island juniper kestrel lantern meadow nectar orchard pebble '
  + 'quarry raven saddle timber umber valley willow yonder zephyr anchor bramble canyon dune estuary fern granite heron '
  + 'inlet jasper knoll lagoon marsh nettle oasis prairie quill reef sorrel thistle upland vista wharf alder birch copper '
  + 'drift elm flint grove hollow iris jetty kelp ledge moss north otter pine ridge').split(' ')
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

/**
 * Generated text files for the context fill before the model switch: `files` files of about `bytes` bytes each, made
 * of numbered lines of lowercase words (deterministic from `seed`), each ending with the line "END CODE <code>" where
 * the code (uppercase letters and digits, never a word of the body) proves the model read the file to its end.
 * Every file stays under READ_CAP even with the read tool's line numbers, so one read call returns it whole. Pure.
 * @returns {{ name: string, text: string, code: string }[]}
 */
export function fillerFiles(seed, { files = 6, bytes = 40000 } = {}) {
  let x = (Math.abs(Math.floor(Number(seed) || 0)) % 2147483646) + 1
  const next = () => { x = (x * 48271) % 2147483647; return x }
  const out = []
  const codes = new Set()
  for (let i = 1; i <= files; i++) {
    let code
    do { code = 'Q' + Array.from({ length: 7 }, () => CODE_CHARS[next() % CODE_CHARS.length]).join('') } while (codes.has(code))
    codes.add(code)
    const lines = []
    let size = 0
    for (let n = 1; size < bytes - 120; n++) {
      const words = Array.from({ length: 10 }, () => WORDS[next() % WORDS.length]).join(' ')
      const line = `line ${n} of part ${i}: ${words}`
      lines.push(line); size += line.length + 1
    }
    lines.push(`END CODE ${code}`)
    out.push({ name: `part-${i}.txt`, text: lines.join('\n') + '\n', code })
  }
  return out
}
/** A regex that matches only when every file's end code appears, in file order. Pure. */
export const codesRe = files => new RegExp(files.map(f => f.code).join('[\\s\\S]*?'), 'u')

/**
 * Did the session compact after `from` (epoch ms)? From its `compaction/` records: a `compaction/prune` (tool results
 * shadowed; its shadowedTokenCount is summed) or a `compaction/end` without an error counts. Errors
 * (`compaction/summary-error`, an end with data.error) are named in the detail. Pure.
 * @returns {{ ok: boolean, detail: string } | null} null when the records are unreadable.
 */
export function compactionAfter(recs, from) {
  if (!Array.isArray(recs)) return null
  const after = recs.filter(x => (x?.time ?? 0) >= from)
  const prunes = after.filter(x => x.type === 'compaction/prune')
  const ends = after.filter(x => x.type === 'compaction/end')
  const okEnds = ends.filter(x => !x.data?.error)
  const errors = after.filter(x => x.type === 'compaction/summary-error').length + ends.length - okEnds.length
  const shadowed = prunes.reduce((s, x) => s + (Number(x.data?.shadowedTokenCount) || 0), 0)
  const ok = prunes.length > 0 || okEnds.length > 0
  const detail = `${prunes.length} prune (${shadowed} tokens shadowed), ${okEnds.length} completed compaction, ${errors} error(s)`
  return { ok, detail: ok ? detail : `no compaction after the switch: ${detail}` }
}

const fault = (r, body) => fetch(`http://127.0.0.1:${r.cfg.proxy}/__rig/fault`, { method: 'POST', body: JSON.stringify(body) }).then(x => x.json())

export async function run(r) {
  const ws = await openWorkspaceSession(r, 'l12-smoke', r.fixture('js-units'))
  const sid = await sessionId(r.page)
  // 1. tool-heavy turn
  const q1 = computed(); const s1 = Date.now()
  const t1 = await prompt(r, `List the files in this workspace, read package.json and src/money.js, create notes.txt with one line per source file, then run "node --version" in the shell. End your reply with ${q1.ask}, as digits.`, { timeout: 300000 })
  r.check('tool-heavy turn finishes', t1 >= 0, '', { on: 'model' })
  await said(r, 'tool-heavy turn completes (the model gave the final answer)', numberRe(q1.answer), { since: s1, sid })
  const tools1 = await r.toolCalls({ since: s1, sid })
  if (tools1 === null) r.pending('tool-heavy turn used several tools', 'session log not readable', { on: 'script' })
  else r.check('tool-heavy turn used several tools', tools1.length >= 3, tools1.map(c => c.name).join(', '), { on: 'model' })
  // 2. steer during a job_output wait
  await send(r.page, 'Start "ping -n 25 127.0.0.1" as a background job, then wait for its output before you answer.')
  await until(async () => (await stopButton(r.page).count()) > 0, { timeout: 30000, every: 500 })
  await sleep(8000)
  const q2 = computed(Date.now() + 17); const ts = Date.now()
  await send(r.page, `Steer: stop waiting for the job and answer now with only ${q2.ask}, as digits.`)
  await waitIdle(r.page, { timeout: 300000, settle: 4000 })
  await said(r, 'steer during the job_output wait is admitted (the model answered the steer)', numberRe(q2.answer), { since: ts, sid })
  r.note(`steer answered within ${((Date.now() - ts) / 1000).toFixed(0)} s`)
  // 3. forced provider failure, then Continue
  await fault(r, { mode: 'status', status: 500, count: 6 })
  const q3 = computed(Date.now() + 29); const s3 = Date.now()
  await send(r.page, `Reply with only ${q3.ask}, as digits.`)
  await waitIdle(r.page, { timeout: 300000, settle: 4000 })
  await fault(r, { mode: 'off' })
  const cont = r.page.getByRole('button', { name: /^Continue/u }).last()
  const hasCont = await cont.count() > 0
  r.check('the failed turn offers Continue', hasCont, '', { on: 'product' })
  if (hasCont) { await cont.click(); await waitIdle(r.page, { timeout: 300000, settle: 4000 }) }
  await said(r, 'Continue completes the turn (the model answered after the failure)', numberRe(q3.answer), { since: s3, sid })
  // 4. model switch with compaction. The second route compacts at about window - maxTokens - 65536 estimated tokens
  // (start.ps1 -SecondModelWindow 180000 / -SecondModelMaxTokens 8192: about 106k). Steps 1-3 leave the root near
  // 69k, so the first model reads FILLER generated files first (each under the read tool's 50 KB cap, about 60k
  // estimated tokens in all); the switch then has to compact, and the next turn must run on the second model.
  const filler = fillerFiles(Date.now())
  mkdirSync(join(ws, FILLER_DIR), { recursive: true })
  for (const f of filler) writeFileSync(join(ws, FILLER_DIR, f.name), f.text)
  const sf = Date.now()
  const list = filler.map(f => `${FILLER_DIR}/${f.name}`).join(', ')
  const tf = await prompt(r, `Read each of these ${filler.length} files in full with the read tool, one call per file with no offset or limit (each is under 50 KB): ${list}. Do not use the shell or a search tool for this. Every file ends with a line "END CODE <code>". Reply with the ${filler.length} codes in file order, separated by spaces.`, { timeout: 300000 })
  r.check('context fill turn finishes', tf >= 0, '', { on: 'model' })
  await said(r, 'the model read every filler file to its end (all end codes, in order, in its answer)', codesRe(filler), { since: sf, sid })
  const sw0 = Date.now()
  const sw = await switchModel(r.page, SECOND_MODEL)
  r.check('model switch through the two-level model menu (trigger, "Model ...", the second model)', sw.ok, sw.ok ? `${sw.from} -> ${sw.to}` : sw.why, { on: 'product' })
  if (sw.ok) {
    const q4 = computed(Date.now() + 41); const s4 = Date.now()
    const t4 = await prompt(r, `Summarise what we did so far in two sentences, then end your reply with ${q4.ask}, as digits.`, { timeout: 300000 })
    r.check('turn after the model switch finishes', t4 >= 0, '', { on: 'model' })
    await said(r, 'the turn after the switch answered (the computed number in the reply)', numberRe(q4.answer), { since: s4, sid })
    const ctx = r.records('request/context', r.logPath(sid))
    const models = Array.isArray(ctx) ? ctx.filter(x => (x.time ?? 0) >= s4).map(x => String(x.data?.model ?? '')) : null
    if (models === null) r.pending('the turn after the switch ran on the other model', 'session log not readable', { on: 'script' })
    else r.check('the turn after the switch ran on the other model', models.length > 0 && models.every(m => onSecondModel(m, r.cfg.model?.secondId)), models.join(', '), { on: 'product' })
    const comp = compactionAfter(r.records('compaction/', r.logPath(sid)), sw0)
    if (comp === null) r.pending('the switch compacted the context', 'session log not readable', { on: 'script' })
    else r.check('the switch compacted the context (compaction records after the switch)', comp.ok, comp.detail, { on: 'product' })
    r.note(`compaction row in the transcript after the switch: ${/compact/iu.test(await transcript(r))}`)
  }
  // 5. subagent run
  const s5 = Date.now()
  const t5 = await prompt(r, 'Use a subagent to count the lines of src/csv.js and report the number back. Reply with the number only.', { timeout: 300000 })
  r.check('subagent turn finishes', t5 >= 0, '', { on: 'model' })
  await called(r, 'subagent run completes (the root called the agent tool)', /agent/iu, { since: s5, sid })
  // 6. an AIDLC turn on a new empty workspace. activate records "AIDLC set up from the setup card" from the card's
  // POST /api/aidlc/setup answer (status, code, message) and the pane reaching screen=pane, so a refused setup is
  // named here; the turn then has to see the kit installed (a non-error aidlc_status result, a reply that does not
  // negate "installed").
  await openWorkspaceSession(r, 'l12-aidlc')
  await activate(r, { apply: true })
  const sid6 = await sessionId(r.page)
  const s6 = Date.now()
  const t6 = await prompt(r, 'Call the aidlc_status tool once, then answer in one short sentence: is the AIDLC lifecycle installed and what is its current phase?', { timeout: 300000 })
  r.check('AIDLC turn finishes', t6 >= 0, '', { on: 'model' })
  await called(r, 'AIDLC turn called aidlc_status', /^aidlc_status$/u, { since: s6, sid: sid6 })
  await resultsOk(r, 'AIDLC turn: the aidlc_status result is not an error', /^aidlc_status$/u, { since: s6, sid: sid6 })
  // only the reply of the first turn: the host may start a goal run after it, whose rounds are other turns (L12-aw1)
  await said(r, 'AIDLC turn answered after the tool (installed)', installedReply, { since: s6, sid: sid6, untilTurnEnd: true })
  const p = await paneState(r.page)
  r.note(`pane after the AIDLC turn: ${JSON.stringify({ present: p.present, screen: p.screen, now: p.now?.kind })}`)
  await composer(r.page).waitFor({ timeout: 5000 })
}
