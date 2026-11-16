// Where a writing kit call writes, and the link check before it (hand-off review H4-3): a junction
// or symbolic link an agent puts under aidlc/ must never make the kit write outside the workspace.
// No model in this suite: a failure is a product bug.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { linkSync, mkdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { checkKitWritePaths, createKitRunner, kitWriteScope, nodeKitPathFs } from '../../src/kit/index.js'
import type { KitCall, KitFound, KitPathFs, PythonFound } from '../../src/kit/index.js'
import { fakeSpawner, tempDir } from './helpers.js'

const WS = resolve(sep, 'w', 'project')
const OUT = resolve(sep, 'elsewhere')
const A = join(WS, 'aidlc')

/** 'hard': a regular file with a second name somewhere. */
type Node = 'dir' | 'file' | 'hard' | { link: string }

/** An in-memory tree: folders, files and links (a link names the place it leads to). */
function memPaths(nodes: Record<string, Node>, broken: string[] = []): KitPathFs {
  const map = new Map<string, Node>([[WS, 'dir'], [OUT, 'dir'], ...Object.entries(nodes).map(([path, node]): [string, Node] => [resolve(path), node])])
  const fail = (path: string) => {
    if (broken.includes(resolve(path))) throw Object.assign(new Error(`EACCES: permission denied, ${path}`), { code: 'EACCES' })
  }
  const real = (path: string, depth = 0): string => {
    if (depth > 20) throw new Error('ELOOP')
    const full = resolve(path)
    const parent = dirname(full)
    if (parent === full) return full
    const at = join(real(parent, depth), basename(full))
    const node = map.get(at)
    if (node === undefined) {
      // Folders above the fixtures exist without being listed.
      if (WS.startsWith(at) || OUT.startsWith(at)) return at
      throw Object.assign(new Error(`ENOENT: ${at}`), { code: 'ENOENT' })
    }
    return typeof node === 'object' ? real(node.link, depth + 1) : at
  }
  return {
    lstat(path) {
      fail(path)
      const node = map.get(resolve(path))
      if (node === undefined) return null
      return { dir: node === 'dir', link: typeof node === 'object', links: node === 'hard' ? 2 : 1 }
    },
    realpath: path => real(path),
    list(path) {
      fail(path)
      const at = resolve(path)
      if (map.get(at) !== 'dir') return null
      return [...map.entries()].filter(([child]) => child !== at && dirname(child) === at)
        .map(([child, node]) => ({ name: basename(child), dir: node === 'dir', link: typeof node === 'object' }))
    },
  }
}

const LOG: KitCall = { kind: 'log', which: 'prompt', payload: '{}' }
const APPROVE: KitCall = { kind: 'review-approve', task: 3, gate: 'design' }
const RUN_APPROVE: KitCall = { kind: 'run-approve', run: 'r1', node: 'n1' }
const RUN_ANSWER: KitCall = { kind: 'run-answer', run: 'r1', choice: 'yes' }
const MIGRATE: KitCall = { kind: 'migrate', to: 'standard' }
const UPGRADE: KitCall = { kind: 'upgrade', apply: true }
const INIT: KitCall = { kind: 'init', target: WS, mode: 'governance', profile: 'minimal' }
const WRITING = [LOG, APPROVE, RUN_APPROVE, RUN_ANSWER, MIGRATE, UPGRADE, INIT]

