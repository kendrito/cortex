// Self-agreement probe (adapted from scratch/rev2/consist.js; FINAL-DESIGN 11.11): at each step the
// numbers one view states must agree with what the other views show. Checked in full screen at 1440x900:
//   - "N agents working" in the Now card title equals the working agents on the map;
//   - "x of y units verified" in the Now card equals the campaign block's big figure.
// The texts it read are kept in the report so a reviewer can read them like the original dump.
//   node consist.cjs --target=mockup|harness [--scn=general|translation] [--steps=12,24,27,29,31]
// Exports (requests/A23.md item 4): `read(target)` (the page code) and `compare(r)` (the agreement rules); the
// probe runs only when this file is the main module.
'use strict';
const { args, launch, open, pageTranslator, writeJson } = require('./lib.cjs');

const read = target => `(() => { ${pageTranslator(target)} const t = s => [...document.querySelectorAll(S(s))].map(e => e.innerText.replace(/\\s+/g, ' ').trim()).filter(Boolean);
  const now = t('#r-now .nc-title')[0] || '';
  const working = document.querySelectorAll(S('#r-nodes .n-ag.s-running')).length;
  const big = t('#r-left .camp .big b, #r-right .camp .big b, .camp .big b')[0] || '';
  return { now, detail: t('#r-now .nc-detail')[0] || '', working, big, stats: t('.stat'), agents: t('#r-nodes .n-ag').slice(0, 20), insp: t('.insp h4, .insp .h4').slice(0, 6) }; })()`;

/** The agreement rules over one `read` result: the problems found (empty when the views agree). */
function compare(r) {
  const problems = [];
  const m = /(\d+) agents? working/u.exec(r.now); if (m && +m[1] !== r.working) problems.push(`Now card says ${m[1]} working, the map shows ${r.working}`);
  const u = /(\d[\d,]*) of (\d[\d,]*) units verified/u.exec(r.detail); const bg = /^(\d[\d,]*)/u.exec(r.big);
  if (u && bg && u[1] !== bg[1]) problems.push(`Now card says ${u[1]} verified, the campaign block ${bg[1]}`);
  return problems;
}

(async () => {
  if (require.main !== module) return;
  const a = args(); const scns = a.scn ? [a.scn] : ['general', 'translation'];
  const b = await launch(); const report = []; let fail = 0;
  for (const scn of scns) {
    const steps = (a.steps || (scn === 'general' ? '12,20,24,27,29,31,34' : '9,12,20,30,35,50,60')).split(',');
    for (const at of steps) {
      const { ctx, page, errs } = await open(b, a.target, `scn=${scn}&at=${at}&speed=0.5&mode=full`); await page.waitForTimeout(700);
      const r = await page.evaluate(read(a.target)); const problems = compare(r);
      if (errs.length) problems.push(...errs);
      report.push({ scn, at: +at, problems, ...r }); if (problems.length) fail++;
      console.log(`${scn} at=${at}: ${problems.length ? 'FAIL ' + problems.join('; ') : 'ok'} (now: ${r.now})`);
      await ctx.close();
    }
  }
  await b.close();
  const file = writeJson(a.outDir, 'consist.json', report);
  console.log(`consist: ${fail === 0 ? 'PASS' : `FAIL (${fail})`}, details in ${file}`);
  process.exitCode = fail === 0 ? 0 : 1;
})();

module.exports = { read, compare };
