# AIDLC Standards

**Document ID:** AIDLC-003
**Version:** 1.10
**Date:** 2026-10-15
**Status:** Approved
**Purpose:** Enforceable per-artifact standards. Every rule here is intended to be checked by a script, a hook, or a CI job. Rules that cannot yet be automated are marked `manual` and tracked for future automation.

This document is prescriptive. A contributor — human or agent — whose output fails a standard here has produced a defect, regardless of whether the code itself works.

---

## 0. Reading order

- [`README.md`](./README.md) — lifecycle, gates, governance
- [`process-flow.md`](./process-flow.md) — step-by-step procedure
- [`standards.md`](./standards.md) — **this file**, enforcement rules
- [`profiles.md`](./profiles.md) — how each profile dials these rules up or down

---

## 1. Requirements quality standard (REQ-*)

Governs every requirement entry in the directory the host project records under `paths.requirements` in [`aidlc.config.toml`](./aidlc.config.toml). For full-profile / CSCI-style projects this is typically `docs/requirements/CSCI-*.md`; for minimal/standard projects it is whatever flat directory the host picks (e.g. `docs/requirements/REQS.md`).

### 1.1 Identification

The canonical REQ-ID format is whatever `identifiers.req_id_format` resolves to in the host project's `aidlc.config.toml`. Profile defaults:

| Profile | Default REQ-ID format | Example |
|---|---|---|
| minimal | `REQ-\d{3}` | `REQ-001` |
| standard | `REQ-\d{3}` | `REQ-001` |
| full | `REQ-CSCI-\d{2}-\d{3}` | `REQ-CSCI-11-100` |

| Rule | Value | Enforcement |
|------|-------|-------------|
| REQ-1.1 | REQ-IDs match `identifiers.req_id_format` | `aidlc/cli/verifiers/rtm.py` regex |
| REQ-1.2 | Every REQ-ID is globally unique | `aidlc/cli/verifiers/rtm.py` duplicate detection |
| REQ-1.4 | Deprecated REQs keep their ID with `Status: Deprecated` and a `Superseded by:` pointer — they are NEVER deleted | `aidlc/cli/verifiers/rtm.py` |

#### Full-profile CSCI numbering rules

These additional rules apply only when the host project's profile resolves
to `full` (or any custom profile that adopts the CSCI-style REQ format).
On `minimal` / `standard` profiles they do not apply, because there is no
CSCI grouping to bucket into.

| Rule | Value | Enforcement |
|------|-------|-------------|
| REQ-1.3 | REQ-IDs are contiguous within their CSCI's 10-count buckets (100-109 form one logical group; 110-119 the next; etc.) | `manual` |

For a worked CSCI-style example, see [`examples/project-magnum/README.md`](examples/project-magnum/README.md).

### 1.2 Shape

Every REQ entry SHALL follow the template at [`templates/requirement.md`](./templates/requirement.md) and include every section below. The heading example uses the full-profile CSCI form; flat-profile REQs use `### REQ-NNN: <title>` instead.

| Section | Mandatory | Notes |
|---------|-----------|-------|
| `### <REQ-ID>: <title>` | Yes | Title = noun phrase, no period. REQ-ID format follows `identifiers.req_id_format`. |
| `**Status:**` | Yes | One of: `Draft` / `Approved` / `Implemented` / `Verified` / `Deprecated` |
| `**Priority:**` | Yes | One of: `P0 (Critical)` / `P1 (High)` / `P2 (Medium)` / `P3 (Low)` |
| `**Version:**` | Yes | Semver-style `X.Y`; incremented on substantive change |
| `**Last Updated:**` | Yes | `YYYY-MM-DD` |
| `#### Requirement Statement` | Yes | SHALL/SHOULD/MAY in active voice; one SHALL per REQ |
| `#### Verification Method` | Yes | `Test` / `Inspection` / `Analysis` / `Demonstration` |
| `#### Inputs/Outputs` | Yes | At least one of each or explicit `None` |
| `#### Implementation References` | Yes | File + line ranges |
| `#### Change History` | Yes | Table with Version / Date / Author / Changes |

### 1.3 Content

| Rule | Value |
|------|-------|
| REQ-1.5 | Every SHALL statement SHALL be testable — if you can't write a test that proves it, rewrite it |
| REQ-1.6 | No compound SHALLs (`X SHALL do Y AND Z`). Split into two REQs |
| REQ-1.7 | SHOULD statements get tested OR explicitly waived in the Change History |
| REQ-1.8 | MAY statements do not require tests |
| REQ-1.9 | Rationale section SHALL answer "why does this REQ exist" in ≥ 1 sentence |
| REQ-1.10 | Every REQ with `Status: Implemented` SHALL have ≥ 1 `TEST-{TYPE}-{NUMBER}` linked in the `Test ID(s)` line of Verification Method |

### 1.4 Enforcement

| Verifier | Run via | Checks |
|----------|---------|--------|
| `aidlc/cli/verifiers/rtm.py` | `python aidlc/cli check --gate validation` | Coverage (§1.10), orphan detection (§2.2), duplicates (§1.2) |
| `aidlc/cli/verifiers/intake.py` | `python aidlc/cli check --gate intake` | Rejects task files referencing non-existent REQ-IDs |

---

## 2. Design completeness standard (HLD / LLD / ADR)

Governs `docs/design/hld/`, `docs/design/lld/`, and `docs/architecture/ADR-*.md`.

### 2.1 HLD (High-Level Design) minimums

Every HLD SHALL contain:

| Section | Mandatory |
|---------|-----------|
| Document ID + metadata block | Yes |
| `## 1. Introduction` (purpose, scope, reference CSCI) | Yes |
| `## 2. Architecture Overview` (diagram — ASCII or Mermaid acceptable) | Yes |
| `## 3. Component Breakdown` (subsystems / modules) | Yes |
| `## 4. Dependencies` (upstream and downstream) | Yes |
| `## 5. Key Decisions` (link to ADRs for irreversible ones) | Yes |
| `## 6. Cross-references` (REQs covered + LLDs that elaborate) | Yes |

### 2.2 LLD (Low-Level Design) minimums

Every LLD SHALL contain:

