/**
 * Source rules of the client wiring, checked on the files themselves:
 * - #6193: no return value of `ctx.throttle` / `ctx.debounce` is used (the client uses neither; E.4);
 * - the fetched body never reaches browser storage (A.5 item 3a): no storage API in src/client;
 * - no outbound request outside same-origin `/api/aidlc/*` (C.2 network probe, F.5 item 6): no absolute
 *   URL, socket, event source or beacon; `fetch` only through `wire.ts` and the plugin entry;
 * - no model-maker names in the client's text (shared context rules);
 * - the old composer chip and the 15 s badge poll are gone (A.7);
 * - no runtime import of another Cortex package (A.7 "Manifest": types only, React external).
 */

import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, it } from 'node:test'

const root = join(process.cwd(), 'src', 'client')

function files(dir: string): string[] {
  const out: string[] = []
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) out.push(...files(p))
    else if (/\.tsx?$/u.test(e.name)) out.push(p)
  }
  return out
}
const sources = files(root).map(p => ({ name: relative(root, p).replace(/\\/gu, '/'), text: readFileSync(p, 'utf8') }))
/** Code without comments (a rule names what it forbids in its own comments). */
const code = (t: string): string => t.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/(^|[^:'"`])\/\/.*$/gmu, '$1')
const hits = (re: RegExp, only?: (name: string) => boolean): string[] =>
  sources.filter(s => only === undefined || only(s.name)).filter(s => re.test(code(s.text))).map(s => s.name)

describe('client source rules', () => {
  it('reads the client sources', () => { assert.ok(sources.length >= 10) })

  it('#6193: no ctx.throttle or ctx.debounce, so no return value of them is used', () => {
    assert.deepEqual(hits(/\.\s*(throttle|debounce)\s*\(/u), [])
  })

  it('no browser storage', () => {
    assert.deepEqual(hits(/\b(localStorage|sessionStorage|indexedDB|caches\.open)\b/u), [])
  })

  it('no request outside same-origin /api/aidlc', () => {
    assert.deepEqual(hits(/https?:\/\/|wss?:\/\/|new\s+WebSocket|new\s+EventSource|sendBeacon|XMLHttpRequest/u), [])
    assert.deepEqual(hits(/\bfetch\s*\(/u, n => n !== 'wire.ts' && n !== 'index.ts'), [])
    // the base and the route names are the contract's, the table the host registers and guards (H1-06)
    const wire = code(sources.find(s => s.name === 'wire.ts')!.text)
    assert.match(wire, /import \{ ACTION_ROUTE_NAMES, API_BASE, READ_ROUTE_NAMES \} from '\.\.\/contract\/routes\.js'/u)
    assert.match(wire, /ROUTES = \{ \.\.\.READ_ROUTE_NAMES, \.\.\.ACTION_ROUTE_NAMES \} as const/u)
    assert.match(code(readFileSync(join(process.cwd(), 'src', 'contract', 'routes.ts'), 'utf8')), /API_BASE = '\/api\/aidlc'/u)
    // no path of its own: nothing in src/client spells a route or the base as a literal
    assert.deepEqual(hits(/['"`]\/api\/|['"`](?:request-changes|run\/resume|kit\/retry|campaign\/(?:stop|unit))['"`]/u), [])
  })

  it('the browser failure text is never shown: a request that did not reach Cortex has the product words (H5-21)', () => {
    const wire = code(sources.find(s => s.name === 'wire.ts')!.text)
    assert.doesNotMatch(wire, /message: e instanceof Error/u)
    assert.doesNotMatch(wire, /WireError\(0, [^,]+, e instanceof Error/u)
    assert.equal((wire.match(/unreachable\(url, e\)/gu) ?? []).length, 3, 'GET JSON, GET text and POST')
  })

  it('no model-maker names', () => {
    assert.deepEqual(sources.filter(s => /claude|anthropic|openai|\bgpt\b|gemini|deepseek/iu.test(s.text)).map(s => s.name), [])
  })

  it('the composer chip and the badge poll are gone', () => {
    assert.deepEqual(hits(/conversation\.input\.left|setInterval/u), [])
  })

  it('no runtime import of another Cortex package', () => {
    const bad: string[] = []
    for (const s of sources) {
      for (const m of s.text.matchAll(/^import\s+(type\s+)?[^'"]*from\s+'([^']+)'/gmu)) {
        const spec = m[2]!
        if (spec.startsWith('.') || spec === 'react') continue
        if (m[1] === undefined) bad.push(`${s.name}: ${spec}`)
      }
    }
    assert.deepEqual(bad, [])
  })
})
