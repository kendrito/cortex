/** Public plugin sources are refused, and pnpm itself cannot reach one. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execa } from 'execa'
import { describe, expect, it, onTestFinished } from 'vitest'
import { initProfile } from '@cortex/app-boot'
import { parseInstallSpec } from '../src/install-spec.ts'
import { runProfilePnpm, viewProfilePackage } from '../src/operations.ts'
import {
  assertInternalArguments, assertLocalSpec, internalPlan, internalRegistries, isInternalRegistry, openInternalRun, PublicSourceError,
} from '../src/source-policy.ts'

const INTERNAL = 'http://10.1.2.3:4873/'
// Addresses, so no case depends on the machine's name resolution.
const PUBLIC = 'https://104.16.0.1/'
const own = async () => INTERNAL

describe('specs', () => {
  it.each([
    'github:acme/plugin', 'gitlab:acme/plugin', 'gist:abc', 'https://github.com/acme/plugin', 'https://github.com/acme/plugin.git',
    'git+https://git.corp/acme/plugin.git', 'git+ssh://git@github.com/acme/plugin.git', 'git@github.com:acme/plugin.git',
    'https://registry.npmjs.org/x/-/x-1.0.0.tgz', 'plugin@github:acme/plugin', 'plugin@https://example.com/x.tgz', 'plugin@acme/plugin',
  ])('refuses %s', (spec) => {
    expect(() => { assertLocalSpec(parseInstallSpec(spec)) }).toThrow(PublicSourceError)
  })
  it.each([join(tmpdir(), 'plugin'), `file:${join(tmpdir(), 'plugin.tgz')}`, 'plugin', '@corp/plugin@^1.2.0', 'plugin@npm:other@1.0.0', 'plugin@latest'])('allows %s', (spec) => {
    expect(() => { assertLocalSpec(parseInstallSpec(spec)) }).not.toThrow()
  })
})

describe('registries', () => {
  it('keeps internal registries only', async () => {
    expect(await isInternalRegistry('https://registry.npmjs.org.invalid/')).toBe(false)
    expect(await isInternalRegistry('not a url')).toBe(false)
    expect(await isInternalRegistry('http://localhost:4873/')).toBe(true)
    expect(await internalRegistries({ registry: PUBLIC, fallbackRegistries: [PUBLIC, INTERNAL], resolved: PUBLIC }))
      .toEqual({ registry: null, fallbackRegistries: [INTERNAL], resolved: null })
    expect(await internalRegistries({ registry: INTERNAL, fallbackRegistries: [], resolved: INTERNAL }))
      .toEqual({ registry: INTERNAL, fallbackRegistries: [], resolved: INTERNAL })
  })
  it('refuses a plan with no internal registry', async () => {
    expect(await internalPlan([PUBLIC, INTERNAL, null], null)).toEqual([INTERNAL])
    expect(await internalPlan([null], INTERNAL)).toEqual([null])
    await expect(internalPlan([null], null)).rejects.toThrow('the public npm registry')
    await expect(internalPlan([PUBLIC, null], null)).rejects.toThrow(PUBLIC)
  })
})

describe('pnpm arguments', () => {
  it.each([
    [['add', 'github:acme/plugin']], [['add', 'plugin', `--registry=${PUBLIC}`]], [['add', 'plugin', '--registry', INTERNAL]],
    [['add', 'plugin', '--config.registry=https://registry.npmjs.org/']], [['add', 'plugin', '--@corp:registry=https://registry.npmjs.org/']],
    [['add', 'plugin', '--config.https-proxy=']], [['add', 'plugin', '--no-proxy=*']], [['add', 'plugin', '--userconfig=x']],
    [['add', '-g', 'plugin']], [['-C', 'x', 'add', 'plugin']], [['dlx', 'plugin']], [['exec', 'curl']], [['create', 'plugin']], [['config', 'set', 'registry', PUBLIC]],
    [['self-update']], [['add', '--', 'plugin']],
  ])('refuses %j', async (args) => {
    await expect(assertInternalArguments(args, own)).rejects.toThrow(PublicSourceError)
  })
  it('refuses a package name while no internal registry answers for it', async () => {
    await expect(assertInternalArguments(['add', 'plugin'], async () => 'https://104.16.0.1/')).rejects.toThrow(PUBLIC)
    await expect(assertInternalArguments(['add', 'plugin'], async () => null)).rejects.toThrow('the public npm registry')
  })
  it.each([
    [['add', 'plugin']], [['add', 'plugin', `--registry=${INTERNAL}`]], [['add', join(tmpdir(), 'plugin')]], [['remove', 'plugin']], [['list', '--depth=0']],
    [['install', '--frozen-lockfile']], [['config', 'get', 'registry']], [[]],
  ])('allows %j', async (args) => {
    await expect(assertInternalArguments(args, own)).resolves.toBeUndefined()
  })
})

const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
const available = !(await execa(pnpm, ['--version'], { reject: false })).failed

describe.skipIf(!available)('a real pnpm run', () => {
  function directory() {
    const dir = mkdtempSync(join(tmpdir(), 'cortex-source-policy-'))
    onTestFinished(() => { rmSync(dir, { recursive: true, force: true }) })
    return dir
  }

  it.each([
    ['the machine settings', ''],
    ['a bypass list', 'noproxy=registry.npmjs.org,*\nno-proxy=registry.npmjs.org\n'],
    ['another proxy', 'proxy=null\nhttps-proxy=null\n'],
    ['a public scope registry', '@types:registry=https://registry.npmjs.org/\n'],
  ])('cannot reach the public registry with %s', { timeout: 60_000 }, async (_label, npmrc) => {
    const dir = directory()
    writeFileSync(join(dir, 'package.json'), '{"private":true}')
    writeFileSync(join(dir, '.npmrc'), npmrc)
    await using network = await openInternalRun()
    const result = await execa(pnpm, [
      'add', '@types/ms@2.1.0', '--config.fetch-retries=0',
      `--config.cache-dir=${join(dir, 'cache')}`, `--config.store-dir=${join(dir, 'store')}`, `--config.state-dir=${join(dir, 'state')}`,
      ...network.flags,
    ], { cwd: dir, env: { NO_PROXY: '*', ...network.env }, reject: false, timeout: 50_000 })
    expect(result.exitCode).not.toBe(0)
    expect(result.stdout + result.stderr).toMatch(/FETCH_FAIL|fetch failed/)
  })

  it('reaches an internal registry', { timeout: 60_000 }, async () => {
    const asked: string[] = []
    const server = createServer((request, response) => { asked.push(request.url ?? ''); response.writeHead(404).end('{}') })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    onTestFinished(() => { server.close() })
    const dir = directory()
    writeFileSync(join(dir, 'package.json'), '{"private":true}')
    const registry = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/`
    expect((await viewProfilePackage(dir, 'corp-plugin', { command: pnpm, timeoutMs: 50_000, registry })).exitCode).not.toBe(0)
    expect(asked).toContain('/corp-plugin')
  })

  it('refuses a public spec before pnpm starts', async () => {
    const dir = directory()
    initProfile(dir, [])
    const context = { profile: 'test', dir, installAnchor: join(dir, 'package.json'), cwd: dir }
    for (const args of [['add', 'github:acme/plugin'], ['add', 'plugin', `--registry=${PUBLIC}`], ['dlx', 'plugin']]) {
      const result = await runProfilePnpm(context, args, { command: 'never-started', execution: 'service', outputBytes: 4096 })
      expect(result.exitCode).toBe(1)
      expect(result.output).toContain('Blocked by Cortex')
      expect(result.output).toContain('nothing was installed')
    }
  })
})
