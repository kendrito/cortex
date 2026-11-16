// Round r6-r1 (2026-11-15): the settings sheet judged in the screenshot pixels (requests/A08a.md item 53 c). The PNG
// is decoded in the page (blob -> createImageBitmap -> canvas), so the rig needs no decoder of its own. The pure
// verdict is tested on made-up reads; the page functions run once in a headless Chromium on a made-up pane (no
// server, no lane), skipped when the Cortex checkout has no Playwright browser.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { RIG_ROOT, laneConfig } from '../lib/lane.mjs'
import { playwright } from '../lib/browser.mjs'
import { samplePngFn, sheetGeometryFn, sheetPictureVerdict } from '../lib/app.mjs'

const src = rel => readFileSync(join(RIG_ROOT, rel), 'utf8').replace(/\r\n/gu, '\n')
const BG = [255, 255, 255]
const clean = (points = []) => ({ bg: BG, stripPixels: 3200, offCount: 0, off: [], points })
const pts = rgb => [1, 2, 3, 4].map(i => ({ x: 100, y: i * 100, rgb }))

test('sheetPictureVerdict: the strip in both frames, the dim beside the sheet from 640 px', () => {
  const ok = sheetPictureVerdict({ early: clean(), settled: clean(pts([190, 190, 190])), before: clean(pts([250, 250, 250])), paneWidth: 900 })
  assert.equal(ok.ok, true); assert.match(ok.why, /3200 pixels\) is the sheet background rgb\(255,255,255\) right after the click and settled; 4 points left of the sheet are darker/u)
  // narrow pane: no points asked for
  assert.equal(sheetPictureVerdict({ early: clean(), settled: clean(), before: clean(), paneWidth: 420 }).ok, true)
  // the L1-av1 defect: the setup card shows through the sheet in the frame right after the click
  const through = sheetPictureVerdict({ early: { ...clean(), offCount: 412, off: [{ x: 961, y: 300, rgb: [137, 138, 140] }] }, settled: clean(), before: clean(), paneWidth: 420 })
  assert.equal(through.ok, false)
  assert.equal(through.why, 'right after the click: 412 of 3200 strip pixels are not the sheet background rgb(255,255,255): 961,300 rgb(137,138,140)')
  // not dimmed: the point list is in the detail; a point that was near black before is not asked to get darker
  const lit = sheetPictureVerdict({ early: clean(), settled: clean([...pts([250, 250, 250]).slice(0, 3), { x: 100, y: 400, rgb: [0, 0, 0] }]), before: clean([...pts([250, 250, 250]).slice(0, 3), { x: 100, y: 400, rgb: [0, 0, 0] }]), paneWidth: 700 })
  assert.equal(lit.ok, false)
  assert.equal(lit.why, 'not dimmed left of the sheet: 100,100 rgb(250,250,250) (before rgb(250,250,250)); 100,200 rgb(250,250,250) (before rgb(250,250,250)); 100,300 rgb(250,250,250) (before rgb(250,250,250))')
  // nothing to sample is a failure, never a pass
  assert.match(sheetPictureVerdict({ early: null, settled: clean(), before: clean(), paneWidth: 0 }).why, /^right after the click: no picture$/u)
  assert.match(sheetPictureVerdict({ early: clean(), settled: { ...clean(), stripPixels: 0 }, before: clean(), paneWidth: 0 }).why, /^settled: the strip could not be sampled/u)
  assert.match(sheetPictureVerdict({ early: clean(), settled: clean(), before: null, paneWidth: 800 }).why, /could not be sampled \(0 settled, 0 before\)/u)
})

