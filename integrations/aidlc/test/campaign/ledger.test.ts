import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { foldLedger, readEvent, recover, staleEvents, applyEvent, initialFold } from '../../src/campaign/ledger.js'
import type { LedgerEvent } from '../../src/campaign/ledger.js'
import { CACHE_IGNORE, CampaignStore, cacheDir, campaignDir, ensureCacheIgnore, inside } from '../../src/campaign/store.js'
import { MemoryFs, at } from './helpers.js'

const ev = (minute: number, unit: string, from: LedgerEvent['from'], to: LedgerEvent['to'], actor = 'tr1', note: string | null = null, round?: number): LedgerEvent =>
  ({ ts: at(minute), unit, from, to, actor, attempt: 1, note, evidenceRef: null, ...(round !== undefined ? { round } : {}) })
const jsonl = (events: LedgerEvent[]): string => events.map(e => JSON.stringify(e)).join('\n') + '\n'

test('the fold applies valid transitions in order, keeps the last durable state and counts what it skips', () => {
  const events = [
    ev(1, 'u1', 'queued', 'captured', 'ta1'),
    ev(2, 'u1', 'captured', 'translating'),
    ev(3, 'u1', 'translating', 'compiling', 'tr1', null, 1),
    ev(4, 'u1', 'compiling', 'compiling', 'tr1', 'Repair round 2 of 6', 2),
    ev(5, 'u1', 'compiling', 'equivalence', 'v1'),
    ev(6, 'u1', 'equivalence', 'reviewing', 'rv1'),
    ev(7, 'u1', 'reviewing', 'verified', 'rv1'),
    ev(8, 'u2', 'queued', 'captured', 'ta1'),
    ev(9, 'u2', 'queued', 'translating'),          // conflict: u2 is captured, not queued
    ev(10, 'u3', 'queued', 'verified'),            // not an allowed transition
    ev(11, 'nope', 'queued', 'captured'),          // not a planned unit
  ]
  const text = jsonl(events) + '{"ts": "broken\n' + 'not json at all\n'
  const fold = foldLedger(['u1', 'u2', 'u3'], text, at(0))
  assert.equal(fold.applied, 8)
  assert.equal(fold.conflicts, 3)
  assert.equal(fold.skipped, 2)
  const u1 = fold.units.get('u1')!
  assert.equal(u1.state, 'verified')
  assert.equal(u1.durable, 'verified')
  assert.equal(u1.verifiedAt, at(7))
  assert.equal(u1.actor, null)
  assert.equal(fold.units.get('u2')!.state, 'captured')
  assert.equal(fold.units.get('u3')!.state, 'queued')
  assert.deepEqual(fold.verifications, [at(7)])
})

test('a compiling unit records its repair round; in-flight units have their worker', () => {
  const fold = foldLedger(['u'], jsonl([ev(1, 'u', 'queued', 'captured'), ev(2, 'u', 'captured', 'translating', 'tr7'), ev(3, 'u', 'translating', 'compiling', 'tr7', null, 1), ev(4, 'u', 'compiling', 'compiling', 'tr7', null, 3)]), at(0))
  const u = fold.units.get('u')!
  assert.equal(u.round, 3)
  assert.equal(u.actor, 'tr7')
  assert.equal(u.durable, 'captured')
})

test('recovery after a restart: an in-flight unit without a live worker returns to its last durable state', () => {
  const fold = foldLedger(['a', 'b', 'c'], jsonl([
    ev(1, 'a', 'queued', 'captured'), ev(2, 'a', 'captured', 'translating', 'tr1'), ev(3, 'a', 'translating', 'compiling', 'tr1', null, 1),
    ev(4, 'b', 'queued', 'captured'), ev(5, 'b', 'captured', 'translating', 'tr2'),
    ev(6, 'c', 'queued', 'captured'),
  ]), at(0))
  const events = recover(fold, new Set(['tr2']), at(30))
  assert.equal(events.length, 1)
  assert.deepEqual([events[0]!.unit, events[0]!.from, events[0]!.to], ['a', 'compiling', 'captured'])
  for (const e of events) assert.ok(applyEvent(fold, e))
  assert.equal(fold.units.get('a')!.state, 'captured')
  assert.equal(fold.units.get('b')!.state, 'translating', 'b keeps its live worker')
  assert.equal(fold.units.get('c')!.state, 'captured')
})

