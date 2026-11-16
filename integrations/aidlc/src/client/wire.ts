/**
 * The pane's HTTP doors (MASTER-PLAN A.5 items 3a, 5, 6, 7): same-origin `/api/aidlc/*` only, the session
 * cookie travels with every request, redirects are refused, nothing is cached and nothing is ever written
 * to browser storage. No other host is ever contacted (C.2 network probe).
 *
 * Request shapes the host routes (A10 read routes, A11 action routes, A13 campaign routes) answer:
 *
 *   GET  snapshot?session=<id>&since=<rev|-1>[&epoch=<e>] -> SnapshotResponse
 *   GET  task?session=<id>&id=<n>                         -> TaskDetail
 *   GET  doc?session=<id>&path=<p>                        -> text/plain (or JSON { text })
 *   GET  requirement?session=<id>&id=<REQ>                -> RequirementDetail
 *   GET  campaign/unit?session=<id>&id=<unit>             -> UnitEvidence
 *   GET  setup?session=<id>&preview=1[&profile=&mode=]    -> SetupPlan (writes nothing); profile and mode:
 *                         the choice held on the setup card (A.8b), when the person changed it
 *   GET  config?session=<id>                              -> RepoConfig (A.8b; src/contract/config.ts)
 *   GET  config?session=<id>&preview=<mode>               -> SetupPlan (writes nothing): what a change to
 *                         that mode would add to the repo, shown before the settings are saved (A.8b)
 *   GET  kit                                              -> KitInfo (Plugins card)
 *   POST approve          { session, approval, nonce }
 *   POST request-changes  { session, approval, nonce, note }
 *   POST run/resume       { session, continue, raiseLimit, continuation }   continuation: the failed turn's
 *                         seq this browser holds (`conversationContinuation`, B24), or null when it
 *                         holds none (then the host's own eligibility decides)
 *   POST kit/retry        { session }
 *   POST campaign/stop    { session }
 *   POST setup            { session, approval, nonce[, config] }   approval: the open `setup` approval, if
 *                         any; config: the RepoConfigValues chosen on the setup card (absent: the defaults)
 *   POST config           { session, nonce, hash, values }   nonce and hash: from the RepoConfig the person
 *                         edited (single use); values: the whole RepoConfigValues (A.8b)
 *   every POST            -> ActionResult  { ok: true, rev } | { ok: false, code, message }
 *
 * The route names and the base are the contract's (`src/contract/routes.ts`), the same table the host
 * registers its routes and builds its agent guard from: nothing here spells a path of its own.
 *
 * A request that never reached Cortex (the browser's fetch rejected) is told to the person in the product's
 * words (`WIRE.unreachable`); the browser's own text ("Failed to fetch") goes to the console only.
 */

import type { ActionResult } from '../contract/index.js'
import { ACTION_ROUTE_NAMES, API_BASE, READ_ROUTE_NAMES } from '../contract/routes.js'
import { WIRE } from './strings.js'

export { API_BASE }

/** Every route the client calls, by name (`setup` and `config` are a GET and a POST on one path). */
export const ROUTES = { ...READ_ROUTE_NAMES, ...ACTION_ROUTE_NAMES } as const

/** The fetch the client uses (window.fetch in the app; a fake in tests). */
export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>

/** A URL under the AIDLC API with its query (values encoded). */
export function apiUrl(route: string, query: Readonly<Record<string, string | number | undefined>> = {}): string {
  const parts: string[] = []
  for (const [k, v] of Object.entries(query)) if (v !== undefined) parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
  return `${API_BASE}/${route}${parts.length ? `?${parts.join('&')}` : ''}`
}

const BASE_INIT: RequestInit = { credentials: 'same-origin', redirect: 'error', cache: 'no-store' }

/** A failed request: the HTTP status (0 for a transport failure) and the host's own code and message. */
export class WireError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message)
    this.name = 'WireError'
  }
}

/** The code of a failure that never reached the host. */
export const NETWORK_CODE = 'network'

/** The words for a request that never reached Cortex; the browser's raw failure text is logged, never shown. */
function unreachable(url: string, e: unknown): string {
  console.warn(`AIDLC: ${url.split('?')[0]!} could not be reached: ${e instanceof Error ? e.message : String(e)}`)
  return WIRE.unreachable
}

function hostMessage(body: unknown, status: number): { code: string; message: string } {
  const b = typeof body === 'object' && body !== null ? body as Record<string, unknown> : {}
  const code = typeof b.code === 'string' ? b.code : `http-${String(status)}`
  const message = typeof b.message === 'string' ? b.message : typeof b.error === 'string' ? b.error : WIRE.httpFailed(status)
  return { code, message }
}

/** GET a JSON body; throws `WireError` on a transport failure, a non-2xx answer or a body that is not JSON. */
export async function getJson(fetchFn: FetchLike, url: string, signal?: AbortSignal): Promise<unknown> {
  let res: Response
  try { res = await fetchFn(url, { ...BASE_INIT, method: 'GET', headers: { accept: 'application/json' }, ...(signal ? { signal } : {}) }) }
  catch (e: unknown) {
    if (signal?.aborted) throw e
    throw new WireError(0, NETWORK_CODE, unreachable(url, e))
  }
  const body: unknown = await res.json().catch(() => undefined)
  if (!res.ok) { const m = hostMessage(body, res.status); throw new WireError(res.status, m.code, m.message) }
  if (body === undefined) throw new WireError(res.status, 'bad-body', WIRE.notJson)
  return body
}

/** GET a document's text: a JSON `{ text }` answer or plain text. */
export async function getText(fetchFn: FetchLike, url: string): Promise<string> {
  let res: Response
  try { res = await fetchFn(url, { ...BASE_INIT, method: 'GET', headers: { accept: 'application/json, text/plain' } }) }
  catch (e: unknown) { throw new WireError(0, NETWORK_CODE, unreachable(url, e)) }
  const type = res.headers.get('content-type') ?? ''
  if (type.includes('json')) {
    const body: unknown = await res.json().catch(() => undefined)
    if (!res.ok) { const m = hostMessage(body, res.status); throw new WireError(res.status, m.code, m.message) }
    const text = typeof body === 'object' && body !== null ? (body as { text?: unknown }).text : undefined
    if (typeof text !== 'string') throw new WireError(res.status, 'bad-body', WIRE.noText)
    return text
  }
  const text = await res.text()
  if (!res.ok) throw new WireError(res.status, `http-${String(res.status)}`, WIRE.httpFailed(res.status))
  return text
}

/** POST an action; never throws: every failure becomes `{ ok: false, code, message }` (A.5 item 5). */
export async function postAction(fetchFn: FetchLike, route: string, body: Record<string, unknown>): Promise<ActionResult> {
  let res: Response
  const url = apiUrl(route)
  try {
    res = await fetchFn(url, { ...BASE_INIT, method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) })
  } catch (e: unknown) {
    return { ok: false, code: NETWORK_CODE, message: unreachable(url, e) }
  }
  const answer: unknown = await res.json().catch(() => undefined)
  const a = typeof answer === 'object' && answer !== null ? answer as Record<string, unknown> : null
  if (res.ok && a !== null && a.ok === true && typeof a.rev === 'number' && Number.isFinite(a.rev)) return { ok: true, rev: a.rev }
  if (a !== null && a.ok === false && typeof a.code === 'string' && typeof a.message === 'string') return { ok: false, code: a.code, message: a.message }
  const m = hostMessage(answer, res.status)
  return { ok: false, code: res.ok ? 'bad-body' : m.code, message: res.ok ? WIRE.notConfirmed : m.message }
}

/** A message for a thrown value. */
export function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}
