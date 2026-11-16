import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { checkRequest, ENDURANCE_LIMITS, formatParams, HOST_FULL_UNDER_PX, leavesFullscreen, LEAVE_FULLSCREEN_EVENT, PARAM_LIMITS, parseParams, share } from '../../src/pane/dev/index.js'

test('harness leaves full screen on the pane request as the mockup and the app do (requests/A08a.md item 47)', () => {
  // the event name is declared once, in the shell leaf module the harness re-exports; the pane declares no
  // copy, and the 768 px rule matches the app client (read as text: the pane-dev suite does not load React
  // components); the runner starts the suite in integrations/aidlc
  const pane = readFileSync(resolve(process.cwd(), 'src', 'pane', 'components', 'shell', 'Pane.tsx'), 'utf8')
  const client = readFileSync(resolve(process.cwd(), 'src', 'client', 'Body.tsx'), 'utf8')
  assert.doesNotMatch(pane, /const LEAVE_FULLSCREEN_EVENT\s*=/u)
  assert.match(pane, /import \{[^}]*LEAVE_FULLSCREEN_EVENT[^}]*\} from .\.\/events\.js./u)
  assert.equal(LEAVE_FULLSCREEN_EVENT, 'aidlc-leave-fullscreen')
  assert.equal(Number(/export const AUTO_FULLSCREEN_PX = (\d+)/u.exec(client)?.[1]), HOST_FULL_UNDER_PX)
  assert.equal(HOST_FULL_UNDER_PX, 768)
  // only from full screen, and never under 768 px (the host keeps full screen there)
  assert.equal(leavesFullscreen(true, 1440), true)
  assert.equal(leavesFullscreen(true, 768), true)
  assert.equal(leavesFullscreen(true, 767), false)
  assert.equal(leavesFullscreen(true, 390), false)
  assert.equal(leavesFullscreen(false, 1440), false)
  // the harness wires it in the capture phase on the pane host and focuses the strip toggle
  const harness = readFileSync(resolve(process.cwd(), 'dev', 'harness.tsx'), 'utf8')
  assert.match(harness, /body\.addEventListener\(LEAVE_FULLSCREEN_EVENT, [\s\S]*?leavesFullscreen\(source\.get\(\)\.host\.fullscreen, innerWidth\)[\s\S]*?setMode\(false\); \$\('#fsBtn'\)\?\.focus\(\{ preventScroll: true \}\)[\s\S]*?\}, true\)/u)
})

test('URL parameters: the mockup names, clamps and defaults', () => {
  const d = parseParams('')
  assert.deepEqual(d, { scenario: 'general', at: 0, mode: 'docked', theme: 'auto', speed: 1, reducedMotion: false, view: null, tasks: 6, open: null, crowd: 0, units: 0, noRoute: false, paneWidth: null, sel: null, unverified: false, endurance: false, cfg: null, layer: null, permission: false })
  const p = parseParams('?scn=translation&at=30&mode=full&theme=dark&speed=9&rm=1&view=timeline&tasks=40&open=43&crowd=99&units=99999&noroute=1&pw=100&sel=task:43')
  assert.deepEqual(p, { scenario: 'translation', at: 30, mode: 'full', theme: 'dark', speed: 4, reducedMotion: true, view: 'timeline', tasks: 14, open: 't:43', crowd: 40, units: 5000, noRoute: true, paneWidth: 300, sel: 'task:43', unverified: false, endurance: false, cfg: null, layer: null, permission: false })
  assert.equal(parseParams('open=geom').open, 'm:geom')
  assert.equal(parseParams('speed=0.1').speed, 0.5)
  assert.equal(parseParams('speed=abc').speed, 1)
  assert.equal(parseParams('tasks=0').tasks, 6)
  assert.equal(parseParams('pw=abc').paneWidth, 420)
  assert.equal(parseParams('view=other').view, 'map')
  assert.equal(parseParams('scn=nope').scenario, 'general')
  assert.equal(parseParams('mode=docked', 390).mode, 'full', 'the host forces full screen under 768 px')
})

test('URL parameters: the plan aliases and the in-app switch', () => {
  assert.equal(parseParams('scenario=held').scenario, 'held')
  assert.equal(parseParams('state=kit-problem').scenario, 'kit')
  assert.equal(parseParams('state=not-set-up').scenario, 'notinit')
  assert.equal(parseParams('aidlcScenario=question').scenario, 'question')
  assert.equal(parseParams('step=12').at, 12)
  assert.equal(parseParams('unverified=1').unverified, true)
  const q = parseParams(new URLSearchParams('scn=general&at=27&tasks=14&crowd=20&pw=380'))
  assert.deepEqual(parseParams(formatParams(q)), q, 'formatParams round-trips')
  assert.equal(formatParams({ scenario: 'general', at: 0 }), '')
})

