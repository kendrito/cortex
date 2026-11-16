import assert from 'node:assert/strict'
import { validatePaneInput } from '../../src/contract/index.js'
import type { PaneInput, Validation } from '../../src/contract/index.js'
import { DEV_SESSION_ID, Player, toSnapshot, toTree } from '../../src/pane/dev/index.js'
import type { Options, Timers } from '../../src/pane/dev/index.js'
import { MODEL } from '../../src/pane/dev/mock.js'

export const problems = (result: Validation<unknown>): string[] => (result.ok ? [] : result.problems)

/** The pane input of a player, as the fake source publishes it (without throttling or sharing). */
export function inputOf(p: Player, rev = 1, fullscreen = false): PaneInput {
  const r = p.run
  return {
    snapshot: toSnapshot(p, rev), tree: toTree(p),
    session: { id: DEV_SESSION_ID, title: r !== null ? r.title : 'Export job timeouts', running: r !== null && !r.finished && r.orch.status === 'running', modelLabel: MODEL },
    host: { fullscreen, visible: true, reducedMotion: false },
  }
}

export function assertValid(p: Player, label: string): PaneInput {
  const input = inputOf(p)
  assert.deepEqual(problems(validatePaneInput(input)), [], label)
  return input
}

/** Plays a whole live scenario step by step, approving at every human gate; calls `each` after every step. */
export function playAll(p: Player, each: (step: number) => void, wallPerStep = 600): void {
  let wall = 0; let guard = 0
  while (!p.atEnd && guard++ < 500) {
    wall += wallPerStep; p.setNow(wall)
    const out = p.applyStep()
    each(p.run!.step)
    if (out.wait) { p.approve(); each(p.run!.step) }
  }
  assert.ok(guard < 500, 'the script ends')
}

export function player(opts: Partial<Options> = {}): Player { return new Player(opts) }

/** Deterministic timers for the source: `advance(ms)` runs every due callback in time order. */
export class FakeTimers implements Timers {
  t = 0
  private seq = 0
  private queue = new Map<number, { at: number; fn: () => void }>()
  now(): number { return this.t }
  setTimeout(fn: () => void, ms: number): unknown { const id = ++this.seq; this.queue.set(id, { at: this.t + Math.max(0, ms), fn }); return id }
  clearTimeout(handle: unknown): void { this.queue.delete(handle as number) }
  advance(ms: number): void {
    const end = this.t + ms
    for (;;) {
      let next: [number, { at: number; fn: () => void }] | undefined
      for (const e of this.queue) if (e[1].at <= end && (next === undefined || e[1].at < next[1].at || (e[1].at === next[1].at && e[0] < next[0]))) next = e
      if (next === undefined) break
      this.queue.delete(next[0]); this.t = Math.max(this.t, next[1].at); next[1].fn()
    }
    this.t = end
  }
  get size(): number { return this.queue.size }
}
