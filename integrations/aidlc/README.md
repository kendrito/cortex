# Cortex AIDLC

Runs Cortex sessions under the AIDLC lifecycle: a file-based development process kept in the workspace's `aidlc/` folder, with requirements, a plan, tasks under `aidlc/tasks/`, review records and eight gates (G-REQ through G-AUD). The AIDLC kit judges the lifecycle; this integration orchestrates the work, runs the kit's checks and draws the AIDLC pane.

User documentation: [docs/cortex-aidlc.md](../../docs/cortex-aidlc.md) (kit lookup order, Python, how the kit touches git, settings, per-repo settings, commands, tools, guards, long runs, approvals and their limit, campaigns, updates, desktop app).

## What is in this package

- `kit/`: the AIDLC kit (0.2.0), vendored byte-identical from one kit commit. `kit/VENDORED.json` records the commit and the SHA-256 of every file; `kit/LICENSE` is its MIT notice. Re-vendor with `node scripts/vendor-kit.mjs --from <kit checkout> [--ref <commit>]`; never edit the copy.
- `vendor/tree-sitter/`: the `web-tree-sitter` runtime and the C, C++ and Rust grammars for the campaign indexer (MIT; hashes and licences in its `VENDORED.json`). Read from disk only.
- `src/contract/`: the data contract between host and pane.
- `src/kit/`: finding the kit and Python, the allowed kit commands and their exact arguments, the runner.
- `src/snapshot/`: reading the lifecycle files in TypeScript and merging the kit's results.
- `src/host/`: the host plugin: projections, scheduler and watcher, routes, commands, tools, guards, the per-repo settings (`config.ts`), the long-running loop (`loop/`), the agent team (`agents/`) and campaigns (`campaign/`).
- `src/campaign/`: the campaign engine, indexer ladder, search, ledger and pair adapters.
- `src/client/`, `src/pane/`: the client plugin and the pane.

### Graphify

`vendor/graphify` carries Graphify 0.8.13 and everything it needs, so `aidlc install graphify` downloads nothing: it checks that the bundled copy runs. `aidlc graphify update .` builds the code graph and `aidlc graphify query "<question>"` asks it.

- It runs on Windows x64, Linux x64, and macOS arm64 with Python 3.11 to 3.14. The compiled language parsers are the unchanged package-index files; they are unpacked once, after their checksums match, into a per-user folder (`AIDLC_GRAPHIFY_CACHE` overrides it). Where application control blocks unsigned libraries in user folders, allow that folder or point the variable at an approved one.
- It never connects to the internet. The cloud AI, media download, GitHub, and git-hook modules are left out; `add`, `clone`, `extract`, and the per-tool installers are refused; generated pages carry their scripts inline; and a guard refuses every outside connection in Graphify's processes.
- Entity matching uses a small plain-Python helper instead of numpy, scipy, and rapidfuzz, with identical results.
- `scripts/vendor-graphify.py` assembles the folder from files already on the machine; `VENDORED.json` records every checksum and licence. `scripts/kit-overlay` holds Cortex's versions of the two kit files that used `pip`; `vendor-kit.mjs` applies them and stops if the kit changes those files.

## How it is built

For the team taking the package over. The design it follows is not in this repository; this section is the short form.

**Two channels from host to pane.**

- *Records.* Five plugin records in the session log, each at most 16 KiB and ignorable by a Cortex without AIDLC: `plugin:aidlc/activate`, `run`, `agent`, `detect` and `tick`. They are appended only through `ctx.aidlcRecords` and hold small facts (on or off, the run and its state, agent tags, a detection), never file contents.
- *The body.* Everything else the pane shows (workspace, kit, config, the Now card, plan, requirements, tasks, approvals, campaign, health) is built by the host and fetched: `GET /api/aidlc/snapshot?session=<id>&since=<rev>`. A `tick` record only says "the body changed" with the new `rev` and the blocks that moved; the pane then fetches the patches since the `rev` it holds. `epoch` names one host start: a reader with another epoch, or with a `rev` older than the ring of the last 32 patches, gets the full body.

**Three projections.** `aidlc` (`src/host/projections.ts`) folds the five records with the contract's `foldLive` into `AidlcLive`; the view is the state, and it is not on the session list. `aidlcRun` is the small run state the session list rows carry. `agentActivity` (`src/host/agents/activity.ts`) is the live agent tree of every session. The host folds; the client reads the folded views and composes them with the fetched body into one `AidlcSnapshot` (`src/client/feed.ts`). The pane only ever sees that snapshot.

**Core and registries.** The core is `src/host/runtime.ts` (sessions, routes, guards, commands, tools), `hub.ts` (one `WorkspaceHub` per workspace root with one watcher set and one kit queue, and one `SessionPublisher` per session whose body was asked for), `scheduler.ts` (the kit queue: coalesced `status` and `resume`, one `check` per changed gate) and `publish.ts` (the patch ring and at most one tick a second). Everything else plugs in through `registries.ts`: routes, guard rules, model tools, command verbs, write scopes, refresh hooks, projections, Now and approval providers, and context builders. The loop (`loop/`), the agent team (`agents/`) and campaigns (`campaign/`) are entry modules called as `apply(ctx, registries)`; they add behaviour by registering, never by editing the core.

