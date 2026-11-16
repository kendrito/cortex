/**
 * Repository-metadata guard primitives: AclSandbox guard validation, the
 * real `guardPath` security descriptor edits (deny for the write SID plus an
 * explicit Medium no-write-up label, idempotent; an anchor folder: a rename,
 * delete and re-ACL deny on the folder alone), the held-writer probe, and
 * the runner's `--guard-*` flag contract. End-to-end access checks through
 * the provider live in sandbox-local's git-guard-acl.spec.ts.
 */

import { spawnSync } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

import { assertNoOpenWriters, guardPath } from '../src/acl.ts'
import { allocPtrSlot, decodePtr, win32Sync } from '../src/ffi.ts'
import type { NativePtr, Win32Bindings } from '../src/ffi.ts'
import { AclSandbox, AclWriteGrant, workspaceWriteSid } from '../src/index.ts'
import { makeWellKnownSid } from '../src/token.ts'
import * as abi from '../src/win32-abi.ts'

const isWin32 = process.platform === 'win32'
const runnerEntry = fileURLToPath(new URL('../src/runner.ts', import.meta.url))
const scratch: string[] = []

afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function tempDir(prefix: string): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(dir)
  return dir
}

function repository(): string {
  const ws = tempDir('cortex-acl-guard-ws-')
  mkdirSync(join(ws, '.git', 'hooks'), { recursive: true })
  writeFileSync(join(ws, '.git', 'config'), '[core]\n')
  return ws
}

describe('AclSandbox guard validation', () => {
  it('accepts guards only for workspace-write with managed DACLs, existing, inside a writable directory', () => {
    const ws = repository()
    const outside = tempDir('cortex-acl-guard-outside-')
    writeFileSync(join(outside, 'config'), '')
    const base = { writableDirs: [ws], tempDir: null, writeSid: workspaceWriteSid(ws), mode: 'workspace-write' as const }
    expect(() => new AclSandbox({ ...base, guards: [{ path: join(ws, '.git', 'config'), kind: 'file' }] })).not.toThrow()
    expect(() => new AclSandbox({ ...base, manageDacls: false, guards: [{ path: join(ws, '.git', 'config'), kind: 'file' }] }))
      .toThrow(/guards require workspace-write with managed DACLs/u)
    expect(() => new AclSandbox({ writableDirs: [], mode: 'read-only', guards: [{ path: join(ws, '.git', 'config'), kind: 'file' }] }))
      .toThrow(/guards require workspace-write with managed DACLs/u)
    expect(() => new AclSandbox({ ...base, guards: [{ path: join(ws, '.git', 'missing'), kind: 'file' }] }))
      .toThrow(/guard path does not exist/u)
    expect(() => new AclSandbox({ ...base, guards: [{ path: join(outside, 'config'), kind: 'file' }] }))
      .toThrow(/guard path is outside the writable directories/u)
  })
})

