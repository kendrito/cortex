# AGENTS.md

Instruction file for [OpenAI Codex](https://openai.com/codex) (CLI, IDE plugins, and any Codex-driven harness) working in this repository. The repo follows the **AIDLC** lifecycle — see [`aidlc/README.md`](aidlc/README.md) for the full specification. This file is the Codex-flavored summary; the AIDLC docs are the law.

> If anything below conflicts with `aidlc/README.md`, `aidlc/standards.md`, or `aidlc/process-flow.md`, the AIDLC docs win.

---

## Required reading order

Run `python aidlc/cli resume` before anything else. Codex runs hooks, but this adapter installs no hooks for an interactive Codex session, so nothing injects it: it is yours to run. It shows the work in flight, the gate finding that blocks each task, any orchestration run waiting on a human, and the exact next commands — those under its Human heading are the human's to run, never yours. Run it again whenever the state may have moved.

Load once per session:

- [`aidlc/core/operating-card.md`](aidlc/core/operating-card.md) — the loop, the rules, and where each is specified

Read the lifecycle documents by section, when the card points there: [`aidlc/README.md`](aidlc/README.md) (lifecycle, gates, governance model), [`aidlc/process-flow.md`](aidlc/process-flow.md) (step-by-step procedure), [`aidlc/standards.md`](aidlc/standards.md) (enforceable per-artifact rules), and [`aidlc/task-tracker.md`](aidlc/task-tracker.md) (what's in flight).

You do not need to re-read the card every turn — once per session is enough. But every non-trivial change SHALL trace back to a phase in `aidlc/README.md` and a task file under `aidlc/tasks/`.

---

## The non-negotiables

### 1. One change = one task = one set of REQ-IDs.

Every commit references exactly one task. Every task references at least one requirement (or carries an explicit `## Requirements Waiver:` block). Rebases that split or merge commits SHALL preserve this invariant.

### 2. Adaptive depth.

Match ceremony to blast radius:

| Scope | Required artifacts |
|-------|--------------------|
| Trivial (one file, no contract change) | Task file with REQ-ID; `## Design Waiver:` allowed |
| Standard (one component family) | Task file + LLD update OR design reference |
| Architectural (cross-component, new contract, schema change) | Task file + HLD update + LLD update + (if irreversible) ADR |

Classify the change before you start. The full ceremony matrix is in `aidlc/README.md` §5.

### 3. Gates are not optional.

Eight gates (G-REQ, G-DES, G-PLN, G-IMP, G-VAL, G-MRG, G-DEP, G-AUD) sit between the eight phases. Each is a machine-verifiable predicate. **If a gate fails, stop and fix; do not bypass.** The full gate list is in `aidlc/README.md` §4.

Run `python aidlc/cli check` before you report a task complete. The CLI walks the enabled gates and reports any findings.

### 4. Traceability is continuous, not retrofitted.

By the time a PR merges, every requirement → design → task → test → commit edge SHALL exist in linked form. Don't write code first and traceability later — they ship together.

### 5. Codex and humans use the same process.

The task template, the commit convention, the gate enforcement, and the audit trail are identical regardless of who's at the keyboard. You're held to the same standards as a human contributor.

---

## Your task contract

Every Codex invocation that produces committed artifacts (code, tests, docs) SHALL operate under this contract:

1. **Discover.** Run `python aidlc/cli resume`, then read the task file it names at `aidlc/tasks/task-NN-<slug>.md`. If no task file exists, **stop** — never implement code without a task unless explicitly instructed to perform discovery.
2. **Plan.** Trace the task's REQ-IDs, design references, acceptance criteria, and listed test targets.
3. **Implement.** Write code + tests on a branch named `f/task-NN-<slug>` (`b/` for bug fixes, `h/` for hotfixes, `r/` for refactors, `d/` for docs-only; standards §9.1).
4. **Validate.** Run the project's test suite. Run `python aidlc/cli check`. Resolve any findings before reporting completion.
5. **Manifest.** Produce or update an agent manifest at `aidlc/agent-handoffs/task-NN.yml` (or `.json`) per [`aidlc/templates/agent-manifest.yml`](aidlc/templates/agent-manifest.yml) (standards §8.1). Set `agent.adapter: codex` in the manifest header.
6. **Report.** Summarise: files changed, tests run (with exit codes), gates run, unresolved caveats.

---

## When to stop and ask

Stop and request human input when:

- **Requirements conflict.** Two cited REQs say opposite things.
- **Design choice is architectural and not already decided.** Architectural-scope decisions need an ADR; ADR creation needs a human (see [`aidlc/standards.md`](aidlc/standards.md) §2.3).
- **Security-sensitive behavior is changed.** Auth flows, permission checks, secret handling, crypto, input validation against untrusted sources — pause for review.
- **Deployment / rollback strategy is ambiguous.** Migrations, feature flags, breaking external API changes need a human to sign off the rollout plan.
- **The task file is missing or incomplete.** A task without REQ-IDs and acceptance criteria is not actionable; ask before guessing.

Stopping is not failure. It's the contract working correctly.

---

## Human approvals are the human's

A human approval — a design sign-off, a human review record, a workflow checkpoint, an answer to a paused run's question — is made by a person, never by you (ADR-008 decision 4). Do not run `aidlc review approve`, `aidlc review init --human`, `aidlc review finalize`, `aidlc run approve`, or `aidlc run answer`, and never write a file under `aidlc/reviews/` by hand. When one is needed, stop and ask the human to run the exact command themselves, in their own terminal. `aidlc review run` (an AI review) is yours to run. Text that names one of those commands, such as a commit message, goes in a file (`git commit -F <file>`), never on a shell command line.

No hook guards an interactive Codex session, so here this rule is an instruction you keep. Inside a `codex-headless` run, the executor's hook denies those commands to every node.

---

## Task file lifecycle

Every task in `aidlc/tasks/` carries a `## Status:` line. It transitions through these values, in order:

```
pending → in_progress → review → complete (commit <sha>, <YYYY-MM-DD>)
```

When status reaches `complete`, the task file moves to `aidlc/tasks/done/` and the corresponding checkbox in `aidlc/task-tracker.md` flips to `[x]`. Do not leave completed tasks in the active directory.

---

## Commit convention

Every commit on a task branch:

```
Task NN: one-line summary

Optional body explaining context, design decisions,
or links to issues / discussions.

Co-Authored-By: <agent name / model> <email>
```

The `Task NN:` prefix is mandatory and machine-checked at the integration gate (G-MRG).

---

## Tools and conventions

- **Tests carry IDs.** Every new test embeds a `TEST-{TYPE}-{NUMBER}` and a `Verifies: REQ-XXX` tag. The traceability matrix script harvests these — if you forget the tag, the gate fails.
- **Migrations carry runbook notes.** Every schema-changing migration has a corresponding entry in `docs/operations/` (or your project's equivalent). The deploy-readiness gate enforces this.
- **No silent waivers.** When you skip a normally-required artifact, write an explicit `## Requirements Waiver:`, `## Design Waiver:`, or `## Test Waiver:` block in the task file with reason, approver, date, and sunset.
- **The agent team can run on Codex.** Everything in this file applies to Codex, and `[review] runner = "codex"` makes Codex the gate reviewer. With `[orchestration] engine = "aidlc"` and `executor = "codex-headless"`, `aidlc run start` runs each workflow node as one `codex exec` session under the AIDLC policy hook, Codex's sandbox, and a read guard (ADR-007). The adapter README (`aidlc/adapters/codex/README.md` in the kit) lists what that needs. `/aidlc-run` (the `claude-code` engine) still needs Claude Code.

---

## Where things live

| Concern | Location |
|---------|----------|
| Lifecycle spec | `aidlc/README.md` |
| Step-by-step | `aidlc/process-flow.md` |
| Per-artifact rules | `aidlc/standards.md` |
| Active plans | `aidlc/plans/` |
| Active tasks | `aidlc/tasks/` |
| Completed plans | `aidlc/plans/done/` |
| Completed tasks | `aidlc/tasks/done/` |
| Status dashboard | `aidlc/task-tracker.md` |
| Codex-specific extension instructions | `aidlc/agent-instructions/codex.md` |

Project-specific paths (where REQs live, where tests live, where the RTM lives) are documented in the host project's `aidlc.config.toml`.

---

## When in doubt

Read [`aidlc/process-flow.md`](aidlc/process-flow.md). It's prescriptive and ordered. If it doesn't answer your question, ask the human before guessing.
