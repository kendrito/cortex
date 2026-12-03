/** The internal-network filter every launched browser is pinned to. @module */

import { assertInternalUrl, startInternalProxy } from '@cortex/http-proxy/internal-network'

/** One provider's running filter. */
export interface BrowserNetwork {
  /** The filter's address; rejects when it cannot listen, and no browser may start then. */
  url: Promise<string>
  /** Drop the filter and every connection through it. */
  close(): Promise<void>
}

/**
 * Start the filter one browser provider sends its browsers through.
 * @returns the filter; its owner closes it after its browsers have stopped.
 */
export function openBrowserNetwork(): BrowserNetwork {
  const proxy = startInternalProxy()
  // A failure reaches each browser start through `url`.
  proxy.catch(() => {})
  return {
    url: proxy.then(opened => opened.url),
    close: () => proxy.then(opened => opened.close(), () => {}),
  }
}

/** Chromium switches that keep WebRTC, which ignores HTTP proxies, from opening its own connections. */
export const WEBRTC_PROXY_ONLY_SWITCHES: readonly string[] = [
  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
  '--webrtc-ip-handling-policy=disable_non_proxied_udp',
]

/**
 * Chromium switches that send every connection, loopback included, through the filter.
 * @param proxyUrl - the filter's address.
 * @returns switches for a directly launched Chromium.
 */
export function chromiumNetworkSwitches(proxyUrl: string): string[] {
  return [`--proxy-server=${proxyUrl}`, '--proxy-bypass-list=<-loopback>', '--disable-quic', ...WEBRTC_PROXY_ONLY_SWITCHES]
}

/**
 * Refuse a tool call whose `url` argument leaves the internal network, before the browser sees it. The filter
 * refuses the connection as well; this check gives the model a reason it can read.
 * @param args - untrusted tool arguments.
 * @throws {PublicNetworkError} when the URL's host is public or does not resolve.
 */
export async function assertBrowserUrlArgument(args: unknown): Promise<void> {
  const url = typeof args === 'object' && args !== null ? (args as { url?: unknown }).url : undefined
  if (typeof url !== 'string' || url.trim() === '') return
  const written = url.trim()
  // Browsers read a bare `host` or `host:port` as a web address.
  const absolute = /^[a-z][a-z\d+.-]*:\/\//iu.test(written) || /^(?:about|data|blob|javascript):/iu.test(written)
    ? written
    : `http://${written.replace(/^\/+/u, '')}`
  if (!URL.canParse(absolute)) return
  if (/^(?:https?|wss?|ftp):/iu.test(absolute)) await assertInternalUrl(absolute)
}
