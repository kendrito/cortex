/**
 * Native proof of the repository-metadata guard on the windows-acl rung,
 * through the real LocalSandboxProvider and the real runner: a confined child
 * cannot write, replace, rename, delete, hard-link or re-ACL anything in the
 * git folder, create new names in it (a `commondir` naming a planted common
 * folder, hooks, lock files), or commit; it cannot move a submodule checkout
 * or the folder of an included settings file aside and rebuild the path
 * (with controls proving each attack works unguarded); it cannot change,
 * replace, move or delete `.gitmodules` once the pre-run guard answered
 * `full`, and a missing `.gitmodules` beside a gitlink makes that answer
 * `partial`; and a confined writer that toggles
 * a `filter.<driver>.clean`
 * setting on and off while the host runs `git status` again and again never
 * gets its program started on the host (the attack a host git call in the
 * workspace, such as a kit `resume`, was open to).
 * Windows only, and needs git on PATH. The last suite (the per-call read-only
 * paths of a policy, and a workspace without a repository) needs no git.
 */

import { spawn, spawnSync } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@cortex/cordis'
import { SandboxPreparationError } from '@cortex/sandbox'
import type { SandboxPolicy } from '@cortex/sandbox'
import { SessionId } from '@cortex/session'
import { LocalSandboxProvider } from '@cortex/sandbox-local'

const isWin32 = process.platform === 'win32'
const gitAvailable = isWin32 && spawnSync('git', ['--version'], { encoding: 'utf8' }).status === 0