test('a changed source hash marks a started unit stale; a queued unit only moves its hash', () => {
  const fold = foldLedger(['a', 'b', 'c'], jsonl([ev(1, 'a', 'queued', 'captured'), ev(2, 'a', 'captured', 'translating'), ev(3, 'a', 'translating', 'compiling'), ev(4, 'a', 'compiling', 'equivalence'), ev(5, 'a', 'equivalence', 'reviewing'), ev(6, 'a', 'reviewing', 'verified'), ev(7, 'b', 'queued', 'captured')]), at(0))
  const planned = new Map([['a', 'h1'], ['b', 'h2'], ['c', 'h3']])
  const current = new Map([['a', 'h1x'], ['b', 'h2'], ['c', 'h3x']])
  const events = staleEvents(fold, planned, current, at(20))
  assert.deepEqual(events.map(e => [e.unit, e.from, e.to]), [['a', 'verified', 'stale']])
  applyEvent(fold, events[0]!)
  assert.equal(fold.units.get('a')!.verifiedAt, null)
  assert.ok(applyEvent(fold, ev(21, 'a', 'stale', 'queued', 'engine')))
})

test('readEvent refuses malformed records', () => {
  assert.equal(readEvent({ ts: 'x', unit: 'u', from: 'queued', to: 'captured', actor: 'a', attempt: 0 }), null)
  assert.equal(readEvent({ ts: at(1), unit: '', from: 'queued', to: 'captured', actor: 'a', attempt: 0 }), null)
  assert.equal(readEvent({ ts: at(1), unit: 'u', from: 'queued', to: 'done', actor: 'a', attempt: 0 }), null)
  assert.equal(readEvent({ ts: at(1), unit: 'u', from: 'queued', to: 'captured', actor: 'a', attempt: -1 }), null)
  assert.ok(readEvent({ ts: at(1), unit: 'u', from: 'queued', to: 'captured', actor: 'a', attempt: 0, note: 'x'.repeat(900) })!.note!.length <= 400)
  assert.equal(initialFold(['a'], at(0)).units.get('a')!.state, 'queued')
})

test('store: a crash between the temp write and the rename leaves the previous file intact, and open cleans up', async () => {
  const fs = new MemoryFs()
  const dir = campaignDir('/ws', 'camp 1')
  const store = new CampaignStore(dir, fs)
  await store.open()
  assert.ok(fs.files.get(`${dir.split('\\').join('/')}/.gitignore`)?.includes('!summary.json'))
  await store.writeJson('summary.json', { v: 1, n: 1 })
  fs.failRename = true
  await assert.rejects(store.writeJson('summary.json', { v: 1, n: 2 }), /crash/u)
  // the temp file stayed behind only if the cleanup itself failed; simulate a hard crash leaving one
  await fs.writeFile(`${dir}/summary.json.tmp-123-9`, '{"v":1,"n":3}')
  fs.failRename = false
  const reopened = new CampaignStore(dir, fs)
  const { removedTemps } = await reopened.open()
  assert.equal(removedTemps, 1)
  assert.deepEqual(await reopened.readJson('summary.json'), { v: 1, n: 1 })
  assert.ok(![...fs.files.keys()].some(k => /\.tmp-/u.test(k)))
})

