import { it } from 'vitest'
import { verifyMcpBrowser } from '../../browser-use-runtime/tests/mcp-upstream.ts'
import * as Provider from '../src/index.ts'

it.skipIf(process.env.CORTEX_BROWSER_EXECUTABLE === undefined)(
  'uses the pinned Chrome DevTools MCP server to launch Chromium, visit a loopback page, and refuse the public internet',
  async () => verifyMcpBrowser(Provider, 'chrome-devtools-mcp', { name: 'new_page', arguments: url => ({ url }) }, { name: 'evaluate_script', arguments: script => ({ pageId: 1, function: script }) }),
)