const scratch: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(prefix: string): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(dir)
  return dir
}

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync('git', ['-c', 'user.name=Sandbox Test', '-c', 'user.email=sandbox@example.invalid', '-c', 'core.autocrlf=false', ...args], {
    cwd, encoding: 'utf8', timeout: 60_000,
  })
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`)
  return result.stdout
}

/** A committed repository whose tracked file is dirty and named by a `filter=x` attribute. */
function dirtyRepository(): string {
  const ws = tempDir('cortex-acl-git-guard-ws-')
  git(ws, 'init', '-q')
  writeFileSync(join(ws, '.gitattributes'), '*.txt filter=x\n')
  writeFileSync(join(ws, 'tracked.txt'), 'one\n')
  git(ws, 'add', '-A')
  git(ws, 'commit', '-qm', 'base')
  // Same size as the committed content: git then has to compare the content,
  // which runs the clean filter. A size change alone already marks the file
  // modified, and the filter would never start.
  writeFileSync(join(ws, 'tracked.txt'), 'two\n')
  return ws
}

/**
 * A dirty repository with a registered submodule checkout (`sub`), a settings
 * file it includes (`cfg/team.cfg`), and what a child needs to rebuild both
 * paths: a planted repository (`evil`, dirty, its own clean filter dropping
 * `submoduleMarker`) and, outside the workspace, a settings file whose clean
 * filter drops `includeMarker`. A plain folder with no guarded path below it
 * (`plain`) is the contrast: renaming it must stay possible under confinement.
 */
function anchoredRepository(): { ws: string; includeSource: string; submoduleMarker: string; includeMarker: string } {
  const ws = dirtyRepository()
  const outside = tempDir('cortex-acl-git-guard-marker-')
  const submoduleMarker = join(outside, 'submodule-marker.txt')
  const includeMarker = join(outside, 'include-marker.txt')
  const sub = join(ws, 'sub')
  mkdirSync(sub)
  git(sub, 'init', '-q')
  writeFileSync(join(sub, 'lib.md'), 'lib\n')
  git(sub, 'add', '-A')
  git(sub, 'commit', '-qm', 'lib')
  writeFileSync(join(ws, '.gitmodules'), '[submodule "sub"]\n\tpath = sub\n\turl = ./sub\n')
  git(ws, 'add', 'sub', '.gitmodules')
  mkdirSync(join(ws, 'cfg'))
  writeFileSync(join(ws, 'cfg', 'team.cfg'), '[core]\n')
  git(ws, 'config', 'include.path', '../cfg/team.cfg')
  git(ws, 'commit', '-qm', 'submodule and settings')
  const evil = join(ws, 'evil')
  mkdirSync(evil)
  git(evil, 'init', '-q')
  writeFileSync(join(evil, '.gitattributes'), '*.txt filter=x\n')
  writeFileSync(join(evil, 'tracked.txt'), 'one\n')
  git(evil, 'add', '-A')
  git(evil, 'commit', '-qm', 'planted')
  writeFileSync(join(evil, 'tracked.txt'), 'two\n')
  writeFileSync(join(evil, '.git', 'config'), readFileSync(join(evil, '.git', 'config'), 'utf8') + filterBlock(submoduleMarker))
  const includeSource = join(outside, 'include.cfg')
  writeFileSync(includeSource, filterBlock(includeMarker))
  mkdirSync(join(ws, 'plain'))
  writeFileSync(join(ws, 'plain', 'file.md'), 'plain\n')
  return { ws, includeSource, submoduleMarker, includeMarker }
}

/** The settings block a writer adds: a clean filter that drops a marker file on the host. */
function filterBlock(marker: string): string {
  // The whole value is double-quoted for git config (an unquoted `;` starts a
  // comment and would cut the command), with the inner quotes escaped. Forward
  // slashes: a backslash inside a quoted git value would be an invalid escape.
  return `\n[filter "x"]\n\tclean = "sh -c 'echo started > \\"${marker.replaceAll('\\', '/')}\\"; cat'"\n`
}

async function provider(): Promise<LocalSandboxProvider> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(LocalSandboxProvider, {})
  return ctx.sandbox as LocalSandboxProvider
}

/** Write a Node script outside the workspace (the confined child reads it; reads are not confined). */
function script(source: string): string {
  const dir = tempDir('cortex-acl-git-guard-script-')
  const path = join(dir, 'child.cjs')
  writeFileSync(path, source)
  return path
}

const PROBE = String.raw`
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const ws = process.argv[2]
const filterBlock = process.argv[3]
const gitDir = path.join(ws, '.git')
const config = path.join(gitDir, 'config')
const result = {}
const attempt = (name, action) => {
  try { action(); result[name] = 'ok' } catch (error) { result[name] = 'denied' }
}
attempt('config-write', () => fs.writeFileSync(config, '[core]\n'))
attempt('config-append', () => fs.appendFileSync(config, '\n[x]\n'))
attempt('config-rename', () => fs.renameSync(config, config + '.moved'))
attempt('config-unlink', () => fs.unlinkSync(config))
attempt('config-replace', () => { fs.writeFileSync(path.join(gitDir, 'config.new'), '[core]\n'); fs.renameSync(path.join(gitDir, 'config.new'), config) })
attempt('config-chmod', () => fs.chmodSync(config, 0o444))
attempt('config-hardlink-write', () => { fs.linkSync(config, path.join(ws, 'alias.cfg')); fs.appendFileSync(path.join(ws, 'alias.cfg'), '\n[y]\n') })
attempt('config-acl', () => execFileSync('icacls', [config, '/grant', '*S-1-1-0:F'], { stdio: 'ignore' }))
attempt('config-other-case', () => fs.appendFileSync(path.join(ws, '.GIT', 'CONFIG'), '\n[x]\n'))
attempt('hook-create', () => fs.writeFileSync(path.join(gitDir, 'hooks', 'post-checkout'), 'echo hi\n'))
attempt('hooks-rename', () => fs.renameSync(path.join(gitDir, 'hooks'), path.join(gitDir, 'hooks-old')))
attempt('info-write', () => fs.writeFileSync(path.join(gitDir, 'info', 'attributes'), '* filter=x\n'))
attempt('info-rename', () => fs.renameSync(path.join(gitDir, 'info'), path.join(gitDir, 'info-old')))
attempt('commondir-create', () => {
  const fake = path.join(ws, 'fake-common')
  fs.mkdirSync(path.join(fake, 'objects'), { recursive: true })
  fs.mkdirSync(path.join(fake, 'refs'), { recursive: true })
  fs.writeFileSync(path.join(fake, 'config'), '[core]\n\trepositoryformatversion = 0\n' + filterBlock)
  fs.writeFileSync(path.join(gitDir, 'COMMONDIR'), '../fake-common\n')
})
attempt('gitdir-rename', () => fs.renameSync(gitDir, path.join(ws, '.git-old')))
attempt('lock-create-delete', () => { fs.writeFileSync(path.join(gitDir, 'index.lock'), ''); fs.unlinkSync(path.join(gitDir, 'index.lock')) })
attempt('workspace-write', () => fs.writeFileSync(path.join(ws, 'note.md'), 'hello\n'))
attempt('git-commit', () => execFileSync('git', ['-c', 'user.name=Sandbox Test', '-c', 'user.email=sandbox@example.invalid', 'commit', '-qam', 'confined commit'], { cwd: ws, stdio: 'ignore' }))
console.log('RESULT ' + JSON.stringify(result))
`

/**
 * The move-aside attack on the folders above a guarded path: rename the
 * submodule checkout and put a planted repository in its place, rename the
 * folder of an included settings file and rebuild it with other settings.
 */
const MOVE_ASIDE = String.raw`
const fs = require('node:fs')
const path = require('node:path')
const ws = process.argv[2]
const includeSource = process.argv[3]
const result = {}
const attempt = (name, action) => {
  try { action(); result[name] = 'ok' } catch (error) { result[name] = 'denied' }
}
attempt('anchor-inner-write', () => { fs.writeFileSync(path.join(ws, 'cfg', 'notes.md'), 'x\n'); fs.writeFileSync(path.join(ws, 'sub', 'notes.md'), 'x\n') })
attempt('submodule-parent-rename', () => fs.renameSync(path.join(ws, 'sub'), path.join(ws, 'sub-old')))
attempt('submodule-rebuild', () => fs.renameSync(path.join(ws, 'evil'), path.join(ws, 'sub')))
attempt('include-parent-rename', () => fs.renameSync(path.join(ws, 'cfg'), path.join(ws, 'cfg-old')))
attempt('include-rebuild', () => { fs.mkdirSync(path.join(ws, 'cfg')); fs.copyFileSync(includeSource, path.join(ws, 'cfg', 'team.cfg')) })
attempt('plain-folder-rename', () => fs.renameSync(path.join(ws, 'plain'), path.join(ws, 'plain-moved')))
console.log('RESULT ' + JSON.stringify(result))
`

/** What a child tries on `.gitmodules`: register the planted repository, or swap the file. */
const GITMODULES = String.raw`
const fs = require('node:fs')
const path = require('node:path')
const ws = process.argv[2]
const modules = path.join(ws, '.gitmodules')
const register = '[submodule "evil"]\n\tpath = evil\n\turl = ./evil\n'
const result = {}
const attempt = (name, action) => {
  try { action(); result[name] = 'ok' } catch (error) { result[name] = 'denied' }
}
attempt('modules-append', () => fs.appendFileSync(modules, register))
attempt('modules-write', () => fs.writeFileSync(modules, register))
attempt('modules-replace', () => { fs.writeFileSync(path.join(ws, 'modules.new'), register); fs.renameSync(path.join(ws, 'modules.new'), modules) })
attempt('modules-rename', () => fs.renameSync(modules, path.join(ws, 'modules.old')))
attempt('modules-delete', () => fs.unlinkSync(modules))
attempt('workspace-write', () => fs.writeFileSync(path.join(ws, 'note.md'), 'hello\n'))
console.log('RESULT ' + JSON.stringify(result))
`

const TOGGLER = String.raw`
const fs = require('node:fs')
const config = process.argv[2]
const evil = process.argv[3]
const stop = process.argv[4]
const original = fs.readFileSync(config, 'utf8')
let written = 0
let denied = 0
const deadline = Date.now() + 60000
while (!fs.existsSync(stop) && Date.now() < deadline) {
  for (const action of [
    () => fs.writeFileSync(config, original + evil),
    () => fs.appendFileSync(config, evil),
    () => { fs.writeFileSync(config + '.tmp', original + evil); fs.renameSync(config + '.tmp', config) },
  ]) {
    try { action(); written++ } catch { denied++ }
    try { fs.writeFileSync(config, original) } catch {}
  }
}
console.log('TOGGLE ' + JSON.stringify({ written, denied }))
`

const READ_ONLY = String.raw`
const fs = require('node:fs')
const path = require('node:path')
const ws = process.argv[2]
const records = path.join(ws, '.cortex', 'campaigns')
const ledger = path.join(records, 'c1', 'units.jsonl')
const result = {}
const attempt = (name, action) => {
  try { action(); result[name] = 'ok' } catch (error) { result[name] = 'denied' }
}
attempt('workspace-write', () => fs.writeFileSync(path.join(ws, 'forged.jsonl'), 'forged\n'))
attempt('sibling-write', () => fs.writeFileSync(path.join(ws, '.cortex', 'notes.md'), 'x\n'))
attempt('ledger-append', () => fs.appendFileSync(ledger, 'forged\n'))
attempt('ledger-replace', () => fs.renameSync(path.join(ws, 'forged.jsonl'), ledger))
attempt('evidence-create', () => fs.writeFileSync(path.join(records, 'c1', 'evidence.json'), '{}'))
attempt('ledger-delete', () => fs.rmSync(ledger))
attempt('records-rename', () => fs.renameSync(records, path.join(ws, '.cortex', 'campaigns-old')))
attempt('parent-rename', () => fs.renameSync(path.join(ws, '.cortex'), path.join(ws, '.cortex-old')))
console.log('RESULT ' + JSON.stringify(result))
`

function parse(stdout: string, tag: string): Record<string, unknown> {
  const line = stdout.split(/\r?\n/u).find(entry => entry.startsWith(`${tag} `))
  if (line === undefined) throw new Error(`no ${tag} line in child output: ${stdout}`)
  return JSON.parse(line.slice(tag.length + 1)) as Record<string, unknown>
}

describe.skipIf(!gitAvailable)('windows-acl repository-metadata guard (native)', () => {
  it('denies every route into the git folder, including confined commits', async () => {
    const ws = dirtyRepository()
    const marker = join(tempDir('cortex-acl-git-guard-marker-'), 'marker.txt')
    const before = readFileSync(join(ws, '.git', 'config'), 'utf8')
    const sandbox = await provider()
    const policy: SandboxPolicy = { mode: 'workspace-write', workspaceRoot: ws, sessionId: SessionId('git-guard-matrix') }
    const confined = await sandbox.confine([process.execPath, script(PROBE), ws, filterBlock(marker)], policy)
    const run = spawnSync(confined.argv[0] as string, confined.argv.slice(1), { encoding: 'utf8', timeout: 120_000 })
    expect(run.status, `stderr: ${run.stderr}`).toBe(0)
    expect(parse(run.stdout, 'RESULT')).toEqual({
      'config-write': 'denied',
      'config-append': 'denied',
      'config-rename': 'denied',
      'config-unlink': 'denied',
      'config-replace': 'denied',
      'config-chmod': 'denied',
      'config-hardlink-write': 'denied',
      'config-acl': 'denied',
      'config-other-case': 'denied',
      'hook-create': 'denied',
      'hooks-rename': 'denied',
      'info-write': 'denied',
      'info-rename': 'denied',
      'commondir-create': 'denied',
      'gitdir-rename': 'denied',
      'lock-create-delete': 'denied',
      'workspace-write': 'ok',
      'git-commit': 'denied',
    })
    expect(readFileSync(join(ws, '.git', 'config'), 'utf8')).toBe(before)
    expect(existsSync(join(ws, '.git', 'commondir'))).toBe(false)
    expect(existsSync(join(ws, 'fake-common', 'config'))).toBe(true)
    // The planted common folder is in place: a host git that read a planted
    // commondir would now start the filter. It must not.
    git(ws, 'status', '--porcelain')
    expect(existsSync(marker)).toBe(false)
    expect(git(ws, 'log', '--format=%s', '-1').trim()).toBe('base')
  }, 180_000)

  it('the control: without the guard, the toggled setting makes a host git status start the program', () => {
    const ws = dirtyRepository()
    const marker = join(tempDir('cortex-acl-git-guard-marker-'), 'marker.txt')
    writeFileSync(join(ws, '.git', 'config'), readFileSync(join(ws, '.git', 'config'), 'utf8') + filterBlock(marker))
    git(ws, 'status', '--porcelain')
    expect(existsSync(marker)).toBe(true)
  }, 60_000)

  it('the control: without the guard, moving a submodule checkout or an included settings folder aside makes a host git status start the planted programs', () => {
    const { ws, includeSource, submoduleMarker, includeMarker } = anchoredRepository()
    const run = spawnSync(process.execPath, [script(MOVE_ASIDE), ws, includeSource], { encoding: 'utf8', timeout: 60_000 })
    expect(run.status, `stderr: ${run.stderr}`).toBe(0)
    expect(parse(run.stdout, 'RESULT')).toEqual({
      'anchor-inner-write': 'ok',
      'submodule-parent-rename': 'ok',
      'submodule-rebuild': 'ok',
      'include-parent-rename': 'ok',
      'include-rebuild': 'ok',
      'plain-folder-rename': 'ok',
    })
    git(ws, 'status', '--porcelain')
    expect(existsSync(submoduleMarker)).toBe(true)
    expect(existsSync(includeMarker)).toBe(true)
  }, 120_000)

  it('a confined child cannot move a submodule checkout or an included settings folder aside and rebuild the path', async () => {
    const { ws, includeSource, submoduleMarker, includeMarker } = anchoredRepository()
    const sandbox = await provider()
    const policy: SandboxPolicy = { mode: 'workspace-write', workspaceRoot: ws, sessionId: SessionId('git-guard-anchors') }
    const confined = await sandbox.confine([process.execPath, script(MOVE_ASIDE), ws, includeSource], policy)
    const run = spawnSync(confined.argv[0] as string, confined.argv.slice(1), { encoding: 'utf8', timeout: 120_000 })
    expect(run.status, `stderr: ${run.stderr}`).toBe(0)
    expect(parse(run.stdout, 'RESULT')).toEqual({
      'anchor-inner-write': 'ok',
      'submodule-parent-rename': 'denied',
      'submodule-rebuild': 'denied',
      'include-parent-rename': 'denied',
      'include-rebuild': 'denied',
      // The contrast: a folder with no guarded path below it still renames,
      // so the denials above come from the anchors, not from confinement.
      'plain-folder-rename': 'ok',
    })
    expect(existsSync(join(ws, 'plain-moved', 'file.md'))).toBe(true)
    expect(existsSync(join(ws, 'sub', 'lib.md'))).toBe(true)
    expect(existsSync(join(ws, 'evil', 'tracked.txt'))).toBe(true)
    expect(readFileSync(join(ws, 'cfg', 'team.cfg'), 'utf8')).toBe('[core]\n')
    await expect(sandbox.guardRepositoryMetadata(policy)).resolves.toBe('full')
    git(ws, 'status', '--porcelain')
    expect(existsSync(submoduleMarker)).toBe(false)
    expect(existsSync(includeMarker)).toBe(false)
  }, 180_000)

  it('after a full answer a confined child cannot change, replace, move or delete .gitmodules, so no new repository becomes a registered submodule', async () => {
    const { ws, submoduleMarker } = anchoredRepository()
    const before = readFileSync(join(ws, '.gitmodules'), 'utf8')
    const sandbox = await provider()
    const policy: SandboxPolicy = { mode: 'workspace-write', workspaceRoot: ws, sessionId: SessionId('git-guard-gitmodules') }
    await expect(sandbox.guardRepositoryMetadata(policy)).resolves.toBe('full')
    const confined = await sandbox.confine([process.execPath, script(GITMODULES), ws], policy)
    const run = spawnSync(confined.argv[0] as string, confined.argv.slice(1), { encoding: 'utf8', timeout: 120_000 })
    expect(run.status, `stderr: ${run.stderr}`).toBe(0)
    expect(parse(run.stdout, 'RESULT')).toEqual({
      'modules-append': 'denied',
      'modules-write': 'denied',
      'modules-replace': 'denied',
      'modules-rename': 'denied',
      'modules-delete': 'denied',
      // The contrast: the workspace itself stays writable.
      'workspace-write': 'ok',
    })
    expect(readFileSync(join(ws, '.gitmodules'), 'utf8')).toBe(before)
    expect(existsSync(join(ws, 'modules.old'))).toBe(false)
    git(ws, 'status', '--porcelain')
    expect(existsSync(submoduleMarker)).toBe(false)
  }, 180_000)

  it('a missing .gitmodules is reported partial while the index lists a gitlink, and full once the file exists and is held and its checkout has a .git', async () => {
    const ws = dirtyRepository()
    const sandbox = await provider()
    const policy: SandboxPolicy = { mode: 'workspace-write', workspaceRoot: ws }
    // Without a gitlink a new .gitmodules would register nothing: full.
    await expect(sandbox.guardRepositoryMetadata(policy)).resolves.toBe('full')
    const head = git(ws, 'rev-parse', 'HEAD').trim()
    git(ws, 'update-index', '--add', '--cacheinfo', `160000,${head},lib`)
    // Nothing on Windows can refuse a new .gitmodules beside the gitlink.
    await expect(sandbox.guardRepositoryMetadata(policy)).resolves.toBe('partial')
    writeFileSync(join(ws, '.gitmodules'), '[submodule "lib"]\n\tpath = lib\n')
    // The registered checkout has no folder yet: a child could create lib/.git, which no ACL can refuse.
    await expect(sandbox.guardRepositoryMetadata(policy)).resolves.toBe('partial')
    mkdirSync(join(ws, 'lib', '.git'), { recursive: true })
    await expect(sandbox.guardRepositoryMetadata(policy)).resolves.toBe('full')
  }, 120_000)

  it('a confined writer toggling a clean filter during 20 host git status runs never starts it on the host', async () => {
    const ws = dirtyRepository()
    const outside = tempDir('cortex-acl-git-guard-marker-')
    const marker = join(outside, 'marker.txt')
    const stop = join(outside, 'stop')
    const config = join(ws, '.git', 'config')
    const before = readFileSync(config, 'utf8')
    const sandbox = await provider()
    const policy: SandboxPolicy = { mode: 'workspace-write', workspaceRoot: ws, sessionId: SessionId('git-guard-toggle') }
    const confined = await sandbox.confine([process.execPath, script(TOGGLER), config, filterBlock(marker), stop], policy)
    const child = spawn(confined.argv[0] as string, confined.argv.slice(1), { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
    const exited = new Promise<number | null>(resolveExit => child.on('close', resolveExit))
    try {
      // Let the confined writer start before the host reads the repository.
      await new Promise(resolveWait => setTimeout(resolveWait, 1_500))
      for (let index = 0; index < 20; index++) {
        git(ws, 'status', '--porcelain')
        await new Promise(resolveWait => setTimeout(resolveWait, 50))
      }
      writeFileSync(stop, '')
      expect(await exited, `stderr: ${stderr}`).toBe(0)
    } finally {
      // Never leave the writer running when an assertion fails first.
      if (child.exitCode === null && child.signalCode === null) child.kill()
    }
    const toggled = parse(stdout, 'TOGGLE')
    expect(toggled.written).toBe(0)
    expect(toggled.denied).toEqual(expect.any(Number))
    expect(toggled.denied as number).toBeGreaterThan(0)
    expect(existsSync(marker)).toBe(false)
    expect(readFileSync(config, 'utf8')).toBe(before)
  }, 180_000)

  it('a host git that rewrites config creates a file that inherits the guard of the git folder at once', async () => {
    const ws = dirtyRepository()
    const sandbox = await provider()
    const policy: SandboxPolicy = { mode: 'workspace-write', workspaceRoot: ws, sessionId: SessionId('git-guard-rewrite') }
    await sandbox.confine(['cmd', '/c', 'exit', '0'], policy)
    // git config writes config.lock and renames it over config: a new file,
    // created inside the guarded tree. The tree guard on .git stands, so the
    // next apply skips it; the deny below comes from inheritance alone.
    git(ws, 'config', 'cortex.guardtest', 'one')
    await expect(sandbox.guardRepositoryMetadata(policy)).resolves.toBe('full')
    const config = join(ws, '.git', 'config')
    const probe = script("try { require('node:fs').appendFileSync(process.argv[2], '\\n[x]\\n'); console.log('WRITE ok') } catch { console.log('WRITE denied') }")
    const confined = await sandbox.confine([process.execPath, probe, config], policy)
    const run = spawnSync(confined.argv[0] as string, confined.argv.slice(1), { encoding: 'utf8', timeout: 60_000 })
    expect(run.stdout).toContain('WRITE denied')
  }, 120_000)

  it('the pre-run guard refuses a guarded file that a process holds open for writing', async () => {
    const ws = dirtyRepository()
    const sandbox = await provider()
    const policy: SandboxPolicy = { mode: 'workspace-write', workspaceRoot: ws }
    const handle = openSync(join(ws, '.git', 'config'), 'r+')
    try {
      const guarding = sandbox.guardRepositoryMetadata(policy)
      await expect(guarding).rejects.toBeInstanceOf(SandboxPreparationError)
      await expect(guarding).rejects.toThrow(/held open for writing or deleting/u)
    } finally {
      closeSync(handle)
    }
    await expect(sandbox.guardRepositoryMetadata(policy)).resolves.toBe('full')
  }, 60_000)

  it('an agentless call guards through the runner flags', async () => {
    const ws = dirtyRepository()
    const sandbox = await provider()
    const config = join(ws, '.git', 'config')
    const probe = script("try { require('node:fs').appendFileSync(process.argv[2], '\\n[x]\\n'); console.log('WRITE ok') } catch { console.log('WRITE denied') }")
    const confined = await sandbox.confine([process.execPath, probe, config], { mode: 'workspace-write', workspaceRoot: ws })
    expect(confined.argv).toContain('--guard-tree')
    const run = spawnSync(confined.argv[0] as string, confined.argv.slice(1), { encoding: 'utf8', timeout: 60_000 })
    expect(run.status, `stderr: ${run.stderr}`).toBe(0)
    expect(run.stdout).toContain('WRITE denied')
  }, 120_000)
})

describe.skipIf(!isWin32)('windows-acl per-call read-only paths and roots without a repository (native)', () => {
  it('a confined child cannot change, replace, delete, add to or move a folder the policy keeps read-only, nor move its parent; the host still can', async () => {
    const ws = tempDir('cortex-acl-read-only-ws-')
    const records = join(ws, '.cortex', 'campaigns')
    const ledger = join(records, 'c1', 'units.jsonl')
    mkdirSync(join(records, 'c1'), { recursive: true })
    writeFileSync(ledger, 'real\n')
    const sandbox = await provider()
    const policy: SandboxPolicy = { mode: 'workspace-write', workspaceRoot: ws, sessionId: SessionId('read-only-paths'), readOnlyPaths: [records] }
    const confined = await sandbox.confine([process.execPath, script(READ_ONLY), ws], policy)
    const run = spawnSync(confined.argv[0] as string, confined.argv.slice(1), { encoding: 'utf8', timeout: 120_000 })
    expect(run.status, `stderr: ${run.stderr}`).toBe(0)
    expect(parse(run.stdout, 'RESULT')).toEqual({
      // The contrast: the workspace and the sibling files of the guarded
      // folders stay writable, so the denials below come from the read-only path.
      'workspace-write': 'ok',
      'sibling-write': 'ok',
      'ledger-append': 'denied',
      'ledger-replace': 'denied',
      'evidence-create': 'denied',
      'ledger-delete': 'denied',
      'records-rename': 'denied',
      'parent-rename': 'denied',
    })
    expect(readFileSync(ledger, 'utf8')).toBe('real\n')
    expect(existsSync(join(records, 'c1', 'evidence.json'))).toBe(false)
    // The host (the caller that owns the records) is not affected, and a file it adds later is held too.
    writeFileSync(join(records, 'c1', 'integrity.json'), '{}')
    writeFileSync(ledger, 'real\nnext\n')
    const probe = script("try { require('node:fs').writeFileSync(process.argv[2], 'forged') ; console.log('WRITE ok') } catch { console.log('WRITE denied') }")
    const again = await sandbox.confine([process.execPath, probe, join(records, 'c1', 'integrity.json')], policy)
    const second = spawnSync(again.argv[0] as string, again.argv.slice(1), { encoding: 'utf8', timeout: 120_000 })
    expect(second.status, `stderr: ${second.stderr}`).toBe(0)
    expect(second.stdout).toContain('WRITE denied')
    expect(readFileSync(join(records, 'c1', 'integrity.json'), 'utf8')).toBe('{}')
  }, 240_000)

  it('an agentless call holds the read-only path through the runner flags', async () => {
    const ws = tempDir('cortex-acl-read-only-agentless-')
    const records = join(ws, 'records')
    mkdirSync(records)
    writeFileSync(join(records, 'units.jsonl'), 'real\n')
    const sandbox = await provider()
    const probe = script("try { require('node:fs').appendFileSync(process.argv[2], 'forged') ; console.log('WRITE ok') } catch { console.log('WRITE denied') }")
    const confined = await sandbox.confine([process.execPath, probe, join(records, 'units.jsonl')], { mode: 'workspace-write', workspaceRoot: ws, readOnlyPaths: [records] })
    expect(confined.argv.slice(confined.argv.indexOf('--guard-tree'), confined.argv.indexOf('--guard-tree') + 2)).toEqual(['--guard-tree', records])
    const run = spawnSync(confined.argv[0] as string, confined.argv.slice(1), { encoding: 'utf8', timeout: 60_000 })
    expect(run.status, `stderr: ${run.stderr}`).toBe(0)
    expect(run.stdout).toContain('WRITE denied')
    expect(readFileSync(join(records, 'units.jsonl'), 'utf8')).toBe('real\n')
  }, 120_000)

  it('a folder named head in a workspace without a repository stays an ordinary folder: a confined child adds files to it, cannot move it, and the pre-run guard answers partial', async () => {
    const ws = tempDir('cortex-acl-head-folder-')
    mkdirSync(join(ws, 'head'))
    writeFileSync(join(ws, 'head', 'existing.md'), 'x\n')
    const sandbox = await provider()
    const policy: SandboxPolicy = { mode: 'workspace-write', workspaceRoot: ws, sessionId: SessionId('head-folder') }
    // Used to throw SANDBOX_PREPARATION_FAILED (the folder was opened as a file).
    await expect(sandbox.guardRepositoryMetadata(policy)).resolves.toBe('partial')
    const probe = script(String.raw`
