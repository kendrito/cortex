# Cortex next: master plan

Written 2026-11-13 by the orchestrator. Inputs read: `maps/ui.md`, `maps/runtime.md`, `maps/aidlc-kit.md`, `maps/translation.md`, `design/FINAL-DESIGN.md` (r1, r2), `design/final/mockup.html` (function inventory), `design/final/NOTES.md`, `design/final/REVIEW-R2.md`, `upstream/BACKPORT-PLAN.md`, `aidlc-rig/RIG.md`. Checked in the code: kit lookup (`integrations/aidlc/src/core.ts:89 locateKit`, `host.ts:37 kitCandidates`), the right-sidebar tab slots (`ui-sidebar-right/src/client/contract/slots.ts:59,73`), the projection registry (`session-projection/src/index.ts:233-320`), the integration manifest (`integrations/aidlc/package.json`), the kit layout and `pyproject.toml`, and the toolchains on this machine. **Final version**: the eight investigator answers (Q1 to Q8) are folded in (section H), and the fifteen gaps found by the completeness critic are closed (section J). No question is open.

Nothing in the Cortex checkout was changed to write this. Nothing is committed or pushed at any point of the build.

---

## Executive summary (for the owner)

**What you get**

1. **Every good upstream update since dsh-v0.2.1-rc.2**: 184 firm takes in 26 batches (B01 to B26), plus 14 optional low-value ones in a final sweep batch (B27). DeepSeek tool calls stop failing on quirks, long runs get cheaper (prompt cache kept), "Continue" after a provider failure, long sessions stay fast and stop getting stuck, goals survive a restart. Telemetry, accounts, hosted services and anything that weakens privacy stay out.
2. **AIDLC as a first-class part of Cortex.** The kit ships inside Cortex (no separate clone). A live pane on the right shows the plan, requirements, tasks, each task's eight gates, and a live diagram of the agents. It goes full screen with a small chat to the main orchestrator. Everything updates the moment it happens; nothing polls.
3. **Long-running work that keeps going.** AIDLC drives the session through the phases by itself, stops only where a person is required (design approval, a question, a failed hard gate it cannot fix), and picks the run up again after a restart.
4. **Translation campaigns, detected automatically.** Ask for "port this C++ to Rust" (or a repo-wide refactor) and Cortex says it detected a campaign, inventories the code read-only, plans it unit by unit, and translates each unit with evidence: compiles, matches the original on recorded inputs, reviewed. Units it cannot prove are parked behind a bridge, never passed off as verified.

**How the pane works.** Docked: one column with a plan track, one "Now" card that always says what is happening and what is needed from you, then a tree of tasks with their gates and agents. Full screen: plan on the left, the agent map in the middle (orchestrator, tasks with gate rings, agents in fixed seats that never jump), Now card, inspector and mini chat on the right. A Timeline view shows who did what and when. The real pane is held to the approved mockup by porting the mockup's own layout code and running the same jump and truncation probes against it (target 0).

**How translation mode works.** A scorer reads your message and the workspace (no button, no model call unless the score is borderline). At 0.70 or more it announces the campaign in the chat and the pane with a one-click "Stop campaign". Stages: inventory, design (mapping rules, behaviour policy, unsafe budget; your one approval), plan (units in dependency order, skeleton first), per-unit loop (capture, translate, compile and repair, equivalence, review), integration. A ledger on disk survives restarts and feeds the pane. Code is cut into function-level units with real parsers (tree-sitter grammars for C, C++ and Rust, shipped inside Cortex, offline), and the indexer's accuracy is measured against a hand-checked C++ corpus before it is trusted. Search inside a campaign is keyword search (BM25) over symbols and code; semantic (vector) search is left out of this version on purpose: it needs a local embedding model of 100 MB or more, or sending code to a hosted one, and the call graph plus keyword search already answer "who calls this" and "where is this defined" exactly. It is listed as a follow-up, local only.

**How the build runs.** A directing orchestrator, Opus builders in one shared checkout with no commits, a reviewer on every diff, and cheap runner agents for all builds, tests and live runs (one live run at a time). Eleven waves, numbered 0 to 10. The AIDLC parts that touch no upstream file (contract, kit vendoring, pane model, pane components on a stand-alone harness, detection, translation engine core) start now, in parallel with the backport (this replaces the backport plan's older rule that AIDLC waits for all backport waves; E.1 says how the two stay apart). Rough time: 52 to 65 hours of agent wall-clock, so 2 to 3 days of continuous running, limits permitting. The pane is visible on the stand-alone harness after wave 2 and inside Cortex after wave 7.

**What you must decide (defaults are chosen; the build does not wait, except that question 1 is asked again when the build starts)**

1. **Rust and C++ compilers (your own example, so this one is asked, not assumed).** This machine has no `cargo`, `rustc`, `g++` or `clang++`. The build asks you this at its start and again when wave 7 ends; the answer is needed before wave 8. If you install rustup and a C++ compiler (about 15 minutes, your action, Cortex installs nothing), the full C++ to Rust loop is proven live. If not, C++ to Rust ships proven only up to the plan plus a simulated toolchain in tests, and Cortex says so in three places: the release note ("C++ to Rust full loop not live-verified"), the AIDLC doc, and a label in the pane's campaign block ("Not yet verified on a real toolchain in this build"). The same label and note cover Python to Go and in-place refactor campaigns, which have no live run in this build either way unless you ask for one. The full verified loop is proven live on JavaScript to TypeScript in every case.
2. **Kit licence notice.** The kit's `pyproject.toml` says MIT but the kit repository has no LICENSE file. Default: ship an MIT text naming "AIDLC contributors" beside the vendored kit and list it in the third-party notices.
3. **A workspace that has no AIDLC files yet.** Default: detection, inventory and the plan draft run without writing anything; the pane asks once ("Set up AIDLC and continue", about 250 files) before the first lifecycle file is written.
4. **The two open gates from the backport plan**: the pi-ai 1.3.0 tarball audit before install, and switching `apply_patch` on (default: on only if its own live scenario L13 passes on Flash 1017 with AIDLC active; otherwise it stays off and the release note says so).
5. **Desktop app.** The desktop packaging has carried none of the integrations (AIDLC, memos, progress board, skills manager) since they were added; the only desktop build on disk is older than them. Default: this build fixes the packaging so the packed app ships AIDLC and the bundled kit, proven by one packed-app check. Say so if the desktop app is out of scope and only `cortex web` and the CLI matter.
6. **Parser grammars.** Function-level units need real parsers. Default: the integrator downloads four pinned files once (the tree-sitter runtime and the C, C++ and Rust grammars, MIT, about 5 MB together), checks their hashes and licences, and they ship inside Cortex; nothing is downloaded at run time. If you say no, C and C++ fall back to the built-in outline scanner, the pane labels the index "Outline (approximate)", and the accuracy bar of A07 still has to be met.
7. **Campaign builds download dependencies.** Compiling a Rust, Node, Go or Python target can pull packages from that language's public registry. Default: the campaign design you approve lists the registries it will use; when a lock file or vendor folder exists the build runs offline; you can force "offline only" in that same approval. No download happens before the approval.
8. **Other tools' names inside kit files.** The kit is copied unchanged, and some files it installs into a workspace mention other agent products. Default: Cortex installs with the neutral `generic` adapter only, never shows such names in its own pane text (kit messages are neutralised before display), and files a request with the kit to drop those mentions. The files in your workspace are the kit's documents and stay as the kit wrote them.

One limit you should know: a browser page or another Windows user cannot press "Approve" for you, but an agent running as your own Windows user could, with effort, forge the app's sign-in cookie (Cortex's sandbox confines writes, not reads). The build blocks the easy routes and makes every approval visible in the chat and in the kit's record; closing it fully is a sandbox change outside this effort and is listed as a follow-up.

Defaults recorded elsewhere in this plan (section G) need no answer.

---

## A. Architecture of first-class AIDLC

### A.1 Shape

