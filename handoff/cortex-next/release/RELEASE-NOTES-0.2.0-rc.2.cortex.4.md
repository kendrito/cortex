# Cortex 0.2.0-rc.2.cortex.4 (DRAFT)

Hand-off draft of 2026-11-15, written from the working tree as it is now. No live scenario has an accepted pass yet; live testing moves to the company team. Each remaining **[PENDING: ...]** marker waits for that team's runs as described in `cortex-next/build/handoff/TEST-PLAN.md`: L13 for `apply_patch` (it stays off until all four cases pass), L19 for the Desktop app, L5 and L6 for the adapter labels and `BUILD_EVIDENCE` (empty until then), the native sandbox checks of `requests/B06.md` R21, and the results of the company team's live runs (TEST-PLAN.md section 7). Settle every marker before the release step and remove this paragraph then.

Tag `cortex-v0.2.0-rc.2.cortex.4`. Upstream baseline unchanged (`dsh-v0.2.0-rc.2` in `upstream.json`); this release takes selected upstream units and adds first-class AIDLC. Details: `docs/cortex-upstream-sync.md` (Selective backports, Cortex-only additions, Upgrade actions item 8, Verification scope) and `docs/cortex-aidlc.md`.

## AIDLC, built in

- **On for everyone, starts by itself.** A request that needs a plan starts AIDLC for that session (Auto start `auto`; `suggest` and `off` are on the Plugins card). `/aidlc on` and `/aidlc off` still work. The old composer chip is gone.
- **Nothing written without your click.** A workspace without AIDLC first shows "Set up AIDLC in *workspace*" with the preset and a preview of every file. `/aidlc init` and `/aidlc upgrade` only preview; add `apply` to write.
- **The kit ships with Cortex.** AIDLC kit 0.2.0 is bundled byte-identical (MIT notice included). Only CPython 3.11 or newer is needed for gate checks and approvals; without it the pane still shows the plan, tasks and reviews.
- **The AIDLC pane** in the right sidebar, docked and full screen, as in the approved design: phase, the Now card, tasks and gates, the agent team and its lanes, approvals, a compact chat with the main agent, and campaign views.
- **Per-repo settings** (gear in the pane header): Light (default for new repos), Balanced, Strict or Custom; mode; each of the eight gates (Blocks, Warns, Off); required documents; sign-offs; test results file, prompt log, audit start. Saved in the repo's own `aidlc/aidlc.config.toml`, so every chat in that repo uses it. Agent tools cannot reach it, and the guards deny agent writes to it (see the approval limit below).
- **Long runs that look after themselves.** Self-healing retries after 30 s, 2 min and 10 min (at most 3 an hour), then a Paused card with Continue or Resume. Round limit 512, raised by 256 only from your click. Runs continue after a restart unless a person is needed.
- **Agent team with write scopes.** 14 roles; each tagged agent may write only its own kind of files, enforced before every write.
- **Approvals from the pane**, re-checked by the host against the kit, with visible traces (transcript card, kit record and a run record). Approvals, kit checkpoints and settings changes that Cortex did not record itself are flagged with an "outside the pane" card, a Now card and, when the session has a run, a run record. A click covers only the record it produced, so a second approval, a rewritten verdict or an approval that arrives with a new task is flagged too.
- **Campaign design approval kept in the session's own records.** You approve a campaign design with Approve in the pane or by typing "approve design" in the main chat. The approval and its terms (network choice, target folder, source folders, thresholds) are read back from the session's run records, which Cortex marks with a code made from its review key, so text from a model or a file never counts as one; a campaign file that says otherwise is put back with a "changed outside Cortex" card. "Offline only" chosen later is recorded the same way and cannot be widened again for that campaign. The campaign folder also gets an `approval.json` for you to read (who approved, when, the terms); Cortex never reads it back.
- **Approvals an agent sealed itself do not count.** Every kit process Cortex starts carries a per-installation review key, and the kit refuses review records sealed without it (see upgrade note 9; limit under Known limits).
- **Safer kit runs.** The kit runs in its own folder with git hooks, monitor, pager and signature programs off, refuses a repository whose own git config names a diff or filter program (remove it or move it to your global git config), and refuses a Python inside the workspace.
- **The git folder is read-only for sandboxed agents.** In a sandboxed session agents can no longer write the repository's git folder or git settings, so they cannot add a setting that makes git start a program. This also means agents cannot run `git add`, `git commit` or `git checkout` without a full-access escalation you approve (upgrade note 10; where the guard does not hold is under Known limits).
- **Translation and refactor campaigns** (C++ to Rust, JavaScript to TypeScript, Python to Go, in-place refactors): detection, an approved design with a Network section, unit-by-unit work with evidence levels, a ledger that survives restarts, and no main-agent tokens spent while the engine works. The index comes from the bundled parsers (tree-sitter for C, C++ and Rust, built-in scanners for the rest); agents find code with the file tools, and there are no embeddings in this version (see Known limits).
- **Guards** for every shell, file and `apply_patch` call of the main agent and its subagents, through the kit's own review and push guards, plus Cortex's denials (pane action routes, the credentials file, the repo's AIDLC settings file). A broken kit never blocks a session.

## Upstream backport (selected units)

- Tool calls no longer fail on harmless empty optional arguments.
- Cheaper long runs: prompt-cache stability fixes for reminders, compaction steps, tool additions and the Auto reviewer.
- Retry and Continue after a provider failure, no duplicate messages on retry, editable retry rules in Models settings.
- Long sessions stay fast and stop getting stuck: smaller stored state, one frame per live update, model-switch compaction, goals that survive a restart, clean agent shutdown.
- Steer the orchestrator while it waits on a background job; read-only tools run in parallel.
- Persistent bash keeps `!`, `~` paths resolve, worktree commands get a 5-minute limit.
- `apply_patch`, a multi-file atomic edit tool. It ships switched off in this draft: its live check (L13, four cases with AIDLC active) has not been run. [PENDING: L13. Default on only if L13 passes all four cases on the final tree; otherwise it stays off and this line keeps saying why.]
- Right sidebar: floating destinations, per-pane file trees with search, panels that spring back on screen; a Statistics view; a faulty plugin no longer blanks the app.
- Settings-driven MCP server manager with credential templates; headless permission options and Auto review supervision; pi-ai 1.3.0 (tarball audited before install).
- Windows and desktop fixes: no HTTP 431 from piled-up cookies, no white flash at start, short-path installs, Windows path links.
- Security kept or tightened while porting: every upstream change that would loosen a guard or expose data was taken only in a corrected form (list in `docs/cortex-upstream-sync.md`).

## Desktop app

The packed desktop app now carries all five built-in integrations (local memory, Brain, the progress board, Skills Manager, AIDLC). The AIDLC kit and the parser files are kept outside the app archive as real files and are checked after every pack.

Local memory (MemOS) now stores its data with Node's built-in SQLite, so the packed app needs no native database binary for it.

The unsigned packed Windows build was made and checked on 2026-11-15: the archive matches the prepared runtime file for file, the kit and the parser files sit outside the archive unchanged, the kit answers `aidlc 0.2.0` from the packed folder, and the packed app, started on a throwaway profile, found and ran its own bundled kit. That build was made from the tree as of 12:20 on that day and must be rebuilt from the final tree before L19.

[PENDING: L19 (one real AIDLC turn in the packed app, run against a build rebuilt from the final tree). If it does not pass, this section must say the packed app is not part of this release.]

## Privacy

- AIDLC runs on this computer: kit, parsers and index. Cortex adds no network calls. Detection keeps file contents local; a borderline request is decided by one call on the session's own model.
- The only fetches are a campaign toolchain's own registry requests, listed in the campaign design you approve, offline first, with an "offline only" choice; every network choice you make is a record of the session, before the approval too; the git that Cortex starts for the kit never fetches.
- The session log keeps only small AIDLC records with no file contents, names or emails.

## Upgrade notes

1. Back up `CORTEX_HOME`, workspace configuration and session files first (as for every release).
2. Install with pnpm, build host then client, then `pnpm run build:integrations`.
3. AIDLC is now on and starts by itself; set Auto start to `suggest` or `off` on the Plugins card if you prefer.
4. If you used a separately installed kit (an `aidlc` folder beside the checkout, in `CORTEX_HOME` or your user folder), the bundled kit now wins; set **Kit folder** or `AIDLC_KIT` to keep yours.
5. Profile and Mode on the Plugins card are now "Default for new repos" (Light: minimal, assisted). A repo's own config always wins; a saved `orchestrated` mode reads as `assisted`.
6. Existing workspaces' lifecycle files change only with `/aidlc upgrade apply`.
7. Plugin-facing changes from the backport: `docs/upgrade-guide/v0.2.0-rc.2/cortex-backport-4/guide.md`.
8. A repository whose own git config defines `diff.external`, a diff `command` or `textconv` driver, a filter driver other than git-lfs, or a program git-lfs itself starts (`lfs.extension.<name>.clean` or `.smudge`, `lfs.customtransfer.<name>.path`) is now refused by the kit with a message; move those settings to your global git config or remove them. The kit also does not write through a link: when `aidlc`, or a folder or file inside it that a kit call writes, is a link or junction, that call is not started and says so; replace the link with a real folder. A Python set (or found) inside the workspace is refused; point the Python setting at one outside it.
9. Review records are now sealed with a per-installation key in `<Cortex home>/aidlc/review.key`, made on first use. Approvals made before this update, and approvals made with the kit outside Cortex (a terminal, CI, another machine), no longer satisfy a gate in Cortex: approve a design once more in the pane, or give the terminal or CI the same key and record the review again (`AIDLC_REVIEW_KEY` set to the 64-character key, without the line break that ends the file). Keep the key file private; a damaged key file stops kit calls until you delete it (Cortex then makes a new key and earlier approvals need approving again).
10. In a sandboxed session (sandbox mode `workspace-write`) agents can no longer write the repository's git folder: `git add`, `git commit`, `git checkout`, `git worktree add` and other git commands that write fail from an agent's command until you approve a full-access escalation, or you run them yourself; the optional `create_worktree` tool therefore works only in a full-access session. Reading commands (`git status`, `git diff`, `git log`) work as before. The commits of AIDLC tasks are made by Cortex itself through `aidlc_task_write` (start, commit and close of a task), never from an agent's shell; they need git's `user.name` and `user.email`, and without them Cortex shows one card with the two commands.

## Known limits and what is not verified

- **Approval limit.** The guards match the text of each tool call, so an agent that writes a script and runs it can record an approval (kit human command or a hand-written review record) or change the repo's AIDLC settings. The kit refuses a review record sealed without Cortex's per-installation review key, but an agent that deliberately reads the key file can seal one. Such changes get an "outside the pane" card, which tells you and does not undo the change. An agent that deliberately forges the local session cookie could submit an approval through the pane's route. Before a campaign design is approved its target folder, source folders and thresholds live only in the campaign file. A script can change them there; an approval card that was open at that moment is then retired (Approve on it is refused with "What this approval covers changed since it was shown." and the approval is shown again), but the change is not flagged, and an approval typed in chat, or given on a card shown after the change, records what the file says (the network choice is recorded from the start, and the campaign host refuses links and junctions on the paths it writes). Follow-ups: close those cases, and deny sandboxed reads of `CORTEX_HOME` or keep the cookie secret and the review key in the OS keystore.
- **Git folder guard.** The sandbox does not keep agents out of the git folder in full-access mode, on Linux without bubblewrap, for names that do not exist yet or are links on Linux with bubblewrap and on Windows, and, on those two, in a workspace folder with no repository of its own until one exists (run `git init` yourself first). With confined agents Cortex asks the sandbox before every kit run and does not start the kit where the git folders are not held (a linked `.git`, a git folder as the workspace root, a submodule never initialised, an unregistered nested repository, Linux without bubblewrap); the kit's review and push guards then fail open and the pane says so. In full-access mode, or with one command in a folder without a repository, an agent can make the kit refuse the same way on purpose by adding a diff or filter program to the repository's own git config. Kit processes never fetch, and a repository whose own settings name a transport program (`remote.<name>.uploadpack`, `core.sshCommand` and the like) is refused, so a remote's program is not a way in; in a partial clone a check that needs a missing file version reports a git error (run `git fetch` yourself). The guard was run for real on Windows only; on macOS and on Linux with bubblewrap it is covered by unit tests. [PENDING: run the bwrap and Seatbelt native checks (requests/B06.md R21) or keep this sentence.]
- **Campaign adapters.** `py->go` and `refactor:in-place` are tested against a simulated toolchain only and are not live-verified in this version. [PENDING: L5 and L6 (their reports from the company team's live runs): say whether `cpp->rust` (L5 run with the compilers installed) and `js->ts` were live-verified, and copy that into `BUILD_EVIDENCE` in `integrations/aidlc/src/campaign/adapters/registry.ts`. Today `BUILD_EVIDENCE` is empty, so the pane shows every adapter as "*pair* full loop not live-verified".]
- **Reviews other than design.** The pane records design approvals only. When the per-repo settings require a person's sign-off on implementation, validation or integration, that review is recorded with the kit in a terminal that has the review key, or the sign-off is taken off the gate in the settings; a run that shows Held for it goes on at the next turn end. A pane button for these reviews is a follow-up.
- **Windows: carried tests of a campaign.** A test runner that starts child processes with piped output cannot run in the sandbox on Windows (`node --test` in its default mode, Jest workers, Vitest forks, AVA, `mocha --parallel`). Run the tests in one process: `node --test --experimental-test-isolation=none`, Jest `--runInBand`, Vitest `--pool=threads`. Otherwise the campaign stops with a card that says so, and no unit is translated or parked.
- **Campaign indexer and search.** The product indexes with tree-sitter for C, C++ and Rust and with built-in scanners (or the TypeScript compiler API) for the other languages. It never starts a language server or ctags, and it builds no BM25 index: the language-server and ctags tiers and the BM25 search are tested library code that is not connected in this version.
- **Coverage.** Source coverage is not measured in this version.
- **Kit link check.** Cortex checks right before the kit starts that the kit will not write through a link; a link made between that check and the kit's own write is still followed (follow-up for the kit repository).
- `orchestrated` mode is not offered; the kit's AI review runner (`review run`) is not used.
- No embeddings or vector search; a local-only embedding tier is a recorded follow-up.
- [PENDING: the results of the company team's live runs (TEST-PLAN.md section 7): which live scenarios L1 to L19 passed on the rig, the in-app parity verdict, measured pane and host budgets, and any severity 3 item still open in the review files under `cortex-next/build/defects/` (state at the hand-off: `cortex-next/build/handoff/STATUS.md`).]

## Release step (owner)

```sh
pnpm run release:cortex 0.2.0-rc.2.cortex.4 --dry-run
pnpm run release:cortex 0.2.0-rc.2.cortex.4
pnpm run release:verify --family cortex
```

Then tag `cortex-v0.2.0-rc.2.cortex.4` as `docs/cortex-releases.md` describes. Nothing in this effort is committed or pushed.
