/** Chromium inspection and automation through the pinned Chrome DevTools MCP server. @module */

import { fileURLToPath } from 'node:url'
import type { Context } from '@cortex/cordis'
import { BrowserMcpConfig, mountSessionMcp } from '@cortex/experimental-browser-use-runtime/mcp'
import { chromiumNetworkSwitches } from '@cortex/experimental-browser-use-runtime/network'

/** Cordis identity for the Chrome DevTools MCP browser provider. */
export const name = 'experimental-browser-use-chrome-devtools-mcp'

/** Services required for scoped MCP startup and prompt readiness checks. */
export const inject = ['browserUse', 'agents', 'tools', 'systemPrompt']

/** Fixed Chromium launch settings. */
export type Config = BrowserMcpConfig

/** Validate the launch configuration before activation. */
export const Config: typeof BrowserMcpConfig = BrowserMcpConfig

/**
 * Expose Chrome DevTools' upstream catalog through one MCP process per live Session.
 * Every browser connection goes through the internal-network filter, and the server sends no usage statistics or
 * field-data lookups.
 * @param ctx - provider context supplying browser use, Agents, and tools.
 * @param config - validated launch settings and optional tool timeout.
 */
export function apply(ctx: Context, config: Config): void {
  const cli = fileURLToPath(import.meta.resolve('chrome-devtools-mcp/build/src/bin/chrome-devtools-mcp.js'))
  const args = [
    cli, '--no-usage-statistics', '--no-performance-crux', '--no-source-maps', '--isolated', `--headless=${String(config.headless)}`,
  ]
  if (config.executablePath !== undefined) args.push('--executable-path', config.executablePath)
  mountSessionMcp(ctx, {
    name: 'chrome-devtools-mcp',
    exclusive: false,
    command: process.execPath,
    args,
    // The server otherwise asks the public npm registry for a newer version.
    env: { CHROME_DEVTOOLS_MCP_NO_UPDATE_CHECKS: '1', CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS: '1' },
    network: proxyUrl => chromiumNetworkSwitches(proxyUrl).map(flag => `--chrome-arg=${flag}`),
    ...config.toolCallTimeoutMs === undefined ? {} : { toolCallTimeoutMs: config.toolCallTimeoutMs },
  })
}
