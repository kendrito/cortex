/**
 * The boundary that keeps model-driven browsers and package installs off the public internet.
 *
 * Only addresses a private network owns are reachable: loopback, RFC 1918, and IPv6 unique-local. A name is
 * reachable only while every address it resolves to is one of those, and the connection is made to the
 * address that was checked, so a second DNS answer cannot change the destination. There is no setting that
 * adds a public destination.
 *
 * Link-local (cloud metadata services) and 100.64.0.0/10 (carrier NAT, and the synthetic addresses some
 * security gateways answer for public names) are not internal.
 * @module @cortex/http-proxy/internal-network
 */

import { lookup as dnsLookup } from 'node:dns/promises'
import { createServer, request as httpRequest } from 'node:http'
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from 'node:http'
import { BlockList, connect, isIP } from 'node:net'
import type { AddressInfo, LookupFunction, Socket } from 'node:net'
import type { Duplex } from 'node:stream'

/** One resolved address. */
export interface ResolvedAddress {
  address: string
  family: number
}

/** Resolves a host name to every address it has. */
export type HostLookup = (host: string) => Promise<readonly ResolvedAddress[]>

/** A destination outside the private network; `message` is what the person or model reads. */
export class PublicNetworkError extends Error {
  /**
   * @param host - the refused host.
   */
  constructor(readonly host: string) {
    super(`Blocked by Cortex: "${host}" is not on the internal network. Public websites, search engines, and public package sources are not available.`)
    this.name = 'PublicNetworkError'
  }
}

const INTERNAL = new BlockList()
INTERNAL.addSubnet('127.0.0.0', 8, 'ipv4')
INTERNAL.addSubnet('10.0.0.0', 8, 'ipv4')
INTERNAL.addSubnet('172.16.0.0', 12, 'ipv4')
INTERNAL.addSubnet('192.168.0.0', 16, 'ipv4')
INTERNAL.addAddress('::1', 'ipv6')
INTERNAL.addSubnet('fc00::', 7, 'ipv6')

/**
 * Whether an IP address belongs to a private network. An IPv4-mapped IPv6 address is judged as its IPv4 address.
 * @param address - IP literal without brackets; anything else is not internal.
 * @returns true for loopback, RFC 1918, and IPv6 unique-local addresses.
 */
export function isInternalAddress(address: string): boolean {
  const family = isIP(address)
  if (family === 0) return false
  // BlockList matches an IPv4-mapped IPv6 address against its IPv4 rules itself.
  return INTERNAL.check(address, family === 6 ? 'ipv6' : 'ipv4')
}

const systemLookup: HostLookup = host => dnsLookup(host, { all: true, order: 'verbatim' })

/** The host as URL parsing reads it, so alternate spellings of one address cannot differ from what is connected to. */
function canonicalHost(host: string): string {
  let parsed: URL
  try {
    parsed = new URL(`http://${isIP(host) === 6 ? `[${host}]` : host}/`)
  } catch (error) {
    throw new PublicNetworkError(host.slice(0, 255) || String(error))
  }
  return parsed.hostname.replace(/^\[|\]$/gu, '').replace(/\.$/u, '')
}

/**
 * Resolve a host that must be on the internal network.
 * @param host - host name or IP literal, with or without brackets, without a port.
 * @param lookup - name resolution; defaults to the operating system's.
 * @returns the checked addresses, never empty.
 * @throws {PublicNetworkError} when the host does not resolve, or any of its addresses is not internal.
 */
export async function resolveInternalHost(host: string, lookup: HostLookup = systemLookup): Promise<readonly ResolvedAddress[]> {
  const name = canonicalHost(host)
  const family = isIP(name)
  if (family !== 0) {
    if (!isInternalAddress(name)) throw new PublicNetworkError(name)
    return [{ address: name, family }]
  }
  // RFC 6761: these names are loopback whatever a resolver answers.
  if (name === 'localhost' || name.endsWith('.localhost')) {
    return [{ address: '127.0.0.1', family: 4 }, { address: '::1', family: 6 }]
  }
  let addresses: readonly ResolvedAddress[]
  try {
    addresses = await lookup(name)
  } catch (error) {
    throw Object.assign(new PublicNetworkError(name), { cause: error })
  }
  if (addresses.length === 0 || addresses.some(entry => !isInternalAddress(entry.address))) throw new PublicNetworkError(name)
  return addresses
}

/**
 * Refuse a URL whose host is not on the internal network.
 * @param url - absolute URL.
 * @param lookup - name resolution; defaults to the operating system's.
 * @throws {PublicNetworkError} when its host is not internal.
 */
export async function assertInternalUrl(url: string, lookup?: HostLookup): Promise<void> {
  await resolveInternalHost(new URL(url).hostname, lookup)
}

/** A running filter; close it with the resource whose traffic it carries. */
export interface InternalProxy {
  /** `http://127.0.0.1:<port>`, as browsers and pnpm take a proxy address. */
  url: string
  /** Stop accepting requests and drop every open connection. */
  close(): Promise<void>
}

