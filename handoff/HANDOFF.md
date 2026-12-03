# Cortex next: hand-off front page (2026-11-15)

For the company team that takes this work over. Read this page first. It says what the work is, where it stands, how to move it, how to build it, what to read next and who decides what.

`<work>` is the folder that holds `cortex\` (the product checkout), `aidlc-rig\` (the test rig), `cortex-next\` (plans, design, parity harness, build notes, release note) and `aidlc\` (the kit's own repository). Paths below are relative to `<work>` unless they start with `src/`, which means inside `cortex\integrations\aidlc\`.

## 1. Where it stands, in six lines

1. **The code is written and builds.** Every package of the plan is in the working tree. The whole tree builds, type-checks and passes its unit suites on the final state (`cortex-next\build\reports\INT-handoff-a2.md`, 17:35).
2. **Nothing has passed live.** Of the 19 live scenarios, 12 ran, 0 ended with an accepted pass and 7 never ran. Two re-runs (L1, L3) were cut off by the stop and never judged. Live testing stopped on the first machine (no model credit there); all of it now happens at the company.
3. **After the stop the code was reviewed and fixed by reading.** Eight reviews, three rounds, about 400 findings, each sent to its owner and fixed. The fixes of the last round were not read by a reviewer, and no round came back clean (164, 122, then 114 new findings). Expect more findings of the same kind.
4. **No fix made after the stop has met the real model.** Each is proven by reading and unit tests at most.
5. **Nothing is committed or pushed.** Everything is uncommitted changes on top of commit `3eda0d9cd5` on branch `main`. Section 5 gives the commands to make a branch or a bundle.
6. **The exit bar is not met.** `cortex-next\build\REPORT.md` marks each item; every live item reads "not yet run".

## 2. What Cortex next is

Cortex is a privacy-first agent harness: a fork of DeepSeek Harness on the Cordis plugin framework (upstream packages `@deepseek-ai/dsh-*` are `@cortex/*` here). The last release is `0.2.0-rc.2.cortex.3`. "Cortex next" is the work towards `0.2.0-rc.2.cortex.4`. It has two halves:

- **An upstream backport.** 184 selected upstream changes in 26 batches (B01 to B26), 14 optional ones (B27), and the docs that go with them (D06). Tool calls stop failing on small quirks, long runs keep their prompt cache, a failed provider call can be continued, long sessions stay fast, goals survive a restart. Telemetry, accounts, hosted services and anything that weakens privacy stay out. Plan: `cortex-next\upstream\BACKPORT-PLAN.md`.
- **AIDLC as a first-class part of Cortex** (packages A01 to A25). AIDLC is a lifecycle kit: requirements, design, a plan of tasks, eight gates per task, reviews and approvals. Cortex now ships the kit, starts it by itself when a request needs a plan, drives the session through the phases, stops only where a person is needed, and shows all of it in a live pane on the right (docked, and full screen with an agent map and a small chat). A request such as "port this C++ to Rust" is detected as a **translation campaign**: read-only inventory, a design the person approves, then unit-by-unit translation with evidence. Plan: `cortex-next\MASTER-PLAN.md`. Product doc: `cortex\docs\cortex-aidlc.md`.

The pane must look and act exactly like the final mockup, `cortex-next\design\final\mockup.html` (rules in `cortex-next\design\FINAL-DESIGN.md`). Intended differences are only the rows of `cortex-next\parity\DEVIATIONS.md`.

The live tests run on a small, cheap model on purpose (DeepSeek V4.1 Flash 1017 through the test model gateway). Cortex has to steer and recover that model. A model mistake that Cortex did not prevent or recover from counts as a product bug.

## 3. Architecture in brief

All AIDLC code is one integration, `cortex\integrations\aidlc` (a stand-alone npm project that the web bundle links and always loads), plus one small package the plugin-record rule requires, `cortex\packages\experimental\aidlc-records` (the five record types and the service that appends them). It is switched on in `cortex\packages\bundle\web-app\cordis.patch.yml` (rows `aidlc-records` and `aidlc`). MASTER-PLAN section A is the full description; A.1 has the picture.

```
workspace files (aidlc/**, docs/**, .cortex/aidlc/**)        vendored kit (Python, read-only)
        | file watch (debounced)                                    ^ one call at a time
        v                                                           |
  host plugin  ------------------------------------------------------
   snapshot builder        run loop (goals)        campaign engine
        | durable facts only: plugin records plugin:aidlc/* (ignorable, small)
        v
  projections: aidlc (on/off, run, detect, team, rev)   agentActivity
        | control stream, one frame per committed event
        v
  client: projections + GET /api/aidlc/snapshot?since=rev  ->  derive() pure model  ->  React pane
```

Two channels, on purpose. Durable facts (activation, run state, agent tags, detection, a "something changed" tick) go into the session log as ignorable plugin records, so an older build can still open the session. File-derived data (plan, tasks, gates, health, campaign body) never enters the log: the host rebuilds it from the workspace and the pane fetches it when the revision moves. Nothing polls.

| Part | Folder (under `cortex\integrations\aidlc\`) | What it does | Package |
|---|---|---|---|
| Contract | `src/contract/` | The types and validators shared by host, client and pane: snapshot, pane input, campaign, records. Frozen early; change it with care | A01 |
| Kit | `kit/` (the vendored kit 0.2.0, byte-identical, listed in `kit/VENDORED.json`), `src/kit/` | Finds the kit and Python, runs kit commands one at a time with a hardened git environment, refuses unsafe repositories and paths | A02 |
| Snapshot | `src/snapshot/` | Parsers for the workspace files and the builder of the snapshot body; neutral wording for kit messages | A05 |
| Detection | `src/detect/` | Scores a request and the workspace: start AIDLC or not, campaign or not; one small model call only when the score is borderline | A06 |
| Campaign engine (pure) | `src/campaign/`, `vendor/tree-sitter/` | Indexer, plan, ledger, evidence, harness recipes, and the three language adapters (`adapters/cpp-rust.ts`, `js-ts.ts`, `py-go.ts`) | A07 |
| **Host core** | `src/host/*.ts`, entry `src/host.ts` | The Cordis plugin. `index.ts` (wiring), `runtime.ts` (per-session state, kit state, routes), `hub.ts`, `watcher.ts`, `scheduler.ts` (gate checks), `projections.ts`, `publish.ts`, `guards.ts` and `patch.ts` (every shell, file and patch call of an agent is judged here), `guide.ts` (what the model is told), `tools.ts`, `commands.ts`, `config.ts` and `settings.ts` (per-repo settings), `persist.ts`, `routes-read.ts` | A10 |
| **Run loop** | `src/host/loop/` | Drives the session through the phases with goals. `loop.ts` (the driver: gates, waits, stalls, restarts), `actions.ts` (the pane's buttons: approve, request changes, resume), `cards.ts` (Now cards and the texts the model reads), `state.ts` (the state reminder), `guards.ts` (stop guard, review key), `detect.ts` (auto-start, a person's off), `wire.ts`, `ports.ts`, `campaign-link.ts` (the one seam to the campaign host) | A11 |
| **Agent tree** | `src/host/agents/` | Roles and write scopes (`roles.ts`, `scope.ts`), the team and its seats (`team.ts`), the task tools the model calls (`tools.ts`, `tasks.ts`), commits made by Cortex for an agent (`git.ts`), steering (`steer.ts`) | A12 |
| **Campaign host** | `src/host/campaign/` | Binds the engine to a session. `host.ts` (start, stop, restart, approvals), `engine.ts` (the unit loop: capture, translate, compile, equivalence, review, integrate), `now.ts` (campaign cards), `tools.ts`, `spawn.ts` (confined builds and tests), `toolchain.ts`, `integrity.ts`, `failures.ts`, `goal.ts` | A13 |
| **Client** | `src/client/` | The browser side inside Cortex. `index.ts` (registers the pane tab), `feed.ts` (the snapshot fetch), `chrome.tsx` (tab chip, session row dot), `actions.ts`, `source.ts`, `Body.tsx` | A20 |
| **Pane** | `src/pane/` | The UI. `model/` is pure: `derive()` turns contract data into view data, with all copy in `model/copy.ts` (A03). `components/shell/` (frame, Now card, layers, settings: A08a), `components/lanes/` (docked tree: A08b), `components/full/` (map, timeline, inspector: A08c), `components/campaign/` (A08d), `chat/` (mini chat: A21), `motion/`, `styles/` | A03, A08a to A08d, A21 |
| Dev harness | `src/pane/dev/`, `dev/`, `scripts/build-dev.mjs` | The pane on scripted data with no server and no model: the parity probes and the keyless scenarios L8, L10, L11 run on it | A04 |
| Tests | `test/<area>/` | One folder per area above; `scripts/build-test.mjs --run <area>` runs one | |

Outside the integration: desktop packaging (`cortex\apps\desktop\scripts\`, A22), the keyless pane e2e (`cortex\apps\web\tests\aidlc-pane.e2e.ts`, A23), the docs (`cortex\docs\cortex-aidlc.md`, `cortex-upstream-sync.md`, `cortex-releases.md`), and the backport, which touches most folders under `cortex\packages\`.

Rules that hold the structure together, worth knowing before the first edit:

- Host code imports the contract, never the pane. The pane model imports the contract, never the host. Words shown to people live in `src/pane/model/copy.ts`; the host reads them from there.
- Nothing that `src/host/loop/cards.ts` or `ports.ts` imports may reach a Node module: the pane's dev bundle includes them for the browser. This broke the build once in the last round.
- Only code under `cortex\packages\experimental\` may append plugin records (`scripts\verify-plugin-record-callers.ts`).
- A kit that is broken never blocks a session; a guard is never weakened to make a test pass.
- Cortex code makes no new outbound network call. The grep gates of the backport plan check it over the diff.

## 4. What changed since 0.2.0-rc.2.cortex.3

Base of the work: commit `3eda0d9cd5` ("Find the AIDLC kit automatically"), one commit after the tag `cortex-v0.2.0-rc.2.cortex.3`. It is also `origin/main`.

- **AIDLC rebuilt.** The old three-file integration (`src/core.ts`, `src/client.ts`, `src/view.ts`) is deleted and replaced by the layout of section 3: about 300 source files, 250 test files and the vendored kit (268 files). The composer chip is gone; the pane replaces it.
- **Backport.** Changes in almost every folder of `cortex\packages\` (444 changed files under `packages\client` alone). The planned units that are NOT in the tree are listed in `STATUS.md` (b).
- **Desktop app.** Packaging now carries the integrations and the kit (`cortex\apps\desktop\scripts\`). The packed build on the first machine is from the 12:20 tree: rebuild it.
- **Docs.** `cortex\docs\cortex-aidlc.md` (new), upgrade guide, sync notes.
- **Version.** `cortex\package.json` still says `0.2.0-rc.2.cortex.3`. The release step has not been run. Draft note: `cortex-next\release\RELEASE-NOTES-0.2.0-rc.2.cortex.4.md` (its PENDING markers wait for the team's runs).
- **`apply_patch` stays off** until scenario L13 passes all four cases.

Size of the change, from `git status` on the final tree: 1,949 lines in `git status --short`; with every new file listed, 2,837 files: 1,612 changed, 20 deleted, 1,205 new (about 19 MB of new files, the largest a 3.4 MB parser file).

| Folder (under `cortex\`) | Changed | New | Deleted |
|---|---|---|---|
| `integrations\aidlc` | 6 | 837 | 9 |
| `integrations\memos`, `memos-brain`, `progress-board` | 22 | 3 | 0 |
| `packages\client` | 444 | 96 | 8 |
| `packages\api`, `core`, `session`, `session-query`, `subagent`, `fs` | 298 | 63 | 1 |
| `packages\experimental` | 43 | 40 | 0 |
| the other 42 folders of `packages\` | 542 | 88 | 1 |
| `apps\cli`, `apps\desktop`, `apps\desktop-host`, `apps\web` | 78 | 34 | 0 |
| `docs` | 99 | 32 | 0 |
| `scripts` | 44 | 5 | 0 |
| `snapshots`, `python`, `vendor`, `benchmarks`, `patches` | 27 | 6 | 1 |
| `.agents` (a stray picture, leave it out) | 0 | 1 | 0 |
| root files (`package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, three `tsconfig` files, `README.md`, `SECURITY-AUDIT.md`, `THIRD_PARTY_NOTICES.md`) | 9 | 0 | 0 |

The exact list is the output of `git status --short` (or `git status --short -uall` for every file); it is not copied here because it changes with the first edit.

## 5. How to move the work

Nothing was committed in this effort, by rule. The person who moves it makes the first commit. Do it in a PowerShell window, on a machine where nothing else is editing the tree.

### 5.1 What travels, and what must not

| Folder | Git | Take it? |
|---|---|---|
| `cortex\` | repository, branch `main`, uncommitted work | Yes: as a branch or a bundle (5.2). Ignored files stay out by themselves: `node_modules`, every `lib\` and `dist\`, `.cache`, `apps\desktop\.env.windows` |
| `aidlc-rig\` | no repository | Yes, as a folder copy. Leave out `lanes\*\home`, `lanes\*\logs`, `logs\`, `locks\` (they name the first machine's folders and hold session logs and each lane's server log with its login link and token). `shots\` (71 MB) is the picture evidence the reports cite: take it if you want the history; `reports\` and `lanes\*\reports` are the rig's own run reports (one of them, `lanes\2\reports\L14-lane2-2026-11-15T00-19-35.md`, quotes the login link of a throwaway lane server that no longer exists: leave that file out or blank the link) |
| `cortex-next\` | no repository | Yes, as a folder copy (223 MB, of which 124 MB are parity pictures). The rig needs `cortex-next\parity\` beside it. Leave out `build\scratch`, `build\tmp`. `build\reports\A22-r6-r2-package.log` prints the login links of two throwaway smoke servers that no longer exist (lines "cortex web: http://127.0.0.1:..."): blank them if the log is passed on |
| `aidlc\` | the kit's own repository | Not needed to build or run: the kit is vendored inside `cortex\integrations\aidlc\kit` |
| `upstream\` | upstream clone | Not needed; only for reading the backport sources |
| **`cortex-local-home\`** | - | **Never.** It is the owner's real Cortex home: model route, credentials, memory |
| `cortex-local.*`, `start-cortex-local.ps1`, the `*.log` files in `<work>` | - | **Never.** The stdout log holds a login link with its token |

No API key is written anywhere in `cortex\`, `aidlc-rig\` or `cortex-next\` by this work (the rig reads the key from an environment variable; a pattern search of the three folders at the document check found none). Do not add one. The only token-like values are the dead login links of throwaway servers in the two files named in the table.

### 5.2 Make a branch and a bundle from the tree

```powershell
cd <work>\cortex
$env:PATH = "$PWD\node_modules\.bin;$env:PATH"      # the repository's commit hooks call pnpm

git status --short | Measure-Object -Line            # expect 1,949 lines
git switch -c cortex-next-handoff                    # a new branch at 3eda0d9cd5; the working tree is kept as it is
git add -A                                           # changed, deleted and new files; ignored files stay out
git reset -q -- .agents                              # one stray picture from October, not part of this work

# Look before you commit. This must print exactly two lines,
# apps/desktop/.env.macos.example and apps/desktop/.env.windows.example:
git diff --cached --name-only | Select-String -Pattern '(^|/)\.env($|\.)|\.key$|\.pem$|\.pfx$|cortex-local-home|credentials\.ya?ml$'

git diff --cached --stat | Select-Object -Last 1     # about 2,836 files

git -c user.name="<name>" -c user.email="<email>" commit -m "Cortex next: upstream backport B01 to B27 and first-class AIDLC (hand-off 2026-11-15, not live-verified)"
```

No git identity is set on the first machine, so pass one as shown (the history shows the one used so far: `git log -1 --format="%an <%ae>"`). The hooks in `.git\cortex-hooks` (`pre-commit`, `pre-push`) run; with 2,800 files the first one may take a while. If a hook fails, read what it says: do not skip it without the owner's word.

Then one of:

```powershell
# (a) A bundle that needs nothing on the other side (whole history):
git bundle create ..\cortex-next-handoff.bundle cortex-next-handoff
git bundle verify ..\cortex-next-handoff.bundle

# (b) A small bundle, for a team that already has commit 3eda0d9cd5 (it is origin/main):
git bundle create ..\cortex-next-handoff-thin.bundle 3eda0d9cd5..cortex-next-handoff
```

On the company machine:

```powershell
git clone <path>\cortex-next-handoff.bundle cortex            # for (a)
cd cortex; git switch cortex-next-handoff

# or, into an existing clone that has 3eda0d9cd5, for (a) or (b):
git fetch <path>\cortex-next-handoff-thin.bundle cortex-next-handoff:cortex-next-handoff
```

Pushing the branch to the company's own remote is the other way; it is the owner's call (section 8). Write the commit hash into the sign-off line of `TEST-PLAN.md` section 7: it is the identity of the tree under test.

A clone made this way is a **clean copy**: it has no `node_modules`, no build output and no Testy runtime folder. TEST-PLAN.md 1.1 and 1.4 say what that needs (a network install, the .NET 9 SDK for the full build on Windows).

## 6. How to build and run it

Needs: Node `^22.19.0` or 24 and newer, pnpm 11.7.0 through corepack, CPython 3.11 or newer for the kit, git. Full list with reasons: `TEST-PLAN.md` 1.1.

```powershell
cd <work>\cortex
corepack pnpm install                      # first time, needs the network
pnpm run build                             # native addon, host libs, client libs, web: about 10 minutes
pnpm run build:integrations                # memos, memos-brain, progress-board, aidlc, skills-manager
pnpm cortex web                            # serve it (docs\development.md: pnpm run start:web is the same launch)
```

- After an AIDLC source edit only: `cd integrations\aidlc; node scripts\build.mjs` (seconds), then restart the server. The server runs built output (`lib\`), never source.
- The pane on scripted data, no server, no model: `cd integrations\aidlc; node scripts\build-dev.mjs`, then the harness of `cortex-next\parity\README.md`.
- Configuration lives in `$CORTEX_HOME` (default `~\.cortex`): the profile's `cordis.patch.yml` holds the model route. Use a throwaway home for tests; the rig makes its own.
- Unit checks: `cd integrations\aidlc; npm test` and the list of `TEST-PLAN.md` 2.1. Compare with the numbers of the final tree in `STATUS.md` (c).
- Live scenarios: `cd <work>\aidlc-rig; node scenarios\run.mjs L7 --lane 1 --label "<who>" --evidence L7-c1`. Everything about lanes, the key and the order of work is in `TEST-PLAN.md` and `aidlc-rig\RIG.md`.
- Never build while a lane is live: it lost four runs on the first machine.
- Desktop: `cd apps\desktop; pnpm run package:win:x64:dir --unsigned` after creating `apps\desktop\.env.windows` (`TEST-PLAN.md`, L19).

## 7. Order to read the documents

| # | Document | Why |
|---|---|---|
| 1 | `cortex-next\build\handoff\HANDOFF.md` | this page |
| 2 | `cortex-next\build\handoff\STATUS.md` | what ran, what failed and why, what is fixed, what is open; start with "The hand-off pass" |
| 3 | `cortex-next\build\handoff\TEST-PLAN.md` | how to set up, the order of work, every scenario with what to look for, triage, the manual UI checklist, the exit bar |
| 4 | `cortex-next\build\REPORT.md` | the exit bar as it stands; the team completes it at sign-off |
| 5 | `cortex\docs\cortex-aidlc.md` | what the product promises, in user terms |
| 6 | `cortex-next\MASTER-PLAN.md` | the plan: A architecture, B campaigns, C parity, D budgets, E packages and who owns which file, F verification, G decisions |
| 7 | `cortex-next\design\FINAL-DESIGN.md`, `design\final\mockup.html` | the design the pane must match |
| 8 | `aidlc-rig\RIG.md` | the rig in full |
| 9 | `cortex-next\build\DEFECTS.md`, `build\defects\` | every review finding and its state |
| 10 | `cortex-next\build\notes\<package>.md`, `build\requests\<package>.md` | the history of one package, and what it asked of others; read when you touch that package |
| 11 | `cortex-next\upstream\BACKPORT-PLAN.md`, `cortex\docs\cortex-upstream-sync.md` | what was taken from upstream, and what never to take |
| 12 | `cortex-next\release\RELEASE-NOTES-0.2.0-rc.2.cortex.4.md`, `release\LIVE-CHECKS-LOOP.md` | the draft release note; 25 checks by hand |

History only, no need to read: `cortex-next\build\HANDOFF-2026-11-13-pause.md`, `-14-pause.md`, `-15-stop.md`, `build\resume\`.

## 8. Known risks and open items

The full lists are `STATUS.md` (a), (d) and "The hand-off pass". The ones that matter most:

1. **Unproven against the model.** The long unattended loop (L2), a campaign reaching its finish card (L5, L6) and steering while the root waits on subagents (L9) were never seen live. L2 never got past the design approval; the fix for that is the largest piece of code no live run has touched.
2. **The review did not converge.** Three rounds each found over a hundred new things. Round 3's fixes (2 of severity 1, both security: a project `.env` choosing the kit, and git filter programs run by the turn change summary; 34 of severity 2) are in the tree on their builders' word. Re-read them first (`DEFECTS.md`), then run the security checks S11 to S13.
3. **Campaign paths nobody has walked.** Most round 3 campaign findings sat on JavaScript to TypeScript units, Python to Go, refactor campaigns and a stop at the inventory. Go was not installed on the first machine at all.
4. **Security checks never run**: everything that needs Linux, macOS, a second user or a started Cortex (`TEST-PLAN.md` 2.2, S1 to S16; only S5, the real-kit suite with git-lfs, ran on the first machine). The Linux and macOS sandbox of batch B06 has never run.
5. **Parity is not signed.** 0 of 136 picture pairs are signed; the pane changed after the last pictures; two probe misses have unverified fixes.
6. **Tests nobody owns**: 5 red tests in `assembly-test-client.client.spec.ts` (never diagnosed), one matrix spec that never ran to the end, the snapshot corpus that cannot run on the fork, and the wide vitest groups and the pane e2e, last run before the hand-off fix rounds (`STATUS.md` (c)).
7. **Small leftovers never sent to a builder**: two duplicated helpers, two weak messages, one empty button row, one missing test (`STATUS.md`, list B). About an hour of work.
8. **A guard limit**: the waiver and scope rules judge file writes; a shell command that edits a task file in place is not seen by them (`STATUS.md`, "Sent, done in part").
9. **Known limit of approvals** (MASTER-PLAN, executive summary): an agent running as the person's own Windows user could, with effort, forge the app's sign-in cookie, because the sandbox confines writes, not reads. The easy routes are blocked and every approval leaves visible traces; closing it fully is a sandbox change outside this work.
10. **The packed desktop build is stale** and scenario L19 has never run.

## 9. Who decides what

| Decision | Who | Where it is written |
|---|---|---|
| The eight plan questions (compilers, kit licence notice, setup consent, backport gates, desktop in scope, parser grammars, campaign downloads, kit wording) and the per-repo settings layer with "Light" as the default | Owner, decided | `cortex-next\build\DECISIONS.md` items 1 to 10; MASTER-PLAN section G |
| The quality bar: no bugs, works and looks exactly like the mockup | Owner, decided | `DECISIONS.md` ("Owner bar") |
| Stall thresholds of the loop; whether parked units count in the validation total; how long an unattended run waits on a non-git sandbox escalation and what it does then | **Owner, open** | `STATUS.md` (d) items 21 to 23 |
| Whether L1 may end with "design approval by click" pending under the Light preset | **Owner, open** | `TEST-PLAN.md` L1; `build\requests\A23.md` item 9 |
| Accepting a severity 3 finding as it is (each needs a release-note line), and the guard limit of risk 8 | Owner | `DEFECTS.md`, exit bar item 7 |
| Committing, pushing, the version bump, the tag, the release | Owner | release note, "Release step (owner)"; `cortex\docs\cortex-releases.md` |
| Switching `apply_patch` on | The plan: only after L13 passes all four cases | `DECISIONS.md` item 4 |
| What a failed check means (product, model not handled, flake, script, environment), and its fix | The company team | `TEST-PLAN.md` section 4. A check hinted "model" that fails the same way twice is product work |
| Signing the 136 picture pairs and the exit bar | A named person on the company team | `aidlc-rig\signoff\L11.json`; `TEST-PLAN.md` section 7 |
| Changes to the kit itself | The kit's maintainers | `TEST-PLAN.md` 2.2, the table "For the kit's maintainers" |
| Restoring `.github`, `website` and the snapshot corpus on the fork | The company | `STATUS.md` (b), "Checks that never ran" |

Three rules the team should keep: never use a stronger model to get a pass; never weaken a test or a guard; never take the upstream changes listed as excluded in `cortex\docs\cortex-upstream-sync.md` (telemetry, accounts, the updater, hosted services).
