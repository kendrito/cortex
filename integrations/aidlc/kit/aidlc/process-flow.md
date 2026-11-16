# AIDLC Process Flow

**Document ID:** AIDLC-002
**Version:** 2.0
**Date:** 2026-10-16
**Status:** Approved
**Purpose:** Step-by-step execution guide. Takes a single change from *idea* to *deployed + audited* with every gate made explicit.

This document is prescriptive. Follow it in order. When you cannot, the gates will tell you why.

---

## 0. Prerequisites

Before you begin any work:

- [ ] Local environment set up per root `README.md` (install, migrate, seed).
- [ ] You can run `python aidlc/cli check` and the host project's test suite locally, and the suite can write a JUnit XML report (pytest: `--junitxml=build/junit.xml`).
- [ ] Git is configured with a real user name and email. A human approval is recorded under the git identity (`user.email`), and `aidlc/team.json` names who may approve a design; `init` names the installer.

At the start of every session, and again after `/clear` or a compaction:

1. Run `python aidlc/cli resume`. It shows each task in flight with the gate finding that blocks it, any orchestration run waiting on a human, uncommitted lifecycle files, and the next commands. Those under its Human heading are a human's to run, never an agent's. Claude Code's `SessionStart` and `PreCompact` hooks put its brief form in the agent's context; on any other harness the agent runs it first.
2. Load the [operating card](core/operating-card.md): the loop, the rules, and where each one is specified.

Read this document, [`README.md`](./README.md), and [`standards.md`](./standards.md) by section, when the card points there. Nobody reads them end to end before starting work.

Every phase below says what the human does and what the agent does. *Human does* is what only a person decides or runs; *Agent does* is the rest, whether an AI agent or a person is at the keyboard.

---

## 1. Flow overview (one-page cheatsheet)

```
┌──────────┐
│  IDEA    │  "We want X" or "Bug: Y is broken"
└────┬─────┘
     ▼
 ① INTAKE            ────▶  REQ-ID exists in REQ doc                            [G-REQ]
     ▼
 ② DESIGN            ────▶  HLD/LLD updated OR Design Waiver approved            [G-DES]
     ▼
 ②½ DESIGN APPROVAL  ────▶  A human approves the design (`review approve`)      [G-PLN, from in_progress]
     ▼
 ③ PLANNING          ────▶  Task file(s) + (optional) plan file + tracker entry [G-PLN]
     ▼
 ④ IMPLEMENTATION    ────▶  Code + tests on a task branch                       [G-IMP]
     ▼
 ⑤ VALIDATION        ────▶  Suite green in a JUnit report, RTM regen clean      [G-VAL]
     ▼
 ⑥ INTEGRATION       ────▶  CI green, reviewed, merged to integration branch    [G-MRG]
     ▼
 ⑦ DEPLOY READINESS  ────▶  Runbook / migration / flag state up to date         [G-DEP]
     ▼
 ⑧ AUDIT             ────▶  Task → done/, tracker flipped, log rolled up        [G-AUD]
```

Every `[G-*]` is a machine-verifiable gate. If a gate fails, STOP; fix; re-run. Do not bypass. `python aidlc/cli resume` says which box each task in flight is in.

---

## 2. Phase-by-phase procedure

The remainder of this document is the explicit procedure for each phase. Each section lists (a) what triggers the phase, (b) what the human does and what the agent does, (c) the commands and file edits, (d) the gate check, and (e) common failure recovery.

---

### Phase 1 — Intake

**Trigger.** You or someone else wrote down a desired outcome ("we want X" / "Y is broken") in a GitHub issue, chat message, meeting note, or backlog.

*Human does:* states the outcome wanted, and decides when two requirements say opposite things.

*Agent does:* classifies the change, finds or drafts the REQ, and runs the intake gate.

#### 1.1 Classify the change

