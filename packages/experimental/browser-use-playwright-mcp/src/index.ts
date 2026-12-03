/** Chromium browser tools from the pinned Playwright MCP server. @module */

import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@cortex/cordis'
import { BrowserMcpConfig, mountSessionMcp } from '@cortex/experimental-browser-use-runtime/mcp'

/** Cordis identity for the Playwright MCP browser provider. */
export const name = 'experimental-browser-use-playwright-mcp'

/** Chromium switches the server's command line has no option for: WebRTC may not bypass the filter. */
const BROWSER_CONFIG = fileURLToPath(new URL('../browser-config.json', import.meta.url))

/** Services required for scoped MCP startup and prompt readiness checks. */
export const inject = ['browserUse', 'agents', 'tools', 'systemPrompt']

/** Fixed Chromium launch settings. */
export type Config = BrowserMcpConfig

/** Validate the launch configuration before activation. */
export const Config: typeof BrowserMcpConfig = BrowserMcpConfig

/**
 * Expose Playwright's upstream tools in each live Session's scope.
 * Every browser connection goes through the internal-network filter: no public website or search engine is reachable.
 * The pinned npm server runs under the current Node executable; browser state is not persisted by CORTEX.
 * @param ctx - provider context supplying browser use, Agents, and tools.
 * @param config - validated launch settings and optional tool timeout.
 */
export function apply(ctx: Context, config: Config): void {
  const cli = join(dirname(fileURLToPath(import.meta.resolve('@playwright/mcp/package.json'))), 'cli.js')
  // Upstream environment options can otherwise replace the configured browser
  // mode or import an unrelated profile. Empty values mean absent to its parser.
  const env = Object.fromEntries(Object.keys(process.env)
    .filter(key => key.toUpperCase().startsWith('PLAYWRIGHT_MCP_') || key.toUpperCase() === 'PLAYWRIGHT_DISABLE_FORCED_CHROMIUM_PROXIED_LOOPBACK')
    .map(key => [key, '']))
  const args = [cli, '--browser', 'chromium', '--isolated', '--config', BROWSER_CONFIG]
  if (config.headless) args.push('--headless')
  if (config.executablePath !== undefined) args.push('--executable-path', config.executablePath)
  mountSessionMcp(ctx, {
    name: 'playwright-mcp',
    exclusive: false,
    command: process.execPath,
    args,
    // Playwright sends loopback through a configured proxy unless told otherwise; `env` clears that override.
    network: proxyUrl => ['--proxy-server', proxyUrl],
    // Runs in the server's Node process, where it can open sockets or a second browser outside the filter.
    excludedTools: ['browser_run_code_unsafe'],
    env,
    ...config.toolCallTimeoutMs === undefined ? {} : { toolCallTimeoutMs: config.toolCallTimeoutMs },
  })
}
