# AI Development Life Cycle (AIDLC)

**Document ID:** AIDLC-001
**Version:** 1.0
**Date:** 2026-04-21
**Status:** Approved
**Owners:** Technical Lead (architecture), All contributors (execution)

This document defines the canonical development lifecycle of the AIDLC kit. Every host project that adopts this kit gets the same lifecycle, parameterised through `aidlc.config.toml`. It is the source of truth for how work enters, moves through, and exits a repository — for humans and for AI agents alike.

Project-specific paths, component decompositions, and CSCI mappings live in the host project's `aidlc.config.toml` (and, for full-profile projects, in their `[[components.list]]` entries). They do **not** belong in this document. This document describes the lifecycle; the config file describes where each artifact lives in your repo.

---

## 0. Companion documents

| Document | Purpose |
|----------|---------|
| [`README.md`](./README.md) (this file) | Phase definitions, governance model, control gates |
| [`process-flow.md`](./process-flow.md) | Step-by-step execution guide, idea → deployed feature |
| [`standards.md`](./standards.md) | Enforceable quality bars per artifact type |
| [`profiles.md`](./profiles.md) | Per-profile matrix of what each rigor level enables |
| [`templates/plan.md`](./templates/plan.md) | Mandatory shape of plan files |
| [`templates/task.md`](./templates/task.md) | Mandatory shape of task files (Standard and Architectural scope) |
| [`templates/task-trivial.md`](./templates/task-trivial.md) | Mandatory shape of a Trivial task file (nine sections, one file) |
| [`templates/`](./templates/) | All other artifact templates (REQ, HLD, LLD, ADR, runbook, …) |
| [`task-tracker.md`](./task-tracker.md) | Live status index (authoritative for "what is in flight") |
| [`core/agent-operating-contract.md`](./core/agent-operating-contract.md) | Canonical contract for how an agent behaves in this lifecycle |
| [`core/operating-card.md`](./core/operating-card.md) | One-page operating card: the loop and the rules, each linked to its section here; the only document an instruction file loads every session |
| [`agents/README.md`](./agents/README.md) | The agent registry (`assisted` mode and above) |
| [`packs/README.md`](./packs/README.md) | Capability packs (`assisted` mode and above) |
| [`workflows/README.md`](./workflows/README.md) | Workflow definitions (`orchestrated` mode) |

### Document hierarchy

Four levels, each with one job. A rule stated at two levels is a rule that will
eventually differ between them:

| Level | Document | Answers |
|-------|----------|---------|
| Product | repository root `README.md` | What is this, and how do I adopt it? |
| Normative | this file, `standards.md`, `process-flow.md` | What must be true? |
| Agent contract | `core/agent-operating-contract.md` | How does an agent behave here? |
| Bootstrap | the generated region in `CLAUDE.md` / `AGENTS.md` / `AI_AGENT.md` | Where do I start reading? |

Only the bootstrap level is generated. The other three are written.

---

## 1. Design principles

The AIDLC is constrained by five hard principles. Every rule below derives from one of them.

| # | Principle | Implication |
|---|-----------|-------------|
| 1 | **One change = one commit = one task = one set of REQ-IDs.** | Every commit is auditable to a single narrative. Rebases that split or merge commits must preserve this invariant. |
| 2 | **Automated checks beat written rules.** | Every rule that can be enforced by a script, git hook, or CI job SHALL be. Written rules without enforcement are treated as informational only. |
| 3 | **Adaptive depth: minimal ceremony for trivial changes, full ceremony for architectural ones.** | A typo fix does not need an HLD. A new API endpoint does. The governance overhead matches the blast radius. |
| 4 | **Agents and humans use the same process.** | The task template, the commit convention, the gate enforcement, and the audit trail are identical regardless of who (or what) is driving the keyboard. |
| 5 | **Traceability is continuous, not retrofitted.** | A requirement, design doc, task, test, and commit MUST exist in linked form at merge time — never reconstructed after the fact. |

---

## 2. Lifecycle overview

```
                                  ADAPTIVE DEPTH
                                        ▼
 ┌─────────┐   ┌────────┐   ┌─────────┐   ┌─────────────┐   ┌──────────┐   ┌────────────┐   ┌─────────┐   ┌──────┐
 │ Intake  │──▶│ Design │──▶│ Planning │──▶│Implementation│──▶│Validation│──▶│Integration │──▶│ Deploy  │──▶│Audit │
 └─────────┘   └────────┘   └─────────┘   └─────────────┘   └──────────┘   └────────────┘   └─────────┘   └──────┘
     │              │              │              │                │                │               │            │
     ▼              ▼              ▼              ▼                ▼                ▼               ▼            ▼
  G-REQ         G-DES         G-PLN          G-IMP            G-VAL             G-MRG            G-DEP        G-AUD
 Gate #1       Gate #2       Gate #3        Gate #4          Gate #5           Gate #6          Gate #7      Gate #8
```

Eight phases; eight gates. Every gate is a machine-verifiable predicate (see §4).

### 2.1 Phase summary