```
workspace files (aidlc/**, docs/**, .cortex/aidlc/**)      vendored kit (Python, read-only)
        | fs watch (debounced)                                   ^ single-flight CLI calls
        v                                                        |
  AIDLC host plugin (integrations/aidlc, host side) -------------+
   snapshot builder (TS parsers + kit status/resume/check)  loop driver (goals)   campaign engine
        | durable facts only: plugin records `plugin:aidlc/*` (ignorable, small) through ctx.aidlcRecords
        v
  projections: `aidlc` (root session: on/off, run, detect, team tags, rev)   `agentActivity` (every session, folds existing events only)
        | control stream, one frame per committed event {sessionId, seq, changes[]}
        v
  client: PaneSource = projections + GET /api/aidlc/snapshot?since=rev (file-derived body, patch or full)
          + subagentCatalog + status   ->  derive() pure model  ->  React pane
```

Two channels, on purpose (Q7):
- **Durable facts** go in the session log: activation, run state, agent tags, detection, and a tiny "something changed" tick. They are written as **plugin records** (`plugin:aidlc/...`, envelope flag `ignorable: true`), never with `Session.append('aidlc/...')`: an unknown non-ignorable event type makes a saved session refuse to reopen. Ignorable records are skipped by every reader that does not know them, so a session stays readable by an older Cortex build (rollback safe), by the SDKs and by export. `SessionEventMap`, the generated known-event list, the persistence catalog and the SDK snapshots are not touched.
- **File-derived data** (plan, requirements, tasks, gates, health, campaign body) never enters the session log. It is rebuilt from the workspace on demand, held in host memory, and fetched by the pane when the projection's `rev` moves. One loopback round trip; no polling; no log growth; nothing to replay when a session opens.

All AIDLC code stays in the integration `integrations/aidlc` (a stand-alone npm project that the web bundle links and always loads), except one tiny package the plugin-record rule requires: `packages/experimental/aidlc-records` (`@cortex/experimental-aidlc-records`), which declares the five record types and provides the `aidlcRecords` service that appends them (only code under `packages/experimental/` may call `appendPluginRecord`; `scripts/verify-plugin-record-callers.ts`). No new core slot, no new remote method, no new remote event.

Wave 0 proves the one assumption this rests on with a 30-line spec: a projection's `apply` receives a plugin record both live and after the session is reopened. If that fails, the fallback is known to work: declare the same five types as released `SessionEventMap` members in `packages/aidlc/aidlc-session`, rerun `gen-persistence-catalog`, add the v4 acknowledgement record under `docs/persistence-changes/` and update the TypeScript and Python SDK snapshots. The payloads and the rest of the plan do not change.

The proof is not run once and trusted. B16 (wave 2) rewrites the projection registry and the control frames, and B19 (wave 3) changes fork and resume, so the same spec (extended with "after fork" and "after resume" once B19 is in) is a gate **after wave 0, after wave 2, after wave 3 and in the wave 6 checklist**. The fallback stays available until wave 7 starts, because no host code is written against the records before then. Cost if it is triggered late (wave 2 to 6): about 3 to 4 hours (move the five declarations, regenerate the persistence catalog, write the acknowledgement record, update two SDK snapshots, delete the records package and its two integrator rows); nothing in the pane, the contract payloads or A10 to A13 changes. What is lost is rollback safety: sessions written by this build would no longer open in the previous build, and the release note would have to say so.

### A.2 Source layout (new; the three existing files `core.ts`, `host.ts`, `client.ts` are replaced only in wave 7)

```
integrations/aidlc/
  kit/                      vendored kit (A.6)
  src/contract/             shared types and constants, written first, then frozen
  src/kit/                  locate, python probe, runner (single flight, timeouts, env scrub)
  src/snapshot/             TS parsers, per-task gate derivation, builder, diff
  src/detect/               intent scorer (general auto-start and campaign)
  src/campaign/             pure engine: index, graph, plan, ledger, evidence, junit, adapters/
  src/host/                 plugin: index, projections, watcher, scheduler, routes, tools, commands, guards
  src/host/loop/            long-running loop, gate runner, approvals, restart
  src/host/agents/          agentActivity projection, role tags, spawn helper, child guidance, write scope
  src/host/campaign/        binds the engine to subagents, toolchains, build lock
  src/pane/model/           pure view model (ported from the mockup)
  src/pane/components/      React components
  src/pane/styles/          injected sheet (tokens, base, per component)
  src/pane/motion/          height and FLIP controller, shared clock
  src/pane/chat/            mini chat
  src/pane/dev/             scripted scenarios (fake event source)
  src/client/               registration: tab type, chip title, auto-open, badge, card, real PaneSource
  dev/                      stand-alone harness page (dev only, not in `files`)
  scripts/                  build.mjs, build-dev.mjs, build-test.mjs, vendor-kit.mjs
  test/                     node --test suites per folder, fixtures
```

### A.3 Host side

**Snapshot builder.** Two tiers, so the pane is live even when Python is slow or absent.
- Tier 1, TypeScript only, zero spawns: parse `aidlc.config.toml` (profile, mode, gates, paths, `design_precondition`), `plans/*.md` (status, milestones, task table, overview), `tasks/**/task-*.md` (H1 title parsed by the host, so the kit's BOM bug does not matter; status, type, scope, requirements, design refs, dependencies, sub-tasks with checkbox counts, acceptance), `task-tracker.md`, the requirements folder (REQ headings), `reviews/*.md` (verdict, seal fields), `agent-handoffs/*.json`. Runs on every debounced change.
- Tier 2, kit authority: `status --format json` and `resume --json` (about 0.9 s each) for blocking findings, human next steps, milestones, drift, uncommitted files; `check --gate <key> --format json` per gate for findings. Results are merged over tier 1 with their own `as_of`.
- Per-task gates are derived: `check` findings grouped by `location` (task file or its review record), `resume.tasks[].blocking`, review state per reviewable gate, plus `running` (a host check is in flight for that gate, or a tagged agent is working it) and `waiting` (`blocking.human_step`). A finding the host cannot attribute to a task goes to `health`, and that task's gate stays `unknown`, never `pass`.
- Gate ids map to kit keys in one table (`G-REQ` to `intake` ...); the `aidlc_check` tool accepts either (fixes gap 4 in `maps/aidlc-kit.md`).

**Watching.** One watcher set per AIDLC-active workspace (shared by sessions on the same root): `fs.watch` on `aidlc/` (recursive where the platform supports it, per-directory otherwise), the requirements and design folders from `[paths]`, and `.cortex/aidlc/campaigns/`. Events are coalesced: 300 ms debounce, 2 s maximum wait. Backstops because watchers can be flaky or unsupported: a refresh at every `turn/end` of the root and of tagged children, after every `/aidlc` command and action route, and after every gate check. No timers otherwise.

**Scheduler.** One queue per workspace. `status` and `resume` are single-flight and coalesced (a change during a call schedules exactly one more). `check` runs per gate, only for gates whose inputs changed, after 5 s of quiet, never two at once, cancellable, cached with a fingerprint (git HEAD plus the newest mtime of the gate's inputs). A full `check` runs only at task close-out, at run finish, and on "Retry".

**Publishing.** The builder holds the current body per session plus a ring of the last 32 patches. A new body is diffed block by block (tasks and requirements by id). Only if something changed does the host bump `rev`, store the patch in the ring, and append one `plugin:aidlc/tick {rev, blocks}` record (about 80 bytes; at most one per second per session). The `aidlc` projection folds the five record types into a small state (`AidlcLive`, A.4), keeping object identity for untouched parts. The pane fetches the patch for `since = its rev`; the host answers with the chained patches from the ring, or with a full body when `since` is older than the ring or from an earlier host start (`epoch` differs). Registration follows B16 exactly (Q3): `const handle = await ctx.sessionProjections.register({ key: 'aidlc', stateSchema, init, apply, stateVersion: 2, wire: { viewSchema, view, summary: false } })`; the handle is retained and read with `handle.stateOf(session)`; the key's entry in `SessionProjectionMap` carries the `SessionProjectionSummaryExcluded<>` mark; host-side reactions use `ctx.sessionProjections.onEventChanged`. `agentActivity` registers the same way with `summary: false`. Every record payload is validated on read (plugin records are kept only best-effort across a format migration) and capped at 16 KiB.

**Live agent tree.** Per `maps/runtime.md` section 7, verified against the code map: every subagent is its own child Session; the parent's durable `subagent/catalog` record gives the edge; every live session's projection changes already reach the browser on the control stream. The host therefore registers one small per-session projection, `agentActivity` (status, current tool and a short activity sentence, counters, last end, last error), folded from that session's own events (`turn/start`, `step/start`, `tool/call`, `tool/result`, `todo/write`, `turn/end`, `compaction/*`, `llm/retry-started`). Activity text is built by `describeTool(name, args)` from arguments only, truncated to 120 characters, never file contents. The root's `aidlc` snapshot carries only tags per child id (`team.live[]`: role, station, attempt, retryOf, handoffFrom) and the capped history (`team.history[]`, 300 segments). The client joins catalog edges, `agentActivity`, `tokenUsage`, `modelSelection`, `subagentTiming` and the session status store. A session counts as a child only when `origin === 'subagent'` (B19, #7039). Child catalogs are read with the `prepareCatalog` pattern (B10, #7932).

**Children are guided, not only guarded** (gap 5): on `agent/created` for a descendant of an AIDLC session the host attaches the read tools (`aidlc_status`, `aidlc_resume`, `aidlc_task`) and a short role guidance section, and enforces the role's write scope in `tools/pre-execute`.

**Long-running loop** (`maps/runtime.md` section 8; goals are the engine).
1. Start: the session becomes AIDLC-active by a `plugin:aidlc/activate` record (manual `/aidlc on`, or auto, see A.8). The host appends `plugin:aidlc/run {state:'running'}`.
2. Drive (goal API per Q5; every call takes the live `Agent` and, except create, the compare-and-set `GoalRef {id, revision}` from the last `GoalView`): the host calls `ctx.goals.create(agent, { objective, maxGoalRounds })` once per run. If a goal already exists and is not complete (`GOAL_ALREADY_EXISTS`), the run adopts it when it is the run's own (id stored in the run record) and otherwise does not start a second driver: the pane says the session already has a goal. `maxGoalRounds` is sized to the plan (tasks x 12, minimum 64, capped by the `maxRounds` setting) and raised with `edit` when the plan grows. `goal-round-driver` queues a round whenever the root is idle and its children are done. **The round prompt is hard-coded in the driver and fenced by content equality, so the plugin does not try to change it and the driver is not patched.** The objective is one short, stable sentence ("Carry the AIDLC run forward: read the AIDLC context, do the next ready task, stop when the run is finished or a person is needed."); it is never edited per round (each edit bumps the revision). The per-round AIDLC state travels where the model already looks, in two parts chosen so the cached prompt prefix (B05: #6606, #6986, #6958) is not broken and the transcript is not flooded after B08 (#7830 turns context injections into visible "Injected context" rows):
   - **Stable section** `aidlc:guide` in the system prompt: the rules, paths, tool list and role guidance. It changes only on activation, setup, upgrade or a config change, so it sits inside the cached prefix. Cap: 1,500 tokens.
   - **State reminder** `aidlc:resume`: one late reminder of at most 200 tokens (phase, next ready task = first pending task whose dependencies are complete, failing gate with its top finding). It is injected **only when that triple changes** (compared by hash), after compaction, and on resume or fork; never per step and never per round when nothing moved. It is placed after the conversation prefix, not inside the system prompt, so a change costs only the tail. It renders as one collapsed "AIDLC state" row; consecutive changes inside one turn coalesce to one row.
   - Everything else (task bodies, findings lists, the plan) is pulled by the model with `aidlc_status`, `aidlc_resume` and `aidlc_task`, never pushed.
   - Cortex-local `ProcessActivity` maps gain the `context` kind (BACKPORT section 6, #7830). Budgets and their live assertions are in D.2.
   When `roundsStarted` reaches the `maxRounds` setting (512) the host does not raise the cap again: the run goes to `paused` with the Now card "Round limit reached (512 rounds)" and the actions "Raise the limit and resume" (adds 256, a person's click only) and "Show task". Nothing loops silently at the cap.
3. Gates: the host, not the model, runs the gate for a task when its files settle, records the result in the snapshot, and the next round sees it. A failed automatic gate loops (retry counter per task and gate; after 3 failed attempts of the same gate the run goes to `paused` with the finding in the Now card).
4. Human gates: design approval, a kit run checkpoint, an orchestrator question. The host calls `ctx.goals.block(agent, ref, { code: 'aidlc-gate', message })` (host-only method, allowed only from `active`; the reason is stored durably), sets `run.state = 'waiting_human'` and fills `now` and `approvals`. Tasks that do not depend on the gate keep running only if the plan allows; otherwise the session is idle and costs nothing.
5. Resume: the approve route runs the kit's human command under the person's git identity, then `ctx.goals.resume(agent, ref)` (allowed from `blocked`, `paused` and `active`+disarmed; it refuses when `roundsStarted >= maxGoalRounds`, so the host raises the cap with `edit` first when needed). "Request changes" posts the note as a user message and resumes. The goal service does not check who calls `resume`, so the rule is ours: `resume` is called only from the approve and resume routes, the `/aidlc resume` command and the restart path below, never from a model tool.
6. Self-healing: the host listens to `goal/activation-changed`. A disarm caused by a model error or max-tokens is re-armed automatically with backoff (30 s, 2 min, 10 min; at most 3 per hour); after that `run.state = 'paused'` with the error and a Resume button. A user abort or pause is never overridden.
7. Stop guard: kept, with a per-task backoff (one steer per task per 10 minutes) and a visible `held` state.
8. Restart (Q5, with #7768 from B19): a goal that was mid-round comes back as `phase: 'active', activation: 'disarmed'` with the same id and revision, the interrupted round counted in `roundsStarted`, and no round runs until someone resumes it; blocked, paused and complete goals keep their phase. The goal service needs the live agent, so the restart path runs on `agent/created` for a session whose folded `aidlc` state has `run.state` in `running | waiting_human`: the host rebuilds the body from disk, marks in-flight one-shot children as interrupted (their tasks return to ready, their history segment ends with `failed`), and, if `autoResume` is on (default) and no human gate is open, raises `maxGoalRounds` if the cap is reached and calls `ctx.goals.resume`. Otherwise the pane shows Paused with Resume. If the session controller lets a host plugin open a session at start (the A11 worker checks `ctx.sessions`), the host opens sessions with a running run itself, at most three, newest first; if not, the run continues the moment the session is opened and its row shows the paused dot until then. L3 proves whichever holds. Campaigns fold their ledger (B.5).
9. Finish: full check, `ctx.goals.complete(agent, ref)`, `plugin:aidlc/run {state:'finished'}`.
10. Campaign runs use the same single goal, but the unit loop is owned by the host engine, not by goal rounds; B.4a defines the goal state per campaign stage.
11. Continue after a provider failure (B24, #7358): self-healing (step 6) runs first. When it gives up, or when the conversation itself is marked continuable, the `paused` Now card carries a "Continue" action that calls the session's own continuation path (the one the main chat's Continue uses, read from `conversationContinuation`) and then `ctx.goals.resume`. The pane never invents its own retry.
12. Steering while the root waits on its agents (B04, #6052): upstream released a steer only for `job_output` waits. When the root is waiting on subagents (its own wait tool, or `waitForChildren` in the round driver) and a person's message arrives from the main composer or the mini chat, the host releases that wait so the message is admitted at the next step boundary instead of after every child has finished. Children keep running. A12 owns it.

**Failure handling that never blocks a session.**
- Every kit call has a timeout (status and resume 30 s, per-gate check 120 s, init 180 s) and runs off the turn path. A failure sets `kit.ok = false` with a reason, keeps the last results labelled "as of", and raises the `problem` Now card. Three failures in a row open a circuit for 60 s; "Retry the kit" closes it.
- Guards keep the existing fail-open rule, but every fail-open is counted in `health.guards.failOpen` and shown at once (no 15 s poll).
- A TypeScript prefilter skips the Python guard for tool calls that cannot match (shell text with neither a human-only review or run action nor a push or merge; write paths outside the reviews folder). Anything that might match still goes to the kit. `apply_patch` gets one verdict per affected path (B20 follow-up).
- Turning the plugin off mid-session no longer drops guards for running AIDLC sessions: the session keeps its own `active` state until its run ends or the person turns it off for that session.
- The pane's client plugin is optional at boot; if it fails to load the app shows a notice and works without the pane (B01, #7733).
- A snapshot build error never throws into the session: it is caught, counted, and reported in `health.errors[]`.

### A.4 Data contract (TypeScript, `integrations/aidlc/src/contract/`; frozen after wave 0)

```ts
// contract/snapshot.ts
export const AIDLC_CONTRACT = 1
export type GateKey = 'intake' | 'design' | 'planning' | 'implementation' | 'validation' | 'integration' | 'deployment' | 'audit'
export type GateId = 'G-REQ' | 'G-DES' | 'G-PLN' | 'G-IMP' | 'G-VAL' | 'G-MRG' | 'G-DEP' | 'G-AUD'
export type GateMode = 'hard' | 'soft' | 'off'
export type GateStatus = 'pass' | 'warn' | 'fail' | 'pending' | 'running' | 'waiting' | 'skip' | 'unknown'
export type TaskStatus = 'pending' | 'in_progress' | 'review' | 'complete' | 'abandoned'
export type RunState = 'running' | 'waiting_human' | 'held' | 'paused' | 'finished' | 'cancelled' | 'failed'
export type Iso = string            // UTC ISO 8601
export type Reason = { code: string; message: string }   // why a block is null

export interface Finding { level: 'error' | 'warning' | 'info'; message: string; location: string | null }
export interface GateDef { key: GateKey; id: GateId; label: string; state: GateMode }
export interface TaskGate {
  key: GateKey; id: GateId; state: GateMode; status: GateStatus
  top: Finding | null; findingCount: number            // full list via /api/aidlc/task
  source: 'check' | 'resume' | 'review' | 'derived'; as_of: Iso | null
  attempt: number; previous: { status: GateStatus; message: string; at: Iso; attempt: number }[]
}
export interface Review { gate: GateKey; state: 'missing' | 'unsealed' | 'approve' | 'blocked' | 'stale'; verdict: string | null; sealed_at: Iso | null; mode: 'human' | 'headless' | null }
export interface Task {
  id: number; file: string; title: string
  type: string | null; scope: string | null; priority: string | null; milestone: string | null
  status: TaskStatus; since: string | null; commit: string | null
  requirements: string[]; design_refs: string[]; depends_on: number[]; deps_complete: boolean
  subtasks: { id: string; title: string; done: number; total: number }[]
  acceptance: { done: number; total: number }
  gates: TaskGate[]                                     // always 8, lifecycle order
  blocking: { gate: GateKey; message: string; human_step: boolean } | null
  reviews: Review[]
  handoff: { agent: string; role: string; commits: number; tests_run: number } | null
  tracker: { row: boolean; ticked: boolean }
  module: string | null                                  // campaign: module id this task stands for
}
export interface Requirement { id: string; title: string; file: string; tasks: number[]; covered: 'passed' | 'failed' | 'static' | 'not_run' | 'unknown' }
export interface Milestone { name: string; due: string | null; tasks: number[]; complete: number; members: number; overdue: boolean }
export interface Approval { id: string; nonce: string; kind: 'design' | 'checkpoint' | 'question' | 'setup'; task: number | null; gate: GateKey | null; run: string | null; node: string | null; question: string | null; options: string[]; command: string | null }
export interface NowCard {
  key: string; kind: 'working' | 'approval' | 'question' | 'held' | 'paused' | 'problem' | 'done'
  title: string; detail: string; ask: string | null; at: Iso
  refs: { label: string; path: string }[]
  actions: { id: 'approve' | 'request-changes' | 'answer' | 'show-task' | 'resume' | 'continue' | 'raise-limit' | 'show-error' | 'retry-kit' | 'show-kit' | 'setup' | 'open-summary'; label: string; primary: boolean; approval?: string }[]
  stats: { label: string; value: string }[]              // done kind only
}
export interface AgentTag {                              // team.live[]: tags only; status comes from the tree
  agentId: string; role: string; display: string         // spec id, display name
  glyph: 'plan' | 'code' | 'data' | 'test' | 'review' | 'security' | 'translate' | 'integrate'
  station: string | null                                 // "task:42" | "module:<id>" | null (staff)
  gate: GateKey | null; attempt: number; retryOf: string | null; handoffFrom: string | null
  unit: string | null
}
export interface AgentSegment { agentId: string; role: string; display: string; station: string | null; from: Iso; to: Iso | null; outcome: 'running' | 'done' | 'failed' | 'moved'; parent: string | null; retryOf: string | null }
export interface TeamEdge { from: string; to: string; kind: 'spawned' | 'handoff' | 'review'; at: Iso }
export interface Detect { kind: 'translation' | 'refactor' | 'general'; pair: { from: string; to: string } | null; lines: number; files: number; score: number; signals: string[]; reversible: boolean; at: Iso; stopped: boolean }

export interface AidlcSnapshot {
  v: 1; rev: number; at: Iso
  session: { id: string; active: boolean; mode: 'auto' | 'manual'; campaign: 'translation' | 'refactor' | null }
  workspace: { root: string; name: string; installed: boolean }
  kit: { ok: boolean; version: string | null; source: 'setting' | 'env' | 'bundled' | 'none'; python: string | null; warning: Reason | null; as_of: Iso | null }
  config: { profile: string; mode: string; design_approval: 'off' | 'status' | 'record'; gates: GateDef[] } | null
  run: { id: string; kind: 'general' | 'translation'; state: RunState; phase: GateKey | 'approval' | null; started_at: Iso; ended_at: Iso | null; retries: number } | null
  now: NowCard | null
  plan: { file: string; title: string; status: string; progress: { complete: number; members: number }; milestones: Milestone[]; next_milestone: { name: string; due: string | null } | null } | null
  requirements: Requirement[] | null
  tasks: Task[] | null                                   // plan order; ids are stable keys
  done_count: number
  approvals: Approval[]
  team: { live: AgentTag[]; history: AgentSegment[]; edges: TeamEdge[]; registry: { id: string; name: string; role: string }[] }
  detect: Detect | null
  campaign: Campaign | null                              // contract/campaign.ts, FINAL-DESIGN 12.2 verbatim
  health: {
    check: { result: 'passed' | 'failed' | 'stale' | 'running' | 'never'; as_of: Iso | null; head: string | null; failing_hard: GateKey[]; gates: Partial<Record<GateKey, 'PASS' | 'WARN' | 'FAIL' | 'SKIP'>> }
    uncommitted: number; tracker_drift: number[]
    guards: { failOpen: number; denied: number; lastDenial: string | null }
    stopHeld: string | null; errors: Reason[]
    unavailable: Partial<Record<'config' | 'plan' | 'requirements' | 'tasks' | 'campaign', Reason>>
    activity: { events: number; agents: number; tokens: number }
  }
}
```

```ts
// contract/records.ts  (durable; plugin records, ignorable, each <= 16 KiB; declared in PluginRecordMap by
//                        @cortex/experimental-aidlc-records and appended only through ctx.aidlcRecords)
export interface AidlcRecords {
  'plugin:aidlc/activate': { on: boolean; by: 'user' | 'auto'; reason: string | null }
  'plugin:aidlc/run':      { id: string; kind: 'general' | 'translation'; state: RunState; phase: GateKey | 'approval' | null; goal: string | null; note: string | null }
  'plugin:aidlc/agent':    { op: 'tag' | 'end' | 'move' | 'handoff'; tag?: AgentTag; agentId: string; outcome?: 'done' | 'failed'; to?: string | null; from?: string }
  'plugin:aidlc/detect':   Detect
  'plugin:aidlc/tick':     { rev: number; blocks: BodyBlock[] }      // "the body changed"; data is fetched, not logged
}
export type BodyBlock = 'workspace' | 'kit' | 'config' | 'now' | 'plan' | 'requirements' | 'tasks' | 'approvals' | 'campaign' | 'health'

// projection 'aidlc' (root session), stateVersion 2, wire summary: false. The view is the state.
export interface AidlcLive {
  v: 2; active: boolean; mode: 'auto' | 'manual'; started: boolean
  campaign: 'translation' | 'refactor' | null
  run: AidlcSnapshot['run']; detect: Detect | null; team: AidlcSnapshot['team']
  rev: number                                            // newest body revision announced by a tick
}
// AidlcSnapshot (above) = AidlcLive fields (session, run, detect, team) + the fetched body (every other block).
// The real PaneSource composes the two; the pane and the fake source only ever see AidlcSnapshot.

// GET /api/aidlc/snapshot?session=<id>&since=<rev|-1>  ->  SnapshotResponse
export interface SnapshotResponse { epoch: string; rev: number; full: AidlcBody | null; patches: SnapshotPatch[] }
export type AidlcBody = Omit<AidlcSnapshot, 'session' | 'run' | 'detect' | 'team'>

export interface SnapshotPatch {
  v: 1; rev: number; base: number; at: Iso
  set?: Partial<Omit<AidlcBody, 'v' | 'rev' | 'at' | 'tasks' | 'requirements' | 'campaign'>>   // whole-block replace
  tasks?: { order?: number[]; upsert?: Task[]; remove?: number[] }
  requirements?: { upsert?: Requirement[]; remove?: string[] } | null
  campaign?: CampaignPatch | null                       // totals, modules upsert, units run-length edits, active, parked, evidence
}

// contract/agents.ts
export interface AgentActivity {                         // projection 'agentActivity', every session
  v: 1; status: 'idle' | 'running' | 'completed' | 'failed' | 'interrupted'
  current: { tool: string | null; text: string; since: number } | null
  steps: number; toolCalls: number; startedAt: number | null; endedAt: number | null; lastError: string | null
  recent: { text: string; at: number }[]                 // last 12, for the Agent layer
}
export interface AgentNode {                             // client-assembled
  id: string; parentId: string | null; depth: number; label: string
  status: 'provisioning' | 'running' | 'waiting' | 'idle' | 'completed' | 'failed' | 'interrupted'
  activity: AgentActivity['current']; recent: AgentActivity['recent']
  steps: number; toolCalls: number; tokens: number; model: string | null
  startedAt: number; endedAt: number | null; lastError: string | null
  tag: AgentTag | null; children: AgentNode[]
}

// contract/pane.ts  (the only door between the pane and the app; the fake source implements the same face)
export interface PaneInput { snapshot: AidlcSnapshot | null; tree: AgentNode | null; session: { id: string; title: string; running: boolean; modelLabel: string | null }; host: { fullscreen: boolean; visible: boolean; reducedMotion: boolean } }
export interface PaneSource { get(): PaneInput; subscribe(onChange: () => void): () => void }
export interface PaneActions {
  approve(a: Approval): Promise<ActionResult>; requestChanges(a: Approval, note: string): Promise<ActionResult>
  answerInChat(): void; resumeRun(opts?: { continue?: boolean; raiseLimit?: boolean }): Promise<ActionResult>; retryKit(): Promise<ActionResult>
  stopCampaign(): Promise<ActionResult>; setup(preview: boolean): Promise<ActionResult | SetupPlan>; turnOn(): void
  openFile(path: string): void; openAgent(agentId: string): void
  fetchTask(id: number): Promise<TaskDetail>; fetchDoc(path: string): Promise<string>; fetchRequirement(id: string): Promise<RequirementDetail>; fetchUnit(id: string): Promise<UnitEvidence>
}
export type ActionResult = { ok: true; rev: number } | { ok: false; code: string; message: string }
```

Contract rules: derived data only; every kit-derived block has `as_of`; a block the host could not compute is `null` with a reason in `health.unavailable`; strings from workspace files are plain text; no names or emails from `team.json`; human-only kit commands appear only in `approvals[].command` and are shown only when the approve route is unavailable; sizes are capped (titles 200 characters, findings 400, at most 400 tasks in the snapshot with the rest counted, history 300 segments, activity sentence 120 characters).

### A.5 Event and update protocol

1. Host change, then diff, then the patch goes into the ring with `rev = last + 1`, `base = last`, and one `plugin:aidlc/tick` record is appended. At most one tick per second per session (coalesced); `run`, `agent` and `detect` records are appended at once because they are small and drive motion. `rev` continues from the folded state after a restart; `epoch` is a random id per host start.
2. Fold of the projection (pure, in the integration, no import from core): an event counts only when `event.ignorable === true` and its type is one of the five names; payloads are validated and a bad one is skipped and counted. The same fold still reads the old `command/run` and `command/done` records, so sessions made before this build keep their on/off state; `stateVersion` goes to 2 with a normalizer for the old three-field state.
3. Wire: the existing control stream (the snapshot is not folded from `aidlc/snapshot` session events as FINAL-DESIGN 12.1 says; see `parity/DEVIATIONS.md` entry 1). After B16 (#7587) it is one frame per committed event: `{ type: 'projection', sessionId, seq, changes: [{ key, val }] }` (a missing key means unchanged), after one `baseline` frame per connection. The client applies each change with `store.apply(key, val, seq)`; the pane reads `useProjection('aidlc')` for the on-screen session and `useSessions(s => s.projectionsBySession)` for descendants' `agentActivity`, `subagentCatalog`, `tokenUsage`, `modelSelection`, `subagentTiming`. Sessions that are no longer live are read once with the projections remote.
3a. Body fetch (client, inside the real `PaneSource`): when `AidlcLive.rev` is newer than the body in hand, one `GET /api/aidlc/snapshot?session&since` runs (single flight; a newer rev arriving meanwhile schedules exactly one more). Patches are applied in order when `epoch` matches and `patches[0].base` equals the rev in hand; otherwise `full` is used. A failed fetch keeps the old body, marks it stale in the facts line and retries on the next tick or after 5 s, whichever is first, three times. First paint and every reconnect use `since=-1`. The fetched body is never written to the session log or to browser storage.
4. Client: frames arriving in the same animation frame produce one `PaneSource` notification. Per-agent activity text is throttled to one change per 250 ms (latest wins) inside the source, so components never see the burst.
5. Actions: POST route, returns `{ok, rev}`; the pane disables the button until a snapshot with `rev >= returned rev` arrives (or 10 s, then it shows the failure). The pane never patches its own state.
6. Lazy routes (GET, same origin, session-scoped, paths confined to the workspace's AIDLC and docs folders): `/api/aidlc/task`, `/api/aidlc/doc`, `/api/aidlc/requirement`, `/api/aidlc/campaign/unit`.
7. Action routes (POST): `/api/aidlc/approve`, `/request-changes`, `/run/resume`, `/kit/retry`, `/campaign/stop`, `/setup`. What protects them, stated honestly (Q6). Every `/api` route sits behind one gate: the Host/Origin fence (stops other sites and DNS rebinding), then the HMAC-signed, HttpOnly, SameSite=Strict session cookie (stops other OS users and plain local callers, which get 401). There is no per-route auth, and a process running as the same OS user can read the cookie secret from `CORTEX_HOME/.credentials.yaml`, because the sandbox confines writes only. So HTTP auth alone does not keep a determined agent out. The plan therefore does this:
   - Verdicts are never taken from the client. An approve call names an open approval; the host re-reads the kit's state, checks the approval is still open and its inputs unchanged, and runs the kit's own human command. Gate results always come from the kit.
   - Each open approval has a one-time `nonce` held in host memory only (never in the session log, model context, tool results or logs), sent to the browser in the fetched body, rotated on use and on restart. It stops replays and double submits.
   - Guards deny, for the root and every child: shell or tool text that targets `/api/aidlc/` action paths, and reads of `.credentials.yaml` under `CORTEX_HOME` by the file and shell tools (text and path match; best effort, counted in `health.guards.denied`). The kit's own review guard still denies human commands to agents.
   - Every approval leaves three traces a person sees: a system card in the transcript ("Design approved from the pane, 14:02"), the kit's approval record under the person's git identity, and a `run` record. A forged approval cannot be silent.
   - Residual risk, recorded in the release note: an agent that deliberately forges the cookie. The real fix (deny sandboxed reads of `CORTEX_HOME`, or move the secret to the OS keystore) is outside the AIDLC integration and is listed as a follow-up.
   The harness approval service is not used for these gates: under approval policy `never` (the danger-full-access preset) it rejects every ask before it is shown, which would auto-reject design approvals. This supersedes BACKPORT section 6 row #6650/#5609 for gate approvals only; orchestrator questions still use the B11 question composer in the main chat (E.4).

### A.6 The vendored kit

- **Where**: `integrations/aidlc/kit/`, laid out exactly like a kit root so the CLI path stays `kit/aidlc/cli`.
- **Form**: a source-tree copy, not a wheel (Q1). The kit finds itself with `Path(__file__).parents[3]` and accepts that folder only if `aidlc/aidlc.config.toml`, `aidlc/templates/` and `aidlc/adapters/` exist; the wheel's package-data list misses `agents/`, `packs/`, `workflows/`, `schemas/`, `evals/README.md` and `adapters/**/*.tmpl`, and `init` skips missing sources without an error, so a wheel would install a silently incomplete lifecycle.
- **What is vendored** (allowlist in `scripts/vendor-kit.mjs`, exactly what `init`, `upgrade` and the kit-side fallbacks read): `aidlc/cli/**` (without `__pycache__`); `aidlc/aidlc.config.toml` (kit marker and `upgrade`'s version source; it is the kit's own development config and is never copied into a workspace); `aidlc/README.md`, `process-flow.md`, `standards.md`, `profiles.md`; `aidlc/core/**`; `aidlc/templates/**`; `aidlc/adapters/**` (all of it, including `*.tmpl` and the harness-profile files that kit-side fallbacks read; Cortex installs with `--agent generic` only, pinned in one constant; the kit's default is another adapter, so the flag is always passed and a test fails if any kit call that takes `--agent` omits it. The other adapter folders are vendored only because the kit refuses a kit root without `aidlc/adapters/`, its `adoption.plan` lists the folder as a unit (the completeness test compares that list), and `harness_profile.py` reads two profile files from it; they are never selected); `aidlc/examples/conftest.py`, `examples/project-magnum/`, `examples/walkthrough/`, `examples/reference-stack/`; `aidlc/agents/README.md` and `agents/defaults/**`; `aidlc/packs/**`; `aidlc/workflows/**`; `aidlc/schemas/**`; `aidlc/evals/README.md`; `aidlc/prompt/README.md`; the root `pyproject.toml` (licence and version evidence only).
- **Never vendored**: `aidlc/tasks/`, `aidlc/plans/`, `aidlc/reviews/`, `aidlc/agent-handoffs/`, `aidlc/prompt/` except its `README.md`, `aidlc/team.json` (holds a real name and email), `aidlc/task-tracker.md` (`init` writes a fresh one from a constant), `aidlc/evals/cases/`, the repo root `aidlc.config.toml`, and root `docs/`, `prompts/`, `scripts/`, `tests/`, `.claude/`, `.github/`, `AGENTS.md`, `CLAUDE.md`, `CHANGELOG.md`. None is a runtime source. A test greps the vendored tree for email addresses and for the excluded paths and fails on a hit; the vendored examples and the kit config are read by the reviewer once for names.
- **Completeness test**: because missing sources are skipped silently, a real-kit test calls the kit's `adoption.plan(kit, tmp, mode)` for `governance`, `assisted` and `orchestrated` against the vendored tree and against the full kit and requires the same file list; a second test runs `init --agent generic` into a temp folder from the vendored copy and asserts `core/gates.yml`, `templates/task.md`, `agents/defaults`, `packs`, `schemas` and the config exist.
- **Known kit defects that Cortex works around, not patches**: the install manifest's `kit_version` is empty (no `VERSION` file), so the "lifecycle files are older" hint compares `kit_version` in the workspace config with the bundled kit's config; `upgrade` never refreshes `agents/defaults`, `workflows/defaults`, packs or schemas (project-owned rule wins), so Health says so instead of promising it. The vendored kit is byte-identical to its source commit; fixes go to the kit repository and arrive by re-vendoring.
- **Maker names** (the kit is byte-identical and 54 of its vendored files name other agent products). Four measures. (1) A02 real-kit test: run `init --agent generic` for the three modes into temp folders and record every written file that names a maker (case-insensitive list kept in one constant: the two maker product names and their company names) in `kit/NAMES-REPORT.json`; the same test greps the JSON of `status`, `resume`, `check` and `doctor` on a fresh generic workspace and fails on a hit there, since that text reaches the pane. (2) Host-side neutraliser `src/snapshot/neutral.ts`, applied to every kit string the pane shows (findings, human next steps, kit error text, problem cards, kit-written titles): product names become "the agent", adapter ids become "agent adapter"; file paths are data and are left intact. Unit test over the recorded kit JSON plus a fuzz of the names list. (3) The banned-words probe also runs in L1, L4 and L6 against real kit output, not only scripted scenarios. (4) The report goes to the kit repository as a request (selective adapter copy, neutral wording in generic templates); workspace files are the kit's documents and are not rewritten by Cortex, because a rewrite would make `upgrade` treat them as project-modified (owner decision 8).
- **Handoff adapter value**: `aidlc_handoff` writes `adapter: "generic"` (one of the kit's three values), not `cortex`. A02's real-kit test writes a handoff with that value and requires `resume --json` and a full `check` to accept it; the Cortex role and agent label travel in the handoff's free-text fields.
- **Provenance**: `kit/VENDORED.json` = `{ name, version, sourceCommit, vendoredAt, files: { path: sha256 } }`. A unit test recomputes the hashes.
- **Licence**: `kit/LICENSE` (MIT, "AIDLC contributors", per `pyproject.toml`; owner decision 2) and a row in the third-party notices through the generator's input (integrator request, the generated file is not edited by hand).
- **Packaging, web and CLI**: `package.json` `files` gains `kit`. From a checkout the integration is reached through the web bundle's `link:` dependency, so the kit is on disk as plain files.
- **Packaging, desktop** (Q2; owner decision 5). Today no integration reaches the packed app: `integrations/*` is not in `pnpm-workspace.yaml`, `apps/desktop/scripts/prepare-package-set.ts` packs workspace members only and treats `@cortex/aidlc` as a registry package, the web bundle's tarball keeps the `link:` spec, and the only desktop build on disk predates the integrations. Package A22 fixes it for all five integrations:
  1. `prepare-package-set.ts`: after the workspace closure, pack each built integration listed in `scripts/build-integrations.mjs` (`npm pack` into the packed set, `__pycache__` excluded) and rewrite the web bundle's five `link:` specs to those tarballs, so they are ordinary members of the sealed set. Fallback if a tarball cannot carry the kit intact: copy each built integration into `cortex/node_modules/@cortex/<name>` in `prepare-cortex.ts` after `runtime:install` and before `writeDesktopRuntime`, so the sealed inventory includes it.
  2. `electron-builder-config.mjs`: add `'**/node_modules/@cortex/aidlc/kit/**/*'` to the base `asarUnpack` list. The app is built with `asar: true` and Python cannot read inside `app.asar`. macOS signing already skips `app.asar.unpacked/cortex`.
  3. After pack, a check modelled on `verifyWindowsAsarUnpack`: `kit/aidlc/cli/__main__.py` is marked unpacked in the archive and exists as a real file under `resources/app.asar.unpacked/cortex/node_modules/@cortex/aidlc/kit`, with unchanged bytes.
  4. `src/kit/locate.ts`: the bundled candidate is derived from the module's own URL for both layouts (`<cortex>/integrations/aidlc/lib` and `cortex/node_modules/@cortex/aidlc/lib`), and any `app.asar` path segment is replaced by `app.asar.unpacked` before the path is used as cwd, argv or `PYTHONPATH`.
  5. A runner builds one Windows desktop package at the end of wave 7 and runs the packed check plus "kit `--version` from the packed app". The same run confirms that the pane's `/api/aidlc/*` routes answer in the desktop shell (its webserver notes say the desktop uses file:// plus IPC; the existing `/api/aidlc/state` route is the precedent). If they do not, the finding goes to the orchestrator before wave 8.
