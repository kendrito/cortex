# CLAUDE.md

Rules of engagement for Claude Code (and any other Claude harness) in this repository. The repo follows the **AIDLC**; [`aidlc/README.md`](aidlc/README.md) is the full specification and this file is only its summary.

> If anything below conflicts with `aidlc/README.md`, `aidlc/standards.md`, or `aidlc/process-flow.md`, the AIDLC docs win.

Keep this file short: every subagent inherits it. Put project detail in the docs it links to.

## Required reading order

Start with `python aidlc/cli resume`: the work in flight, what blocks it, and the next commands — those under its Human heading are the human's. The `SessionStart` and `PreCompact` hooks inject its brief form.

Load once per session:

- [`aidlc/core/operating-card.md`](aidlc/core/operating-card.md) — the loop, the rules, where to read more

Read `aidlc/README.md`, `aidlc/process-flow.md`, `aidlc/standards.md`, and `aidlc/task-tracker.md` by section, when the card points there. Every non-trivial change SHALL trace back to a phase in `aidlc/README.md` and a task file under `aidlc/tasks/`.

## The non-negotiables

1. **One change = one task = one set of REQ-IDs.** Every commit references exactly one task. Every task references at least one requirement, or carries an explicit `## Requirements Waiver:` block.
2. **Adaptive depth.** Match ceremony to blast radius:

   | Scope | Required artifacts |
   |-------|--------------------|
   | Trivial (one file, no contract change) | Task file with REQ-ID; `## Design Waiver:` allowed |
   | Standard (one component family) | Task file + LLD update OR design reference |
   | Architectural (cross-component, new contract, schema change) | Task file + HLD + LLD update + (if irreversible) ADR |

3. **Gates are not optional.** Eight gates (G-REQ, G-DES, G-PLN, G-IMP, G-VAL, G-MRG, G-DEP, G-AUD) are machine-verifiable predicates. Run `python aidlc/cli check` before you report a task complete. **If a gate fails, stop and fix; do not bypass.**
4. **Traceability is continuous.** By merge, every requirement → design → task → test → commit edge SHALL exist in linked form.
5. **Agents and humans use the same process** — same task template, commit convention, gates, and audit trail.

## A new piece of work

1. **Intake.** Find or author a REQ-ID; classify scope.
2. **Design.** Update HLD/LLD, or write a Design Waiver, per scope.
3. **Planning.** Create `aidlc/tasks/task-NN-<slug>.md` from `aidlc/templates/task.md` (multi-task work also gets a plan from `aidlc/templates/plan.md`). Add it to `aidlc/task-tracker.md`.
4. **Implementation.** Code + tests on a branch `f/task-NN-<slug>` (or `b/`, `h/`, `r/`, `d/`); every commit starts `Task NN: <summary>`.
5. **Validation.** Full suite green; `python aidlc/cli check` clean; no new traceability orphans.
6. **Integration.** PR, CI green, reviewer approval.
7. **Deploy readiness.** Runbooks, migration notes, feature-flag state.
8. **Audit.** Move the task to `aidlc/tasks/done/`, flip its tracker checkbox.

`## Status:` moves `pending → in_progress → review → complete (commit <sha>, <YYYY-MM-DD>)`; a `complete` task moves to `aidlc/tasks/done/`.

## Commit convention

```
Task NN: one-line summary

Optional body: the why, not the what.

Co-Authored-By: <agent or human> <email>
```

The `Task NN:` prefix is mandatory and machine-checked. `review approve`,
`review init --human`, `review finalize`, `run approve`, and `run answer` are
the human's, never yours. A message naming one goes in a file
(`git commit -F`): the AIDLC hook denies a shell command naming one.

## Conventions

- **Tests carry IDs.** Every new test embeds a `TEST-{TYPE}-{NUMBER}` and a `Verifies: REQ-XXX` tag; the traceability gate harvests them.
- **Manifest.** A committing session writes `aidlc/agent-handoffs/task-NN.yml` (standards §8.1), `agent.adapter: claude-code`.
- **Migrations carry runbook notes** under `docs/operations/` (or your equivalent).
- **No silent waivers.** A skipped artifact needs a `## Requirements Waiver:`, `## Design Waiver:`, or `## Test Waiver:` block with justification, approver, and date.

## Prompt log

The `UserPromptSubmit` and `Stop` hooks in `.claude/settings.json` log every prompt and response under `aidlc/prompt/` to local files: index rows in `sessions/`, bodies in `responses/` (versioned only if `prompt_log.versioned = true`). The versioned `history.md` changes only through `python aidlc/cli log rollup`, one row per session; run it at task close-out and commit it. Never write to the log by hand; read it freely. Redact a leaked secret by replacing the body with `[REDACTED — <reason>]`.

## Orchestration runs

Workflows can run as a team of Claude Code subagents (`/aidlc-run <workflow>`); see `aidlc/adapters/claude-code/README.md`. Inside a run, the AIDLC hooks enforce each agent's scope and write the ledger in `aidlc/.runs/` — never read or edit it. Humans approve checkpoints (`python aidlc/cli run approve`); never approve on their behalf.

On the `claude-code` engine, the project must be the top of a git work tree with a commit (a project in a subdirectory of a larger repository is refused). Each agent works in its own worktree under `.claude/worktrees/`; the hook applies a writer's changes to the branch `aidlc/run/<run>/integration`, which a human reviews and merges — the user's checkout is never changed. After rendering agents or workflows, start a new session before `/aidlc-run`.

## Where things live

| Concern | Location |
|---------|----------|
| Lifecycle, procedure, rules | `aidlc/README.md`, `aidlc/process-flow.md`, `aidlc/standards.md` |
| Active / completed plans | `aidlc/plans/`, `aidlc/plans/done/` |
| Active / completed tasks | `aidlc/tasks/`, `aidlc/tasks/done/` |
| Status dashboard | `aidlc/task-tracker.md` |
| Prompt log | `aidlc/prompt/` |
| CLI and hook handler | `aidlc/cli` |
| Hook config | `.claude/settings.json` |

Project-specific paths (REQs, tests, RTM) follow the host project's conventions.

## When in doubt

Read [`aidlc/process-flow.md`](aidlc/process-flow.md). If it does not answer your question, ask the human before guessing.
