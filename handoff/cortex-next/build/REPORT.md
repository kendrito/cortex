# Cortex next: build report at the hand-off (2026-11-15)

This file is a pointer and a checklist, not the sign-off. The work was handed over before the exit bar was met; the company team completes this file at sign-off (`handoff\TEST-PLAN.md` section 7).

## Where everything is

| Read | For |
|---|---|
| `cortex-next\build\handoff\HANDOFF.md` | the front page: what this is, the architecture, how to move and build it, risks, who decides what |
| `cortex-next\build\handoff\STATUS.md` | what ran, what failed and why, what is fixed, what is open |
| `cortex-next\build\handoff\TEST-PLAN.md` | how to test all of it, scenario by scenario, and the sign-off checklist |
| `cortex-next\build\DEFECTS.md` | every review finding and its state |
| `cortex-next\build\reports\INT-handoff-a2.md` | build and unit results of the final tree |
| `cortex-next\release\RELEASE-NOTES-0.2.0-rc.2.cortex.4.md` | the draft release note (its PENDING markers wait for live runs) |

## What was built

Every package of MASTER-PLAN E.2 and every batch of BACKPORT-PLAN is in the working tree `<work>\cortex` (branch `main`, uncommitted, on commit `3eda0d9cd5`): the upstream backport (B01 to B27, D06, M01) and first-class AIDLC (A01 to A25: contract, vendored kit, snapshot, detection, campaign engine, host core, run loop, agent tree, campaign host, client, pane, mini chat, desktop packaging, rig). Planned backport units that are not in the tree are listed in `handoff\STATUS.md` (b).

## What was measured

- Final tree, no model (`reports\INT-handoff-a2.md`, 17:35): all builds exit 0, 0 type errors, all 15 generator gates pass, AIDLC suites 1,751 of 1,754 pass with 3 skipped and 0 failed, AIDLC client 196 of 196, rig tests 305 of 305, privacy grep gates clean.
- Live, on DeepSeek V4.1 Flash 1017: 12 of 19 scenarios ran, 0 accepted passes (`handoff\STATUS.md` (a)). About 12.6 US dollars of model use.
- Parity on the scripted harness, last full run 11:39 to 12:30 (`reports\A09-p7.md`): every probe and every D.1 budget at target except two (burst coalescing, map label overlap while moving). Both have fixes that were not run again.
- Review by reading after live testing stopped: eight lenses, three rounds, 164 + 122 + 114 findings, all sent to their owners. The fixes of round 3 are unreviewed.

## Exit bar (MASTER-PLAN F.5), as it stands at the hand-off

"Not yet run" means: it needs a live run, a person, or another machine, and none has happened. Nothing below is signed.

