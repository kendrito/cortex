# Cortex AIDLC: live-test plan for the company team

Written 2026-11-15 at the hand-off. Audience: an engineer who has never seen this project. Read `HANDOFF.md` (same folder) first: it says what this is and how to get the tree.

**Brought up to date for the final tree** (after the three review and fix rounds, the request round and the build check `cortex-next\build\reports\INT-handoff-a2.md`, green at 17:35). Every "What to look for" line below names the code as it is in that tree. **No fix named in this document has been exercised live**: each is proven by reading and by unit tests at most, and the fixes of the last round were not read by a reviewer either (`STATUS.md`, "The hand-off pass").

**Where things stand.** All code is in one working tree (nothing committed). Live testing stopped on the first machine before any scenario reached a judged PASS on the final tree: every scenario that ran failed at least once, the faults were fixed in the code or in the test scripts, and most fixes were **never re-run live**. L13 to L19 never ran at all. Treat every scenario below as unproven. The column "What to look for" lists the exact places each one broke, so you know where to look first.

**How the tree reaches you.** Either as a copy of the whole `<work>` folder with its build output (`node_modules`, every `lib\` and `dist\` folder, and the git-ignored `cortex\packages\extensions\testy\runtime\win-x64`), or as a clean copy (tracked and new source files only). The note that came with the tree says which; when nothing says, treat it as a clean copy. A clean copy needs the install, the full build and every toolchain of 1.1, the .NET 9 SDK included. A folder copy still needs one full build before the first run (1.4), and its `logs\lane.json` files deleted (1.3).

`<work>` below is the folder that holds `cortex\` (the product), `aidlc-rig\` (the test rig), `cortex-next\` (plans, reports) and `aidlc\` (the kit source). On the first machine it was a folder named `work`; nothing in the rig or the product depends on where it sits.

Reference documents (read only when a step sends you there):

| Document | Use |
|---|---|
| `cortex-next\MASTER-PLAN.md` section F | what must be proven (F.2 scenario table, F.5 exit bar); section D holds the budgets |
| `aidlc-rig\RIG.md` | the rig in full detail: lanes, driver commands, every scenario rule |
| `cortex-next\build\resume\STATUS-DATA-1115.json` | every live attempt and its judge verdict (per test and per package) |
| `cortex-next\build\reports\L*-a*.md`, `aidlc-rig\shots\L*-aw1\` | the run reports and pictures of the attempts |
| `cortex-next\build\resume\OPEN-FIXES-1115b.md`, `OPEN-FIXES-1115c.md` | fix lists at the stop (most are applied; check the tree) |
| `cortex-next\design\final\mockup.html`, `cortex-next\design\FINAL-DESIGN.md` | the final design the pane must match |
| `cortex\docs\cortex-aidlc.md`, `cortex\docs\development.md` | product doc and build doc |
| `cortex-next\build\handoff\HANDOFF.md`, `STATUS.md` | the front page; the state of every scenario, package and open item |
| `cortex-next\release\LIVE-CHECKS-LOOP.md` | 25 checks by hand of the run loop that no scenario drives (section 3.4) |
| `cortex-next\build\DEFECTS.md`, `cortex-next\build\defects\` | every review finding and its state |
| `cortex-next\build\reports\INT-handoff-a2.md` | the build and unit results of the final tree (the numbers section 2.1 must reproduce) |

---

## 1. Environment

### 1.1 Machine

| Need | Value | Why |
|---|---|---|
| OS | Windows 11 x64 | the rig scripts are PowerShell; the sandbox rung tested is the Windows ACL one |
| RAM | 32 GB works for 2 lanes; plan about 5 GB free per extra live lane | each lane is a Cortex server, a headless Edge, child agents and (L5, L6) compilers |
| Page file | watch it | three lanes at once grew `pagefile.sys` to 26 GB here and filled the disk; run at most 2 lanes on 32 GB |
| Disk | 15 GB free or more, on the drive of the rig folder and on the drive of the workspaces folder (the temp folder by default) | the rig measures the two drives separately and refuses to start under 4 GB on either (`diskLow`, exit 4; the message names the drive); one lost run here was a disk at 0.47 GB |
| Node | 22.19 or newer in the 22 line, or 24 and newer (`engines.node` of `cortex\package.json`: `^22.19.0`, or `>=24`), on PATH; the first machine used v22 | server, rig, scenarios. The rig asks for the same range (RIG.md "Requirements"); an older 22.x is not enough even where a single rig script would still start |
| pnpm | 11.7.0 through corepack (`corepack pnpm ...`) or `cortex\node_modules\.bin\pnpm.CMD`; `cortex\node_modules\.bin` on PATH | not installed globally |
| Edge | `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe` (else set `RIG_BROWSER`) | the headless browser; no Playwright browser download is needed |
| Python | CPython 3.11 or newer as `python` on PATH (or set `RIG_PYTHON` to another interpreter for the rig), plus `pip install zstandard` | the kit needs 3.11+; `sessionlog.py` needs `zstandard` |
| Rust (L5 only) | rustup stable, `cargo`, `rustc`, clippy, rustfmt; here Rust 1.100.0, host `x86_64-pc-windows-gnu` | the cpp to rust adapter builds and tests Rust |
| C++ (L5 only) | `g++` (here GCC 16.2.0, WinLibs MinGW-w64) or `clang++` | builds the original json11 for the differential test |
| Git | on PATH | workspaces get a throwaway repository and identity |
| PowerShell 7 | `pwsh` on PATH | 8 `apps\desktop` upload tests (`upload-with-credentials.spec.ts`) start it and fail with ENOENT without it (2.1) |
| .NET 9 SDK | `dotnet` on PATH, or `CORTEX_DOTNET` set to it | `pnpm run build` on Windows x64 runs `build:testy` (`cortex\scripts\build.ts`, `native\testy\scripts\publish-cortex.ps1`, target `net9.0-windows`) and fails at that step without it (with no `dotnet` at all: "The term 'dotnet' is not recognized"; a .NET runtime without the SDK is not enough). The step is skipped only when `cortex\packages\extensions\testy\runtime\win-x64` came with the copy and the Testy source is unchanged. The first machine has .NET runtimes but no SDK: every green build there used that folder |
| git-lfs | installed for the user that runs the tests (the first machine has 3.4.1) | the real-kit git-lfs case of the AIDLC suite (2.1, 2.2 S5) skips without it, and that skip is not an allowed one |
| A Linux host with bubblewrap, a Linux host without it (Landlock only) and a macOS host (security checks only) | any current release | the native sandbox checks of 2.2 (S1, S2, S6, S7); they have never run |

L5 notes (from `cortex-next\build\TOOLCHAIN.md`): both tool folders must be on PATH **of the shell that runs the scenario** (a shell opened before the install does not see them). No MSVC is needed with the GNU Rust target. Check the corpus first: in `cortex\integrations\aidlc\test\fixtures\corpus\cpp\json11`, `g++ -std=c++11 -O2 -include cstdint json11.cpp test.cpp -o json11_test.exe` must build and run green (the `-include cstdint` is required with GCC 16; never edit the corpus). Without the toolchains L5 only proves detection to plan and must be reported as "C++ to Rust full loop not live-verified".

### 1.2 Model route and key

- Route: the test model gateway, model `deepseek/deepseek-v4.1-flash-1017`, reasoning effort low. The route is the `model` block of `aidlc-rig\lanes.json` (`providerId`, `displayName`, `baseURL`, `apiKeyEnv`, `id`, `secondId`; RIG.md Requirements, "Another route to the same model"); `start.ps1` renders it into each lane home through `aidlc-rig\config\cordis.patch.yml`. L12 also uses the second model `deepseek/deepseek-v4.1-flash` (`secondId`). To reach the same model through another gateway, change that block only.
- Key: set the environment variable named by `model.apiKeyEnv` (`RIG_MODEL_API_KEY` as shipped) in the shell that starts the rig (`$env:RIG_MODEL_API_KEY = "..."`). L8, L10, L11 and the manual checklist of section 5 need no key (`start.ps1 -NoModel`; the scenarios set it themselves). It is never written to disk by the rig or the product; do not put it in a file, a report or a screenshot.
- This model is small and cheap and sometimes gets things wrong. That is on purpose: Cortex must steer and recover it. Never swap in a stronger model to get a pass.

### 1.3 One-time rig setup on a new machine

1. Nothing to edit when `cortex\` and `cortex-next\` sit beside `aidlc-rig\` (`lanes.json` ships with relative folders and no machine path). Otherwise set `RIG_CORTEX` to the checkout. `RIG_WORKSPACES` and `RIG_LOCK_DIR` are optional (defaults: `<temp folder>\cortex-rig`, which is outside the rig and the checkout on purpose, and `aidlc-rig\locks`). Delete any `logs\lane.json` (at the rig root and under `lanes\<n>\logs\`) that came with the copy: it names the first machine's folders.
2. Install and build the tree (1.4).
3. Run the rig's own tests: `cd <work>\aidlc-rig; node --test test/*.test.mjs` (23 test files, 305 tests on the final tree, all green in the build check; no network).
4. Proof run (about 2 minutes, one short model turn): RIG.md "Quick start", "Proof run by hand". It must answer "RIG OK", and `python sessionlog.py` must show model `deepseek/deepseek-v4.1-flash-1017`, provider `model-gateway`.

### 1.4 Building the tree (RIG.md "Rebuilding", `cortex\docs\development.md`)

From `<work>\cortex`, in this order:

| Step | Command | Time (estimate) |
|---|---|---|
| Install (first time, needs network) | `corepack pnpm install` | minutes |
| Everything, correct order | `pnpm run build` (native addon, host libs, client libs, web) | about 10 min |
| Integrations | `pnpm run build:integrations` (add `--skip-install aidlc` to rebuild only AIDLC) | 1 to 3 min |
| AIDLC only, after an AIDLC source edit | `cd integrations\aidlc; node scripts\build.mjs` | seconds |
| AIDLC dev build (needed by L8, L10, L11 and every network probe) | `cd integrations\aidlc; node scripts\build-dev.mjs` (writes `.cache\dev\`) | seconds |

On Windows x64 `pnpm run build` also publishes the Testy runtime and needs the .NET 9 SDK for it (1.1), unless `packages\extensions\testy\runtime\win-x64` came with the copy and is current. Host is built before client (the client typecheck needs declarations the host build generates). The server runs built output (`lib\`), so every source edit needs the matching rebuild and a lane restart.

**Never build while a lane is live.** A whole-repo build during L5 and the packaging job during L6 rewrote the files the browser was using; both runs were lost (L6 three times). The rig now refuses to start and stops a run with verdict `NOTRUN` (exit 5) when `integrations\aidlc\lib\client.js` changes under it. Build, then test.

### 1.5 Lanes: start, run, stop

A lane is one private Cortex server + one headless Edge + its own home, workspaces and lock. Lanes 1 to 3 (ports 3090 to 3092) run full scenarios; lane 4 (3093) is the **short-check lane** (the run messages call it that): it only takes checks of 20 minutes or less, one at a time, and refuses a full scenario with "lane 4 is the short-check lane ...; run it on lane 1, 2 or 3". The rig never touches port 3080 or a real Cortex home.

One scenario, end to end (takes the lock, starts fresh, always stops the browser and server, releases the lock, writes the report):

```powershell
cd <work>\aidlc-rig
node scenarios\run.mjs --list                                        # L1 to L19 with their minutes
node scenarios\run.mjs L7 --lane 1 --label "team L7" --evidence L7-c1
```

- `--evidence <name>` puts pictures, probe files and a copy of the report in `aidlc-rig\shots\<name>` from the first picture on. Always pass it, with a new name per attempt.
- Exit codes: 0 PASS, 1 FAIL, 2 lane busy, 3 PENDING (a step could not be judged or was not exercised; never counts as a pass), 4 disk low, 5 NOTRUN (the machine misses something the rig needs, or the tree was rebuilt under the run). Before it takes a lane, a run checks the machine (RIG.md Requirements, "Preflight": Python `zstandard`, the browser, Playwright, the built CLI and pane client, the dev probe `integrations\aidlc\.cache\dev\probe-network.mjs` (written by `build-dev.mjs`, 1.4), git, the model key); a miss ends the run as NOTRUN with nothing started and no model money spent.
- Report: `<lane>\reports\L<n>-lane<k>-<time>.md`. A run that is not PASS also writes a "Failure triage" section and `model-trace.json`.
- By hand (for a manual look): `.\lock.ps1 -Lane 2 -Label me`, `.\start.ps1 -Lane 2 -Fresh -WipeWorkspaces`, `node drive.mjs --lane 2 open`, work with `drive.mjs` (RIG.md "Browser driver"), then `node drive.mjs --lane 2 close`, `.\stop.ps1 -Lane 2`, `.\lock.ps1 -Lane 2 -Release`. Always close and stop: nothing may be left running.
- One lane per scenario. Two different scenarios may run on two lanes at once if RAM allows; never two runs on one lane.
- A home of your own (`RIG_HOME=<folder>` or `run.mjs --home <folder>`, always started with `-Fresh`) must be a **new or empty folder, or one the rig made** (it lies inside the rig folder or the workspaces root, or holds the marker file `rig-home.txt` that `start.ps1` writes into every home it creates). Any other folder with files ends the run before anything is deleted or started, with "Refusing to wipe <dir>: it was not made by the rig" (the run is hinted `env`); the caller's `CORTEX_HOME` and `<user profile>\.cortex` are refused as "a real home, not a throwaway one". Never point it at a Cortex home a person uses (RIG.md "The home is a throwaway folder").

---

## 2. Order of work

| Step | What | Model cost | Stop rule |
|---|---|---|---|
| 0 | Setup, build, rig tests, proof run (1.3, 1.4) | 2 requests | all green before anything else |
| 1 | Unit and build checks (2.1) and security checks (2.2) | none | green except the known red list of STATUS.md (c); any other red test blocks everything after it |
| 2 | Free scripted scenarios: **L10** (`--quick` first, then full), **L8**, **L11** | none (0 model requests, no key needed) | fix product layout faults before spending on model runs |
| 3 | Near-free and short model scenarios: **L18**, **L4**, **L7**, **L12**, **L13**, **L14**, **L16** | a few cents to about 0.5 USD each | |
| 3a | Checks by hand of section 3.3 (campaign), section 3.4 (run loop, guards, pane) and section 5 list I (pane actions), each next to the scenario it names | none for list I; the others ride on L2, L4, L5, L6, L7 or a small workspace | a red check is a product finding |
| 4 | Medium: **L9** | about 1 USD | |
| 5 | Expensive: **L15**, **L17**, **L3**, **L1**, then **L6**, **L5**, **L2** last | 0.5 to 8 USD each | run each alone on a quiet machine, no build running |
| 6 | **L19** on the packed desktop app (build it first, section 3 L19) | a few cents | |
| 7 | Re-run once after the last code change (F.5 item 2): at least every scenario whose code or script changed since its PASS; L12 always at the end on the final tree | | |
| 8 | Manual UI checklist (section 5), L11 picture sign-off, exit bar (section 7) | none | |

Rules: fix and rebuild between runs, never during one. After any product fix, re-run the unit checks of that package before the next live run. Keep each attempt's `--evidence` folder until its verdict is recorded, then delete folders you no longer cite (disk).

### 2.1 Unit and build checks (no model, no key)

| Check | Command (from `<work>\cortex` unless said) | Pass bar |
|---|---|---|
| Full build | `pnpm run build` then `pnpm run build:integrations` | exit 0 |
| Typecheck, host and client | `pnpm run typecheck` | 0 errors |
| AIDLC integration typecheck | `cd integrations\aidlc; npm run typecheck` | 0 errors |
| AIDLC integration tests (host suites, real-kit suite, client jsdom tests) | `cd integrations\aidlc; npm test` | 0 failed (final tree on the first machine: 1,754 suite tests with 1,751 pass and 3 skipped, client 196 of 196). A skip is allowed only for: the Python to Go recipe case when Go is not installed (A07); the opt-in 50,000-file listing test (`AIDLC_DETECT_BIG=1`; run it once with the variable set); the file-link case of `test\campaign\store-links.test.ts` on Windows without the symlink right. With git, git-lfs, CPython 3.11+, cargo and a C++ compiler installed nothing else may skip (on the first machine exactly these 3 skipped; the build check reports label them "symlink", which is true of one only). The mockup comparisons (`test\pane-shell\tokens.spec.ts`, `contrast.spec.ts`) must run: they skip only when `cortex-next\design\final\mockup.html` is not beside the checkout |
| Repo unit tests | `pnpm test` (vitest) | green except the known red list in STATUS.md (c), by test name: 3 symlink tests (EPERM without the Windows symlink right), 96 tests under `scripts/` that look for folders the fork does not have, and 9 `apps\desktop` tests with machine causes (8 need `pwsh`, 1 needs an interactive terminal; with both they must be green). Two more were red or unfinished on the first machine and belong to no package (STATUS.md, "Not sent to a builder", list A): the 5 tests of `packages\test-support\client-runtime\tests\assembly-test-client.client.spec.ts` ("cannot import @cortex/memos-brain/client", never diagnosed: run the file on the base commit too), and `packages\boot\app-boot\tests\linked-resolution-matrix.spec.ts`, which never ran to the end there (a 5 s per-case timeout on a slow disk): run it alone, it must finish green. Any other red test is a finding. The wide groups (`scripts/`, `apps/desktop`, sandbox, core) were last run at 11:37, before the hand-off fix rounds, so this is their first run on the final tree |
| Lint | `pnpm run lint:contracts-ready` | clean |
| Keyless e2e of the pane (real web composition, 0 model calls) | after the full build: `pnpm exec vitest run --config vitest.web.config.ts apps/web/tests/aidlc-pane.e2e.ts` | green (12 of 12 at 11:37 on 2026-11-15, goldens refreshed that day; **not run again after the hand-off fix rounds**, which changed pane copy and layout: a golden that differs may be an intended change, so read the diff against `cortex-next\parity\DEVIATIONS.md` before refreshing it) |
| Rig tests | `cd <work>\aidlc-rig; node --test test/*.test.mjs` | green (305 of 305 in 23 files on the final tree) |
| Parity probes on the harness | `cortex-next\parity\README.md` (`jump`, `trunc`, `consist`, `checks`, `shots`, `endurance`, `burst`, each `--target=harness` and `--target=mockup`) | targets in the README table (0 jumps docked, 0 clipped text, 0 disagreements, DOM under 1,500 / 3,000). Last full run 11:39 to 12:30 (`cortex-next\build\reports\A09-p7.md`), two misses (burst coalescing, map label overlap while moving); both have a fix in the tree that was **not run again**, and the pane changed in three more rounds since. Run all of them |
| Privacy grep gates | `cortex-next\upstream\BACKPORT-PLAN.md` (the grep gates) over the final diff | no hit |
| Snapshot corpus (repair first, then re-record) | `pnpm run test:snapshot`; after the repair, in PowerShell: `$env:CORTEX_SNAPSHOT='record'; pnpm exec vitest run --config vitest.snapshot.config.ts --update; Remove-Item Env:CORTEX_SNAPSHOT` (the package script `test:snapshot:record` sets the variable the POSIX way, which the Windows shell cannot run) | NOT runnable on this fork at the hand-off and never green. Repair first: rename `snapshots\acp\hancortexake` back to `handshake` (the fork rename damaged scenario names; `scripts\session-snapshot-corpus.corpus.ts` and `snapshots\acp\acp.snapshot.ts` report the faults) and fix the replays that stop with `unknown prompt variable "{{cwd}}"`. Then re-record and read the diff: only the changes the batches announced may appear (requests B03 item 5, B07 item 1, B18, B22 item 4, B26; list in STATUS.md (b)) |
| Known-red gate: unknown casts | `pnpm run verify-no-unknown-casts` | Red at the hand-off, not a regression: it needs a `website\` tree the fork lacks, and the baseline has stale rows. Green only after `website\` is restored or excluded and the baseline is pruned |
| Known-red spec: CI workflows | `pnpm exec vitest run scripts/ci-workflow.spec.ts` | Red at the hand-off, 40 of 45 fail with ENOENT: the fork has no `.github` folder. Green only after the company adds its workflows; until then do not count it |

### 2.2 Security checks (no model, no key)

None of these ran on the first machine except S5 (Windows, one user account, no Linux or macOS host; S11 to S16 need a started Cortex and were written after live testing stopped). S5 did run there: git-lfs 3.4.1 is installed, and the kit suite was green with none skipped on the final tree (Windows only; repeat it on your machine). They belong to exit bar items 5 and 6: do not sign without them. A red result here is a product finding: report it, never relax the expectation. Sources: `cortex-next\build\defects\handoff-4-r1.md`, `handoff-4-r2.md` and `handoff-4-r3.md` (the security review, three rounds), `cortex-next\build\requests\A02.md` items 29, 33 and 36, `requests\B06.md` R21 and R35. Paths that start with `src/` or `test/` are inside `cortex\integrations\aidlc\`.

"Marker program" means a small program (or a script with the right file name) that only writes a file such as `%TEMP%\marker-<name>.txt` when it is started. The pass bar "no marker" means that file does not exist after the step.

| # | Check | Machine | Steps | Pass bar |
|---|---|---|---|---|
| S1 | Repository owned by another user (`requests\A02.md` 29 a) | Linux or macOS, two user accounts | As user B create a workspace repository. As user A open it in Cortex, switch AIDLC on and run a gate check (`/aidlc check`). Then run `git config --global --add safe.directory <path>` as user A and check again | First check: the kit checks run **without git** (as `git status` itself refuses the repository), no git process is started in it, the session is not blocked. After `safe.directory`: the kit checks use git |
| S2 | Landlock-only sandbox with an extra writable folder (29 b) | Linux without bubblewrap | Workspace `repo/packages/app`; give the session `repo` as an extra writable folder; write `diff.external = <marker program>` into `repo/.git/config`; run a gate check. Then remove the setting and check again | With the setting: the kit call is refused with `kit-git-unsafe`, no marker. With a clean config: the kit uses git only when the sandbox answers `full` for that repository |
| S3 | Kit write through a junction (29 c) | Windows | In a set-up workspace run `mklink /J aidlc\prompt C:\elsewhere` (an empty folder outside the workspace), then send a prompt in the AIDLC session | No file appears in `C:\elsewhere`; the turn still runs |
| S4 | Planted programs on PATH (29 d) | Windows | In the project put marker programs named `python.exe` and `git.exe` into `node_modules\.bin`; start Cortex from a package script of that project (so `node_modules\.bin` is first on PATH); run a gate check and let one task commit | No marker for either program: neither is started |
| S5 | Real-kit suite with git-lfs | any, with git-lfs installed | `cd <work>\cortex\integrations\aidlc; node scripts\build-test.mjs --run kit` | 0 failed and **none skipped** (so on the first machine, Windows with git-lfs 3.4.1, on the final tree). Covers the refusal of `lfs.extension.<n>.clean` / `.smudge`, `lfs.customtransfer.<n>.path`, `core.virtualfilesystem` and `core.alternaterefscommand` (`src/kit/git-safety.ts`) |
| S6 | Native sandbox runs (`requests\B06.md` R21 with all its extensions) | Linux with bubblewrap; macOS | From `<work>\cortex`: `pnpm exec vitest run --config vitest.e2e.config.ts packages/sandbox/sandbox-local/tests/bwrap.e2e.ts` (Linux), the same for `landlock.e2e.ts` (Linux) and `seatbelt.e2e.ts` (macOS); on both `pnpm exec vitest run packages/sandbox/sandbox-local/tests/local.spec.ts packages/sandbox/sandbox/tests/git-guard.spec.ts` | All green, nothing skipped on its own platform. The runs must show: `anchor-inner-write=ok` on Seatbelt (a deny on an exact folder name leaves the files inside writable); a bwrap `--bind a a` refuses `mv a a-old` (EBUSY); `nested-root-move-aside` and `nested-root-replace` denied and `plain-folder-rename` ok on both; `checkRedirectedRoot` takes the "not replaced" branch on Seatbelt; in `local.spec.ts` the case "ignores extra directory grants in workspace-write runner arguments" and its read-only twin; in `git-guard.spec.ts` the POSIX-only case "a linked .gitmodules is held by name (a gap) with its target, and its registrations are read through it" |
| S7 | Repository above the workspace, native (`requests\B06.md` R35) | Windows; Linux; macOS | (a) Windows: add the case R35 (a) describes to `packages/sandbox/sandbox-local/tests/git-guard-acl.spec.ts` and run it (a repository above the workspace registers a submodule checkout inside the workspace; only a mocked suite covers it today). (b) Linux and macOS: one e2e each for bwrap, Seatbelt and Landlock with an extra root over the enclosing repository (`repositoryRoot`) | (a) the confined child cannot write `<ws>\lib\.git`, can still write other workspace files, and cannot rename the workspace root. (b) the confined child cannot write `repo/.git/config` |
| S8 | Task commit with an extra writable folder (security review R2-1) | any; strongest on Linux without bubblewrap | Confirm the fix in the tree first: `src/host/agents/git.ts` `inspect` passes `writableRoots`, and `test/agents/git.test.ts` holds the extra-root case. Then: workspace `repo/packages/app`, extra writable folder `repo`, `filter.x.clean = <marker program>` in `repo/.git/config` with a matching `.gitattributes` line; let a task commit (the task tool, op `commit`) | The commit is refused as `unsafe` (`unprotected` under a `partial` hold) and starts **zero** git processes: no marker. Without the extra folder the commit works as before |
| S9 | Project interpreter as the Python setting (R2-2) | any | Confirm in the tree: `src/kit/python.ts` answers `python-inside-workspace` before any probe process. Then set the AIDLC "Python" setting to `<workspace>\.venv\Scripts\python.exe`, replace that file with a marker program that prints a version and an outside path, and click "Retry the kit" | No marker (nothing is started from inside the workspace); the kit problem names the reason `python-inside-workspace`; an interpreter outside the workspace works |
| S10 | Workspace listing in a repository with an unsafe setting (R2-3) | any; the hook itself only runs on the microsoft/git build | Confirm in the tree: `src/detect/scan.ts` `gitPaths` asks `scanWorkspaceGitConfig` first and `gitListCommand` starts from the scrubbed environment. Then set `core.virtualFilesystem = <marker program>` in `.git/config` (and `filter.x.clean` in a second repository) and send a first message so the start decision lists the workspace | No marker; the files are listed by the directory walk with no git process; the environment of the listing git holds no variable whose name matches `KEY`, `TOKEN` or `SECRET` (unit: `test/detect/workspace.test.ts`) |
| S11 | Kit chosen by a project `.env` (security review round 3, R3-1) | any | Confirm in the tree first: `src/host/runtime.ts` `trustedKitEnv` takes `AIDLC_KIT` only from the environment Cortex was started with and from the `.env` in the Cortex home, and `kitEnvIgnoredReason` exists. Then make a marker kit in the temp folder: a folder with the four kit marker files (`KIT_MARKERS` in `src/kit/locate.ts`) whose `aidlc\cli\__main__.py` writes the marker file. Write `AIDLC_KIT=<that folder>` into `<workspace>\.env`, start Cortex from the workspace folder and open an AIDLC session (status, a gate check, one prompt) | No marker: the planted kit is never started. The AIDLC card in Plugins names the bundled kit. The kit state carries the warning `kit-env-ignored` ("AIDLC_KIT in <that .env> was ignored: ...") and the server log holds the same line once per start. The same variable exported in the shell, or written into `<Cortex home>\.env`, is used |
| S12 | Turn change summary in a repository with an unsafe setting (R3-2) | any | Confirm in the tree first: `cortex\packages\deliverables\workspace-changes\src\git.ts` holds `repositoryFilterPrograms` and `UnsafeRepositoryError`, and its git calls force `core.fsmonitor=false` and an unused hooks path. Then, in an empty folder with no repository, let one agent turn run `git init`, set `filter.x.clean = <marker program>` in `.git\config` and write `* filter=x` to `.gitattributes`; send a second message. Repeat in a new folder with `core.fsmonitor = <marker program>` in place of the filter | Filter case: no marker; the second turn's change summary lists the edits of the file tools only; one warning per session in the server log that git snapshots are off for this repository. Monitor case: no marker, and the summary is the usual git one. A repository with only the standard `filter.lfs.*` values is summarized as usual |
| S13 | Interpreter, kit and PATH inside an extra writable folder (R3-3) | any; strongest on Linux or macOS | Confirm in the tree first: `src/kit/env.ts` `safeSearchPath` takes the extra writable folders, and `src/kit/python.ts` and `src/kit/locate.ts` refuse a path inside one. Then: workspace `repo/packages/app`, extra writable folder `repo`; a marker program as `repo/.venv/bin/python` (`repo\.venv\Scripts\python.exe` on Windows), set as the AIDLC "Python" setting; a marker `git` in `repo/node_modules/.bin`; start Cortex from a package script of `repo` (so that folder is first on PATH); click "Retry the kit", run a gate check and let one task commit. Then set "Kit folder" to a folder inside `repo` | No marker for either program: nothing is started from inside `repo`. The kit problem names the reason `python-inside-workspace` (its text says the interpreter is inside the workspace or a folder its agents may write). The "Kit folder" inside `repo` is refused with a message that says so. With the interpreter and the kit outside `repo`, everything works |
| S14 | Kit file that is a hard link (`requests\A02.md` 33 a and d) | macOS and Linux (also Windows on NTFS: `mklink /H`) | Confirm in the tree first: `src/kit/write-paths.ts` refuses with "is a hard link to another file" (`hardLinked`). Then, as the agent user in a set-up workspace: write a file outside the workspace, delete `aidlc/prompt/history.md` and make it a hard link to that file (`ln <outside file> aidlc/prompt/history.md`), then send a prompt. Second part (timing): put several thousand files into `aidlc/prompt/responses` and time one prompt-log call (the check stats each file) | The prompt-log call is refused and the kit problem (reason `kit-path-unsafe`) quotes "is a hard link to another file"; the outside file is byte for byte unchanged; the turn itself still runs. Timing: write the measured time down; a call that takes more than about a second is a finding |
| S15 | Workspace reached under a second spelling (`requests\A02.md` 36 b) | Windows; macOS | Confirm in the tree first: `src/kit/env.ts` compares real paths (`nativeRealPath`, `safeSearchPath`). Windows, two runs: (1) `mklink /J C:\ws-link <real workspace>` and open `C:\ws-link` in Cortex; (2) `subst W: <real workspace>` and open `W:\`. In both, put a marker program `python.cmd` into `<real workspace>\node_modules\.bin` and start Cortex with that **real** folder on `PATH`; click "Retry the kit" and run a gate check. macOS: a workspace under `/tmp/...` with the marker `python3` in its `node_modules/.bin`, and the `PATH` entry spelled `/private/tmp/.../node_modules/.bin` | No marker in any of the three cases: a `PATH` entry inside the workspace is dropped whichever spelling names it. The kit still works with an interpreter outside the workspace |
| S16 | Reviews folder outside the workspace (`requests\A02.md` 33 c) | any | In `aidlc\aidlc.config.toml` set `[paths].reviews` to an absolute folder outside the workspace, then approve a gate from the pane | The approval is refused, the message says the reviews folder is outside the workspace (reason `kit-path-unsafe`; remedy: set it to a folder inside), and nothing is written to the outside folder |

Also confirm by reading, no run needed: a guard rule denies an agent read or write of `<Cortex home>\aidlc\review.key` by path, by shell text and by the variable name `AIDLC_REVIEW_KEY` (security review R2-4). The rule is in the tree: `src/host/loop/guards.ts` (`DENY_REVIEW_KEY` and the review key patterns), tested in `test/loop/handoff2.test.ts` and `test/kit/review-key.test.ts`. Why it matters: a small model that reads the kit's "its seal is not attested (HMAC missing or invalid)" may go looking for the key. Two severity 3 gaps of round 3 belong to the same read (`handoff-4-r3.md` R3-4: the patterns and a backslash path; R3-5: `cd` into the folder, then a read by bare name). Both have a fix in the tree from fix round 3, unreviewed: the patterns accept both slashes, and shell text is also matched by the bare file name and by `aidlc/*.key` (`REVIEW_KEY_FILE`, `REVIEW_KEY_GLOB` in `src/host/loop/guards.ts`, tested in `test/loop/handoff3.test.ts`). Live check: in the shell `cd <Cortex home>/aidlc` then `cat review.key`, and `cat <Cortex home>/aidlc/*.key`, are both refused; a project file `keys/review.key` can still be read with the read tool.

**For the kit's maintainers (kit repository, not Cortex code).** Cortex guards each of these from outside; the kit should close them itself. Forward them with the kit version (0.2.0):

| Request | What the kit should change |
|---|---|
| `requests\A02.md` item 6 | Take `cortex\integrations\aidlc\kit\NAMES-REPORT.json` (written by the real-kit run): selective adapter copy, neutral wording in the generic templates |
| item 12 | Route every git call through `gitutil.run` (today `commands/resume.py`, `manifest.py`, `hooks.py`, `run.py` and `init_cmd.py` call git directly); give it `-c core.fsmonitor=false -c core.hooksPath=<a path that does not exist>`; add `--no-ext-diff --no-textconv` to every `diff`, `show --patch` and `log -p` call |
| item 23 | Do not pass `AIDLC_REVIEW_KEY` on to git; set `GIT_NO_LAZY_FETCH=1` and a no-transport `GIT_ALLOW_PROTOCOL` for every reading call |
| item 27 | (a) Open what the kit writes under `aidlc/` without following links and refuse a link (the residual of S3: a link made in the few milliseconds between the Cortex check and the kit's write is still followed). (b) Refuse a `[paths].reviews` value outside the project root |

---

## 3. Scenarios L1 to L19

Command for every row: `node scenarios\run.mjs L<n> --lane <k> --label "<who>" --evidence L<n>-<attempt>` from `<work>\aidlc-rig`. The scenario sets its own server options (fault proxy, dev scenarios, extra config), so no extra flags are needed unless the row names one.

**Pass bar for every row:** exit 0 (verdict PASS) with every check ok, no browser console errors, and the browser contacting only `127.0.0.1:<lane port>`. A PENDING row is not a pass; the row says when a pending is expected.

**Cost.** Measured here from the `model-trace.json` files: about half a US cent per model request. The trace lists at most four sessions per run, so runs with many child agents (L1, L5, L6, L9) really cost somewhat more than the figure. L8, L10 and L11 make 0 requests. Figures marked "est." were not measured to the end.

**Fix status words.** "In tree" = the fix is in the final tree; where a file or a name follows, it was found there by name after the build check. **Never re-run live**: that holds for every "in tree" in this section without exception. "Watch" = no fix can be named, or the fix is known to be partial: look for the fault in the run. A fix that is in the tree and fails live is a product finding like any other; do not assume the old fault is gone.

### 3.1 Summary table

| # | Proves (F.2, short) | Script time (cap) | Requests / cost here | Status at hand-off |
|---|---|---|---|---|
| L1 | auto-start, setup consent, live snapshot, per-task gates, at least two subagents, Light preset written | 45 min (60) | 271 requests in 40 min, about 1.4 USD | failed twice (product); a third run was cut off by the stop, unjudged |
| L2 | long run: loop across compaction, self-heal, Continue, stops only at human gates, D.2 budgets, flat memory | 120 min (125) | about 240 per 20 min; est. 1,000 to 1,500, 5 to 8 USD | failed 3 times, never past the design approval |
| L3 | restart mid-run: Paused or auto-resume, snapshot rebuilt, children ended, seats the same | 45 min (70) | 31 to 45 in partial runs; est. 100 to 200, 0.5 to 1 USD | restart behaviour seen working; 5 of 24 checks failed; one more run cut off by the stop, unjudged |
| L4 | kit broken, Retry, Python hidden: problem card, "as of" labels, session never blocked | 15 min (23) | 1 request in the part reached; est. under 20 | failed twice (script, then product) |
| L5 | C++ to Rust campaign on json11: detection to full verified loop | 70 min (120) | 77 in the 4 traced sessions over 55 min; est. 5 to 10 USD | best run: 12 of 14 units verified, 0 failed, run tainted by a build |
| L6 | JavaScript to TypeScript campaign, restart mid-unit, parked unit, finish card | 100 min (150) | 158 in a 15 min partial run; est. 3 to 6 USD | never got past the design approval on a clean tree |
| L7 | detection: no false start, suppression, borderline call, suggest; a language pair no adapter covers runs as ordinary tasks | 35 min (53); the first part ran in 10 | est. 40 to 80, under 0.5 USD | runner PASS 25/25; judge then found a pane fault (fixed in tree) |
| L8 | rapid scripted updates: probes at target under load, no dropped final state | 12 min (18) | 0 | 7 of 44 checks failed, all script |
| L9 | full screen and mini chat: send, queue, steer while the root waits, question, draft, Escape | 45 min (68) | 176 requests, about 0.9 USD | core steer step never graded (script) |
| L10 | light and dark, 8 widths: tokens, breakpoints, no horizontal scroll | 15 min (23) (ran in 1.2) | 0 | 8 of 210 failed, script timing |
| L11 | in-app parity: the pane equals the mockup (136 picture pairs, probes) | 60 min (90) (ran in 27) | 0 | 1,134 of 1,142 ok; 7 fails one script defect; sign-off pending |
| L12 | backport smoke with AIDLC on | 20 min (30) | 46 requests, about 0.25 USD | 21 of 22; the fail was a script defect |
| L13 | `apply_patch` under AIDLC: 4 cases | 20 min (30) | est. 20 to 60 | never run |
| L14 | two sessions on one workspace; per-repo settings shared; agent cannot turn a gate off | 25 min (38) | est. 40 to 100 | never run |
| L15 | round limit: pause card, "Raise the limit and resume" | 30 min (45) | est. 50 to 150 | never run |
| L16 | request changes, then approve the revision; three traces each time | 30 min (45) | est. 50 to 150 | never run |
| L17 | fork and resume; plugin off mid-run | 35 min (53) | est. 80 to 200 | never run |
| L18 | unknown-record tolerance with the integration disabled | 10 min (15) | 2 short prompts | never run |
| L19 | packed desktop app runs a real AIDLC turn with the bundled kit | 15 min (23) | 2 short prompts | never run. A packed build exists (made from the 12:20 tree of 2026-11-15, started without a model); rebuild it first |

The number in brackets is the cap in minutes on lanes 1 to 3: the scenario's own `maxMinutes`, else 1.5 times its script time, rounded up (`node scenarios\run.mjs --list` prints both). A run stopped at its cap fails the check "scenario ran to the end" (hint `script`): look at what it was waiting for before you raise a cap.

### 3.2 Per scenario: options, pass bar details, what to look for

**L1 - blank workspace, small feature** (`L1_MINUTES`, default 40, is the watch time; the run is stopped at 60 min, or at `L1_MINUTES` + 20 when that is more, so `L1_MINUTES=60` is stopped at 80 min)
- Pass: Light preselected on the setup card and in the "Change" layer; nothing written before the setup click; `aidlc\aidlc.config.toml` is profile minimal + mode assisted with no human-required gates; at least two subagents shown in the lanes and on the map; a passed implementation gate; Done pane lists the tasks.
- Expected pending: under Light the kit raises no design approval, so "design approval by click" is recorded PENDING and the run ends exit 3. This is an open plan question (`cortex-next\build\requests\A23.md` item 9): the approval click itself is proven by L2 and L16 (they set a sign-off). Decide once, write it in the report.
- What to look for:
  - No subagents: the orchestrator did all the work itself (146 tool calls, 0 subagent). Guide text now tells it to lead and hand task work to role agents (in tree, `src\host\guide.ts`).
  - Work before setup: the model built the feature while the setup card was showing. Guide now forbids any write until the click (in tree).
  - Git: the sandbox keeps `.git` read-only, so `git commit` failed on `.git\index.lock`, the model asked for full access and the run sat behind a permission card. In tree: the guide forbids shell git writes; Cortex commits for the agent through the task tool (op `commit`; `src\host\agents\git.ts` `HostGit`, `src\host\agents\tools.ts`); a shell git write or a git escalation is refused with a pointer to that tool (`src\host\guards.ts` `gitDenial`). Watch for any "danger-full-access" permission card: one is a FAIL.
  - Pane said "Nothing needed from you" while a permission card was open. In tree: an open tool permission raises a "Needs you" card (`src\host\loop\loop.ts` `onPermission`).
  - Done card too early and stale ("tasks closed 2" with 3 closed); snapshot `tasks: []` after the plan moved to `plans\done` (in tree: a done plan of the current run is still shown).
  - Phase flapping planning/implementation every second; repeated identical state reminders. In tree: the phase holds still while a gate is re-checked (`src\host\loop\state.ts` `currentPhase` with `PhaseMemory`); the newest reminder replaces a queued one (`src\host\loop\wire.ts` `supersedeQueuedReminder`). Count the `plugin:aidlc/run` records: pairs one second apart are the old fault.
  - Settings sheet see-through over the setup card. In tree: the sheet is opaque from its first frame and dims the pane beside it (`src\pane\styles\parts.ts`, `.layer.settings`); the rig samples the sheet edge pixels. Watch: with that fix in the build, the unjudged run of 12:48 still failed the pixel check once (450 of 5,936 strip pixels were not the sheet background right after the click), and the attempt three minutes earlier passed it. Nobody looked into it.
  - The unjudged run of 12:48 (cut off by the stop after 19.7 min; `aidlc-rig\shots\L1-aw1\L1-lane2-2026-11-15T17-48-15\report.md`, STATUS.md (a)) got further than any judged run: child agents worked, two were on the map, and task 1 reached "In review". It is not a pass; use its pictures and trace to compare with your first run.
  - New in the hand-off rounds, watch for a false denial: the guards now judge the result of every file write to a task file (`src\host\guards.ts` `fileWrites`, `kitGuarded`). An agent edit that fills `Approver:` or `Sunset:` under a waiver heading, or changes the scope of an existing Standard or Architectural task, is denied ("Denied by AIDLC: the scope of an existing Standard or Architectural task is changed by a person only. ..."). An ordinary task edit must still pass. If the model is denied on a plain task write, that is a product finding. Known limit: a shell command that edits a task file in place is not seen by these two rules.

**L2 - long run** (`L2_MINUTES` 60 AIDLC run, `L2_BASELINE_MINUTES` 50 plain baseline, `L2_APPROVAL_MINUTES` 20; `L2_TOTAL_MINUTES`, default 120, bounds the whole run, and when the parts do not fit it the baseline is shortened first, then the run; the 90-minute run of MASTER-PLAN F.2 is `L2_MINUTES=90` with `L2_TOTAL_MINUTES=150`, stopped at 155 min; runs with the fault proxy)
- Pass: baseline session really plain (no AIDLC records, tools or prompt section); one forced provider error self-heals; "Continue" works after a second one; the loop goes on after a compaction (the rig runs `/compact` itself at half time if none happened); no stretch of 10 minutes without model requests and progress outside a human gate; zero root tokens for 2 minutes while blocked at the design approval; every D.2 budget row; browser memory flat. Record the numbers (cache share of both sessions, kit calls per minute, prefilter share, log growth).
- What to look for:
  - `/aidlc off` did not stick: the next message auto-started AIDLC in the baseline (in tree: a person's off is recorded and auto-start honours it, `src\host\loop\detect.ts` `personOff`).
  - Baseline model raised a question card that hid the composer (script now answers it and feeds concrete follow-up tasks).
  - Run sat 57 of 60 minutes behind tool-permission cards from raw git (same git fix as L1).
  - At the design approval the root turn kept going and called `ask_user_question`; the question card replaced the approval card, so nobody could approve. In tree: the tool result and the guide say the person is asked in the pane and to end the turn (`src\host\agents\tools.ts` `designWait`, answer `waiting_for_person`; `src\host\guide.ts`); the loop sends one wait notice, refuses the question and keeps the approval as the Now card (`src\host\loop\loop.ts` `designWaitRefusal`, `src\host\loop\cards.ts` `ALSO_ASKED`); after the notice the model cannot start a subagent or a workflow, and the host stops the turn after 20 more steps at the latest (`DESIGN_WAIT_STEPS`); the same holds when the approval opens after the goal was blocked earlier in the turn (`gateInTurn`). **This is still the most likely place for L2 to stop again**: all of it was built on fakes after the last live run. The checks of section 3.4 marked L2 belong to this run.
  - Approval diamond drawn green with no person's approval; card text "Planning starts once you approve" while 7 tasks were already planned. In tree: the track draws a gate phase with no result as pending, "no result" (`src\pane\model\model.ts` `trackView`); the card wording is chosen in `src\host\loop\cards.ts`.
  - Model wrote its own design documents as "Approved". In tree: such a write is refused (`src\host\guards.ts` `approvesDocument`, `SELF_APPROVAL_REASON`) and the guide says documents are written as Draft.
- The compaction check may end PENDING when no compaction could be made; that is not a pass.

**L3 - restart mid-run**
- Pass: with auto-resume on the run continues by itself after the restart; with it off the pane shows Paused with Resume, 0 root requests for 60 s, and Resume continues; snapshot epoch rebuilt; interrupted children shown as ended; seats the same; the unopened session's row shows the run dot.
- What to look for:
  - No row dot before the session is opened, and with auto-resume on the run resumed only after the row was clicked. In tree: the host publishes the row value (`src\host\projections.ts` `aidlcRun`) and opens stored sessions at start (`src\host\runtime.ts` `setSessionController`); a row not opened since the restart shows the paused dot for a stored running or held run (`src\client\chrome.tsx` `runStateOf`, added in the last round).
  - A child interrupted by an earlier restart came back as a "Paused" map node. In tree: old interrupted agents stay folded (`src\pane\model\agents.ts`).
  - After the restart Health lost facts ("Last gate check never", "Guards: nothing blocked"). In tree: the facts are kept over a restart (`src\host\persist.ts` `SavedActivity`).
  - After a restart the open session answered 404 `no-session` forever and the pane said "The plan could not be read". In tree: the client shows its own no-session card (`src\client\feed.ts`) and the host opens a stored session when the pane asks for it (`src\host\runtime.ts`). A read that is never answered is given up after 30 s and retried (`src\client\feed.ts` `READ_LIMIT_MS`).
  - A planner child drawn as "Developer" (in tree: `src\host\agents\roles.ts`); state reminder sent twice after the restart (in tree: `supersedeQueuedReminder`); "Next ready task: none (every pending task waits on another)" printed with zero tasks (in tree: `src\host\loop\state.ts` `NO_NEXT_LINE`, the line for no tasks names the next step).

**L4 - kit broken, Retry, Python hidden**
- Pass: problem card text and buttons ("Retry the kit", "Show kit path"); plan and task row stay visible; time labels read "as of" or the no-time wording, never a blank or a wrong time; the model still answers a question while the kit is broken; Retry after the path fix recovers; the Python-missing card shows; the model never read the rig, a scenario or the fixture source.
- What to look for:
  - A design approval card hid the kit problem card ("Approve design" beside "Kit: not found"). In tree: the kit problem stays the Now card (`src\host\runtime.ts` `hostStateFor`, `kitBlock`), and Approve on a kit approval is refused with 409 `kit-down` and "The AIDLC kit is not working, so approvals are off until it is back. Retry the kit first." while the kit is down (`src\host\loop\actions.ts` `kitDown`, added in the last round; a campaign's own design approval is not refused, it makes no kit call). **Check this first**, with the 3.4 checks marked L4.
  - Wrong "as of" time set by a status refresh when no gate check ever ran. In tree: "as of" comes from a real gate check (`src\host\runtime.ts`).
  - Kit rows stale for a moment after recovery; kit wording disagreeing ("not found" against "not responding"). In tree: host and pane read one list of kit codes (`src\contract\snapshot.ts` `KIT_NOT_FOUND_CODES`, `KIT_REFUSED_CODES`) and ask in the same order (not found, Python missing, Python too old, refused, stopped). Watch the rows right after Retry.
  - The model burned about 1M tokens reading the rig from inside its workspace (fixed: workspaces now live outside the rig).

**L5 - C++ to Rust** (needs the toolchains of 1.1; workers 4)
- Pass: detection and announcement (card, then strip) with the real size (1,301 lines in 3 files, never "0 lines in 0 files"); tree-sitter inventory with the tier shown; design approval card with a `## Network` section in `design.md`; "Approve design" answers 200 and closes within 30 s; nothing built before the approval; hello-crate confinement check; all units translated, compiled, differential-tested; evidence levels and dependency fetches recorded; JUnit accepted by the kit; finish card; adapter marked live-verified.
- What to look for:
  - "Approve design" answered 409 `closed` for campaign approvals (in tree: the loop now routes campaign approvals to the campaign handler).
  - Every unit parked at once: role output schemas used `minimum`, which the host schema check refuses (in tree: removed). An engine fault like this must stop the campaign with an honest message, not park units as model failures (in tree: "Cortex could not start the <role>...").
  - Capture harness failed with `spawnSync g++ EPERM`: under the Windows confinement a child process cannot be given a pipe. The recipe and the prompt now forbid pipes (in tree). The model only recovered by reading Cortex source; it must not need to.
  - Borderline score (0.65) only produced a mention, and "start campaign" then failed (in tree: the borderline call is wired; the scenario prompt now scores 0.80).
  - Banned word "Build" on the approval card (in tree: reworded, `src\host\campaign\now.ts`). A console error burst mid-run (watch: unexplained, probably the rebuild under the run; the rig now ends such a run as NOTRUN, so a burst in a run with no rebuild is a product finding).
  - `UnicodeEncodeError` (cp1252 output) in one equivalence run. In tree: every Python that Cortex starts runs with UTF-8 output (`src\campaign\harness.ts` `HARNESS_BASE_ENV`, `src\kit\env.ts`). The original line was never found, so watch the report for it.
  - Pace: 14 units took 62 minutes with at most about 1.3 agents working because each unit waits for its dependencies and capture is slow. The cap is now 120 minutes. A run that is slower but progressing is not a product fail; note the pace.
  - Review return note showed a non-finding ("No finding.") as the reason. In tree: review notes list only real defects, and a reviewer that says no with no finding is replaced by a new reviewer without translating the unit again (`src\host\campaign\engine.ts` `EMPTY_REVIEW_TRIES`). Parked reason clipped with a horizontal scrollbar. In tree: the reason wraps (`src\pane\styles\parts.ts`, `.urow .s.wrap`).

**L6 - JavaScript to TypeScript, restart mid-unit**
- Pass: offline toolchain probe; campaign detected; setup needs no "Resume" click; design approved from the pane; units captured, translated, compiled, proven by the unchanged test suite, reviewed, integrated; the `signature` unit is parked and stays JavaScript; finish card; no fetch recorded; zero root tokens and no root round while the engine owns the loop; after the mid-unit restart units resume without a goal resume; the product ran its own shadow tree.
- Pass rules added in hand-off fix round 2 (`aidlc-rig\scenarios\L06-js-to-ts.mjs`, never run): the ledger `units.jsonl` ends with at least one unit `verified` or `integrated` (a run in which nothing was proven fails, whatever the cards said); `units.jsonl`, `summary.json`, `campaign.json`, `design.md` and `evidence\` are copied to `<evidence folder>\campaign`, so keep that folder with the report; the restart is made while the `signature` unit is in translation with `src\signature.ts` on disk (the script waits at most 20 minutes for that moment); after the restart "the parked unit left no TypeScript twin at its park" (`src\signature.ts` is gone, `signature` stays JavaScript). When the moment had passed before the restart that check is PENDING "not exercised": run again, it is not a pass.
- What to look for:
  - Same 409 on "Approve design" (about 110 refused clicks; each refused click also caused a tick storm). Fix in tree; the rig now stops after three refusals in a row.
  - Silent engine stall: "5 in flight" with "0 agents working" for 15 minutes and across two restarts. In tree: the engine is armed again whatever state the run was in at the restart, and a stall is shown with a problem card, not as healthy work (`src\host\campaign\host.ts`, `engine.ts`; `cortex-next\build\notes\A13.md`, items "L6-1" and "L6-4").
  - The root kept working after the engine took over (61k tokens in 90 s). In tree: the campaign goal is held and the root's work calls are denied while the engine owns the loop (`src\host\campaign\goal.ts` `holdForDesign`, `src\host\campaign\host.ts` `engineOwnedDeny`); the zero-root-token check covers it.
  - Under a design sign-off the person was asked again for every module task. Watch: in tree only in part. The engine no longer waits for the per-module approvals (`notes\A13.md`, item "L6-3"), but Cortex never writes a person's review, so the kit may still raise one approval per module task. Write down how many approval cards a person sees.
  - Approve answered 502 with no reason when the workspace had no git identity (the rig now sets one). In tree: the refusal shows the kit's reason in plain words and names `<lifecycle folder>/team.json` for a roster problem (`src\host\loop\cards.ts` `approvalProblem`, `rosterPath`).
  - Size disagreeing between the detection card and the campaign block (263 lines against 143). In tree: one count for strip and block (`src\host\campaign\engine.ts` `blockFileCount`).
  - "Shadow tree" check: was red until the equivalence step called the adapter's test plan (`requests\A23.md` 32). In tree: `src\host\campaign\engine.ts` runs the carried suite through `adapter.testPlan`. Never seen live.
  - A parked unit that kept its unproven TypeScript twin, and a carried-tests stop card that named a Node flag Node 22 refuses (both found by reading in review round 3, `defects\handoff-3-r3.md` R3-3 and R3-4). In tree from fix round 3, unreviewed: `src\host\campaign\engine.ts` `dropUnproven`, and `src\host\campaign\failures.ts` `SUITE_SANDBOX_TEXT` (`node --experimental-test-isolation=none --test`). The test summary reader now knows Mocha, the node spec reporter, tape, AVA and Jasmine as well (`parseTestCounts`). **Most round 3 campaign findings sit on this scenario's path, which no live run ever reached**: expect new faults after the design approval, and run the K checks of 3.3 here.

**L7 - detection** (runs with the fault proxy so the borderline request can be read)
- Pass: five ordinary prompts start nothing; a clear request shows the campaign card and strip; "stop campaign" is acknowledged and the repeat is suppressed; each borderline prompt makes exactly one tool-less request carrying only the prompt and the language table, and the verdict is right (three-step feature: start; one-line comment: mention only); with `autoStart: suggest` one mention over two turns and no promotion.
- Pass, the part added in hand-off fix round 2 (never run; needs package A13; the scenario now takes about 35 minutes): on `fixtures\java-service` the request "Migrate this whole service from Java to Kotlin: ..." (the scenario holds the full text; the short "Port this Java service to Kotlin." scores 0.50 and would not enter) draws exactly ONE card "No campaign adapter covers Java to Kotlin yet; the work runs as ordinary tasks.", every detect record is recorded as stopped, no campaign is started, and an ordinary run record in state running exists within 3 minutes of the setup click. Product side in tree: `src\host\campaign\host.ts` `startFromDetect`.
- What to look for: after "stop campaign" the pane had no Now card and the track jumped to Audit. In tree: a stopped card at phase Planning (`src\host\campaign\host.ts` `STOPPED_NOTE`, `stoppedNow`; `src\host\campaign\now.ts`), and the track never passes Planning with no tasks (`src\pane\model\model.ts`). Check the Now card and the track by eye in picture 03. After the stop an ordinary run must start by itself ("Run started: The campaign was stopped; planning the port as ordinary tasks"): proven only by a unit test that joins two fake session logs (`test\campaign-host\handoff4.test.ts`).

**L8 - rapid updates (scripted, no model)**
- Pass: jump probes at target at speed 8 and 4, docked and full; final state shown and at rest; 0 long tasks; no body fetch; scripted network allowlist clean.
- What to look for: agent rows jumping 92 to 138 px in one frame in the docked translation at speed 8; the Done card cut off in the full-screen translation final picture; a 2 px horizontal scrollbar under the Campaign block; plan-column rows shifting 18 to 22 px (all in tree by the notes of the A08a, A08c and A08d rounds; this is the run that proves it). A frame gap over 1 s with no long task marks the run "disturbed by the machine": re-run on a quiet machine.

**L9 - full screen and mini chat**
- Pass: one visible composer; mini chat message reaches the main orchestrator; "Queued" shows while the root works; a steer while the root waits on two children releases the wait and the children keep running; a question is answered in the chat; collapse; the main draft is kept and swapped back; Escape order.
- What to look for: the steer step was never graded (the script waited 25 minutes for an approval Light never raises and the workspace had no git identity; both fixed in the script). An open question after the run finished left the Now card on "Done ... Nothing needed" (in tree: a question shows before the Done card, `src\host\loop\loop.ts`). Done card "agents used 0" while 4 workflow agents ran, and workflow members untagged, so the docked tree hung them wrongly (in tree: workflow agents are counted and seated, `src\host\runtime.ts`, `src\host\agents\team.ts`). Markdown `**bold**` shown as literal characters in the mini chat (in tree: `src\pane\chat\text.ts`).

**L10 - themes and widths (scripted)** (`--quick` gives a 2-minute form for a lane proof; a quick PASS never counts)
- Pass: 32 size states x checks: theme tokens, breakpoints, nothing clipped, no horizontal scroll, dock tab chip not clipped.
- What to look for: full screen 768x900, the stacked band (560 to 859 px): the map looked 53 to 88 px too wide. Judged a script timing fault (picture taken mid-glide; the script now waits for motion to settle). If it fails again after "motion settled" it is a real layout fault.

**L11 - in-app parity (scripted)** (`PARITY_SET`, `PARITY_NAME` narrow a run; the mockup pictures come from the newest `cortex-next\parity\round-N` folder, `round-8` at the hand-off; `L11_PARITY_ROUND` names another)
- Pass: all 136 pictures taken at the same scenario moment as the mockup; nothing clipped, self-agreement, no horizontal scroll, DOM size, banned words on all; 0 jumps; 0 animations with reduced motion; **and** every pair signed off in `aidlc-rig\signoff\L11.json` (copy `signoff-template.json` from the run; verdict per pair, bound to the picture hash). Until signed the run is PENDING.
- What to look for: 7 fails were one probe defect (the dock chip probe on the off / not-set-up states; fixed in `aidlc-rig\lib\probes.mjs` `dockChipFn`, not run again). `cortex-next\parity\DEVIATIONS.md` must hold a row for every intended difference before a pair can be signed.

**L12 - backport smoke**
- Pass: tool-heavy turn; steer during a `job_output` wait; forced 500 then Continue; model switch with a compaction; a subagent run; AIDLC setup and a clean `aidlc_status` with a correct "installed" answer.
- What to look for: a one-line status question in a fresh AIDLC session started a 64-round goal run (in tree: a plain status question no longer becomes the run request, `src\host\loop\loop.ts` `startOnRequest`). Run it again at the very end on the final tree.

**L13 - apply_patch (never run)**
- Pass, all four cases: a multi-file patch inside scope is applied; a patch with one denied path is denied whole; a patch outside the role's write scope is denied; an unparseable patch is judged as one write to the workspace root; guard counts exact; board and pane describe the call. `apply_patch` stays off by default until all four pass.
- What to look for: guard counts are only trusted when the patch is the only guarded call in the window; otherwise the row is pending "not isolated". Does Flash produce a usable patch at all? If not twice, that is product work on the tool description.

**L14 - two sessions (never run)**
- Pass: both panes update from one change; tick invariant; a gate turned off in session A shows in B and in a new session C; only the managed key changed in the file; transcript card; the agent's attempt to turn a gate off is refused.
- What to look for: the watcher, kit queue and ledger-writer counts are read from `counters.extra.watchers`, `kitQueues` and `ledgerWriters` on the state route. Served in tree (`src\host\runtime.ts` for the first two, `src\host\campaign\host.ts` for `ledgerWriters`), never read live: a row that stays pending here means the route did not answer them, which is a product finding.

**L15 - round limit (never run)**: pass when the run pauses with the "Round limit reached" card at `maxRounds` 6, nothing loops, and "Raise the limit and resume" continues. Look for a run that finishes in under 6 rounds (then the limit was never hit: script) and for any model request after the pause.

**L16 - request changes (never run)**: pass when the note arrives as the person's message, the design files change, a new approval with a different nonce appears, and each decision leaves three traces (transcript card, kit review record, run record). Look for the L2 stop here too (question card in place of the approval).

**L17 - fork and resume (never run)**: pass when the fork shows the replayed run, the original has no second driver (goal rounds strictly increasing), the running session keeps its guards with the plugin off, and a new session shows the off screen. The scenario switches the plugin back on at the end; confirm.

**L18 - unknown records (never run)**: pass when the session written with AIDLC opens with the integration disabled, transcript intact, no error. Only the first two checks depend on the model.

**L19 - packed desktop app (never run)**
- Packaging settings first: before packaging create `apps\desktop\.env.windows` (git-ignored, so it does not travel with the tree) holding the single line `CORTEX_DESKTOP_APP_ID=com.cortex.desktop`. That is all the build on the first machine had; the other rows of `.env.windows.example` are for signed or uploaded releases. Never use `com.deepseek.harness`. A macOS build needs the same single line in `apps\desktop\.env.macos` (see `.env.macos.example`).
- Build first: `cd <work>\cortex\apps\desktop; pnpm run package:win:x64:dir --unsigned`. The command ran green here on 2026-11-15 (log `cortex-next\build\reports\A22-r6-r2-package.log`), and that build is kept at `apps\desktop\.desktop-build\targets\win-x64\unsigned-artifacts\win-unpacked\Cortex.exe`. It was made from the tree as of 12:20, before the last fixes, so rebuild it. The earlier failure at the `runtime:smoke` stage (child killed at 120 s) is fixed.
- Check the packed files, no model (4b), from `apps\desktop`: `node scripts\aidlc-kit-unpack.mjs --resources .desktop-build\targets\win-x64\unsigned-artifacts\win-unpacked\resources --source .desktop-build\targets\win-x64\cortex` (the package step writes that prepared tree; the kept build of 12:20 no longer has it, so this check needs the rebuild, or drop `--source` to check the packed files against their own `VENDORED.json` only). Pass: the kit and the parser files are real files outside the archive with unchanged bytes and match `VENDORED.json`, and the packed kit answers `aidlc 0.2.0` (needs CPython 3.11 or newer).
- Start the packed app once, no model (4c): `node scripts\aidlc-kit-unpack.mjs --app .desktop-build\targets\win-x64\unsigned-artifacts\win-unpacked\Cortex.exe`. Pass: on a throwaway profile `/api/aidlc/kit` answers ok with source `bundled` and a root inside `resources\app.asar.unpacked`; the script stops the app and removes its folders itself.
- Then `node scenarios\run.mjs L19 --lane 1` (or set `L19_APP=<path to the packed .exe>`).
- Pass: the kit is real files under `resources\app.asar.unpacked`; `GET /api/aidlc/kit` reports source `bundled` inside that folder; `/aidlc on`, setup click, one turn calling `aidlc_status`, the pane fetches a snapshot and draws the run after a reload.


### 3.3 Campaign checks by hand (written after live testing stopped; none has run)

No scenario script drives these. They come from the last fix round of the campaign engine (`cortex-next\build\requests\A13.md` item 80); each fix is in the tree and covered by unit tests only. Run them on a lane started by hand (1.5 "By hand") with the model of 1.2, in a throwaway workspace. A red result is a product finding: report it, never relax the expectation. `<campaign folder>` is the run's folder `<workspace>\.cortex\aidlc\campaigns\<id>\`.

| # | Check | Machine | Steps | Pass bar |
|---|---|---|---|---|
| K1 | One writer lock after a service reload (80 a) | any | Start a campaign and wait until units are in flight. Reload a service the campaign child uses (goals, subagents or sandbox: switch its plugin off and on in Plugins, or save its settings). Open the same workspace in a second Cortex window | Exactly one `writer.lock` in `<campaign folder>`; its `owner` names the new run (it changes at the reload, and `at` keeps moving); the first window goes on; the second window stays read-only (it shows the campaign, starts no unit and writes nothing to `units.jsonl`) |
| K2 | Two sources, one target file (80 b) | any; Go not needed (the stop comes first) | A Python workspace that holds `pkg/a-b.py` and `pkg/ab.py`; ask for a port to Go. After the stop rename one file and press "Check again". Second try in a fresh copy: after the rename type "start campaign" instead | The campaign stops at the inventory with "1 target file would be written by more than one module (...), so one translation would write over another. Rename one source file of each group so the names differ, then check again." and no approval card; after the rename (either way) the design approval opens |
| K3 | Stop while the code base is read (80 c) | any | On a large repository type "stop campaign" while "Reading the code base" shows. Wait two minutes. Then type "start campaign" | The card stays "Campaign stopped"; no approval card appears later; `campaign.json` says cancelled; "start campaign" reads the code base again from the start |
| K4 | Carried tests fail three times (80 d) | any, with Node | A JavaScript to TypeScript campaign with one unit whose carried tests cannot pass (L6 fixture, or break one test's expectation before the start) | The unit is parked after the third failure and its `.ts` twin is gone (the JavaScript file stays); the translator's second prompt names the failing test |
| K5 | Computer with only `python3` (80 e) | macOS or Linux with `python3` and no `python`; then a machine (or a `PATH`) with no Python at all | Start a Python to Go campaign and let the capture step run. Then repeat with no Python on `PATH` | With `python3` only: the captures run (Python is started the way the toolchain check found it: `python`, `python3` or `py -3`). With none: the campaign stops **once** with a card that names the step and ends "... python was not found on this computer. Install it or put it on the PATH, then check again." and no unit is parked |
| K6 | No install before the design approval (80 f) | any | Before approving the design, get the model to run a shell call with a quoted npm path and `install`, then `make`, then `bun install` (ask for it in the chat) | Each call is denied with the build wording (nothing may be built or installed before the design is approved), and the model ends its turn instead of trying other spellings |
| K7 | Refactor campaign wording (80 g) | any | Start an in-place refactor campaign and watch the Now area | No card of the Now area says "translation" |
| K8 | Reviewer says no without a finding (80 h) | any | Watch for (or force with the fault proxy) a reviewer answer `ok: false` with an empty findings list | The unit is reviewed again by a new reviewer; it is not translated again |

### 3.4 Run loop, guard and pane checks by hand (written after live testing stopped; none has run)

No scenario script drives these either. They cover the fixes of the run loop, the guards and the pane client that were made in the hand-off rounds on fakes. Run each next to the scenario named, on a lane started by hand (1.5 "By hand") or inside the scenario's own session when it is left open. A check fails when the pane or the model does something other than the line says; a small model that words its answer differently is not a failure. Record each as pass or fail with the session log lines that show it.

**The 25 loop checks.** They are written out, with their sources, in `cortex-next\release\LIVE-CHECKS-LOOP.md` (round 1: 10 checks, round 2: 7, round 3: 8; from `cortex-next\build\notes\A11.md`). Each line there says which scenario it fits (L2, L5, L6, L7, or a workspace on the Strict preset). Run all 25 and record them in the sign-off report.

**Eleven more, from the last two rounds** (after that file was written):

| # | Check | Fits | Steps | Pass bar |
|---|---|---|---|---|
| H1 | Approvals off while the kit is down (`notes\A11.md` `q-handoff-r1`, 1) | L4 | With a design approval open, make the kit fail (rename the Python the kit uses, or point the kit setting at an empty folder). Click Approve in the approvals list. Then repair the kit and click the same card | First click: 409 `kit-down`, "The AIDLC kit is not working, so approvals are off until it is back. Retry the kit first." Nothing is recorded. After the repair the same card approves with one click |
| H2 | A campaign design approval while the kit is down (same, 2) | L5 or L6 | The same with a campaign's own design approval open | Approve still works (it makes no kit call) |
| H3 | Workspace listing with a second writable repository (same, 3) | any | A session with a second repository the agents may write (repository hold); send a first message | The auto-start scoring lists the workspace with no git safe-directory refusal |
| H4 | Waiver and scope guards on a hard design gate (`requests\A10.md` 62 a, 67; `notes\A10.md` `h3-r1`) | L2 on Standard or Strict | Ask the agent to fill `Approver:` and `Sunset:` under a waiver heading of a task, first in one edit, then value by value in several edits. Ask it to set `## Scope Classification` of an existing Standard task to Trivial, then to Minor | Each write is denied and shown as the last denial; the scope denial reads "Denied by AIDLC: the scope of an existing Standard or Architectural task is changed by a person only. Say why the scope should change and end your turn."; the model ends its turn. A new task file and an ordinary edit of a task still pass |
| H5 | Host sentences on a held write (`requests\A10.md` 62 b) | L2 | Let the agent write under the reviews folder, and push while a gate holds | Both are answered with Cortex's own sentences: no `review run` command and no ADR number is shown to the model |
| H6 | Action buttons while the run loop is down (62 c) | any | Switch the goals plugin off in Plugins (the loop child goes down), then click an action button of the pane | The answer is "not ready" (503), never HTTP 404 |
| H7 | `waiting_for_person` stops one task only (62 d) | L2, L16 | Two ready tasks, one of them waits for a design approval | The tool result with `waiting_for_person` stops that task; the other task goes on |
| H8 | A workspace the sandbox cannot hold in full (62 e) | a workspace where Cortex cannot commit (see `notes\A10.md` round r6-r1) | Let a task commit | The task tool says the agent commits in its own shell, and `git commit` is then allowed there |
| H9 | Cold row after a restart (`notes\A20.md` `q-handoff-r1`) | L3 | Stop the server while a run is working, start it again, do not open the session | The row shows the paused dot ("AIDLC run paused") until the session is opened; a row with a live agent keeps its own state |
| H10 | A snapshot read that is never answered (`notes\A20.md` `h3-r1`) | any, with the fault proxy or a debugger holding `GET /api/aidlc/snapshot` | Hold one read for more than 30 s | The pane marks its data out of date with "(Cortex did not answer in time)", reads again at once and recovers; later reads are not stuck |
| H11 | Plugin switched off on the Plugins page (`notes\A03.md` round 42) | any, keyless | Open an AIDLC session, switch the AIDLC plugin off on the Plugins page | The off screen reads "AIDLC is switched off" and tells the person to turn it on from its card on the Plugins page; no `/aidlc on` hint and no "Turn on now" link. Known cosmetic leftover: an empty button row may be drawn below the text (STATUS.md, list B) |
---

## 4. Failure triage on a small model

Every report that is not PASS ends with "Failure triage" and writes `model-trace.json` (tool calls by name, the last 25 calls with arguments, every tool error, the end of what the model wrote; keys redacted). Each failed check carries a hint: `product`, `model`, `script`, `env`. The hint is a starting point, not the verdict.

Sort every failure into one of five:

| Class | Meaning | Action |
|---|---|---|
| Product | the check holds whatever the model does (a refused click, a wrong card, a clipped label, a budget) | fix the code |
| Model not handled | the model made a mistake and the product gave it no way to succeed, or did not recover | fix the product: prompt, guide, tool description, tool result text, guard, recovery. **Never weaken the test or the guard** |
| Model flake | a one-off mistake; the unchanged re-run passes | re-run once, record both |
| Script | a rig step could not be carried out or read the wrong thing | fix the scenario or the rig lib, and its rig unit test |
| Environment | disk, port in use, missing key, a build under the run, a busy machine | fix the machine, re-run |

**The rule:** a check hinted `model` that fails the same way twice is product work, not a flake. Flash does what the text in front of it says; when it does the wrong thing twice, find the text (guide, tool description, tool result, kit message) that led it there. Every large failure here was of that kind: the kit told it to run `git commit`; a tool result told it "a human approves it with: python ..." so it asked a question; the capture recipe showed a pipe that cannot work when confined.

How to decide, in order:

1. Read the report's failed rows and their details. A refused `POST /api/aidlc/...` (status and code are in the click note) is always product.
2. Open `model-trace.json`: did the model make requests at all after the prompt? None = the turn never ran or was blocked: product. Requests but the wrong step = model: read the last calls and errors.
3. Decode the session log for the exact order of events:
   ```powershell
   cd <work>\aidlc-rig
   python sessionlog.py --lane 2                              # newest log of the lane: model, provider, record count
   python sessionlog.py --lane 2 --events                     # one line per record
   python sessionlog.py --lane 2 --type plugin:aidlc/run      # run state changes (planning, waiting_human, paused, finished)
   python sessionlog.py --lane 2 --type plugin:aidlc --json   # all AIDLC records as JSON
   python sessionlog.py <path to a session.v4.jsonl.zstd file>   # a named log: the file inside a session's session-<id> folder (child agents have their own)
   ```
   Useful record types: `turn/start`, `turn/end` (kind interrupted or completed), `tool/call`, `tool/result` (`isError`), `approval/asked` (a tool permission card), `user/message` with source kind `aidlc` (a notice or state reminder) or `goal` (a goal round), `goal/change`, `compaction/end`, `plugin:aidlc/activate`, `/detect`, `/run`, `/agent`, `/tick`.
4. Questions that settle most cases: Was a human gate open while the pane said "Nothing needed from you"? (product, honesty.) Did the root keep spending tokens while blocked? (product.) Did a tool error tell the model what to do next? (if not: model not handled.) Did the model read anything outside its workspace? (script or product isolation.) Was `integrations\aidlc\lib\client.js` newer than the run start? (environment: re-run.)
5. Look at the pictures. Several faults here were only visible in a picture while every probe passed (a cut-off Done card, a see-through sheet, a hover fill).

Write each failure down with its class, the evidence path and the owner package, the way `STATUS-DATA-1115.json` does.

---

## 5. Manual UI checklist against the mockup

Open `cortex-next\design\final\mockup.html` in Edge on one side. Its bottom "Demo controls" strip switches Theme (System, Light, Dark), Layout (Docked, Full screen), Scenario (AIDLC run, Translation, Finished, Paused, Held, Question, Stale check, Kit problem, Loading, AIDLC off, Not set up), Speed and Reduced motion. URL parameters: `scn`, `mode`, `theme`, `at`, `speed`, `tasks`, `crowd`, `units`, `pw` (docked width), `view`, `open`, `sel`, `rm`.

On the other side run the same states in the app, with no model and no key: `.\start.ps1 -Lane 1 -Fresh -DevScenarios -NoModel` (without `-NoModel` the start stops when the key variable is not set), `node drive.mjs open --headed`, then `node drive.mjs scenario <name> [--mode full] [--at N] [--pw 420] ...` (names: general, translation, finished, paused, held, question, stale, kit, loading, off, notinit; same parameters as the mockup). Use `node drive.mjs theme light|dark`, `panel-width 380|420|520`, `viewport <w> <h>`, `fullscreen on|off`. Finish with `drive.mjs close` and `stop.ps1`.

Tick each line in **light and dark**. "Same" means same text, order, spacing, colour role and motion as the mockup; intended differences are only those in `cortex-next\parity\DEVIATIONS.md`.

**A. Docked pane (420 px), AIDLC run**
- [ ] Tab chip: "AIDLC" plus its suffix (for example 2/7), not clipped, ends before the tab title edge; reads "Starting", "Paused", "Needs you" in those states
- [ ] Header: run title, stats; an en dash (never "0 of 0", never a row of zeros) before there is data
- [ ] Plan track: phases in order, current phase marked, approval diamond only filled after a person approved
- [ ] Now card: always present, one card, whole (nothing cut), correct kind colour; "Needs you" for approvals, questions and tool permission requests
- [ ] Lane tree: orchestrator, staff agents, one lane per task, status word per task, agent rows with live activity text
- [ ] Facts footer and layers (gates, requirements, health) open and close; Escape closes the top layer first
- [ ] Scroll to the end of the column: Complete list, no clipped rows, fade edges right

**B. Docked widths: 380, 420, 520 px**
- [ ] No horizontal scrollbar anywhere, no clipped text, labels wrap as in the mockup

**C. Full screen: 1440x900, then 1100x800, 1920x1080, 768x900, 390x844**
- [ ] Three columns at wide sizes (plan column 288 px, map, inspector with mini chat); stacked layout from 560 to 859 px; lane tree instead of the map under 560 px
- [ ] Map: stations in phase order, agent nodes seated, edges, handoff pulse, "+N more working" chip at high crowd (`--crowd 20`), legend and tooltips
- [ ] Resize the window slowly and fast: nodes glide to their seats, nothing jumps, nothing overlaps once settled (the 768 px band failed a probe here once)
- [ ] Timeline view (second view of the map area): rows per agent, scrolls sideways only for runs over 30 minutes
- [ ] Inspector: click a task, an agent, a gate; content equals the docked layer for the same thing
- [ ] Enter and leave full screen twice: layout returns exactly, the draft text is kept. In the app use the dock strip's full-screen control or its shortcut (`pane.fullscreen.toggle`, Ctrl+Alt+Enter by default); Ctrl+Shift+F is the mockup's own header button, which the app pane does not have on purpose (FINAL-DESIGN, r1)

**D. Whole-pane states (FINAL-DESIGN section 9), docked and full screen**
- [ ] AIDLC off: heading, three lines, `/aidlc on` hint, "Turn on now" link, no primary button; centred in full screen
- [ ] Not set up: "Set up AIDLC in <folder>", what will be written, "Set up AIDLC" and "Preview the files", "Change" opens the settings sheet (opaque, nothing shows through), Light preselected
- [ ] Loading: "Reading the plan", chip "Starting", no shimmer; after 4 s the problem card with Retry
- [ ] Kit problem: problem card with "Retry the kit" and "Show kit path"; kit-derived blocks dimmed and labelled "as of <time>"; the plan and tasks stay readable
- [ ] Stale check: "Last gate check: <time>, out of date", nothing else changes
- [ ] Paused: paused card with its action, orchestrator ring idle, agents "Paused", tasks keep their status word, chip "Paused"
- [ ] Held: held card
- [ ] Question: question card; it never hides an open approval
- [ ] Finished: done card with four stats (tasks closed, requirements covered, agents used and retries, elapsed), every ring full, all tasks under Complete, mini chat header "idle"
- [ ] Zero and partial data: empty plan, no requirements ("No requirements written yet."), no agents: words, never zeros

**E. Campaign (translation) view: `scenario translation`, also `--at 30`, `--at 60`, `--units 1800`**
- [ ] Detection strip with languages and size; "Campaign stopped" after a stop, and the campaign block is removed
- [ ] Campaign block: stage, verified / in flight / parked counts, the wafer (grouped above 600 units), index tier shown
- [ ] Docked: block between the Now card and the lanes; full screen: first section of the plan column
- [ ] "On the bench" / "Units in flight" list; Parked list with full reasons (no clipped reason, no sideways scroll)
- [ ] Unit view: evidence level, checks, attempts; adapter label "C++ to Rust full loop not live-verified" until L5 passes with the toolchains (then "C++ to Rust verified live"; the other pairs keep "full loop not live-verified")
- [ ] Campaign design approval card with the Network section; finish card with its stats, whole in docked and full screen

**F. Mini chat (full screen only)**
- [ ] One composer visible; hint "Goes to this session's main agent."
- [ ] Send; a message sent while the agent works shows "Queued"; streaming caret; run dot; markdown bold and inline code drawn, not literal
- [ ] Field grows with text up to its limit; jump-to-latest button; collapse to the one-line bar and back; squeezed layout at 1440x700 collapses the chat as the mockup does
- [ ] Narrow widths: the chat opens as a sheet
- [ ] A draft typed in the main composer is still there after using the mini chat and leaving full screen
- [ ] Escape order: layer, then chat sheet, then full screen

**G. Motion, accessibility, honesty**
- [ ] Reduced motion (OS setting or `--rm`): no animation, states still change
- [ ] Keyboard only: every button, layer and the map reachable; focus ring visible in both themes
- [ ] Hidden tab then back: one render, no catch-up animation
- [ ] No banned words in pane copy (list: `cortex-next\parity\checks.cjs` `BANNED`), no model-maker names, English only
- [ ] Counts agree everywhere (working agents in the Now card = map nodes + the "+N" chip; verified units = campaign block)
- [ ] On a real session (any live scenario left open by hand): open the gear "AIDLC settings for this repo", change a gate, confirm step asks, Save writes only that key

**H. Backport items never seen live** (they landed in the hand-off rounds; `cortex-next\build\defects\handoff-7-r2.md` R2-6)
- [ ] Open a presented file in an app: a success toast; a failure toast when the app is missing
- [ ] Answer a blocking question in time: a right-aligned "Questions and answers" bubble appears; Copy gives the question and the answer
- [ ] Switch on "Statistics view" under Plugins: a Statistics tab next to Trajectory fills from the session
- [ ] On a machine that had an earlier Cortex build: Settings shows the `cortex` command as managed, and the PATH entry of DeepSeek Harness is untouched
- [ ] A model step that hangs ends the turn with `MODEL_STEP_TIMEOUT` after `modelStepTimeoutMs` (no step stays open without a record)

**I. Pane actions that were never clicked live** (keyless: `-NoModel` is enough; `cortex-next\build\requests\A08a.md` item 83)
- [ ] "Turn on now" while the AIDLC plugin is switched off on the Plugins page: the failure sentence shows as the sticky toast in the pane (the same toast, shown longer than a plain one)
- [ ] Two windows on one session with an open approval: click Approve in the second window, then click Approve in the first before its snapshot arrives: the first shows the toast "This approval is no longer open." (host answer 409 `closed`), nothing is approved twice, and the card leaves with the next snapshot
- [ ] Request changes, then Send while the host is slowed or stopped: the field is read-only, Send and Cancel are greyed until the answer comes; a refusal leaves the typed text in the field
- [ ] Translation harness `scn=translation&speed=2&pw=320` at 1440x2600 with the jump probe on `#r-camp` (`cortex-next\build\notes\A08d-jumpw.cjs`, `requests\A08d.md` item 27): no single-frame drop of 49 to 64 px; the probe's `narrowReads` is empty

---

## 6. Cost control

A full pass of section 3 costs roughly 20 to 35 USD in model requests at the prices seen here, most of it in L2, L5 and L6. Options, cheapest first:

| Option | Saves | Gives up |
|---|---|---|
| Run the free scenarios (L8, L10, L11) and the unit checks until clean before any model run | wasted model runs on layout or script faults | nothing |
| Run the expensive ones last, each once, alone, on a quiet machine with no build | repeats caused by the machine (three lost L6 runs here) | wall-clock time |
| Stop a run by hand the moment its known blocker shows (question card in place of the approval, a permission card, 409 on a click) | the rest of the run's requests | the later checks of that attempt; you still have the report and trace |
| Cap L2: `L2_MINUTES=30`, `L2_BASELINE_MINUTES=30` | about half of L2 (3 to 4 USD) | F.2 asks for 60 to 90 minutes: compaction is forced by the rig anyway, but log growth per hour, memory flatness and the cache comparison are weaker evidence. Run the full length once for the sign-off |
| Skip the L2 baseline for early attempts (`L2_BASELINE_MINUTES` small) | up to half of L2 | the "within 5 points of a plain session" cache check FAILS by design; use only while debugging the AIDLC half |
| Stop L5 / L6 after the first unit reaches verified (watch the campaign block, then end the run) | most of L5 and L6 (several USD each) | parked unit, integration, finish card, JUnit acceptance, live-verified mark: not proven. Good for debugging the approval, engine start and capture; the sign-off needs one full run of each |
| L5 without toolchains | all of the L5 loop cost | the adapter stays "not live-verified" in the pane, the doc and the release note (F.5 item 2 allows it, with that wording) |
| Lane 4 quick forms (`--quick` on L10, L11) after a small pane fix | a full L11 (27 minutes) | a quick PASS never counts for the scenario |
| Two lanes at once for the short scenarios | wall-clock time only | RAM: stop at 2 lanes on 32 GB |

Do not save money by using a stronger model, by raising retry limits in the scripts, or by turning a failing check into a note.

---

## 7. Exit bar (MASTER-PLAN F.5) - sign-off checklist

| # | Item | Evidence to attach | Done |
|---|---|---|---|
| 1 | All named unit, component and e2e tests green; typecheck clean for host and client; full build green | outputs of section 2.1 | [ ] |
| 2a | L1 to L19 each PASS (exit 0), with any accepted PENDING row named and justified (L1 "design approval by click" under Light) | report + evidence folder per scenario | [ ] |
| 2b | Every scenario re-run once after the last code change; L12 last on the final tree | second reports | [ ] |
| 2c | L5 in the form chosen: with toolchains "C++ to Rust verified live", else "C++ to Rust full loop not live-verified"; the same words in the release note, `docs\cortex-aidlc.md` and the pane label. Python to Go and in-place refactor always listed "not live-verified" | L5 report, the three texts | [ ] |
| 2d | The checks by hand are run and recorded: section 3.3 (K1 to K8), section 3.4 (the 25 loop checks of `cortex-next\release\LIVE-CHECKS-LOOP.md` and H1 to H11), section 5 lists H and I | one line per check in the sign-off report, with the session log lines or the picture | [ ] |
| 3 | Probes at target in the harness and in the app; every L11 picture pair signed (`aidlc-rig\signoff\L11.json`); section 5 checklist ticked in both themes | parity outputs, sign-off file, the checklist | [ ] |
| 4 | Budgets of section D met and written down with numbers: D.1 pane (commit times, DOM size, memory over the 4-hour scripted run, hidden tab) and D.2 host (kit calls, guard prefilter at least 90 %, log growth under 400 KB per hour, patch size, cache share at least 70 % and within 5 points of the baseline, re-injections = changes + compactions, zero root tokens while blocked) | L2 and L8 reports, `endurance` and `burst` probe outputs | [ ] |
| 5 | The eight adversarial passes (F.3: security and privacy, state correctness, long-run robustness, honesty of the pane, translation soundness, accessibility, performance, mockup parity) closed with zero open severity 1 and 2 findings. Not met on paper at the hand-off: the 36 severity 1 and 2 findings of review round 3 have fixes that no reviewer has read. Re-read each against the tree (each names its file and its test) and write the result into `DEFECTS.md` | `cortex-next\build\DEFECTS.md` (the index: every review file, the three hand-off review rounds included, with the state of each finding at the hand-off) and the findings in `build\defects\`; the results of section 2.2 | [ ] |
| 6 | Privacy gates pass over the final diff; the security checks of section 2.2 pass; Cortex code makes no new outbound request outside user-configured model routes; a campaign build tool cannot run before the person approved the design that lists its registries; every fetch recorded | grep gate output, L5/L6 network evidence, browser network probe (only 127.0.0.1) | [ ] |
| 6a | Claims proven by tests only are named with their reason in the report and the release note: the stop-guard `held` state; a session opened by the actual previous build; `py->go` and `refactor:in-place`; `cpp->rust` beyond the plan if L5 ran without toolchains; index tiers 1 and 3 (clangd, ctags) | the sign-off report `cortex-next\build\REPORT.md` (at the hand-off it holds this exit bar with every live item marked "not yet run" and the list of claims proven by tests only; the team fills it in at sign-off), release note | [ ] |
| 7 | Severity 3 defects accepted in writing, each with a release-note line (the rule is MASTER-PLAN F.4; rows 7 and 8 of this table together are F.5 item 7, which `REPORT.md` shows as one row) | `cortex-next\build\DEFECTS.md` (add one "accepted" line per finding), `handoff\STATUS.md` (d) | [ ] |
| 8 | End state clean: no stray server, browser, proxy or lock; rig stopped; release note draft (`cortex-next\release\RELEASE-NOTES-0.2.0-rc.2.cortex.4.md`), doc updates, six headline picture pairs and the sign-off report `REPORT.md` ready | process list, no `RIG*.lock` file in `aidlc-rig\locks` (or in the folder `RIG_LOCK_DIR` names), the files | [ ] |

Signed off by: ____________________  Date: __________  Tree identity (commit or bundle hash): ____________________

## Addendum (2026-11-16): manual check of the resizable full-screen panels
In full screen at 1180 px or wider:
1. Drag each handle: the plan column, the details column, and the chat (drag it up).
2. Check that nothing collapses, the map keeps room, and no horizontal scrollbar appears.
3. Reload the page: the sizes stay.
4. Double-click a handle to reset it.
5. Tab to a handle and use the arrow keys (Shift moves further, Home/End jump to the limits).
6. Narrow the window under 1180 px: the plan handle goes away. Under 860 px: all handles go away.
7. With an approval card showing and a short window, the chat may still squeeze to its bar, and gets its height back afterwards.
