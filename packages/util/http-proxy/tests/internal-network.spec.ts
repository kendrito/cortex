/** The internal-network boundary against real loopback sockets. */

import { once } from 'node:events'
import { createServer, request } from 'node:http'
import { connect } from 'node:net'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { assertInternalUrl, isInternalAddress, PublicNetworkError, resolveInternalHost, startInternalProxy } from '../src/internal-network.ts'
import type { HostLookup } from '../src/internal-network.ts'

const cleanup: (() => unknown)[] = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })

const answers: Record<string, string[]> = {
  'intranet.corp': ['127.0.0.1'],
  'www.google.com': ['142.250.1.1'],
  'split.corp': ['10.0.0.1', '8.8.8.8'],
  'zscaler.example': ['100.64.1.1'],
}
const lookup: HostLookup = async host => (answers[host] ?? []).map(address => ({ address, family: 4 }))

describe('addresses', () => {
  it.each(['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.0.9', '::1', 'fd00::1', '::ffff:10.0.0.1'])('%s is internal', (address) => {
    expect(isInternalAddress(address)).toBe(true)
  })
  it.each([
    '8.8.8.8', '172.32.0.1', '172.15.255.255', '192.169.0.1', '100.64.0.1', '169.254.169.254', '0.0.0.0', '224.0.0.1', '255.255.255.255',
    '2606:4700::1111', 'fe80::1', '::', '::ffff:8.8.8.8', 'not-an-address', '',
  ])('%s is not internal', (address) => {
    expect(isInternalAddress(address)).toBe(false)
  })
})

describe('hosts', () => {
  it('accepts names whose every address is internal', async () => {
    expect(await resolveInternalHost('intranet.corp', lookup)).toEqual([{ address: '127.0.0.1', family: 4 }])
    expect((await resolveInternalHost('app.localhost', lookup))[0]?.address).toBe('127.0.0.1')
    expect(await resolveInternalHost('[::1]', lookup)).toEqual([{ address: '::1', family: 6 }])
    await expect(assertInternalUrl('http://intranet.corp/path?q=1', lookup)).resolves.toBeUndefined()
  })
  it.each([
    'www.google.com', 'split.corp', 'zscaler.example', 'unknown.example', '134744072', '0x08080808', '8.8.8.8', '[::ffff:808:808]', 'bad host', '',
  ])('refuses %s', async (host) => {
    await expect(resolveInternalHost(host, lookup)).rejects.toThrow(PublicNetworkError)
  })
  it('refuses a name that cannot be resolved', async () => {
    await expect(resolveInternalHost('x.example', async () => { throw new Error('ENOTFOUND') })).rejects.toThrow('not on the internal network')
  })
})

async function origin() {
  const server = createServer((incoming, response) => {
    if (incoming.url === '/away') {
      response.writeHead(302, { location: 'http://www.google.com/search?q=secret' }).end()
      return
    }
    response.writeHead(200, { 'x-seen': String(incoming.headers['proxy-authorization']), 'set-cookie': ['a=1', 'b=2'] })
    incoming.pipe(response)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  cleanup.push(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections() }))
  return (server.address() as AddressInfo).port
}

async function viaProxy(proxyUrl: string, url: string, body = '') {
  const outgoing = request({ host: '127.0.0.1', port: new URL(proxyUrl).port, method: 'POST', path: url, headers: { 'proxy-authorization': 'secret' } })
  outgoing.end(body)
  const [response] = await once(outgoing, 'response') as [import('node:http').IncomingMessage]
  let text = ''
  for await (const chunk of response) text += String(chunk)
  return { status: response.statusCode, headers: response.headers, text }
}

async function tunnel(proxyUrl: string, authority: string, payload?: string) {
  const socket = connect(Number(new URL(proxyUrl).port), '127.0.0.1')
  cleanup.push(() => socket.destroy())
  socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`)
  const [head] = await once(socket, 'data') as [Buffer]
  if (payload === undefined) return head.toString()
  socket.write(payload)
  const [answer] = await once(socket, 'data') as [Buffer]
  return head.toString() + answer.toString()
}

describe('proxy', () => {
  async function proxy() {
    const opened = await startInternalProxy({ lookup })
    cleanup.push(() => opened.close())
    return opened.url
  }

  it('carries requests to internal hosts without its own headers', async () => {
    const port = await origin()
    const answer = await viaProxy(await proxy(), `http://intranet.corp:${String(port)}/echo`, 'hello')
    expect(answer).toMatchObject({ status: 200, text: 'hello', headers: { 'x-seen': 'undefined', 'set-cookie': ['a=1', 'b=2'] } })
  })

  it('tunnels to internal hosts', async () => {
    const port = await origin()
    const answer = await tunnel(await proxy(), `intranet.corp:${String(port)}`, 'GET /x HTTP/1.1\r\nHost: intranet.corp\r\nConnection: close\r\n\r\n')
    expect(answer).toContain('200 Connection Established')
    expect(answer).toContain('HTTP/1.1 200 OK')
  })

  it.each(['http://www.google.com/search?q=x', 'http://split.corp/', 'http://8.8.8.8/', 'http://169.254.169.254/latest/meta-data/', 'ftp://intranet.corp/'])('refuses %s', async (url) => {
    const answer = await viaProxy(await proxy(), url)
    expect(answer.status).toBe(403)
    expect(answer.text).toContain('Blocked by Cortex')
  })

  it.each(['www.google.com:443', 'duckduckgo.com:443', '1.1.1.1:53', '[2606:4700::1111]:443'])('refuses a tunnel to %s', async (authority) => {
    expect(await tunnel(await proxy(), authority)).toContain('403 Forbidden')
  })

  it('holds a redirect to the same rule', async () => {
    const port = await origin()
    const url = await proxy()
    const moved = await viaProxy(url, `http://intranet.corp:${String(port)}/away`)
    expect(moved.status).toBe(302)
    expect((await viaProxy(url, String(moved.headers.location))).status).toBe(403)
  })

  it('reports malformed requests and unreachable internal hosts', async () => {
    const url = await proxy()
    expect((await viaProxy(url, '/not-absolute')).status).toBe(400)
    expect(await tunnel(url, 'intranet.corp')).toContain('400 Bad Request')
    const closed = createServer()
    closed.listen(0, '127.0.0.1')
    await once(closed, 'listening')
    const { port } = closed.address() as AddressInfo
    await new Promise((resolve) => { closed.close(resolve) })
    expect((await viaProxy(url, `http://intranet.corp:${String(port)}/`)).status).toBe(502)
    expect(await tunnel(url, `intranet.corp:${String(port)}`)).toContain('502 Bad Gateway')
  })

  it('drops open connections when closed', async () => {
    const port = await origin()
    const opened = await startInternalProxy({ lookup })
    const socket = connect(Number(new URL(opened.url).port), '127.0.0.1')
    socket.write(`CONNECT intranet.corp:${String(port)} HTTP/1.1\r\n\r\n`)
    await once(socket, 'data')
    const ended = once(socket, 'close')
    await opened.close()
    await ended
  })
})
