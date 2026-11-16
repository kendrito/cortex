#!/usr/bin/env node
// Rig fault proxy (RIG.md "Forced provider errors"). Started by `start.ps1 -Lane <n> -FaultProxy` on the lane's proxy
// port; the lane's profile then points the model route at http://127.0.0.1:<proxy><path of the base URL>. It forwards
// every request to the model route of lanes.json "model" (https://openrouter.ai/api/v1 as shipped) unchanged
// (streaming included) except:
//   - POST <base path>/chat/completions bodies get the same DeepSeek replay fix as the profile plugin (that plugin
//     only rewrites requests addressed to the route itself, so behind the proxy the proxy applies it, from the same
//     module);
//   - while a fault is armed, chat completion requests are answered by the proxy: an HTTP error (`status`) or a
//     request that never answers (`hang`), for the next `count` requests.
// Control (loopback only, never forwarded):
//   POST /__rig/fault {"mode":"status","status":500,"count":6} | {"mode":"hang","count":1} | {"mode":"off"}
//   GET  /__rig/stats -> {"forwarded":n,"chat":n,"injected":n,"armed":{...},"hanging":n}
//   GET  /__rig/toolless[?since=<epoch ms>] -> [{t, model, tools: 0, roles, chars, texts}]: the last TOOLLESS_KEEP chat
//        requests that carried no tools (lib/fault.mjs toollessShape; L7's borderline call), kept in memory only
// `node drive.mjs --lane <n> fault ...` wraps both. It is not Cortex code: it stands in for a flaky provider and only
// ever talks to the lane's configured model route. It never logs headers or bodies (the API key is in a header); the
// message texts of short tool-less requests stay in this process's memory for the toolless route and nowhere else.
import { createServer, request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { appendFileSync } from 'node:fs'
import { laneFromArgs } from './lib/lane.mjs'
import { arm, decide, OFF, TOOLLESS_KEEP, toollessShape } from './lib/fault.mjs'
import { normalizePayload } from './config/plugins/openrouter-deepseek-replay-compat.mjs'

const cfg = laneFromArgs(process.argv.slice(2))
// the upstream is the lane's model route (lanes.json "model".baseURL), never a host named anywhere else
const ROUTE = cfg.model
const CHAT_PATH = `${ROUTE.basePath}/chat/completions`
const upstreamRequest = ROUTE.protocol === 'http:' ? httpRequest : httpsRequest
const LOG = `${cfg.logs}/proxy.log`
const stats = { forwarded: 0, chat: 0, injected: 0, armed: OFF }
const hanging = new Set()
const toolless = []
const log = line => { try { appendFileSync(LOG, `${new Date().toISOString()} ${line}\n`) } catch {} }

function readBody(req) {
  return new Promise((resolve, reject) => { const parts = []; req.on('data', c => parts.push(c)); req.on('end', () => resolve(Buffer.concat(parts))); req.on('error', reject) })
}
const json = (res, code, value) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)) }

async function control(req, res) {
  if (req.method === 'GET' && req.url === '/__rig/stats') return json(res, 200, { ...stats, hanging: hanging.size })
  if (req.method === 'GET' && req.url.startsWith('/__rig/toolless')) {
    const since = Number(new URL(req.url, 'http://127.0.0.1').searchParams.get('since') ?? 0) || 0
    return json(res, 200, toolless.filter(x => x.t >= since))
  }
  if (req.method === 'POST' && req.url === '/__rig/fault') {
    try { stats.armed = arm(JSON.parse((await readBody(req)).toString('utf8') || '{}')) } catch (e) { return json(res, 400, { error: e.message }) }
    if (stats.armed.mode === 'off') { for (const r of hanging) { try { r.destroy() } catch {} } hanging.clear() }
    log(`armed ${JSON.stringify(stats.armed)}`)
    return json(res, 200, stats.armed)
  }
  res.writeHead(404); res.end()
}

async function forward(req, res) {
  const t0 = Date.now()
  const isChat = req.method === 'POST' && req.url.startsWith(CHAT_PATH)
  let body = await readBody(req)
  if (isChat) {
    stats.chat++
    try {
      const shape = toollessShape(JSON.parse(body.toString('utf8')))
      if (shape) { toolless.push(shape); if (toolless.length > TOOLLESS_KEEP) toolless.shift() }
    } catch {}
    const d = decide(stats.armed); stats.armed = d.next
    if (d.action === 'status') {
      stats.injected++; log(`injected ${d.status} ${req.url}`)
      return json(res, d.status, { error: { code: d.status, message: `rig fault proxy: injected HTTP ${d.status}` } })
    }
    if (d.action === 'hang') { stats.injected++; hanging.add(res); res.on('close', () => hanging.delete(res)); log(`injected hang ${req.url}`); return }
    try { const payload = JSON.parse(body.toString('utf8')); const fixed = normalizePayload(payload, ROUTE.id); if (fixed !== payload) body = Buffer.from(JSON.stringify(fixed)) } catch {}
  }
  const headers = { ...req.headers, host: ROUTE.port === (ROUTE.protocol === 'http:' ? 80 : 443) ? ROUTE.host : `${ROUTE.host}:${ROUTE.port}`, 'content-length': String(body.length) }
  delete headers.connection
  const up = upstreamRequest({ host: ROUTE.host, port: ROUTE.port, method: req.method, path: req.url, headers }, upRes => {
    res.writeHead(upRes.statusCode ?? 502, upRes.headers)
    upRes.pipe(res)
    upRes.on('end', () => log(`${req.method} ${req.url} ${upRes.statusCode} ${Date.now() - t0}ms`))
  })
  up.on('error', e => { log(`upstream error ${req.url} ${e.code ?? e.message}`); if (!res.headersSent) res.writeHead(502); res.end() })
  res.on('close', () => { if (!up.destroyed) up.destroy() })
  stats.forwarded++
  up.end(body)
}

const server = createServer((req, res) => {
  const remote = req.socket.remoteAddress ?? ''
  if (!/^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/u.test(remote)) { res.writeHead(403); res.end(); return }
  ;(req.url.startsWith('/__rig/') ? control(req, res) : forward(req, res)).catch(e => { log(`proxy error ${e.message}`); try { res.writeHead(500); res.end() } catch {} })
})
server.listen(cfg.proxy, '127.0.0.1', () => log(`listening on 127.0.0.1:${cfg.proxy} for lane ${cfg.lane}, upstream ${ROUTE.origin}${ROUTE.basePath}`))