test('store: a taken temp name is stepped over, never written through or removed (H4-4)', async () => {
  /** Plants a file at the temp name just before the exclusive create, the first `plant` times. */
  class Planting extends MemoryFs {
    plant = 0
    readonly planted: string[] = []
    override async writeNew(path: string, data: string): Promise<void> {
      if (this.plant > 0) {
        this.plant--
        this.planted.push(path)
        await this.writeFile(path, 'planted')
      }
      await super.writeNew(path, data)
    }
  }
  const fs = new Planting()
  const dir = '/ws/.cortex/aidlc/campaigns/c'
  const store = new CampaignStore(dir, fs)
  await store.open()
  await store.writeJson('summary.json', { v: 1, n: 1 })
  fs.plant = 3
  await store.writeJson('summary.json', { v: 1, n: 2 })
  assert.deepEqual(await store.readJson('summary.json'), { v: 1, n: 2 }, 'the write lands through a fresh temp name')
  assert.equal(fs.planted.length, 3)
  for (const path of fs.planted) assert.equal(await fs.readFile(path), 'planted', 'what sat at a temp name is neither overwritten nor removed')
  // every name taken: the write fails and the file keeps its content
  fs.plant = 50
  await assert.rejects(store.writeJson('summary.json', { v: 1, n: 3 }), /EEXIST/u)
  assert.equal(fs.planted.length, 3 + 8, 'eight names are tried, then the write gives up')
  assert.deepEqual(await store.readJson('summary.json'), { v: 1, n: 2 })
  fs.plant = 2
  assert.equal(await ensureCacheIgnore('/ws', fs), true, 'the cache ignore file uses the same temp write')
  assert.equal(await fs.readFile('/ws/.cortex/aidlc/cache/.gitignore'), CACHE_IGNORE)
})

test('store: a torn ledger line (crash mid-append) is skipped by the fold and the next append starts a fresh line', async () => {
  const fs = new MemoryFs()
  const store = new CampaignStore('/ws/.cortex/aidlc/campaigns/c', fs)
  await store.open()
  await store.append([ev(1, 'u', 'queued', 'captured')])
  fs.failAppendAfter = 1
  await assert.rejects(store.append([ev(2, 'u', 'captured', 'translating')]), /crash/u)
  fs.failAppendAfter = null
  const restarted = new CampaignStore('/ws/.cortex/aidlc/campaigns/c', fs)
  await restarted.append([ev(3, 'u', 'captured', 'translating', 'tr9')])
  const fold = foldLedger(['u'], await restarted.readLedger(), at(0))
  assert.equal(fold.skipped, 1, 'the torn half line')
  assert.equal(fold.units.get('u')!.state, 'translating')
  assert.equal(fold.units.get('u')!.actor, 'tr9')
})

test('store: paths stay inside the campaign folder and the workspace', async () => {
  const store = new CampaignStore('/ws/.cortex/aidlc/campaigns/c', new MemoryFs())
  await assert.rejects(store.writeText('../../../../escape.txt', 'x'), /escapes/u)
  assert.equal(inside('/ws', '/ws/.cortex/aidlc/cache/cargo'), true)
  assert.equal(inside('/ws', '/elsewhere'), false)
  assert.equal(CampaignStore.evidenceRef('geom::orient2d'), 'evidence/geom%3A%3Aorient2d.json')
})

test('store: the workspace cache folder gets its own ignore file (temp then rename), written once', async () => {
  const fs = new MemoryFs()
  assert.equal(await ensureCacheIgnore('/ws', fs), true)
  assert.equal(fs.files.get('/ws/.cortex/aidlc/cache/.gitignore'), CACHE_IGNORE)
  assert.match(CACHE_IGNORE, /^\*$/mu, 'everything under the cache folder is ignored')
  assert.ok(fs.dirs.has('/ws/.cortex/aidlc/cache'))
  assert.ok(![...fs.files.keys()].some(k => /\.tmp-/u.test(k)), 'no temp file left behind')
  assert.equal(await ensureCacheIgnore('/ws', fs), false, 'already right: not rewritten')
  assert.ok(inside(join('/ws', '.cortex', 'aidlc', 'cache'), cacheDir('/ws', 'cargo')), 'every tool cache sits under the ignored folder')
  const failing = new MemoryFs()
  failing.failRename = true
  await assert.rejects(ensureCacheIgnore('/ws', failing), /crash between write and rename/u)
  assert.equal(failing.files.get('/ws/.cortex/aidlc/cache/.gitignore'), undefined)
})
