# Cortex next build: status at the hand-off (2026-11-15; first written about 13:15, final update after the build check of 17:35)

Written for the company team that takes over live testing. Read `HANDOFF.md` (the front page, same folder) first, then this, then `TEST-PLAN.md`.

**State: the final tree of the hand-off pass (2026-11-15, 17:35).** After this document was first written, eight read-only reviews ran three times over the code (`cortex-next\build\defects\handoff-<lens>-r1.md`, `-r2.md` and `-r3.md`, indexed in `cortex-next\build\DEFECTS.md`) and a fix round followed each. Round 3 read every round 2 fix and found almost all of them in the tree as written; it also found 114 new things (2 of severity 1, both security; 34 of severity 2; 78 of severity 3). Those 114 were all handed to their owners in fix round 3, one more round applied the open requests between packages, and one whole-repo build check followed: green on its second attempt (`cortex-next\build\reports\INT-handoff-a2.md`). The round 3 fixes are the ones no reviewer has read. The section "The hand-off pass" below says what was fixed, what was not sent to a builder and why, and what stays open. Sections (a), (c) and (d) say "fixed (not run live)" with the file, or "open" with the reason. **Nothing in this document has been seen in a live run since the stop: every fix named here is proven by reading and by unit tests at most.**

## The short version

- **Nothing has passed live yet.** Of the 19 live scenarios (MASTER-PLAN F.2, L1 to L19), 12 were run at least once, 0 ended with an accepted pass, and 7 never ran (L13 to L19: L13 could not start twice, one start of L14 failed before any check, L15 to L19 were never started).
- One scenario, L7, passed in the runner (25 of 25 checks). A later review of its pictures found a product bug, so it does not count as passed.
- Every failure was sorted by a judge into product, model-not-handled, script, or environment. A fix for almost every product and script finding is now in the working tree. **No live scenario was run to a judged end after its fixes** (two runs, L1 and L3, were in flight at the stop and were cut off unjudged: see the note under the table in (a)), so each fix below is proven by unit tests at most.
- Live testing stopped for good on this machine at about 13:10 (owner decision: no more model credit is spent here). All further live testing happens at the company.
- After the stop the code was reviewed and fixed by reading, three rounds, about 400 findings in all. The final tree builds, type-checks and passes its unit suites (build check `INT-handoff-a2`, 17:35). That is the whole proof: the last fix round was not read by a reviewer, and no review round came back clean.
- Nothing is committed. All work is in the one working tree `<work>\cortex` (branch `main`, on top of commit `3eda0d9cd5`): 1,949 lines in `git status --short`, which is 2,837 files (1,612 changed, 20 deleted, 1,205 new). `HANDOFF.md` says how to turn it into a branch or a bundle.

Words used for the cause of a failure:

| Word | Meaning |
|---|---|
| product | A Cortex bug. It happens whatever the model does. |
| model-not-handled | The model (DeepSeek V4.1 Flash 1017) made a mistake that Cortex should have prevented or recovered from. Treated as a product bug. |
| model-flake | A one-off model mistake that Cortex could not be expected to handle. No failure so far was sorted this way. |
| script | A defect in the test rig (`aidlc-rig`), not in Cortex. |
| environment | The machine: full disk, busy lanes, a rebuild of the tree while a test ran. |
| not run | The scenario never started. |