/** A full install, nothing linked. */
const CLEAN: Record<string, Node> = {
  [A]: 'dir', [join(A, 'aidlc.config.toml')]: 'file',
  [join(A, 'prompt')]: 'dir', [join(A, 'prompt', 'history.md')]: 'file',
  [join(A, 'prompt', 'responses')]: 'dir', [join(A, 'prompt', 'responses', '0001.md')]: 'file',
  [join(A, 'prompt', 'sessions')]: 'dir', [join(A, 'prompt', 'sessions', 's1.md')]: 'file',
  [join(A, 'reviews')]: 'dir', [join(A, 'reviews', 'review-3-design.md')]: 'file',
  [join(A, '.runs')]: 'dir', [join(A, '.runs', 'r1')]: 'dir', [join(A, '.runs', 'r1', 'ledger.db')]: 'file',
  [join(A, 'cli')]: 'dir', [join(A, 'cli', 'commands')]: 'dir', [join(A, 'cli', 'commands', 'check.py')]: 'file',
  [join(WS, '.gitignore')]: 'file', [join(WS, 'AI_AGENT.md')]: 'file',
}

const check = (call: KitCall, nodes: Record<string, Node>, broken: string[] = []) => {
  const scope = kitWriteScope(call, WS)
  assert.ok(scope !== null, `${call.kind} writes`)
  return checkKitWritePaths(scope, { fs: memPaths(nodes, broken), platform: 'linux' })
}

test('kitWriteScope: read-only calls and dry runs write nothing; each writing call names its folders', () => {
  const readOnly: KitCall[] = [
    { kind: 'version' }, { kind: 'status' }, { kind: 'resume' }, { kind: 'check' }, { kind: 'review-status', task: 1 }, { kind: 'resolve-check' },
    { kind: 'guard', which: 'guard', payload: '{}' }, { kind: 'upgrade' }, { kind: 'init', target: WS, mode: 'governance', profile: 'minimal', dryRun: true },
  ]
  for (const call of readOnly) assert.equal(kitWriteScope(call, WS), null, call.kind)
  assert.deepEqual(kitWriteScope(LOG, WS), {
    base: WS, folders: ['aidlc', 'aidlc/prompt', 'aidlc/prompt/responses', 'aidlc/prompt/sessions'],
    listed: ['aidlc/prompt', 'aidlc/prompt/responses', 'aidlc/prompt/sessions'], trees: [], files: [],
  })
  assert.deepEqual(kitWriteScope(APPROVE, WS)?.listed, ['aidlc/reviews'])
  assert.deepEqual(kitWriteScope(RUN_APPROVE, WS)?.folders, ['aidlc', 'aidlc/.runs', 'aidlc/.runs/r1'])
  assert.deepEqual(kitWriteScope(RUN_ANSWER, WS)?.listed, ['aidlc/.runs/r1'])
  assert.deepEqual(kitWriteScope(MIGRATE, WS)?.listed, ['aidlc'])
  assert.deepEqual(kitWriteScope(UPGRADE, WS), { base: WS, folders: ['aidlc'], listed: [], trees: ['aidlc'], files: ['.gitignore', 'AI_AGENT.md'] })
  const other = resolve(sep, 'w', 'fresh')
  assert.equal(kitWriteScope({ ...INIT, target: other } as KitCall, WS)?.base, other, 'init writes into its target')
})

test('a clean install, a workspace without aidlc and a missing workspace pass for every writing call', () => {
  for (const call of WRITING) {
    assert.equal(check(call, CLEAN), null, call.kind)
    assert.equal(check(call, {}), null, `${call.kind}: nothing installed yet`)
  }
  const scope = kitWriteScope(INIT, resolve(sep, 'w', 'not-there'))
  assert.ok(scope !== null)
  assert.equal(checkKitWritePaths({ ...scope, base: resolve(sep, 'w', 'not-there') }, { fs: memPaths({}), platform: 'linux' }), null)
})