/** The `icacls` view of one path (the guard edits as Windows reports them). */
function icacls(path: string): string {
  const result = spawnSync('icacls', [path], { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`icacls failed: ${result.stdout}${result.stderr}`)
  return result.stdout
}

function sidFromString(api: Win32Bindings, sid: string): NativePtr {
  const slot = allocPtrSlot()
  if (api.convertStringSidToSidW(sid, slot) === 0) throw new Error(`ConvertStringSidToSidW failed for ${sid}`)
  const ptr = decodePtr(slot)
  if (ptr === null) throw new Error(`ConvertStringSidToSidW returned null for ${sid}`)
  return ptr
}

describe.skipIf(!isWin32)('guardPath and the held-writer probe (real Win32)', () => {
  it('denies the write SID and labels files and trees Medium; new files in a tree inherit both; a second apply changes nothing', () => {
    const api = win32Sync()
    const ws = repository()
    const sid = workspaceWriteSid(ws)
    const sidPtr = sidFromString(api, sid)
    const medium = makeWellKnownSid(api, abi.WinMediumLabelSid)
    try {
      const outsideConfig = join(ws, 'team.cfg')
      writeFileSync(outsideConfig, '[core]\n')
      const gitDir = join(ws, '.git')
      guardPath(api, outsideConfig, 'file', sidPtr, medium)
      guardPath(api, gitDir, 'tree', sidPtr, medium)
      const configView = icacls(outsideConfig)
      // A SID string holds only S, digits and dashes: nothing to escape.
      expect(configView).toMatch(new RegExp(`${sid}:\\(DENY\\)`, 'u'))
      expect(configView).toMatch(/Mandatory Label\\Medium Mandatory Level:\(NW\)/u)
      const gitView = icacls(gitDir)
      expect(gitView).toMatch(/Mandatory Label\\Medium Mandatory Level:\(OI\)\(CI\)\(NW\)/u)
      expect(gitView).toMatch(new RegExp(`${sid}:\\(OI\\)\\(CI\\)\\(DENY\\)`, 'u'))
      // Existing contents and a file a host creates later (git writes
      // config.lock, then renames it over config) inherit the deny and label.
      const config = join(gitDir, 'config')
      writeFileSync(join(gitDir, 'config.lock'), '[core]\n')
      for (const path of [config, join(gitDir, 'hooks'), join(gitDir, 'config.lock')]) {
        const view = icacls(path)
        expect(view, path).toMatch(new RegExp(`${sid}:\\(I\\)(\\(OI\\)\\(CI\\))?\\(DENY\\)`, 'u'))
        expect(view, path).toMatch(/Medium Mandatory Level:\(I\)/u)
      }
      guardPath(api, gitDir, 'tree', sidPtr, medium)
      expect(icacls(gitDir)).toBe(gitView)
      guardPath(api, outsideConfig, 'file', sidPtr, medium)
      expect(icacls(outsideConfig)).toBe(configView)
      expect(icacls(outsideConfig).split(sid).length - 1).toBe(1)
    } finally {
      api.localFree(sidPtr)
      api.localFree(medium)
    }
  })

  it('an anchor folder gets a deny of rename, delete and re-ACL on itself only: no label, nothing inherited, a second apply changes nothing', () => {
    const api = win32Sync()
    const ws = repository()
    const sid = workspaceWriteSid(ws)
    const sidPtr = sidFromString(api, sid)
    const medium = makeWellKnownSid(api, abi.WinMediumLabelSid)
    try {
      const anchor = join(ws, 'cfg')
      mkdirSync(anchor)
      writeFileSync(join(anchor, 'team.cfg'), '[core]\n')
      guardPath(api, anchor, 'anchor', sidPtr, medium)
      const view = icacls(anchor)
      // No inheritance flags stand between the SID and the deny.
      expect(view).toMatch(new RegExp(`${sid}:\\(DENY\\)`, 'u'))
      expect(view).not.toMatch(/Mandatory Label/u)
      // Not inherited: an existing file and a new one inside carry no deny.
      writeFileSync(join(anchor, 'notes.md'), 'x\n')
      for (const inside of [join(anchor, 'team.cfg'), join(anchor, 'notes.md')]) expect(icacls(inside), inside).not.toMatch(/DENY/u)
      guardPath(api, anchor, 'anchor', sidPtr, medium)
      expect(icacls(anchor)).toBe(view)
    } finally {
      api.localFree(sidPtr)
      api.localFree(medium)
    }
  })

  it('refuses a file held open for writing and passes once it is closed; folders too', () => {
    const api = win32Sync()
    const ws = repository()
    const config = join(ws, '.git', 'config')
    const handle = openSync(config, 'r+')
    try {
      expect(() => assertNoOpenWriters(api, config, false)).toThrow(/held open for writing or deleting/u)
    } finally {
      closeSync(handle)
    }
    expect(() => assertNoOpenWriters(api, config, false)).not.toThrow()
    expect(() => assertNoOpenWriters(api, join(ws, '.git'), true)).not.toThrow()
    const reader = openSync(config, 'r')
    try {
      expect(() => assertNoOpenWriters(api, config, false)).not.toThrow()
    } finally {
      closeSync(reader)
    }
  })
})

describe.skipIf(!isWin32)('AclWriteGrant.guard and AclSandbox guards (real Win32)', () => {
  it('guards the given paths once per kind, probes the entries and the given settings files, and frees its label SID', () => {
    const ws = repository()
    const config = join(ws, '.git', 'config')
    writeFileSync(join(ws, 'team.cfg'), '[core]\n')
    const grant = AclWriteGrant.create(workspaceWriteSid(ws))
    try {
      grant.guard([])
      const entries = [
        { path: join(ws, '.git'), kind: 'tree' as const },
        { path: join(ws, 'team.cfg'), kind: 'file' as const },
      ]
      grant.guard(entries)
      const view = icacls(config)
      grant.guard(entries, { probeWriters: true })
      grant.guard(entries, { probeWriters: true, probeFiles: [config] })
      expect(icacls(config)).toBe(view)
      expect(view).toMatch(/Medium Mandatory Level/u)
      const handle = openSync(config, 'r+')
      try {
        expect(() => { grant.guard(entries, { probeWriters: true, probeFiles: [config] }) }).toThrow(/held open for writing or deleting/u)
        expect(() => { grant.guard(entries, { probeFiles: [config] }) }).not.toThrow()
      } finally {
        closeSync(handle)
      }
    } finally {
      grant.dispose()
    }
  })

  it('AclSandbox applies its guards during init and spawns a child that cannot write them', async () => {
    const ws = repository()
    const config = join(ws, '.git', 'config')
    const sandbox = new AclSandbox({
      writableDirs: [ws], tempDir: null, writeSid: workspaceWriteSid(ws), mode: 'workspace-write',
      guards: [{ path: join(ws, '.git'), kind: 'tree' }],
    })
    await sandbox.init()
    try {
      const child = sandbox.spawn({
        command: process.execPath,
        args: ['-e', "try { require('node:fs').appendFileSync(process.argv[1], '[x]'); console.log('WRITE-OK') } catch { console.log('WRITE-DENIED') }", config],
      })
      const result = await child.wait()
      expect(result.stdout.toString('utf8')).toContain('WRITE-DENIED')
    } finally {
      sandbox.dispose()
    }
    expect(icacls(config)).toMatch(/Medium Mandatory Level/u)
  }, 60_000)
})

describe.skipIf(!isWin32)('runner --guard-* contract', () => {
  function runRunner(args: string[]) {
    return spawnSync(process.execPath, ['--import', 'tsx/esm', runnerEntry, ...args], { timeout: 60_000, encoding: 'utf8' })
  }

  it('refuses guard flags under read-only and with seam-managed SIDs, and an unknown guard kind', () => {
    const ws = repository()
    const temp = tempDir('cortex-acl-guard-temp-')
    const readOnly = runRunner(['--workspace', ws, '--temp', temp, '--mode', 'read-only', '--guard-file', join(ws, '.git', 'config'), '--', 'cmd', '/c', 'exit', '0'])
    expect(readOnly.status).toBe(127)
    expect(readOnly.stderr).toContain('windows-acl-run: --guard-* flags require standalone workspace-write')
    const managed = runRunner([
      '--workspace', ws, '--temp', temp, '--mode', 'workspace-write',
      '--write-sid', workspaceWriteSid(ws), '--temp-write-sid', 'S-1-4-1-1',
      '--guard-file', join(ws, '.git', 'config'), '--', 'cmd', '/c', 'exit', '0',
    ])
    expect(managed.status).toBe(127)
    expect(managed.stderr).toContain('--guard-* flags require standalone workspace-write')
    const unknown = runRunner(['--workspace', ws, '--temp', temp, '--mode', 'workspace-write', '--guard-folder', join(ws, '.git'), '--', 'cmd', '/c', 'exit', '0'])
    expect(unknown.status).toBe(127)
    expect(unknown.stderr).toContain('unknown argument: --guard-folder')
  }, 60_000)

  it('refuses a guard path outside the workspace before anything is granted', () => {
    const ws = repository()
    const outside = tempDir('cortex-acl-guard-outside-')
    writeFileSync(join(outside, 'config'), '')
    const temp = tempDir('cortex-acl-guard-temp-')
    const result = runRunner(['--workspace', ws, '--temp', temp, '--mode', 'workspace-write', '--guard-file', join(outside, 'config'), '--', 'cmd', '/c', 'exit', '0'])
    expect(result.status).toBe(127)
    expect(result.stderr).toContain('guard path is outside the writable directories')
    expect(icacls(join(outside, 'config'))).not.toMatch(/DENY/u)
  }, 60_000)

  it('a standalone workspace-write run guards the flagged paths: the confined child cannot append to config', () => {
    const ws = repository()
    const temp = tempDir('cortex-acl-guard-temp-')
    const config = join(ws, '.git', 'config')
    const result = runRunner([
      '--workspace', ws, '--temp', temp, '--mode', 'workspace-write',
      '--guard-tree', join(ws, '.git'),
      '--', process.execPath, '-e',
      "try { require('node:fs').appendFileSync(process.argv[1], '[x]'); console.log('WRITE-OK') } catch { console.log('WRITE-DENIED') }",
      config,
    ])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('WRITE-DENIED')
    expect(result.stdout).not.toContain('WRITE-OK')
  }, 60_000)

  it('a standalone run with --guard-anchor: the confined child cannot move the folder aside but still writes inside it', () => {
    const ws = repository()
    const temp = tempDir('cortex-acl-guard-temp-')
    const anchor = join(ws, 'cfg')
    mkdirSync(anchor)
    writeFileSync(join(anchor, 'team.cfg'), '[core]\n')
    const result = runRunner([
      '--workspace', ws, '--temp', temp, '--mode', 'workspace-write',
      '--guard-anchor', anchor, '--guard-file', join(anchor, 'team.cfg'),
      '--', process.execPath, '-e',
      [
        "const fs = require('node:fs')",
        "const attempt = (name, action) => { try { action(); console.log(name + '=ok') } catch { console.log(name + '=denied') } }",
        "attempt('inner-write', () => fs.writeFileSync(process.argv[1] + '/notes.md', 'x'))",
        "attempt('rename', () => fs.renameSync(process.argv[1], process.argv[1] + '-old'))",
        "attempt('remove', () => fs.rmSync(process.argv[1], { recursive: true }))",
        "attempt('guarded-file-write', () => fs.appendFileSync(process.argv[1] + '/team.cfg', '[x]'))",
      ].join('\n'),
      anchor,
    ])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout.trim().split(/\r?\n/u)).toEqual(['inner-write=ok', 'rename=denied', 'remove=denied', 'guarded-file-write=denied'])
    expect(existsSync(join(anchor, 'team.cfg'))).toBe(true)
  }, 60_000)
})
