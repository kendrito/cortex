import { existsSync, readFileSync } from 'node:fs'
import { Context } from '@cortex/cordis'
import { afterEach, expect, it, vi } from 'vitest'
import { mountSessionMcp } from '@cortex/experimental-browser-use-runtime/mcp'
import * as Provider from '../src/index.ts'

vi.mock('@cortex/experimental-browser-use-runtime/mcp', async importOriginal => ({
  ...await importOriginal<typeof import('@cortex/experimental-browser-use-runtime/mcp')>(),
  mountSessionMcp: vi.fn(),
}))
afterEach(() => {
  vi.clearAllMocks()
  vi.unstubAllEnvs()
})

it('uses the pinned Playwright executable with isolated, network-filtered Chromium launch settings', () => {
  vi.stubEnv('PLAYWRIGHT_MCP_CDP_ENDPOINT', 'http://invalid.example:1')
  vi.stubEnv('PLAYWRIGHT_DISABLE_FORCED_CHROMIUM_PROXIED_LOOPBACK', '1')
  Provider.apply(new Context(), Provider.Config({ mode: 'launch', executablePath: '/custom/chromium', toolCallTimeoutMs: 123 }))
  const options = vi.mocked(mountSessionMcp).mock.calls[0]![1]
  expect(existsSync(options.args[0]!)).toBe(true)
  expect(options).toMatchObject({ name: 'playwright-mcp', exclusive: false, command: process.execPath, toolCallTimeoutMs: 123 })
  expect(options.env?.PLAYWRIGHT_MCP_CDP_ENDPOINT).toBe('')
  expect(options.env?.PLAYWRIGHT_DISABLE_FORCED_CHROMIUM_PROXIED_LOOPBACK).toBe('')
  const config = options.args[options.args.indexOf('--config') + 1]!
  expect(readFileSync(config, 'utf8')).toContain('disable_non_proxied_udp')
  expect(options.args.slice(1)).toEqual(['--browser', 'chromium', '--isolated', '--config', config, '--headless', '--executable-path', '/custom/chromium'])
  expect(options.network('http://127.0.0.1:1')).toEqual(['--proxy-server', 'http://127.0.0.1:1'])
  expect(options.excludedTools).toEqual(['browser_run_code_unsafe'])
  expect('default' in Provider).toBe(false)
})

it('supports headed launch', () => {
  Provider.apply(new Context(), Provider.Config({ mode: 'launch', headless: false }))
  expect(vi.mocked(mountSessionMcp).mock.calls[0]![1].args).not.toContain('--headless')
})

it('cannot attach to a browser Cortex did not launch', () => {
  expect(() => Provider.Config({ mode: 'attach', endpoint: 'http://127.0.0.1:9222' } as never)).toThrow()
})
