#!/usr/bin/env node
// Cortex rig browser driver. One persistent headless Edge PER LANE (CDP port and profile folder of the lane, RIG.md
// "Lanes"); every command attaches, acts and detaches, so a scenario is a plain sequence of commands.
//   node drive.mjs [--lane 1|2|3|4] [--port <p>] [--profile <dir>] <command> [args]
// `node drive.mjs help` lists the commands. The same functions back the scenario scripts (scenarios/run.mjs).
// Pane commands and probes act on the FOREGROUND session's right sidebar only (lib/app.mjs RIGHT): background
// sessions keep hidden right sidebars of their own.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { laneFromArgs } from './lib/lane.mjs'
import {
  SEL, apiGet, composer, dismissNotice, newSession, openPane, paneAria, paneClick, paneState, scenarioUrl, send, sessionId,
  setFullscreen, setPanelWidth, setTheme, sleep, stopButton, turnOnAidlc, visible, waitIdle,
} from './lib/app.mjs'
import { connect, consoleEntries, detach, hideToken, launch, requestEntries, runCollector, shutdown } from './lib/browser.mjs'
import {
  DOM_LIMIT, PANE, animationsArgs, animationsFn, checksArgs, checksFn, classifyRequests, consistArgs, consistFn, jumpArgs, jumpPass, jumpStartFn,
  jumpStopFn, quietArgs, quietFn, truncArgs, truncFn, truncPass,
} from './lib/probes.mjs'

const argv = process.argv.slice(2)
const cfg = laneFromArgs(argv)
const cmd = argv.shift()
const flag = (n, d) => { const i = argv.indexOf('--' + n); if (i < 0) return d; const v = argv[i + 1]; argv.splice(i, 2); return v }
const bool = n => { const i = argv.indexOf('--' + n); if (i < 0) return false; argv.splice(i, 1); return true }
const out = (file, data) => { const f = resolve(file); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, typeof data === 'string' ? data : JSON.stringify(data, null, 2)); return f }
const print = v => console.log(typeof v === 'string' ? v : JSON.stringify(v))
async function withPage(fn) { const { browser, page } = await connect(cfg); try { return await fn(page) } finally { await detach(browser) } }