| # | Phase | Artifact(s) produced | Primary owner |
|---|-------|----------------------|---------------|
| 1 | Intake | REQ entry under the host project's `paths.requirements` (e.g. `REQ-001` on flat profiles, `REQ-CSCI-XX-NNN` on full-profile / CSCI-style projects) | Tech-Lead + requestor |
| 2 | Design | HLD update, LLD update, or ADR | Tech-Lead |
| 3 | Planning | `aidlc/plans/plan-<name>.md` + `aidlc/tasks/task-NN-<slug>.md` | Tech-Lead or delegate |
| 4 | Implementation | Code + tests | Backend / Frontend engineer or agent |
| 5 | Validation | Passing test suite, regenerated RTM | Implementer |
| 6 | Integration | Green CI, merged PR | Tech-Lead (reviewer) |
| 7 | Deployment | Runbook update, migration note, feature-flag state | Tech-Lead + ops owner |
| 8 | Audit | Task file moved to `done/`, tracker updated, RTM re-baselined | Automated + implementer |

---

## 3. Phase specifications

Each phase specification is written to the same schema:

- **Purpose** — one-sentence mission
- **Entry criteria** — what must be true to start the phase
- **Inputs** — what the phase consumes
- **Activities** — what happens during the phase
- **Outputs** — what the phase produces
- **Exit criteria** — what must be true to end the phase
- **Artifacts** — which files are created or modified
- **Human vs AI responsibilities** — division of labour
- **Validation mechanisms** — how correctness is enforced

---

### Phase 1 — Intake

**Purpose.** Translate a change request (feature, bug, refactor) into a formal requirement that can be designed, implemented, tested, and traced.

**Entry criteria.**
- A change request exists in one of: GitHub issue, user message, operational alert, or internal backlog.
- The requestor has articulated the *outcome* (what should be true after), not only the *action* (what should be done).

**Inputs.**
- The raw request text
- Existing CSCI specifications (to identify which CSCI the change belongs to)
- Existing RTM (to spot overlap with existing REQs)

**Activities.**
- **Triage.** Classify as Feature / Bug Fix / Infrastructure / Refactor / Hotfix.
- **Scope assessment.** Determine blast radius: trivial (one file, no API change) / standard (single component) / architectural (cross-CSCI).
- **REQ identification.** Either (a) the change is covered by an existing `REQ-CSCI-XX-NNN` — reuse it; or (b) a new REQ is authored in the appropriate CSCI doc under the next available ID.
- **Priority assignment.** P0 / P1 / P2 / P3 per `REQUIREMENT_TEMPLATE.md`.

**Outputs.**
- A REQ-ID — existing or newly written — that governs the work.

**Exit criteria.**
- REQ-ID exists with `Status: Draft` or higher in a committed CSCI document.
- REQ-ID is referenced in the forthcoming task file's `## Requirements` section.

**Artifacts.**
- The host project's requirements directory (`paths.requirements`) — modified. On full-profile projects this is typically `docs/requirements/CSCI-NN-<NAME>.md`; on flat profiles it is whatever single file or directory the host picked.

**Human vs AI.**
- **Human** — authoring non-trivial REQs (business judgement required).
- **AI** — drafting REQ text for trivial / mechanical changes, cross-referencing the RTM for duplicates.

**Validation.**
- `python aidlc/cli check --gate validation` (`aidlc/cli/verifiers/rtm.py`) rejects orphaned REQ definitions.
- `python aidlc/cli check --gate intake` (`aidlc/cli/verifiers/intake.py`) rejects tasks that cite non-existent REQ-IDs.

---

### Phase 2 — Design

**Purpose.** Decide how the change will be implemented at the level appropriate to its blast radius, BEFORE any code is written.

**Entry criteria.**
- Gate G-REQ has passed (§4.1).
- Scope classification from Phase 1 is known.

**Inputs.**
- REQ(s) from Phase 1
- Existing HLD for the affected CSCI
- Existing LLD for the affected module
- Existing ADRs for adjacent decisions

**Activities.** The activity depth is dictated by scope:

| Scope | Required design artifact | Permitted waiver |
|-------|-------------------------|-------------------|
| Trivial | None; `## Design Waiver:` block in task file | Yes |
| Standard | LLD update OR new LLD section | Reviewer approval |
| Architectural | HLD update + LLD update + (if irreversible) ADR | Not permitted |

- **HLD update.** When a component boundary, external contract, or cross-CSCI relationship changes.
- **LLD update.** When an internal schema, algorithm, API endpoint, or component prop contract changes.
- **ADR.** When the decision is irreversible (framework selection, protocol choice, data-format commitment) — follow the Michael Nygard template.

**Outputs.**
- Updated design document(s)
- Design reference string(s) to be cited by the task file

**Exit criteria.**
- Every downstream task file cites at least one design reference (path + section) OR carries a tech-lead-approved `## Design Waiver:` block.

**Artifacts.**
- `docs/design/hld/DES-<CSCI>-HLD.md` — modified or created
- `docs/design/lld/DES-<CSCI>-LLD-<TOPIC>.md` — modified or created
- `docs/architecture/ADR-NNN-<slug>.md` — created (for architectural scope)

**Human vs AI.**
- **Human** — originating novel design decisions, making technology choices.
- **AI** — executing already-decided designs at scale, authoring boilerplate sections, updating docs when code ships that is already covered by an existing design (with manifest verification — see §6).

**Validation.**
- `python aidlc/cli check --gate design` (`aidlc/cli/verifiers/design_refs.py`) walks each task file and confirms every design reference resolves to a real file + section header.

---

### Phase 3 — Planning

**Purpose.** Decompose the design into atomic, trackable tasks with dependencies, acceptance criteria, and an execution order.

