// L18 (MASTER-PLAN F.2, A.1, F.5 6a): unknown-record tolerance on the real reader. An AIDLC session is written (as
// in L1, shortened: activation, one aidlc_status turn), then the server is restarted with the AIDLC integration
// disabled while the web bundle's aidlc-records row stays. The session opens, the transcript is intact, no error.
// The replies are computed answers the prompts do not contain, so the transcript checks see the model's words, not
// the person's prompt; the "written" checks read the session log. L18 sends two prompts to the model: the checks
// that hold whatever the model does take meta.defaultOn (product), the ones that depend on its answer carry their
// own hint.
import { join } from 'node:path'
import { backToSession, sessionId, sleep } from '../lib/app.mjs'
import { RIG_ROOT } from '../lib/lane.mjs'
import { activate, called, computed, numberRe, openWorkspaceSession, prompt, said, transcript } from './common.mjs'

export const meta = {
  id: 'L18', defaultOn: 'product', title: 'Unknown-record tolerance with the integration disabled',
  proves: 'the session opens, the transcript is intact, no error (the live half of the rollback claim)',
  needs: ['A01', 'A10', 'A11'], minutes: 10,
  server: {},
}

export async function run(r) {
  await openWorkspaceSession(r, 'l18-proj', r.aidlcFixture('test/fixtures/workspaces/recorded/proj'))
  await activate(r, { apply: false })
  const sid = await sessionId(r.page)
  const q1 = computed(); const s1 = Date.now()
  await prompt(r, `Call the aidlc_status tool once, then reply with only ${q1.ask}, as digits.`, { timeout: 300000 })
  await called(r, 'the AIDLC turn called aidlc_status', /^aidlc_status$/u, { since: s1, sid })
  const answered = await said(r, 'the AIDLC session was written (the model answered)', numberRe(q1.answer), { since: s1, sid })
  // the two transcript checks follow the evidence: when the model never wrote the answer there is nothing the
  // transcript could show, and that is the model (read the trace), not the reader
  const unanswered = 'not exercised: the model did not give the answer'
  r.check('the answer shows in the transcript', numberRe(q1.answer).test(await transcript(r)), answered ? '' : unanswered, { on: answered ? 'product' : 'model' })
  const recs = r.records('plugin:aidlc/', r.logPath(sid))
  r.check('the session log holds plugin:aidlc/* records', Array.isArray(recs) && recs.length > 0, recs ? `${recs.length} records` : 'unreadable')
  r.check('every AIDLC record is flagged ignorable', Array.isArray(recs) && recs.length > 0 && recs.every(x => x.ignorable === true), '')
  // restart with the integration disabled (the records package row of the web bundle stays)
  await r.restartServer({ extraPatch: join(RIG_ROOT, 'config', 'aidlc-disabled.yml') })
  const errs0 = r.consoleErrors().length
  r.check('the session opens after the restart', await backToSession(r.page, sid), sid)
  await sleep(3000)
  r.check(`the session opens with its transcript intact (the model's answer is still there)`, numberRe(q1.answer).test(await transcript(r)), answered ? '' : unanswered, { on: answered ? 'product' : 'model' })
  r.check('no AIDLC pane or badge without the integration', (await r.page.locator('.aidlc-root, [data-testid="aidlc-badge"]').count()) === 0, '')
  const errs = r.consoleErrors().slice(errs0)
  r.check('no error while opening it', errs.length === 0, errs.slice(0, 3).map(e => e.text.split('\n')[0]).join(' ; '))
  const q2 = computed(Date.now() + 41); const s2 = Date.now()
  const t = await prompt(r, `Reply with only ${q2.ask}, as digits.`, { timeout: 120000 })
  r.check('the next turn finishes', t >= 0, '', { on: 'model' })
  await said(r, 'the session keeps working (the model answered after the restart)', numberRe(q2.answer), { since: s2, sid })
}
