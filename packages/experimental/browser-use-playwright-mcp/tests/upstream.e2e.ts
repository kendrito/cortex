import { it } from 'vitest'
import { verifyMcpBrowser } from '../../browser-use-runtime/tests/mcp-upstream.ts'
import * as Provider from '../src/index.ts'

it.skipIf(process.env.CORTEX_BROWSER_EXECUTABLE === undefined)(
  'uses the pinned Playwright MCP server to launch Chromium, visit a loopback page, and refuse the public internet',
  async () => verifyMcpBrowser(Provider, 'playwright-mcp', { name: 'browser_navigate', arguments: url => ({ url }) }, { name: 'browser_evaluate', arguments: script => ({ function: script }) }),
)