**Entry criteria.**
- Gate G-DES has passed.

**Inputs.**
- REQ(s) and design reference(s)
- Existing task-tracker and plan files (to avoid duplication)

**Activities.**

- **Single-task work** — Create one task file in `aidlc/tasks/task-NN-<slug>.md` following `templates/task.md` (or `templates/task-trivial.md` for a Trivial change). No plan file needed.
- **Multi-task work (≥ 2 tasks)** — Create a plan file in `aidlc/plans/plan-<name>.md` following `templates/plan.md`. Plan holds the dependency graph + swarm schedule. Each task in the plan's breakdown table gets its own task file.

**Dependencies.** Each task file's `## Dependencies` section lists upstream task IDs AND upstream REQ/design references. The plan file visualises dependencies as ASCII arrows or Mermaid.

**Swarming.** Plans with ≥ 3 parallelisable tasks SHALL include a `## Swarm Schedule` section. Waves assign tasks to role slots (`tech-lead`, `backend-engineer`, `frontend-engineer`) drawn from the team roster the host project supplies at `[swarming].team_file` (defaults to `aidlc/team.json`; the kit does not ship one).

**Outputs.**
- `aidlc/plans/plan-<name>.md` (for multi-task work)
- N × `aidlc/tasks/task-NN-<slug>.md` files
- Updated `aidlc/task-tracker.md` with checkboxes for every new task

**Exit criteria.**
- Every task file cites: REQ-ID(s), design reference(s), acceptance criteria, testing requirements, dependencies, risks.
- Every task checkbox is reflected in the tracker.

**Artifacts.**
- `aidlc/plans/plan-<name>.md`
- `aidlc/tasks/task-NN-<slug>.md`
- `aidlc/task-tracker.md` — modified

**Human vs AI.**
- **Human** — setting plan-level priorities and execution order; approving swarm assignments.
- **AI** — drafting task files from a plan outline; generating dependency graphs from task body content; suggesting swarm waves.

**Validation.**
- `python aidlc/cli check --gate planning` (`aidlc/cli/verifiers/task_schema.py` + `plan_schema.py`) validates every task and plan file against the templates and standards.

---

### Phase 4 — Implementation

**Purpose.** Produce code and tests that satisfy the task's acceptance criteria.

**Entry criteria.**
- Gate G-PLN has passed.
- Task status transitions from `pending` to `in_progress`.

**Inputs.**
- Task file
- All referenced REQ / design / test-id specifications
- `CLAUDE.md` + topic-specific guides

**Activities.**
- Write code under the directories the host project lists in `paths.source`.
- Write tests under the directories listed in `paths.tests`.
- Every new test carries a `TEST-{TYPE}-{NUMBER}` ID matching `identifiers.test_id_format` and a `Verifies: <REQ-ID>` tag matching `identifiers.req_id_format`.
- Commit early, commit often, but every commit message SHALL reference the task with the prefix configured in `identifiers.commit_prefix` (default `Task NN: <summary>`).

**Outputs.**
- N commits on the task's branch
- New or modified source files
- New or modified test files

**Exit criteria.**
- All acceptance criteria from the task file are satisfied.
- New tests are written and tagged.
- The host project's local test suite (whatever runner it uses) is green.

**Artifacts.**
- Source code
- Test code

**Human vs AI.**
- **Human** — final code review, judgement calls on edge cases, security-sensitive code.
- **AI** — autonomous implementation from well-defined tasks, test authoring, boilerplate generation. Agent outputs SHALL be accompanied by a machine-readable manifest (§6).

**Validation.**
- The host project's own local test commands (run before push)
- Pre-commit hook: `ruff check`, `eslint`, basic sanity

---

### Phase 5 — Validation

**Purpose.** Prove that the implementation satisfies its requirements, end-to-end.

**Entry criteria.**
- Gate G-IMP has passed.

**Inputs.**
- The implementation from Phase 4
- The test suite

**Activities.**
- Run the host project's full test suite as a single invocation per language/runtime, writing a JUnit XML report (`[paths].test_results`) for G-VAL to judge coverage from (§4.5). Single-invocation runs catch isolation bugs that per-file runs miss.
- Run end-to-end / browser tests for tasks that touch user-facing flows (whatever runner the project uses).
- Regenerate the RTM at the path configured under `paths.rtm`.
- Run `python aidlc/cli check --gate validation` and confirm: (a) zero NEW orphans vs the committed baseline; (b) every new REQ-ID has at least one tagged test; (c) every new test has a `Verifies:` tag.

**Outputs.**
- Green test output
- Regenerated RTM (path configured under `paths.rtm`)
- Clean `python aidlc/cli check --gate validation` run

**Exit criteria.**
- All four verification commands return zero.
- Test coverage targets (backend 100 % via `fail_under=100`, frontend soft target) maintained.

**Artifacts.**
- `docs/verification/RTM.md` — regenerated
- `docs/verification/RTM-waivers.md` — updated only when a pre-existing orphan is being fixed

**Human vs AI.**
- **Human** — triaging failures, deciding whether a new failure is a test bug or an implementation bug.
- **AI** — running the suites, reporting failures, proposing fixes for mechanical breakage (e.g., updated API response shape cascading through assertions).

**Validation.** See §4 (gates G-IMP, G-VAL).

---

### Phase 6 — Integration

**Purpose.** Merge the change into the protected branch under a repeatable, auditable CI gate.

