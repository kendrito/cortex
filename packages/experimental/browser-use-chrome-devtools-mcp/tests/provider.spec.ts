import { existsSync } from 'node:fs'
import { Context } from '@cortex/cordis'
import { afterEach, expect, it, vi } from 'vitest'
import { mountSessionMcp } from '@cortex/experimental-browser-use-runtime/mcp'
import * as Provider from '../src/index.ts'

vi.mock('@cortex/experimental-browser-use-runtime/mcp', async importOriginal => ({
  ...await importOriginal<typeof import('@cortex/experimental-browser-use-runtime/mcp')>(),
  mountSessionMcp: vi.fn(),
}))
afterEach(() => vi.clearAllMocks())

const PRIVACY = ['--no-usage-statistics', '--no-performance-crux', '--no-source-maps', '--isolated']

it('resolves the installed DevTools CLI and selects isolated, network-filtered headed or headless launch', () => {
  Provider.apply(new Context(), Provider.Config({ mode: 'launch', executablePath: '/custom/chrome', toolCallTimeoutMs: 456 }))
  const options = vi.mocked(mountSessionMcp).mock.calls[0]![1]
  expect(existsSync(options.args[0]!)).toBe(true)
  expect(options).toMatchObject({ name: 'chrome-devtools-mcp', exclusive: false, command: process.execPath, toolCallTimeoutMs: 456 })
  expect(options.args.slice(1)).toEqual([...PRIVACY, '--headless=true', '--executable-path', '/custom/chrome'])
  expect(options.network('http://127.0.0.1:1')).toEqual(expect.arrayContaining(['--chrome-arg=--proxy-server=http://127.0.0.1:1', '--chrome-arg=--proxy-bypass-list=<-loopback>']))
  Provider.apply(new Context(), Provider.Config({ mode: 'launch', headless: false }))
  expect(vi.mocked(mountSessionMcp).mock.calls[1]![1].args.slice(1)).toEqual([...PRIVACY, '--headless=false'])
  expect('default' in Provider).toBe(false)
})

it('cannot attach to a browser Cortex did not launch', () => {
  expect(() => Provider.Config({ mode: 'attach', endpoint: 'http://127.0.0.1:9222' } as never)).toThrow()
})