| # | Item | State at the hand-off | Evidence, or what is missing |
|---|---|---|---|
| 1 | All named unit, component and e2e tests green; typecheck clean for host and client; full build green | **Partly.** Builds, type checks and the AIDLC, integration and rig suites are green on the final tree. Not repeated on the final tree: the wide root vitest groups and the keyless pane e2e (last green 11:37, before three fix rounds). Red or unfinished with no owner: 5 tests of `assembly-test-client.client.spec.ts`, `linked-resolution-matrix.spec.ts`, `verify-md-links`. Known red for machine or fork reasons: symlink tests, 96 tests under `scripts/`, 9 `apps\desktop` tests, the snapshot corpus | `reports\INT-handoff-a2.md`; `handoff\STATUS.md` (c) |
| 2 | L1 to L19 passed, and re-run once after the last code change; L5 in the form owner decision 1 selects | **Not yet run on the final tree. No scenario has an accepted pass.** 12 ran and failed at least once (L7 passed in the runner and was failed by the judge); L13 to L19 never ran (L13 could not start twice: lanes busy, then disk full; one start of L14 failed before any check). Two re-runs of L1 and L3 were cut off by the stop and never judged. L5 reached 12 of 14 units verified in a run that was spoilt by a rebuild; its label stays "C++ to Rust full loop not live-verified" | `handoff\STATUS.md` (a) |
| 3 | Probes at target in the harness and in the app; every picture pair signed off | **Not met.** Harness: two misses in the last run, fixes not re-run. In the app (L11): 1,134 of 1,142 checks ok, 7 failed on one rig defect (fixed, not re-run). Signed pairs: 0 of 136. The pane changed after those pictures | `reports\A09-p7.md`, `reports\L11-aw1.md` |
| 4 | Budgets of section D met and recorded with numbers | **Partly.** D.1 pane budgets were at target on the scripted harness at 12:30, apart from the two misses of item 3. D.2 host budgets (cache share, kit calls, log growth, zero root tokens while blocked) need L2: **not yet run** to that point | `reports\A09-p7.md` |
| 5 | All eight adversarial passes closed with zero open severity 1 and 2 findings | **Not met on paper.** Adversarial round 4: every severity 1 and 2 finding has a fix in the tree. Hand-off review round 3: 2 findings of severity 1 and 34 of severity 2 have fixes in the tree that no reviewer has read; all eight reviews ended "not passed" | `DEFECTS.md` |
| 6 | Privacy gates pass over the final diff; no new outbound request in Cortex code; no campaign build tool before the design approval | **Gates: pass** (388,609 added lines, no hit). In the browser, every live run contacted only `127.0.0.1`. "No build tool before the approval" is covered by unit tests and one live observation (L5); the security checks S1 to S16 are **not yet run**, except S5 (the real-kit suite with git-lfs: green on Windows, none skipped) | `reports\INT-handoff-a2.md` step 7; `handoff\TEST-PLAN.md` 2.2 |
| 6a | Claims proven by tests only, each named with its reason | Listed below. To be copied into the release note at sign-off | this file |
| 7 | End state: nothing committed, nothing pushed, no stray processes, rig stopped; release note draft, doc updates, six headline picture pairs, this report | **Met for the tree and the documents**: nothing is committed or pushed, the rig is off, the draft release note and the docs exist. **Not met**: the six headline picture pairs must be taken again on the final tree; severity 3 findings are not yet accepted in writing | `handoff\HANDOFF.md` section 5 |

## Claims proven by tests only (F.5 item 6a)

| Claim | Why it is not proven live |
|---|---|
| The stop guard's `held` state | It cannot be forced on demand with a live model; unit tests and the scripted in-app state cover it |
| A session written by this build opens in the previous build | One shared checkout with no commits, so no previous build stood beside it; covered by the records spec and by L18, which has not run |
| The Python to Go adapter and the in-place refactor adapter | No live run in this build; Go is not installed on the first machine, so even the Go naming rules rest on text tests |
| C++ to Rust beyond 12 of 14 units | The one long L5 run was spoilt by a rebuild; the finish card, JUnit acceptance and the live-verified label were never reached |
| JavaScript to TypeScript beyond the design approval | L6 never got further on a clean tree |
| Index tiers 1 and 3 (clangd, ctags) | Neither tool is on the first machine; fake-server and recorded-output tests |
| Every fix made after live testing stopped (three review rounds, the request round, the build-check fixes) | No model credit on the first machine; unit tests on fakes only |
| The Linux and macOS sandbox of batch B06, and every security check that needs a second user or a started Cortex | The first machine is Windows with one user account, and live testing had stopped |

## Open severity 3 items

`handoff\STATUS.md` (d) item 10 and "The hand-off pass" (list B and "Sent, done in part"); the severity 3 findings of review round 3 in `DEFECTS.md` (78, fixes unreviewed). None is accepted in writing yet.

## How to commit it

`handoff\HANDOFF.md` section 5: a branch `cortex-next-handoff` from the working tree, then a bundle. The owner decides when and where it is pushed; the release step (version bump, tag) is in the release note and `cortex\docs\cortex-releases.md`.