| Section | Mandatory |
|---------|-----------|
| Document ID + metadata block | Yes |
| `## 1. Scope` (what this LLD covers, what it doesn't) | Yes |
| `## 2. Data Structures` OR `## 2. Component API` (schema, class, function signatures) | Yes |
| `## 3. Algorithms` OR `## 3. Flows` (pseudocode / sequence) | Yes if any novel logic; omit for pure data-shape LLDs |
| `## 4. Error Handling` | Yes when the LLD covers a component that can fail |
| `## 5. File Paths` (concrete implementation locations in the repo) | Yes |
| `## 6. Cross-references` (parent HLD, REQs covered) | Yes |

### 2.3 ADR requirements

Every ADR SHALL follow the Michael Nygard template:

| Section | Mandatory |
|---------|-----------|
| `# ADR-NNN: <title>` | Yes |
| `- **Status:**` | Yes (`Proposed` / `Accepted` / `Superseded by ADR-XXX` / `Deprecated`) |
| `- **Date:**` | Yes |
| `- **Deciders:**` | Yes |
| `## Context` | Yes |
| `## Decision` | Yes |
| `## Alternatives considered` | Yes |
| `## Consequences` | Yes — positive, negative, neutral |
| `## Status history` | Yes |

### 2.4 Reference integrity

| Rule | Value |
|------|-------|
| DES-2.1 | Every HLD/LLD cross-reference SHALL resolve to a real file + section header in the current commit |
| DES-2.2 | ADRs supersede each other explicitly — a superseded ADR keeps its file with `Status: Superseded by ADR-NNN` |
| DES-2.3 | Diagrams (Mermaid or ASCII) SHALL render cleanly — for Mermaid, validate with `mermaid-cli` |

### 2.5 Enforcement

| Verifier | Run via | Checks |
|----------|---------|--------|
| `aidlc/cli/verifiers/design_refs.py` | `python aidlc/cli check --gate design` | Cross-reference reachability (§2.4 rule DES-2.1) |
| (host project's link checker) | (host CI) | Internal markdown link resolution — outside the AIDLC gate surface |

---

## 3. Task definition standard

Governs every file in `aidlc/tasks/` and `aidlc/tasks/done/`.

### 3.1 File naming

| Rule | Value |
|------|-------|
| TSK-3.1 | Filename: `task-<NN>-<slug>.md` where NN is a zero-padded-or-not integer and slug is kebab-case (e.g. `task-42-sync-indicator-wiring`) |
| TSK-3.2 | NN is globally unique across the union of `aidlc/tasks/` + `aidlc/tasks/done/` |
| TSK-3.3 | NN is assigned contiguously — no gaps except when a task is explicitly deprecated and never created |

### 3.2 Mandatory sections

Every task file SHALL contain the sections its declared `## Scope Classification`
requires, in this order. Standard and Architectural tasks need every section
(`templates/task.md`); a Trivial task needs the nine marked in the Trivial
column (`templates/task-trivial.md`). A task whose scope is missing or not one
of the three values needs every section. Optional sections a task includes keep
their place in the order.

| Section | Standard / Architectural | Trivial | Notes |
|---------|--------------------------|---------|-------|
| `# Task NN: <title>` | Yes | Yes | Title = imperative verb phrase |
| `## Type` | Yes | Yes | One of: `Feature` / `Bug Fix` / `Infrastructure` / `Refactor` / `Hotfix` / `Documentation` |
| `## Status:` | Yes | Yes | `pending` / `in_progress (YYYY-MM-DD)` / `review` / `complete (commit <sha>, YYYY-MM-DD)` / `abandoned (YYYY-MM-DD, reason)` |
| `## User Story` | Yes | No | "As a X, I want Y so that Z" |
| `## Priority:` | Yes | No | `P0 Critical` / `High` / `Medium` / `Low` |
| `## Complexity:` | Yes | No | `Low` / `Medium` / `High` |
| `## Phase:` | Yes | No | Integer phase number from the owning plan, OR `standalone` |
| `## Scope Classification` | Yes | Yes | `Trivial` / `Standard` / `Architectural` |
| `## Requirements` | Yes | Yes | Bulleted list of REQ-IDs. `## Requirements Waiver:` block permitted with justification + approver + date + sunset |
| `## Design References` | Yes | Yes, or a valid `## Design Waiver:` in its place | HLD/LLD/ADR paths + sections. `## Design Waiver:` block permitted for trivial scope |
| `## Current State` | Yes | No | What exists today relevant to the task |
| `## Implementation Plan` | Yes | Yes | Sub-tasks with file paths and acceptance criteria |
| `## Files to Create` | Yes | No — a Trivial task creates no file (TSK-3.7) | Table OR explicit `None` |
| `## Files to Modify` | Yes | Yes — one path (TSK-3.7) | Table OR explicit `None` |
| `## Dependencies` | Yes | No — checked when present (TSK-3.8) | Upstream task IDs OR explicit `None` |
| `## Testing` | Yes | Yes | Unit + integration + verification commands. `## Test Waiver:` block permitted for pure refactor / docs-only |
| `## Risks` | Yes | No | Bulleted list OR explicit `None foreseen` |
| `## Acceptance Criteria` | Yes | Yes | Checkbox list (at least one `- [ ]` or `- [x]`) |

Every waiver block (`## Requirements Waiver:`, `## Design Waiver:`, `## Test Waiver:`) SHALL include four labelled fields: **Reason**, **Approver**, **Date** (YYYY-MM-DD), and **Sunset** (YYYY-MM-DD or N/A). The task-schema verifier rejects waiver blocks missing any of those.

**Scope and dependencies**

| Rule | Value |
|------|-------|
| TSK-3.7 | A task declared `Trivial` changes one existing file. The planning gate fails an active Trivial task that declares more than one path under `## Files to Modify`, or any under `## Files to Create` (tasks in `aidlc/tasks/done/` are grandfathered). The audit gate fails a Trivial task completed on or after `[audit].since` whose own commits changed more than one file, counted as TSK-3.5 counts them (bookkeeping never counts). A change that needs a second file is Standard scope (Task 119, REQ-AIDLC-035) |
| TSK-3.8 | A task whose Status is `in_progress`, `review`, or `complete` fails the planning gate when a `Task NN` named under its `## Dependencies` is not `complete`, or has no task file. Only `Task NN` tokens are dependencies: requirement and design references in the section are ignored. A dependency counts only once it is `complete` (Task 119, REQ-AIDLC-043) |

**Declared deliverables and `## Deviations:`**

| Rule | Value |
|------|-------|
| TSK-3.4 | A task whose Status is `complete` SHALL have every path declared in the first column of `## Files to Create` present in the repository, OR a matching entry in an optional `## Deviations:` block |
| TSK-3.5 | A task completed on or after `[audit].since` SHALL declare every file its own commits changed — under `## Files to Create` or `## Files to Modify` (literal path, glob, brace set, or directory) — OR record it in `## Deviations:` as `added: <reason>`. Task files, plans, the tracker, review records, the prompt log, and the task's own handoff manifest are bookkeeping and never count (Task 108) |
| TSK-3.6 | Status moves forward only: `pending` → `in_progress` → `review` → `complete` (or `abandoned`). A gate finding raised at `review` is fixed while the task stays in `review`: the fix commits stale the records they touch, and a bounded re-review (ADR-005) seals them again. Reopening to `in_progress` is not a transition (Task 111) |

Each backticked token in the first column of the `## Files to Create` table is a
declared path (tokens in other columns are ignored). A table's first row is its
header only when a `|---|` separator follows it. A path that exists as written
is found before any glob interpretation, so `app/[id]/page.tsx` needs no
escaping. Otherwise a glob (`*`, `**`, `?`, `[...]`) or a brace set (`{a,b}`)
is satisfied when at least one path matches, and a trailing `/` requires a
directory. Declared paths are repository-relative with forward slashes:
absolute paths, drive letters, backslashes, and `..` segments are errors.
Matching is **case-exact on every platform**, so a check that passes on Windows
or macOS also passes on Linux CI.

`## Deviations:` is an **optional, additive, post-completion** block appended
after `## Acceptance Criteria`. It records what actually happened to a declared
path; it never rewrites the task's original content. Its shape is a table:

```markdown
## Deviations:

| Declared | Disposition | Notes |
|----------|-------------|-------|
| `aidlc/cli/observability/tracing.py` | relocated -> `aidlc/cli/orchestration/tracing.py` | Commit 9cc0e4b |
| `tests/conformance/` | deferred -> Task 77 | Needs the certify CLI |
| `docs/guides/walkthrough.md` | dropped: superseded by the adoption guide | |
```

- **Declared** is the path exactly as written in `## Files to Create`, in backticks.
- **Disposition** is exactly one of:
  - `relocated -> <path>` — the deliverable exists elsewhere; the target SHALL
    exist and obey the same path rules. A declared file SHALL relocate to a
    file, and a declared directory (trailing `/`) to a directory; `.` and `./`
    are refused.
  - `deferred -> Task NN` — a later task owns it. `task-NN-*.md` SHALL exist,
    SHALL still be open (not `complete` or `abandoned`, and not in
    `aidlc/tasks/done/`), and SHALL list the same path in its own
    `## Files to Create`. A deferred directory is also owned by a declared path
    inside it. A deferral to a closed task is an unkept promise, so it fails
    once the target closes — record what actually happened instead.
  - `dropped: <reason>` — never built and not planned; the reason SHALL be non-empty.
  - `added: <reason>` — the reverse case (TSK-3.5): a file the task changed
    but did not declare. The path SHALL NOT be declared under
    `## Files to Create`, and the reason SHALL be non-empty.
- **Notes** is optional free text for evidence (commit SHA, section, symbol).

An entry for a path that does exist is accepted (the deliverable may have landed
later). An entry naming a path that is not declared, a duplicate entry, or a
malformed disposition is an error. Every finding is prefixed `TSK-3.4:`; an
undeclared change is prefixed `TSK-3.5:`.

*Known limitation:* sections are located by `## ` headings without regard to
fenced code blocks, so a line beginning `## ` inside a fence in a task file
ends the section early. Avoid such lines in `## Files to Create` and
`## Deviations:`.

### 3.3 Bug Fix additions

Bug Fix tasks SHALL include an additional `## Failure Details` section:

```markdown
## Failure Details

- **Test File:** `tests/unit/test_example.py:123`
- **TEST-ID:** TEST-UNIT-XXXX
- **Verifies:** REQ-CSCI-XX-NNN
- **Assertion:** `assert ...` — got `...`

### Reproduction

```bash
cd backend && python -m pytest ../tests/unit/test_example.py::test_name -v
```

## Root Cause Analysis

[trace through the code path]

## Fix Strategy

[specific change]
```

### 3.4 Hotfix additions

Hotfix tasks live in `aidlc/tasks/` like every other task (the gates look nowhere else). They SHALL include:

- `## Blast Radius` — who/what is affected
- `## Mitigation` — temporary workaround while fix deploys
- `## Post-mortem` — link to eventual RCA doc

### 3.5 Enforcement

| Verifier | Run via | Checks |
|----------|---------|--------|
| `aidlc/cli/verifiers/task_schema.py` | `python aidlc/cli check --gate planning` | Mandatory sections for the declared scope (§3.2); filename format (§3.1); enums; waiver shape; done-task checkbox completion; an active Trivial task declares one file (TSK-3.7); declared dependencies are complete (TSK-3.8) |
| `aidlc/cli/verifiers/audit.py` | `python aidlc/cli check --gate audit` | `Status: complete` → commit SHA reachable + task in `done/`; declared deliverables exist or carry a valid `## Deviations:` entry (TSK-3.4); every changed file is declared or an `added:` deviation, a Trivial task changed one file, and no waiver expired before completion, for tasks completed on or after `[audit].since` (TSK-3.5, TSK-3.7, WVR-11.5) |

---

## 4. Plan definition standard

Governs `aidlc/plans/` and `aidlc/plans/done/`.

### 4.1 When a plan is required

- ≥ 2 tasks → plan required
- 1 task → plan NOT required (task file is sufficient)

### 4.2 Mandatory sections

Every plan file SHALL contain:

| Section | Mandatory | Notes |
|---------|-----------|-------|
| `# Implementation Plan: <title>` | Yes | |
| `## Status:` | Yes | `draft` / `active` / `complete (YYYY-MM-DD)` / `abandoned (YYYY-MM-DD, reason)` |
| `## Overview` | Yes | 2-3 sentences |
| `## Motivation` | Yes | Bullet list of drivers |
| `## Requirements Covered` | Yes | Bulleted list of REQ-IDs the plan delivers |
| `## Design References` | Yes | HLD / LLD / ADR paths the plan touches |
| `## Design Decisions` | Yes | Table (Decision / Choice / Rationale) |
| `## Task Breakdown` | Yes | Table (Task / Title / Phase / Priority / Complexity / Status / Dependencies) |
| `## Milestones` | No | Table (Milestone / Due / Tasks): a name, a `YYYY-MM-DD` due date, and member task ids separated by commas; absent or `None` declares none. A plan milestone, not a release tag; checked by PLN-4.8 |
| `## Execution Order & Dependencies` | Yes | ASCII or Mermaid graph |
| `## Swarm Schedule` | Yes (visible) | MANDATORY content when ≥ 3 parallelisable tasks; otherwise write `Not applicable` (heading must remain) |
| `## Impact Summary` | Yes | Table (Metric / Count) |
| `## Risks & Mitigations` | Yes | Table (Risk / Likelihood / Impact / Mitigation) |
| `## Resolved Decisions` | Yes | Table of questions + decisions; `None` is an acceptable sole entry |

| Rule | Value |
|------|-------|
| PLN-4.8 | A plan's `## Milestones` table, in `plans/` or `plans/done/`, names only tasks in that plan's own Task Breakdown; every due date parses as `YYYY-MM-DD`; a task is in at most one milestone; no name is used twice; and every row has a name and at least one task. HTML comments are ignored. A violation is a G-PLN error located on the plan (`verifiers/plan_schema.py`). A milestone past due with an open task is `OVERDUE` in `aidlc status` — reported, never a gate finding |

### 4.3 Swarming rules

| Rule | Value |
|------|-------|
| PLN-4.1 | Swarm waves are strictly linear — Wave N+1 cannot start until Wave N completes |
| PLN-4.2 | Within a wave, every agent gets a task with zero dependencies on other in-flight agents' tasks |
| PLN-4.3 | An agent touches only files owned by its role per the host project's team roster (`[swarming].team_file`, default `aidlc/team.json`) |
| PLN-4.4 | Conflicting touches (two agents want to write the same file) require explicit coordinator handoff — not concurrent edits |

### 4.4 Plan close-out

At completion:

| Rule | Value |
|------|-------|
| PLN-4.5 | Plan header gains `**Status: COMPLETE (YYYY-MM-DD)**` |
| PLN-4.6 | Plan file is `git mv`d to `aidlc/plans/done/` |
| PLN-4.7 | Tracker section is wrapped in `<details><summary>...COMPLETE...</summary>` |

---

## 5. Testing standard

Governs all test code under any directory listed in `paths.tests`.

### 5.1 Test taxonomy

| Type | Typical location | Characteristics |
|------|------------------|-----------------|
| UNIT | wherever the project keeps unit tests | Single function/class, no external deps, fast |
| INT | wherever the project keeps integration tests | Multiple components, real (often in-memory) infra |
| E2E | wherever the project keeps end-to-end tests | Full user flows against a running stack |
| FUNC | (optional) | Reserved for cross-service scenarios |

The kit does not impose specific paths — the host project picks them and
records them under `paths.tests`. For a worked example showing a
fullstack split, see [`examples/project-magnum/README.md`](examples/project-magnum/README.md).

### 5.2 Test-ID standard

Every test SHALL carry an ID matching `identifiers.test_id_format` and a
`Verifies: <REQ-ID>` tag matching `identifiers.req_id_format`:

```
TEST-{TYPE}-{NUMBER}
```

| Rule | Value |
|------|-------|
| TST-5.1 | TYPE is one of: `UNIT`, `INT`, `E2E`, `FUNC` |
| TST-5.2 | NUMBER is zero-padded 4 digits (`0001` … `9999`) |
| TST-5.3 | Frontend tests add a dialect suffix: `TEST-UNIT-FE-NNNN` (or historical `TEST-UNIT-FE2-NNNN` for the v2 build era) |
| TST-5.4 | Test-IDs are globally unique across all test types |
| TST-5.5 | Each test SHALL include a `Verifies: REQ-CSCI-XX-NNN[, REQ-CSCI-YY-MMM]` line — comma-separated list permitted |
| TST-5.6 | Placeholder IDs (`TEST-UNIT-NNNN`, `REQ-CSCI-NN-NNN`) are PROHIBITED in committed files |

### 5.3 Test authorship rules

| Rule | Value |
|------|-------|
| TST-5.7 | Every new REQ in a feature task SHALL have ≥ 1 new test that references it |
| TST-5.8 | Every bug-fix task SHALL add ≥ 1 regression test |
| TST-5.9 | Pure-refactor tasks MAY waive new tests via `## Test Waiver:` — MUST cite the existing tests that prove correctness |
| TST-5.10 | Tests SHALL NOT hard-code filesystem paths from the test author's machine |
| TST-5.11 | Tests SHALL NOT depend on wall-clock time except where explicitly testing time-based logic; use injected `now` / frozen clocks |
| TST-5.12 | Async tests with retry/backoff SHALL mock `asyncio.sleep` to prevent real delays (see `CLAUDE.md` testing notes) |

### 5.4 Test isolation

| Rule | Value |
|------|-------|
| TST-5.13 | Tests SHALL pass when run alone AND when run as part of the full suite |
| TST-5.14 | Fixture scopes default to `function` — `module` / `session` scope requires inline justification |
| TST-5.15 | Tests MUST NOT leak DB state, global mocks, or mutable module-level caches |
| TST-5.16 | CI runs `pytest tests/unit tests/integration` as a single invocation (not per-file) to catch isolation bugs |

### 5.5 Coverage expectations

Coverage targets are project-specific — the kit does not pick them. Common
shapes:

| Target | Enforcement (per host project) |
|--------|---------------------------------|
| Backend / library: high line coverage | language-specific runner (e.g., `coverage`, `tarpaulin`, `nyc`) |
| Frontend: green suite + visible gaps documented | language-specific runner; usually a soft target |
| E2E: critical user flows covered | end-to-end test runner (Playwright, Cypress, Selenium, …) |

The AIDLC's contribution is REQ↔TEST traceability via the validation
gate — orphans are caught regardless of which runner produces them.

A `Verifies:` tag is a claim; the test run is the evidence. The validation
gate reads the run as JUnit XML, which every mainstream runner writes
(`python -m pytest --junitxml=build/junit.xml`,
`npx vitest run --reporter=junit --outputFile=build/junit.xml`):

| Rule | Value |
|------|-------|
| TST-5.21 | A requirement counts as covered only when at least one test tagged `Verifies: <REQ>` ran and passed in the test results (`aidlc check --results <path>[,<path>]`, else `[paths].test_results`). A failed tagged test is an error naming the requirement; a REQ whose tagged tests are absent from the results, or only skipped, is "not run" (a warning). A skipped test never counts as passed |
| TST-5.22 | Without test results the gate reports coverage as static: a warning on `standard`, an error on `full` and `maintainer` (`[validation].require_results`). CI runs the suite with a JUnit report and passes it to `aidlc check --strict --results` |

A testcase is matched to its test file by its `file` attribute when the
runner writes one (pytest `junit_family = "xunit1"`, whose Windows paths
are normalised), else by its classname: pytest's default report carries
only `tests.test_x.TestCase`, which maps to `tests/test_x.py`; vitest
writes the file path itself. A name that matches no file exactly matches
by its unique trailing path, so a runner rooted in a subdirectory still
joins; an ambiguous name joins nothing.

### 5.6 Test integrity — never change a test to make a broken change pass

Tests are append-biased artifacts. Adding tests and strengthening
assertions is always welcome; deleting, weakening, skipping, or
retargeting an EXISTING test is legitimate only occasionally and MUST be
visible.

| Rule | Value |
|------|-------|
| TST-5.17 | A diff that deletes a test function, removes/weakens an assertion, adds a `skip`/`xfail` marker, or retargets a `Verifies:` tag to a different REQ is FLAGGED by the test-integrity check |
| TST-5.18 | A flagged modification MUST be justified by a `## Test Modification:` block (Reason / Approver / Date / Files) naming the affected file, in an active task or in a task completed on the branch whose own commits in the merge-base range changed that file — otherwise it is a G-IMP error. A task completed before the branch has no commits in the range, so its block excuses nothing new |
| TST-5.19 | Every active `Bug Fix` task SHALL carry a `## Failure Details` block recording the pre-fix failing test (TEST-ID + assertion) — the machine-checkable half of red-green |
| TST-5.20 | The independent reviewer (G-VAL review, when enabled) adjudicates every flagged modification; heuristics catch the common shapes, the reviewer owns the general case |

### 5.7 Enforcement

| Verifier | Run via | Checks |
|----------|---------|--------|
| `aidlc/cli/verifiers/rtm.py` | `python aidlc/cli check --gate validation` | REQ ↔ TEST bidirectional coverage, orphan detection, waiver-shape validation |
| `aidlc/cli/verifiers/test_results.py` + `rtm.py` | `python aidlc/cli check --gate validation --results <junit.xml>` | TST-5.21 / TST-5.22: coverage from the test run — covered, failed, not run, or static |
| `aidlc/cli/verifiers/implementation.py` | `python aidlc/cli check --gate implementation` | New test files must carry TEST-ID + Verifies tags |
| `aidlc/cli/verifiers/test_integrity.py` | `python aidlc/cli check --gate implementation` | Deleted/weakened/skipped tests and retargeted `Verifies:` tags require a `## Test Modification:` justification |
| `aidlc/cli/verifiers/task_schema.py` | `python aidlc/cli check --gate planning` | Active `Bug Fix` tasks require a `## Failure Details` block; `## Test Modification:` block shape |

---

## 6. Documentation standard

Governs all content under `docs/` and `aidlc/`.

### 6.1 File naming

| Rule | Value |
|------|-------|
| DOC-6.1 | Documentation filenames are `UPPERCASE-WITH-HYPHENS.md` for top-level reference docs; `lowercase-with-hyphens.md` for topic notes |
| DOC-6.2 | CSCI requirement files: `CSCI-NN-<DOMAIN>.md` |
| DOC-6.3 | Design docs: `DES-<TOPIC>-HLD.md` or `DES-<TOPIC>-LLD-<SUBTOPIC>.md` |
| DOC-6.4 | ADRs: `ADR-NNN-<slug>.md` |
| DOC-6.5 | Reports: `<FEATURE>_<REPORT-TYPE>.md` (SCREAMING_SNAKE for historical consistency) OR `<feature>-<report-type>.md` (new convention) |

### 6.2 Mandatory metadata

Every reference doc (CSCI, HLD, LLD, ADR, AIDLC docs, standards) SHALL carry a header block:

```markdown
# <Title>

**Document ID:** <unique ID>
**Version:** X.Y
**Date:** YYYY-MM-DD
**Status:** Draft | Approved | Implemented | Deprecated | Superseded
**Scope:** (optional) what this doc covers
```

Reports + runbooks SHALL carry:

```markdown
# <Title>

**Date:** YYYY-MM-DD
**Status:** ACTIVE | SUPERSEDED | ARCHIVED
```

### 6.3 Link integrity

| Rule | Value |
|------|-------|
| DOC-6.6 | Every internal markdown link SHALL resolve to a real file in the current commit |
| DOC-6.7 | Section anchors SHALL match actual heading text (kebab-case transformation) |
| DOC-6.8 | External links SHOULD be stable (Wikipedia, vendor docs, RFCs) — avoid personal blogs that rot |

### 6.4 Mermaid diagrams

| Rule | Value |
|------|-------|
| DOC-6.9 | Mermaid code blocks SHALL render without errors under `mermaid-cli` |
| DOC-6.10 | Special characters in node labels SHALL be escaped (per `common/content-validation.md`) |

### 6.5 Enforcement

| Verifier | Run via | Checks |
|----------|---------|--------|
| (host project's link checker) | (host CI) | Internal markdown link resolution — outside the AIDLC gate surface |
| (Manual) | (pre-commit) | Mermaid rendering |

---

## 7. Code quality standard

Governs the source code in any directory listed in `paths.source`. The
AIDLC does not impose language- or framework-specific rules — those are
the host project's job. The kit only requires a *consistent* set of
quality rules: pick a linter, pick a formatter, pick a type-checker if
the language has one, document the picks, and enforce them in CI.

A worked example of language-specific rules from a Python+React project
is preserved in [`examples/project-magnum/README.md`](examples/project-magnum/README.md).

### 7.1 Code-quality contract

| Rule | Value | Enforcement |
|------|-------|-------------|
| Q-7.1 | The host project picks a linter / formatter / type-checker per language and runs them in CI | Host project's CI job |
| Q-7.2 | Logger names use a stable dotted prefix per host project | Manual code review |
| Q-7.3 | Domain types are decoupled from infrastructure types (e.g., domain models don't import the persistence library) | Manual / grep check |
| Q-7.4 | External I/O goes through a single seam per direction (one HTTP client wrapper, one DB session factory, etc.) — no scattered raw calls | Manual / grep |
| Q-7.5 | Migrations are linear (single head per branch) and tested against the production-equivalent storage | Host project's CI job |

### 7.3 Commit convention

| Rule | Value | Enforcement |
|------|-------|-------------|
| COM-7.1 | Every commit on a task branch starts with the configured commit prefix (default `Task NN:`) in the first line | `python aidlc/cli check --gate implementation` |
| COM-7.2 | Subject line ≤ 72 chars | host project's commit-lint rules (optional) |
| COM-7.3 | Body explains the *why*, not the *what* | Manual review |
| COM-7.4 | AI-authored commits include a `Co-Authored-By:` trailer naming the agent | Manual review |
| COM-7.5 | Commits belonging to no single task carry a documented lifecycle prefix instead: `Audit:` (phase-8 closeout archiving a wave of finished tasks), `Merge `, `Revert `, or `Initial commit`. Any other non-`Task NN:` subject fails. | `python aidlc/cli check --gate implementation` |

### 7.4 Enforcement

| Script / job | Checks |
|--------------|--------|
| (host project's lint job in CI) | host project's choice (ruff / eslint / etc.) — outside the AIDLC gate surface |
| `aidlc/cli/verifiers/implementation.py` via `python aidlc/cli check --gate implementation` | §7.3 commit-message rules |

---

## 8. Agent manifest standard

Governs every agent invocation that produces committed artifacts.

### 8.1 When a manifest is required

| Case | Manifest required |
|------|-------------------|
| Agent writes code | Yes |
| Agent writes tests | Yes |
| Agent writes / updates CSCI, HLD, LLD, ADR | Yes |
| Agent writes task or plan files | Yes |
| Agent runs read-only analysis (grep, documentation generation for internal use) | No |

### 8.2 Manifest shape

Manifests live at `aidlc/agent-handoffs/task-<id>.yml` (or `.yaml` /
`.json` — both are accepted by the verifier) and SHALL include every
top-level key below. The bundled template at
[`templates/agent-manifest.yml`](./templates/agent-manifest.yml) is the
authoritative example.

```yaml
schema_version: 1
task_id: 42
task_file: aidlc/tasks/task-42-example.md

agent:
  name: Claude Code              # human label for the agent
  model: claude-opus-4-7         # exact model identifier (recommended)
  role: backend-engineer         # role from the project's role set
  adapter: claude-code           # one of: claude-code, codex, generic

started_at: 2026-04-29T12:00:00Z
completed_at: 2026-04-29T12:30:00Z

commits:
  - sha: abc1234567890abcdef     # full or 7+ char abbreviated SHA
    summary: "Task 42: implement X"

files_created:
  - path: src/example.py
    references:
      req_ids: [REQ-001]
      test_ids: []
      design_refs: [docs/design/lld/example.md#example]

files_modified:
  - path: tests/test_example.py
    reason: Added regression coverage.

tests_added:
  - test_id: TEST-UNIT-0001
    verifies: [REQ-001]
    file: tests/test_example.py

tests_run:
  commands:
    - command: python -m pytest
      passed: 10
      failed: 0
      skipped: 0
      exit_code: 0

rtm_delta:
  new_orphan_reqs: []
  new_orphan_tests: []
  resolved_orphans: []

caveats: |
  Free-form notes for the next agent or the human reviewer.
```

| Field | Type | Required | Notes |
|-------|------|----------|-------|
| `schema_version` | int | Yes | Currently `1`; bumped on incompatible shape changes |
| `task_id` | int | Yes | Must match the integer in `task_file`'s name |
| `task_file` | string | Yes | Repo-relative path; the verifier checks the file exists |
| `agent.name` | string | Yes | Free-form label |
| `agent.model` | string | Recommended | Exact model identifier; warned-on if absent |
| `agent.role` | string | Yes | Project-defined role |
| `agent.adapter` | string | Yes | One of `claude-code`, `codex`, `generic` |
| `started_at` / `completed_at` | string (ISO-8601) | Yes | `completed_at` must be ≥ `started_at` |
| `commits` | list | Yes | May be empty for plan/manifest-only invocations |
| `files_created` / `files_modified` | list | Yes | May be empty; cited paths must exist unless `deleted: true` |
| `tests_added` | list | No | Each entry has `test_id`, `verifies` (list of REQ-IDs), `file` |
| `tests_run.commands[]` | list | Yes | Each entry has `command` and `exit_code`; non-zero `exit_code` is a hard error |
| `rtm_delta` | mapping | Yes | Keys may have empty lists |
| `caveats` | string (block scalar) | Yes | May be the empty string |

YAML and JSON are both accepted. JSON is recommended when manifests are
generated programmatically; YAML is recommended when written by hand.

### 8.3 Validation

| Verifier | Run via | Checks |
|----------|---------|--------|
| `aidlc/cli/verifiers/agent_manifest.py` | `python aidlc/cli check --gate implementation` | Every required key present; every cited file exists; every REQ-ID and TEST-ID matches the configured regex; every test command in `tests_run.commands[]` includes a `command` and an `exit_code`; any non-zero `exit_code` is a hard error; timestamps are ISO-8601 and `completed_at >= started_at` |

### 8.4 Enforcement

| Case | How |
|------|-----|
| CI runs `python aidlc/cli check --strict` | Implementation gate fails the build on any manifest finding |
| Profile `full` | Active in_progress / review tasks lacking a manifest are hard errors |
| Profile `standard` | Present-but-invalid manifests are hard errors; missing manifests are not required |
| Failed manifest | PR cannot merge until manifest is fixed or the agent's commits are reverted |

---

## 9. Commit + branch standard

### 9.1 Branch naming

| Prefix | Use |
|--------|-----|
| `f/` | Features |
| `b/` | Bug fixes |
| `h/` | Hotfixes |
| `r/` | Refactors |
| `d/` | Documentation-only |

Examples: `f/task-42-sync-indicator`, `b/task-45-orphan-tests`, `h/500-on-admin-status`.

### 9.2 Protected branches

- `main` — branch protection: CI green + 1 reviewer approval required + no force-push.
- Long-lived integration branches (if any) — CI green required; direct push policy is per-project.

### 9.3 Tags

| Tag form | Meaning |
|----------|---------|
| `vX.Y.Z` | Semver release |
| `<name>-final` | Pre-retirement bookmark (e.g. `legacy-final`) |

---

## 10. RTM baseline + waivers standard

### 10.1 Baseline

| Rule | Value |
|------|-------|
| RTM-10.1 | `docs/verification/RTM.md` is regenerated on every merge to an integration branch |
| RTM-10.2 | Pre-existing orphans are committed to `docs/verification/RTM-waivers.md` (new file) with rationale |
| RTM-10.3 | A task's PR SHALL NOT introduce new orphans unless the task explicitly adds the new orphan-ID to RTM-waivers.md in the same PR (with rationale) |

### 10.2 Waiver decay

Every entry in `RTM-waivers.md` is a row in the table for its kind — REQs
without tests, tests without `Verifies:` tags, tests verifying unknown REQs,
design references that don't resolve — and SHALL fill every column:

```markdown
| REQ-ID | Reason | Owner | Target removal |
|--------|--------|-------|----------------|
| REQ-042 | Built ahead of its tests; Task 57 lands them. | tech-lead | 2026-12-31 |
```

Waivers past their sunset date fail the validation gate — they SHALL be resolved (REQ implemented, test written, or waiver renewed with updated rationale). A `TBD` target is refused, and a waiver whose orphan has closed (the REQ gained a verifying test, the test gained a `Verifies:` tag, the file stopped citing an unknown ID) fails until its row is removed (Task 108).

---

## 11. Waiver hygiene (cross-cutting)

All waivers follow the same rules regardless of type.

| Rule | Value |
|------|-------|
| WVR-11.1 | Every waiver block cites: reason (≥ 2 sentences), approver (name/role), date, expected sunset |
| WVR-11.2 | Waivers are reviewed quarterly. Host projects that want an automated rate report can ship their own `scripts/audit_waivers.py` (or equivalent) over the task tree — that script is host-project optional automation and is not bundled with AIDLC. The kit's task-schema verifier validates waiver block shape on every `aidlc check` regardless. |
| WVR-11.3 | Waiver rates per contributor / per quarter are visible to the Tech-Lead |
| WVR-11.4 | Egregious patterns (e.g. > 30 % of tasks using Test Waiver) trigger a process review |
| WVR-11.5 | A task completed on or after `[audit].since` SHALL NOT carry a waiver whose Sunset is earlier than its completion date — the work outlived the waiver. Enforced by G-AUD (Task 108) |
| WVR-11.6 | Every gate that accepts a waiver judges it by its Reason / Approver / Date / Sunset fields, not by its heading: G-REQ, G-DES, G-PLN, and the review verifier (Task 108) |

---

## 12. Violation severity + response

| Severity | Examples | Response |
|----------|----------|----------|
| **Fatal** | CI job fails; merge blocked | Fix before merge; no exceptions |
| **Critical** | RTM orphan introduced; missing Verifies tag on new test | CI job fails; contributor fixes on branch |
| **Major** | Design Waiver without justification; task file missing mandatory section | PR reviewer rejects; contributor fixes before re-request |
| **Minor** | Link-verify finds a dead URL; Mermaid diagram has a rendering warning | Follow-up task filed; PR proceeds |
| **Cosmetic** | File uses old `SCREAMING_SNAKE` naming in a new directory | Note in review; fix opportunistically |

---

## 13. Migration of this standards document

When these standards are amended:

1. Increment the `**Version:**` field in the metadata block.
2. Describe the change in the `## Version history` table at the bottom.
3. Update any scripts affected to match the new rule set.
4. If the change would make an existing artifact non-conformant, either (a) grandfather existing artifacts until their next edit, or (b) file a bulk-remediation plan.

---

## 14. Review record standard (review loop)

Governs review-record artifacts produced by `aidlc review` (or a human
via `aidlc review init --human`). See ADR-001 (kit repository: `docs/architecture/ADR-001-ai-reviewer-actor.md`)
and REQ-AIDLC-001..008. Active only when the `review` artifact is enabled
(standard: advisory; full: required on reviewable gates).

| Rule | Value |
|------|-------|
| REV-14.1 | A review record lives at the configured reviews dir as `review-<task>-<gate>.md` and carries a Verdict (APPROVE / REQUEST_CHANGES / BLOCK), Task, Gate, Scope Reviewed, Findings, Checks Performed, and Reviewer block |
| REV-14.2 | The record is written and sealed by the CLI, never by the reviewer or implementer; the reviewer runs read-only (REQ-AIDLC-005). Reviewer-supplied text (finding message and file, prior notes, summary) enters the body collapsed to one line with `<` and `>` escaped as `&lt;` / `&gt;`, so it can neither start a markdown line nor open or close an HTML comment; text with control or invisible format characters, a non-string, or text over its length bound is refused, as is a finding `line` that is not a whole number and a session id that is not a plain token (exit 2, no record). A record's seal is its last seal comment |
| REV-14.3 | The reviewer identity (session + model) SHALL differ from the implementer's in the task's agent handoff manifest — no self-review (REQ-AIDLC-002) |
| REV-14.4 | A record is stale (and non-satisfying) once the reviewed diff hash in its seal no longer matches the task's current diff (REQ-AIDLC-004). The task diff is the concatenated patches of the commits in `merge-base..HEAD` whose subject carries that task's commit prefix (`Task <NN>:`, exact number), oldest first — or the whole merge-base diff when the branch has no such commit. Changes under the reviews directory are excluded, and — for seals naming `diff_scope: 2`, which every seal written since Task 94 does — so are the bookkeeping paths `<aidlc_root>/tasks/**`, `<aidlc_root>/plans/**`, and `<aidlc_root>/task-tracker.md` (ADR-005 §1). A seal with no `diff_scope` is judged by the pre-Task-94 hash; an unknown `diff_scope` is an error. The command that seals and the verifier that checks freshness compute it with the same function (`aidlc/cli/review_scope.py`), and the record's Scope Reviewed lists the commits |
| REV-14.5 | Gates in `[review].human_required_gates`, and the design gate for Architectural-scope tasks, require a `mode: human` tech-lead record; AI review may accompany but never replaces it (REQ-AIDLC-008) |
| REV-14.6 | A `## Review Waiver:` block (Reason / Approver / Date / Sunset) allows work to proceed when review is unavailable (REQ-AIDLC-007) |
| REV-14.7 | Re-review is bounded (ADR-005 §2): when a sealed record exists for the same task and gate, the reviewer is shown the manifest of the whole change, the previous findings, and only the patches of the task's commits after that record's sealed head; it SHALL mark each previous finding resolved or not, and the new record's Scope Reviewed says `re-review since <sha>` and lists each resolution. Unresolved previous findings stay in the new record's Findings. A head that is not an ancestor of HEAD, a record that fails its seal, or an earlier task commit the record does not list falls back to a full review, stated in the record |
| REV-14.8 | Blocking policy (ADR-005 §3–4): REQUEST_CHANGES requires a `high` finding, a security-relevant finding (`"security": true`, any severity), or an unresolved previous blocking finding (high, security, or no severity); a `medium` alone is an APPROVE that lists it, and the coordinator resolves it or opens a follow-up task before the task completes; coordination states are `low`. `aidlc review run` refuses (exit 2, no record) a verdict that contradicts its findings this way; BLOCK is unchanged |
| REV-14.10 | Design approval is a planning precondition (ADR-008 decisions 1–2): a Standard or Architectural task in `in_progress` or `review`, with an id at or above `[review].design_precondition_from_task`, needs what `[review].design_precondition` requires — `record`: a sealed `mode: human` design record with verdict APPROVE; `status` (Standard scope only): `Status: Approved` on every cited HLD/LLD and `Accepted` on every cited ADR, else the record. A design record is sealed against the design scope (`diff_scope: 3`: the cited design documents and the task's Requirements, Design References, Implementation Plan, Files to Create, and Files to Modify, checkboxes normalised); a design that changed after approval is a warning while `in_progress` and an error at `review`. Past `in_progress`, only the task's own commits after the approval's sealed `head_sha` can change its design; a later edit to a shared document by another task is that task's change (Task 111) |
| REV-14.11 | Review precedes completion (ADR-008 decision 3): a task completed on or after `[audit].since` has, for every gate the profile requires (`artifact_review = required` → all four; plus human-required gates; plus a human design record under the precondition), a sealed APPROVE record, human where it must be, fresh at completion — every later commit of the task that changed reviewed content is an ancestor of the record's sealed head, and a design record matches the design as the task last changed it before completion (other tasks' later edits are theirs). Enforced by G-AUD (Task 111) |
| REV-14.9 | When the runner reports a cost (`total_cost_usd` in a `claude -p` envelope), the record's Reviewer block carries `cost_usd` (this round) and `cost_usd_total` (all rounds for the gate), inside the sealed body; `aidlc review status` prints the task's total (ADR-005 §5) |

### 14.7 Enforcement

| Verifier | Run via | Checks |
|----------|---------|--------|
| `aidlc/cli/verifiers/review.py` | `python aidlc/cli check` (composed into the reviewable gates) | Record presence, verdict, seal, freshness, independence, and human-required policy |

---

## 15. Version history

| Version | Date | Change |
|---------|------|--------|
| 1.0 | 2026-04-21 | Initial standards. Codifies the reverse-engineered conventions + remediation targets from the original AIDLC gap analysis. |
| 1.1 | 2026-07-08 | Add §5.6 test-integrity rules and §14 review-record standard (review loop; ADR-001, REQ-AIDLC). |
| 1.2 | 2026-09-30 | Add TSK-3.4 declared-deliverable integrity and the optional `## Deviations:` block (§3.2), enforced by G-AUD (Task 69, REQ-AIDLC-025). |
| 1.3 | 2026-09-30 | REV-14.4: freshness is judged against the task's own commits, not the whole branch, so a branch carrying several tasks gets one independent record per task (Task 79, REQ-AIDLC-004). |
| 1.4 | 2026-10-01 | REV-14.4: bookkeeping paths are outside the staleness hash for seals naming `diff_scope: 2`; older seals keep their hash. Add REV-14.7 (bounded re-review), REV-14.8 (blocking policy, checked by the CLI), REV-14.9 (reviewer cost) (Task 94, ADR-005). REV-14.2: reviewer-supplied record content is validated, and the seal is the last seal comment. |
| 1.5 | 2026-10-10 | Add TSK-3.5 declared-change integrity and the `added:` deviation, WVR-11.5 waiver expiry at completion and WVR-11.6 field-judged waivers, and RTM waiver decay (§10.2) (Task 108, REQ-AIDLC-034). |
| 1.6 | 2026-10-10 | Add REV-14.10 (design approval is a planning precondition; design-scope seals), REV-14.11 (review precedes completion, re-checked by G-AUD), and TSK-3.6 (status moves forward only) (Task 111, ADR-008). |
| 1.7 | 2026-10-12 | §3.2 mandatory sections by declared scope: a Trivial task needs nine (`templates/task-trivial.md`). Add TSK-3.7 (a Trivial task changes one file, at G-PLN and G-AUD) and TSK-3.8 (declared dependencies are complete) (Task 119, REQ-AIDLC-035, REQ-AIDLC-043). |
| 1.8 | 2026-10-15 | §5.5: add TST-5.21 (coverage counts only a tagged test that ran and passed in the JUnit test results) and TST-5.22 (without results, coverage is static — a warning on standard, an error on full and maintainer) (Task 118, REQ-AIDLC-033). |
| 1.9 | 2026-10-15 | §5.6 TST-5.18: a task completed on the branch keeps its test-change justification for the files its own commits in the merge-base range changed (Task 128; plan Resolved Decision 8). |
| 1.10 | 2026-10-15 | §4.2: the optional `## Milestones` plan section and PLN-4.8, checked by G-PLN; `aidlc status` reports milestone progress and flags `OVERDUE` (Task 116, REQ-AIDLC-032). |
