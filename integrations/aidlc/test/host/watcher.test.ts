// Watch debounce and watcher set (MASTER-PLAN A.3 Watching, D.2 "Watch debounce").
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Coalescer, WATCH_DEBOUNCE_MS, WATCH_MAX_WAIT_MS, watchTargets, WorkspaceWatcher } from '../../src/host/watcher.js'
import type { WatchFn } from '../../src/host/watcher.js'
import { manualClock } from './helpers.js'

test('a burst of 200 file events gives one rebuild, 300 ms after the last event', () => {
  const clock = manualClock()
  const runs: string[][] = []
  const coalescer = new Coalescer(paths => runs.push(paths), clock)
  for (let i = 0; i < 200; i++) { coalescer.note(`aidlc/tasks/task-${String(i % 7)}.md`); clock.advance(1) }
  assert.equal(runs.length, 0)
  clock.advance(WATCH_DEBOUNCE_MS)
  assert.equal(runs.length, 1)
  assert.equal(runs[0]!.length, 7)
  assert.equal(clock.pending(), 0)
})

test('steady churn still rebuilds at the 2 s maximum wait', () => {
  const clock = manualClock()
  const runs: number[] = []
  const coalescer = new Coalescer(() => runs.push(clock.now()), clock)
  const start = clock.now()
  for (let i = 0; i < 100; i++) { coalescer.note('aidlc/plans/p.md'); clock.advance(100) }
  assert.ok(runs.length >= 4 && runs.length <= 5, String(runs.length))
  assert.ok(runs[0]! - start <= WATCH_MAX_WAIT_MS)
  coalescer.dispose()
  assert.equal(clock.pending(), 0)
})

test('watch targets: the AIDLC folder, [paths] folders, the campaign ledger; no path outside', () => {
  const t = watchTargets('aidlc', { requirements: 'docs/requirements', design: '../outside' })
  assert.deepEqual(t.folders, ['aidlc', 'docs/requirements', '.cortex/aidlc/campaigns'])
  assert.ok(t.fallback.includes('aidlc/tasks'))
})