Paths below are relative to `<work>`, the folder that holds `cortex\`, `aidlc-rig\` and `cortex-next\` (TEST-PLAN.md names the first machine's folder), unless they start with a drive letter. Source paths that start with `src/` are inside `cortex\integrations\aidlc\`.

## The hand-off pass (2026-11-15, 13:10 to 17:35): what was fixed, and what was not

The owner's bar for this pass: everything fixed and architecturally sound before the code leaves. This section says plainly how close the tree is to that.

### What ran

| Step | What | Result |
|---|---|---|
| Review round 1 | Eight read-only reviews, one per lens: architecture and contracts; loop, agent tree and host state; campaign and translation; security and privacy; pane against the mockup; feedback and steering a small model; backport integrity; packaging, docs and test readiness | 164 findings (5 of severity 1, 53 of severity 2, 106 of severity 3), sent to the owning packages as 219 fix items |
| Fix round 1 (`h1-r1`) | Every owner fixed its list by reading and editing, then ran the type check and its own unit suites | done |
| Review round 2 | The same eight lenses re-read every round 1 fix and looked for new faults | Round 1 fixes: nearly all in the tree. 122 new findings, sent as 158 fix items |
| Fix round 2 (`h2-r1`) | as round 1 | done |
| Review round 3 | The same again | Round 2 fixes: nearly all in the tree. 114 new findings (2 of severity 1, 34 of severity 2, 78 of severity 3), sent as 158 fix items |
| Fix round 3 (`h3-r1`) | as round 1 | Every builder's notes end "done" or "skipped: nothing", with the small exceptions listed under "Sent, done in part" below. **Not re-read by a reviewer** |
| Request round (`q-handoff-r1`) | The open requests between packages were collected once and sent to their owners | applied: A03, A04, A07, A08c, A08d, A10, A11, A12, A13, A20, A22 (and D06 `h4-r1`). Two items of (d) closed here: approvals while the kit is down, and the cold session row dot |
| Build check, attempt 1 (`INT-handoff-a1`, 16:25 to 17:15) | Whole-repo builds, generators, type checks, unit suites, grep gates, rig tests | NOT green: four failures caused by edits of the fix rounds (the AIDLC package no longer built; the host seam mirror had drifted; two type errors in spec files) |
| Fix of those four (`ihandoff1-r1`) | A11, A23, B08, B11 | done |
| Build check, attempt 2 (`INT-handoff-a2`, 17:14 to 17:35) | The same steps | **GREEN**: every build exits 0, 0 type errors, all 15 generator gates pass, AIDLC 1,751 of 1,754 pass (3 skipped, 0 failed), rig tests 305 of 305. Details in (c) |

Where each fix is written down: `cortex-next\build\notes\<package>.md`, sections `h1-r1`, `h2-r1`, `h3-r1`, `q-handoff-r1` and `ihandoff1-r1`. Where each finding is: `cortex-next\build\defects\handoff-<lens>-r<round>.md`, indexed in `cortex-next\build\DEFECTS.md`.

### How to read "fixed" for this pass

1. **Rounds 1 and 2: fixed and read back.** The next review round read each fix against the tree.
2. **Round 3, the request round and the build-check fixes: fixed on the builder's word.** Each builder ran the type check and its own suites, and the build check proves that the whole tree builds and that the unit suites pass. No reviewer read these fixes. `DEFECTS.md` therefore still shows every round 3 finding as "handed to h3-r1, not re-reviewed".
3. **The review did not converge.** The pass was limited to three rounds. Each round found over a hundred new things (164, then 122, then 114), and round 3 still found two of severity 1. It ended because the limit was reached, not because a round came back clean. A fourth read would very likely find more of the same kind (most round 3 findings sit on paths no live run reached: JavaScript to TypeScript units, Python to Go, refactor campaigns, a stop at the inventory). The exit bar item "zero open severity 1 and 2" is therefore **not met on paper**.
4. **Nothing was run live.** Every fix of this pass is unproven against the real model.

### Not sent to a builder (and why)

A finding is sent to a builder only when it names an owning package. These did not, or were written after the last routing step, so no builder was asked to fix them. None is hidden: each is listed here with what closes it.

**A. Four test failures that belong to no package** (build check, `INT-handoff-a1.md` "Failures not owned by a package", confirmed in `-a2`):

| Failure | What it is | What closes it |
|---|---|---|
| 5 tests in `cortex\packages\test-support\client-runtime\tests\assembly-test-client.client.spec.ts` | "cannot import @cortex/memos-brain/client" from `packages\test-support\client-runtime\src\assembly\modules.ts`. Red since the first integrator pass of wave 1 (`reports\INT-w1-a2.md`); the file itself is unchanged in this work. **Not diagnosed**: nobody has shown whether it is red on the base commit too, or whether the test support needs the MemOS brain client linked | Run the file on the base commit `3eda0d9cd5` and on the tree. Red on both: an old fork defect, fix the link or the import. Red only on the tree: a regression of batch B01 |
| `cortex\packages\boot\app-boot\tests\linked-resolution-matrix.spec.ts` | Never ran to the end here: a case hits the 5 s per-case limit (file-system heavy, on a nearly full disk) and the worker stops; 2,312 to 2,756 cases passed first, about 2,000 to 2,500 never ran. No assertion failed. The file is unchanged | Run it alone on the team's machine. A timeout there too is a finding against batch B15 (the one `OPTIONAL_BUNDLES` row) or the earlier boot backports |
| Symlink tests: 2 red in `app-boot` and `plugin-manager` (build check), 3 red in the wide vitest groups at 11:37 (`present-open.host.spec`, the `fs-sandbox` `containment.spec`, `media-references.host.spec`), 1 skipped in the AIDLC suite (the file-link case of `test\campaign\store-links.test.ts`) | Windows refuses symlinks without the symlink right (EPERM). The build check reports call all 3 AIDLC skips "symlink"; only one is: the other two are the Python to Go recipe case (Go is not installed) and the opt-in 50,000-file listing test | Run with Developer Mode on, or on Linux or macOS; they must be green there |
| `verify-md-links` | Links to folders the fork does not have (`.agents`, `.zh.md` files, `.github`, `website`) and to packages the fork stripped | A company decision: restore the folders, or drop the links |

**B. Small follow-ups filed after the last routing step** (each is a request in `cortex-next\build\requests\`; none changes behaviour today):

| Item | Where | State |
|---|---|---|
| `guardReasonLines` exists twice: in `src/host/guards.ts` (line 1140) and in the new node-free `src/host/loop/guard-lines.ts`. Same text; the comment in `guard-lines.ts` already says `guards.ts` re-exports it, which is not yet true | `requests\A11.md` item 81 (for A10) | Open. Replace the copy in `guards.ts` with a re-export. Rule to keep: nothing that `loop/cards.ts` or `loop/ports.ts` imports may reach a Node module, because the pane's dev bundle includes them (that broke the build in attempt 1) |
| `codeOf` exists twice: `src/campaign/util.ts` and `src/host/campaign/integrity.ts` (line 91) | `requests\A07.md` item 39 (for A13) | Open. Delete the host copy and import the engine one |
| A kit folder inside an extra writable folder is compared by spelling only, not by its real path; when the only Python on PATH sits inside a writable folder the kit problem says "Python missing" and does not name the folder | `requests\A02.md` item 34 b and c | Open, severity 3. The safe side holds (nothing is started from there); the message is weaker than it could be |
| The test of the workspace-relative scaffold list runs for Python to Go only, not for C++ to Rust (the suite has no parser for C++) | `requests\A13.md` item 82 b | Open, a missing test, no product change |
| The off screen of a plugin switched off on the Plugins page may still draw an empty button row | `requests\A03.md` item 81 (for A08a, optional) | Open, severity 3, cosmetic: `src/pane/components/shell/StateScreen.tsx` line 35 always draws the row, so that screen ends with an empty row |
| Four build reports of A20 still name the old place of their evidence (now `cortex-next\build\reports\evidence-L93\`) | `requests\A23.md` item 65 | Open, history only |

### Sent, done in part (the builder says why)

- **Guards over shell text** (A10, `notes\A10.md` `h3-r1`, "Known limits"): the waiver and scope rules judge the result of a file write. A shell command that edits a task file in place (`sed -i ...`) or copies a file over a task is not seen by them. Accepted by the builder as a limit; nobody else has accepted it. It needs a line in the release note or a fix.
- **Go naming rules** (A07): Go is not installed here, so the Python to Go names (keywords, `_test` endings, `init`, `testdata`, `vendor`) rest on text tests only.
- **Refactor wording** (A13, A08d): the Now cards and the orchestrator texts of an in-place refactor were reworded in round 3 and the request round; the module lane cells keep the translation word until the model passes `refactor` to them (`notes\A08d.md` round 27).

### Open on purpose

Owner decisions (items 21 to 23 of (d)), steps only a person can take (the picture sign-off), and everything only a run can show (all of (a), the parity re-runs, the security checks of TEST-PLAN.md 2.2). They are listed in (d).

## (a) Live scenarios L1 to L19

The full record of every run and verdict is `cortex-next\build\resume\STATUS-DATA-1115.json`. Reports are in `cortex-next\build\reports\`. Pictures and logs are in `aidlc-rig\shots\<scenario>-<attempt>\`.

Four runs produced these results: 2026-11-14 evening (attempt `av1`), 2026-11-15 morning (attempt `aw1`), 2026-11-15 09:40 (the `aw1` runs judged again), and 2026-11-15 11:15 (new `aw1` runs of L2, L5, L6 and L11). The 11:15 run also started L1 and L3 again at 12:48; the stop cut both off and no judge saw them (note under the table).

| # | What it tests | Last real result | Cause | Evidence | Fix now in the tree | Run live after the fix? |
|---|---|---|---|---|---|---|
| L1 | Blank workspace, small feature, at least two subagents | FAIL, 11-15 morning, 40 min. Setup, the Light preset, the written config and a clean network all worked. No task could close, so no implementation gate passed and Done was not reached. | product and model-not-handled | `reports\L1-aw1.md`, `reports\L1-av1.md` | Agent git commits were refused by the repository guard. Cortex now commits for the agent: `src/host/agents/git.ts` (`HostGit`), `src/host/agents/tools.ts` (op `commit`). Shell git writes and git escalations are refused with a pointer to that tool: `src/host/guards.ts` (`gitDenial`), `src/host/runtime.ts`, `src/host/guide.ts`. A waiting tool permission now shows as "Needs you": `src/host/loop/loop.ts` (`onPermission`). False "review approve" denials: `src/host/guards.ts` (`KIT_HUMAN_DENIAL`). Guard notice in shell results: `packages\shell\tool-pwsh\src\render.ts`, `tool-bash\src\render.ts`. Script: `aidlc-rig\scenarios\L01-blank-feature.mjs`. | Not to a judged end (one run cut off by the stop: note under the table) |
| L2 | Long run, 60 to 90 minutes, with a plain baseline | FAIL, 11-15 11:38 to 12:19, two runs, both stopped at the design approval. Setup with a design sign-off and the approval card worked. Compaction, forced errors, Continue, the D.2 budgets and memory were **never reached** in any attempt. | model-not-handled and product; the short baseline is likely script | `reports\L2-aw1.md`, `reports\L2-aw1.prev-1115-0622.md`, `reports\L2-av1.md` | The root turn kept going after the goal was blocked and its question replaced the approval card. Now the loop tells the turn to end, refuses the question, and keeps the approval as the Now card: `src/host/loop/loop.ts` (`designWaitRefusal`, `ALSO_ASKED`), `src/host/loop/cards.ts`. The task tool no longer shows the kit's human commands and answers `waiting_for_person` for a design that waits: `src/host/agents/tools.ts` (`designWait`, `waiting_for_person`). Guide wording: `src/host/guide.ts` line 89. Script: `aidlc-rig\scenarios\L02-long-run.mjs` (`blockedTurnVerdict`). Added in the hand-off rounds: a design approval that opens after the goal was blocked in the same turn still gets the one notice and the stop (`loop.ts` `gateInTurn`); after the notice the model cannot start a subagent or a workflow; a child agent whose task waits is told to stop and report (`src/host/loop/cards.ts` `designWaitChildText`); the task tools read the approvals the loop holds (`src/host/loop/campaign-link.ts` `loopApprovalView`); a model that writes its own document as Approved is refused (`src/host/guards.ts` `approvesDocument`). | No |
| L3 | Restart in the middle of a run | FAIL, 11-15 morning, 5 of 24 checks failed. **Proven live:** auto-resume on continues by itself, auto-resume off shows Paused and makes no model request, Resume continues, the snapshot is rebuilt, interrupted children end. Failed: no dot on the session row before it is opened, health facts lost after the restart, an old interrupted agent drawn again as Paused. | product, plus script defects | `reports\L3-aw1.md`, `reports\L3-av1.md` | Row dot and opening sessions at start: `src/host/projections.ts` (`aidlcRun`), `src/host/runtime.ts` (`setSessionController`). Facts kept over a restart: `src/host/persist.ts`. Old interrupted agents stay folded: `src/pane/model/agents.ts`. Planner drawn as Developer: `src/host/agents/roles.ts`. Script: `aidlc-rig\scenarios\L03-restart.mjs`. Added in the request round: a row not opened since the restart shows the paused dot for a stored running or held run (`src/client/chrome.tsx` `runStateOf`); a snapshot read that is never answered is given up after 30 s and retried (`src/client/feed.ts` `READ_LIMIT_MS`). | Not to a judged end (one run cut off by the stop: note under the table) |
| L4 | Kit broken, then fixed; then Python hidden | FAIL, 11-15 morning. No model involved. The problem card, its buttons, the labels and Retry itself worked. Failed: an approval card hid the kit problem, a wrong "as of" time, and the open session was never live again after a restart (404). | product, plus one script defect | `reports\L4-aw1.md`, `reports\L4-av1.md` | Kit problem stays the Now card and "as of" comes from a real gate check: `src/host/runtime.ts` (`hostStateFor`, `kitBlock`). A stored session is opened when the pane asks for it: `src/host/runtime.ts`. The pane no longer treats "no session" as a failed read: `src/client/feed.ts`. Script: `aidlc-rig\scenarios\L04-kit-broken.mjs`. Added in the request round: Approve on a kit approval answers 409 `kit-down` while the kit is down (`src/host/loop/actions.ts` `kitDown`, `src/host/loop/cards.ts` `KIT_DOWN_REFUSAL`). Added in round 3: one list of kit codes for host and pane, so the wording agrees (`src/contract/snapshot.ts` `KIT_NOT_FOUND_CODES`, `KIT_REFUSED_CODES`). | No |
| L5 | Translation, C++ to Rust (json11, 14 units) | FAIL, 11-15 11:38 to 12:33. The run is tainted: the tree was rebuilt while it ran. Detection, inventory, the design approval (the button now answers 200) and 12 of 14 units verified with 0 failed. The 60 minute cap ended it before the finish card. JUnit acceptance and the "live-verified" label were **never reached**. | product (slow, and a harness recipe that fails under the Windows sandbox), script (cap too short), environment (rebuild) | `reports\L5-aw1.md`, `reports\L5-av1.md` | Harness recipes no longer pipe to child processes: `src/campaign/harness-recipes.ts`. Captures start ahead of their dependencies, a spawn EPERM is explained to the model, review notes list only real defects: `src/host/campaign/engine.ts`, `src/host/campaign/tools.ts`. The banned word "Build" is gone from the card: `src/host/campaign/now.ts`. Earlier blockers (role schemas with `minimum`, Approve answering 409): `src/host/campaign/roles.ts`, `src/host/loop/actions.ts`. Script: `aidlc-rig\scenarios\L05-cpp-to-rust.mjs` (cap 120 min). Added in round 3: a reviewer that says no without a finding is replaced by a new reviewer, and the unit is not translated again (`engine.ts` `EMPTY_REVIEW_TRIES`); a missing program stops the campaign once with a setup message and parks nothing (`src/host/campaign/spawn.ts` `NOT_FOUND_TAIL`); Python output is UTF-8 (`src/campaign/harness.ts` `HARNESS_BASE_ENV`). | No |
| L6 | Translation, JavaScript to TypeScript, with a restart | Last judged run: FAIL, 11-15 morning, "Approve design" always answered 409. Three more attempts at 11:38 to 12:45 are **not run**: the tree was rebuilt under each. In those, the approval answered 200. Nothing after the design approval has ever been reached. | product (morning); environment (midday) | `reports\L6-aw1.md`, `reports\L6-av1.md` | Approve for a campaign design: `src/host/loop/actions.ts` (`campaignDecision`). Line counts agree between strip and block: `src/host/campaign/engine.ts` (`blockFileCount`). Script: `aidlc-rig\scenarios\common.mjs` (a refused click is read once and reported). Added in the hand-off rounds, all on paths no live run reached: the carried tests can run under the Windows sandbox and the stop card names a command Node 22 accepts (`src/host/campaign/failures.ts` `SUITE_SANDBOX_TEXT`); the test summaries of more runners are read (`parseTestCounts`, used by the adapters in `src/campaign/adapters/`); a parked unit loses its unproven TypeScript twin (`engine.ts` `dropUnproven`); the writer lock is removed only by its owner (`engine.ts` `removeOwnLock`); a stop while the code base is read holds (`engine.ts` `Halted`). | No (the 200 answer was seen, nothing more) |
| L7 | Detection: quiet prompts, stop, borderline calls, suggest mode | Runner PASS, 11-15 morning, 25 of 25 in 10 min on Flash. The 09:40 review of the pictures then failed it: after "stop campaign" the pane had no Now card and the phase track jumped to Audit. | product | `reports\L7-aw1.md`, `reports\L7-av1.md` | Stopped campaign shows the stopped card at phase Planning: `src/host/campaign/host.ts` (`STOPPED_NOTE`, `stoppedNow`), `src/host/campaign/now.ts`. Track never passes Planning with no tasks: `src/pane/model/model.ts`. Script now checks both: `aidlc-rig\scenarios\L07-detection.mjs`. | No |
| L8 | Rapid updates at speed 8 | FAIL, 11-15 morning, 7 of 44 rig checks failed. No model involved. All four runs reached the end with no console errors and no long tasks. The part "L2's busiest window" was never covered. | script | `reports\L8-aw1.md`, `reports\L8-av1.md` | `aidlc-rig\scenarios\L08-rapid-updates.mjs` (its own request no longer counted; the demo is halted at Done before the picture). | No |
| L9 | Full screen and mini chat | FAIL, 11-15 morning. Only the layout parts were graded (mini chat present, one composer, draft kept). Send, queue, steer, steer while the root waits on two subagents, the question in chat, collapse and Escape order were **not graded**. | script | `reports\L9-aw1.md` | Script: `aidlc-rig\scenarios\L09-fullscreen-chat.mjs` (git identity, no wait for an approval that Light never raises). Product findings from the same run: a question shows before the Done card (`src/host/loop/loop.ts`), workflow agents are counted and seated (`src/host/runtime.ts`, `src/host/agents/team.ts`), bold and italic markers in the mini chat (`src/pane/chat/text.ts`). | No |
| L10 | Light and dark, all widths | FAIL, 11-15 morning, 8 of 210 checks failed, all at 768x900. The other 202 passed. | script (picture taken while the map was still moving) | `reports\L10-aw1.md` | `aidlc-rig\scenarios\L10-themes-widths.mjs` (waits until motion has settled). | No |
| L11 | In-app parity with the mockup, 136 picture pairs | FAIL by the rig, 11-15 12:28 to 12:55: 1,142 checks, 1,134 ok, 7 failed, 1 pending. All 7 are one rig defect. No product finding: nothing clipped, 0 jumps, 0 console errors. The pending check is the human sign-off: 0 of 136 pairs signed. | script | `reports\L11-aw1.md`, `aidlc-rig\shots\L11-aw1\` | Fixed in the hand-off rounds, not run live: `aidlc-rig\lib\probes.mjs` `dockChipFn` (starts at line 350) measures the chip's own last text when the live part is empty (off, not set up, the settings layer). The pane also changed after this run (12:44 to 12:56, and again in the hand-off fix rounds), so the pictures must be taken again before anyone signs; the mockup side is the newest `cortex-next\parity\round-N` folder (`round-8`). | No |
| L12 | Backport smoke with AIDLC on | FAIL, 11-15 morning, 21 of 22 checks ok. Tool-heavy turn, steer during a wait, forced error then Continue, model switch with compaction, subagent and AIDLC setup all passed. | script | `reports\L12-aw1.md` | `aidlc-rig\scenarios\L12-backport-smoke.mjs` (judges the first turn only). Product finding from the same run: a status question no longer starts a run, `src/host/loop/loop.ts` (`startOnRequest`). Must be repeated on the final tree. | No |
| L13 | `apply_patch` on Flash with AIDLC on | Not run (lanes busy on 11-14, disk full on 11-15). `apply_patch` stays off until L13 passes. | not run | `reports\L13-av1.md` | Script extended to check the progress board: `aidlc-rig\scenarios\L13-apply-patch.mjs`. | Never run |
| L14 | Two sessions on one workspace | Not run. One start on 2026-11-14 (19:19) ended after 2 minutes because the lane server could not be reached (connection refused); no check ran and nobody judged it | not run | none (the rig's own report is `aidlc-rig\lanes\2\reports\L14-lane2-2026-11-15T00-19-35.md`) | Script exists: `L14-two-sessions.mjs` | Never run |
| L15 | Round limit | Never started | not run | none | Script exists: `L15-round-limit.mjs` | Never run |
| L16 | Request-changes loop | Never started | not run | none | Script exists: `L16-request-changes.mjs` | Never run |
| L17 | Fork and resume, plugin off | Never started | not run | none | Script exists: `L17-fork-resume.mjs` | Never run |
| L18 | Unknown records on the real reader | Never started | not run | none | Script exists: `L18-unknown-records.mjs` | Never run |
| L19 | Packed desktop app runs a real AIDLC turn | Never started | not run | `cortex-next\build\reports\A22-r6-r2-package.log` | A packed build exists and started without a model: `cortex\apps\desktop\.desktop-build\targets\win-x64\unsigned-artifacts\win-unpacked\Cortex.exe`. It was built from the tree as of 12:20, so it must be rebuilt first. | Never run |

Re-check of the column "Fix now in the tree" (hand-off fix round 2): every file and symbol named in it exists in the tree (one name was corrected: the L2 row now says `designWait`). The hand-off fix rounds changed many of these files again (`src/host/loop/loop.ts`, `src/host/campaign/host.ts`, `src/host/runtime.ts`, `src/host/guards.ts`, the pane); the per-package record is `cortex-next\build\notes\<package>.md`, sections `h1-r1`, `h2-r1`, `h3-r1`, `q-handoff-r1` and `ihandoff1-r1`. The symbols added to the rows in the final update (`gateInTurn`, `designWaitChildText`, `loopApprovalView`, `approvesDocument`, `runStateOf`, `READ_LIMIT_MS`, `kitDown`, `KIT_DOWN_REFUSAL`, `KIT_NOT_FOUND_CODES`, `EMPTY_REVIEW_TRIES`, `NOT_FOUND_TAIL`, `HARNESS_BASE_ENV`, `SUITE_SANDBOX_TEXT`, `parseTestCounts`, `dropUnproven`, `removeOwnLock`, `Halted`) were each found in the tree by name after the build check. The last column stays "No" for every row except the two cut-off runs below.

**Two runs were in flight when live testing stopped. Nobody judged them, and they are not in `STATUS-DATA-1115.json`.** Both started at 12:48 on the build of 12:48 (after the midday fixes, before every hand-off round) and ended when the browser was closed under them. They are not passes and prove nothing; they are listed because they are the only live look at the L1 and L3 fixes:

- **L1**, lane 2, 12:48 to 13:07 (19.7 min; rig report `aidlc-rig\lanes\2\reports\L1-lane2-2026-11-15T17-48-15.md`, pictures and trace in `aidlc-rig\shots\L1-aw1\L1-lane2-2026-11-15T17-48-15\`). Setup, the Light preset and the written config were ok again; the trace lists four sessions with model requests and two agent nodes were on the map; at 12:57 the rig took its "at the passed implementation gate" picture (`05-implementation-passed.png`: task 1 "In review" with two gates done, 0 of 2 tasks complete, three agents). That is further than any judged run (in the morning run both tasks ended with the implementation gate pending), but whether the gate really passed was not checked by anyone. The run was cut off before the subagent, Done and console checks were written. One check failed with the hint product: right after the click the settings sheet strip was not the sheet background (450 of 5,936 pixels). The same check was ok in the attempt of 12:45, which ended NOTRUN after 2.3 min because the tree was rebuilt.
- **L3**, lane 3, 12:48 to 13:34 (45.6 min; `aidlc-rig\lanes\3\reports\L3-lane3-2026-11-15T17-48-54.md`, trace in `aidlc-rig\shots\L3-aw1\`). Setup and "the run is in the middle of a task" were ok; no restart check was written before the cut. An attempt at 12:47 ended NOTRUN (rebuild).

### What the live runs did prove

These held in a real run with the real model and are worth knowing before the team starts:

- Auto-start, the setup card, the Light preset and the written config (L1, L5, L6).
- The browser contacted only `127.0.0.1` in every run. No console errors in most runs.
- Restart behaviour: auto-resume on and off, Resume, snapshot rebuild (L3).
- Kit problem card text and Retry (L4).
- Detection, suppression after "stop campaign", and the borderline call deciding correctly on Flash (L7).
- Campaign detection, tree-sitter inventory, the design approval with its Network section, and 12 of 14 C++ to Rust units verified with 0 failed (L5).
- Upstream backports with AIDLC on: steer, forced error and Continue, compaction on a model switch (L12).

### What was never shown live

- A complete general run to Done with per-task gates and subagents (L1). The cut-off run of 12:48 got one task as far as "In review"; it was never judged and never reached Done.
- The long unattended loop: compaction, self-heal, budgets, memory (L2).
- A translation campaign reaching its finish card, in either language pair (L5, L6).
- Steering while the root waits on subagents (L9).
- Anything in L13 to L19.
- Any fix of the hand-off pass. In particular the 25 loop checks of `cortex-next\release\LIVE-CHECKS-LOOP.md`, the checks by hand of TEST-PLAN.md 3.3 and 3.4, and the security checks of TEST-PLAN.md 2.2: none has run.

## (b) Packages

Every package of the plan is approved: every backport batch (B01 to B27, D06, M01) and every AIDLC package (A01 to A23). Approved does not mean every planned unit landed: the planned backport units that are not in the tree, and the checks that never ran, are listed at the end of this section.

"Approved" normally means: a builder made the change, a separate runner ran the checks, and a separate reviewer accepted it. That holds for everything up to the 09:40 run of 2026-11-15.

The exception is the last run of the day (11:15 to 13:10, the fast run). In it one agent both fixed and checked its own package, with no separate runner or reviewer. These 16 fix rounds are in the tree on their builder's word only:

| Package | Round | What changed | Builder's own check |
|---|---|---|---|
| A10 | r6-r1 | A shell git write is allowed when Cortex itself cannot commit in that workspace | host suite 230 of 230 |
| A10 | lw-L2-1 | Guide wording for a gate that needs a person | host suite 230 of 230 |
| A11 | lw-L2-1 | Design wait notice, refused question, approval keeps the Now card | loop suite 206 of 206 |
| A12 | lw-L2-1 | Task tool findings without human commands | agents suite 72 of 72 |
| A13 | r6-r1 | "Nothing verified" stop and Check again | campaign-host 198 of 198 |
| A13 | lw-L5-1 | Card wording, captures ahead, EPERM hint, review notes | campaign-host 201 of 201 |
| A07 | lw-L5-1 | Harness recipes without pipes | 14 pass, 1 skipped (Go is not installed) |
| A22 | r6-r1, r6-r2 | Packaging fixes; the packed build | 57 tests in 4 files; the package run itself |
| A23 | r6-r1, lw-L2-1, lw-L5-1 | Rig script fixes | rig tests 257 of 257; e2e 12 of 12 |
| A03 | p7-r1 | Map seats after a replay; the "checking" pip | pane-model 226 of 226 |
| A04 | p7-r1 | `parity\trunc.cjs` reads label overlap only at rest | script check only |
| A08a | p7-r1 | Update gate override; seats after a replay | pane-shell 255 pass, 1 todo |
| A08c | p7-r1 | Map nodes placed without a transition on first draw | pane-full 106 pass, 1 skipped |

The hand-off run after this one covered these: eight read-only review lenses, each run three times, with a fix round after each (`h1-r1`, `h2-r1`, `h3-r1`), then one build check. Its findings are in `cortex-next\build\defects\handoff-<lens>-r<round>.md`, indexed with their state in `cortex-next\build\DEFECTS.md`; the fixes are in `build\notes\<package>.md` under `h1-r1`, `h2-r1` and `h3-r1`; the build check result is `cortex-next\build\reports\INT-handoff-a2.md` (green; attempt 1, `INT-handoff-a1.md`, found four failures caused by the fix rounds, fixed in `ihandoff1-r1`). In the hand-off fix rounds, too, each builder fixed and checked its own package (type check and its own suites). Round 2 read the round 1 fixes and round 3 read the round 2 fixes; **the round 3 fixes, the request round and the build-check fixes were not read again by a reviewer**, and round 3 ended "not passed" in all eight lenses (DEFECTS.md lists each finding). The front page is `handoff\HANDOFF.md`. `cortex-next\build\REPORT.md` holds the exit bar as it stands at the hand-off (no live item run); the team fills it in at sign-off (TEST-PLAN.md section 7).

Two more limits on "approved":

- B06 (sandbox): the Linux and macOS checks have never run, because this machine is Windows (`cortex-next\build\requests\B06.md`, item R21).
- A07: the Python to Go recipe and scaffold are text only. Go is not installed here.

### Backport: planned units not in the tree, and checks that never ran

"Every backport batch is approved" means each batch was reviewed with the deviations below accepted or carried. These planned units are NOT in the tree. Hand-off review 7 (`cortex-next\build\defects\handoff-7-r1.md`, finding H7-6) lists them. Two units of the first list landed in hand-off round 1 and are no longer rows here: #6660, the open-in-app outcome toasts (`packages\client\ui-open-in-app\src\client\open-toast.tsx`), and the in-time answered half of #6362 (`answeredQuestionDefinition` in `packages\client\ui-user-questions\src\client\question-reply.ts`). Neither was seen live: TEST-PLAN.md section 5, list H.

| Planned unit | What a person misses | Why it is not in the tree | Notes |
|---|---|---|---|
| #7164 clipped Session header title (B11 unit 9, upstream `92493ed592`) | A long Session title is not clipped with a fade next to the header actions | It requires every header-action overlay to be portaled; the `ui-jobs` job list popover is still `position: absolute` inside the header (upstream #5765 is not imported), so the popover would be clipped | `build\notes\B11.md` lines 26 and 38 |
| #8019 with #8093 earlier-history preload (B24 unit 7, upstream `336084d461`, `85efe6f18b`) | Earlier chat history is not preloaded before the reader scrolls up to it | The UI half depends on the upstream chat viewport and motion rework, which is not imported; #8093 is the e2e test of #8019 | `build\notes\B24.md` lines 95 to 105 |
| #7591 deferred half (upstream `8c2f5d85b2`) | The composer seat keeps its old stacking: no fixed `z-index: 9` rank, no `will-change: transform`, no width-handle z-index rules, `headerSessionless` stays, no InputBar, ContextMeter or ConversationHeader portal changes | The plan requires a composer flicker check on the rig before these parts are ported. That check never ran (see the checks table). Risk if `will-change: transform` is ported: every composer overlay that is not portaled, the AIDLC pane controls included, is positioned and clipped by the seat | `build\requests\B23.md` item 17 |
| #5275 `list_agents` merge into the control plugin | Nothing visible: `list_agents` still comes from the separate `@cortex/tool-subagent-control/list-agents` plugin, and preset rows keep `tool-subagent-list-agents` | Needs edits outside the B04 footprint (bundle `cordis.patch.yml` files, agent-team profile, test profiles, `tsconfig.base.json`, `scripts\gen-tool-catalog.ts`) and a new workspace dependency | `build\notes\B04.md` line 19 |
| B27 rows not taken: #6791 sentence-case copy, #6610 schedule empty illustration, #6662 Safari button outlines, #6888 module part, #7552 webworker ESM live bindings, #7363 bare URL boundary, #7502 zod alignment, #6482 gateway WebSocket compression, #7979 Gemini protocol, #7787 macOS Paste and Match Style | Cosmetic or platform items only; the gateway stream stays uncompressed | Each one edits files another package owns, needs new dependencies and an install, or has no value on the owner's routes; the reason per row is in the notes | `build\notes\B27.md` lines 18 to 27 |

Checks that never ran, or are known red, on this fork:

| Check | State | Why | What to do |
|---|---|---|---|
| Snapshot corpus (`pnpm run test:snapshot`) and the re-records the batches asked for | Never green; no re-record made | The suite cannot run on the fork: the rename damaged scenario names (`snapshots\acp\hancortexake` should be `handshake`) and replays stop with `unknown prompt variable "{{cwd}}"` (`build\reports\INT-w1-a2.md` line 64, `INT-w1-a3.md` line 59) | Repair the corpus, then re-record what the batches asked for: requests B03 item 5, B07 item 1, B18, B22 item 4, B26, and the B04, B11 and B19 re-records named in `build\reports\INT-w34-a1.md` line 75. TEST-PLAN.md 2.1 |
| #7591 composer flicker check on the rig | Never run | Live testing stopped before it | Steps in `build\requests\B23.md` item 17; run it before porting the deferred half |
| `pnpm run verify-no-unknown-casts` | Known red | It needs a `website\` tree the fork does not have; `scripts\no-unknown-casts.baseline.json` also carries stale rows (`build\requests\B06.md` R15) | Restore or exclude `website\`, then prune the baseline |
| `scripts\ci-workflow.spec.ts` | Known red, 40 of 45 | The fork has no `.github` folder (plan rule 3.1 forbids copying upstream workflows) | Add the company CI workflows or retire the spec |
| B06 sandbox on Linux and macOS | Never run | This machine is Windows | `build\requests\B06.md` items R21 and R35; steps and pass bars in TEST-PLAN.md 2.2 (S6, S7) |
| Security checks that need two users, a Landlock-only host, a junction or planted programs | Never run | One Windows user account, no live tests | TEST-PLAN.md 2.2 (S1 to S4, S8 to S10) |
| The real-kit suite with git-lfs (S5) | **Ran here, green, none skipped** (Windows only) | git-lfs 3.4.1 is installed on this machine; the kit suite is part of `test:suites` and its git-lfs case ran in the build check and again at the document check | Repeat it on the team's machine: TEST-PLAN.md 2.2 (S5) |
| Security checks of review round 3 that need a started Cortex: a kit named by a project `.env`, the turn change summary in a repository with a filter or monitor program, an interpreter, kit or PATH entry inside an extra writable folder | Never run | Written after live testing stopped; the fixes are covered by unit tests only | TEST-PLAN.md 2.2 (S11 to S13) |

## (c) Unit and build state at the stop

The build check of the final tree is `cortex-next\build\reports\INT-handoff-a2.md` (2026-11-15, 17:14 to 17:35). Result: **green**. It ran after the last fix of the hand-off pass; no source file changed after it. The pass before it, `INT-handoff-a1.md` (16:25 to 17:15), was not green: its four failures were fixed and are the reason for the second attempt. The last full pass before the hand-off rounds is `INT-w9d-a1.md` (11:37, green); its numbers are in the right-hand column for comparison.

| Check | Final tree (`INT-handoff-a2`, 17:35) | Before the hand-off rounds (`INT-w9d-a1`, 11:37) |
|---|---|---|
| Builds (`build:lib:host`, `build:lib:client`, `build:web`, `build:integrations --skip-install`) | all exit 0, 0 type errors; `integrations\aidlc\lib` is current (17:17) | all exit 0 |
| All 15 generator `--check` gates, plus `verify-plugin-record-callers`, `verify-default-product-isolation`, `constraints`, `verify-package-readme-model-experience`, `verify-type-equiv`, `verify-persistence-changes` | exit 0 | exit 0 |
| `npm run typecheck` in `integrations\aidlc`, `progress-board`, `memos-brain` | exit 0 | exit 0 |
| aidlc unit suites (`test:suites`) | 1,754 tests: 1,751 pass, 0 fail, 3 skipped (one file-link case that needs the symlink right, the Python to Go recipe case because Go is not installed, the opt-in 50,000-file listing test) | 1,494 tests: 1,491 pass, 3 skipped |
| aidlc client tests (`test:client`) | 196 of 196 | 185 of 185 |
| progress-board, memos-brain, memos | 17 of 17, 15 of 15, 224 pass and 3 skipped | the same |
| vitest: `packages\client\ui-chat`, `ui-user-questions` (attempt 2); with `ui-plugin-manager`, `packages\bundle\web-app`, `scripts\optional-bundles.spec.ts` (attempt 1) | 838 of 838; 1,114 of 1,114 | not listed separately |
| Rig unit tests (`aidlc-rig`, `node --test test/*.test.mjs`) | 305 of 305 in 23 files | 249 of 249 |
| Privacy grep gates over all added lines of the diff and the new files (388,609 lines): no outbound call, no analytics, no maker branding in UI text | clean; the only `fetch(` calls are same-origin or loopback | clean |
| Keyless pane e2e (`apps/web/tests/aidlc-pane.e2e.ts`, replay) | **not repeated** | 12 of 12 |
| The wide root vitest groups (`scripts/`, `apps/desktop`, sandbox, core) | **not repeated** | green except the known red list below |

Not repeated means: the last result is from 11:37, before three fix rounds changed the pane, the host and several core packages. Run both first (TEST-PLAN.md 2.1). The pane e2e compares goldens that the later pane edits may have moved.

Known red tests, all present before this work or caused by the machine, none new (the first three lines are the ones no package owns: see "Not sent to a builder", list A):

- 5 tests in `packages\test-support\client-runtime\tests\assembly-test-client.client.spec.ts` ("cannot import @cortex/memos-brain/client"), red since wave 1 and never diagnosed.
- `packages\boot\app-boot\tests\linked-resolution-matrix.spec.ts` does not run to the end on this machine (a 5 s per-case timeout; no assertion failure).
- `verify-md-links` exits 1 on links to folders the fork does not have.
- 3 tests that need symlink rights on Windows (EPERM: `present-open.host.spec`, the `fs-sandbox` `containment.spec`, `media-references.host.spec`), and 2 more of the same cause in `packages\boot\app-boot` and `packages\boot\plugin-manager`.
- 96 tests under `scripts/` that look for folders the fork does not have (`.github`, `.agents`, `website`) or carry fork-rename leftovers.
- 9 tests in `apps/desktop`, machine causes only (17 were red in the 11:37 pass; 8 were fixed in hand-off round 1, `build\notes\B02.md`):
  - `upload-with-credentials.spec.ts`, "Windows upload credentials" (8 tests: checks production and test credentials; rejects plaintext, blank and missing credentials; isolates the upload, upload-latest and upload-failure child). They need PowerShell 7 (`pwsh`), which this machine does not have (ENOENT).
  - `windows-cli-signals.spec.ts`, "delivers SIGINT before process exit". The console probe reports ready=1 signalled=1 completed=0 when the run is started from an agent shell (Ctrl+C is ignored by processes started from it; SIGBREAK passes). Its `beforeAll` also needs more than the 10 s default hook timeout here, because it compiles the probe with MSVC.
  - Both files are byte-identical to upstream apart from the rename. Run them from an interactive terminal with `pwsh` installed; they must be green there.

**What the build check does not cover.** It proves that the final tree builds, type-checks and passes the unit suites named above. It does not prove that a finding is closed, it ran no e2e, no browser, no parity probe and nothing with a model, and it used `--skip-install` (no fresh install was made). The packed desktop build is still the one from the 12:20 tree. On a new machine start with the install and the full build of TEST-PLAN.md 1.4 and the checks of 2.1.

Parity harness (scripted, no model), last full run `cortex-next\build\reports\A09-p7.md` (11:39 to 12:30): all probes and all D.1 performance budgets at target except two, listed in (d).

## (d) Open findings and their state

First written from the tree at about 13:15; every item was checked again against the tree in hand-off fix round 2, and items 1, 3 and 18 again after the request round. **Fixed (not run live)** = the fix was read in the tree, with the file. **Open** = not in the tree, with the reason. The owner wants every item fixed before the code leaves, so what is still open below is open for a stated reason (an owner decision, a person's step, or a run that cannot happen here). Findings of the three hand-off review rounds are not repeated here: they are in `cortex-next\build\DEFECTS.md`, and the round 3 ones (114, their fixes unreviewed) are the first thing to read there. The small leftovers that were never sent to a builder are in "The hand-off pass", list B, near the top of this document.

### Product

1. **Approvals while the kit is down** (A11, `src/host/loop/actions.ts`; `requests\A10.md` item 44). Fixed in the request round (not run live): `approve` answers 409 `kit-down` with "The AIDLC kit is not working, so approvals are off until it is back. Retry the kit first." before the token is checked, for an approval the kit records (design, checkpoint, a question of a run), when the session body says the kit is down (`kitDown`, `KIT_DOWN_REFUSAL`). The card and its token stay, so the same card takes the click when the kit is back. The 502 `kit` answer stays for a kit that fails only at the click. By intent a campaign's own design approval and the evidence waiver are not refused: they make no kit call. Test: L4, click Approve from a second window while the kit path is broken; TEST-PLAN.md 3.4.
2. **A non-git sandbox escalation in an unattended run waits with no time limit** (A11; `requests\A10.md` item 48, pass 3 P3R4-3). Open: needs an owner decision (how long, and what the run does then). The pane says "Needs you" and the stall rule does not count the wait (`src/host/loop/loop.ts`), but nothing bounds it. Git escalations are refused before any card.
3. **Cold session row after a restart** (A20, `src/client/chrome.tsx`; `requests\A10.md` item 45). Fixed in the request round (not run live): `runStateOf` reads a row with no live agent whose stored state is running or held as paused (paused dot, "AIDLC run paused") until the session is opened; a live row keeps its own state. The host half was already in (`src/host/projections.ts` `aidlcRun`). Unit test: `test/client/body.spec.tsx`. Test: L3, the row dot before the session is opened.
4. **Campaign approval card and changed terms.** Fixed (not run live): the open approval card is retired when the campaign terms change before the approval (`src/host/campaign/host.ts` `registerCampaignTerms`, `src/host/loop/campaign-link.ts`, the `fingerprint` in `src/host/loop/loop.ts`). What stays as designed is in `cortex\docs\cortex-aidlc.md`, "A campaign's terms changed before you approve".
5. **Done card of a waived campaign.** Fixed (not run live): the title starts "Translation accepted as it is." (never "Translation verified."; "Refactor accepted as it is." for a refactor) and the detail starts "You accepted it although its last check did not pass; the evidence report says which." (`src/pane/model/copy.ts` `doneTranslation`, line 1034, and `DONE_WAIVED`; `src/host/campaign/host.ts`).
6. **A Python error in one L5 equivalence run** (`UnicodeEncodeError`, cp1252 output on Windows, unit `json11::parse_json`). Fixed by reading (not run live): every Python that Cortex starts now runs with `PYTHONUTF8=1` and `PYTHONIOENCODING=utf-8` (`src/campaign/harness.ts` `HARNESS_BASE_ENV`, `src/kit/env.ts`, `src/kit/spawn.ts`). The original failure was never traced to its line, so watch `reports\L5-*.md` for it in the first L5 run.
7. **Console error burst in L5** (`SlotAssemblyError`, "unknown session") when client plugins were reloaded by a rebuild. Open: probably caused by the rebuild under the run, not confirmed. The rig now ends such a run as NOTRUN. A burst in a run with no rebuild is a product finding.
8. **One root step stayed open 17 minutes with no record** (L3 on 11-14; `requests\A11.md` item 32). Fixed (not run live): a model step now has a time limit and ends the turn with `MODEL_STEP_TIMEOUT` after `modelStepTimeoutMs` (`cortex\packages\core\agent-loop\src\step-budget.ts`, `agent.ts`). TEST-PLAN.md section 5, list H.
9. **An inherited campaign worker of a fork.** Fixed (not run live): it ends as "moved", not "failed" (`src/host/campaign/host.ts` line 888, `src/host/agents/team.ts` line 284).
10. Accepted limits, severity 3, left as they are: pass 3 P3R4-7 (a task from another session can be taken as this session's own in a narrow window); pass 5 R4-11 c and d. Each needs its line in the release note (exit bar item 7).

### Parity with the mockup

11. **Burst coalescing** (A09-p7 failure 2): one frame in about 1,440 held two commits. Fixed (not run again): `src/pane/motion/gate.ts`. Open step: run `parity\burst.cjs` on both targets.
12. **Map label overlap while nodes move** (A09-p7 failure 1). Fixed (not run again): `src/pane/components/full/MapNode.tsx` and `parity\trunc.cjs`. Open step: the full 280-render run.
13. **Agent labels 44 px lower in full-screen pairs.** Fixed (not shot again): `src/pane/model/model.ts` and `src/pane/components/shell/Pane.tsx`. Open step: L11 takes the pairs again.
14. **The visually hidden headings of the docked column.** Fixed: `cortex-next\parity\DEVIATIONS.md` row 110 (and the rows the hand-off rounds added after it).
15. **Human sign-off: 0 of 136 picture pairs signed.** Open: a person's step (MASTER-PLAN C.2, F.5 item 3), after a new L11 run on the final tree.

### Rig and packaging

16. **L11 tab chip probe.** Fixed (not run live): `aidlc-rig\lib\probes.mjs` `dockChipFn` (starts at line 350); covered by the rig tests (305 of 305 in 23 files on the final tree).
17. **L2 baseline ends early**: the rig read a running turn as idle. The script side was reworked (`aidlc-rig\scenarios\L02-long-run.mjs`); open: whether the page really showed no control can only be seen in the next L2 run.
18. **L6, three leaf units parked early** in the one midday run that got that far. Open: the build was mid-edit, so it was not judged. Watch for it in the first clean L6 run. Review 3 found causes that fit it (`defects\handoff-3-r2.md` N1: on Windows the carried tests of a JavaScript to TypeScript campaign could not run in the sandbox). Round 3 read N1 as fixed, with two follow-ups (`defects\handoff-3-r3.md` R3-4, the stop card named a Node flag that Node 22 refuses, and R3-5, the test summary parser knew five runners only). Both are fixed in round 3 by their builders' notes (not re-read by a reviewer, not run live): `src/host/campaign/failures.ts` `SUITE_SANDBOX_TEXT` names `node --experimental-test-isolation=none --test` (checked on Node 22.22), and `parseTestCounts` also reads Mocha, the node spec reporter, tape, AVA and Jasmine (`build\notes\A13.md` and `A07.md`, `h3-r1`).
19. **Packed build is out of date**: built from the 12:20 tree. Open: rebuild before L19 (TEST-PLAN.md 3.2, L19).
20. **Release note markers still PENDING** in `cortex-next\release\RELEASE-NOTES-0.2.0-rc.2.cortex.4.md`: L19, L13, the Linux and macOS sandbox checks, the live-verified labels for the translation pairs, and the results of the team's runs. Open by design: each waits for a run only the team can make.

### Security checks that never ran

20a. **None of the security checks that need another machine, a second user or a started Cortex has run** (the one that needs only git-lfs, S5, did run here and is green) (hand-off review 4, `defects\handoff-4-r2.md` R2-5 and `handoff-4-r3.md` R3-8). Open: TEST-PLAN.md section 2.2 lists them with steps and pass bars, S1 to S16 (S14 to S16 were added from `requests\A02.md` items 33 and 36: a hard-linked kit file, a workspace opened through a junction, a `subst` drive or `/tmp`, a reviews folder outside the workspace): `requests\A02.md` item 29 a to d (two POSIX users and `safe.directory`; a Landlock-only sandbox with an extra writable folder; a junction at `aidlc\prompt`; planted `python.exe` and `git.exe` in `node_modules\.bin`), the real-kit suite with git-lfs installed (S5, none skipped: green on this machine, to be repeated on the team's), `requests\B06.md` R21 and R35 (native bwrap, Seatbelt and Landlock runs, `repositoryRoot` included), and one check each for the security findings R2-1 to R2-3 of round 2 (task commit with an extra writable folder; a project interpreter as the Python setting; the workspace listing in a repository with `core.virtualFilesystem`), and S11 to S13, one check each for the security findings R3-1 to R3-3 of round 3 (S11: `AIDLC_KIT` in a project `.env` is ignored; S12: the turn change summary starts no filter or monitor program of the repository; S13: an interpreter, a kit or a PATH entry inside an extra writable folder is refused). R3-1 and R3-2 are the only severity 1 findings of round 3; their fixes are in the tree (`src/host/runtime.ts` `trustedKitEnv`; `cortex\packages\deliverables\workspace-changes\src\git.ts` `repositoryFilterPrograms`) and are proven by unit tests only. The exit bar items 5 and 6 cannot be signed without them. The requests to the kit's maintainers (`requests\A02.md` items 6, 12, 23, 27) are listed there too; they are not Cortex code.

### Owner decisions waiting

21. Stall thresholds of the loop (`requests\A11.md` items 30 and 39). The numbers in the tree are the builder's; nobody has accepted them.
22. Whether parked units count in the G-VAL total (`requests\A13.md` item 57). Today a 6-unit campaign with one parked unit can only finish through "Accept the evidence".
23. The bound for item 2 above.

### Adversarial round 4, summary

Round 4 files: `cortex-next\build\defects\pass-1-r4.md` to `pass-8-r4.md` (there is no pass 6 file for round 4). Every severity 1 and 2 finding has a fix in the tree: role schemas, the G-VAL waiver writer, the stale campaign after stop, kit git confinement, Cargo.toml and go.mod scaffolds, link-following writes, the pane claiming Done for an unfinished campaign. What is left of round 4 is items 2 and 10 above (4, 5 and 9 are fixed since). The per-finding index is `cortex-next\build\DEFECTS.md`. There was no adversarial round 5. None of the round 4 fixes has been seen in a live run.

## (e) DeepSeek spend

About 12.6 US dollars were spent on the test key on this machine, across the four runs of 2026-11-14 and 2026-11-15, all on DeepSeek V4.1 Flash 1017 through the test model gateway.

The stop note (`cortex-next\build\HANDOFF-2026-11-15-stop.md`) records about 8.73 dollars left on the account at that moment. The owner ended live testing on this machine regardless. The balance was not checked again for this document.

## Where to look next

| Need | File |
|---|---|
| The front page: what this is, how to move it, how to build it, who decides what | `cortex-next\build\handoff\HANDOFF.md` |
| How to run each scenario | `cortex-next\build\handoff\TEST-PLAN.md`, `aidlc-rig\RIG.md` |
| The 25 loop checks by hand that no scenario drives | `cortex-next\release\LIVE-CHECKS-LOOP.md` (none run live); TEST-PLAN.md 3.4 |
| The build check of the final tree | `cortex-next\build\reports\INT-handoff-a2.md` (and `-a1.md`) |
| The exit bar as it stands | `cortex-next\build\REPORT.md` |
| Every run and verdict | `cortex-next\build\resume\STATUS-DATA-1115.json` |
| Fix lists that fed today's rounds | `cortex-next\build\resume\OPEN-FIXES-1115b.md`, `OPEN-FIXES-1115c.md` |
| Per-package history | `cortex-next\build\notes\<package>.md` |
| Requests between packages | `cortex-next\build\requests\<package>.md` |
| Every review finding and its state | `cortex-next\build\DEFECTS.md`, `cortex-next\build\defects\` |
| How the day went | `cortex-next\build\HANDOFF-2026-11-15-stop.md` |

## Added after the hand-off check: resizable full-screen panels (2026-11-16, owner request)
- **What it does:** in the wide full-screen pane, every panel can be resized by drag or keyboard:
  - the plan column (left edge) and the details column (the edge to the left of the right column);
  - the mini chat (the edge above it).
- **Sizes:** each one is clamped, remembered per browser (localStorage key `aidlc-panel-sizes`), and reset by a double-click or Enter.
- **Layouts:** the drawer layout keeps only the details and chat handles; the stacked layout has none.
- **Code:** `src/pane/components/shell/{split.ts,Splitter.tsx,FullShell.tsx}`, `src/pane/motion/fit.ts`, `src/pane/styles/full.ts`; DEVIATIONS row 133; notes `build/notes/A08a.md` rounds 46-47.
- **Proof:** an Opus builder made it and an Opus reviewer approved it in round 2.
  - tsc clean; pane-shell 296/296, pane-full 106/106, pane-chat 133/133.
  - Checked by hand in a browser on the running app: all three handles, a real mouse drag, the arrow keys, sizes kept across a reload, and no horizontal scroll.
