/**
 * The stand-alone harness (MASTER-PLAN C.4): reads the mockup's URL parameters, plays the scripted
 * scenario through `DevSource`, mounts the pane into #body with the dev actions stub, and draws the
 * host chrome stand-ins (conversation, dock strip and chip, demo strip) the mockup has. No server and
 * no network: it runs from file://.
 */

import { createRoot } from 'react-dom/client'
import { createDevActions, DevSource, SECOND_SESSION } from '../src/pane/dev/source.js'
import { DEMO_LINGER } from '../src/pane/dev/mock.js'
import { FOCUS_CHAT_EVENT, LEAVE_FULLSCREEN_EVENT } from '../src/pane/dev/props.js'
import type { DevPaneProps } from '../src/pane/dev/props.js'
import { parseParams } from '../src/pane/dev/params.js'
import { isScenario } from '../src/pane/dev/player.js'
import { chipState, convoView, HOST_FULL_UNDER_PX, leavesFullscreen } from '../src/pane/dev/shell.js'
import type { ConvoView } from '../src/pane/dev/shell.js'
import { IS_PLACEHOLDER, Pane } from './pane-entry.js'

const $ = <T extends Element = HTMLElement>(sel: string): T | null => document.querySelector<T>(sel)
const ESC: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
const esc = (s: string): string => s.replace(/[&<>"']/gu, c => ESC[c] ?? c)
const ICON = {
  expand: '<path d="M14 4.5h5.5V10M10 19.5H4.5V14M19.5 4.5l-6 6M4.5 19.5l6-6"/>',
  shrink: '<path d="M19.5 10H14V4.5M4.5 14H10v5.5M14 10l6-6M10 14l-6 6"/>',
  swap: '<path d="M4 8.5h13.5L14.5 5.5M20 15.5H6.5l3 3"/>',
}
const svgI = (name: keyof typeof ICON, size = 14, sw = 1.7): string => `<svg width="${String(size)}" height="${String(size)}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${String(sw)}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[name]}</svg>`
const reducedNow = (): boolean => document.documentElement.classList.contains('reduce') || matchMedia('(prefers-reduced-motion: reduce)').matches

const params = parseParams(location.search, innerWidth)
let theme = params.theme
const root = document.documentElement
if (theme !== 'auto') root.dataset.theme = theme
if (params.reducedMotion) { root.classList.add('reduce'); $('#rmBtn')?.setAttribute('aria-pressed', 'true') }
if (params.paneWidth !== null) $('#pane')!.style.width = `${String(params.paneWidth)}px`

const body = $('#body')!
const source = new DevSource({
  params,
  host: { fullscreen: params.mode === 'full', visible: !document.hidden, reducedMotion: params.reducedMotion || reducedNow() },
  // the demo loops: a new run is a clean cut (fade out, then a fresh pane), never the old layout sliding into the new one
  loopHook: restart => {
    if (reducedNow()) { restart(); return }
    body.style.transition = 'opacity .2s'; body.style.opacity = '0'
    setTimeout(() => { body.style.display = 'none'; requestAnimationFrame(() => requestAnimationFrame(() => { body.style.display = ''; restart(); body.style.opacity = ''; setTimeout(() => { body.style.transition = '' }, 250) })) }, 220)
  },
})

function toast(msg: string): void {
  const t = $('#h-toast'); if (t === null) return
  t.textContent = msg; t.classList.add('on'); clearTimeout((t as HTMLElement & { __t?: number }).__t)
  ;(t as HTMLElement & { __t?: number }).__t = window.setTimeout(() => { t.classList.remove('on') }, 3000)
}

const actions = createDevActions(source, {
  // with the real pane its own Toast confirms actions; the harness toast stands in only for the placeholder
  toast: IS_PLACEHOLDER ? toast : undefined,
  focusChat: () => { if (source.get().host.fullscreen) window.dispatchEvent(new CustomEvent(FOCUS_CHAT_EVENT)); else $<HTMLTextAreaElement>('#main-comp')?.focus() },
})
// linger: DEMO_LINGER is non-finite, so the pane never folds by time; the source folds (to-contract.ts)
// replay: the steps an at= boot or a prepared scenario fast-forwarded, derived by the pane before its paint (props.ts)
const props: DevPaneProps = {
  source, actions,
  dev: { chat: { get: () => source.getChat(), subscribe: fn => source.subscribeChat(fn), send: text => source.sendChat(text) }, clock: () => source.clock(), ui: { view: params.view, open: params.open, sel: params.sel, layer: params.layer }, approveRoute: !params.noRoute, linger: { ...DEMO_LINGER }, replay: () => source.replay() },
}
createRoot(body).render(<Pane {...props} />)

/* ---------------------------------------------------------------- host chrome */

let convoHtml = ''
function renderConvo(): void {
  // the second session (switchSession) is another conversation: its own title, nothing of the run's in it
  const v: ConvoView = source.sessionId === SECOND_SESSION.id ? { ...convoView(source.player), title: SECOND_SESSION.title, items: [] } : convoView(source.player)
  const items = v.items.map(i => i.kind === 'you' ? `<div class="msg-you">${esc(i.text)}</div>` : i.kind === 'ai' ? `<div class="msg-ai"><p>${esc(i.text)}</p></div>` : i.kind === 'sys' ? `<div class="sys-card">${svgI('swap', 16)}<div>${esc(i.text)}</div></div>` : `<div class="toolrow"><i></i>${esc(i.text)}</div>`).join('')
  const html = `<div class="c-head"><strong>${esc(v.title)}</strong><span class="h-muted">${esc(v.repo)}</span></div><div class="c-body"><div class="c-col">${items}</div></div>`
  const cv = $('#convo')!
  if (cv.dataset.init !== '1') { cv.innerHTML = `<div id="cv-in" style="display:contents"></div><div class="c-comp"><label class="h-sr" for="main-comp">Message</label><textarea id="main-comp" placeholder="${esc(v.placeholder)}"></textarea><div class="row"><span class="chip">${esc(v.model)}</span><span class="chip" id="offchip" hidden>AIDLC off</span></div></div>`; cv.dataset.init = '1' }
  if (html !== convoHtml) { const box = $('#cv-in')!; box.innerHTML = html; convoHtml = html; const cb = box.querySelector('.c-body'); if (cb !== null) cb.scrollTop = cb.scrollHeight }
  $<HTMLElement>('#offchip')!.hidden = !v.offChip
}
function renderStrip(): void { // the strip control (and its shortcut) is the only full-screen toggle
  const fs = source.get().host.fullscreen; const btn = $('#fsBtn')!
  btn.innerHTML = svgI(fs ? 'shrink' : 'expand', 16); btn.setAttribute('aria-label', fs ? 'Exit full screen' : 'Open full screen'); btn.setAttribute('title', `${fs ? 'Exit full screen' : 'Full screen'} (Ctrl+Shift+F)`)
  const [dot, txt] = chipState(source.player)
  $('#tabDot')!.className = 'tdot ' + (dot !== '' ? 'on ' + dot : ''); $('#tabLive')!.textContent = txt
  $('#tabChip')!.setAttribute('aria-label', 'AIDLC' + (txt !== '' ? ', ' + txt : ''))
  $('#frame')!.setAttribute('data-mode', fs ? 'full' : 'docked')
}
function syncDemo(): void {
  document.querySelectorAll<HTMLElement>('[data-theme-set]').forEach(b => { b.setAttribute('aria-pressed', String(b.dataset.themeSet === theme)) })
  document.querySelectorAll<HTMLElement>('[data-mode-set]').forEach(b => { b.setAttribute('aria-pressed', String(b.dataset.modeSet === (source.get().host.fullscreen ? 'full' : 'docked'))) })
  document.querySelectorAll<HTMLElement>('[data-scn]').forEach(b => { b.setAttribute('aria-pressed', String(b.dataset.scn === source.player.scenario)) })
  document.querySelectorAll<HTMLElement>('[data-speed]').forEach(b => { b.setAttribute('aria-pressed', String(Number(b.dataset.speed) === source.player.opts.speed)) })
}
const renderHost = (): void => { renderConvo(); renderStrip(); syncDemo() }
source.subscribe(renderHost); source.subscribeChat(renderConvo); renderHost()

function setMode(full: boolean): void {
  if (!full && innerWidth < HOST_FULL_UNDER_PX) return // the host forces full screen under 768 px
  source.setHost({ fullscreen: full }); renderHost()
}
// the pane asks the host to leave full screen (its last Escape step; the event is dispatched on the pane's
// root and does not bubble, so it is heard in the capture phase): do what the mockup's
// setMode('docked', 'strip') does and put the focus on the strip toggle (mockup line 2446,
// requests/A08a.md item 47), never under 768 px
body.addEventListener(LEAVE_FULLSCREEN_EVENT, () => {
  if (!leavesFullscreen(source.get().host.fullscreen, innerWidth)) return
  setMode(false); $('#fsBtn')?.focus({ preventScroll: true })
}, true)
document.addEventListener('click', e => {
  const t = (e.target as Element).closest<HTMLElement>('[data-theme-set],[data-mode-set],[data-scn],[data-speed],#fsBtn'); if (t === null) return
  if (t.dataset.themeSet !== undefined) { theme = t.dataset.themeSet as typeof theme; if (theme === 'auto') delete root.dataset.theme; else root.dataset.theme = theme; syncDemo(); return }
  if (t.dataset.modeSet !== undefined) { setMode(t.dataset.modeSet === 'full'); return }
  if (t.dataset.scn !== undefined) { if (isScenario(t.dataset.scn)) source.start(t.dataset.scn); renderHost(); return }
  if (t.dataset.speed !== undefined) { source.setSpeed(Number(t.dataset.speed)); syncDemo(); return }
  if (t.id === 'fsBtn') setMode(!source.get().host.fullscreen)
})
$('#rmBtn')?.addEventListener('click', () => { const on = root.classList.toggle('reduce'); $('#rmBtn')!.setAttribute('aria-pressed', String(on)); source.setHost({ reducedMotion: reducedNow() }) })
document.addEventListener('keydown', e => {
  const target = e.target as HTMLElement
  if (target.id === 'main-comp') { // the main composer answers an open question (mockup)
    const v = (target as HTMLTextAreaElement).value.trim()
    if (e.key === 'Enter' && !e.shiftKey && v !== '' && source.player.run?.question) { e.preventDefault(); (target as HTMLTextAreaElement).value = ''; source.sendChat(v) }
    return
  }
  if (e.ctrlKey && e.shiftKey && (e.key === 'F' || e.key === 'f')) { e.preventDefault(); setMode(!source.get().host.fullscreen) }
})
document.addEventListener('visibilitychange', () => { source.setHost({ visible: !document.hidden }) })
addEventListener('resize', () => { if (innerWidth < HOST_FULL_UNDER_PX && !source.get().host.fullscreen) setMode(true) })
matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', () => { source.setHost({ reducedMotion: reducedNow() }) })

// probes read the source and the parameters (cortex-next/parity)
;(window as unknown as { __aidlcDev: unknown }).__aidlcDev = {
  source, params, placeholder: IS_PLACEHOLDER,
  // dev only: open the other of two chat sessions (parity/chatsync.cjs check 2, requests/A21.md item 22)
  switchSession: () => source.switchSession().id,
}