const commands = {
  async open() {
    const width = +flag('width', '1500'), height = +flag('height', '950'), headed = bool('headed')
    const { browser, page } = await launch(cfg, { width, height, headed })
    await composer(page).waitFor({ timeout: 60000 })
    await dismissNotice(page)
    print(`open lane ${cfg.lane}: ${hideToken(page.url())} title="${await page.title()}"`)
    await detach(browser)
  },
  async close() { const n = await shutdown(cfg); print(`closed lane ${cfg.lane} (${n} processes)`) },
  async _collector() { await runCollector(cfg) },

  async console() {
    const clear = bool('clear'), all = bool('all')
    const rows = consoleEntries(cfg, { all })
    for (const l of rows) print(`${l.t} [${l.type}] ${l.text.split('\n')[0]}`)
    print(`-- ${rows.length} entries${all ? '' : ' (pass --all to include warnings)'}`)
    if (clear) writeFileSync(cfg.consoleLog, '')
  },
  async eval() { await withPage(async page => print(JSON.stringify(await page.evaluate(argv.join(' ')), null, 1))) },
  async reload() { await withPage(async page => { await page.reload({ waitUntil: 'domcontentloaded' }); await composer(page).waitFor({ timeout: 60000 }); print('reloaded') }) },

  // new-session [--workspace <dir>] [--aidlc [--apply]]
  async 'new-session'() {
    const workspace = flag('workspace'), wantAidlc = bool('aidlc'), apply = bool('apply')
    await withPage(async page => {
      const label = await newSession(page, { workspace: workspace ? resolve(workspace) : undefined })
      if (label) print(`workspace: ${label}`)
      if (wantAidlc) print(`aidlc: ${(await turnOnAidlc(page, { apply })).text}`)
    })
  },
  async send() {
    const prompt = argv.join(' '); if (!prompt) throw new Error('send needs a prompt')
    await withPage(async page => { await send(page, prompt); print(`sent (${prompt.length} chars)`) })
  },
  async 'wait-idle'() {
    const timeout = Number(flag('timeout', '300')) * 1000, settle = Number(flag('settle', '3')) * 1000
    await withPage(async page => {
      const s = await waitIdle(page, { timeout, settle })
      if (s < 0) { print(`TIMEOUT after ${timeout / 1000}s, still busy`); process.exitCode = 3 } else print(`idle after ${s.toFixed(1)}s`)
    })
  },
  async screenshot() {
    const selector = flag('selector'), full = bool('full'), pane = bool('pane')
    const file = resolve(argv[0] ?? join(cfg.shots, `shot-${Date.now()}.png`)); mkdirSync(dirname(file), { recursive: true })
    await withPage(async page => {
      if (selector || pane) await page.locator(selector ?? PANE).first().screenshot({ path: file })
      else await page.screenshot({ path: file, fullPage: full })
      print(file)
    })
  },
  async dump() {
    const all = bool('all')
    const file = argv[0] ?? join(cfg.logs, `dump-${Date.now()}.txt`)
    await withPage(async page => {
      const pane = visible(page, SEL.centerCol)
      const text = all || !(await pane.count()) ? await page.locator('body').innerText() : await pane.innerText()
      print(`${out(file, text)} (${text.length} chars)`)
    })
  },
  async state() {
    await withPage(async page => {
      const badge = visible(page, SEL.badge)
      const p = await paneState(page)
      print({
        lane: cfg.lane, port: cfg.port,
        busy: (await stopButton(page).count()) > 0,
        badge: (await badge.count()) ? { text: (await badge.innerText()).trim(), warning: await badge.getAttribute('data-warning'), title: await badge.getAttribute('title') } : null,
        workspace: (await page.getByRole('button', { name: 'Choose workspace' }).count()) ? await page.getByRole('button', { name: 'Choose workspace' }).innerText() : null,
        rightSidebar: (await page.locator(SEL.rightOpen).count()) > 0 ? 'open' : 'closed',
        pane: p.present ? { screen: p.screen, layout: p.layout, panel: p.panel, tab: p.tab, now: p.now?.kind ?? null, dev: p.dev, landmark: p.landmark } : null,
        session: await sessionId(page),
        consoleErrors: consoleEntries(cfg).length,
      })
    })
  },
  async click() {
    const css = flag('css'), timeout = Number(flag('timeout', '8000')), name = argv.join(' ')
    await withPage(async page => {
      let loc = css ? page.locator(css).first() : page.getByRole('button', { name, exact: true }).first()
      if (!css && !(await loc.count())) loc = page.getByText(name, { exact: true }).first()
      if (!css && !(await loc.count())) loc = page.getByRole('button', { name }).first()
      await loc.click({ timeout }); print(`clicked ${css ?? name}`)
    })
  },
  async text() { const sel = flag('selector'); await withPage(async page => print(await page.locator(sel ?? 'body').first().innerText())) },
  async buttons() {
    await withPage(async page => print((await page.evaluate(() => [...document.querySelectorAll('button,a,textarea,input,select,[role=button],[role=tab],[role=switch],[role=menuitem],[role=option],[contenteditable=true],[data-testid]')]
      .filter(e => e.getBoundingClientRect().width > 0)
      .map(e => `${e.tagName.toLowerCase()}${e.getAttribute('role') ? '[' + e.getAttribute('role') + ']' : ''} aria="${e.getAttribute('aria-label') ?? ''}" testid="${e.getAttribute('data-testid') ?? ''}" text="${(e.innerText ?? '').replace(/\s+/g, ' ').slice(0, 50)}"`))).join('\n')))
  },

  // ---- the pane
  // pane [open|state|close|click <name>|aria <file>|shot <file>]
  async pane() {
    const sub = argv.shift() ?? 'state'
    await withPage(async page => {
      if (sub === 'open') print(`pane opened (${await openPane(page)})`)
      else if (sub === 'state') print(await paneState(page))
      else if (sub === 'close') { const t = page.locator(SEL.rightToggle).first(); if (await t.count()) await t.click(); print('right sidebar toggled') }
      else if (sub === 'click') { await paneClick(page, argv.join(' ')); print(`clicked ${argv.join(' ')}`) }
      else if (sub === 'aria') print(out(argv[0] ?? join(cfg.logs, `pane-aria-${Date.now()}.yml`), await paneAria(page)))
      else if (sub === 'shot') { const f = resolve(argv[0] ?? join(cfg.shots, `pane-${Date.now()}.png`)); mkdirSync(dirname(f), { recursive: true }); await page.locator(PANE).first().screenshot({ path: f }); print(f) }
      else throw new Error(`pane ${sub}: use open, state, close, click, aria or shot`)
    })
  },
  async fullscreen() { const on = (argv[0] ?? 'on') !== 'off'; await withPage(async page => print(`panel ${await setFullscreen(page, on)}`)) },
  async 'panel-width'() { const px = Number(argv[0]); if (!px) throw new Error('panel-width <px>'); await withPage(async page => print(`panel width ${await setPanelWidth(page, px)}`)) },
  async viewport() { const w = Number(argv[0]), h = Number(argv[1]); if (!w || !h) throw new Error('viewport <width> <height>'); await withPage(async page => { await page.setViewportSize({ width: w, height: h }); print(`viewport ${w}x${h}`) }) },
  async theme() { const t = argv[0] ?? 'light'; await withPage(async page => print(`theme ${await setTheme(page, t)}`)) },

  // scenario <name> [--at N --tasks N --crowd N --units N --speed S --noroute --rm --mode full --theme t --sel s --open id --view v --pw px --unverified --endurance]
  async scenario() {
    const name = argv.shift(); if (!name) throw new Error('scenario <name> (general, translation, finished, paused, held, question, stale, kit, loading, off, notinit)')
    const p = {}
    for (const k of ['at', 'tasks', 'crowd', 'units', 'speed', 'mode', 'theme', 'sel', 'open', 'view', 'pw']) { const v = flag(k); if (v !== undefined) p[k] = v }
    for (const k of ['noroute', 'rm', 'unverified', 'endurance']) if (bool(k)) p[k] = true
    await withPage(async page => {
      await page.goto(scenarioUrl(page.url(), name, p), { waitUntil: 'domcontentloaded' })
      await composer(page).waitFor({ timeout: 60000 })
      await openPane(page)
      if (p.mode === 'full') await setFullscreen(page, true)
      await sleep(600)
      const s = await paneState(page)
      print({ scenario: name, params: p, screen: s.screen, layout: s.layout, now: s.now?.kind ?? null })
    })
  },

  // probe jump start | probe jump stop [file] [--full] | probe trunc [file] | probe consist [file]
  // probe checks [file] [--full] | probe quiet [--hidden] [--ms 3000] | probe animations [--ms 9000] | probe network [file] --mode real|scripted [--since <epoch ms>]
  async probe() {
    const kind = argv.shift(); const full = bool('full'); const hidden = bool('hidden'); const ms = Number(flag('ms', kind === 'animations' ? '9000' : '3000'))
    const mode = flag('mode', 'real'); const since = Number(flag('since', '0'))
    await withPage(async page => {
      let res
      if (kind === 'jump') {
        const sub = argv.shift()
        if (sub === 'start') { print(await page.evaluate(jumpStartFn, jumpArgs())); return }
        const r = await page.evaluate(jumpStopFn); res = { ...r, pass: jumpPass(r, full) }
      } else if (kind === 'trunc') { const found = await page.evaluate(truncFn, truncArgs()); res = { found, pass: truncPass(found) } }
      else if (kind === 'consist') { const r = await page.evaluate(consistFn, consistArgs()); res = { ...r, pass: r.problems.length === 0 } }
      else if (kind === 'checks') {
        const r = await page.evaluate(checksFn, checksArgs()); const limit = full ? DOM_LIMIT.full : DOM_LIMIT.docked
        res = { ...r, domLimit: limit, pass: r.present && !r.pageHScroll && !r.paneHScroll && r.banned.length === 0 && r.domNodes < limit }
      } else if (kind === 'quiet') { const r = await page.evaluate(quietFn, quietArgs({ ms, hidden })); res = { ...r, hidden, pass: r.frames === 0 && (!hidden || r.changes === 0) } }
      else if (kind === 'animations') { const max = await page.evaluate(animationsFn, animationsArgs(ms)); res = { maxPaneAnimations: max, pass: max === 0 } }
      else if (kind === 'network') { const r = await classifyRequests(requestEntries(cfg, since), page.url(), mode); res = { mode, ...r, pass: r.refused === 0 } }
      else throw new Error('probe jump|trunc|consist|checks|quiet|animations|network')
      const file = argv[0]
      if (file) print(`${out(file, res)} pass=${res.pass}`); else print(res)
      if (!res.pass) process.exitCode = 4
    })
  },

  // fault arm [--status 500] [--count 6] | fault hang [--count 1] | fault off | fault stats  (lane started with -FaultProxy)
  async fault() {
    const sub = argv.shift() ?? 'stats'; const base = `http://127.0.0.1:${cfg.proxy}/__rig`
    let r
    if (sub === 'stats') r = await fetch(`${base}/stats`)
    else if (sub === 'off') r = await fetch(`${base}/fault`, { method: 'POST', body: JSON.stringify({ mode: 'off' }) })
    else if (sub === 'arm') r = await fetch(`${base}/fault`, { method: 'POST', body: JSON.stringify({ mode: 'status', status: Number(flag('status', '500')), count: Number(flag('count', '6')) }) })
    else if (sub === 'hang') r = await fetch(`${base}/fault`, { method: 'POST', body: JSON.stringify({ mode: 'hang', count: Number(flag('count', '1')) }) })
    else throw new Error('fault arm|hang|off|stats')
    print(await r.text())
  },
  // api <path> [file]: same-origin GET from the page; the body goes to the file (it can hold one-time nonces), a summary is printed
  async api() {
    const path = argv.shift(); if (!path?.startsWith('/')) throw new Error('api </api/...> [file]')
    await withPage(async page => {
      const r = await apiGet(page, path)
      const file = out(argv[0] ?? join(cfg.logs, `api-${Date.now()}.json`), r)
      const b = r.body
      print({ status: r.status, file, keys: b && typeof b === 'object' ? Object.keys(b).slice(0, 20) : null, bytes: JSON.stringify(b).length })
    })
  },
  async session() { await withPage(async page => print({ session: await sessionId(page), url: hideToken(page.url()) })) },
}