**Entry criteria.**
- Gate G-VAL has passed.
- Task's branch has been pushed to origin.

**Inputs.**
- The PR (or direct push to feature branch)
- CI configuration
- The reviewer(s)

**Activities.**
- Open a PR (or, for solo-developer flows, fast-forward a feature branch and merge directly).
- CI runs: backend-lint, backend-test, frontend-lint, frontend-test, build, `rtm-verify`, `task-schema-verify`, `agent-manifest-verify` (where applicable).
- Reviewer checks: architectural compliance, test adequacy, docs completeness.
- Merge.

**Outputs.**
- A merge commit (or fast-forward set) on `main` (or integration branch).

**Exit criteria.**
- All CI jobs green.
- Reviewer approval recorded (for PR-based flows).
- Task file `Status:` line updated with the merge-commit SHA.

**Artifacts.**
- `aidlc/tasks/task-NN-<slug>.md` — `Status:` updated

**Human vs AI.**
- **Human** — code review for architectural concerns; approval.
- **AI** — drafting PR descriptions from task file content; flagging diffs that appear to exceed task scope.

**Validation.**
- Branch protection rules on `main` enforce all CI jobs + 1 human approval for PRs (see `docs/operations/branch-protection.md` (kit repository) for setup; `aidlc doctor` probes it).
- `python aidlc/cli check --gate integration` verifies each completed task's recorded merge SHA carries the `Task NN:` prefix. Flipping the tracker checkbox is part of the audit step (§4.8), enforced by G-AUD — not an automatic hook.

---

### Phase 7 — Deployment Readiness

**Purpose.** Ensure operational artifacts are updated BEFORE the change reaches production.

**Entry criteria.**
- Gate G-MRG has passed.
- The change's production impact has been classified (see §4.7).

**Inputs.**
- The merged change
- Current state of `docs/operations/`
- Feature-flag registry (if applicable)

**Activities.** Depth by impact class:

| Impact class | Required artifact |
|--------------|-------------------|
| **No ops surface change** | None; task proceeds to Audit. |
| **Schema change** | Migration tested; rollback plan in task file. |
| **External API change** | `docs/operations/` runbook updated. |
| **New user-facing feature** | Feature-flag state documented; rollout plan in task file. |
| **Breaking change** | Cutover plan + rollback procedure, separate from the implementation task. |

**Outputs.**
- Runbook update(s), migration note(s), feature-flag state.

**Exit criteria.**
- Every impact-class-mandated artifact exists and is committed on the same branch as the implementation.

**Artifacts.**
- `docs/operations/*.md`
- `docs/reports/*.md` (for one-off migrations or cutovers)

**Human vs AI.**
- **Human** — approving the rollout plan; executing the deployment.
- **AI** — drafting runbook additions from schema diffs; generating migration plans.

**Validation.**
- `python aidlc/cli check --gate deployment` (`aidlc/cli/verifiers/deployment.py`) — when a new migration appears in the branch's diff range, the runbook directory must be updated in the same range.

---

### Phase 8 — Audit & Traceability

**Purpose.** Close the loop. Make every completed piece of work discoverable from three independent directions (REQ, commit, task) and preserved forever.

**Entry criteria.**
- Gate G-DEP has passed.

**Inputs.**
- The merged change
- The task file
- The tracker

**Activities.**
- Update task file `## Status:` to `complete (commit <sha>, <YYYY-MM-DD>)`.
- Move task file from `aidlc/tasks/` to `aidlc/tasks/done/`.
- Flip the checkbox in `aidlc/task-tracker.md`.
- When ALL tasks in a plan are complete: update the plan's header with `**Status: COMPLETE**`, move the plan from `aidlc/plans/` to `aidlc/plans/done/`, and collapse its tracker section under `<details>`.
- Regenerate the RTM (`python aidlc/cli check --gate validation --write-rtm <paths.rtm>`) and commit.
- At release milestones, cut a git tag (e.g., `legacy-final`) preserving the pre-milestone HEAD.

**Outputs.**
- Final task / plan state
- Updated RTM
- Git tag (if milestone)

**Exit criteria.**
- All four of: task file in `done/`, tracker flipped, RTM regenerated, commit SHA recorded.

**Artifacts.**
- `aidlc/tasks/done/task-NN-<slug>.md`
- `aidlc/plans/done/plan-<name>.md` (at plan completion)
- `aidlc/task-tracker.md`
- `docs/verification/RTM.md`

**Human vs AI.**
- **Human** — plan-level archival decisions, milestone tag choices.
- **AI** — mechanical moves, checkbox flips, RTM regen, performed as part of the audit step and verified by G-AUD.

**Validation.**
- `python aidlc/cli check --gate audit` (`aidlc/cli/verifiers/audit.py`) — fails when a merged commit references a task that is NOT in `aidlc/tasks/done/`, or when a task in `done/` carries a non-`complete` status.

---

## 4. Control gates

Each gate is a machine-verifiable predicate checked at phase transitions. Gates are implemented as Python modules under [`cli/verifiers/`](./cli/verifiers/) and run via `python aidlc/cli check` (or, in package mode, `aidlc check`). The CLI is the single entry point. Run `python aidlc/cli hooks install` to wire it into git pre-commit / pre-push hooks (honoring `[hooks].pre_commit_validation`), and use the shipped CI template for pull-request enforcement — see §6.3.

### 4.1 G-REQ — Intake Gate (→ Design)