test('L1 and L14 open the layer through openRepoSettingsPictured and record the picture check', () => {
  for (const f of ['scenarios/L01-blank-feature.mjs', 'scenarios/L14-two-sessions.mjs']) {
    const s = src(f)
    assert.match(s, /\(\{ layer, picture \} = await openRepoSettingsPictured\(/u, f)
    assert.match(s, /r\.check\('the settings sheet in the pictures: [^']+', picture\.ok, picture\.why, \{ on: 'product' \}\)/u, f)
  }
  const app = src('lib/app.mjs')
  assert.match(app, /onVisible: async \(\) => \{ g0 = await geo\(\); earlyShot = await shot\(\) \}/u, 'the early picture is taken before the settle wait')
  assert.match(app, /if \(onVisible\) await Promise\.resolve\(onVisible\(layer\)\)\.catch\(\(\) => \{\}\)\n  \/\/ the layer opens in about 280 ms/u)
})

const PAGE = `<!doctype html><html><body style="margin:0;background:#fff">
<div class="aidlc-root" style="position:absolute;left:0;top:0;width:900px;height:600px;background:rgb(240,240,240);overflow:hidden">
  <button id="under" style="position:absolute;left:430px;top:200px;width:200px;height:40px;background:#000;color:#fff;border:0">Set up AIDLC</button>
  <div id="dim" style="position:absolute;inset:0;background:rgba(0,0,0,.24)"></div>
  <div role="dialog" aria-label="AIDLC settings" style="position:absolute;right:0;top:0;width:480px;height:600px;background:rgb(255,255,255);display:flex;flex-direction:column">
    <div class="aidlc-layer-h" style="height:40px">AIDLC settings</div>
    <div style="flex:1;padding:4px 20px">Preset cards</div>
    <div class="aidlc-set-f" style="height:48px">Saved in aidlc/aidlc.config.toml</div>
  </div>
</div></body></html>`

test('in a browser: the screenshot is decoded in the page and the strip and the dim are read from its pixels', async t => {
  let browser
  try { browser = await playwright(laneConfig(1).cortex).chromium.launch() } catch (e) { t.skip(`no Playwright Chromium: ${String(e.message).split('\n')[0]}`); return }
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 } })
    await page.setContent(PAGE)
    const shot = async () => (await page.screenshot()).toString('base64')
    const geo = () => page.evaluate(sheetGeometryFn, { pane: '.aidlc-root', name: 'AIDLC settings' })
    const g = await geo()
    assert.deepEqual(g.strip, { x: 421, y: 48, w: 8, h: 496 })
    assert.equal(g.paneWidth, 900); assert.equal(g.points.length, 4); assert.deepEqual(g.view, [1000, 700])
    // "before": the same pane without the layer and without the dim
    await page.evaluate(() => { document.querySelector('[role=dialog]').hidden = true; document.querySelector('[role=dialog]').style.display = 'none'; document.getElementById('dim').style.display = 'none' })
    const before = await page.evaluate(samplePngFn, { b64: await shot(), view: g.view, points: g.points })
    await page.evaluate(() => { document.querySelector('[role=dialog]').hidden = false; document.querySelector('[role=dialog]').style.display = 'flex'; document.getElementById('dim').style.display = '' })
    const settled = await page.evaluate(samplePngFn, { b64: await shot(), view: g.view, strip: g.strip, bgCss: g.bgCss, points: g.points })
    assert.deepEqual(settled.size, [1000, 700]); assert.deepEqual(settled.bg, [255, 255, 255])
    assert.equal(settled.stripPixels, 8 * 496); assert.equal(settled.offCount, 0)
    assert.deepEqual(before.points.map(p => p.rgb), Array(4).fill([240, 240, 240]))
    assert.ok(settled.points.every(p => p.rgb[0] < 240), 'the dim shows in the picture')
    assert.equal(sheetPictureVerdict({ early: settled, settled, before, paneWidth: g.paneWidth }).ok, true)
    // the defect: a half-faded sheet lets the black button under it show in the strip
    await page.evaluate(() => { document.querySelector('[role=dialog]').style.opacity = '0.5' })
    const early = await page.evaluate(samplePngFn, { b64: await shot(), view: g.view, strip: g.strip, bgCss: g.bgCss })
    assert.ok(early.offCount > 0); assert.ok(early.off.length > 0 && early.off.length <= 8)
    const v = sheetPictureVerdict({ early, settled, before, paneWidth: g.paneWidth })
    assert.equal(v.ok, false); assert.match(v.why, /^right after the click: \d+ of 3968 strip pixels are not the sheet background rgb\(255,255,255\): 4\d\d,\d+ rgb\(/u)
    // a closed layer gives no geometry
    await page.evaluate(() => { document.querySelector('[role=dialog]').hidden = true })
    assert.equal(await geo(), null)
  } finally { await browser.close() }
})