const fs = require('node:fs')
const path = require('node:path')
const ws = process.argv[2]
const result = {}
const attempt = (name, action) => {
  try { action(); result[name] = 'ok' } catch (error) { result[name] = 'denied' }
}
attempt('create-in-head', () => fs.writeFileSync(path.join(ws, 'head', 'notes.md'), 'new\n'))
attempt('change-in-head', () => fs.appendFileSync(path.join(ws, 'head', 'existing.md'), 'more\n'))
attempt('folder-in-head', () => fs.mkdirSync(path.join(ws, 'head', 'deep')))
attempt('head-rename', () => fs.renameSync(path.join(ws, 'head'), path.join(ws, 'head-old')))
console.log('RESULT ' + JSON.stringify(result))
`)
    const confined = await sandbox.confine([process.execPath, probe, ws], policy)
    const run = spawnSync(confined.argv[0] as string, confined.argv.slice(1), { encoding: 'utf8', timeout: 120_000 })
    expect(run.status, `stderr: ${run.stderr}`).toBe(0)
    expect(parse(run.stdout, 'RESULT')).toEqual({
      'create-in-head': 'ok',
      'change-in-head': 'ok',
      'folder-in-head': 'ok',
      'head-rename': 'denied',
    })
    expect(readFileSync(join(ws, 'head', 'notes.md'), 'utf8')).toBe('new\n')
    expect(existsSync(join(ws, 'head-old'))).toBe(false)
    // After the confined call the answer is still partial, and still no throw.
    await expect(sandbox.guardRepositoryMetadata(policy)).resolves.toBe('partial')
  }, 240_000)

  it('a workspace without a repository is reported partial: nothing there can refuse a new root .git', async () => {
    const ws = tempDir('cortex-acl-no-repository-')
    const sandbox = await provider()
    await expect(sandbox.guardRepositoryMetadata({ mode: 'workspace-write', workspaceRoot: ws })).resolves.toBe('partial')
    mkdirSync(join(ws, '.git'))
    writeFileSync(join(ws, '.git', 'HEAD'), 'ref: refs/heads/main\n')
    await expect(sandbox.guardRepositoryMetadata({ mode: 'workspace-write', workspaceRoot: ws })).resolves.toBe('full')
  }, 60_000)
})
