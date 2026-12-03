/** Real upstream MCP browser checks against private loopback pages and disposable Chromium. */
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@cortex/cordis'
import type { Plugin } from '@cortex/cordis'
import Loader from '@cortex/cordis-plugin-loader'
import Include from '@cortex/cordis-plugin-include'
import BrowserUse from '@cortex/browser-use'
import SystemPrompt from '@cortex/system-prompt'
import Tools from '@cortex/tools'
import Llm from '@cortex/llm'
import { ToolCallId } from '@cortex/llm'
import Sessions, { SessionId } from '@cortex/session'
import Agents from '@cortex/agent'
import AgentLoop from '@cortex/agent-loop'
import Projections from '@cortex/session-projection'
import { expect } from 'vitest'
import type { BrowserMcpConfig } from '../src/mcp.ts'

export async function verifyMcpBrowser(
  provider: Pick<Plugin.Object<BrowserMcpConfig>, 'apply'>,
  namespace: string,
  navigate: { name: string; arguments(url: string): Record<string, unknown> },
  evaluate: { name: string; arguments(script: string): Record<string, unknown> },
): Promise<void> {
  const executable = process.env.CORTEX_BROWSER_EXECUTABLE!
  const root = await mkdtemp(join(tmpdir(), 'cortex-browser-upstream-'))
  const observed = new Set<string>()
  const server = createServer((request, response) => {
    observed.add(request.url!)
    if (request.url === '/redirect') {
      response.writeHead(302, { Location: 'http://1.1.1.1/' }).end()
      return
    }
    response.writeHead(200, { 'Content-Type': 'text/html', 'Access-Control-Allow-Origin': '*' })
    response.end('<!doctype html><title>CORTEX browser fixture</title><h1>Browser integration works</h1>')
  })
  const ctx = new Context()
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('Fixture has no TCP listener')
    const url = `http://127.0.0.1:${address.port}/${namespace}`
    const browserConfig: BrowserMcpConfig = { mode: 'launch', headless: true, executablePath: executable }
    const modules = new Map<string, unknown>([
      ['browserUse', BrowserUse], ['prompt', SystemPrompt], ['tools', Tools], ['llm', Llm],
      ['sessions', Sessions], ['agents', Agents], ['loop', AgentLoop], ['projections', Projections], ['browser', provider],
    ])
    const configPath = join(root, 'cordis.yml')
    await writeFile(configPath, JSON.stringify([...modules.keys()].map(name => ({ id: name, name, config: name === 'loop' ? { agents: [] } : name === 'browser' ? browserConfig : {} }))))
    ctx.baseUrl = pathToFileURL(root).href + '/'
    await ctx.plugin(Loader)
    ctx.loader.builtins.include = Include
    ctx.loader.internal = {
      version: 'v2',
      async import(specifier: string) {
        if (!modules.has(specifier)) throw new Error(`Unexpected smoke module ${specifier}`)
        return modules.get(specifier)
      },
    } as unknown as NonNullable<typeof ctx.loader.internal>
    await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(configPath).href } })
    await ctx.loader.await()
    const owner = await ctx.agents.create({ sessionId: SessionId('browser-upstream'), meta: { cwd: root } })
    await owner.agent.whenIdle()
    await ctx.systemPrompt.assemble({ agent: owner.agent, scope: owner.agent, signal: new AbortController().signal })
    const schemas = ctx.tools.schemas(owner.agent)
    expect(schemas.length).toBeGreaterThan(5)
    expect(schemas.every(tool => tool.name.startsWith(`mcp__${namespace}__`))).toBe(true)
    const result = await ctx.tools.execute({ agent: owner.agent, name: `mcp__${namespace}__${navigate.name}`, arguments: navigate.arguments(url), callId: ToolCallId('navigate'), signal: new AbortController().signal })
    expect(result.isError, JSON.stringify(result.content)).toBe(false)
    expect(observed.has(`/${namespace}`)).toBe(true)
    expect(result.content.length).toBeGreaterThan(0)
    const call = (name: string, args: Record<string, unknown>) => ctx.tools.execute({ agent: owner.agent, name: `mcp__${namespace}__${name}`, arguments: args, callId: ToolCallId(name), signal: new AbortController().signal })
    for (const address of ['https://8.8.8.8/', 'https://www.google.com/search?q=cortex', 'https://duckduckgo.com/?q=cortex', 'example.com']) {
      const refused = await call(navigate.name, navigate.arguments(address))
      expect(refused.isError).toBe(true)
      expect(JSON.stringify(refused.content)).toContain('Blocked by Cortex')
    }
    // A redirect and a page script never pass a tool argument: only the filter stops them.
    await call(navigate.name, navigate.arguments(`http://127.0.0.1:${address.port}/redirect`))
    const script = await call(evaluate.name, evaluate.arguments(`async () => {
      try { return 'reached ' + (await fetch('https://1.1.1.1/', { mode: 'no-cors' })).type } catch (error) { return 'stopped ' + error }
    }`))
    const internal = await call(evaluate.name, evaluate.arguments(`async () => (await fetch('http://127.0.0.1:${address.port}/script')).status`))
    expect(JSON.stringify([script.content, internal.content])).toMatch(/stopped TypeError/)
    expect(observed.has('/redirect')).toBe(true)
    expect(observed.has('/script')).toBe(true)
    await owner.dispose()
    expect(ctx.tools.schemas(owner.agent)).toEqual([])
  } finally {
    await ctx.fiber.dispose()
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error === undefined) resolve()
        else reject(error)
      })
    })
    await rm(root, { recursive: true, force: true })
  }
}