**Checks at:** Task file creation
**Fails when:**
- Task file's `## Requirements` section is empty AND no `## Requirements Waiver:` block is present.
- A cited REQ-ID is not defined in any file under the host project's `paths.requirements` (typically `docs/requirements/CSCI-*.md` on full-profile / CSCI-style projects, or a flat requirements doc on `minimal` / `standard` profiles).
**Enforcement:** `python aidlc/cli check --gate intake` (`aidlc/cli/verifiers/intake.py`).

### 4.2 G-DES — Design Gate (→ Planning)

**Checks at:** Task file creation
**Fails when:**
- Scope is "standard" or "architectural" AND task cites no design reference AND no `## Design Waiver:` block is present.
- A cited design reference's file does not exist OR the referenced section header is missing.
**Enforcement:** `python aidlc/cli check --gate design` (`aidlc/cli/verifiers/design_refs.py`).

### 4.3 G-PLN — Planning Gate (→ Implementation)

**Checks at:** Task status transition from `pending` → `in_progress`
**Fails when:**
- Task file fails the schema for its declared scope — every section of `templates/task.md` for Standard and Architectural, the nine of `templates/task-trivial.md` for Trivial (standards §3.2) — or an active Trivial task declares more than one file to modify, or any to create (TSK-3.7).
- The task is `in_progress`, `review`, or `complete` and a `Task NN` named under its `## Dependencies` is not `complete`, or has no task file (standards TSK-3.8). Requirement and design references in that section are not dependencies.
- Plan exists for this task but the task is not listed in the plan's breakdown table.
- The task is Standard or Architectural, `in_progress` or `review`, and its design is not approved by a human as `[review].design_precondition` requires — a sealed `mode: human` design record (or, on the standard profile for Standard scope, approved design documents). The finding names the command the human runs (standards REV-14.10).
**Enforcement:** `python aidlc/cli check --gate planning` (`aidlc/cli/verifiers/task_schema.py` + `plan_schema.py`).

### 4.4 G-IMP — Implementation Gate (→ Validation)

**Checks at:** Local commit
**Fails when:**
- Any commit on the task branch does not reference the task ID in its first line.
- Any new test lacks a `TEST-{TYPE}-{NUMBER}` ID or a `Verifies:` tag.
- A changed test is weakened (assertion removed, skip added, tag retargeted) without a `## Test Modification:` block in an active task.
- An agent handoff manifest under `aidlc/agent-handoffs/` is invalid.

Lint, formatting, and type checks are the host project's CI, not this gate (standards §7.4).
**Enforcement:** `python aidlc/cli check --gate implementation` (`aidlc/cli/verifiers/implementation.py`).

### 4.5 G-VAL — Validation Gate (→ Integration)

**Checks at:** Pre-push
**Fails when:**
- The host project's full test suite is not green.
- `python aidlc/cli check --gate validation` reports NEW orphans (pre-existing orphans exempted via the waiver list).
- A test tagged `Verifies: <REQ>` failed in the test results — an error naming the requirement.

**Test results.** The gate reads a JUnit XML report — `--results <path>[,<path>]`, else `[paths].test_results` (globs allowed) — and counts a requirement covered only when at least one test tagged `Verifies: <REQ>` ran and passed in it. A REQ whose tagged tests are absent from the report, or only skipped, is reported "not run". Without a report, coverage is *static* — a tag counts with no run behind it — and the gate says so: a warning on `standard`, an error on `full` and `maintainer` (`[validation].require_results`). Run the suite with a JUnit report first: `python -m pytest --junitxml=build/junit.xml`, or `npx vitest run --reporter=junit --outputFile=build/junit.xml`. A testcase is matched to its test file by its `file` attribute when the runner writes one, else by its classname — pytest's default report has no `file`, so `tests.test_x.TestCase` maps to `tests/test_x.py`. The regenerated RTM (`--write-rtm`) never reads results, so it stays byte-stable.

**Enforcement:** Pre-push hook calling `python aidlc/cli check` with `[paths].test_results`, and the CI step `python aidlc/cli check --strict --results build/junit.xml` after the test run.

### 4.6 G-MRG — Integration Gate (→ Deploy Ready)

**Checks at:** PR merge / direct push to `main`
**Fails when:**
- Any of the host project's CI jobs fail (lint, build, tests, …).
- `python aidlc/cli check --strict` fails on any enabled gate.
- Task file `## Status:` line has not been updated with a commit SHA that exists in history.
**Enforcement:** Host project's CI workflow + branch protection rules. The kit ships a ready-made workflow ([`templates/ci/github-actions-aidlc.yml`](./templates/ci/github-actions-aidlc.yml), installed by `aidlc init` when `.github/` exists) and a setup guide (`docs/operations/branch-protection.md` (kit repository)); `aidlc doctor` probes for both and warns when they're missing. `python aidlc/cli check --gate integration` additionally verifies each completed task's recorded merge SHA carries the `Task NN:` prefix.

### 4.7 G-DEP — Deployment Readiness Gate (→ Audit)