test('recursive watches where supported, per-directory otherwise; events reach the hub as paths', () => {
  const clock = manualClock()
  const opened: { path: string; recursive: boolean; listener: (event: string, file: string | null) => void }[] = []
  const recursiveOk: WatchFn = (path, options, listener) => { opened.push({ path, recursive: options.recursive, listener }); return { close() { /* nothing */ } } }
  const bursts: string[][] = []
  const watcher = new WorkspaceWatcher('C:/w', paths => bursts.push(paths), recursiveOk, clock)
  watcher.arm(watchTargets('aidlc', {}))
  assert.deepEqual(opened.map(o => `${o.path}:${String(o.recursive)}`), ['C:/w/:false', 'C:/w/aidlc:true', 'C:/w/.cortex/aidlc/campaigns:true'])
  opened[1]!.listener('change', 'tasks\\task-4-x.md')
  opened[0]!.listener('rename', 'node_modules')
  clock.advance(WATCH_DEBOUNCE_MS)
  assert.deepEqual(bursts, [['aidlc/tasks/task-4-x.md']])
  // Arming the same targets again keeps the watches.
  watcher.arm(watchTargets('aidlc', {}))
  assert.equal(opened.length, 3)

  const flat: typeof opened = []
  const noRecursive: WatchFn = (path, options, listener) => {
    if (options.recursive) throw Object.assign(new Error('recursive watch is not supported'), { code: 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM' })
    flat.push({ path, recursive: false, listener })
    return { close() { /* nothing */ } }
  }
  const fallback = new WorkspaceWatcher('C:/w', () => undefined, noRecursive, clock)
  fallback.arm(watchTargets('aidlc', {}))
  assert.equal(fallback.recursive, false)
  assert.ok(flat.some(o => o.path === 'C:/w/aidlc/tasks'))
  assert.ok(flat.some(o => o.path === 'C:/w/aidlc/reviews'))
  fallback.dispose()
  watcher.dispose()
})

test('a missing folder is armed again once it exists', () => {
  const clock = manualClock()
  let exists = false
  const opened: string[] = []
  const fn: WatchFn = (path, _options, _listener) => {
    if (path.endsWith('/aidlc') && !exists) throw Object.assign(new Error('no such folder'), { code: 'ENOENT' })
    opened.push(path)
    return { close() { /* nothing */ } }
  }
  const watcher = new WorkspaceWatcher('C:/w', () => undefined, fn, clock)
  watcher.arm(watchTargets('aidlc', {}))
  assert.ok(!opened.includes('C:/w/aidlc'))
  exists = true
  watcher.arm(watchTargets('aidlc', {}))
  assert.ok(opened.includes('C:/w/aidlc'))
  watcher.dispose()
})

test('reliable only when armed recursively with every target in place', () => {
  const clock = manualClock()
  const ok: WatchFn = () => ({ close() { /* nothing */ } })
  const watcher = new WorkspaceWatcher('C:/w', () => undefined, ok, clock)
  assert.equal(watcher.reliable, false, 'not armed yet')
  watcher.arm(watchTargets('aidlc', {}))
  assert.equal(watcher.reliable, true)
  watcher.dispose()
  assert.equal(watcher.reliable, false, 'closed')

  const flat: WatchFn = (_path, options) => {
    if (options.recursive) throw Object.assign(new Error('recursive watch is not supported'), { code: 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM' })
    return { close() { /* nothing */ } }
  }
  const fallback = new WorkspaceWatcher('C:/w', () => undefined, flat, clock)
  fallback.arm(watchTargets('aidlc', {}))
  assert.equal(fallback.reliable, false, 'the per-directory fallback misses new sub-folders')
  fallback.dispose()

  const missing: WatchFn = path => {
    if (path.endsWith('/aidlc')) throw Object.assign(new Error('no such folder'), { code: 'ENOENT' })
    return { close() { /* nothing */ } }
  }
  const partial = new WorkspaceWatcher('C:/w', () => undefined, missing, clock)
  partial.arm(watchTargets('aidlc', {}))
  assert.equal(partial.reliable, false, 'a target folder is missing')
  partial.dispose()
})

/**
 * A watch function over a set of existing workspace-relative folders, as `fs.watch` behaves: a
 * folder that does not exist throws ENOENT. Records each open and close by folder ('' is the root).
 */
function folderWatch(root: string, existing: Set<string>) {
  const opened: string[] = []
  const closed: string[] = []
  const listeners = new Map<string, (event: string, file: string | null) => void>()
  /** The `gone` signal of every open, in open order (a re-opened folder has two). */
  const gones: { rel: string; gone: () => void }[] = []
  const fn: WatchFn = (path, _options, listener, gone) => {
    const rel = path.slice(root.length + 1)
    if (rel !== '' && !existing.has(rel)) throw Object.assign(new Error(`ENOENT: no such file or directory, watch "${path}"`), { code: 'ENOENT' })
    opened.push(rel)
    listeners.set(rel, listener)
    if (gone !== undefined) gones.push({ rel, gone })
    return { close() { closed.push(rel) } }
  }
  const goneOf = (rel: string, nth = 0): (() => void) => gones.filter(g => g.rel === rel)[nth]!.gone
  const opensOf = (rel: string): number => opened.filter(r => r === rel).length
  return { fn, opened, closed, listeners, goneOf, opensOf }
}

test('N1: no campaign ledger folder and a missing [paths] folder still give a reliable watcher; re-arming opens only what was missing', () => {
  const clock = manualClock()
  const existing = new Set(['aidlc', 'docs/requirements'])
  const w = folderWatch('C:/w', existing)
  const bursts: string[][] = []
  const watcher = new WorkspaceWatcher('C:/w', paths => bursts.push(paths), w.fn, clock)
  const targets = (): ReturnType<typeof watchTargets> => watchTargets('aidlc', { requirements: 'docs/requirements/', design: 'docs/design/hld/' })
  watcher.arm(targets())
  assert.equal(watcher.reliable, true, 'only the AIDLC folder counts')
  assert.deepEqual(watcher.missingFolders, ['.cortex/aidlc/campaigns', 'docs/design/hld'])
  assert.deepEqual([...w.opened].sort(), ['', 'aidlc', 'docs/requirements'])
  // Every body refresh re-arms: nothing open is closed or opened again.
  for (let i = 0; i < 30; i++) watcher.arm(targets())
  assert.deepEqual([...w.opened].sort(), ['', 'aidlc', 'docs/requirements'])
  assert.deepEqual(w.closed, [])
  assert.equal(watcher.opens, 3)
  // The campaign ledger folder appears: armed at the next refresh, the others untouched.
  existing.add('.cortex/aidlc/campaigns')
  watcher.arm(targets())
  assert.deepEqual([...w.opened].sort(), ['', '.cortex/aidlc/campaigns', 'aidlc', 'docs/requirements'])
  assert.deepEqual(w.closed, [])
  assert.deepEqual(watcher.missingFolders, ['docs/design/hld'])
  w.listeners.get('.cortex/aidlc/campaigns')!('rename', 'camp-1')
  w.listeners.get('aidlc')!('change', 'tasks\\task-4-x.md')
  clock.advance(WATCH_DEBOUNCE_MS)
  assert.deepEqual(bursts, [['.cortex/aidlc/campaigns/camp-1', 'aidlc/tasks/task-4-x.md']])
  // New targets close only the watch that is no longer wanted.
  watcher.arm(watchTargets('aidlc', { requirements: null, design: 'docs/design/hld/' }))
  assert.deepEqual(w.closed, ['docs/requirements'])
  assert.equal(watcher.reliable, true)
  watcher.dispose()
  assert.equal(watcher.reliable, false)
  assert.deepEqual([...w.closed].sort(), ['', '.cortex/aidlc/campaigns', 'aidlc', 'docs/requirements'])
  // A late refresh after dispose opens nothing.
  const opens = w.opened.length
  watcher.arm(targets())
  assert.equal(w.opened.length, opens)
})

test('N1: the AIDLC folder missing makes the watcher unreliable until it exists and is armed', () => {
  const clock = manualClock()
  const existing = new Set<string>()
  const w = folderWatch('C:/w', existing)
  const watcher = new WorkspaceWatcher('C:/w', () => undefined, w.fn, clock)
  watcher.arm(watchTargets('aidlc', {}))
  assert.equal(watcher.reliable, false)
  assert.deepEqual(w.opened, [''], 'the root watch sees the folder appear')
  existing.add('aidlc')
  watcher.arm(watchTargets('aidlc', {}))
  assert.equal(watcher.reliable, true)
  assert.deepEqual(w.opened, ['', 'aidlc'])
  assert.deepEqual(w.closed, [])
  // A custom AIDLC folder is the one that counts.
  const custom = new WorkspaceWatcher('C:/w', () => undefined, folderWatch('C:/w', new Set(['lifecycle'])).fn, clock)
  custom.arm(watchTargets('lifecycle/', {}))
  assert.equal(custom.reliable, true)
  custom.dispose()
  watcher.dispose()
})

// ---- a2-r2: dead watches, root renames, open errors -------------------------------------------

test('a watch that dies (gone) is marked missing and reported, then opened again once when its folder exists; the others stay open', () => {
  const clock = manualClock()
  const existing = new Set(['aidlc', 'docs/requirements'])
  const w = folderWatch('C:/w', existing)
  const bursts: string[][] = []
  const watcher = new WorkspaceWatcher('C:/w', paths => bursts.push(paths), w.fn, clock)
  const targets = (): ReturnType<typeof watchTargets> => watchTargets('aidlc', { requirements: 'docs/requirements' })
  watcher.arm(targets())
  assert.equal(watcher.reliable, true)
  // The AIDLC folder is deleted: Node reports an error (EPERM on Windows) and the watch is closed.
  existing.delete('aidlc')
  w.goneOf('aidlc')()
  assert.equal(watcher.reliable, false, 'the dead watch no longer counts')
  assert.deepEqual(watcher.missingFolders, ['.cortex/aidlc/campaigns', 'aidlc'])
  assert.deepEqual(w.closed, ['aidlc'])
  clock.advance(WATCH_DEBOUNCE_MS)
  assert.deepEqual(bursts, [['aidlc']], 'the hub re-reads and re-arms')
  // A re-arm while the folder is still gone opens nothing.
  watcher.arm(targets())
  assert.equal(watcher.reliable, false)
  assert.equal(w.opensOf('aidlc'), 1)
  // Made again (re-setup, branch switch, restore): the next arm opens it exactly once.
  existing.add('aidlc')
  watcher.arm(targets())
  watcher.arm(targets())
  assert.equal(watcher.reliable, true)
  assert.equal(w.opensOf('aidlc'), 2)
  assert.equal(w.opensOf(''), 1)
  assert.equal(w.opensOf('docs/requirements'), 1)
  assert.deepEqual(w.closed, ['aidlc'], 'the other watches stayed open')
  // A late signal from the old handle changes nothing.
  w.goneOf('aidlc', 0)()
  assert.equal(watcher.reliable, true)
  assert.deepEqual(w.closed, ['aidlc'])
  // A [paths] folder that dies is retried the same way and never makes the watcher unreliable.
  w.goneOf('docs/requirements')()
  assert.equal(watcher.reliable, true)
  assert.deepEqual(watcher.missingFolders, ['.cortex/aidlc/campaigns', 'docs/requirements'])
  watcher.arm(targets())
  assert.equal(w.opensOf('docs/requirements'), 2)
  watcher.dispose()
})

test('a gone signal during the open drops the new watch at once', () => {
  const clock = manualClock()
  const instant: WatchFn = (path, _options, _listener, gone) => {
    if (path.endsWith('/aidlc')) gone?.()
    return { close() { /* nothing */ } }
  }
  const watcher = new WorkspaceWatcher('C:/w', () => undefined, instant, clock)
  watcher.arm(watchTargets('aidlc', {}))
  assert.equal(watcher.reliable, false)
  assert.deepEqual(watcher.missingFolders, ['aidlc'])
  watcher.dispose()
})

test('a root rename of a target folder or an ancestor reopens the watches under it; a folder rename of its own name too', () => {
  const clock = manualClock()
  const existing = new Set(['aidlc', 'docs/requirements', 'specs/design'])
  const w = folderWatch('C:/w', existing)
  const bursts: string[][] = []
  const watcher = new WorkspaceWatcher('C:/w', paths => bursts.push(paths), w.fn, clock)
  const targets = (): ReturnType<typeof watchTargets> => watchTargets('aidlc', { requirements: 'docs/requirements', design: 'specs/design' })
  watcher.arm(targets())
  assert.deepEqual([...w.opened].sort(), ['', 'aidlc', 'docs/requirements', 'specs/design'])
  // Linux: aidlc/ deleted and made again; the old inotify watch stopped quietly, the root saw renames.
  w.listeners.get('')!('rename', 'aidlc')
  assert.equal(watcher.reliable, false)
  assert.deepEqual(w.closed, ['aidlc'])
  clock.advance(WATCH_DEBOUNCE_MS)
  assert.deepEqual(bursts[bursts.length - 1], ['aidlc'])
  watcher.arm(targets())
  assert.equal(watcher.reliable, true)
  assert.equal(w.opensOf('aidlc'), 2)
  // docs/ renamed: only the [paths] watch under it is reopened.
  w.listeners.get('')!('rename', 'docs')
  assert.deepEqual(w.closed, ['aidlc', 'docs/requirements'])
  assert.equal(watcher.reliable, true)
  clock.advance(WATCH_DEBOUNCE_MS)
  assert.deepEqual(bursts[bursts.length - 1], ['docs'])
  watcher.arm(targets())
  assert.equal(w.opensOf('docs/requirements'), 2)
  assert.equal(w.opensOf('aidlc'), 2)
  // The ancestor of a custom [paths] folder is reported and its watch reopened.
  w.listeners.get('')!('rename', 'specs')
  assert.deepEqual(w.closed, ['aidlc', 'docs/requirements', 'specs/design'])
  clock.advance(WATCH_DEBOUNCE_MS)
  assert.deepEqual(bursts[bursts.length - 1], ['specs'])
  watcher.arm(targets())
  assert.equal(w.opensOf('specs/design'), 2)
  // A change (not a rename) of a top-level folder and an unrelated rename close nothing.
  w.listeners.get('')!('change', 'aidlc')
  w.listeners.get('')!('rename', 'node_modules')
  assert.equal(w.closed.length, 3)
  clock.advance(WATCH_DEBOUNCE_MS)
  assert.deepEqual(bursts[bursts.length - 1], ['aidlc'], 'the change is still reported')
  // A watched folder reporting a rename of its own name (Linux: the folder itself went away).
  w.listeners.get('docs/requirements')!('rename', 'requirements')
  assert.deepEqual(w.closed, ['aidlc', 'docs/requirements', 'specs/design', 'docs/requirements'])
  clock.advance(WATCH_DEBOUNCE_MS)
  assert.deepEqual(bursts[bursts.length - 1], ['docs/requirements'])
  watcher.arm(targets())
  assert.equal(w.opensOf('docs/requirements'), 3)
  assert.equal(w.opensOf(''), 1, 'the root watch is never reopened')
  watcher.dispose()
})

test('an EPERM on a [paths] folder leaves recursive watching and reliability; only a platform without recursive watches falls back', () => {
  const clock = manualClock()
  let refuse: string | null = 'EPERM'
  const opened: string[] = []
  const fn: WatchFn = (path, options) => {
    const rel = path.slice('C:/w/'.length)
    if (rel === 'docs/requirements' && refuse !== null) throw Object.assign(new Error(`${refuse}: watch "${path}"`), { code: refuse })
    opened.push(`${rel}:${String(options.recursive)}`)
    return { close() { /* nothing */ } }
  }
  const watcher = new WorkspaceWatcher('C:/w', () => undefined, fn, clock)
  const targets = (): ReturnType<typeof watchTargets> => watchTargets('aidlc', { requirements: 'docs/requirements' })
  watcher.arm(targets())
  assert.equal(watcher.recursive, true)
  assert.equal(watcher.reliable, true)
  assert.deepEqual(watcher.missingFolders, ['docs/requirements'])
  assert.deepEqual(opened, [':false', 'aidlc:true', '.cortex/aidlc/campaigns:true'], 'no per-directory fallback')
  // The same for the inotify limit; the folder is tried again at each arm and opens once allowed.
  refuse = 'ENOSPC'
  watcher.arm(targets())
  assert.equal(watcher.recursive, true)
  assert.deepEqual(watcher.missingFolders, ['docs/requirements'])
  refuse = null
  watcher.arm(targets())
  assert.deepEqual(watcher.missingFolders, [])
  assert.deepEqual(opened.filter(o => o.startsWith('docs/')), ['docs/requirements:true'])
  watcher.dispose()

  // EMFILE on the AIDLC folder itself: unreliable (retried), still recursive.
  const busy: WatchFn = (path, options) => {
    if (path.endsWith('/aidlc') && options.recursive) throw Object.assign(new Error('EMFILE: too many open files'), { code: 'EMFILE' })
    return { close() { /* nothing */ } }
  }
  const second = new WorkspaceWatcher('C:/w', () => undefined, busy, clock)
  second.arm(watchTargets('aidlc', {}))
  assert.equal(second.recursive, true)
  assert.equal(second.reliable, false)
  assert.deepEqual(second.missingFolders, ['aidlc'])
  second.dispose()
})