if (!cmd || cmd === 'help' || !commands[cmd]) {
  print(`usage: node drive.mjs [--lane 1|2|3|4] [--port <p>] [--profile <dir>] <command> [args]   (lane ${cfg.lane}: port ${cfg.port}, CDP ${cfg.cdp})
  open [--width 1500 --height 950 --headed]   launch the lane's headless Edge, log in with the token URL, dismiss the notice
  close                                       stop the lane's browser and collector, delete its profile
  new-session [--workspace <dir>] [--aidlc [--apply]]   blank session; --aidlc = /aidlc on + pane; --apply clicks the setup card
  send "<prompt>"  wait-idle [--timeout 300] [--settle 3]  reload
  screenshot <file> [--selector <css> | --pane] [--full]     dump <file> [--all]      text [--selector <css>]
  state | console [--all] [--clear] | click <name> [--css <sel>] | buttons | eval <js> | session
  pane open|state|close|click <name>|aria <file>|shot <file>
  fullscreen on|off   panel-width <px>   viewport <w> <h>   theme light|dark|system
  scenario <name> [--at N --tasks N --crowd N --units N --speed S --mode full --noroute --rm --theme t --sel s --open id --pw px --endurance]
  probe jump start | probe jump stop [file] [--full] | probe trunc|consist|checks [file] [--full]
  probe quiet [--hidden] [--ms 3000] | probe animations [--ms 9000] | probe network [file] --mode real|scripted [--since <ms>]
  fault arm [--status 500 --count 6] | fault hang [--count 1] | fault off | fault stats     (lane started with -FaultProxy)
  api </api/...> [file]
commands: ${Object.keys(commands).filter(c => !c.startsWith('_')).join(', ')}`)
} else {
  try { await commands[cmd]() } catch (e) { console.error(`drive ${cmd} failed (lane ${cfg.lane}): ${hideToken(e.message)}`); process.exitCode = 1 }
  if (cmd !== '_collector') process.exit(process.exitCode ?? 0)
}
