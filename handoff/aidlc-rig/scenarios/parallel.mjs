#!/usr/bin/env node
// The lane proof (RIG.md "Lanes"): one scenario on several lanes AT THE SAME TIME.
//   node scenarios/parallel.mjs L10 --lanes 1,2 [--quick] [--label "A23 lane proof"]
// Starts `scenarios/run.mjs <id> --lane <n>` for every lane at once (each takes its own lane lock, starts its own server,
// browser, home and profile, and stops them at the end), waits for all, reads every report's result block and writes
// `reports/parallel-<id>-<stamp>.md` at the rig root. PASS needs: every run PASS, every report in its own lane's
// folder on its own port, and the run windows overlapping (each run's [t0, t1] from its result block), so the lanes
// really ran side by side. Exit codes: 0 PASS, 1 otherwise, 2 when a lane was busy (nothing judged).
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { laneConfig, RIG_ROOT } from '../lib/lane.mjs'

/** The JSON of a report's `<!-- result ... -->` block, or null. Pure. */
export function parseResult(text) {
  const m = /<!-- result\r?\n([\s\S]*?)\r?\n-->/u.exec(String(text ?? ''))
  if (!m) return null
  try { return JSON.parse(m[1]) } catch { return null }
}

/** How long every window [t0, t1] was open at once (ms; 0 or less: they never all ran together). Pure. */
export function overlapMs(windows) {
  if (!windows.length || windows.some(w => !Number.isFinite(w?.t0) || !Number.isFinite(w?.t1))) return 0
  return Math.min(...windows.map(w => w.t1)) - Math.max(...windows.map(w => w.t0))
}

/**
 * The lane proof's verdict from each lane's run: `{ lane, exit, report (path or null), result (parsed or null) }`.
 * Pure. @returns {{ verdict: 'PASS'|'FAIL'|'LANE BUSY', reasons: string[], overlap: number }}
 */
export function judge(runs, expected = lane => laneConfig(lane)) {
  const reasons = []
  if (runs.some(x => x.exit === 2)) return { verdict: 'LANE BUSY', reasons: runs.filter(x => x.exit === 2).map(x => `lane ${x.lane} busy`), overlap: 0 }
  for (const x of runs) {
    const cfg = expected(x.lane)
    if (!x.result) { reasons.push(`lane ${x.lane}: no report result (exit ${x.exit})`); continue }
    if (x.result.verdict !== 'PASS') reasons.push(`lane ${x.lane}: ${x.result.verdict}`)
    if (x.result.lane !== x.lane) reasons.push(`lane ${x.lane}: the report names lane ${x.result.lane}`)
    if (x.result.port !== cfg.port) reasons.push(`lane ${x.lane}: port ${x.result.port}, expected ${cfg.port}`)
    const dir = cfg.reports.replace(/\\/gu, '/').toLowerCase()
    if (!String(x.report ?? '').replace(/\\/gu, '/').toLowerCase().startsWith(dir)) reasons.push(`lane ${x.lane}: report outside ${cfg.reports}`)
  }
  const ports = runs.map(x => x.result?.port).filter(Boolean)
  if (new Set(ports).size !== ports.length) reasons.push('two lanes reported the same port')
  const overlap = overlapMs(runs.map(x => x.result ?? {}))
  if (overlap <= 0) reasons.push('the runs did not overlap in time')
  return { verdict: reasons.length ? 'FAIL' : 'PASS', reasons, overlap }
}

function runOne(id, lane, { quick, label }) {
  return new Promise(resolve => {
    // --lock-wait 0: the proof needs the lanes side by side, so a held lane is reported at once, never waited for
    const args = [join(RIG_ROOT, 'scenarios', 'run.mjs'), id, '--lane', String(lane), '--label', `${label} (lane ${lane})`, '--lock-wait', '0', ...(quick ? ['--quick'] : [])]
    const child = spawn(process.execPath, args, { cwd: RIG_ROOT, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    const take = (chunk, err) => {
      const text = chunk.toString('utf8'); out += text
      for (const line of text.split(/\r?\n/u).filter(Boolean)) (err ? process.stderr : process.stdout).write(`[lane ${lane}] ${line}\n`)
    }
    child.stdout.on('data', c => take(c, false)); child.stderr.on('data', c => take(c, true))
    child.on('close', exit => {
      const report = /report (\S.*?\.md)\s*(?:\(|$)/mu.exec(out)?.[1] ?? null
      let result = null
      try { result = report ? parseResult(readFileSync(report, 'utf8')) : null } catch {}
      resolve({ lane, exit, report, result })
    })
  })
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2)
  const take = n => { const i = argv.indexOf('--' + n); if (i < 0) return undefined; const v = argv[i + 1]; argv.splice(i, 2); return v }
  const has = n => { const i = argv.indexOf('--' + n); if (i < 0) return false; argv.splice(i, 1); return true }
  const lanes = (take('lanes') ?? '1,2').split(',').map(Number)
  const label = take('label') ?? 'lane proof'
  const quick = has('quick')
  const id = argv[0]
  if (!id || lanes.some(n => !Number.isInteger(n)) || new Set(lanes).size !== lanes.length || lanes.length < 2) {
    console.error('usage: node scenarios/parallel.mjs <scenario> --lanes 1,2[,3] [--quick] [--label text]'); process.exit(1)
  }
  const runs = await Promise.all(lanes.map(n => runOne(id, n, { quick, label })))
  const j = judge(runs)
  const stamp = new Date().toISOString().replace(/[:.]/gu, '-').slice(0, 19)
  const dir = join(RIG_ROOT, 'reports'); mkdirSync(dir, { recursive: true })
  const file = join(dir, `parallel-${id}-${stamp}.md`)
  writeFileSync(file, [
    `# Lane proof: ${id}${quick ? ' (quick)' : ''} on lanes ${lanes.join(', ')} at the same time: ${j.verdict}`, '',
    `Overlap of the run windows: ${(j.overlap / 1000).toFixed(1)} s.`, '',
    '| Lane | Exit | Verdict | Port | Window | Report |', '|---|---|---|---|---|---|',
    ...runs.map(x => `| ${x.lane} | ${x.exit} | ${x.result?.verdict ?? '-'} | ${x.result?.port ?? '-'} | ${x.result ? `${new Date(x.result.t0).toISOString()} to ${new Date(x.result.t1).toISOString()}` : '-'} | ${x.report ?? '-'} |`),
    '', '## Reasons', ...(j.reasons.length ? j.reasons.map(x => `- ${x}`) : ['- none']), '',
    '<!-- result', JSON.stringify({ id, lanes, quick, verdict: j.verdict, overlap: j.overlap, runs: runs.map(x => ({ lane: x.lane, exit: x.exit, report: x.report, verdict: x.result?.verdict ?? null })) }), '-->', '',
  ].join('\n'))
  console.log(`lane proof ${id} on lanes ${lanes.join(', ')}: ${j.verdict} (overlap ${(j.overlap / 1000).toFixed(1)} s) report ${file}`)
  process.exit(j.verdict === 'PASS' ? 0 : j.verdict === 'LANE BUSY' ? 2 : 1)
}
