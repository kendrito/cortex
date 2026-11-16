/**
 * The campaign store on a real file system with links planted in the workspace (R4-2, store half):
 * a link or directory junction at `.cortex`, at `.cortex/aidlc/campaigns`, at the campaign folder,
 * at a sub-folder or at the tool cache sends nothing outside the workspace; nothing appears in or
 * disappears from the outside folder, and the call fails with a plain reason. On Windows the folder
 * links are junctions (no privilege needed); a file link is skipped where it cannot be made.
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { LedgerEvent } from '../../src/campaign/ledger.js'
import type { FsLike } from '../../src/campaign/store.js'
import { CampaignStore, UnsafeFolderError, cacheDir, campaignDir, ensureCacheIgnore, folderProblem, nodeFs } from '../../src/campaign/store.js'

/** A fresh workspace and a folder outside it that holds one file the store must never touch. */
function setup(): { root: string; ws: string; outside: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'campaign-links-'))
  const ws = join(root, 'ws')
  const outside = join(root, 'outside')
  mkdirSync(ws, { recursive: true })
  mkdirSync(outside, { recursive: true })
  writeFileSync(join(outside, 'keep.tmp-1-1'), 'a temp-named file outside: never removed')
  return { root, ws, outside, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

/** A folder link: a junction on Windows, a directory symbolic link elsewhere. */
function linkFolder(target: string, at: string): void {
  symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir')
}

/** Remove a folder link itself, never what it points to. */
function unlinkFolder(at: string): void {
  if (process.platform === 'win32') rmdirSync(at)
  else unlinkSync(at)
}

const EVENT: LedgerEvent = { ts: '2026-11-15T10:00:00.000Z', unit: 'u', from: 'queued', to: 'captured', actor: 'engine', attempt: 0, note: null, evidenceRef: null }

const untouched = (outside: string): void => {
  assert.deepEqual(readdirSync(outside), ['keep.tmp-1-1'], 'nothing appeared in or disappeared from the outside folder')
}

const refused = (error: unknown): boolean => error instanceof UnsafeFolderError && /is a link, not a folder of the workspace|leads to a place outside the workspace/u.test(error.message) && /Nothing was written there/u.test(error.message)

test('store links: a plain workspace opens, writes and appends as before', async () => {
  const { ws, outside, cleanup } = setup()
  try {
    const store = new CampaignStore(campaignDir(ws, 'c1'))
    assert.equal(store.workspace, ws)
    await store.open()
    await store.writeJson('campaign.json', { v: 1 })
    await store.writeEvidence('geom::f0', { v: 1 })
    await store.append([EVENT])
    assert.deepEqual(JSON.parse(readFileSync(join(campaignDir(ws, 'c1'), 'campaign.json'), 'utf8')), { v: 1 })
    assert.ok(existsSync(join(campaignDir(ws, 'c1'), 'evidence')))
    assert.equal(await ensureCacheIgnore(ws), true)
    assert.equal(await folderProblem(nodeFs, ws, join(ws, '.cortex', 'aidlc', 'cache', 'harness')), null, 'a folder not made yet is no problem')
    untouched(outside)
  } finally {
    cleanup()
  }
})

for (const at of [['.cortex'], ['.cortex', 'aidlc'], ['.cortex', 'aidlc', 'campaigns'], ['.cortex', 'aidlc', 'campaigns', 'c1']]) {
  test(`store links: a link at ${at.join('/')} is refused at open, before anything is created, written or removed`, async () => {
    const { ws, outside, cleanup } = setup()
    try {
      mkdirSync(join(ws, ...at.slice(0, -1)), { recursive: true })
      linkFolder(outside, join(ws, ...at))
      const store = new CampaignStore(campaignDir(ws, 'c1'))
      await assert.rejects(store.open(), refused)
      await assert.rejects(store.writeJson('campaign.json', { v: 1 }), refused)
      untouched(outside)
    } finally {
      cleanup()
    }
  })
}

test('store links: a campaign folder or sub-folder replaced by a link after open is refused at the next write', async () => {
  const { ws, outside, cleanup } = setup()
  try {
    const dir = campaignDir(ws, 'c1')
    const store = new CampaignStore(dir)
    await store.open()
    // a sub-folder swapped for a link
    rmSync(join(dir, 'evidence'), { recursive: true, force: true })
    linkFolder(outside, join(dir, 'evidence'))
    await assert.rejects(store.writeEvidence('geom::f0', { v: 1 }), refused)
    untouched(outside)
    // the whole campaign folder swapped for a link
    unlinkFolder(join(dir, 'evidence'))
    rmSync(dir, { recursive: true, force: true })
    linkFolder(outside, dir)
    await assert.rejects(store.writeJson('plan.json', { v: 1 }), refused)
    await assert.rejects(store.writeText('design.md', '# design\n'), refused)
    await assert.rejects(store.append([EVENT]), refused)
    await assert.rejects(store.open(), refused, 'open never removes the temp-named files behind the link')
    untouched(outside)
  } finally {
    cleanup()
  }
})

test('store links: the tool cache folder as a link is refused, and no ignore file is written outside', async () => {
  const { ws, outside, cleanup } = setup()
  try {
    mkdirSync(join(ws, '.cortex', 'aidlc'), { recursive: true })
    linkFolder(outside, join(ws, '.cortex', 'aidlc', 'cache'))
    await assert.rejects(ensureCacheIgnore(ws), refused)
    assert.match((await folderProblem(nodeFs, ws, cacheDir(ws, 'harness')))!, /"\.cortex\/aidlc\/cache" is a link, not a folder of the workspace/u)
    untouched(outside)
  } finally {
    cleanup()
  }
})

test('store links: the ledger as a file link is never appended through', async t => {
  const { ws, outside, cleanup } = setup()
  try {
    const dir = campaignDir(ws, 'c1')
    const store = new CampaignStore(dir)
    await store.open()
    const victim = join(outside, 'profile.txt')
    writeFileSync(victim, 'outside\n')
    try { symlinkSync(victim, join(dir, 'units.jsonl'), 'file') } catch {
      t.skip('a file link cannot be made here without a privilege')
      return
    }
    await assert.rejects(store.append([EVENT]), UnsafeFolderError)
    assert.equal(readFileSync(victim, 'utf8'), 'outside\n')
    // a whole-file write replaces the link itself (temp then rename), never the file behind it
    symlinkSync(victim, join(dir, 'summary.json'), 'file')
    await store.writeJson('summary.json', { v: 1 })
    assert.equal(readFileSync(victim, 'utf8'), 'outside\n')
  } finally {
    cleanup()
  }
})

test('store links: a link planted at the temp name between the check and the write is never followed (H4-4)', async () => {
  const { ws, outside, cleanup } = setup()
  try {
    // the exclusive create itself
    const taken = join(ws, 'taken.txt')
    writeFileSync(taken, 'first')
    await assert.rejects(nodeFs.writeNew!(taken, 'second'), (error: unknown) => (error as NodeJS.ErrnoException).code === 'EEXIST')
    assert.equal(readFileSync(taken, 'utf8'), 'first')
    // a folder link to the outside appears at the temp name just before the create
    let plant = 0
    const planted: string[] = []
    const fs: FsLike = {
      ...nodeFs,
      writeNew: async (path, data) => {
        if (plant > 0) {
          plant--
          linkFolder(outside, path)
          planted.push(path)
        }
        await nodeFs.writeNew!(path, data)
      },
    }
    const store = new CampaignStore(campaignDir(ws, 'c1'), fs)
    await store.open()
    plant = 2
    await store.writeJson('campaign.json', { v: 2 })
    assert.deepEqual(JSON.parse(readFileSync(join(campaignDir(ws, 'c1'), 'campaign.json'), 'utf8')), { v: 2 }, 'the write lands through a fresh temp name')
    assert.equal(planted.length, 2)
    untouched(outside)
    plant = 1
    assert.equal(await ensureCacheIgnore(ws, fs), true)
    untouched(outside)
    for (const link of planted) unlinkFolder(link)
    untouched(outside)
  } finally {
    cleanup()
  }
})

test('store links: a workspace reached through a link of its own still works (real paths are compared)', async () => {
  const { root, ws, outside, cleanup } = setup()
  try {
    const via = join(root, 'via')
    linkFolder(ws, via)
    const store = new CampaignStore(campaignDir(via, 'c1'))
    await store.open()
    await store.writeJson('campaign.json', { v: 1 })
    assert.ok(existsSync(join(ws, '.cortex', 'aidlc', 'campaigns', 'c1', 'campaign.json')))
    untouched(outside)
  } finally {
    cleanup()
  }
})