Use §5 of [`README.md`](./README.md#5-adaptive-depth--ceremony-matrix) to decide: trivial / standard / architectural. Write the classification down — you'll cite it in the task file.

#### 1.2 Find or author the REQ

Check the RTM for an existing REQ that covers the intent:

```bash
grep -iE "<keywords>" <paths.requirements>/*.md
```

If a REQ exists:
- Note its ID (e.g., `REQ-001`, or `REQ-CSCI-12-107` on the full profile). Done — proceed to Phase 2.

If no REQ exists:
- Take the next unused number in the format `identifiers.req_id_format` sets (on the full profile, under the component it belongs to).
- Author the REQ from [`templates/requirement.md`](templates/requirement.md) in the requirements document under `paths.requirements`.
- Commit it under the task that needs it: `git commit -m "Task NN: author REQ-<ID>"`. Every commit carries a task prefix (standards COM-7.5).

For **bug fixes**, the REQ often already exists (the bug is a violation of it). Quote it in the task file's Failure Details section.

For **hotfixes**, the REQ MAY be authored in the same commit as the fix — this is the *only* case where requirement authorship lags implementation.

#### 1.3 Verify G-REQ

```bash
python aidlc/cli check --gate intake
```

Manual check (when the gate is `off` on minimal profile):
- [ ] The REQ-ID is referenced in a committed file under `paths.requirements`.
- [ ] The REQ-ID is the one you'll put in the forthcoming task file's `## Requirements` section.

**If the gate fails.** The most common issue is citing a REQ-ID that doesn't exist (typo) or matches an unrelated REQ (collision). Re-read the REQ you're citing end-to-end and confirm it captures the *outcome* of your change.

---

### Phase 2 — Design

**Trigger.** G-REQ passed; classification is `standard` or `architectural`.

*Human does:* makes the architectural decisions and accepts each ADR; an agent drafts one as `Proposed`.

*Agent does:* updates the HLD and LLD the scope calls for, or writes the Design Waiver, and runs the design gate.

For `trivial` changes, skip to Phase 3 and add a `## Design Waiver:` block to the task file.

#### 2.1 Identify the affected design docs

Cross-reference your component (or CSCI, on full profile) to find the matching HLD and LLDs. The mapping lives in your project's `aidlc.config.toml` under `[paths]` and `[[components.list]]`:

```text
docs/design/hld/DES-<COMPONENT>-HLD.md         # one per component
docs/design/lld/DES-<COMPONENT>-LLD-<TOPIC>.md # one per coherent slice
docs/architecture/ADR-NNN-<slug>.md            # for irreversible decisions
```

If your project hasn't established its component decomposition yet, run `python aidlc/cli retrofit` — the scan suggests one based on the repo layout. For an example of a fully populated CSCI table (13 components, frontend + backend), see [`aidlc/examples/project-magnum/README.md`](examples/project-magnum/README.md).

#### 2.2 Apply the update at the right level

| Scope | Action |
|-------|--------|
| Trivial | `## Design Waiver:` block in task file with 2-3 sentence justification |
| Standard | Update the relevant LLD section |
| Architectural | Update the HLD; update the LLD; write an ADR if the decision is irreversible |

#### 2.3 ADR authorship (for architectural changes)

Copy [`templates/adr.md`](templates/adr.md) to `docs/architecture/ADR-NNN-<slug>.md`
and fill it in (Michael Nygard form: Context, Decision, Alternatives
considered, Consequences, Status history). ADR authorship needs a human
(standards §2.3): an agent drafts it `Proposed`; a human accepts it.

Commit the ADR alongside the HLD/LLD updates.

#### 2.4 Verify G-DES

```bash
python aidlc/cli check --gate design
```

Manual check:
- [ ] Every design reference string you'll cite in the task file resolves to a file + section that exists in the current commit.

**If the gate fails.** Either your design docs weren't updated, or the section header you cited isn't spelled identically. Re-run after fixing the headers.

---

### Phase 2.5 — Design approval (human)

**Trigger.** G-DES passed; scope is Standard or Architectural.

*Human does:* reads the design and approves it, or asks for changes, with `review approve`.

*Agent does:* stops and asks. It never runs the approval command and never writes under `aidlc/reviews/`.

A human approves the design before implementation starts. The precondition
applies from `in_progress`: G-PLN fails a Standard or Architectural task that
is `in_progress` or in `review` without an approval, and `run start` refuses a
run that writes for it (§4.6). The finding names the command that unblocks
the task. `[review].design_precondition` decides what counts:

| Profile | `design_precondition` | What counts as approval |
|---------|-----------------------|-------------------------|
| `minimal` | `off` | nothing is required |
| `standard` | `status` | a sealed human design record, or, for Standard scope only, `Status: Approved` on every cited HLD and LLD and `Accepted` on every cited ADR (standards REV-14.10) |
| `full`, `maintainer` | `record` | a sealed human design record |

Architectural scope always needs the record. The human records it with one
command, in their own terminal or, in Claude Code, typed after `!`:

```bash
python aidlc/cli review approve --task NN --gate design
```

It takes the approver from git (`user.email`; `GITHUB_ACTOR` under GitHub
Actions), never from a flag; for a design it refuses anyone who is not a
tech-lead in `aidlc/team.json`; and it writes and seals a `mode: human`
record. `--verdict REQUEST_CHANGES --note "<why>"` records the opposite
decision. The G-PLN finding prints the long form, a draft-then-seal pair the
human may use instead:

```bash
python aidlc/cli review init --human --task NN --gate design   # the human fills it in
python aidlc/cli review finalize --task NN --gate design       # the human seals it
```

The record is sealed against the design itself — the cited documents and
the task's design-bearing sections — so implementation commits, status
edits, and ticked boxes do not stale it, and editing the design does: a
warning while the task is `in_progress`, an error at `review`. While a task
waits for the approval, `python aidlc/cli resume` names the command under its
Human heading and `python aidlc/cli status` marks the task.

`review approve`, `review init --human`, `review finalize`, `run approve`,
and `run answer` are the human's. On Claude Code a guard in
`.claude/settings.json` denies them to the agent, with any write under
`aidlc/reviews/`; elsewhere that is an instruction
([`adapters/README.md`](adapters/README.md) says, per adapter). A commit
message that names one goes in a file: `git commit -F <file>`.

---

### Phase 3 — Planning

**Trigger.** G-DES passed.

*Human does:* sets priorities and any milestone due dates, and decides how the work is split when that matters to them.

*Agent does:* authors the plan and task files, puts them on the tracker, and runs the planning gate.

#### 3.1 Choose plan vs task

- **Single unit of work** (one developer-day or less, one task file suffices) → skip to §3.3, author a task file directly.
- **Multi-unit work** (≥ 2 tasks or expected to span multiple days / agents) → author a plan file first, then author the member tasks.

#### 3.2 Author the plan (for multi-unit work)

Copy `aidlc/templates/plan.md` to `aidlc/plans/plan-<name>.md`. Fill in every section. For the Task Breakdown table, assign contiguous task IDs starting from the next unused number:

```bash
# Find the next unused task ID:
ls aidlc/tasks/ aidlc/tasks/done/ | grep -oE "task-[0-9]+" | sort -V | tail -1
# Increment from there.
```

If your plan has ≥ 3 parallelisable tasks, include a `## Swarm Schedule` section.

Optionally, group the tasks under `## Milestones`, each with a due date. This is a *plan milestone* — a checkpoint inside the plan — not the release tag of §8.4. The planning gate checks the table ([standards PLN-4.8](./standards.md#42-mandatory-sections)); `python aidlc/cli status` reports each milestone's progress and flags one that is past due with a task still open as `OVERDUE`; `python aidlc/cli resume` names the next one.

Commit the plan.

#### 3.3 Author each task file

For each task in the plan (or your single standalone task):

1. Copy the template for the task's scope to `aidlc/tasks/task-NN-<slug>.md`: `aidlc/templates/task-trivial.md` for a Trivial change (one existing file, no contract change — nine sections), `aidlc/templates/task.md` for Standard or Architectural.
2. Fill in every MANDATORY section for the declared scope (see [`standards.md`](./standards.md#32-mandatory-sections) §3.2). A Trivial task declares exactly one file under `## Files to Modify` and none to create; a change that needs a second file is Standard (TSK-3.7).
3. The `## Requirements` section MUST list the REQ-IDs from Phase 1.
4. The `## Design References` section MUST list the HLD/LLD/ADR paths from Phase 2 (or carry a `## Design Waiver:` block).
5. The `## Dependencies` section MUST name each upstream task as `Task NN` and (for cross-unit dependencies) the commit SHA it depends on. The planning gate fails a task that is started, in review, or complete while a `Task NN` it names is not `complete` (TSK-3.8). A Trivial task may leave the section out.
6. Set `## Status:` to `pending`.
7. Commit with `git commit -m "Task NN: <summary>"`.

#### 3.4 Update the tracker

Append your new tasks to the appropriate section of `aidlc/task-tracker.md`:

- **Standalone task** → `## Standalone Tasks` section
- **Part of a plan** → new section with the plan's name, linked to the plan file

Commit the tracker change together with the tasks for atomicity.

#### 3.5 Verify G-PLN

```bash
python aidlc/cli check --gate planning
```

Manual check:
- [ ] Every task file follows the template shape.
- [ ] Every new task has a tracker checkbox.
- [ ] Every task that depends on another task cites that task's ID.

**If the gate fails.** Most commonly caused by missing MANDATORY sections for the task's declared scope. Fix the file; re-run. A dependency that is not yet `complete` (TSK-3.8) is fixed by finishing that task first, not by editing this one.

---

### Phase 4 — Implementation

**Trigger.** G-PLN passed.

*Human does:* approves the design first (Phase 2.5); in an orchestrated run, approves its checkpoints and answers its questions.

*Agent does:* runs `resume`, branches, starts the task, writes the code and tests, writes its manifest, and runs the implementation gate.

#### 4.0 Resume

Start every session, and pick up after `/clear` or a compaction, with:

```bash
python aidlc/cli resume
```

Work the task it shows `in_progress`; if none is, take the next `pending` task
whose dependencies are all `complete`. A blocking finding it lists is the
first thing to fix, and a command under its Human heading is the human's:
stop and ask for it.

#### 4.1 Create the branch

Branch names follow [standards §9.1](./standards.md#91-branch-naming):

| Prefix | Use |
|--------|-----|
| `f/` | Features: `f/task-NN-<slug>` |
| `b/` | Bug fixes |
| `h/` | Hotfixes |
| `r/` | Refactors |
| `d/` | Documentation-only |

```bash
git checkout -b f/task-NN-<slug>
```

#### 4.2 Flip task status

Edit your task file — the value goes on the line **below** the heading:

```markdown
## Status:
in_progress (<YYYY-MM-DD>)
```

The design precondition applies from here. Once the task is `in_progress`,
G-PLN fails a Standard or Architectural task whose design is not approved
(Phase 2.5), and `python aidlc/cli check --gate planning` names the command
the human runs. Commit: `git commit -am "Task NN: start work"`.

Status only moves forward (standards TSK-3.6). When a gate review at
`review` asks for changes, fix them with the task still in `review` and
re-run the review; never set it back to `in_progress`.

#### 4.3 Implement the change

Code goes under whatever directories the host project lists in
`paths.source` and `paths.tests` (in `aidlc.config.toml`). For a worked
example of a fullstack split (Python + React), see
[`examples/project-magnum/README.md`](examples/project-magnum/README.md).

**Test tagging.** Every new test SHALL carry a header comment with a
`TEST-{TYPE}-{NUMBER}` ID (matching `identifiers.test_id_format`) and a
`Verifies: <REQ-ID>` tag. Examples below show the kit's two most common
shapes:

```typescript
/**
 * TEST-UNIT-FE-NNNN — short test description
 * Verifies: REQ-CSCI-XX-NNN
 */
```

```python
async def test_something():
    """TEST-INT-NNNN: short test description.

    Verifies: REQ-CSCI-XX-NNN
    """
```

See [standards §5.2](standards.md#52-test-id-standard) for the complete numbering scheme.

**Commit messages.** Every commit on the task branch SHALL start with `Task NN:` — this is the machine-readable link that audit step §8 uses to close the loop. A message that names a human-only command (Phase 2.5) is written to a file and committed with `git commit -F <file>`.

```
Task 42: Wire ingestion metrics to persisted dim_ingestion_task rows
Task 42: Fix off-by-one in snapshot date windowing
Task 42: Extend test coverage for empty-project case
```

**Agent manifest.** An agent that commits code, tests, design documents, or
task files writes or updates its manifest at
`aidlc/agent-handoffs/task-NN.yml` from
[`templates/agent-manifest.yml`](templates/agent-manifest.yml), with
`agent.adapter` set to its harness (standards §8.1).

#### 4.4 Run local checks frequently

Use whatever fast-feedback test/lint commands the host project provides
— `pytest`, `vitest`, `cargo test`, `go test`, `mvn test`, etc. The
AIDLC does not impose a particular test runner. The kit's CLI is
orthogonal:

```bash
# AIDLC gate sweep (fast — no test runs, just verifier checks):
python aidlc/cli check
```

#### 4.5 Verify G-IMP

```bash
# Run the implementation gate — checks commit prefix, test tags, and
# any agent manifests under aidlc/agent-handoffs/.
python aidlc/cli check --gate implementation

# (Project-specific lint hooks remain whatever the host project uses,
#  e.g., ruff, eslint, mypy, etc. — not part of the AIDLC gate surface.)
```

**If the gate fails.** Fix the lint / tag / commit-message problem and amend the commit (`git commit --amend`) or add a follow-up commit.

#### 4.6 Orchestrated runs (orchestrated mode)

A workflow run does the implementation with a team of agents. Where the
design precondition is on, a run with a writer node starts on an approved
task:

```bash
python aidlc/cli run start <workflow> --task NN
```

`run start` refuses the run, naming the command the human runs, unless task
NN passes the check G-PLN applies (Phase 2.5). `--allow-ungated` starts it
anyway, and the run's ledger records that it did. A `kind: pause` node puts
a question with fixed options to a human, and the run waits until the human
answers:

```bash
python aidlc/cli run answer <run> <node> --choice <option>
```

A checkpoint waits for `python aidlc/cli run approve <run> <node>`. Both are
the human's. `[orchestration].notify_command` names a command the kit runs,
with a JSON payload, when a run asks for an approval, asks a question, or
ends, so the operator hears about it without watching; a failed
notification is logged and never changes the run. `python aidlc/cli resume`
lists every active run and what it waits on.

---

### Phase 5 — Validation

**Trigger.** G-IMP passed on every commit on the branch.

*Human does:* decides what happens to a pre-existing failure the suite exposes (§5.3).

*Agent does:* runs the full suite with a JUnit report, regenerates the RTM, and runs the validation gate.

#### 5.1 Run the full suites, with results

Run the host project's full test suite as a single invocation per
language/runtime — single-invocation runs catch isolation bugs that
per-file runs miss. For tasks that touch user-facing flows, also run
whatever end-to-end test runner the project uses.

The AIDLC does not impose a runner — `pytest`, `vitest`, `cargo test`,
`go test`, `mvn test`, etc. are all fine. What it needs is the run's JUnit
XML report at `[paths].test_results` (default `build/junit.xml`; keep it out
of version control):

```bash
python -m pytest --junitxml=build/junit.xml                     # pytest
npx vitest run --reporter=junit --outputFile=build/junit.xml    # vitest
```

G-VAL counts a requirement covered only when a test tagged
`Verifies: <REQ-ID>` ran and passed in that report. A failed tagged test is
an error naming the requirement; a tagged test missing from the report is
"not run". When the report is somewhere else, name it:

```bash
python aidlc/cli check --gate validation --results build/junit.xml
```

Without results the gate reports *static* coverage, where a tag counts
without a run: a warning on `standard`, an error on `full` and `maintainer`.

#### 5.2 Regenerate + verify the RTM

```bash
# Regenerate the RTM at the path configured in paths.rtm, then validate it
# and the waivers (a committed RTM that no longer matches fails the gate):
python aidlc/cli check --gate validation --write-rtm docs/verification/RTM.md
```

Commit the regenerated RTM: `git commit -am "Task NN: regenerate RTM"`.

#### 5.3 Verify G-VAL

```bash
python aidlc/cli check --gate validation
```

Manual check:
- [ ] Project's full test suite (whatever that is for the host project): zero failures, in a JUnit report the gate read.
- [ ] RTM regenerated shows zero *new* orphans (pre-existing orphans listed in `RTM-waivers.md` are tolerated).
- [ ] `python aidlc/cli check --gate validation` exits 0.

**If the gate fails — failing test case.** The failure is either:

| Scenario | Action |
|----------|--------|
| Test is wrong; code is correct | Fix the test. Commit with `Task NN: fix test expectation after spec change`. |
| Code is wrong; test is correct | Fix the code. Commit with `Task NN: fix <symptom>`. |
| Test is newly written and has a bug | Fix the test. Commit with `Task NN: fix test helper`. |
| Pre-existing failure | Do not mask it. Record it under the task's `## Risks`, open a Bug Fix task for it, and don't ship the new feature on top of an unknown failure. |

**If the gate fails — RTM orphan.** You either wrote a test without a `Verifies:` tag or you wrote a REQ that has no test. Fix both sides: the test must tag a real REQ; the REQ must have at least one test.

---

### Phase 6 — Integration

**Trigger.** G-VAL passed.

*Human does:* reviews and merges the PR, and records the human reviews the profile requires (a Tech-Lead's for architectural scope) with `review approve`.

*Agent does:* pushes the branch, opens the PR, runs AI reviews with `review run`, and fixes what they find.

#### 6.1 Push the branch

```bash
git push -u origin f/task-NN-<slug>
```

#### 6.2 Open the PR

PR body SHALL include:

```markdown
## Summary
<1-2 sentences>

## Task(s)
- Task NN: aidlc/tasks/task-NN-<slug>.md

## Requirements
- REQ-CSCI-XX-NNN
- REQ-CSCI-XX-MMM (if multiple)

## Design
- docs/design/lld/DES-<topic>-LLD.md#section

## Test plan
- [ ] All unit tests pass
- [ ] All integration tests pass
- [ ] RTM regenerated clean
- [ ] Manual smoke test of <feature>

## Risks
<as captured in the task file>

## Rollout
- Feature flag: <name> / N/A
- Schema migration: <path> / N/A
- Runbook: <path> / N/A
```

For solo-developer fast-forward flows without a PR, the equivalent information lands in the final merge commit body.

#### 6.3 CI gate

The host project runs whatever test/lint job set its tooling provides; the
AIDLC gate surface is consolidated under one command:

- `aidlc-check` — `python aidlc/cli check --strict` (runs every enabled gate), given the suite's JUnit report

Other CI jobs (lint, build, language-specific test runners, type-checkers)
remain whatever the host project's stack uses. A green `aidlc check` proves
that the AIDLC gates pass; project-specific CI proves the code itself works.

All SHALL be green.

#### 6.4 Reviewer approval

A reviewer may be a human or an independent AI reviewer (see ADR-001);
either produces a machine-verifiable **review record** (see the review
record standard in `standards.md` and `aidlc review`). Independence is enforced against the implementer's
identity, and records are staleness-pinned to the reviewed diff.

```bash
python aidlc/cli review run --task NN --gate <gate>       # an AI review; the CLI seals it
python aidlc/cli review approve --task NN --gate <gate>   # a human review; the human runs it
python aidlc/cli review status --task NN                  # each gate's record and freshness
```

For architectural-scope changes: Tech-Lead approval required — a
`mode: human` review record; AI review may accompany but never replaces it.
For standard-scope changes: any engineer reviewer — an AI or human review record satisfies.
For trivial-scope changes: self-approval acceptable with explicit note in the PR.

**The push guard.** On Claude Code, `review push-guard` denies the agent
`git push` and `gh pr merge` while a hard integration review is missing or
stale. Elsewhere, run `python aidlc/cli check --gate integration` before you
push, or let the pre-push hook from `python aidlc/cli hooks install` run
every gate.

#### 6.5 Merge

Prefer **squash merge** for single-task PRs (one commit per task lands on `main`).
Prefer **rebase merge** for multi-commit narratives where each commit is a clean step.
Never use a "merge commit" that bundles unrelated tasks.

#### 6.6 Find the task's own SHA

Record the task's **own** last commit — one whose subject starts `Task NN:` —
not the merge commit: G-MRG checks that the recorded SHA carries the task's
prefix, and a merge commit's subject does not.

```bash
# After merge, on main:
TASK_SHA=$(git log --format=%h -1 --grep='^Task NN:' HEAD)
```

The close-out (§8.1) writes it into the task's status.

(Alternative: the post-merge automation in §7 does this for you once wired.)

#### 6.7 Verify G-MRG

CI green + merge commit exists + task file Status updated.

**If the gate fails.** CI failures must be fixed on the branch before merging. Review-failure feedback is handled by iterating on the branch, not by overriding.

---

### Phase 7 — Deployment Readiness

**Trigger.** G-MRG passed.

*Human does:* signs off migrations, feature flags, and breaking external API changes, and decides the rollout.

*Agent does:* writes the runbook note, the migration notes, and the flag state, and runs the deployment gate.

#### 7.1 Classify the production impact

| Class | Applies when |
|-------|--------------|
| No ops change | Pure refactor, logging addition, internal tool change |
| Schema change | Database migration added (under any directory in `paths.migrations`) |
| External API change | New/changed externally-visible API endpoint or response shape |
| New user-facing feature | New page, new UI flow, new button-initiated action |
| Breaking change | Any backward-incompatible change to external contracts |

#### 7.2 Produce the mandated artifacts

| Class | Required artifact |
|-------|-------------------|
| No ops change | None. Skip to §7.3. |
| Schema change | Migration tested against the production-equivalent storage. A runbook under `paths.runbooks` updated with a note on the change. Rollback plan documented in task file. |
| External API change | The file/directory at `paths.api_reference` updated. |
| New user-facing feature | Feature flag state documented in the registry at `paths.feature_flags` (if flagged). Rollout doc in the host project's reports area (if staged). |
| Breaking change | Separate cutover task with its own runbook + rollback procedure. |

#### 7.3 Verify G-DEP

```bash
python aidlc/cli check --gate deployment
```

Manual check:
- [ ] Every new migration in the merge range has a corresponding runbook entry under `paths.runbooks`.
- [ ] Every new external API route is documented in the file/directory pointed at by `paths.api_reference`.
- [ ] Feature flags (if any) are listed in the registry pointed at by `paths.feature_flags`.

**If the gate fails.** Add the missing artifact. Commit with `Task NN: runbook / migration / flag-state addition`. Re-run.

---

### Phase 8 — Audit & Traceability

**Trigger.** G-DEP passed. The change is merged and deployment-ready.

*Human does:* cuts a release tag at a release checkpoint (§8.4); a task's close-out needs nothing from them.

*Agent does:* closes the task in one commit — status, `done/`, tracker, `log rollup` — and runs the audit gate.

#### 8.1 Close the task

In one commit:

1. Task file `## Status:` reads `complete (commit <TASK_SHA>, <YYYY-MM-DD>)`, with the SHA from §6.6.
2. Every acceptance-criteria checkbox is ticked: a task in `done/` with one unticked fails G-PLN (or set it `abandoned`, §3.5).
3. Move the task file to `aidlc/tasks/done/`:
   ```bash
   git mv aidlc/tasks/task-NN-<slug>.md aidlc/tasks/done/
   ```
4. Tick the checkbox in `aidlc/task-tracker.md`:
   ```
   - [x] Task NN — <title>
   ```
5. Roll the prompt log up. Each session's prompts are indexed in local, gitignored files; this adds one `aidlc/prompt/history.md` row per session not yet in it:
   ```bash
   python aidlc/cli log rollup
   ```
6. Commit: `git commit -am "Task NN: close out"`.

#### 8.2 Close the plan (if applicable)

If this is the final task of a plan:

1. Add to plan header: `**Status: COMPLETE (<YYYY-MM-DD>)**`.
2. Move plan file to `aidlc/plans/done/`:
   ```bash
   git mv aidlc/plans/plan-<name>.md aidlc/plans/done/
   ```
3. In the tracker, collapse the plan's section under `<details>`:
   ```markdown
   <details>
   <summary>Plan Name — COMPLETE (YYYY-MM-DD)</summary>
   ...
   </details>
   ```
4. Commit: `git commit -am "Plan <name>: close"`.

#### 8.3 Regenerate RTM (one final pass)

Regenerate the RTM the way §5.2 does and commit it under the task:
`git commit -am "Task NN: regenerate the RTM"`.

#### 8.4 Tag milestones

At release checkpoints (not every task), cut a git tag preserving the HEAD:

```bash
git tag -a v1.2.0 -m "Release 1.2.0: <summary>"
git push origin v1.2.0
```

Special-purpose tags (e.g., `legacy-final` before a retirement) follow the same pattern.

#### 8.5 Verify G-AUD

```bash
python aidlc/cli check --gate audit
```

For every task completed on or after `[audit].since` (`init` writes the
install date), the audit gate also checks:

- **Review records** (standards §14): a sealed record for every gate the
  profile requires (`[artifacts].review = required`, and every gate in
  `[review].human_required_gates`, which needs a `mode: human` record),
  verdict APPROVE, fresh at completion. A `## Review Waiver:` excuses them.
- **Declared files** (TSK-3.4, TSK-3.5): every path under `## Files to
  Create` exists, and every file the task's own commits changed is declared
  under `## Files to Create` or `## Files to Modify`, or recorded under
  `## Deviations:` as `added: <reason>`.
- **One file for a Trivial task** (TSK-3.7), and no waiver past its sunset
  at completion (WVR-11.5).

Tasks completed before `[audit].since` are not judged by those rules.

Manual check:
- [ ] Task file is in `done/`.
- [ ] Tracker checkbox is ticked.
- [ ] Task's commit SHA is reachable from `origin/main`.
- [ ] RTM is regenerated and committed.
- [ ] `log rollup` ran and its `history.md` rows are committed.
- [ ] (If plan-closing) Plan is in `done/`, tracker section collapsed.

**If the gate fails.** The most common cause is a task that was marked complete but never moved to `done/`, leaving the tracker and the disk out of sync. Fix by physically moving the file and committing.

---

## 3. Scenario playbooks

The procedure above is the normal path. The following playbooks handle common deviations. Each uses the §4.1 branch prefixes, writes the §4.3 agent manifest when an agent commits, and closes as §8.1 does.

### 3.1 Solo hotfix

When production is broken and a fix is needed fast:

1. Create an `h/task-NN-<slug>` branch off `main`.
2. Author a task file from [`templates/hotfix.md`](templates/hotfix.md) at `aidlc/tasks/task-NN-<slug>.md` (`## Type` Hotfix), with its Failure Details block. Hotfix tasks live in `aidlc/tasks/` like every other task, because that is the only place the gates look.
3. Author the REQ (if one does not exist yet) in the requirements document IN THE SAME COMMIT.
4. Implement + test, with the suite's JUnit report (§5.1).
5. Skip Phase 3 plan file (hotfix is always single-task).
6. Validate locally (same as Phase 5).
7. Merge fast-forward to `main` after CI green.
8. Phase 7: if the fix changes ops behaviour, add a runbook note.
9. Phase 8: close the task as §8.1 does, `log rollup` included; move the task file to `aidlc/tasks/done/` (not a special hotfix-done dir) so the audit trail is uniform.

### 3.2 Multi-agent swarm

When a plan has ≥ 3 parallelisable tasks:

1. Coordinator (human) assigns agents to Wave 1 tasks per the plan's Swarm Schedule.
2. Each agent receives the agent task contract (see [`README.md` §6.2](./README.md#62-agent-task-contract)) and starts with `python aidlc/cli resume`.
3. Each agent implements on its own branch, named per §4.1 (e.g., `f/task-31-ingest`, `b/task-33-orphans`).
4. Each agent writes its manifest at `aidlc/agent-handoffs/task-NN.yml`, with `agent.adapter` set (§4.3).
5. Coordinator merges Wave 1 outputs into the integration branch.
6. Wave 2 agents start, reading Wave 1 manifests for context.
7. Final merge to `main` follows the normal Phase 6 procedure; each task closes as §8.1 does.

An orchestrated run (§4.6) is the automated form: `run start <workflow> --task NN` on an approved task, writers in their own worktrees, and the integration branch for a human to merge.

### 3.3 Pure refactor (no behavioural change)

When changing code without changing behaviour:

1. Phase 1: find the REQ(s) the code you're refactoring satisfies. Cite them. No new REQ needed.
2. Phase 2: Design Waiver acceptable if scope is trivial; LLD update required if scope is standard.
3. Phase 3-5: normal flow on an `r/task-NN-<slug>` branch, BUT no new tests required beyond what already exists (refactor is proven by existing tests still passing). Use `## Test Waiver:` block with justification.
4. Phases 6-8: normal.

### 3.4 Documentation-only PR

When only docs change (not code):

1. Intake: REQ not required if no REQ would be affected. Add `## Requirements Waiver:` with reason "docs-only PR".
2. Skip Phase 2 (design is implicit in the docs).
3. Phase 3: task file MANDATORY even for docs PRs.
4. Phase 4: edit the docs on a `d/task-NN-<slug>` branch, commit.
5. Phase 5: validation is `python aidlc/cli check` (the validation gate checks the RTM) plus whatever link checker the host project runs (no tests).
6. Phases 6-8: normal.

### 3.5 Abandoned work

When a task started and then got deprioritised:

1. Edit the task file: set the line below `## Status:` to `abandoned (<YYYY-MM-DD>, <reason>)`.
2. Add a `## Abandonment Notes:` section describing what was learned.
3. Move file to `aidlc/tasks/done/` (yes, `done/` is the terminal directory for any final state — not just successful completion).
4. Untick the tracker checkbox and annotate: `~~Task NN~~ *(abandoned YYYY-MM-DD)*`.
5. Run `python aidlc/cli log rollup` and commit it all as `Task NN: abandon`, as §8.1 does a close-out.
6. If any commits were merged as part of the abandoned work, decide: revert, or keep (with explanation in abandonment notes).

---

## 4. Tooling quickref

AIDLC commands (always available wherever the kit is installed):

| Command | Purpose |
|---------|---------|
| `python aidlc/cli resume` | Where the work is: tasks in flight and what blocks them, runs, uncommitted lifecycle files, the next commands (Agent / Human) |
| `python aidlc/cli check` | Run all enabled gates against the current state |
| `python aidlc/cli check --gate <name>` | Run one gate (intake / design / planning / implementation / validation / integration / deployment / audit) |
| `python aidlc/cli check --strict` | Treat soft gates as hard for this run |
| `python aidlc/cli check --results <file>` | Judge G-VAL from a JUnit XML report instead of `[paths].test_results` |
| `python aidlc/cli doctor` | Validate installation, config, adapters, and verifiers |
| `python aidlc/cli resolve` | Expand `auto` config values to literals |
| `python aidlc/cli migrate --to <profile>` | Switch profiles cleanly |
| `python aidlc/cli retrofit` | Onramp scan for existing repos |
| `python aidlc/cli manifest init --task NN ...` | Scaffold an agent manifest |
| `python aidlc/cli log prompt \| response` | Manual prompt-log entry (when hooks aren't wired) |
| `python aidlc/cli log rollup` | One `history.md` row per session not yet in it, at close-out |
| `python aidlc/cli status` | Profile, gate states, active tasks and the oldest `in_progress`, plans with milestone progress (`OVERDUE` flagged), tracker drift |
| `python aidlc/cli review run --task NN --gate <gate>` | Independent AI review of one gate, sealed |
| `python aidlc/cli review approve --task NN --gate <gate>` | **A human runs it.** Write and seal a human review record in one command (a design approval) |
| `python aidlc/cli review init --human --task NN --gate <gate>` | **A human runs it.** The long form: draft a human record, then seal it with `review finalize` |
| `python aidlc/cli review status --task NN` | Each gate's record, freshness, and cost |
| `python aidlc/cli hooks install` | Wire the gate check into git pre-commit and pre-push |
| `python aidlc/cli upgrade` | Pull kit updates without touching project-owned files |
| `python aidlc/cli uninstall` | Preview (or `--apply`) removing what `init` installed |
| `python aidlc/cli agents list` | The agent registry (assisted mode and above) |
| `python aidlc/cli run start <workflow> --task NN` | Start an orchestration run on an approved task (orchestrated mode) |
| `python aidlc/cli run approve <run> <node>` | **A human runs it.** Approve a run's checkpoint |
| `python aidlc/cli run answer <run> <node> --choice <option>` | **A human runs it.** Answer a paused run's question; the run resumes |

Host-project commands (whatever the project's stack provides):

| Concern | Likely command |
|---------|----------------|
| Run unit tests | `pytest`, `vitest run`, `cargo test`, `go test`, `mvn test`, … |
| Run end-to-end tests | `playwright test`, `cypress run`, `selenium`, etc. |
| Lint | `ruff check`, `eslint`, `golangci-lint`, etc. |
| Build | `pip install`, `npm run build`, `cargo build`, etc. |
| Migrations | Alembic, Flyway, Liquibase, etc. — whatever the project picked |

The AIDLC gate sweep does not duplicate or replace these — it sits
alongside them and tracks the lifecycle, not the build.

---

## 5. FAQ

### "Do I really need a task file for a one-line fix?"

Yes, and a short one. Copy [`templates/task-trivial.md`](templates/task-trivial.md) and declare `Trivial`: nine sections — Type, Status, Scope Classification, Requirements, Design References (or a Design Waiver), Implementation Plan, the one file under Files to Modify, Testing with the command that shows the fix works, and Acceptance Criteria. The cost is about a minute; the benefit is that every code change is discoverable from the tracker and the REQ. In exchange for the short form a Trivial task changes one file: the planning gate checks what it declares and the audit gate checks what its commits changed (standards TSK-3.7). Anything larger is Standard.

### "What if the design doc for my area doesn't exist?"

Create it. An empty LLD with a single section covering your change is better than no LLD at all. Subsequent changes extend what you wrote.

### "The RTM has 120 orphans. Do I have to fix all of them before my task can ship?"

No. The validation gate compares your task's orphan contribution against the committed baseline (`RTM-waivers.md`). Pre-existing orphans are tolerated. NEW orphans introduced by your task block the gate.

### "What if my REQ-ID needs to change after the task is merged?"

Deprecate the old REQ (`Status: Deprecated`), author the new one, and file a task to update the affected tests' `Verifies:` tags. Don't silently rename — that breaks the audit trail.

### "Can an agent fully own a task from intake to audit?"

Not today. Intake, architectural design, the design approval of Phase 2.5, and deployment require human judgement. An agent can own Phases 3–5 entirely for a well-defined task, once its design is approved, and assist on the other phases. See [`README.md` §6.1](./README.md#61-autonomy-posture).

### "What happens if I commit to `main` without following this flow?"

Branch protection on `main` (once configured) will reject the push. In the current solo-operator state it would succeed but leave an un-auditable commit. Don't do it. If it happens anyway, file a remediation task referencing the offending commit and retrofit the missing artifacts.

---

## 6. Version history

| Version | Date | Change |
|---------|------|--------|
| 1.0 | 2026-04-21 | Initial process flow. |
| 1.1 | 2026-10-10 | Drift fixed against the verifiers (Task 106): the Status value on its own line; the requirement and ADR templates that ship; a task-prefixed REQ commit; the task's own SHA at close-out; hotfix tasks in `aidlc/tasks/`; no `make` targets or missing files; current command quickref. |
| 1.2 | 2026-10-12 | Step 3.3 and the FAQ: the Trivial task template (nine sections, one file — TSK-3.7) and the declared-dependency check (TSK-3.8) (Task 119). |
| 1.3 | 2026-10-15 | Step 3.2: a plan's optional `## Milestones` — a plan milestone, not a §8.4 release tag (PLN-4.8); the quickref's `status` row names milestone progress and the oldest `in_progress` task (Task 116). |
| 2.0 | 2026-10-16 | Written once every Phase 3–5 mechanism of the human-gates plan exists (Task 122): §0 starts with `resume` and the operating card, and the lifecycle documents are read by section; the cheatsheet's design-approval step; *Human does* and *Agent does* in every phase; Phase 2.5's `review approve`, with init/finalize as its long form and `status` against `record` by profile; Phase 4's `resume`, the five §9.1 branch prefixes, the precondition from `in_progress`, the agent manifest, and orchestrated runs (`run start --task`, pause and `run answer`, `notify_command`); Phase 5's JUnit results and `check --results`; Phase 6's `review run` and `review approve`, and the push guard; Phase 8's one-commit close-out with `log rollup` and G-AUD's checks from `[audit].since`; the playbooks on the same prefixes, manifest, and close-out; the quickref's `resume`, `review approve`, `log rollup`, `check --results`, `run approve`, and `run answer`. |
