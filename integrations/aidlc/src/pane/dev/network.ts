/**
 * The network probe's allowlist (MASTER-PLAN C.2 item 3, J row 15): which requests the pane may cause.
 *
 * - `harness` (the stand-alone harness or the mockup, no server): nothing leaves the page. Only inline
 *   `data:` / `blob:` URLs and the page's own static files (the `file:` tree or the same origin, never
 *   under `/api/`) are allowed.
 * - `scripted` (the app with the scripted source): the pane makes no request of its own: same-origin
 *   app traffic other than `/api/aidlc/*` passes (the app's own control stream and assets), any
 *   `/api/aidlc/*` request or any other host fails.
 * - `real` (the app with the real source): same-origin `/api/aidlc/*`, the app's own control stream
 *   (same-origin WebSocket, or a path the caller names in `controlPaths`) and nothing else; any other
 *   host fails.
 * Pure; the parity probes load the built copy (`.cache/dev/probe-network.mjs`).
 */

export type NetworkMode = 'harness' | 'scripted' | 'real'

export interface NetworkVerdict { ok: boolean; reason: string }

export interface NetworkOptions {
  /** Same-origin paths of the app's control stream when it is not a WebSocket (real mode). */
  controlPaths?: readonly string[]
}

function parse(url: string): URL | null { try { return new URL(url) } catch { return null } }
const sameHost = (a: URL, b: URL): boolean => a.hostname === b.hostname && (a.port || defaultPort(a)) === (b.port || defaultPort(b))
function defaultPort(u: URL): string { return u.protocol === 'https:' || u.protocol === 'wss:' ? '443' : u.protocol === 'http:' || u.protocol === 'ws:' ? '80' : '' }
const isWs = (u: URL): boolean => u.protocol === 'ws:' || u.protocol === 'wss:'

/** Whether a request seen while the page at `pageUrl` shows the pane is allowed in `mode`. */
export function checkRequest(url: string, pageUrl: string, mode: NetworkMode, opts: NetworkOptions = {}): NetworkVerdict {
  const u = parse(url); const page = parse(pageUrl)
  if (u === null) return { ok: false, reason: 'not a URL' }
  if (u.protocol === 'data:' || u.protocol === 'blob:' || u.protocol === 'about:') return { ok: true, reason: 'inline' }
  if (page === null) return { ok: false, reason: 'page URL unknown' }
  if (u.protocol === 'file:') return page.protocol === 'file:' && mode === 'harness' ? { ok: true, reason: 'local file' } : { ok: false, reason: 'file request from a served page' }
  const local = sameHost(u, page) && (u.protocol === page.protocol || (isWs(u) && (page.protocol === 'http:' || page.protocol === 'https:')))
  if (!local) return { ok: false, reason: `other host ${u.host}` }
  const aidlc = u.pathname.startsWith('/api/aidlc/') || u.pathname === '/api/aidlc'
  if (mode === 'harness') return u.pathname.startsWith('/api/') || isWs(u) ? { ok: false, reason: 'the harness has no server API' } : { ok: true, reason: 'harness file' }
  if (mode === 'scripted') return aidlc ? { ok: false, reason: 'the scripted source makes no AIDLC request' } : { ok: true, reason: 'app traffic' }
  if (aidlc) return { ok: true, reason: 'AIDLC route' }
  if (isWs(u) || (opts.controlPaths ?? []).some(p => u.pathname === p || u.pathname.startsWith(p.endsWith('/') ? p : p + '/'))) return { ok: true, reason: 'control stream' }
  return { ok: false, reason: `same-origin ${u.pathname} is neither an AIDLC route nor the control stream` }
}
