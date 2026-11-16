// D.1 "Memory over a long run" on the harness: a scripted 4-hour run at speed 60 with 400 agents and 2,000
// events (MASTER-PLAN D.1), in ONE run. The harness's dev-only `endurance=1` lifts the mockup's speed and
// crowd clamps (src/pane/dev/params.ts) and, on the general scenario, replaces the demo loop with the
// endurance tail (src/pane/dev/scripts.ts enduranceTick): the script plays once up to its final step, then
// the same run object keeps working, every 3 script seconds giving live agents new activity text, finishing
// and failing some (the linger fold removes them), spawning replacements with new ids (about 400 live) and
// logging. So the pane sees ever-new agent, segment and event ids for hours, and a map, memo or cache keyed
// by them that is never pruned shows up as heap growth.
// Heap, DOM and listeners are measured at the start, middle and end of that single run (by script time
// played, read from the source, so a slow page cannot shorten the run), each with the tail running and
// after two forced collections; detached DOM nodes are counted in a heap snapshot (kept in memory, never
// written to disk).
//   node endurance.cjs [--hours=4] [--speed=60] [--crowd=400] [--tasks=14] [--mode=full|docked] [--max-secs=600] [--out=<dir>]
// Pass: one run only (stats.runs === 1 at every measure), heap growth (end - start) under 20 MB, DOM node
// count flat (end within 10 % or 50 nodes of start), 0 detached DOM nodes at the end, 0 page errors,
// 0 refused requests, and the load really reached in that run: script time >= --hours, at least 2,000
// events, at least 2,000 distinct agents (new ids) and --crowd agents live at the peak
// (`window.__aidlcDev.source.stats`). Harness only: the mockup clamps speed to 4 and crowd to 40.
'use strict';
const { args, launch, open, writeJson } = require('./lib.cjs');

const r2 = x => Math.round(x * 100) / 100;

function detachedCount(json) {
  const j = JSON.parse(json); const f = j.snapshot.meta.node_fields; const nf = f.length;
  const ti = f.indexOf('type'); const ni = f.indexOf('name'); const di = f.indexOf('detachedness');
  const types = j.snapshot.meta.node_types[ti];
  let detached = 0;
  for (let i = 0; i < j.nodes.length; i += nf) {
    const name = j.strings[j.nodes[i + ni]];
    if (name.startsWith('Detached ')) { detached++; continue; }
    if (di >= 0 && j.nodes[i + di] === 2 && types[j.nodes[i + ti]] === 'native' && /^(HTML|SVG)\w*Element$|^Text$|^<[a-z]/u.test(name)) detached++;
  }
  return detached;
}