test('URL parameters: endurance lifts only the speed and crowd clamps (D.1 long run); every default stays as in the mockup', () => {
  const e = parseParams('scn=general&endurance=1&speed=60&crowd=400&tasks=14&mode=full')
  assert.equal(e.endurance, true); assert.equal(e.speed, 60); assert.equal(e.crowd, 400); assert.equal(e.tasks, 14); assert.equal(e.mode, 'full')
  assert.deepEqual(ENDURANCE_LIMITS, { speed: [0.5, 120], crowd: [0, 500] })
  assert.deepEqual(PARAM_LIMITS, { speed: [0.5, 4], crowd: [0, 40] }, 'the mockup clamps')
  const hi = parseParams('endurance=1&speed=999&crowd=9999&tasks=99&units=99999')
  assert.equal(hi.speed, 120); assert.equal(hi.crowd, 500)
  assert.equal(hi.tasks, 14, 'other clamps are unchanged'); assert.equal(hi.units, 5000)
  const d = parseParams('endurance=1')
  assert.deepEqual({ ...d, endurance: false }, parseParams(''), 'endurance alone changes nothing but the flag')
  assert.equal(parseParams('speed=60&crowd=400').speed, 4, 'without endurance the mockup clamps hold'); assert.equal(parseParams('speed=60&crowd=400').crowd, 40)
  assert.equal(parseParams('endurance=1&speed=0.1').speed, 0.5)
  assert.deepEqual(parseParams(formatParams(e)), e, 'formatParams round-trips the endurance flag')
  assert.equal(formatParams({ endurance: false }), '')
})

test('network allowlist: harness, scripted source and real source', () => {
  const file = 'file:///C:/work/cortex/integrations/aidlc/.cache/dev/index.html'
  assert.equal(checkRequest('file:///C:/work/cortex/integrations/aidlc/.cache/dev/harness.js', file, 'harness').ok, true)
  assert.equal(checkRequest('data:image/png;base64,AAAA', file, 'harness').ok, true)
  assert.equal(checkRequest('https://fonts.example.org/a.woff2', file, 'harness').ok, false)
  const served = 'http://127.0.0.1:4173/index.html'
  assert.equal(checkRequest('http://127.0.0.1:4173/harness.js', served, 'harness').ok, true)
  assert.equal(checkRequest('http://127.0.0.1:4173/api/aidlc/snapshot', served, 'harness').ok, false)
  const app = 'http://localhost:3090/session/abc?aidlcScenario=general'
  assert.equal(checkRequest('http://localhost:3090/api/aidlc/snapshot?session=a&since=-1', app, 'scripted').ok, false, 'the scripted source makes no AIDLC request')
  assert.equal(checkRequest('http://localhost:3090/plugins/aidlc/client-dev.js', app, 'scripted').ok, true)
  assert.equal(checkRequest('http://localhost:3090/api/aidlc/snapshot?session=a&since=-1', app, 'real').ok, true)
  assert.equal(checkRequest('ws://localhost:3090/stream', app, 'real').ok, true, 'the control stream')
  assert.equal(checkRequest('http://localhost:3090/api/sessions', app, 'real').ok, false)
  assert.equal(checkRequest('http://localhost:3090/api/control/feed', app, 'real', { controlPaths: ['/api/control'] }).ok, true)
  assert.equal(checkRequest('http://localhost:3091/api/aidlc/snapshot', app, 'real').ok, false, 'another port is another host')
  assert.equal(checkRequest('https://registry.example.com/x', app, 'real').ok, false)
  assert.equal(checkRequest('not a url', app, 'real').ok, false)
})

test('share keeps the identity of every deep-equal part', () => {
  const prev = { a: { x: 1 }, list: [{ id: 1, v: 'a' }, { id: 2, v: 'b' }], s: 'k' }
  assert.equal(share(prev, structuredClone(prev)), prev)
  const next = structuredClone(prev); next.list[1]!.v = 'c'
  const out = share(prev, next)
  assert.notEqual(out, prev); assert.equal(out.a, prev.a); assert.equal(out.list[0], prev.list[0]); assert.notEqual(out.list[1], prev.list[1])
  const grown = { ...structuredClone(prev), list: [{ id: 0, v: 'z' }, ...structuredClone(prev.list)] }
  const g = share(prev, grown)
  assert.equal(g.list[1], prev.list[0], 'items matched by id survive a shift'); assert.equal(g.list[2], prev.list[1])
  assert.equal(share(undefined, next), next)
  assert.equal(share<unknown>({ a: 1 }, null), null)
  const removedKey = share<Record<string, number>>({ a: 1, b: 2 }, { a: 1 })
  assert.deepEqual(removedKey, { a: 1 })
})
