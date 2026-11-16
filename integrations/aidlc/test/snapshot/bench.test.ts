/**
 * MASTER-PLAN D.2 "Tier 1 rebuild: 30 ms for 40 tasks; incremental (only changed files re-parsed,
 * by mtime and size)". Measured on the real file system with a 40-task workspace written into a
 * temporary folder (deleted afterwards). Like the pane benchmarks (D.1), the test fails only above
 * twice the budget, so a busy machine does not turn noise into a failure; the measured numbers
 * are printed as test diagnostics for the runner's report.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { SnapshotBuilder, nodeWorkspaceFs } from '../../src/snapshot/index.js'
import { generalKit, syntheticWorkspace } from '../fixtures/workspaces/general.js'
import { assertValidBody, host, later } from './helpers.js'

const BUDGET_MS = 30

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]!
}

test('tier 1 rebuild of a 40-task workspace: full read, then incremental rebuilds within the D.2 budget', async t => {
  const root = mkdtempSync(join(tmpdir(), 'aidlc-a05-bench-'))
  try {
    const files = syntheticWorkspace(40)
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true })
      writeFileSync(join(root, path), text)
    }
    const builder = new SnapshotBuilder({ root, fs: nodeWorkspaceFs() })
    const kit = generalKit()
    const first = await builder.refresh(kit, host())
    assertValidBody(first.body)
    assert.equal(first.body.tasks!.length, 40)
    assert.equal(first.parsed, Object.keys(files).length)

    // Warm-up, then an unchanged rebuild: nothing is parsed.
    await builder.refresh(kit, host({ at: later(1) }))
    const idle = await builder.refresh(kit, host({ at: later(2) }))
    assert.equal(idle.parsed, 0)
    assert.equal(idle.changed, false)

    const taskPaths = Object.keys(files).filter(path => path.startsWith('aidlc/tasks/'))
    const times: number[] = []
    for (let i = 0; i < 15; i++) {
      const path = taskPaths[i % taskPaths.length]!
      const full = join(root, path)
      writeFileSync(full, files[path]!.replace(/^# Task (\d+): (.*)$/mu, `# Task $1: $2, edit ${String(i)}`))
      // Some file systems keep a coarse modification time; move it on explicitly.
      const stamp = new Date(Date.now() + (i + 1) * 2000)
      utimesSync(full, stamp, stamp)
      const result = await builder.refresh(kit, host({ at: later(10 + i) }))
      assert.equal(result.parsed, 1, `rebuild ${String(i)} parsed only the changed file`)
      assert.equal(result.changed, true)
      times.push(result.ms)
    }
    const fullStart = performance.now()
    await new SnapshotBuilder({ root, fs: nodeWorkspaceFs() }).refresh(kit, host())
    const fullMs = performance.now() - fullStart
    const incremental = median(times)
    t.diagnostic(`incremental rebuild median ${incremental.toFixed(2)} ms, max ${Math.max(...times).toFixed(2)} ms; cold full build ${fullMs.toFixed(2)} ms (budget ${String(BUDGET_MS)} ms)`)
    assert.ok(incremental < BUDGET_MS * 2, `incremental median ${incremental.toFixed(2)} ms is over twice the ${String(BUDGET_MS)} ms budget`)
    // The D.2 line item itself: a full (cold) tier 1 rebuild of the 40-task workspace.
    assert.ok(fullMs < BUDGET_MS * 2, `cold full build ${fullMs.toFixed(2)} ms is over twice the ${String(BUDGET_MS)} ms budget`)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