- **Lookup order at run time** (`src/kit/locate.ts`, replaces `locateKit`): 1. the `kitPath` setting, 2. `AIDLC_KIT`, 3. the bundled kit (resolved from the module's own location), 4. the old well-known folders (`<cortex>/../aidlc`, `CORTEX_HOME/aidlc`, `~/aidlc`), reached only if the bundled copy is missing or fails its version read. The rule "a kit inside the session workspace is refused" stays; when the workspace is the Cortex checkout itself the pane says so and names the setting.
- **Python**: CPython 3.11 or newer, no third-party packages (the kit's `dependencies = []`). Probe order: the `python` setting, then `python`, `python3`, `py -3`; the version is read once per host start and cached. The kit runs with `PYTHONDONTWRITEBYTECODE=1` (nothing is written into the install folder), `PYTHONNOUSERSITE=1`, `-I` where the CLI allows it, and the existing scrubbed environment.
- **Python missing or too old**: nothing blocks. `kit.ok = false`, reason `python-missing` or `python-too-old`. The pane keeps working from tier 1 (plan, tasks, sub-tasks, reviews parsed in TypeScript); gates show `unknown` ("No result"), approvals show the command to copy, the Now card is `problem`: "Python 3.11 or newer was not found. Gate checks and approvals are off until it is installed." with "Retry" and "Show setup". Cortex never downloads or installs Python.
- **Kit broken** (bad path, CLI error, timeout): same pattern with the kit's own error text, "Retry the kit", "Show kit path". Guards fail open and say so.
- **Updates later**: `node integrations/aidlc/scripts/vendor-kit.mjs --from <kit checkout> [--ref <commit>]` re-copies the allowlist, rewrites `VENDORED.json`, prints the diff summary, and runs the vendoring tests. Documented in `docs/cortex-aidlc.md`. When a workspace's installed lifecycle files are older than the bundled kit, Health shows "Lifecycle files are from kit 0.1.x"; `upgrade` runs only from a person's click (preview first).

### A.7 Client side

- **Mount**: right-Sidebar tab type `kind: 'aidlc'`, id `@cortex/aidlc/pane`, `keepMounted: true`, priority `builtin`, with a guide entry. Body in `sidebar.right.pane.tab`, live chip in `sidebar.right.pane.tab.title`. Auto-open once per session on activation or detection (the `watchFirstWorkflowRun` pattern); never re-opened after the person closed it. **No core slot or layout change.** Full screen is the dock strip's existing control and shortcut; the pane reads `useTabInfo().sidebar.fullscreen`.
- **Registration** (Q4, checked in the code): the client plugin's inject list becomes `['slots', 'remote', 'remote.commands', 'configForms', 'sidebarRight', 'sessions']`. `ctx.sidebarRightTabs.register({ id, kind: 'aidlc', title, priority, keepMounted: true })` with no `patterns` makes it a page type opened by kind. The body is `ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({ name: 'sidebar.right.pane.tab', key: id }, Body))`; the live chip uses `sidebar.right.pane.tab.title` under the same key. The body is session-scoped and bound to the foreground session with no provider of its own. The host plugin's inject list gains `goals`, `subagents`, `sandbox`, `sandboxPolicy`, `agents` and `aidlcRecords`.
- **Manifest**: `cortex.client.inject` gains `@cortex/client-ui-sidebar-right`, `@cortex/client-ui-session`, `@cortex/client-ui-conversation`, `@cortex/api-session-controller`. React stays external; no runtime import of other `@cortex/client-*` values (types only), so the untested loader path in `maps/ui.md` risk 6 is not needed.
- **Pane**: exactly FINAL-DESIGN sections 2 to 13 and the mockup. One component tree, layouts by container query plus the full-screen flag. One injected style sheet with `aidlc-` classes, `--dsw-alias-*` tokens, two pane-local state aliases if the theme lacks them.
- **Mini chat** (decided by Q4): the pane draws its own compact chat and does **not** mount the `conversation.content` factory. Reasons: `embedded` has no compact form and message rows have hashed classes with no style contract; the factory always renders the composer; and a second composer on the same session shares one draft and takes the input shell's single-slot bindings (`bindMirror`, `bindFilePicker`, last mounter wins), which would leave the main composer unbound after the pane closes. So:
  - The list is the mockup's compact list, drawn from the session-standard hooks the tab body already receives: `useConversation(c => c.views.get('chat'))` (assembled view, streaming included) and `useSession(s => s.running)`. It shows the last messages of the main orchestrator only and matches FINAL-DESIGN 5.10 and the mockup's `.mchat` block item by item: a 40 px header with the orchestrator orb, its status ring and status word; assistant text as plain text and inline code; **tool calls as one-line rows** (the mockup's `.toolrow` / `.cm-tool`: a 6 px status dot and the tool name with a short argument summary from `describeTool`, never output); **approvals and questions as one compact row** each (title plus "Review" which focuses the Now card; no buttons inside the chat); the newest assistant message **streams with a caret**; the top 24 px **fades with a mask**; it stays pinned to the newest message unless the person scrolled up, then "Jump to latest"; **collapsed it is a 46 px bar** with the orb, the last message on one line and a run dot when something arrived while collapsed (only a person's collapse is remembered, per session). "Open in chat" covers anything richer (code blocks, images, diffs).
  - The input is the pane's own small field with its own local draft (kept across updates and collapse, per session). Send goes through the session's `inputActions`, the same path the main composer uses, so queueing while the agent works and steering behave the same. The A21 worker uses the send-with-content entry if `inputActions` has one; if the only entry submits the shared draft, it swaps the main draft out and back in the same tick. The field grows from **one to five lines**, Enter sends, Shift+Enter adds a line, the send button is disabled while empty, a message sent while the agent works shows the same **"Queued"** state the main composer shows, and once under the field the line **"Goes to this session's main agent."** appears. Text only in v1, as in the mockup (it has no attach control): a file dropped or pasted on the mini chat shows "Attach files in the main chat" with "Open in chat"; no file intake is registered, which supersedes BACKPORT section 6 row #7713 (E.4).
  - Parity: `pane/dev/chat-fixture.ts` is a scripted conversation with the mockup's exact messages (user line, tool row, streaming assistant line, queued line, approval row). The harness and the in-app `devScenarios` source feed it to the mini chat, so the chat is part of the picture matrix and of the jump and truncation probes; the real conversation is used only in the live scenarios.
  - Test that guards the hazard: after opening and closing the full-screen pane and sending from the mini chat, the main composer's draft, file picker and mirror binding are unchanged.
- **Existing chip, badge, card**:
  - Composer chip: removed. AIDLC starts by itself (A.8) or with `/aidlc on`; the off-state pane has "Turn on now".
  - Header badge: kept as a quiet "AIDLC" action that opens the pane and mirrors the chip state dot; the 15 s poll is deleted.
  - Session row: a small run-state dot in `sidebar.session.row.trailing` (B09, #6628).
  - Plugins card: kept, extended with the new settings and the kit source line ("Bundled kit 0.2.0").
  - Rig driver: `new-session --aidlc` is re-pointed at `/aidlc on` plus the pane's setup button.

### A.8 Settings, commands, tools

| Setting (card in Plugins) | Default | Meaning |
|---|---|---|
| `enabled` | true | plugin switch (existing) |
| `autoStart` | `auto` | `auto`: engage when a request needs a plan or looks like a campaign; `suggest`: mention once; `off`: only `/aidlc on` |
| `autoResume` | true | re-arm running runs after a restart |
| `campaignDetect` | true | translation and refactor detection |
| `campaignWorkers` | 4 | parallel unit workers (1 to 8) |
| `kitPath`, `python` | empty, `python` | overrides (existing) |
| `profile`, `mode` | `minimal`, `assisted` (changed 2026-11-13, A.8b) | "Default for new repos": used at setup only; a repo with `aidlc/aidlc.config.toml` always uses its own file (A.8b); `orchestrated` is no longer offered until it means something in Cortex |
| `maxRounds` | 512 | upper bound for the run's goal rounds |
| `devScenarios` | false | not shown in the UI; enables the scripted source (C.4) |

Commands: `/aidlc on | off | status | init | resume | pause | check [gate] | campaign on | off | upgrade`. Typed "stop campaign" and "start campaign" in a message are honoured too.

Model tools (root and children): `aidlc_status`, `aidlc_resume`, `aidlc_check` (ids or keys), new `aidlc_task` (one task as JSON), `aidlc_task_write` (create from the template for a scope, set status, tick criteria, add the tracker row, close out; every write is followed by `check --gate planning` and returns the findings), `aidlc_handoff` (writes `agent-handoffs/task-N.json`, adapter `generic`, A.6), and for campaigns `campaign_status`, `campaign_unit` (claim, report, park). No tool can approve, attest or finalize.

General auto-start (not the campaign): the same scorer family as B.1 with its own signal table (multi-step build or feature request, "plan", "requirements", several files or components, an existing `aidlc/` folder with open tasks). At or above 0.70 the session is promoted by a `plugin:aidlc/activate {by:'auto'}` record; promotion works mid-session (fixes gap 2), is replayed on resume and fork, and is undone by `/aidlc off`. If the workspace has no lifecycle files the pane shows the setup card first (owner decision 3).

### A.8b Per-repo AIDLC settings (owner request 2026-11-13, added during the build)

The owner asked for one place to configure the kit itself (profile, mode, each gate, documents, reviews and the rest) **per repo**, saved so that every new chat session in that repo uses it, with the lightest, most hands-off setup as the default.

**Where it is saved.** In the repo's own `aidlc/aidlc.config.toml`, the kit's native config file. Nothing new is stored in Cortex for a repo: every session opened on that workspace (new, resumed, forked, a second window, another machine with the same checkout) reads the same file, so the setting carries over by itself. Cortex only edits the keys below and keeps every other line and comment of the file as it was.

**Default for new repos: "Light"** (owner: "the lightest, minimal, most hands-off"). Light = kit profile `minimal` + mode `assisted` (the agent team stays on, so lanes and the map work), `[review].human_required_gates = []`, `[review].design_precondition = "off"`. Gates come from the minimal profile: Planning, Implementation and Audit only warn; the other five are off. No human sign-off is required anywhere. Exception that stays on in every preset: a translation campaign still asks once before any build tool or registry fetch (B.4 network consent); that is a privacy rule, not a lifecycle gate. The Cortex `profile` and `mode` settings of A.8 become "Default for new repos" with defaults `minimal` and `assisted`; a repo's file always wins over them.

**The settings layer.** Opened from a gear button in the pane header (docked and full screen, aria "AIDLC settings for this repo") and from a "Change" link on the setup card (so a person can pick before the first file is written). It uses the existing `Layer` pattern, tokens, type scale and motion of FINAL-DESIGN; it has no mockup counterpart (owner addition, line in parity/DEVIATIONS.md). Sections, top to bottom:

1. **Preset**: four cards, one selected. Light (minimal), Balanced (standard), Strict (full), Custom (shown selected automatically as soon as any value below differs from the chosen preset; "Reset to <preset>" link). Each card has one plain sentence of what it means.
2. **Mode**: Process only (`governance`), With agent team (`assisted`, default), With workflows (`orchestrated`) shown disabled with "Not available in Cortex yet".
3. **Checkpoints**: the eight gates in lifecycle order, each a three-way segmented control Blocks / Warns / Off (`hard` / `soft` / `off`), with a small "changed" dot where it differs from the preset. Written to `[gates]`.
4. **Required documents**: hld, lld, adr, runbook, agent handoff, hotfix, traceability matrix, review records, each Required / Optional / Off (`[artifacts]`), in plain names.
5. **Reviews and approvals**: which reviewable gates need a person's sign-off (design, implementation, validation, integration: checkboxes to `[review].human_required_gates`); design approval before building: Off / Approved status on design docs / A person's sign-off record (`[review].design_precondition` off / status / record).
6. **More**: test results file (`[paths].test_results`, path), prompt log on/off and "keep full responses in git" (`[prompt_log]`), audit rules start date (`[audit].since`, date or empty). Paths and ID formats are shown read-only with "Edit aidlc/aidlc.config.toml to change".

Footer: "Saved in aidlc/aidlc.config.toml in this repo. Every chat in this repo uses it." and Cancel / Save. Save shows the changes as a short list first when any gate goes to Off or a sign-off is removed ("Turn off Validation checks?"), then writes. After a save the pane re-reads the snapshot; the gate track, rings, Facts and copy reflect the new states at once (off gates as FINAL-DESIGN already specifies: "Off in this profile: ...", `idle` at 60 % on rings). Copy never names a model maker or vendor; the kit's vendor-specific sections (`[orchestration.tiers.*]`, `[hooks]`, `[review].runner`) are not shown.

**How a save works (host).** `GET /api/aidlc/config` returns the effective values (from the kit's resolved config and `status --format json`), the matching preset or `custom`, which keys differ from the preset, and the file path. Save is an action route `POST /api/aidlc/config` with all A.5 measures (single-use nonce, origin check, a person's click only, transcript card "AIDLC settings changed: <list>"), never reachable from a model tool. The host writes only the managed keys with a comment-preserving TOML edit; a profile change runs the kit's own `migrate --to <profile>` first; a mode change goes through the same preview-then-consent path as `/aidlc upgrade`; afterwards it runs the kit's `resolve --check` and `status`, and if the kit rejects the file it restores the previous bytes and the layer shows the kit's error. Repos not set up yet: the choice is held in the setup card and passed to `POST /api/aidlc/setup` (owner decision 3 consent unchanged), which then runs `init --profile <p> --mode <m>` and writes the review keys.

**Agents cannot change it.** The guard denies agent writes to `aidlc/aidlc.config.toml` (edit tools and shell, same rule family as the action-path and credentials-file denials of A11), and no model tool changes config (test). An agent asked in chat to "make it stricter" points the person to the gear. Reason: an agent turning a failing gate off would defeat the lifecycle.

**Ownership.** A10: `src/host/config.ts` (read, preset match, write, rollback, kit calls), the GET route, A.8 defaults and labels. A11: the POST action route, approval kind `config`, the transcript card, the guard rule, the setup route taking the chosen preset. A08a: the settings layer UI (`src/pane/components/shell/RepoSettings.tsx`), the header gear, the setup card "Change" link and preset line. A08b: off gates render per FINAL-DESIGN in lanes and GateList (check, fix if missing). A20: `PaneActions.saveConfig` / `loadConfig`, the Plugins card labels ("Default for new repos"). A04: harness scenario `settings` (docked, full, dark, a Custom state, the confirm step) and shots entries. A23: keyless e2e aria snapshot of the layer; L1 and L14 additions below. A22: a "Per-repo settings" section in docs/cortex-aidlc.md.

**Acceptance.** Unit tests: preset matching both ways; a comment-preserving round trip of the template config (only managed keys change); profile and mode change paths; rollback on a kit error; agent write to the config denied (edit and shell); POST without nonce, reused nonce, wrong origin refused; no model tool can reach it. Live: L1 checks Light is preselected and the written file is minimal + assisted with no human-required gates; L14 checks that a change made in session 1 shows in session 2 and in a brand-new session on the same repo, with the transcript card.

---

## B. Translation campaign mode

### B.1 Detection (automatic, no button)

- Pure module `src/detect/score.ts`: `scoreIntent(prompt, workspaceSummary, pairTable) -> { score, kind, pair, scope, signals[] }`. Weights, thresholds and edge rules are exactly `maps/translation.md` section 3.1 and 4: verb plus two languages +0.45; refactor verb plus scope +0.30; explicit scale +0.15; verification words +0.10; single symbol, snippet or question -0.40; greenfield -0.30; workspace: source present and sizeable +0.15, named source absent -0.25, fresh target +0.05, build system +0.05. Human languages and file formats never count as languages.
- Workspace summary: `git ls-files` (or a bounded walk, 50,000 paths, 1 s budget), files and lines by extension, build files, test frameworks. No file contents leave the machine.
- Decision: 0.70 or more enters campaign mode. Between 0.45 and 0.70 one short structured call on the session's model decides (prompt plus the language table only); it enters only on `translation | refactor`, scope `module | project`, confidence 0.7 or more. Otherwise at most one mention. Under 0.45 nothing.
- Announcement: a `plugin:aidlc/detect` record; a system card in the transcript and the detection strip in the pane ("Translation campaign detected: C++ to Rust, 48,210 lines in 312 files." Stop campaign, Why). "Why" lists the signals in plain words.
- Decline: "Stop campaign" (strip, plan column, facts footer), `/aidlc campaign off`, or the words "stop campaign". It marks the campaign `cancelled`, deletes nothing, and suppresses re-detection for the session unless the person says "start campaign" or `/aidlc campaign on`.
- Safety of a false positive: until the campaign design is approved the campaign writes only under `.cortex/aidlc/campaigns/<id>/` and never edits a source file.

### B.2 Stages and how they map to the lifecycle

| Stage | What happens | Lifecycle |
|---|---|---|
| Inventory | index symbols, calls, types, tests, metrics; record the index tier | input to design |
| Design | mapping table (with a static check per rule), module layout, bridge strategy, behaviour policy (`exact` default), unsafe budget, thresholds; requirement per behavioural contract; ADR and LLD drafts | G-REQ, G-DES, then the one human approval |
| Plan | dependency graph, strongly connected groups collapsed, leaves first, units of about 50 to 300 source lines, a skeleton unit per module; one AIDLC task per module with units as sub-items; milestones per wave | G-PLN |
| Per-unit loop | capture, translate, compile and repair (6 rounds, one escalation, then park), equivalence, review | G-IMP per module task |
| Integration | remove bridges per module, whole build, carried and end-to-end tests, whole-program differential run, optional timing smoke | G-VAL |
| Close | evidence report; kit flow for merge, deploy readiness, audit (humans via the kit) | G-MRG, G-DEP, G-AUD |

Unit states: `queued, captured, translating, compiling, verified-eq, verified, integrated, parked, failed, stale`. The pane's five-step track is Captured, Compiles, Equivalent, Reviewed, Integrated.

### B.3 Indexer and search

Function-level units and the call graph carry the whole campaign, so the indexer is a ladder of four tiers, best available first, and the tier in use is recorded in `campaign.json` and shown in the pane.

| Tier | Needs | Used for |
|---|---|---|
| 1. Language server (clangd and others) | on PATH, plus `compile_commands.json` for C and C++ | exact definitions, references, overload resolution |
| 2. **tree-sitter (bundled, always present)** | nothing: the runtime and the C, C++ and Rust grammars ship in `integrations/aidlc/vendor/tree-sitter/` as WASM files, loaded from disk by Node; no network, no native build | definitions with exact byte ranges (functions, methods, classes, templates, namespaces, `impl` blocks), call expressions with qualified names, includes and `use`, macro invocations flagged as such |
| 3. universal-ctags | on PATH | definitions only, for languages without a bundled grammar |
| 4. Built-in outline scanners | nothing | JavaScript and TypeScript (the TypeScript compiler API already in the tree is used when resolvable), Python, Go; and C, C++ and Rust only if owner decision 6 is declined |

On this machine clangd and ctags are absent, so tier 2 is the tier C++ to Rust actually runs on; that is why it is bundled and not left to chance. The research scope (`maps/translation.md` 3.9: "tree-sitter WASM + ripgrep + optional ctags/clangd; BM25") is therefore kept, not downgraded; its open question 4 (bundle grammars?) is answered yes for C, C++ and Rust, and question 5 (local embeddings?) is answered no for this version.

- **Bundling**: four pinned files (the `web-tree-sitter` runtime and three grammar WASM files, all MIT, about 5 MB), fetched once by the integrator in wave 0 from the public npm registry with generic requests, checked against the registry integrity hashes, recorded in `vendor/tree-sitter/VENDORED.json` (name, version, sha256, licence) with their licence texts, and listed in the third-party notices. `package.json` `files` gains `vendor`. No other third-party code is added. Node reads the files through `fs`, which also works from the desktop archive.
- **What tree-sitter cannot know, and what the engine does about it**: overloads and templates are resolved by name and arity only, so a call to an overloaded name gets an edge to every candidate (over-approximate; ordering stays safe, units may be grouped more coarsely); code produced by macros is invisible, so a function whose body contains a macro call that expands to control flow is flagged `macro-heavy` and its unit is never split; headers are paired with their sources by include and by declaration name, and a declaration with no definition in the roots becomes an external. Every such case is counted in the inventory summary the person sees before approving the design.
- **Accuracy is measured, not assumed** (A07 acceptance). Corpus: one permissively licensed C++ library of 2,000 to 5,000 lines with templates, macros, overloads and headers (pinned commit, licence kept, fetched with the grammars) under `test/fixtures/corpus/cpp/`, plus a ground truth file of every function-level definition (name, file, line range) and every direct call edge, labelled by hand by one worker and re-checked by the reviewer on a random 20 % sample. Thresholds, per tier that can run in the build: tier 2: definition recall and precision at least 0.98, call-edge recall at least 0.90, call-edge precision at least 0.80, and 100 % of emitted unit ranges are complete definitions (they parse on their own); tier 4 for C++ (only if decision 6 is declined): definition recall at least 0.90, call-edge recall at least 0.80, same range rule. A tier below its threshold is not shipped for that language; the campaign then stops at inventory for that language with a `problem` card that says why. The same harness runs on a small Rust and a small TypeScript corpus with the tier-2 and TypeScript-API numbers recorded (no threshold below 0.95 for definitions).
- **Search**: lexical, in two forms: exact symbol lookup from the index, and a small in-repo BM25 index over identifiers, comments and string literals per unit (pure TypeScript, built at inventory, stored under the campaign folder). **Embeddings and vector search are not in this version**, decided, not forgotten: a local model adds 100 MB or more and a native or WASM runtime; a hosted one sends source code off the machine, which Cortex does not do. The role agents' questions ("who calls this", "where is this type defined", "units like this one") are answered by the call graph, the symbol table and BM25. A local-only embedding tier behind the same search interface is a recorded follow-up (section G).

### B.4 Agent roles and spawning

- The **orchestrator** is the main session agent; it owns the conversation and the approval. The **campaign engine** in the host schedules units, so progress does not depend on the model remembering a loop.
- Role agents are Cortex subagents started by the host with `ctx.subagents.startActivation({ provider: 'spawn', delivery: 'caller', label, signal, request: { parent: root, prompt, persona, toolFilter, outputSchema, maxDepth: 1, agentOptions } })` and tagged with a `plugin:aidlc/agent` record (role, module station, unit, attempt), so they appear in the map at once. The model route is the session's own unless the role has a configured override; routes are checked with `ctx.llm.listModels` first.

| Role | Glyph | Writes | Output |
|---|---|---|---|
| Inventory analyst | data | `.cortex/aidlc/campaigns/<id>/index/` | index summary |
| Planner | plan | design and plan drafts, task files | plan |
| Test author | test | harness and golden files only | capture record |
| Translator | translate | the unit's target files only (signature frozen) | body |
| Verifier | test | nothing in source or target; runs harnesses | verdict schema |
| Reviewer | review | nothing (fresh context, different agent from the translator) | findings schema |
| Integrator | integrate | bridge removal in the target | integration verdict |

- Write scopes are enforced in the host's `tools/pre-execute` hook per tag (translator cannot touch tests or goldens, test author cannot touch the target, nobody touches the source tree). Role agents cannot spawn agents (`toolFilter` denies `subagent` and `workflow`).
- Builds for role agents (Q8). No setting is needed: a delegated child inherits the parent's sandbox mode with approval pinned to `never`, and an ordinary command under `workspace-write` runs without a prompt; only an escalation request is asked, and a child's is rejected automatically. Compile and test still go through the host tools `campaign_build` and `campaign_run`, for three reasons: fixed argv templates from the pair adapter, one build at a time per target (build lock), and parsed diagnostics as evidence. These tools stay **inside** the child's confinement: `policy = ctx.sandboxPolicy.resolve({ session: child })`; unless the mode is `danger-full-access`, `argv = (await ctx.sandbox.confine(buildArgv, policy, signal)).argv`; then `ctx.subprocess.spawn` with a deadline and bounded output, failures classified with `classifyRunnerFailure`. A bare `ctx.subprocess.spawn` (as the kit runner uses for Python) would run unconfined and is not used for project builds.
- Windows write confinement allows only the workspace and a private per-session temp folder, so tool caches are pointed inside the workspace: `CARGO_HOME=<ws>/.cortex/aidlc/cache/cargo`, cargo `--target-dir` under the target folder, `npm_config_cache=<ws>/.cortex/aidlc/cache/npm`, Go and pip caches likewise; the cache folder is added to the ignore file. Cortex never raises the sandbox mode for a campaign; if the session is on `danger-full-access` the child inherits it, as everywhere else.
- **Dependency downloads are declared and consented, never silent.** `campaign_build` and `campaign_run` can make a toolchain fetch packages (crates.io, the npm registry, the Go module proxy, PyPI). Rules: (1) the campaign design the person approves has a "Network" section listing each registry host the pair adapter may contact and why, with a choice of `allow listed registries` (default) or `offline only`; (2) nothing that can fetch runs before that approval (inventory and planning never build); (3) when a lock file or vendor folder exists the adapter passes the offline flag by default (`cargo --offline` / `--frozen`, `npm ci --offline`, `GOFLAGS=-mod=vendor` or `GOPROXY=off`, `pip --no-index`) and falls back to a fetch only if the offline build fails for a missing package and the choice allows it; (4) each fetch that happened is recorded in the unit or campaign evidence (`network: [{registry, command, at}]`) and summarised in the report; (5) under `offline only` a missing package parks the unit with reason "Needs a package that is not available offline". Only the toolchain's own registry hosts are contacted, by the toolchain, never by Cortex code.
- Not yet proven on a live machine: cargo, `link.exe` and rustc incremental builds under the Low-integrity token. The first rig step of L5 (only if the toolchains are installed) is a ten-line "hello" crate built through `campaign_build`; a failure there turns the unit budget into "compile outside confinement needs the person's approval once per campaign", shown as a Now card.
- Capacity: `campaignWorkers` (default 4) units in flight; finished children are released with `drainChildren` so the limit of 8 live subagents is never hit; one build at a time per target folder (build lock).

### B.4a The campaign and the goal driver

Verified in the code: `goal/goal-round-driver/src/index.ts:107-115` starts a round only when the goal is `active` and `armed` and the agent is `idle`, and `:177-179` awaits `subagents.waitForChildren(agent)` first. Whether host-started activations (`delivery: 'caller'`) count as the root's children there is not something the design leans on; A13's first test records the answer. The rule that makes the campaign cheap and deterministic is explicit goal state:

| Campaign stage | Who drives | Root goal state | Root rounds |
|---|---|---|---|
| Detection, announcement | host | goal created, `active` | one round (the orchestrator acknowledges and starts) |
| Inventory | engine (inventory analyst, host-started) | `blocked`, code `aidlc-engine`, message "The campaign engine is indexing" | none |
| Design | orchestrator model with the planner | `active` | as needed |
| Design approval | person | `blocked`, code `aidlc-gate` | none |
| Plan | orchestrator model (writes tasks through `aidlc_task_write`) | `active` | as needed |
| Per-unit loop | engine | `blocked`, code `aidlc-engine`, message "N units in flight" | none, except decision rounds |
| Integration, close | orchestrator model with the integrator | `active`, then `complete` | as needed |
| Toolchain missing, build outside confinement needed | person | `blocked`, code `aidlc-toolchain`; `run.state = 'paused'`, `problem` Now card | none |

- **Decision rounds.** During the unit loop the engine resumes the goal for exactly one round, then blocks it again, when the orchestrator's judgement is needed: a module finished (the orchestrator closes out the module's task), parked units reached a batch (every 10 parked, or all remaining units of a module parked), or the engine cannot continue without a plan change. The round's state reminder says which. Engine-owned unit work never consumes a goal round, so `maxRounds` bounds orchestrator decisions only.
- **What the orchestrator model does during the unit loop**: nothing, unless the person writes to it. A person's message (main composer or mini chat) is an ordinary user turn, allowed while the goal is blocked; the orchestrator can answer from `campaign_status`, and cannot start or stop units except through the person's Stop campaign or pause.
- **Pause, park, stop.** Person pause (`/aidlc pause`, the pane): the engine stops claiming units, in-flight units finish their current step and return to their last durable state; the goal moves to `paused` through the goal service's user-pause path; `run.state = 'paused'`. Resume: `/aidlc resume` or the pane, which calls `ctx.goals.resume` and then re-blocks with `aidlc-engine` if the stage is engine-owned. Park is a unit state, not a goal state. Stop campaign cancels the goal's campaign run (`run.state = 'cancelled'`) and leaves the session an ordinary AIDLC or plain session.
- **Self-healing** (A.3 step 6) ignores a goal blocked with `aidlc-engine` or `aidlc-toolchain`: there is nothing to re-arm.
- **Restart mid-unit.** A blocked goal keeps its phase across a restart (A.3 step 8), so no `resume` is needed: on `agent/created` the engine folds the ledger, returns in-flight units to their last durable state, and (with `autoResume`) starts claiming again. If the restart hit a decision round, the goal comes back `active` and disarmed and the normal restart path resumes it.
- **Tests (A13)**: "no root round is queued while engine-owned units are in flight" (a counting goal service: `roundsStarted` is unchanged across 50 unit completions with the agent idle); exactly one decision round per trigger; pause and resume re-block; restart mid-unit resumes units without a goal resume; the root's token count does not grow during a unit loop with no person message. Live: L6 restarts the server mid-unit and asserts the same two things from the `tokenUsage` projection and the goal view.

### B.5 Ledger (survives restarts, drives the pane)

`.cortex/aidlc/campaigns/<id>/` (outside `aidlc/`, so no kit verifier trips over it; added to the workspace's ignore file except `summary.json` and `report.md`):
- `campaign.json`: id, pair, roots, policy, thresholds, detection record, stage, toolchain report, index tier.
- `units.jsonl`: append-only `{ts, unit, from, to, actor, attempt, note, evidenceRef}`; folded into state.
- `evidence/<unit>.json`: tests carried, generated, passed, failed; golden pairs; source coverage; fuzz seconds; mismatches; compile rounds; lint warnings; unsafe blocks and justifications; model label; tokens; duration; source hash; target files; **evidence level**.
- `summary.json`: totals by state, percent by units and by lines, ETA (moving average of minutes per verified unit).
- `junit/<module>.xml`: one testcase per verified unit, tagged with the module's requirement id, written to the kit's `[paths].test_results`, so the kit's G-VAL counts real evidence.

Writes are write-temp-then-rename. On restart the host folds `units.jsonl`; a unit in a transient state with no live worker returns to its last durable state; a changed source hash marks a unit `stale`.

### B.6 Equivalence evidence and degradation

Levels, never overstated: `differential+fuzz` > `differential` > `tests-only` > `static` > `parked`. G-VAL thresholds are written against levels (default: at least 95 % of units at `differential` or better, no unjustified unsafe, lint clean).

| Missing | Behaviour |
|---|---|
| Target toolchain (for example no `cargo`) | campaign completes inventory, design and plan, then stops with a `problem` Now card naming the missing tool and the install hint; no translation without a compiler |
| Source toolchain | no capture by execution; carried and model-written property tests only; units end at `static`, shown as "Static only" |
| Language server, ctags | built-in outline tier; more conservative ordering |
| Fuzzer, coverage tool | boundary and observed inputs only; coverage "n/a" |
| FFI tools | out-of-process differential instead of in-process |

Pair adapters in v1: `cpp->rust` (cargo check and build with JSON diagnostics, golden I/O, optional in-process FFI), `js->ts` (`tsc --noEmit`, existing tests unchanged), `py->go` (out-of-process golden JSON), `refactor:in-place` (project build and existing tests, units are change sites). The adapter interface is `maps/translation.md` section 3.8.

**What each adapter is proven against, stated in the product.** `js->ts`: live, full loop (L6). `cpp->rust`: live full loop only if owner decision 1 is yes; otherwise live up to the plan, the rest against a simulated toolchain (recorded cargo JSON diagnostics, a fake build). `py->go` and `refactor:in-place`: simulated toolchain and unit tests only; no live scenario. Each adapter carries `liveVerified: boolean` set by the build's evidence file `cortex-next/build/ADAPTERS.json`; when it is false the campaign block shows the line "Not yet verified on a real toolchain in this build", the announcement card says the same in its "Why" layer, and the release note and `docs/cortex-aidlc.md` list the pair. The evidence levels of B.6 still apply per unit, so an unverified adapter cannot make a unit look more proven than it is.

### B.7 In the pane

FINAL-DESIGN section 8: detection strip, campaign block (pair line, one large figure, state bar, wafer in module rows, four evidence tiles), module stations with proportional rings, "On the bench" with stable slots, Parked, Unit view with lazy evidence, campaign Now cards, tab chip `122/214`. The `campaign` block of the snapshot is FINAL-DESIGN 12.2; above about 2,000 units the host sends per-module counts and the wafer draws grouped cells.

### B.8 Tests

- Scorer: the 18 labelled prompts and four fixtures of `maps/translation.md` section 4 as a table test, plus the edge rules (human languages, file formats, suppression after stop), plus 20 more ordinary prompts that must not trigger. Required: 18 of 18 and 0 false triggers.
- Indexer: the accuracy harness of B.3 with its thresholds; grammar load from disk with the network disabled; overload, template, macro and header cases one by one.
- Engine: graph (cycles collapsed, leaves first, tie rules), unit grouping, ledger fold and crash recovery (kill between temp write and rename), stale on hash change, parking at budget, evidence levels, JUnit export accepted by the kit's validation gate (real-kit test), adapters against a simulated toolchain.
- Live: section F.

---

## C. Mockup parity

The approved mockup is the reference implementation. The real pane is not re-designed from the document; its logic is ported from the mockup and its output is compared with the mockup.

### C.1 What is ported, and where (each a pure module with unit tests)

| Mockup functions | Real module | Tests |
|---|---|---|
| `layout`, `place`, `stationsDisplay`, `windowed`, `padTasks` | `pane/model/layout.ts` (map geometry, station windowing, group stations) | golden coordinates for the mockup's own boxes (1100x800, 1440x900, 1920x1080, 768, 390) and task counts 0, 1, 6, 14, 40 |
| `assignSeats`, `freeSeats`, `moveAgent`, `assignWorkers` | `pane/model/seats.ts` (seat for life, 2 s move debounce, fold, overflow, resize, determinism) | property test: no agent's seat changes unless its own station changed or the seat count shrank below its index |
| `timelineModel`, `openSeg` | `pane/model/timeline.ts` (first-fit lanes, 13 min reuse, fold beyond 14 lanes) | same history gives the same lanes after reload |
| `statusWord`, `checkWord`, `agentStatusWord`, `phaseState`, `phaseTrack`, `chipState`, `nowCard`, `campNow`, `metaLine`, `etaText`, `counts`, `campTotals`, `modStats`, `benchUnits`, `benchHole`, `groupCells`, `stepStates`, `stepSentence`, `newestResult`, `stationName`, `nameOfAgent` | `pane/model/model.ts` (`derive()`), `format.ts` (numbers, plurals, hours), `copy.ts` (every sentence) | one case per row of FINAL-DESIGN 4.2, 4.3, 4.4, 5.1, 5.4; self-agreement rules of 11.11; zero-data rules of 9.9 |
| `gateRingSVG`, `groupRingSVG`, `modRingSVG`, `arc`, `polar`, `curve` | `pane/model/geometry.ts` | path strings equal to the mockup's for the three ring sizes |
| `fitNames`, `fitRight` | `pane/motion/fit.ts` (all-or-nothing suffixes, never-truncate rules) | jsdom width stubs |
| `animHeight`, `growIn`, `foldOut`, `settleLayout`, `snapLayout`, `syncKeyed`, `markNew`, `restoreFolds`, `pulse`, `handoff` | `pane/motion/*` (shared clock, distance rule `max(base, 2.6 ms per px)`, both axes, enter-once keyed by id) | fake-clock tests of the duration rule and of enter-once |
| `generalScript`, `translationScript`, `applyStep`, `fastForward`, `ffUntil`, `mulberry`, `buildCampaign`, `advanceCampaign` | `pane/dev/scenarios.ts` (C.4) | every step yields a contract-valid `PaneInput` |
| the mockup `<style>` block | `pane/styles/*.ts` | class-by-class port; a token table test checks every colour comes from a token |

Rules for the port: copy constants and formulas, do not re-derive them; where the mockup and FINAL-DESIGN disagree, the latest `REVIEW-R*.md` verdict wins, then FINAL-DESIGN, then the mockup; every deviation is one line in `cortex-next/parity/DEVIATIONS.md`. The other workflow is still polishing the mockup: the pane workers re-read `design/final/NOTES.md` and the newest review at the start of every wave, and the parity reviewer always compares against the mockup as it is that day.

### C.2 Parity check

Scenario matrix (same as the mockup's demo strip and review runs): general at steps 3, 10, 12, 24, 27, 29, 31; translation at steps 8, 9, 20, 30, 35, 60; states held, paused, stale, kit problem, question, approval, request changes, finished, loading, loading failed, off, not set up, campaign stopped; variants tasks=14, crowd=20, units=1800, no approve route; widths docked 380, 420, 520 and full 1100x800, 1440x900, 1920x1080, 768x900, 390x844; light and dark; reduced motion.

1. **Harness parity** (waves 1 to 5, no server): a runner renders the stand-alone harness (`integrations/aidlc/dev/`) for the whole matrix with headless Edge and saves the pictures next to fresh renders of the mockup with the same URL parameters. A reviewer compares them side by side and returns a fix list.
2. **In-app parity** (wave 9, rig): the same matrix inside Cortex on port 3090 with `devScenarios` on, so the dock strip, theme tokens, full screen and the real mount are included.
3. **Probes** (adapted from `cortex-next/scratch/rev2`: `jump2.js`, `trunc.js`, `consist.js`, `shots.js`, kept in `cortex-next/parity/`): per-frame jump probe on both axes for the docked column and the full-screen plan column, inspector and chat (target: 0 moves over 12 px in a frame, entering map nodes excepted); truncation and overlap probe (target: 0 clipped status words, name suffixes, question titles, approval paths, parked reasons, unit names; 0 label overlaps); self-agreement probe; 0 page errors; 0 horizontal scroll; 0 network requests on the harness and with the scripted source in the app (with the real source the only requests allowed are same-origin `/api/aidlc/*` and the app's own control stream; any other host fails the probe); 0 banned words (also run against real kit output in L1, L4, L6); with reduced motion `document.getAnimations()` is 0.
4. Pass bar: probes at target on harness and in-app, and the reviewer signs off every picture pair. The owner gets the picture pairs for the six headline views.

### C.3 What may differ, on purpose

Host chrome (the real dock strip), real fonts and theme token values, real data. The mini chat is **not** exempt: with the chat fixture (A.7) it is compared picture for picture like every other part; only its content differs in live runs. Nothing else. `parity/DEVIATIONS.md` opens with the two places where the plan departs from FINAL-DESIGN's data section because the design folder cannot be edited: 12.1 (the snapshot is a small projection plus a fetched body, not folded from `aidlc/snapshot` session events) and 12.6 (actions are "never reachable from a tool call" only up to the cookie-forging limit of A.5 item 7).

### C.4 Scripted fake event source (dev only)

- `pane/dev/scenarios.ts` exports named scenarios as pure step functions `(state, step, rng) -> PaneInput`, seeded, no timers of their own.
- `pane/dev/source.ts` is a `PaneSource` that plays a scenario by step or at a speed, with the mockup's URL parameters (`scenario`, `step`, `speed`, `tasks`, `crowd`, `units`, `state`, `noroute`).
- Stand-alone harness: `integrations/aidlc/dev/index.html` plus `scripts/build-dev.mjs` mount `Pane` with the fake source and stub actions. It needs no Cortex server, so probes are cheap and can run while live rig runs are queued.
- In the app: the client swaps the real source for the fake one only when the host config reports `devScenarios: true` (hidden setting, off by default) and the page URL carries `aidlcScenario`. The dev code is a separate bundle (`lib/client-dev.js`) fetched only then; a build test asserts the main bundle contains no scenario code.

---

## D. Optimization

### D.1 Pane budgets

| Budget | Target | How it is measured |
|---|---|---|
| `derive()` | 2 ms p95 at 14 tasks and 20 agents; 10 ms at 200 tasks, 300 history segments, 1,800 units | model benchmark test (node), fails over budget x 2 |
| React commit per update | 4 ms p95 docked, 8 ms full screen | React Profiler in the harness over the general and translation scenarios at speed 4 |
| Components re-rendered by an activity-only frame | only that agent's row or node (and nothing in the map layout) | render counters in a jsdom test |
| Per-frame loops | none; `requestAnimationFrame` only during a handoff pulse and during a layout glide | probe counts active frames callbacks while idle: 0 |
| Clock | one 1 Hz timer, only while something works and the tab is visible | test with hidden tab |
| Update coalescing | frames in one animation frame give one notification; activity text 1 change per 250 ms per agent | source unit test with a burst of 500 frames |
| Keys and identity | stable ids everywhere; fold keeps identity of untouched blocks; `React.memo` per lane, node, wafer row; the wafer keyed by the unit state string | identity test on the fold; render counters |
| DOM size | under 1,500 nodes docked, 3,000 full screen at crowd=20, tasks=14; wafer groups cells above 600 units | probe |
| Memory over a long run | scripted 4-hour run at speed 60 with 400 agents and 2,000 events: heap growth under 20 MB after collection, DOM node count flat, no detached nodes | Edge heap snapshots at start, middle, end (runner) |
| Hidden tab | no animation, no clock, no layout work; one render on return | probe |

Rules that make these hold: history capped at 300 segments and activity lists at 12 per agent in the contract; folded agents leave the DOM; map layout recomputes only on box, station list or seat membership change; transforms only for movement; no layout reads in render (measure in `ResizeObserver` and the motion controller only).

### D.2 Host budgets

| Budget | Target | Measured by |
|---|---|---|
| Watch debounce | 300 ms, 2 s max wait, one rebuild per burst | unit test with a synthetic burst of 200 file events |
| Tier 1 rebuild | 30 ms for 40 tasks; incremental (only changed files re-parsed, by mtime and size) | benchmark test on the fixture workspace |
| Kit calls | `status` + `resume` at most once per 2 s under churn; steady state at most 6 spawns per minute; `check` never concurrent, per gate, after 5 s quiet | counters exposed in `health`, asserted in the long rig run |
| Guard spawns | prefilter removes at least 90 % of Python guard spawns in a normal coding turn | counter in the rig run |
| Session log | only small records: tick about 80 bytes, at most 1 per second; every record under 16 KiB (hard cap, test); growth from `plugin:aidlc/*` under 400 KB per hour in the long run; opening a session with 10,000 AIDLC records adds under 50 ms | log size check in L2; fold benchmark |
| Body fetch | median patch under 4 KB; full body only at first paint, reconnect, restart and ring overflow; fetch answered from memory in under 5 ms | route counters in `health`, asserted in L2 and L8 |
| `agentActivity` | state identity changes only on real change; at most one frame per committed event (B16) | fold tests; frame counter in the rig |
| Prompt cache | input tokens read from cache, as a share of all input tokens of the root over L2 after its third round: at least 70 %, and within 5 points of a plain (AIDLC off) session of the same length run as the baseline in the same rig session | `tokenUsage` projection, asserted in L2; both numbers recorded |
| AIDLC context size | stable section at most 1,500 tokens; state reminder at most 200 tokens | unit test on the builders with the 40-task fixture |
| Context re-injection | the state reminder is injected only when (phase, next task, failing gate and finding) changes, after compaction, and on resume or fork: injections in L2 equal the count of such changes plus compactions, plus or minus 0 | host counter in `health`, asserted in L2 |
| Transcript rows | at most one "AIDLC state" row per change, collapsed, coalesced per turn; no "Injected context" row for the stable section; L2's transcript has no more such rows than state changes | e2e count in L2 and in the keyless e2e |
| Tokens per idle wait | zero root tokens while the goal is blocked (human gate or engine-owned stage) | `tokenUsage` delta in L2 and L6 |
| Turn path | no kit call ever awaited on the turn path except guards that might match | code review rule plus a test that a hung kit does not delay `turn/start` |

---

## E. Work packages

### E.1 Rules for every worker

- One shared checkout, no commits, no branches. Edit only the files your package owns. A needed change outside it is a line in `cortex-next/build/requests/<package>.md`, never an edit.
- Backport batches follow BACKPORT-PLAN.md sections 3 and 5 (footprints, guard rulings, integrator-only files, row-scoped shared files). This plan does not restate them.
- Opus workers and reviewers never build, test, wait or poll. A worker finishes a change set, hands a runner the exact commands, and stops. The runner (Haiku or Sonnet) runs them and writes `cortex-next/build/reports/<package>-<n>.md`. The reviewer reads the diff of the owned paths plus the report and returns a fix list or approval.
- Live rig runs are serialized by one lock file (`cortex-next/build/RIG.lock`); harness probes need no lock.
- **Sequencing: this plan overrides BACKPORT-PLAN section 4's rule "all backport waves land first, then the AIDLC build starts"** (a note there now points here). The reasons behind that rule still hold for everything that touches the projection API, the control frames, the right-sidebar contract and fork classification, and those packages (A10 to A14, A20 to A23) do start only after wave 6. What runs earlier is limited to code that imports nothing from the harness except the plugin-record declaration, and these four measures keep it from disturbing the backport:
  1. `packages/experimental/aidlc-records` is a workspace member from wave 0 (it matches `packages/*/*`). The **integrator runner**, the only role allowed to install, links it once in wave 0 (`pnpm install` with no new registry package: it depends on workspace packages only), **regenerates the plugin-record catalog in wave 0**, and runs `plugin-record-catalog.spec` and `verify-plugin-record-callers` then and after every backport wave as part of its normal regeneration step. No worker runs an install.
  2. Nothing loads the package at run time before wave 6: the web bundle's dependency row and `cordis.patch.yml` load row are added in wave 6. The proof spec loads it inside the test only.
  3. Wave 0 changes to the existing `integrations/aidlc/package.json` and `tsconfig.json` are additive and inert for the legacy build: a `test` script, the test build script, and `include` globs for the new folders. The manifest inject lists are **not** touched before wave 7 (A10 and A20 request those rows), and `files` gains `kit` and `vendor` in wave 1 when those folders exist (requested by A02 and A07, applied by the A01 owner). A01's acceptance includes: the legacy integration builds and its existing tests pass with the wave 0 files, checked by a runner.
  4. The projection proof is re-run after waves 2 and 3 and in wave 6 (A.1).
- Until wave 7 the AIDLC packages add only new files under `integrations/aidlc` that the existing `core.ts`, `host.ts` and `client.ts` do not import, so the integration keeps building and the backport smoke run ("an AIDLC run on the legacy projection shim") stays valid.
- Frozen files: `integrations/aidlc/src/contract/**`, `integrations/aidlc/package.json` and `packages/experimental/aidlc-records/**` after wave 0 (changes only through the orchestrator, applied by the A01 owner; the planned rows are `files` in wave 1 and the inject lists in wave 7); `src/host/internal.ts` and `src/host/registries.ts` after A10 writes them (wave 8 packages plug in through the registries of E.5 and never edit A10's files).
- Files only the integrator edits, by row, on request: the web bundle's `package.json` and `cordis.patch.yml` (one dependency row and one load row for `@cortex/experimental-aidlc-records`, added in wave 6 so nothing loads it before the backport is in), the generated plugin-record catalog (regenerated by the integrator runner in wave 0 and after every wave), the third-party notice input, the `apply_patch` flip rows, and the one-time fetch of the tree-sitter files and the C++ corpus.

### E.2 Packages

Backport (details in BACKPORT-PLAN.md section 5):

| Id | Title | Wave | Depends on |
|---|---|---|---|
| B01-B15 | wave 1 batches (foundations, desktop shell, host fixes, subagent and jobs, LLM core, sandbox, file tools, markdown, workspace rows, dock kit and right sidebar, questions and composer, storage, plugin manager, MCP, trajectory) | 1 | pi-ai audit for B05's install |
| B16, B17, B21 | projection API; models settings; files search | 2 | wave 1 integrated |
| B18, B19, B20, B22, B23 | projection consumers; core agent chain; apply_patch (off); tool registry; client follow-ups | 3 | wave 2 integrated |
| B24, B25 | session controller prompt path; SDK | 4 | wave 3 |
| B26, B27 | structured error codes; optional sweep | 5 | wave 4 |
| INT | integrator after each wave, and wave 6 checklist | 1-6 | each wave |

AIDLC:

| Id | Title | Wave | Owns | Depends on | Acceptance |
|---|---|---|---|---|---|
| A01 | Contract, records package, scaffolding | 0 | `integrations/aidlc/src/contract/**`, `package.json`, `tsconfig.json`, `scripts/build-test.mjs`, `test/fixtures/contract/**`; `packages/experimental/aidlc-records/**` (new package: `PluginRecordMap` declarations, `aidlcRecords` service with schema and 16 KiB checks) | none | types of A.4 compile; runtime validators for `AidlcSnapshot`, `AidlcLive`, the five records, `SnapshotPatch`, `SnapshotResponse`; fixture snapshots (general, translation, each whole-pane state) validate; reference `foldLive(record)` and `applyPatches(body, response)` with tests (apply, epoch change, base mismatch, full, identity kept, bad payload skipped, old command records still fold); **proof spec: a projection's `apply` sees a plugin record live and after reopen, and a session holding the five records reopens in a build without the package**; `verify-plugin-record-callers` and `plugin-record-catalog.spec` pass after the integrator's wave 0 link and catalog regeneration; the legacy integration still builds and its tests pass with the wave 0 `package.json` and `tsconfig.json` (additive rows only, E.1); then frozen. If the proof fails, switch to the fallback of A.1 before wave 1. The proof spec is re-run as a gate after waves 2 and 3 and in wave 6 |
| A02 | Vendored kit and kit runner | 1 | `integrations/aidlc/kit/**`, `scripts/vendor-kit.mjs`, `src/kit/**`, `test/kit/**` | A01 | allowlist copy per A.6 with `VENDORED.json`; no excluded path, no email address in the tree; kit marker files present; `adoption.plan` file lists equal the full kit for all three modes; `init --agent generic` from the vendored copy yields the asserted files; lookup order tests (setting, env, bundled in both layouts, `app.asar` to `app.asar.unpacked` rewrite, legacy folders; inside-workspace refusal); python probe tests (missing, 3.10, 3.12, `py -3`); runner single flight, timeout, circuit, env scrub, no `__pycache__` written; `--agent generic` pinned (test: no kit call omits it); maker-name tests of A.6 (written-file report for three modes, zero hits in `status`, `resume`, `check`, `doctor` JSON); handoff with adapter `generic` accepted by `resume` and a full `check`; `upgrade` preview parsed into a `SetupPlan` |
| A03 | Pane model (pure) | 1 | `src/pane/model/**`, `test/pane-model/**` | A01 | every row of C.1 for model, layout, seats, timeline, geometry, format, copy; seat stability property test; windowing; phase rule; status words; zero-data; announcement merging; benchmark within D.1 |
| A04 | Scenarios, chat fixture, harness, probes | 1 | `src/pane/dev/**`, `dev/**`, `scripts/build-dev.mjs`, `cortex-next/parity/**` | A01 | both scripts ported with the mockup's URL parameters; every step validates against the contract; harness page builds and mounts a placeholder pane; probes run against the mockup and reproduce the review's numbers; `chat-fixture.ts` with the mockup's exact mini chat content; the network probe's allowlist for the real source; `parity/DEVIATIONS.md` kept (it already holds entries 1 and 2) |
| A05 | Workspace parsers and snapshot builder (incl. `neutral.ts`) | 1 | `src/snapshot/**`, `test/snapshot/**`, `test/fixtures/workspaces/**` | A01 | parsers for config, plans, tasks (BOM case), tracker, requirements, reviews, handoffs; merge with recorded real `status`, `resume`, `check` JSON (from `cortex-next/scratch/aidlc-kit`); per-task gate derivation incl. `running`, `waiting`, `unknown`; block diff producing minimal patches; incremental re-parse; benchmark within D.2; the neutraliser of A.6 applied to every kit string in the body (unit test over recorded kit JSON, paths untouched) |
| A06 | Detection scorer | 1 | `src/detect/**`, `test/detect/**` | A01 | campaign table 18 of 18, 0 false triggers on 20 ordinary prompts, edge rules; general auto-start table; workspace summary within 1 s on a 50,000 path fixture; the borderline (0.45 to 0.70) call as a pure pair `buildBorderlinePrompt` / `parseBorderlineAnswer` with tests (prompt contains only the user text and the language table; malformed or low-confidence answers do not enter); `autoStart: suggest` and `off` decision table; typed "stop campaign" / "start campaign" recognisers |
| A07 | Campaign engine core (pure) and indexer | 1 | `src/campaign/**`, `test/campaign/**`, `vendor/tree-sitter/**` (files fetched by the integrator), `test/fixtures/corpus/**` | A01 | B.8 engine tests; adapters `cpp->rust`, `js->ts`, `py->go`, `refactor:in-place` against a simulated toolchain; the four-tier indexer of B.3 with tree-sitter for C, C++ and Rust loaded from disk with the network disabled; **the accuracy harness with its thresholds on the C++ corpus** (tier 2: definitions 0.98 / 0.98, call edges recall 0.90, precision 0.80, 100 % complete unit ranges) and recorded numbers for Rust and TypeScript; overload, template, macro-heavy and header-pairing cases; outline scanners for JavaScript and TypeScript, Python, Go; BM25 index; the Network section of the design and the offline-first argv rules of B.4 in every adapter; `liveVerified` flag read from the build evidence; JUnit export; campaign block and patch builder |
| A08a | Pane shell, styles, motion | 1 | `src/pane/components/shell/**` (Pane, Header, PlanTrack, NowCard, DetectStrip, Facts, FactsBar, StateScreen, Layer, Toast, Tooltip), `src/pane/styles/**`, `src/pane/motion/**`, `test/pane-shell/**` | A01, A03 (types), A04 (harness) | all Now card kinds and whole-pane states render on the harness; tokens table test; motion duration rule tests; reduced motion |
| A08b | Lane tree and task detail | 2 | `src/pane/components/lanes/**` (LaneTree, Lane, AgentRow, TaskDetail, GateRing, GateRail, GateList, UpNext, Complete), `test/pane-lanes/**` | A08a | docked general scenario at 380, 420, 520: jump probe 0, truncation 0; accordion, keyboard, aria names |
| A08c | Map, timeline, inspector, plan column | 2 | `src/pane/components/full/**` (FullLayout, Map, MapNode, Edges, Handoff, Legend, Timeline, Inspector, PlanColumn, layers content), `test/pane-full/**` | A08a | full-screen general scenario at all widths: only entering nodes move; roving focus and hidden tables; column yield order of FINAL-DESIGN 3.2; breakpoints |
| A08d | Campaign view | 2 | `src/pane/components/campaign/**` (CampaignBlock, StateBar, Wafer, EvidenceTiles, Bench, Parked, UnitView, module stations), `test/pane-campaign/**` | A08a | translation scenario docked and full; units=1800 grouped wafer; bench stable slots; parked reasons wrap |
| A09 | Harness parity rounds | 3-5 | fix lists only; each fix is made by the owner of the file (A08a-d, A03) | A08b-d | C.2 harness parity: probes at target for the whole matrix, reviewer sign-off on every picture pair, D.1 budgets measured |
| A10 | Host plugin core | 7 | `src/host/*.ts` (index, internal, registries, projections, publish, watcher, scheduler, routes-read, tools, commands, guards, activation), `src/core.ts`, `src/host.ts`, `src/view.ts`, `cordis.patch.yml`, `test/host/**`; empty entry stubs `src/host/loop/index.ts`, `agents/index.ts`, `campaign/index.ts` (handed to A11, A12, A13 in wave 8) | wave 6, A02, A05, A06 | awaited, retained projection handles with `summary: false` and the summary-excluded type mark; `aidlc` v2 fold over plugin records with the normalizer; no `Session.append` of any `aidlc/*` type anywhere (grep test); tick coalescing, patch ring, `epoch`, `/api/aidlc/snapshot` (since, full, ring overflow, restart); **`src/host/registries.ts` with every extension point wave 8 plugs into, each with a stub-plugin test that registers and is called: (1) routes (`registerRoute(method, path, handler)`, used by A11 action routes and A13 campaign routes), (2) guard rules (`registerGuardRule`, A11's action-path and credentials-file denials), (3) model tools (`registerTool`, A12 `aidlc_task`, `aidlc_task_write`, `aidlc_handoff`; A13 `campaign_*`), (4) command verbs (`registerVerb` under `/aidlc`, A11 `resume`, `pause`; A13 `campaign on|off`), (5) pre-execute write-scope providers (`registerWriteScope`, A12 general roles, A13 campaign roles), (6) refresh hooks (`onTurnEnd`, `onAgentCreated`, `onBodyChanged`), (7) projection registration (`registerProjection`, A12 `agentActivity`), (8) Now card and approval providers (`registerNowProvider`, A11 and A13), (9) context builders (`registerStateReminder`, A11)**; tools `aidlc_status`, `aidlc_resume`, `aidlc_check` (ids or keys); commands `/aidlc on | off | status | init | check [gate] | upgrade` with `init` and `upgrade` showing a preview first; `GET /api/aidlc/setup?preview=1` returning the `SetupPlan` (file count, paths, profile, mode) without writing; the stable `aidlc:guide` section within its cap; the `context` kind in Cortex-local `ProcessActivity` maps; transcript system cards for activation and detection; opening sessions with a running run at host start if `ctx.sessions` allows it (max three, newest first; otherwise the documented paused dot); watcher and scheduler budgets; lazy routes; prefilter; `apply_patch` mapping; mid-session activation; plugin-off race fixed; host tests incl. hung kit, missing Python, broken kit; a session written by this build reopens |
| A11 | Long-running loop | 8 | `src/host/loop/**`, `test/loop/**` | A10 | goal calls exactly per Q5 (create or adopt, stale-ref retry, `block` with `aidlc-gate`, resume from blocked and from active+disarmed, cap raise before resume, complete); objective never edited per round; per-round state in the system-prompt context; gate runner; action routes with the A.5 measures (tests: missing or reused nonce, wrong origin, closed approval, changed inputs, agent shell call to an action path denied, credentials-file read denied, transcript card written); `resume` not reachable from any model tool (test); self-healing backoff; stop-guard backoff; restart path on `agent/created` with `autoResume` on and off (off: Paused with Resume, no goal call); finish; state reminder injected only on change, after compaction and on resume or fork, within its cap (counter test); round-limit card at `maxRounds` with "Raise the limit and resume" (test: no silent raise past the setting); "Continue" action reading `conversationContinuation` and calling the session's continuation path then `resume`; `POST /api/aidlc/setup` (one-time consent of owner decision 3: nothing under the workspace is written before it; test with a file-system spy) and the `setup` approval kind; orchestrator-question approvals (kind `question`: block, Now card, answer in chat resumes); transcript approval cards; host-authored messages keep a non-`user` source kind (#6450); commands `/aidlc resume | pause`; general auto-start promotion mid-session incl. the borderline structured call on the session's model (fake model in tests, live in L7) and `autoStart: suggest` (one mention, no promotion) |
| A12 | Agent tree and team | 8 | `src/host/agents/**`, `test/agents/**` | A10 | `agentActivity` fold tests (identity, counters, no file contents); role tags, history cap, handoff and retry events; child guidance and tools; the write-scope enforcement engine (incl. worktree paths) and the general role scope table; `origin === 'subagent'` rule; tools `aidlc_task`, `aidlc_task_write` (each write followed by `check --gate planning`, findings returned) and `aidlc_handoff` (adapter `generic`), with a test that no tool can approve, attest or finalize; steer release while the root waits on its agents (#6052; test: a user message during a subagent wait is admitted at the next step boundary and children keep running) |
| A13 | Campaign host | 8 | `src/host/campaign/**`, `test/campaign-host/**` | A10, A07 | binds engine to `startActivation`; toolchain probe; build lock; `campaign_build` and `campaign_run` through confine-then-spawn with the child's policy (test: the spawned argv is the confined one unless the mode is danger-full-access); workspace-local tool caches; ledger to body patches; restart fold; campaign routes; degradation paths; drain at capacity; **goal state per stage of B.4a** (tests: no root round queued while engine-owned units are in flight, one decision round per trigger, pause and resume re-block, restart mid-unit without a goal resume, self-healing ignores `aidlc-engine`); the **campaign role write-scope table** (A13 owns it and registers it as a provider; A12 owns the engine that enforces it); tools `campaign_status`, `campaign_unit` (claim, report, park), `campaign_build`, `campaign_run`; commands `/aidlc campaign on | off` and the typed stop and start phrases; network consent of B.4 (tests: no build tool call before design approval, offline flags when a lock file exists, `offline only` parks, every fetch recorded in evidence); no write path outside the workspace (grep test, #7415) |
| A14 | Progress board migration | 7 | `integrations/progress-board/**` | wave 6 | awaited handles, no deprecated shim, `todos` read from the opened session, `apply_patch` phrase |
| A20 | Client wiring | 7 | `src/client/**`, `src/client.ts` (removed), `scripts/build.mjs` | wave 6, A08a-d | tab type, live chip (all rows of FINAL-DESIGN 5.1), auto-open once, badge without poll, session-row dot, Plugins card with new settings, real `PaneSource` (projection plus body fetch: single flight, epoch and base checks, stale mark and retry; tree join, throttle, coalescing), `PaneActions`; inject list per A.7; dev bundle split with the build assertion; chip removed; setup card wired to the preview route and `PaneActions.setup`; `continue` and `raise-limit` actions; the "Not yet verified on a real toolchain" label from the campaign block; client plugin optional at boot (e2e: it throws, the app loads with a notice); pane CSS rules from upstream (hover affordances only inside `@media (hover: hover)`, no `:has()` without a subject, popovers and the shared tooltip on CSS anchors, scroll viewports marked `data-window-drag-exclude`), checked by a style lint test over `pane/styles/**` |
| A21 | Mini chat | 8 | `src/pane/chat/**`, `test/pane-chat/**` | A20, B24, B11 | the pane's own compact list from `useConversation` and its own input with a local draft; send down the session's `inputActions`; queue and steer state; draft survives updates and collapse; yield order; the factory is not mounted (test: one composer in the document); main composer draft, file picker and mirror binding unchanged after open, send, close; **every element of FINAL-DESIGN 5.10 and the mockup, each with a jsdom test and a picture pair from the chat fixture**: header orb, ring and status word; tool rows as one-line summaries; approval and question rows; streaming caret; top fade mask; pinned-to-latest with "Jump to latest"; collapsed 46 px bar with last message and run dot, person-only memory; field growth 1 to 5 lines, Enter and Shift+Enter, disabled send when empty; "Queued" state; the line "Goes to this session's main agent."; file drop or paste shows the redirect and registers no intake; any intended difference is a line in `parity/DEVIATIONS.md` |
| A22 | Packaging and docs | 7-10 | `apps/desktop/scripts/prepare-package-set.ts`, `prepare-cortex.ts`, `electron-builder-config.mjs`, a new kit unpack check beside `windows-asar-unpack.mjs` (after B02 has landed its desktop rows); third-party notice generator input row; `docs/cortex-aidlc.md` (new), `integrations/aidlc/README.md`, rows in `docs/cortex-releases.md` and `docs/cortex-upstream-sync.md`, `cortex-next/release/**` | wave 6, A02, A10 | all five integrations are members of the sealed desktop package set; packed app keeps the kit as real files, the unpack check passes, kit `--version` runs from the packed app, `/api/aidlc/state` answers in the desktop shell; docs cover lookup order, Python, updates, settings, commands, campaign, the approval limit, the adapters not live-verified, the search decision, campaign network use; release note draft; in wave 9 the packed app runs one real AIDLC turn (L19) |
| A23 | Rig and e2e | 7-9 | `aidlc-rig/**`, `apps/web/tests/aidlc-pane.e2e.ts` and its overlay | A20 | driver commands for pane, full screen, scenario parameters, probe injection, per-frame sampling; keyless e2e with aria snapshots for docked, full screen, approval, translation, kit problem, off, not set up, finished |
| A24 | Verification and fix loop | 9 | no files; fix lists to owners | A11-A13, A21, A23 | section F complete |
| A25 | Release prep | 10 | `apply_patch` flip rows (integrator), final docs pass | A24 | exit bar of F.5; the `apply_patch` flip is made only if L13 passed all four cases on the final tree, otherwise the rows stay off and the release note says why |

### E.3 Waves, parallelism, effort

| Wave | Backport | AIDLC in parallel | Rough wall-clock |
|---|---|---|---|
| 0 | integrator: link the records package, regenerate the plugin-record catalog, fetch the tree-sitter files and the C++ corpus | A01 (incl. the plugin-record proof) | 1-2 h |
| 1 | B01-B15 (six at a time), INT | A02, A03, A04, A05, A06, A07, A08a | 9-11 h |
| 2 | B16 (alone on the host), B17, B21, INT (re-runs the projection proof) | A08b, A08c, A08d | 5-6 h |
| 3 | B18, B19, B20, B22, B23, INT (re-runs the projection proof with fork and resume) | A09 round 1 | 5-6 h |
| 4 | B24, B25, INT | A09 round 2 | 3-4 h |
| 5 | B26, B27, INT | A09 final | 2-3 h |
| 6 | integrator checklist (incl. the projection proof and the records package rows), live smoke | - | 3-4 h |
| 7 | - | A10, A14, A20, A22 (desktop packaging, one packed build by a runner), A23 (start); owner decision 1 asked again, answer due before wave 8 | 6-7 h |
| 8 | - | A11, A12, A13, A21 | 6-8 h |
| 9 | - | A24 with A23: live scenarios L1 to L19, in-app parity, performance, adversarial reviews | 10-12 h |
| 10 | - | A25, A22 (finish) | 2 h |

Total about 52 to 65 hours. No AIDLC package of waves 1 to 5 touches a backport footprint: they write only new folders under `integrations/aidlc` and `cortex-next`. The exceptions, all in wave 0 and handled as E.1 says: the new workspace member `packages/experimental/aidlc-records` (linked and catalogued by the integrator) and additive rows in `integrations/aidlc/package.json` and `tsconfig.json` (frozen afterwards; two planned row changes in waves 1 and 7).

### E.4 BACKPORT-PLAN section 6 hand-overs: where each one lands

| Section 6 row | Lands in | Acceptance line or reason |
|---|---|---|
| #5966 / #6625 awaited handles, no shim; progress board | A10, A14 | A10 "awaited, retained projection handles"; A14 |
| #6485 `summary: false`; `todos` from the opened session | A10, A14 | A10 summary-excluded mark; A14 |
| #7587 control frame shape | A20 | real `PaneSource` on `{sessionId, seq, changes[]}` |
| #7039 child only when `origin === 'subagent'` | A12 | named in A12 |
| #6747 `apply_patch` guard mapping, board phrase, flip | A10 (mapping), A14 (phrase), A25 (flip) | flip conditional on L13 |
| #6450 non-`user` source kind for AIDLC and relay messages | A11 | request-changes notes are the person's own words and are posted as user messages; every host-authored message (state reminder, engine notices, decision-round prompts) keeps a non-`user` source kind; test in A11 |
| #7415 `registerWritableRoot` if state lives outside the workspace | none needed | superseded: all AIDLC state (`aidlc/`, `.cortex/aidlc/`) is inside the workspace, and caches are pointed there (B.4); a grep test in A13 asserts no write path outside it |
| #6052 steer release for orchestrator waits | A12 | A.3 step 12; A12 test; L9 "steer while the root waits on agents" |
| #7830 Context versus pane state, `ProcessActivity` | A10, A11 | A.3 step 2 decision (stable section plus change-only reminder); D.2 rows; L2 assertions |
| #6193 no return value from `ctx.throttle/debounce` | A10, A20 | lint-style grep test in both packages |
| #7733 optional client plugin at boot | A20 | A.3 failure handling; e2e: client plugin made to throw, app loads with a notice |
| #6759, #5961, #6830, #6891 right-sidebar tab contract | A20 | A.7 mount; "no core slot or layout change" |
| #6628 run badge in the session row | A20 | named in A20 |
| #6650, #5609 approval card and question composer | A11, A21 | **partly superseded**: gate approvals stay on the pane's routes because the approval service auto-rejects under policy `never` (A.5 item 7); they are shown as the Now card, a transcript card and a compact row in the mini chat. Orchestrator questions do use the B11 question composer in the main chat; the pane's "Answer in chat" focuses it |
| #7358 pane "Continue" reads `conversationContinuation` | A11, A20 | A.3 step 11; `continue` action in the contract; A11 and A20 acceptance; forced provider error in L2 |
| #7713 mini chat file intake with its own `occurrence` | A21 | **superseded**: the mini chat is not a mounted composer and is text only, as in the mockup; a dropped or pasted file is redirected to the main chat; A21 test "registers no intake" |
| #7932 `prepareCatalog` for child catalogs | A12, A20 | A.3 live agent tree |
| Team rework not taken; short agent names | A12 | `agentActivity` on Cortex's own projections; display names from the role registry (`team.registry`), no upstream `names.ts` |
| Pane CSS rules (#6673, #8126, #7700, #7642) | A08a (styles), A20 (lint test) | style lint test over `pane/styles/**` |

### E.5 Wave 8 ownership, made disjoint

A10 writes `src/host/registries.ts` and `internal.ts` in wave 7 and they are frozen. Wave 8 packages add behaviour only by registering from their own folders (`src/host/loop`, `agents`, `campaign`, `src/pane/chat`); `src/host/index.ts` already imports the three host entry modules by fixed path and calls each one's `apply(ctx, registries)` (A10 ships empty stubs of those entry files, which the wave 8 owners then replace; they are the only files that change hands, and each has one owner). Who registers what:

| Registry | A11 loop | A12 agents | A13 campaign |
|---|---|---|---|
| routes | approve, request-changes, run/resume, kit/retry, setup | - | campaign/stop, campaign/unit |
| guard rules | action paths, credentials file | - | - |
| model tools | - | `aidlc_task`, `aidlc_task_write`, `aidlc_handoff` | `campaign_status`, `campaign_unit`, `campaign_build`, `campaign_run` |
| command verbs | `resume`, `pause` | - | `campaign on`, `campaign off` |
| write-scope providers | - | engine and general roles | campaign roles (table of B.4) |
| refresh hooks | turn end, agent created (restart) | agent created (guidance, tags) | agent created (ledger fold) |
| projections | - | `agentActivity` | - |
| Now card and approvals | gates, questions, setup, limit, continue | - | campaign cards, toolchain stop, network consent |
| state reminder | builder | - | campaign stage line |

A need that no registry covers is a request to the orchestrator, applied by the A10 owner, never an edit by a wave 8 worker.

---

## F. Verification

### F.1 Unit and component tests

Listed per package in E.2. Summary: contract validator and fold; kit vendoring and lookup; parsers and diff; scorer tables; engine and ledger; pane model, layout, seats, timeline; a jsdom test per component state; host tests with a fake kit, a real-kit suite against the vendored kit (always on, since the kit now ships); loop, agents and campaign host with fake subagents; the keyless Playwright e2e. Runners execute them; a package is not approved with a red or skipped named test.

### F.2 Live rig scenarios (the test model gateway, `deepseek/deepseek-v4.1-flash-1017`, port 3090, one at a time)

| # | Scenario | Proves |
|---|---|---|
| L1 | Blank workspace, request a small feature. Auto-start, setup card click, intake to a passed implementation gate with at least two subagents | auto-start, setup consent, live snapshot, per-task gates, live agents in lanes and on the map, design approval by click, no console errors; (A.8b) the setup card preselects Light, and the written `aidlc.config.toml` is profile minimal + mode assisted with no human-required gates; (the Balanced-through-"Change" path is proven by the keyless e2e and host tests, not a second live run) |
| L2 | Long run: a plan of 6 to 8 tasks, left alone for 60 to 90 minutes, preceded by a plain (AIDLC off) baseline session of the same length for the cache comparison | loop keeps going across compaction, self-heals a provider error (forced once) and the "Continue" action works after a second forced error past the backoff, stops only at human gates, budgets of D.2 (kit calls, log growth, guard spawns, cache share, re-injection count, transcript rows, zero tokens while blocked), memory flat in the browser; a `held` state is logged if it occurs |
| L3 | Restart mid-run (stop the server during a task, start again) | Paused or auto-resume as configured, snapshot rebuilt, interrupted children shown as ended, run continues, seats recomputed the same |
| L4 | Kit broken (setting points at an empty folder), then fixed with Retry; then Python hidden from PATH | problem card text, "as of" labels, agents stay live, session never blocked, tier 1 data still shown, recovery |
| L5 | Translation, C++ to Rust, small real library (about 600 lines, 12 to 20 units, with tests). Toolchain check on this machine on 2026-11-13: `cargo`, `rustc`, `g++`, `clang++` all absent. Owner decision 1 is asked at build start and due before wave 8 | always: detection, announcement, read-only inventory on tree-sitter (tier shown), design approval with the Network section, plan. With toolchains (decision 1 yes): the hello-crate confinement check, then the full loop with Rust compiled and differential-tested, evidence levels recorded, dependency fetches recorded, JUnit accepted by the kit; the adapter is marked live-verified. Without: the stop with the install hint, and the adapter stays marked not live-verified in the pane, doc and release note |
| L6 | Translation, JavaScript to TypeScript, small real package with tests and a lock file (Node is present); the server is restarted once mid-unit | the full verified loop live: capture, translate, compile and repair, equivalence by the unchanged test suite, review, integration, parked unit forced once, campaign finish card; offline build by default; no root round and no root tokens while the engine owns the loop (goal view and `tokenUsage`); units resume after the restart without a goal resume |
| L7 | Detection live: five prompts from the table that must not trigger, "stop campaign" then repeat, two borderline prompts (score 0.45 to 0.70) that make the structured call, and one run with `autoStart: suggest` | no false start, suppression, the borderline call decides correctly on Flash 1017 and sends only the prompt and the language table, suggest mentions once and does not promote |
| L8 | Rapid updates: scripted scenario at speed 8 in the app, plus L2's busiest window | probes at target under load, no dropped final state, commit times within D.1 |
| L9 | Full screen and mini chat: send, queue during work, steer, steer while the root waits on two subagents, question answered in chat, collapse, draft kept, Escape order | mini chat goes to the main orchestrator down the normal path; the wait is released for a person's message (#6052) |
| L10 | Light and dark, widths 380, 420, 520 docked and 1100, 1440, 1920, 768, 390 full | theme tokens, breakpoints, no horizontal scroll |
| L11 | In-app parity (C.2 step 2) | the pane equals the mockup |
| L12 | Backport smoke (BACKPORT-PLAN wave 6 item 7), repeated at the end on the final tree | upstream takes still work with AIDLC on |
| L13 | `apply_patch` on Flash 1017 with AIDLC active (flag on for this run only): a multi-file patch inside the task's scope; a patch with one path the guard denies (a review record); a patch touching a path outside the role's write scope; a deliberately unparseable patch | the model produces usable patches; one guard verdict per path and any deny denies the whole call; the unparseable patch is judged as a write to the workspace root; the board and the pane describe the call. All four must pass for A25's flip |
| L14 | Two sessions on one workspace, both AIDLC-active, one running tasks | one watcher set and one kit queue for both (host counters), both panes update from the same change, one campaign ledger writer, no duplicate ticks; (A.8b) a gate changed through the settings layer in session 1 shows in session 2 and in a brand-new session on the same repo, only the managed keys of the file changed, the transcript card is written, and an agent asked to turn a gate off is refused by the guard |
| L15 | Round limit: `maxRounds` set to 6 on a plan that needs more | the run pauses with the "Round limit reached" card, nothing loops, "Raise the limit and resume" continues it |
| L16 | Request-changes loop: at the design approval of a small run, "Request changes" with a note, then approve the revised design | the note reaches the orchestrator as the person's message, the design is revised, a new approval with a fresh nonce appears, three traces each time |
| L17 | Fork and resume: fork an AIDLC session mid-run and reopen the original; then turn the plugin off in settings while the fork runs | the fork starts with AIDLC state replayed and no second driver on the original's goal; the running session keeps its guards until its run ends; the pane shows off for new sessions only |
| L18 | Unknown-record tolerance on the real reader: a session written in L1 is reopened with the web bundle's `aidlc-records` load row and the integration disabled (a build that does not know the records) | the session opens, the transcript is intact, no error; this is the live half of the rollback claim (see F.5 for what is not live-verified) |
| L19 | Packed desktop app, throwaway home, same model route: `/aidlc on`, the setup click, one turn that calls `aidlc_status`, the pane fetches a snapshot | the packed app runs a real AIDLC turn with the bundled kit from `app.asar.unpacked` |

Each scenario has a script in `aidlc-rig/scenarios/`, leaves pictures and a short report, and ends with the browser and server stopped.

### F.3 Adversarial review passes (each a fresh reviewer with one brief; findings go back as fix lists)

1. **Security and privacy**: approve path reachable by an agent (shell, fetch, tool, prompt injection in a task file) short of forging the cookie, every approval leaves its three traces, nonce leakage, host builds running outside the child's confinement, path traversal in lazy routes, HTML injection from workspace strings, kit execution environment, anything fetched from the network, names or emails from team files, the grep gates of the backport plan over the whole diff.
2. **Correctness of state**: fold and patch under reordering, replay, fork, resume, old sessions; body fetch across epoch change, ring overflow and reconnect; two sessions on one workspace; plugin toggled mid-run.
3. **Long-run robustness**: goal disarm causes, backoff, restart at every loop step, capacity limits, stuck gates, runaway retries, log growth.
4. **Honesty of the pane**: every place data could be stale, unknown drawn as passed, counts that disagree, titles that overclaim, evidence levels overstated.
5. **Translation soundness**: ways a unit could be marked verified without evidence (weakened tests, translator writing goldens, mocked callee hiding a mismatch), write-scope escapes.
6. **Accessibility**: keyboard only, screen-reader names and announcements, contrast in both themes, target sizes, reduced motion.
7. **Performance**: profiler traces and heap snapshots against section D.
8. **Mockup parity**: an independent picture-pair review of the whole matrix.

### F.4 What "no bugs" is checked against

A defect list is kept in `cortex-next/build/DEFECTS.md` (source, severity, owner, state). Severity 1 and 2 must be zero at exit; severity 3 only with the orchestrator's written acceptance and a line in the release note.

### F.5 Exit bar

1. All named unit, component and e2e tests green; typecheck clean for host and client; full build green.
2. L1 to L19 passed and re-run once after the last code change. L5 must pass in the form owner decision 1 selects, and that form is written into the release note, the doc and the pane label: with toolchains, "C++ to Rust verified live"; without, "C++ to Rust full loop not live-verified". Python to Go and in-place refactor are always listed as not live-verified in this build.
3. Probes at target in the harness and in the app; every picture pair signed off.
4. Budgets of section D met and recorded with numbers.
5. All eight adversarial passes closed with zero open severity 1 and 2 findings.
6. Privacy gates of the backport plan pass over the final diff. Cortex's own code makes no new outbound request outside user-configured model routes. The one declared exception is not Cortex code: a campaign's build toolchain may contact its language's package registry, only after the person approved the campaign design that lists those registries, offline first when a lock file exists, every fetch recorded in the evidence (B.4). The security pass checks that no build tool call can run before that approval.
6a. Claims proven by tests only, not live, each named in `cortex-next/build/REPORT.md` and the release note with its reason: the stop-guard `held` state (it cannot be forced on demand with a live model; unit tests, the scripted in-app state, and logged if it occurs in L2); a session written by this build opened by the actual previous build (one shared checkout with no commits, branches or worktrees allowed, so no previous build exists side by side; covered by A01's spec with the records package absent and by L18); `py->go` and `refactor:in-place` adapters; `cpp->rust` beyond the plan if decision 1 is no; index tiers 1 and 3 (clangd and ctags are not on this machine; fake-server and recorded-output tests).
7. End state in the working tree only: nothing committed, nothing pushed, no stray processes, rig stopped. Ready for the owner: `cortex-next/release/RELEASE-NOTES-0.2.0-rc.2.cortex.4.md` (draft), the doc updates of BACKPORT-PLAN section 8 plus `docs/cortex-aidlc.md`, the six headline picture pairs, `cortex-next/build/REPORT.md` (what was built, what was measured, open severity 3 items, how to commit it).

---

## G. Decisions

**The owner's** (the build proceeds on the default):

1. Install Rust and a C++ compiler on this machine for the real C++ to Rust live proof? **Asked at build start and again at the end of wave 7; due before wave 8.** No answer by then is treated as no, and the product, doc and release note then say "C++ to Rust full loop not live-verified" (B.6, F.5).
2. Ship an MIT notice for the vendored kit although the kit repository has no LICENSE file? Default: yes, text per `pyproject.toml`.
3. Workspace without lifecycle files: one click "Set up AIDLC and continue" before the first lifecycle file is written (default), or silent setup with the minimal profile.
4. Backport plan gates: pi-ai 1.3.0 tarball audit result, and `apply_patch` on by default only if L13 passes all four cases (otherwise off).
5. Desktop app in scope? Default: yes; A22 repairs the desktop packaging so all five integrations and the kit ship in the packed app.
6. Bundle the tree-sitter runtime and the C, C++ and Rust grammars (four pinned MIT files, about 5 MB, one audited download by the integrator)? Default: yes.
7. Campaign builds may fetch dependencies from the language's registry after you approve the campaign design that lists them, offline first? Default: yes; "offline only" is a choice in that approval.
8. Kit files installed into a workspace keep the kit's own wording, including other tools' names, while Cortex's pane text is neutralised? Default: yes, plus a request to the kit.

**Defaults chosen here** (recorded, no answer needed):

- Durable AIDLC facts are ignorable plugin records from `packages/experimental/aidlc-records`; file-derived data is fetched, never logged. Sessions stay readable by older builds.
- The goal round driver is not patched; AIDLC state reaches the model as a stable system-prompt section plus a change-only reminder (A.3 step 2).
- The mini chat is the pane's own compact list and input, not a second mounted composer; it matches FINAL-DESIGN 5.10 and the mockup element by element; text only in v1, as the mockup shows.
- Campaign builds run inside the child's sandbox with workspace-local caches; Cortex never raises the sandbox mode by itself.
- Approvals stay on the pane's routes with host-side verification and visible traces; the cookie-forging limit is documented, not hidden.
- The kit is vendored as a byte-identical source tree; kit defects are fixed upstream and re-vendored.

- AIDLC starts by itself (`autoStart: auto`), as the approved design says; the composer chip is removed; `/aidlc on | off` stays.
- Runs resume by themselves after a restart (`autoResume: true`) unless a human gate is open.
- Campaign detection only acts inside the session where it fired; one mention at most in the 0.45 to 0.70 band without model confirmation.
- Behaviour policy `exact`; unsafe budget 0 per unit unless the design says otherwise; 4 campaign workers.
- Campaign ledger under `.cortex/aidlc/campaigns/`, not under `aidlc/`.
- Indexer: tree-sitter WASM for C, C++ and Rust bundled as files (the only new third-party code), accuracy measured against a labelled corpus; search is symbol lookup plus BM25; embeddings and vector search deferred to a local-only follow-up because of size and privacy (B.3).
- A campaign holds one goal; engine-owned stages keep it blocked so no root round or token is spent (B.4a).
- AIDLC context: a stable section inside the cached prefix plus a change-only state reminder of at most 200 tokens (A.3 step 2).
- The kit is always run with `--agent generic`; handoffs carry adapter `generic`; kit strings are neutralised before the pane shows them.
- This plan's sequencing overrides BACKPORT-PLAN section 4 (E.1).
- Kit orchestration engines and executors are not used; Cortex orchestrates natively and the kit judges. `orchestrated` mode is hidden in setup.
- `review run` stays off (it needs a Cortex headless reviewer command written into the workspace config); AI review records are a follow-up, human approvals work from the pane.
- Next version `0.2.0-rc.2.cortex.4`; `upstream.json` stays at `dsh-v0.2.0-rc.2`.
- No cost in currency and no model-maker names in pane text; the model label is shown as data, exactly as the composer shows it.

---

## H. Resolved questions (none open)

| # | Answer in one line | What it changed |
|---|---|---|
| Q1 | The kit finds itself by three marker paths; `init` copies fixed per-mode lists and skips missing sources silently; the wheel's package-data list is incomplete | A.6: source-tree vendoring, exact allowlist (kit config, all adapters, examples, agents, packs, workflows, schemas kept), completeness test with the kit's own `adoption.plan`; A02 |
| Q2 | No integration reaches the packed desktop app today; the app is one archive with an unpack list | A.6 desktop packaging steps, path rewrite to `app.asar.unpacked`, packed-app check; A22 owns the desktop scripts; owner decision 5 |
| Q3 | `register` is awaited and returns a handle (`stateOf`, `readerFor`, `dispose`); subscriptions are on the registry (`onEventChanged`); `summary` defaults true; the frame is `{type:'projection', sessionId, seq, changes[{key,val}]}` | A.3 Publishing, A.5 item 3; A10, A14, A20 |
| Q4 | A tab body can call the conversation factory, but there is no compact form and a second composer on the same session breaks the main composer's bindings | A.7: own compact mini chat, factory not mounted, inject list; A21 |
| Q5 | Full goal API known; `block` is host-only; the round prompt cannot be set; after a restart a running goal is active and disarmed and `resume` is allowed | A.3 loop steps 2, 4, 5, 8; A11 |
| Q6 | One gate for all `/api` routes (Host/Origin fence plus signed cookie); a same-user process can forge the cookie because reads are not sandboxed | A.5 item 7 rewritten: host-side verification, memory-only nonce, guard rules, visible traces, documented limit |
| Q7 | Unknown event types are tolerated only when flagged ignorable, which only plugin records are; `Session.append('aidlc/...')` would make sessions refuse to reopen; no size limit per event | A.1 two channels, plugin records in `packages/experimental/aidlc-records`, tick plus fetched body, 16 KiB cap, wave 0 proof with fallback; A01, A10, D.2 |
| Q8 | Children already run ordinary commands without prompts under workspace-write; a bare host subprocess is unconfined; Windows confinement blocks caches outside the workspace | B.4: host build tools use confine-then-spawn, workspace-local caches, first-step live check; A13 |

## I. Risks the orchestrator watches

1. Projections not receiving plugin records (settled in wave 0; fallback ready).
2. Desktop packaging has never run with integrations; the first packed build may surface more than the kit rule. It is boxed into A22 and does not block web or CLI.
3. Whether a host plugin can open a session at start decides if a run continues unattended after a restart or on first open.
4. The mockup is still being polished; pane workers re-read the notes and newest review each wave, and parity always compares against the mockup of the day.
5. Compilers under the Windows Low-integrity token are untested; only matters if the toolchains are installed.
6. The cookie-forging limit on approvals (documented; sandbox follow-up).
7. B16 changes the control-frame wire shape for server and client together; A10, A14 and A20 start only after wave 6 so they are written once against the final shape.
8. tree-sitter cannot resolve overloads, templates or macros; the measured thresholds of B.3 decide whether the tier ships, and the over-approximate graph only makes ordering more conservative.
9. Prompt-cache share depends on the provider's caching for this route; the D.2 bar is tied to a plain-session baseline measured in the same rig session so a provider change cannot hide an AIDLC regression.
10. The wave 0 records package is in the workspace while the backport runs; the integrator's catalog regeneration after every wave is what keeps `plugin-record-catalog.spec` green.
11. Owner decision 1 unanswered by wave 8: C++ to Rust ships labelled not live-verified.

---

## J. Completeness review

The completeness critic's fifteen gaps and how each was closed.

| # | Gap | Closed by |
|---|---|---|
| 1 | Translation technology downgraded from the research | B.3 rewritten: tree-sitter WASM bundled for C, C++ and Rust as the always-present tier (checked: no tree-sitter in the Cortex tree today; clangd and ctags absent here); measured accuracy acceptance with thresholds on a labelled C++ corpus in A07; search decision (BM25, no embeddings, why) in the executive summary, B.3 and G; owner decision 6 |
| 2 | Headline use case can ship never run | Owner decision 1 is asked at build start and before wave 8; `liveVerified` per adapter with a pane label, doc and release-note line (B.6); F.5 item 2 no longer accepts L5 "in the form the machine allows" silently; `py->go` and `refactor:in-place` on the same honesty list (F.5 6a) |
| 3 | Campaign engine versus goal driver unspecified | New B.4a: goal state per stage (`aidlc-engine` block during engine-owned stages), decision rounds, what the orchestrator does, pause, park, stop, restart mid-unit; checked `goal-round-driver/src/index.ts:107-115,177-179`; A13 tests incl. "no root round is queued while engine-owned units are in flight"; L6 restarts mid-unit |
| 4 | Prompt-cache and token cost unbudgeted | A.3 step 2: stable `aidlc:guide` section in the cached prefix plus a change-only state reminder of at most 200 tokens, one collapsed row; D.2 rows for cache share (at least 70 % and within 5 points of a plain baseline), context size, re-injection count, transcript rows, zero tokens while blocked; asserted in L2 and L6 with `tokenUsage` |
| 5 | BACKPORT section 6 hand-overs not all picked up | New E.4 maps all 19 rows to a package and acceptance line or an explicit "superseded" entry; #6052 to A12 (A.3 step 12, L9); #7358 to A11 and A20 (`continue` action added to the contract); #7830 decided; #6650/#5609 and #7713 superseded with reasons; CSS rules to a lint test |
| 6 | Sequencing contradiction with the backport plan | E.1 states the override and four measures (integrator links and catalogues the records package in wave 0, no run-time load before wave 6, additive-only wave 0 rows with a legacy-build check, proof re-runs); BACKPORT-PLAN section 4 now points here; checked `pnpm-workspace.yaml` (`packages/*/*` does match the new package) |
| 7 | Wave 0 proof runs against an API B16 replaces | A.1: the spec is a gate after waves 0, 2, 3 and in wave 6, extended for fork and resume; fallback available until wave 7 with its late cost (3 to 4 hours, loss of rollback safety) stated; E.3 rows; risk 10 |
| 8 | Mini chat does not match the mockup | A.7 lists every element of FINAL-DESIGN 5.10 and the mockup (tool rows, approval rows, caret, fade mask, 46 px bar, run dot, 1 to 5 lines, "Queued", the "Goes to this session's main agent." line); A21 acceptance names each; chat fixture (A04) puts the chat in the picture matrix; C.3 no longer exempts it; checked the mockup has no attach control |
| 9 | Model-maker branding through the vendored kit | A.6: `--agent generic` pinned (the kit's default is another adapter, checked in `cli/__main__.py`), written-file report and zero-hit JSON tests in A02, host neutraliser in A05, probe on real kit output, handoff adapter `generic` verified with the real kit, reason the adapter folders must be vendored (kit marker, `adoption.plan`, `harness_profile.py`), owner decision 8 |
| 10 | `apply_patch` flip has no live scenario | L13 with the four cases; A25's flip conditional on it; owner decision 4 reworded |
| 11 | Campaign builds fetch from the network without consent | B.4: Network section in the approved design, no build before approval, offline first with lock files, `offline only` choice, fetches recorded in evidence; F.5 item 6 reworded with the explicit exception; owner decision 7; A13 tests |
| 12 | A.8 features with no owner or acceptance | Added to A06 (borderline call, suggest, typed phrases), A10 (status, resume, check tools; `on, off, status, init, check, upgrade`; setup preview route; system cards; opening sessions at start), A11 (setup consent route, question approvals, `autoResume` off, `resume`, `pause`, auto-start promotion, suggest), A12 (`aidlc_task`, `aidlc_task_write`, `aidlc_handoff`), A13 (`campaign_status`, `campaign_unit`, `campaign on, off`), A02 (`upgrade` preview), A20 (setup card); L7 covers the borderline call live |
| 13 | Wave 8 ownership not disjoint | A10 acceptance lists nine registries with a stub test each; new E.5 table says who registers what; campaign role write scopes are A13's table enforced by A12's engine; `registries.ts` frozen after A10 |
| 14 | No live proof of several long-run claims | New L14 (two sessions), L15 (round cap, with the cap behaviour now defined in A.3), L16 (request changes), L17 (fork, resume, plugin off), L18 (unknown records on the real reader), L19 (packed app runs a real turn); `held` and the true previous-build open are marked test-only with reasons in F.5 6a |
| 15 | Minor inconsistencies | "Eleven waves, numbered 0 to 10"; hours unified at 52 to 65 (summary and E.3); "184 in 26 batches plus B27"; `parity/DEVIATIONS.md` created with FINAL-DESIGN 12.1 and 12.6 as entries 1 and 2; C.2 network probe exempts same-origin `/api/aidlc/*` for the real source; BACKPORT-PLAN B19 names triage-08 row 22 (#7798) |
