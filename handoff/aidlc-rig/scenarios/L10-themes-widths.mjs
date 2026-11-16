// L10 (MASTER-PLAN F.2): light and dark, docked widths 380, 420, 520 and full screen 1100x800, 1440x900, 1920x1080,
// 768x900, 390x844, in the app (scripted source, general at step 24 and translation at step 20). Theme tokens follow
// the app theme, breakpoints switch, no horizontal scroll, nothing clipped.
// Quick form (`run.mjs L10 --quick`, meta.quick): both themes, general only, docked 420 and full 1440x900; the short
// scenario of the lane proof (scenarios/parallel.mjs runs it on two lanes at the same time, RIG.md "Lanes").
import { composer, openPane, paneState, scenarioUrl, setFullscreen, setPanelWidth, setTheme, sleep } from '../lib/app.mjs'
import { PANE } from '../lib/probes.mjs'
import { motionSettled, needPaneClient, probeNow } from './common.mjs'

export const meta = {
  id: 'L10', defaultOn: 'product', title: 'Themes and widths in the app',
  proves: 'theme tokens, breakpoints, no horizontal scroll',
  needs: ['A04', 'A20'], minutes: 15,
  // noModel: the scripted source only, no model request, so the start does not ask for the model key (start.ps1 -NoModel)
  server: { devScenarios: true, noModel: true },
  quick: true,
}

const DOCKED = [380, 420, 520]
const FULL = [[1100, 800], [1440, 900], [1920, 1080], [768, 900], [390, 844]]
const SCENES = [['general', { at: 24 }], ['translation', { at: 20 }]]
/** The sizes and scenes of one run: everything, or the quick form's subset. Pure. */
export function plan(quick) {
  return quick
    ? { docked: [420], full: [[1440, 900]], scenes: SCENES.slice(0, 1) }
    : { docked: DOCKED, full: FULL, scenes: SCENES }
}

/** The pane's resolved surface colour: it must differ between the themes (tokens, not fixed colours). */
const surface = r => r.page.evaluate(sel => { const el = document.querySelector(sel); return el ? getComputedStyle(el).backgroundColor + ' / ' + getComputedStyle(el).color : null }, PANE)

export async function run(r) {
  if (!(await needPaneClient(r))) return
  const colours = {}
  const { docked, full, scenes } = plan(r.quick)
  for (const theme of ['light', 'dark']) {
    await setTheme(r.page, theme)
    for (const [scn, params] of scenes) {
      await r.page.setViewportSize({ width: 1500, height: 950 })
      await r.page.goto(scenarioUrl(r.page.url(), scn, params), { waitUntil: 'domcontentloaded' })
      await composer(r.page).waitFor({ timeout: 60000 })
      await openPane(r.page)
      colours[`${theme}`] ??= await surface(r)
      for (const w of docked) {
        const got = await setPanelWidth(r.page, w)
        await sleep(100)
        await motionSettled(r, `${theme} ${scn} docked ${w}`)
        const s = await paneState(r.page)
        r.check(`${theme} ${scn} docked ${w}: docked layout`, s.layout === 'docked' || s.screen !== 'pane', `layout ${s.layout}, width ${got}`)
        await r.shot(`${theme}-${scn}-docked-${w}`, { pane: true })
        await probeNow(r, `${theme} ${scn} docked ${w}`, { network: null })
      }
      await setFullscreen(r.page, true)
      await motionSettled(r, `${theme} ${scn} full screen switch`)
      for (const [w, h] of full) {
        // a resize re-seats the map's nodes with a glide of up to 2200 ms (pane motion/rules.ts, the mockup's place
        // rule): the picture and the probes wait until it has settled (L10-aw1: 768x900 read mid-glide after 1920x1080)
        await r.page.setViewportSize({ width: w, height: h })
        await motionSettled(r, `${theme} ${scn} full ${w}x${h}`)
        const s = await paneState(r.page)
        if (w < 768) r.check(`${theme} ${scn} ${w}x${h}: lanes layout under 560 px`, s.layout === 'docked' || /lanes|narrow|stack/u.test(String(s.layout)), `layout ${s.layout}`)
        await r.shot(`${theme}-${scn}-full-${w}x${h}`)
        await probeNow(r, `${theme} ${scn} full ${w}x${h}`, { full: true, network: null })
      }
      await r.page.setViewportSize({ width: 1500, height: 950 })
      await setFullscreen(r.page, false)
    }
  }
  r.check('theme tokens: the pane surface differs between light and dark', !!colours.light && !!colours.dark && colours.light !== colours.dark, colours)
  await setTheme(r.page, 'light')
}
