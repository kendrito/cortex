// "The person switched AIDLC off" is folded in three places: the contract's live fold
// (src/contract/live.ts `foldLive`: `active`), the loop's switch (src/host/loop/detect.ts
// `foldSwitch`: `off`, with its own read of the stored log) and the runtime's `userOff` set
// (src/host/runtime.ts). Nothing else fails when one of them drifts, so this suite folds the same
// random logs through the first two and checks them against one plain rule after every event
// (hand-off review round 2, R2-10). The lasting form needs a live run: the contract's `AidlcLive`
// gets `offBy` and the two other folds are deleted (build/requests/A11.md).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { foldLive, INITIAL_LIVE } from '../../src/contract/live.js'
import type { LiveEvent } from '../../src/contract/live.js'
import type { AidlcLive } from '../../src/contract/index.js'
import { foldSwitch, personSwitchedOff } from '../../src/host/loop/detect.js'
import type { SwitchFold } from '../../src/host/loop/detect.js'

/** A small seeded generator (mulberry32): the sequences are the same on every run. */
function random(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** What the last switch said: on or off, and who said it (a command is the person). */
interface Said { on: boolean; by: 'user' | 'auto' }

/** One step of a log: its events (a record, or a command pair) and what it says, or null when it moves nothing. */
function step(next: () => number, id: number): { events: LiveEvent[]; said: Said | null } {
  const pick = next()
  const on = next() < 0.5
  if (pick < 0.45) {
    const by = next() < 0.6 ? 'user' as const : 'auto' as const
    return { events: [{ type: 'plugin:aidlc/activate', ignorable: true, time: id, data: { on, by, reason: next() < 0.5 ? null : 'a reason' } }], said: { on, by } }
  }
  if (pick < 0.85) {
    // `/aidlc on|off` as an older build stored it: the run, then its done (a success, or a failure that moves nothing).
    const success = next() < 0.8
    const commandId = next() < 0.5 ? `c${String(id)}` : id
    return {
      events: [
        { type: 'command/run', time: id, data: { name: 'aidlc', args: on ? ' on ' : 'OFF', commandId } },
        { type: 'command/done', time: id, data: { commandId, kind: success ? 'success' : 'error' } },
      ],
      said: success ? { on, by: 'user' } : null,
    }
  }
  if (pick < 0.9) return { events: [{ type: 'command/run', time: id, data: { name: 'aidlc', args: 'status', commandId: `c${String(id)}` } }, { type: 'command/done', time: id, data: { commandId: `c${String(id)}`, kind: 'success' } }], said: null }
  if (pick < 0.95) return { events: [{ type: 'command/run', time: id, data: { name: 'goal', args: 'off', commandId: `c${String(id)}` } }, { type: 'command/done', time: id, data: { commandId: `c${String(id)}`, kind: 'success' } }], said: null }
  // A record that is not ignorable, or not valid, moves neither fold.
  return next() < 0.5
    ? { events: [{ type: 'plugin:aidlc/activate', ignorable: false, time: id, data: { on, by: 'user', reason: null } }], said: null }
    : { events: [{ type: 'plugin:aidlc/activate', ignorable: true, time: id, data: { on, by: 'nobody', reason: null } }], said: null }
}

test('the switch of the loop and the live fold of the contract agree after every event of 2,000 random logs of activation records and /aidlc on|off pairs', () => {
  const next = random(20261115)
  let events = 0
  for (let log = 0; log < 2000; log++) {
    let live: AidlcLive = INITIAL_LIVE
    const fold: SwitchFold = { off: false, pending: new Map() }
    const all: LiveEvent[] = []
    let said: Said | null = null
    const length = 1 + Math.floor(next() * 24)
    for (let i = 0; i < length; i++) {
      const made = step(next, log * 100 + i)
      for (const event of made.events) {
        live = foldLive(live, event)
        foldSwitch(fold, event)
        all.push(event)
        events += 1
        // The two folds never contradict each other, also between a command and its done.
        assert.ok(!(fold.off && live.active), `log ${String(log)} event ${String(i)}: the loop says the person switched AIDLC off while the live state is on`)
      }
      if (made.said !== null) said = made.said
      // The one rule both follow: the newest switch decides; off counts as the person's only when the person made it.
      const where = `log ${String(log)} step ${String(i)} after ${JSON.stringify(made.events.at(-1))}`
      assert.equal(live.active, said !== null && said.on, `live.active, ${where}`)
      assert.equal(fold.off, said !== null && !said.on && said.by === 'user', `foldSwitch off, ${where}`)
    }
    // The whole-log reader (the stored-log read of the loop) says the same as the event-by-event fold.
    assert.equal(personSwitchedOff(all), fold.off, `log ${String(log)}`)
  }
  assert.ok(events > 20_000, String(events))
})