**The run child (loop, agent team, campaigns) and its four services.** The core needs only the services in `inject` of `src/host/index.ts`. The three entry modules run in a Cordis child that also injects `goals`, `subagents`, `sandbox` and `sandboxPolicy` (`WAVE8_INJECT`). Cordis waits for all four together: with one missing, the pane, the read routes, the guards and the tools still work, but no run starts. The seven action routes (approve, request changes, resume, retry the kit, setup, settings save, stop campaign) are mounted from the start, without a handler until the run child is up: that is why a POST to one answers 503 `not-ready`, `GET /api/aidlc/state` says `entries: false`, and 10 s after the plugin applied the log names the services Cortex does not provide (`watchEntries` in `src/host/runtime.ts`).

**How the loop and the campaign host talk.** Both run in that child and share the run records. Outside the registries they meet in two leaf modules (each imports only types, so either side can import it without an import cycle). The first is `src/host/loop/campaign-link.ts`, a typed link per host that each side fills and reads:

- the done check, set by the campaign host: "is this campaign done?", asked before the loop writes a `finished` record for a campaign run. The G-VAL waiver is an approval of the loop whose finished record carries the exact waiver note;
- the terms digest, set by the campaign host: what the campaign design approval covers, part of that approval's fingerprint, so changed terms retire the open card;
- `personTurnedOff`, set by the loop: whether the person switched AIDLC off, so a detection does not switch it on again;
- `startAfterCampaignStop`, set by the loop: after "stop campaign" the campaign host asks the loop to go on with the work as an ordinary run;
- machine-read run notes: after a restart both sides rebuild a pause, a stop or a take-over from the run record. The reason is the record's optional `code`, with the exact words of `note` as the fallback for records written before `code` existed. Stored sessions depend on those words: add a new note, never reword one.