test('a link where the kit writes refuses the call, per call kind, with the path and a remedy', () => {
  const link = { link: OUT }
  const cases: [KitCall, Record<string, Node>, RegExp][] = [
    // The whole aidlc folder is a junction: every writing call.
    ...WRITING.map((call): [KitCall, Record<string, Node>, RegExp] => [call, { [A]: link }, /^The kit was not started: aidlc is a link to another place/u]),
    // The prompt log (every prompt and every turn end).
    [LOG, { ...CLEAN, [join(A, 'prompt')]: link }, /aidlc\/prompt is a link/u],
    [LOG, { ...CLEAN, [join(A, 'prompt', 'responses')]: link }, /aidlc\/prompt\/responses is a link/u],
    [LOG, { ...CLEAN, [join(A, 'prompt', 'sessions')]: link }, /aidlc\/prompt\/sessions is a link/u],
    [LOG, { ...CLEAN, [join(A, 'prompt', 'history.md')]: { link: join(OUT, 'profile') } }, /aidlc\/prompt\/history\.md is a link/u],
    [LOG, { ...CLEAN, [join(A, 'prompt', 'sessions', 's1.md')]: { link: join(OUT, 'profile') } }, /aidlc\/prompt\/sessions\/s1\.md is a link/u],
    [LOG, { ...CLEAN, [join(A, 'prompt', 'responses', '0002.md')]: { link: join(OUT, 'x.md') } }, /aidlc\/prompt\/responses\/0002\.md is a link/u],
    // Approvals and answers.
    [APPROVE, { ...CLEAN, [join(A, 'reviews')]: link }, /aidlc\/reviews is a link/u],
    [APPROVE, { ...CLEAN, [join(A, 'reviews', 'review-3-design.md')]: { link: join(OUT, 'x') } }, /aidlc\/reviews\/review-3-design\.md is a link/u],
    [RUN_APPROVE, { ...CLEAN, [join(A, '.runs')]: link }, /aidlc\/\.runs is a link/u],
    [RUN_APPROVE, { ...CLEAN, [join(A, '.runs', 'r1')]: link }, /aidlc\/\.runs\/r1 is a link/u],
    [RUN_ANSWER, { ...CLEAN, [join(A, '.runs', 'r1', 'ledger.db')]: { link: join(OUT, 'x') } }, /aidlc\/\.runs\/r1\/ledger\.db is a link/u],
    // Settings.
    [MIGRATE, { ...CLEAN, [join(A, 'aidlc.config.toml')]: { link: join(OUT, 'x') } }, /aidlc\/aidlc\.config\.toml is a link/u],
    // The calls that write all over aidlc/: any depth, and the root files they append to.
    [UPGRADE, { ...CLEAN, [join(A, 'cli', 'commands')]: link }, /aidlc\/cli\/commands is a link/u],
    [UPGRADE, { ...CLEAN, [join(A, 'cli', 'commands', 'check.py')]: { link: join(OUT, 'x') } }, /aidlc\/cli\/commands\/check\.py is a link/u],
    [UPGRADE, { ...CLEAN, [join(A, '.runs')]: link }, /aidlc\/\.runs is a link/u],
    [UPGRADE, { ...CLEAN, [join(WS, '.gitignore')]: { link: join(OUT, 'x') } }, /\.gitignore is a link/u],
    [INIT, { ...CLEAN, [join(A, 'cli')]: link }, /aidlc\/cli is a link/u],
    [INIT, { ...CLEAN, [join(WS, 'AI_AGENT.md')]: { link: join(OUT, 'x') } }, /AI_AGENT\.md is a link/u],
  ]
  for (const [call, nodes, pattern] of cases) {
    const reason = check(call, nodes)
    assert.ok(reason !== null, `${call.kind}: ${String(pattern)}`)
    assert.equal(reason.code, 'kit-path-unsafe')
    assert.match(reason.message, pattern)
    assert.match(reason.message, /would write outside this workspace/u)
    assert.match(reason.message, /Replace it with a real folder or file inside the workspace/u)
  }
})