**Checks at:** Post-merge, before tagging a release
**Fails when:**
- A new migration was added in the merge range under any directory listed in `paths.migrations` (or the kit's default migration directories) but no file under `paths.runbooks` was modified.
- A new external API route appears in the diff but the file/directory at `paths.api_reference` is not updated.
- A new feature flag identifier appears in the diff but the file at `paths.feature_flags` is not updated.
**Enforcement:** `python aidlc/cli check --gate deployment` (`aidlc/cli/verifiers/deployment.py`) run by CI on the integration branch's diff range.

### 4.8 G-AUD — Audit Gate (task / plan close-out)

**Checks at:** Task move from open to `done/`
**Fails when:**
- Task file's `## Status:` line does not match `complete (commit <sha>, <YYYY-MM-DD>)`.
- The cited commit SHA is not reachable from `origin/main`.
- The tracker checkbox is still unticked.
- The regenerated RTM shows fewer test-REQ links than before the task (a sign that tests were removed without a REQ being deprecated).
- A task completed on or after `[audit].since` lacks a sealed APPROVE record for a gate the profile requires, or the record is stale at completion (standards REV-14.11).
- A Trivial task completed on or after `[audit].since` has commits that changed more than one file (standards TSK-3.7).
**Enforcement:** `python aidlc/cli check --gate audit` (`aidlc/cli/verifiers/audit.py`) run by CI; surfaces violations as findings in the gate report.

---

## 5. Adaptive depth — ceremony matrix

Not every change deserves a full HLD+LLD+plan. This matrix codifies what's required at each scope level.

| Activity | Trivial | Standard | Architectural |
|----------|---------|----------|---------------|
| REQ-ID assignment | MANDATORY (reuse allowed) | MANDATORY | MANDATORY (new) |
| HLD update | Waivable | Optional | MANDATORY |
| LLD update | Waivable | MANDATORY | MANDATORY |
| ADR | Not required | Not required | MANDATORY if decision is irreversible |
| Plan file | Not required | Optional | MANDATORY for ≥ 2 tasks |
| Task file | MANDATORY — the schema for its declared scope: nine sections (`templates/task-trivial.md`), one file | MANDATORY — the schema for its declared scope: every section (`templates/task.md`) | MANDATORY (one per sub-task) — every section (`templates/task.md`) |
| Test addition | None — the one file may be a test; a change that needs a new test beside it is Standard (TSK-3.7) | MANDATORY | MANDATORY |
| Runbook update | Not required | Only if ops surface changes | MANDATORY |
| Review (recorded) | Self-review OK | Reviewer required — AI or human review record satisfies | Tech-Lead required — a `mode: human` review record is mandatory (AI review may accompany, never replaces) |
| Release tag | Not required | Not required | MANDATORY at milestone |

**Scope classification (informal heuristic).**
- **Trivial** — one file, one concept, no external contract change, no schema change. Examples: typo fix, single-line log-message improvement, a misleading comment. (A test-tag correction is not one: it changes the generated RTM too.) The one-file bound is checked: at planning against the files the task declares, at audit against the files its commits changed (standards TSK-3.7).
- **Standard** — one component family, contained blast radius, no new external API. Examples: new React component, new SQL query, refactor within a service.
- **Architectural** — cross-CSCI, new external contract, new framework dependency, schema change, security-sensitive. Examples: adding a new endpoint, introducing a new external service, changing auth model.

Ambiguous cases escalate to the Tech-Lead for classification before Phase 2 starts.

---

## 6. Agentic workflow model

### 6.1 Autonomy posture

| Phase | Autonomy level |
|-------|----------------|
| 1. Intake | **Assisted** — agent drafts REQ; human approves for non-trivial |
| 2. Design | **Assisted** — agent updates docs when ordered to; human originates novel decisions |
| 3. Planning | **Autonomous** for task decomposition given a plan outline; human approves swarm schedule |
| 4. Implementation | **Autonomous** from a well-specified task |
| 5. Validation | **Autonomous** — agent runs and reports |
| 6. Integration | **Assisted** — agent drafts PR body; human approves merge |
| 7. Deploy Readiness | **Assisted** — agent drafts runbook updates; human approves rollout |
| 8. Audit | **Autonomous** — scripted moves and tracker updates |

### 6.2 Agent task contract

Every agent invocation SHALL receive the following inputs, in this shape:

```
task_file_path:     aidlc/tasks/task-NN-<slug>.md
req_ids:            [REQ-CSCI-XX-NNN, …]
design_refs:        [docs/design/lld/DES-<X>-LLD.md#section, …]
acceptance_criteria: (verbatim copy from task file)
test_targets:       [paths that MUST pass after the change]
output_manifest:    <where the agent will write a machine-readable result>
```

Every agent invocation SHALL produce a manifest at `output_manifest`. The example below is a complete, minimal manifest that passes `aidlc/cli/verifiers/agent_manifest.py`; for the fully-populated shape (with `files_created[*].references`, `tests_added`, and richer `commits`), see the canonical template at [`templates/agent-manifest.yml`](./templates/agent-manifest.yml).

```yaml
schema_version: 1
task_id: 42
task_file: aidlc/tasks/task-42-example.md
agent:
  name: Claude Code
  model: claude-opus-4-7
  role: backend-engineer
  adapter: claude-code           # one of: claude-code, codex, generic
started_at: 2026-04-29T12:00:00Z
completed_at: 2026-04-29T12:30:00Z
commits:
  - sha: abc1234
    summary: "Task 42: implement X"
files_created: []                # see templates/agent-manifest.yml for the populated shape
files_modified: []
tests_run:
  commands:
    - command: python -m pytest
      passed: 553
      failed: 0
      skipped: 2
      exit_code: 0
rtm_delta:
  new_orphan_reqs: []
  new_orphan_tests: []
  resolved_orphans: []
caveats: |
  Free-form notes the agent wants to pass to the next agent or to the human reviewer.
```

`python aidlc/cli check --gate implementation` runs `aidlc/cli/verifiers/agent_manifest.py` against every file in `aidlc/agent-handoffs/` and fails the build when (a) any cited path does not exist, (b) any cited REQ-ID does not match the configured `req_id_format` regex, or (c) any test command in `tests_run.commands[]` reports a non-zero `exit_code`. See `aidlc/standards.md` §8 for the full schema.

### 6.3 Swarming — multi-agent concurrency

Plans with ≥ 3 parallelisable tasks include a `## Swarm Schedule` section. The format:

```markdown
## Swarm Schedule

**Wave 1** (start immediately, N parallel):
| Agent | Role | Task | Rationale |
|-------|------|------|-----------|
| A | backend-engineer | Task 31 | Foundational infra, blocks 32 and 34. |
| B | frontend-engineer | Task 33 | Zero dependencies. |

**Wave 2** (depends on Wave 1 completion):
…
```

Roles are drawn from the host project's team roster (`[swarming].team_file`, default `aidlc/team.json`). An agent receives its role identity when invoked and is expected to operate within that role's `owns:` boundaries.

### 6.4 Handoffs

When Wave N completes, each finishing agent writes a handoff manifest to `aidlc/agent-handoffs/<task-id>.yml`. Wave N+1 agents read these manifests before starting, instead of re-scanning the repo. The bundled CLI provides `python aidlc/cli manifest init --task NN` to scaffold a manifest from the task file. Convenience wrappers like `scripts/agent_handoff.py` (write) or `scripts/agent_pickup.py` (query by wave) are *host-project optional automation* — they are not bundled with AIDLC.

### 6.5 Coordinator role

A coordinator (human or privileged agent) manages the swarm:
- Assigns agents to waves using the plan's schedule.
- Resolves conflicts when two agents touch the same file.
- Is the only actor authorised to merge wave outputs into the integration branch.

In single-operator flows, the human is always the coordinator.

---

## 7. Repository mapping

The target AIDLC maps to existing directories as follows.

| Phase | Configured paths (in `aidlc.config.toml`) | Verifier |
|-------|--------------------------------------------|----------|
| 1. Intake | `paths.requirements` | `aidlc/cli/verifiers/intake.py` |
| 2. Design | `paths.design_hld`, `paths.design_lld`, `paths.adrs` | `aidlc/cli/verifiers/design_refs.py` |
| 3. Planning | `aidlc/plans/`, `aidlc/tasks/` | `aidlc/cli/verifiers/task_schema.py` + `plan_schema.py` |
| 4. Implementation | `paths.source`, `paths.tests`, `aidlc/agent-handoffs/` | `aidlc/cli/verifiers/implementation.py` + `agent_manifest.py` |
| 5. Validation | `paths.rtm`, `paths.rtm_waivers` | `aidlc/cli/verifiers/rtm.py` |
| 6. Integration | (host project's CI surface) | None — CI is the source of truth |
| 7. Deploy Readiness | `paths.runbooks`, `paths.migrations`, `paths.api_reference`, `paths.feature_flags` | `aidlc/cli/verifiers/deployment.py` |
| 8. Audit | `aidlc/tasks/done/`, `aidlc/plans/done/`, `aidlc/task-tracker.md`, git tags | `aidlc/cli/verifiers/audit.py` |

Artifacts introduced by this AIDLC (all bundled with the kit; profile picks which are required):

| Path | Purpose |
|------|---------|
| `aidlc/README.md` | This document |
| `aidlc/process-flow.md` | Step-by-step execution guide |
| `aidlc/standards.md` | Enforceable per-artifact standards |
| `aidlc/core/gates.yml` | Machine-readable gate registry |
| `aidlc/agent-handoffs/` | Per-task agent manifests |
| `aidlc/templates/rtm-waivers.md` | Explicit list of tolerated pre-existing orphans |
| `aidlc/cli/verifiers/task_schema.py` | Task-file shape validator |
| `aidlc/cli/verifiers/plan_schema.py` | Plan-file shape validator |
| `aidlc/cli/verifiers/design_refs.py` | Design-reference reachability check |
| `aidlc/cli/verifiers/agent_manifest.py` | Agent-output validator |
| `aidlc/cli/verifiers/deployment.py` | Phase 7 gate |
| `aidlc/cli/verifiers/audit.py` | Phase 8 gate |
| `aidlc/cli/commands/doctor.py` | Installation / configuration validator |
| `aidlc/cli/commands/manifest.py` | Manifest scaffolding helper |

---

## 8. Governance model

### 8.1 Authority matrix

| Concern | Authority |
|---------|-----------|
| REQ creation / edits | Tech-Lead; proposal from any contributor |
| HLD / LLD changes | Tech-Lead |
| ADR creation | Tech-Lead + affected engineer; ≥ 1 reviewer |
| Plan creation | Tech-Lead |
| Task creation | Any contributor; Tech-Lead approval for architectural scope |
| Code merge | Reviewer approval + passing CI |
| Production deploy | Tech-Lead + ops owner |
| AIDLC edits (this document) | Tech-Lead; proposal-based amendment process below |

### 8.2 Amendment process

Amendments to this AIDLC itself follow the same lifecycle, with these specifics:
- Intake: a REQ under a new CSCI-AIDLC document (to be created) or as a special `REQ-AIDLC-NNN` outside the existing CSCIs.
- Design: an ADR describing the process change.
- Plan + Task: standard.
- A proposed amendment is committed with `Status: Draft` in this file's header; after review the status flips to `Approved` and the old text is replaced.

### 8.3 Waivers

Waivers are explicit escape hatches. Each waiver type has its own block format in the task file:

- `## Requirements Waiver:` — no REQ-ID needed (e.g., docs-only PR with no behavioural change)
- `## Design Waiver:` — no HLD/LLD update needed (scope is trivial)
- `## Test Waiver:` — no new tests needed (scope has no behavioural change, verified by existing tests)

Every waiver block MUST include: justification (2-3 sentences), approver (name/role), date. Waivers are auditable — host projects that want a recurring waiver-rate report can ship their own `scripts/audit_waivers.py` (or equivalent) over the task tree. That script is *host-project optional automation*, not bundled with AIDLC; the kit's task-schema verifier validates each waiver's shape on every `aidlc check`.

---

## 9. Success criteria

This AIDLC is successful when all of the following are true:

- [ ] A new contributor can follow `process-flow.md` from idea → deployed feature without asking the tech-lead what to do next.
- [ ] Every task in `aidlc/tasks/done/` traces to ≥ 1 REQ-ID and every REQ-ID traces to ≥ 1 test.
- [ ] The RTM has zero unexplained orphans (every orphan is listed in `RTM-waivers.md` with rationale).
- [ ] Two or more agents can execute a plan's wave schedule concurrently without manual coordination between them.
- [ ] Gates G-IMP through G-AUD are enforced by scripts, not by humans.
- [ ] Amendments to this document are themselves traceable.

---

## 9a. Runtime semantics (v2, beta)

Normative for the `orchestrated` adoption mode. In `governance` and `assisted`
modes nothing in this section is active, and the commands it names do not
exist in the installation.

### Configuration

```toml
[adoption]
mode = "governance"      # governance | assisted | orchestrated

[orchestration]
mode = "off"             # off | local        ("distributed" is refused)
```

`adoption.mode` decides what is installed; `orchestration.mode` decides whether
runs may execute. `orchestration.mode = "distributed"` raises an error naming
all five admission criteria and pointing at
ADR-003 (kit repository: `docs/architecture/ADR-003-distributed-runtime-boundary.md`). An
unimplemented mode that silently behaves like `local` produces a run at a
concurrency nobody chose; this produces an error somebody reads.

### Guarantees

| Property | Guarantee |
|----------|-----------|
| Ordering | A total order per run, from the ledger's integer sequence. Not timestamp order — two events in one millisecond are ordinary, and clocks move backwards. |
| Effects | At-most-once for anything carrying an idempotency key. A repeated key is **refused**, which is what makes replay safe rather than merely possible. |
| Messages | At-least-once delivery with idempotent consumption, authorized by graph adjacency. |
| State | The ledger *is* the state. Snapshots are derived; `run replay` rebuilds and verifies. |
| Isolation | Per-run worktrees. Overlapping write scopes are serialized, never merged. |
| Artifacts | Content-addressed. A read re-hashes and refuses a mismatch. |
| Identity | Recorded on every mutation. "The run was cancelled" is not an answer anyone can act on. |
| Across runs | **No** ordering or state guarantee. Runs are independent by construction, which is what lets a corrupt run be deleted without taking the others with it. What two *active* runs may write never overlaps: `run start` refuses the second (see Bounds). |

### Terminal states

`succeeded`, `failed`, `budget_exhausted`, `cancelled` for runs; nodes add
`skipped`. `budget_exhausted` is a **named state, not a synonym for failure** —
a state machine with no word for "we stopped it on purpose" reports a
deliberate stop as a crash.

A run awaiting human approval is never reported as `budget_exhausted`, and
its wall clock does not run while it waits.

### Bounds

`wall_clock_seconds`, `max_attempts`, and `budget_bytes`, declared per
workflow. An explicit `0` is rejected rather than replaced with a default. A
metric an adapter cannot measure reports **unavailable**, never zero.

The wall clock (`max_wall_clock_seconds`) is charged for a run's **active
time**, read from its ledger: each interval from a start or resume to a
pause, a stopped session, or the end — and, for a session that died, to the
last event it recorded. A resumed run continues the budget its earlier
sessions spent, time waiting for a human is not charged, and both engines
end the run `budget_exhausted` at the declared total however many sessions
it took. `aidlc run status` shows consumed and remaining.

A project may hold **several active runs** at once, on either engine, as
long as their write scopes do not overlap: `aidlc run start` refuses (exit
2) a run whose workflow could write where an active run could, naming that
run and its globs, and `aidlc run resume` re-checks before it continues.
Each claude-code run has its own active marker, and the Claude Code hook
routes every event to its run.

### What is not implemented

Distributed execution and external agent-to-agent protocols. Both boundaries
are defined in ADR-003; neither is adopted.

---

## 10. Version history

| Version | Date | Change |
|---------|------|--------|
| 1.0 | 2026-04-21 | Initial AIDLC. Reverse-engineered from the repo state at commit `8f97502`. |
| 2.0-beta | 2026-09-01 | Adoption modes, agent registry, capability packs, local orchestration runtime. §9a added. |