The second is `src/host/campaign/approval.ts`: two per-host entries that the campaign host sets (`registerCampaignApprovals`, `registerCampaignViews`) and the loop reads: the design approval handler (`campaignApprovalHandler`: the loop's approve and request-changes routes hand a campaign design decision to the campaign host) and the view lookup (`isCampaignView`: is this session only a view of a campaign that another session or window drives?). Besides the two links, each side imports plain functions and constants from the other directly: the campaign host takes `fence` (`loop/actions.ts`), the approval trace notes (`loop/ports.ts`), the fork notes (`loop/cards.ts`), `askBorderlineWith` (`loop/index.ts`) and `hostGoals` (`loop/wire.ts`); the loop takes the goal block codes and messages of `campaign/goal.ts`. These carry no state. State that both sides share belongs in a link module.

**Who switched AIDLC off is worked out in three places.** "The person switched it off" is folded from the activation records and the `/aidlc on|off` commands by `foldLive` in `src/contract/live.ts` (which gives `active` and `mode` but does not keep who switched it off), a second time by `foldSwitch` in `src/host/loop/detect.ts` (with its own read of the stored log), and a third time by `userOff` in `src/host/runtime.ts` (this host start only). A change to how an activation is recorded has to be made in all three. The follow-up that removes the copies: a field `AidlcLive.offBy` (`'user' | null`) set by `foldLive`, after which `foldSwitch` and `userOff` go.

**Durable and memory only.** Durable: the records in the session log; the lifecycle files in the workspace's `aidlc/` folder; a campaign's folder `.cortex/aidlc/campaigns/<id>/`; `<Cortex home>/aidlc/host-state/<hash>.json` (per workspace: the newest gate results, the guard counters, and each session's run activity: the child agents seen and the token totals, `SavedActivity` in `src/host/persist.ts`); `<Cortex home>/aidlc/review.key`. Memory only, gone with the host: the single-use tokens (nonces) of approvals, setup and settings saves; the loop memory (`RunMemory`: step windows, retries, what the reminder last said), which is rebuilt from the records; the patch ring (a new `epoch` makes every pane fetch the full body once).

**`pane/model` is built for the host too.** `scripts/build.mjs` writes `lib/<path>.js` for every host-side source and leaves the browser code to `lib/client.js`, with one exception: `src/pane/model/` goes to both, because the host words the Now cards with the same `copy.ts` the pane uses. Keep that folder free of React and browser imports.

**Records parity.** `src/contract/records.ts` is an identical copy of the record shapes in `packages/experimental/aidlc-records/src/payloads.ts` (the package that declares the plugin records to Cortex). `test/contract/parity.test.ts` fails when the two differ: change both in one edit.

**Known debt.** Three files are far larger than the rest, each around one class: `src/host/loop/loop.ts` (about 3,900 lines, class `LoopHost`), `src/host/campaign/engine.ts` (about 4,700) and `src/host/campaign/host.ts` (about 2,400). They were not split, because a split of this size cannot be proven without live runs. Do not split them before you have live runs to compare. The natural cuts, once you do:

- `LoopHost`, each part a class over `RunMemory` with the host and the goal port: (1) start and restart (`start`, `startNow`, `startOnRequest`, `startAfterStop`, `onAgentCreated`, `restart`, `pauseFork`, `drivesOwn`); (2) gates and finish (`countGateFailures`, `finish`, `completedEarly`, `campaignNotFinished`, `campaignNotDone`, `ownOpenWork`, `reopen`, `doneCardOf`); (3) pauses and self-healing (`onGoalChange`, `afterDisarm`, `heal`, the `pauseFor...` methods, `trackStall`, `checkStall`, the kit wait); (4) permission and question handling (`onPermission`, `humanGates`, `designWaitRefusal`, `trackApprovals`, `watchOutside`, `contribution`); (5) the reminder (`reminderPart`, `reminderNow`, `inject`). Start with (5): it has the fewest ties.
- `engine.ts`: (1) the stages (inventory, design, plan, start, integration, done); (2) the unit loop (pump, claim, `driveOne`, failures, parks, returns); (3) capture and golden (capture, the null check, harness runs, the golden hash, the oracle); (4) integration and the final check (suite runs, G-VAL, the report, JUnit, `markDone`).
- `campaign/host.ts`: (1) load, consent and views; (2) the guard and the write scopes; (3) the body contribution and the cards; (4) commands, routes and the stop and start path.

Two smaller follow-ups of the same kind: `AidlcLive.offBy` (above), and moving the two entries of `src/host/campaign/approval.ts` into the link of `campaign-link.ts`, so that the loop and the campaign host meet in one module.

## Behaviour to keep when changing it

- **Nothing is written without consent.** Setup and upgrade preview first: `/aidlc init` and `/aidlc upgrade` list what would be written and write nothing; `/aidlc init apply`, `/aidlc upgrade apply` or **Set up AIDLC** in the pane write. A mode change from the settings layer previews first as well: the **Before saving** step lists the files the kit would add (the kit's `init --mode` as a dry run), and only **Confirm and save** runs `init --mode`, then `upgrade --apply`. A preview that fails shows the kit's message and saves nothing.
- **Guard mapping.** Shell tools reach the kit's guards as `Bash` / `PowerShell` with their command, file tools as `Write` / `Edit` with their absolute path. `apply_patch` gets one kit verdict per affected path (Add File -> `Write`, Update File and Delete File -> `Edit`, a Move target -> `Write`); any deny denies the whole call, and a patch that cannot be parsed is judged as a write to the workspace root. A TypeScript prefilter skips the Python guard only for calls that cannot match the kit's rules; guards fail open (counted and shown in the pane) when the kit is unavailable.
- **Cortex's own denials**, for the main agent and every subagent: calls to the pane's action routes, reads or writes of `.credentials.yaml`, and writes to `aidlc/aidlc.config.toml` (the per-repo settings change only from a person's click in the pane).
- **Kit commands.** Only `--version`, `status`, `resume`, `check`, `init`, `upgrade`, `resolve --check`, `migrate --to <profile>`, `log prompt|response`, `review status`, the review guards (`guard`, `push-guard`, `stop-guard`) and, from a person's click on an approval, the kit's own approve and answer commands are ever run. `src/kit/args.ts` refuses anything else and never passes `--force`; `init` always passes `--agent generic`. Commands that reach the network or a model are never run.
- **Isolation.** Python runs with `-I -S -B -X utf8`, `PYTHONDONTWRITEBYTECODE=1` and `PYTHONNOUSERSITE=1` in Cortex's scrubbed environment. The kit always runs from its located folder, never from the copy setup writes into a repository, and a kit inside the session workspace is refused.
- **Not set up means no kit call.** Before `aidlc/aidlc.config.toml` exists, the scheduler and the status, resume and check paths skip the kit (`scheduler.ts` `installed`) and the push guard is not asked, so kit errors on a fresh repo never open the circuit or block setup.
- **Routes** take a session id and derive the workspace from the live session, never from the request. Approvals, setup and settings saves also need a single-use token held in host memory.
- **Packaged app.** `kit/` and `vendor/tree-sitter/` are unpacked from the desktop archive and checked after packing (`apps/desktop/scripts/aidlc-kit-unpack.mjs`); the code rewrites an `app.asar` path segment to `app.asar.unpacked` before it uses a path.

## Build and test

```sh
npm ci --ignore-scripts
npm run typecheck
npm run build
npm test            # the TypeScript suites under test/, then the client suite
node scripts/build-dev.mjs   # the stand-alone pane harness: .cache/dev, with .cache/dev/probe-network.mjs
```

`node scripts/build-dev.mjs` is not part of `npm run build`. The local rig, the parity probes and the live scenarios L8, L10 and L11 read `.cache/dev`, so run it before any of them. The mockup comparisons (`test/pane-shell/tokens.spec.ts`, `test/pane-shell/contrast.spec.ts`) read `cortex-next/design/final/mockup.html` in a folder beside the checkout and are skipped, not failed, when that file is not there: a green run without it has not compared the pane with the mockup.

The kit suites run the vendored kit and need Python 3.11 or newer and git; they fail rather than skip without them. Inside the Cortex repository, `pnpm run build:integrations` installs, links and builds this package with the other built-in integrations.