(async () => {
  if (process.argv.some(x => x === '--target=mockup')) { console.error('endurance runs on the harness only (the mockup clamps speed to 4 and crowd to 40)'); process.exit(2); }
  process.argv.push('--target=harness');
  const a = args();
  const hours = Number(a.hours || 4), speed = Number(a.speed || 60), crowd = Number(a.crowd || 400), tasks = Number(a.tasks || 14);
  const maxSecs = Number(a['max-secs'] || 600);
  const target = hours * 3600;   // script seconds
  const mode = a.mode === 'docked' ? 'docked' : 'full';
  const query = `scn=general&endurance=1&speed=${speed}&crowd=${crowd}&tasks=${tasks}${mode === 'full' ? '&mode=full' : ''}`;
  const b = await launch();
  const { ctx, page, errs, requests } = await open(b, 'harness', query, { w: 1440, h: 900 });
  const cdp = await ctx.newCDPSession(page); await cdp.send('Performance.enable'); await cdp.send('HeapProfiler.enable');
  const t0 = Date.now(); const rows = []; const notes = [];
  const stats = () => page.evaluate(() => { const d = window.__aidlcDev; return d ? { ...d.source.stats } : null; });
  const first = await stats();
  if (!first || first.tailTicks === undefined) { console.error('window.__aidlcDev.source.stats is missing or old: rebuild the harness (node scripts/build-dev.mjs)'); await b.close(); process.exit(2); }
  const left = () => Math.max(1000, t0 + maxSecs * 1000 - Date.now());

  async function measure(label, scriptSecs) {
    // wait until that much script time has played, with the tail running and the crowd live (like with like)
    const live = Math.floor(crowd * 0.9);
    const reached = await page.waitForFunction(([s, n]) => { const st = window.__aidlcDev.source.stats; return st.scriptSeconds >= s && st.tailTicks > 0 && st.liveAgents >= n; },
      [scriptSecs, live], { timeout: left(), polling: 100 }).then(() => true, () => false);
    if (!reached) notes.push(`${label}: ${scriptSecs} script seconds with the tail running and ${live} agents live not reached within --max-secs=${maxSecs}`);
    await cdp.send('HeapProfiler.collectGarbage'); await cdp.send('HeapProfiler.collectGarbage');
    const m = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(x => [x.name, x.value]));
    const dom = await page.evaluate(() => ({ all: document.getElementsByTagName('*').length, pane: document.querySelectorAll('#body *').length }));
    const chunks = []; const onChunk = ({ chunk }) => { chunks.push(chunk); };
    cdp.on('HeapProfiler.addHeapSnapshotChunk', onChunk);
    await cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false });
    cdp.off('HeapProfiler.addHeapSnapshotChunk', onChunk);
    const detached = detachedCount(chunks.join('')); chunks.length = 0;
    const st = await stats();
    if (st.runs !== 1) notes.push(`${label}: ${st.runs} runs (the endurance run must stay one run object)`);
    const row = { label, atSec: r2((Date.now() - t0) / 1000), scriptHours: r2(st.scriptSeconds / 3600), heapMB: r2(m.JSHeapUsedSize / 1048576), domNodes: dom.all, paneNodes: dom.pane, listeners: m.JSEventListeners, detachedDomNodes: detached, stats: st };
    rows.push(row); console.log(JSON.stringify(row));
  }

  // start: after the script and the tail's ramp, warmed up (8 s of real time at speed 60); middle and end by script time
  await measure('start', 480);
  await measure('middle', target / 2);
  await measure('end', target);
  const end = await stats();
  const wallSecs = r2((Date.now() - t0) / 1000);
  await ctx.close(); await b.close();

  const [s, , e] = rows;
  const growthMB = r2(e.heapMB - s.heapMB);
  const domFlat = Math.abs(e.domNodes - s.domNodes) <= Math.max(50, s.domNodes * 0.1);
  const oneRun = rows.every(r => r.stats.runs === 1) && end.runs === 1;
  const loadReached = oneRun && end.scriptSeconds >= target && end.events >= 2000 && end.distinctAgents >= 2000 && end.peakAgents >= crowd;
  const result = { query, hours, speed, crowd, wallSecs, scriptHours: r2(end.scriptSeconds / 3600), rows, growthMB, domFlat, detachedEnd: e.detachedDomNodes, load: end, oneRun, loadReached, errors: errs, requests, notes };
  result.ok = growthMB < 20 && domFlat && e.detachedDomNodes === 0 && errs.length === 0 && requests.length === 0 && loadReached && notes.length === 0;
  const file = writeJson(a.outDir, 'endurance.json', result);
  console.log(`endurance: ${end.runs} run(s), ${result.scriptHours} script hours in ${wallSecs} s, heap growth ${growthMB} MB, DOM ${s.domNodes} -> ${e.domNodes}${domFlat ? ' (flat)' : ' (NOT flat)'}, detached at end ${e.detachedDomNodes}, events ${end.events}, distinct agents ${end.distinctAgents}, peak live ${end.peakAgents}, errors ${errs.length}, requests ${requests.length}${loadReached ? '' : ' (the specified load was NOT reached in one run)'}; ${result.ok ? 'ok' : 'FAIL'}; report ${file}`);
  process.exitCode = result.ok ? 0 : 1;
})().catch(e => { console.error(e); process.exitCode = 1; });