/** Headers that describe the connection to this proxy, not the request it carries. */
const PROXY_HEADERS = new Set(['proxy-connection', 'proxy-authorization', 'proxy-authenticate'])

function forwardedHeaders(raw: readonly string[]): OutgoingHttpHeaders {
  const headers: Record<string, string | string[]> = {}
  for (let index = 0; index + 1 < raw.length; index += 2) {
    const name = raw[index] as string
    if (PROXY_HEADERS.has(name.toLowerCase())) continue
    const value = raw[index + 1] as string
    const seen = headers[name]
    headers[name] = seen === undefined ? value : [...Array.isArray(seen) ? seen : [seen], value]
  }
  return headers
}

/** Answer a socket's name resolution with the addresses that were already checked. */
function pinned(addresses: readonly ResolvedAddress[]): LookupFunction {
  return (_hostname, options, callback) => {
    if (options.all === true) callback(null, [...addresses])
    else callback(null, (addresses[0] as ResolvedAddress).address, (addresses[0] as ResolvedAddress).family)
  }
}

/**
 * Start a loopback forward proxy that reaches internal addresses only. It covers plain HTTP and CONNECT
 * (HTTPS, WebSocket), and checks each connection, so redirects, subresources, and page scripts are held to
 * the same rule as a typed URL.
 * @param options - name resolution; defaults to the operating system's.
 * @returns the listening proxy.
 */
export async function startInternalProxy(options: { lookup?: HostLookup } = {}): Promise<InternalProxy> {
  const sockets = new Set<Duplex>()
  const track = (socket: Duplex): void => {
    sockets.add(socket)
    socket.once('close', () => { sockets.delete(socket) })
    // A peer that goes away ends its own connection; there is nothing to recover.
    socket.on('error', () => { socket.destroy() })
  }

  const forward = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    let target: URL
    try {
      target = new URL(request.url ?? '')
    } catch (error) {
      response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }).end(`Not a proxy request: ${String(error)}`)
      return
    }
    if (target.protocol !== 'http:') throw new PublicNetworkError(target.host || target.protocol)
    const addresses = await resolveInternalHost(target.hostname, options.lookup)
    await new Promise<void>((resolve) => {
      const upstream = httpRequest({
        host: target.hostname.replace(/^\[|\]$/gu, ''), port: target.port === '' ? 80 : Number(target.port), method: request.method,
        path: `${target.pathname}${target.search}`, headers: forwardedHeaders(request.rawHeaders), agent: false, lookup: pinned(addresses),
      }, (answer) => {
        response.writeHead(answer.statusCode as number, answer.statusMessage, forwardedHeaders(answer.rawHeaders))
        answer.pipe(response)
        answer.once('error', () => { response.destroy() })
      })
      upstream.once('error', (error) => {
        if (response.headersSent) response.destroy()
        else response.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' }).end(`${target.host}: ${error.message}`)
      })
      response.once('close', () => {
        upstream.destroy()
        resolve()
      })
      request.pipe(upstream)
    })
  }

  const server = createServer((request, response) => {
    forward(request, response).catch((error: unknown) => {
      const refusal = error instanceof PublicNetworkError
      if (response.headersSent) response.destroy()
      else response.writeHead(refusal ? 403 : 502, { 'content-type': 'text/plain; charset=utf-8' }).end(error instanceof Error ? error.message : String(error))
    })
  })
  server.on('connection', track)

  const tunnel = async (request: IncomingMessage, client: Duplex, head: Buffer): Promise<void> => {
    const authority = /^(?<host>\[[^\]]+\]|[^:]+):(?<port>\d{1,5})$/u.exec(request.url ?? '')?.groups
    if (authority === undefined) {
      client.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
      return
    }
    const host = (authority.host as string).replace(/^\[|\]$/gu, '')
    const addresses = await resolveInternalHost(host, options.lookup)
    if (client.destroyed) return
    const upstream: Socket = connect({ host, port: Number(authority.port), lookup: pinned(addresses) })
    track(upstream)
    let open = false
    upstream.once('connect', () => {
      open = true
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length > 0) upstream.write(head)
      upstream.pipe(client)
      client.pipe(upstream)
    })
    upstream.once('close', () => {
      if (open) client.destroy()
      else client.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n')
    })
    client.once('close', () => { upstream.destroy() })
  }
  server.on('connect', (request, client, head) => {
    tunnel(request, client, head).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      const status = error instanceof PublicNetworkError ? '403 Forbidden' : '502 Bad Gateway'
      client.end(`HTTP/1.1 ${status}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: ${String(Buffer.byteLength(message))}\r\nConnection: close\r\n\r\n${message}`)
    })
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  // The filter never keeps a finished process alive; whoever started it closes it.
  server.unref()
  return {
    url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    async close() {
      const closed = new Promise<void>((resolve) => { server.close(() => { resolve() }) })
      for (const socket of sockets) socket.destroy()
      await closed
    },
  }
}