test('only the places a call writes are looked at; the run store is not walked by a tree call', () => {
  // A link among the review records does not stop the prompt log, and the other way round.
  assert.equal(check(LOG, { ...CLEAN, [join(A, 'reviews')]: { link: OUT } }), null)
  assert.equal(check(APPROVE, { ...CLEAN, [join(A, 'prompt')]: { link: OUT } }), null)
  assert.equal(check(RUN_APPROVE, { ...CLEAN, [join(A, '.runs', 'r2')]: { link: OUT } }), null, 'another run')
  // Agent work trees under aidlc/.runs may hold links of their own.
  assert.equal(check(UPGRADE, { ...CLEAN, [join(A, '.runs', 'r1', 'tree')]: { link: OUT } }), null)
  // A link that stays inside the workspace is still a link (the kit would write through it).
  assert.equal(check(LOG, { ...CLEAN, [join(A, 'prompt', 'sessions')]: { link: join(WS, 'src') }, [join(WS, 'src')]: 'dir' })?.code, 'kit-path-unsafe')
})

test('a folder that resolves outside the workspace, a check that cannot be made and a tree over the limit refuse', () => {
  // lstat sees a plain folder, yet the path resolves elsewhere (a link further up, a mount).
  const base = memPaths(CLEAN)
  const moved: KitPathFs = { ...base, realpath: path => resolve(path) === resolve(A, 'prompt') ? join(OUT, 'prompt') : base.realpath(path) }
  const scope = kitWriteScope(LOG, WS)
  assert.ok(scope !== null)
  const outside = checkKitWritePaths(scope, { fs: moved, platform: 'linux' })
  assert.equal(outside?.code, 'kit-path-unsafe')
  assert.match(outside?.message ?? '', /aidlc\/prompt leads to a folder outside the workspace/u)

  const unreadable = check(LOG, CLEAN, [join(A, 'prompt', 'responses')])
  assert.equal(unreadable?.code, 'kit-path-unsafe')
  assert.match(unreadable?.message ?? '', /could not check where the kit would write \(EACCES/u)

  const upgrade = kitWriteScope(UPGRADE, WS)
  assert.ok(upgrade !== null)
  const over = checkKitWritePaths(upgrade, { fs: memPaths(CLEAN), platform: 'linux', maxEntries: 5 })
  assert.equal(over?.code, 'kit-path-unsafe')
  assert.match(over?.message ?? '', /holds more than 5 files and folders/u)
  assert.equal(checkKitWritePaths(upgrade, { fs: memPaths(CLEAN), platform: 'linux', maxEntries: 500 }), null)
})

test('on win32 the comparison ignores case', () => {
  const base = memPaths(CLEAN)
  const mixed: KitPathFs = { ...base, realpath: path => resolve(path) === WS ? base.realpath(path).toLowerCase() : base.realpath(path).toUpperCase() }
  const scope = kitWriteScope(LOG, WS)
  assert.ok(scope !== null)
  assert.equal(checkKitWritePaths(scope, { fs: mixed, platform: 'win32' }), null)
  assert.equal(checkKitWritePaths(scope, { fs: mixed, platform: 'linux' })?.code, 'kit-path-unsafe')
})

const KIT: KitFound = { ok: true, root: resolve(sep, 'k'), cli: join(resolve(sep, 'k'), 'aidlc', 'cli'), source: 'bundled', version: '0.2.0', warning: null }
const PY: PythonFound = { ok: true, argv: ['python'], version: '3.12.1', executable: null, source: 'python' }

// The real file system: a junction on Windows, a symbolic link elsewhere. Skipped only where the
// system does not let this user make one.
test('real link: aidlc/prompt as a junction to a folder outside the workspace starts no kit process', async t => {
  const tmp = tempDir('cortex-kit-link-')
  try {
    const ws = join(tmp.path, 'ws')
    const outside = join(tmp.path, 'outside')
    mkdirSync(join(ws, 'aidlc'), { recursive: true })
    mkdirSync(outside)
    const prompt = join(ws, 'aidlc', 'prompt')
    try {
      symlinkSync(outside, prompt, process.platform === 'win32' ? 'junction' : 'dir')
    } catch (error) {
      t.skip(`this system does not let the test make a link (${error instanceof Error ? error.message : String(error)})`)
      return
    }
    const seen = nodeKitPathFs.lstat(prompt)
    assert.deepEqual({ dir: seen?.dir, link: seen?.link }, { dir: false, link: true }, 'a junction reads as a link')
    assert.equal(nodeKitPathFs.list(join(ws, 'aidlc'))?.find(entry => entry.name === 'prompt')?.link, true)
    const scope = kitWriteScope({ kind: 'log', which: 'response', payload: '{}' }, ws)
    assert.ok(scope !== null)
    assert.match(checkKitWritePaths(scope)?.message ?? '', /aidlc\/prompt is a link to another place/u)

    const spawner = fakeSpawner()
    const runner = createKitRunner({ spawner, locate: () => KIT, python: async () => PY, baseEnv: {} })
    const refused = await runner.run(ws, { kind: 'log', which: 'response', payload: '{}' })
    assert.equal(!refused.ok && refused.reason.code, 'kit-path-unsafe')
    assert.equal(!refused.ok && refused.counted, false)
    assert.equal(spawner.calls.length, 0, 'no process was started')

    // A real folder in its place: the log runs.
    rmSync(prompt, { recursive: false, force: true })
    mkdirSync(join(prompt, 'responses'), { recursive: true })
    writeFileSync(join(prompt, 'history.md'), '')
    const pending = runner.run(ws, { kind: 'log', which: 'response', payload: '{}' })
    const call = await spawner.next()
    call.answer({ code: 0 })
    assert.equal((await pending).ok, true)
  } finally {
    tmp.remove()
  }
})

// Hand-off review R2-7: a file the kit appends to or copies over that has a second name would make
// the kit write the other file too. No model in these tests: a failure is a product bug.
test('a hard link where the kit writes refuses the call, per call kind; folders and other places do not count', () => {
  const cases: [KitCall, Record<string, Node>, RegExp][] = [
    [LOG, { ...CLEAN, [join(A, 'prompt', 'history.md')]: 'hard' }, /aidlc\/prompt\/history\.md is a hard link to another file/u],
    [LOG, { ...CLEAN, [join(A, 'prompt', 'sessions', 's1.md')]: 'hard' }, /aidlc\/prompt\/sessions\/s1\.md is a hard link/u],
    [LOG, { ...CLEAN, [join(A, 'prompt', 'responses', '0002.md')]: 'hard' }, /aidlc\/prompt\/responses\/0002\.md is a hard link/u],
    [APPROVE, { ...CLEAN, [join(A, 'reviews', 'review-3-design.md')]: 'hard' }, /aidlc\/reviews\/review-3-design\.md is a hard link/u],
    [RUN_ANSWER, { ...CLEAN, [join(A, '.runs', 'r1', 'ledger.db')]: 'hard' }, /aidlc\/\.runs\/r1\/ledger\.db is a hard link/u],
    [MIGRATE, { ...CLEAN, [join(A, 'aidlc.config.toml')]: 'hard' }, /aidlc\/aidlc\.config\.toml is a hard link/u],
    [UPGRADE, { ...CLEAN, [join(A, 'cli', 'commands', 'check.py')]: 'hard' }, /aidlc\/cli\/commands\/check\.py is a hard link/u],
    [UPGRADE, { ...CLEAN, [join(WS, '.gitignore')]: 'hard' }, /\.gitignore is a hard link/u],
    [INIT, { ...CLEAN, [join(WS, 'AI_AGENT.md')]: 'hard' }, /AI_AGENT\.md is a hard link/u],
  ]
  for (const [call, nodes, pattern] of cases) {
    const reason = check(call, nodes)
    assert.ok(reason !== null, `${call.kind}: ${String(pattern)}`)
    assert.equal(reason.code, 'kit-path-unsafe')
    assert.match(reason.message, pattern)
    assert.match(reason.message, /^The kit was not started: /u)
    assert.match(reason.message, /Replace it with a real folder or file inside the workspace/u)
  }
  // Only the places a call writes: a second name among the review records does not stop the log.
  assert.equal(check(LOG, { ...CLEAN, [join(A, 'reviews', 'review-3-design.md')]: 'hard' }), null)
  assert.equal(check(UPGRADE, { ...CLEAN, [join(A, '.runs', 'r1', 'ledger.db')]: 'hard' }), null, 'the run store is not walked')
  // A folder always has several names on POSIX systems (its own entry, ".", the ".." of each child).
  const base = memPaths(CLEAN)
  const folders: KitPathFs = { ...base, lstat: path => { const stat = base.lstat(path); return stat === null ? null : stat.dir ? { ...stat, links: 5 } : stat } }
  for (const call of WRITING) {
    const scope = kitWriteScope(call, WS)
    assert.ok(scope !== null)
    assert.equal(checkKitWritePaths(scope, { fs: folders, platform: 'linux' }), null, call.kind)
  }
  // A port that reports no count (older fakes) reads as one name.
  const plain: KitPathFs = { ...base, lstat: path => { const stat = base.lstat(path); return stat === null ? null : { dir: stat.dir, link: stat.link } } }
  const log = kitWriteScope(LOG, WS)
  assert.ok(log !== null)
  assert.equal(checkKitWritePaths(log, { fs: plain, platform: 'linux' }), null)
})

test('real hard link: a prompt history with a second name outside the workspace starts no kit process', async t => {
  const tmp = tempDir('cortex-kit-hardlink-')
  try {
    const ws = join(tmp.path, 'ws')
    const outside = join(tmp.path, 'outside')
    const prompt = join(ws, 'aidlc', 'prompt')
    mkdirSync(prompt, { recursive: true })
    mkdirSync(outside)
    const target = join(outside, 'profile.txt')
    writeFileSync(target, 'mine\n')
    const history = join(prompt, 'history.md')
    try {
      linkSync(target, history)
    } catch (error) {
      t.skip(`this system does not let the test make a hard link (${error instanceof Error ? error.message : String(error)})`)
      return
    }
    assert.deepEqual(nodeKitPathFs.lstat(history), { dir: false, link: false, links: 2 }, 'the port reports both names')
    const call: KitCall = { kind: 'log', which: 'prompt', payload: '{}' }
    const scope = kitWriteScope(call, ws)
    assert.ok(scope !== null)
    assert.match(checkKitWritePaths(scope)?.message ?? '', /aidlc\/prompt\/history\.md is a hard link to another file/u)

    const spawner = fakeSpawner()
    const runner = createKitRunner({ spawner, locate: () => KIT, python: async () => PY, baseEnv: {} })
    const refused = await runner.run(ws, call)
    assert.equal(!refused.ok && refused.reason.code, 'kit-path-unsafe')
    assert.equal(!refused.ok && refused.counted, false)
    assert.equal(spawner.calls.length, 0, 'no process was started')

    // The second name is gone (a file of its own in its place): the log runs.
    unlinkSync(history)
    writeFileSync(history, '')
    assert.equal(nodeKitPathFs.lstat(history)?.links, 1)
    const pending = runner.run(ws, call)
    ;(await spawner.next()).answer({ code: 0 })
    assert.equal((await pending).ok, true)
  } finally {
    tmp.remove()
  }
})

// Hand-off review R2-6: the kit writes review-<task>-<gate>.md into [paths].reviews of the config,
// absolute paths included, so the approval is checked against that folder.
test('kitWriteScope: an approval follows the configured reviews folder; one outside the workspace refuses', () => {
  assert.deepEqual(kitWriteScope(APPROVE, WS), { base: WS, folders: ['aidlc', 'aidlc/reviews'], listed: ['aidlc/reviews'], trees: [], files: [] })
  for (const same of ['', '  ', 'aidlc/reviews/', join('aidlc', 'reviews'), join(WS, 'aidlc', 'reviews')]) {
    assert.deepEqual(kitWriteScope(APPROVE, WS, same), kitWriteScope(APPROVE, WS), JSON.stringify(same))
  }
  assert.deepEqual(kitWriteScope(APPROVE, WS, 'docs/audit/reviews/'), { base: WS, folders: ['aidlc', 'docs', 'docs/audit', 'docs/audit/reviews'], listed: ['docs/audit/reviews'], trees: [], files: [] })
  assert.deepEqual(kitWriteScope(APPROVE, WS, join(WS, 'records')), { base: WS, folders: ['aidlc', 'records'], listed: ['records'], trees: [], files: [] })
  assert.deepEqual(kitWriteScope(APPROVE, WS, '.')?.listed, ['.'], 'records kept in the workspace root')
  // Other calls do not read it.
  assert.deepEqual(kitWriteScope(LOG, WS, OUT), kitWriteScope(LOG, WS))

  for (const outside of [OUT, join(OUT, 'reviews'), '../elsewhere', join('aidlc', '..', '..', 'x'), dirname(WS)]) {
    const scope = kitWriteScope(APPROVE, WS, outside)
    assert.ok(scope !== null)
    assert.equal(scope.outside, 'the reviews folder set in aidlc/aidlc.config.toml ([paths].reviews) is outside this workspace', outside)
    const reason = checkKitWritePaths(scope, { fs: memPaths(CLEAN), platform: 'linux' })
    assert.equal(reason?.code, 'kit-path-unsafe')
    assert.equal(reason?.message, 'The kit was not started: the reviews folder set in aidlc/aidlc.config.toml ([paths].reviews) is outside this workspace, so the kit would write outside this workspace. Set it to a folder inside the workspace, then try again.')
    // Refused even when the workspace folder cannot be seen.
    assert.equal(checkKitWritePaths(scope, { fs: memPaths({}, [WS]), platform: 'linux' })?.code, 'kit-path-unsafe')
  }
  // On win32 the comparison ignores case (meaningful where paths have drive letters).
  if (sep === '\\') {
    assert.equal(kitWriteScope(APPROVE, WS, join(WS.toUpperCase(), 'records'), 'win32')?.outside, undefined)
    assert.notEqual(kitWriteScope(APPROVE, WS, join(WS.toUpperCase(), 'records'), 'linux')?.outside, undefined)
  }
})

test('a configured reviews folder inside the workspace is walked from the root: links and hard links on the way refuse', () => {
  const docs = join(WS, 'docs')
  const records = join(docs, 'reviews')
  const tree: Record<string, Node> = { ...CLEAN, [docs]: 'dir', [records]: 'dir', [join(records, 'review-3-design.md')]: 'file' }
  const run = (nodes: Record<string, Node>, reviews = 'docs/reviews') => {
    const scope = kitWriteScope(APPROVE, WS, reviews)
    assert.ok(scope !== null)
    return checkKitWritePaths(scope, { fs: memPaths(nodes), platform: 'linux' })
  }
  assert.equal(run(tree), null)
  assert.equal(run(CLEAN), null, 'the folder does not exist yet: the kit creates it')
  assert.match(run({ ...tree, [docs]: { link: OUT } })?.message ?? '', /docs is a link to another place/u)
  assert.match(run({ ...tree, [records]: { link: OUT } })?.message ?? '', /docs\/reviews is a link to another place/u)
  assert.match(run({ ...tree, [join(records, 'review-3-design.md')]: { link: join(OUT, 'x') } })?.message ?? '', /docs\/reviews\/review-3-design\.md is a link/u)
  assert.match(run({ ...tree, [join(records, 'review-3-design.md')]: 'hard' })?.message ?? '', /docs\/reviews\/review-3-design\.md is a hard link to another file/u)
  // The default folder is no longer where this call writes.
  assert.equal(run({ ...tree, [join(A, 'reviews')]: { link: OUT } }), null)
  // Records in the workspace root: its entries are looked at.
  assert.match(run({ ...CLEAN, [join(WS, 'review-3-design.md')]: { link: join(OUT, 'x') } }, '.')?.message ?? '', /review-3-design\.md is a link/u)
  assert.equal(run(CLEAN, '.'), null)
})

test('runner: the reviews folder is asked for an approval only; outside refuses without a spawn, inside is checked, a failed reading refuses', async () => {
  const asked: string[] = []
  const make = (reviews: () => Promise<string>, nodes: Record<string, Node> = CLEAN) => {
    const spawner = fakeSpawner()
    const runner = createKitRunner({
      spawner, locate: () => KIT, python: async () => PY, baseEnv: {}, platform: 'linux', pathFs: memPaths(nodes),
      gitFs: { readText: () => null, isDirectory: () => false, exists: () => false, readBytes: () => null, list: () => null },
      reviewsFolder: workspace => { asked.push(workspace); return reviews() },
    })
    return { spawner, runner }
  }
  const outside = make(async () => OUT)
  const refused = await outside.runner.run(WS, APPROVE)
  assert.equal(!refused.ok && refused.reason.code, 'kit-path-unsafe')
  assert.match(!refused.ok ? refused.reason.message : '', /the reviews folder set in aidlc\/aidlc\.config\.toml \(\[paths\]\.reviews\) is outside this workspace/u)
  assert.equal(!refused.ok && refused.counted, false)
  assert.equal(outside.spawner.calls.length, 0, 'no process was started')
  assert.equal(outside.runner.stats().refused, 1)
  assert.equal(outside.runner.circuit(WS).failures, 0)
  assert.deepEqual(asked, [WS])
  // Other calls never ask, and are not held up by it.
  const log = outside.runner.run(WS, LOG)
  ;(await outside.spawner.next()).answer({ code: 0 })
  assert.equal((await log).ok, true)
  const answer = outside.runner.run(WS, RUN_ANSWER)
  ;(await outside.spawner.next()).answer({ code: 0 })
  assert.equal((await answer).ok, true)
  assert.deepEqual(asked, [WS])

  // Inside: the configured folder is the one checked, not the default.
  const docs = join(WS, 'docs')
  const linked = make(async () => 'docs/reviews', { ...CLEAN, [docs]: 'dir', [join(docs, 'reviews')]: { link: OUT } })
  const viaLink = await linked.runner.run(WS, APPROVE)
  assert.match(!viaLink.ok ? viaLink.reason.message : '', /docs\/reviews is a link to another place/u)
  assert.equal(linked.spawner.calls.length, 0)
  const clean = make(async () => 'docs/reviews', { ...CLEAN, [docs]: 'dir', [join(docs, 'reviews')]: 'dir', [join(A, 'reviews')]: { link: OUT } })
  const approved = clean.runner.run(WS, APPROVE)
  ;(await clean.spawner.next()).answer({ code: 0, stdout: 'sealed' })
  assert.equal((await approved).ok, true)

  // The config cannot be read: nothing is started, and the sentence says why.
  const broken = make(async () => { throw new Error('aidlc.config.toml: line 4: bad value') })
  const unread = await broken.runner.run(WS, APPROVE)
  assert.equal(!unread.ok && unread.reason.code, 'kit-path-unsafe')
  assert.match(!unread.ok ? unread.reason.message : '', /could not read the reviews folder set in aidlc\/aidlc\.config\.toml \(\[paths\]\.reviews\) \(aidlc\.config\.toml: line 4: bad value\)/u)
  assert.equal(!unread.ok && unread.counted, false)
  assert.equal(broken.spawner.calls.length, 0)
})
