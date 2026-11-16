#!/usr/bin/env node
// Runs one live rig scenario (MASTER-PLAN F.2) on one lane:
//   node scenarios/run.mjs L5 [--lane 2] [--label "L5 first try"] [--evidence L5-aw1] [--held] [--quick] [--lock-wait <minutes>]
//   node scenarios/run.mjs --list
// It takes the lane's lock (or, with --held, trusts that the caller holds it), starts the lane's server fresh with the
// scenario's settings, runs the scenario, stops browser and server, releases the lock and prints the report path.
// A lane whose lock is held by a live process is waited for (looked at every 2 minutes, at most 40 minutes, or
// --lock-wait / RIG_LOCK_WAIT_MIN minutes; 0 gives up at once) and only then reported as busy (exit 2); a lock whose
// holder process is gone is taken over, and what that holder left running on the lane is stopped first (lib/lock.mjs).
// Lane 4 is the short-check lane (lanes.json role "fix"): it takes only a quick form or a scenario of at most 20
// minutes, and stops any run at 20 minutes; full scenarios run on lanes 1 to 3. Every run has a time cap on every
// lane: the scenario's meta.maxMinutes (L1: 60, L2: 125, L3: 70, L5: 120, L15: 45), else one and a half times its
// meta.minutes, rounded up (lib/scenario.mjs runCapMinutes); --list prints the cap of each scenario. A run stopped at
// its cap fails "scenario ran to the end", and its server and browser are stopped like after any other run.
// --evidence <name> (or RIG_EVIDENCE) writes the run's pictures and probe files to <rig>/shots/<name> (the folder the
// judges read) instead of the lane's shots/<run id>, from the first picture on, and puts a copy of the report there.
// --quick (or RIG_QUICK=1) asks a scenario that supports it (meta.quick) for its short form: the lane proof of RIG.md
// "Lanes" (scenarios/parallel.mjs); the report says QUICK and a quick PASS never stands for the full scenario.
// Before the lane is taken the run checks the machine (lib/scenario.mjs preflight: Python with zstandard, the browser,
// Playwright, the built CLI, pane client and dev probe, git, the model key); a miss ends the run as NOTRUN with
// nothing started.
// Exit codes: 0 PASS, 1 FAIL, 2 lane busy, 3 PENDING (a step could not be judged or was not exercised), 4 disk low,
// 5 NOTRUN (the machine misses something the rig needs, or integrations/aidlc was rebuilt under the run: fix that and
// run again).
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { laneFromArgs } from '../lib/lane.mjs'
import { LOCK_WAIT_MS } from '../lib/lock.mjs'
import { evidenceName, laneAccepts, runCapMinutes, runScenario, SCENARIO_DIR } from '../lib/scenario.mjs'

export function scenarioFiles() {
  return readdirSync(SCENARIO_DIR).filter(f => /^L\d{2}-[\w-]+\.mjs$/u.test(f)).sort()
}
/** One line of `--list` (pure): id, title, the packages the scenario needs beyond the base build, its length and its cap. */
export function listLine(meta, cfg) {
  const needs = meta.needs?.length ? `needs ${meta.needs.join(', ')}` : 'needs the base build'
  const cap = runCapMinutes(meta, cfg)
  return `${meta.id.padEnd(4)} ${meta.title}  [${needs}; about ${meta.minutes} min${cap === null ? '' : `, stopped at ${cap} min`}]`
}
export function findScenario(id) {
  const n = Number(String(id).replace(/^L/iu, ''))
  return scenarioFiles().find(f => Number(f.slice(1, 3)) === n) ?? null
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2)
  const cfg = laneFromArgs(argv)
  const take = n => { const i = argv.indexOf('--' + n); if (i < 0) return undefined; const v = argv[i + 1]; argv.splice(i, 2); return v }
  const has = n => { const i = argv.indexOf('--' + n); if (i < 0) return false; argv.splice(i, 1); return true }
  const label = take('label'); const held = has('held'); const quick = has('quick') || process.env.RIG_QUICK === '1'
  const evidence = take('evidence') ?? process.env.RIG_EVIDENCE
  if (evidence !== undefined && !evidenceName(evidence)) { console.error('--evidence takes a folder name of letters, digits, point, dash or underscore (for example L5-aw1)'); process.exit(1) }
  const waitMin = Number(take('lock-wait') ?? process.env.RIG_LOCK_WAIT_MIN ?? LOCK_WAIT_MS / 60000)
  if (!Number.isFinite(waitMin) || waitMin < 0) { console.error('--lock-wait takes a number of minutes (0 or more)'); process.exit(1) }
  if (has('list') || argv.length === 0) {
    for (const f of scenarioFiles()) { const m = await import(pathToFileURL(join(SCENARIO_DIR, f)).href); console.log(listLine(m.meta, cfg)) }
    process.exit(0)
  }
  const file = findScenario(argv[0])
  if (!file) { console.error(`no scenario ${argv[0]}`); process.exit(1) }
  const mod = await import(pathToFileURL(join(SCENARIO_DIR, file)).href)
  if (quick && !mod.meta.quick) { console.error(`${mod.meta.id} has no quick form (meta.quick)`); process.exit(1) }
  const fits = laneAccepts(mod.meta, cfg, { quick })
  if (!fits.ok) { console.error(fits.why); process.exit(1) }
  console.log(`running ${mod.meta.id}${quick ? ' (quick)' : ''} on lane ${cfg.lane} (port ${cfg.port})`)
  const res = await runScenario(mod, cfg, { label, skipLock: held, quick, lockWaitMs: waitMin * 60000, evidence })
  console.log(`${mod.meta.id}: ${res.verdict}${res.file ? ` report ${res.file}` : ''}${res.holder ? ` (${res.holder})` : ''}`)
  process.exit(res.verdict === 'PASS' ? 0 : res.verdict === 'LANE BUSY' ? 2 : res.diskLow ? 4 : res.verdict === 'PENDING' ? 3 : res.verdict === 'NOTRUN' ? 5 : 1)
}
