// The production disk adapter of the agents package (nodeAgentFs) on a real temporary folder:
// real paths (the write-scope engine judges a link by where it leads), reads, write-temp-then-
// rename, moves that never overwrite, listings. Every other suite runs on MemoryAgentFs, so this
// is the one proof that the engine sees links on the disk (the r4 realpath fix).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { nodeAgentFs, writeThrough } from '../../src/host/agents/fs.js'
import { judgeScope, relativeWrite } from '../../src/host/agents/scope.js'

const LINK_TYPE = process.platform === 'win32' ? 'junction' : 'dir'

/** A temporary root with a workspace and a folder outside it; removed by the caller. */
function makeRoot(): { root: string, ws: string, outside: string } {
  const root = mkdtempSync(join(tmpdir(), 'aidlc-agents-fs-'))
  const ws = join(root, 'ws')
  const outside = join(root, 'outside')
  mkdirSync(join(ws, 'docs'), { recursive: true })
  mkdirSync(outside, { recursive: true })
  writeFileSync(join(ws, 'docs', 'readme.md'), 'workspace file')
  writeFileSync(join(outside, 'lib.py'), 'outside file')
  return { root, ws, outside }
}

test('realpath: an existing path gives its real path, a link gives where it leads, a missing path gives null', async () => {
  const { root, ws, outside } = makeRoot()
  try {
    symlinkSync(outside, join(ws, 'vendor'), LINK_TYPE)
    assert.equal(await nodeAgentFs.realpath(ws), realpathSync.native(ws))
    assert.equal(await nodeAgentFs.realpath(join(ws, 'docs', 'readme.md')), realpathSync.native(join(ws, 'docs', 'readme.md')))
    assert.equal(await nodeAgentFs.realpath(join(ws, 'vendor')), realpathSync.native(outside), 'a link resolves to its target')
    assert.equal(await nodeAgentFs.realpath(join(ws, 'vendor', 'lib.py')), realpathSync.native(join(outside, 'lib.py')))
    assert.equal(await nodeAgentFs.realpath(join(ws, 'missing')), null)
    assert.equal(await nodeAgentFs.realpath(join(ws, 'missing', 'deeper.py')), null)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('write scope on the disk: a link inside the workspace that leads out is outside; a new file in a missing folder is inside', async () => {
  const { root, ws, outside } = makeRoot()
  try {
    symlinkSync(outside, join(ws, 'vendor'), LINK_TYPE)
    assert.equal(await relativeWrite(nodeAgentFs, join(ws, 'vendor', 'x.py'), [ws], ws), null, 'the link leads out of the workspace')
    assert.equal(await relativeWrite(nodeAgentFs, join(ws, 'vendor', 'lib.py'), [ws], ws), null, 'an existing file behind the link too')
    assert.equal(await relativeWrite(nodeAgentFs, join(ws, 'src', 'new.py'), [ws], ws), 'src/new.py', 'a folder that does not exist yet')
    assert.equal(await relativeWrite(nodeAgentFs, join(ws, 'docs', 'readme.md'), [ws], ws), 'docs/readme.md')
    const input = { role: 'developer', display: 'Developer', writes: 'code', scopes: ['**'], bases: [ws], repoRoot: ws }
    const denied = await judgeScope(nodeAgentFs, { ...input, paths: [join(ws, 'src', 'new.py'), join(ws, 'vendor', 'x.py')] })
    assert.ok(denied !== undefined, 'the write through the link is refused')
    assert.match(denied.deny, /writes only inside the workspace/u)
    assert.equal(await judgeScope(nodeAgentFs, { ...input, paths: [join(ws, 'src', 'new.py')] }), undefined)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('write scope on the disk: a git worktree of a workspace opened through a link is inside', async () => {
  const { root, ws } = makeRoot()
  try {
    const opened = join(root, 'opened')
    symlinkSync(ws, opened, LINK_TYPE)
    mkdirSync(join(ws, '.git', 'worktrees', 'wt'), { recursive: true })
    const worktree = join(root, 'ws-wt')
    mkdirSync(join(worktree, 'src'), { recursive: true })
    // git writes the gitdir as the real absolute path of the repository.
    writeFileSync(join(worktree, '.git'), `gitdir: ${join(realpathSync.native(ws), '.git', 'worktrees', 'wt')}\n`)
    assert.equal(await relativeWrite(nodeAgentFs, join(worktree, 'src', 'b.py'), [opened], opened), 'src/b.py')
    assert.equal(await relativeWrite(nodeAgentFs, join(opened, 'src', 'c.py'), [opened], opened), 'src/c.py', 'the linked root itself')
    assert.equal(await relativeWrite(nodeAgentFs, join(root, 'stray', 'd.py'), [opened], opened), null, 'a folder of no repository stays outside')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('readText: a file gives its text; a folder or a missing path gives null', async () => {
  const { root, ws } = makeRoot()
  try {
    assert.equal(await nodeAgentFs.readText(join(ws, 'docs', 'readme.md')), 'workspace file')
    assert.equal(await nodeAgentFs.readText(join(ws, 'docs')), null)
    assert.equal(await nodeAgentFs.readText(join(ws, 'missing.md')), null)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('writeText creates the parent folders, replaces the whole file and leaves no temporary file', async () => {
  const { root, ws } = makeRoot()
  try {
    const target = join(ws, 'aidlc', 'tasks', 'task-1-x.md')
    await nodeAgentFs.writeText(target, 'first')
    assert.equal(readFileSync(target, 'utf8'), 'first')
    await nodeAgentFs.writeText(target, 'second')
    assert.equal(readFileSync(target, 'utf8'), 'second')
    assert.deepEqual(readdirSync(join(ws, 'aidlc', 'tasks')), ['task-1-x.md'], 'no *.tmp file is left')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('writeText: a link or a file planted at the temporary name is never followed or renamed into place (H4-4)', async () => {
  const { root, ws, outside } = makeRoot()
  try {
    const tasks = join(ws, 'aidlc', 'tasks')
    mkdirSync(tasks, { recursive: true })
    const target = join(tasks, 'task-1-a.md')
    writeFileSync(target, 'old task')
    const victim = join(outside, 'lib.py')
    const temp = `${target}.planted.tmp`
    // A file link needs a privilege on Windows; without it a plain file stands in (the exclusive
    // create refuses whatever is at the name).
    let linked = true
    try { symlinkSync(victim, temp, 'file') } catch { linked = false; writeFileSync(temp, 'planted') }
    await assert.rejects(writeThrough(target, 'model text', temp), /EEXIST/u)
    assert.equal(readFileSync(victim, 'utf8'), 'outside file', 'nothing is written through the link')
    assert.equal(readFileSync(target, 'utf8'), 'old task', 'the planted entry is not renamed into place')
    assert.equal(existsSync(temp) || linked, true, 'what was planted is not removed either')
    rmSync(temp, { force: true })
    // The real write still replaces the file and leaves no temporary file behind.
    for (let i = 0; i < 2; i++) {
      await nodeAgentFs.writeText(target, `text ${String(i)}`)
      assert.equal(readFileSync(target, 'utf8'), `text ${String(i)}`)
    }
    assert.deepEqual(readdirSync(tasks).filter(name => name.endsWith('.tmp')), [])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('move creates the target folder and refuses an existing target', async () => {
  const { root, ws } = makeRoot()
  try {
    const tasks = join(ws, 'aidlc', 'tasks')
    mkdirSync(tasks, { recursive: true })
    writeFileSync(join(tasks, 'a.md'), 'a')
    await nodeAgentFs.move(join(tasks, 'a.md'), join(tasks, 'done', 'a.md'))
    assert.equal(existsSync(join(tasks, 'a.md')), false)
    assert.equal(readFileSync(join(tasks, 'done', 'a.md'), 'utf8'), 'a')
    writeFileSync(join(tasks, 'b.md'), 'new b')
    writeFileSync(join(tasks, 'done', 'b.md'), 'old b')
    await assert.rejects(nodeAgentFs.move(join(tasks, 'b.md'), join(tasks, 'done', 'b.md')), /already exists/u)
    assert.equal(readFileSync(join(tasks, 'b.md'), 'utf8'), 'new b', 'the source stays')
    assert.equal(readFileSync(join(tasks, 'done', 'b.md'), 'utf8'), 'old b', 'the target is not overwritten')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('list gives file names only (no folders) and null for a missing folder; exists', async () => {
  const { root, ws } = makeRoot()
  try {
    const tasks = join(ws, 'aidlc', 'tasks')
    mkdirSync(join(tasks, 'done'), { recursive: true })
    writeFileSync(join(tasks, 'task-1-a.md'), 'a')
    writeFileSync(join(tasks, 'task-2-b.md'), 'b')
    assert.deepEqual((await nodeAgentFs.list(tasks))?.sort(), ['task-1-a.md', 'task-2-b.md'])
    assert.deepEqual(await nodeAgentFs.list(join(tasks, 'done')), [])
    assert.equal(await nodeAgentFs.list(join(ws, 'missing')), null)
    assert.equal(await nodeAgentFs.exists(join(tasks, 'task-1-a.md')), true)
    assert.equal(await nodeAgentFs.exists(tasks), true, 'a folder exists too')
    assert.equal(await nodeAgentFs.exists(join(tasks, 'task-9-z.md')), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
