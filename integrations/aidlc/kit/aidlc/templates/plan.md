# Implementation Plan: <Short Descriptive Title>

## Status:
<!--
Allowed values:
  draft
  active
  complete (YYYY-MM-DD)
  abandoned (YYYY-MM-DD, reason)
-->
draft

## Overview
<!-- 2-3 sentence summary of what this plan accomplishes -->

## Motivation
<!-- Why this work is needed — bullet points of problems or opportunities -->
- ...

## Requirements Covered
<!--
REQ-IDs the plan delivers (each member task should reference a subset).
The plan-schema verifier checks that the union of REQs across member
tasks covers what's listed here.
-->
- REQ-001

## Design References
<!-- HLD/LLD/ADR paths the plan touches; member tasks may add more -->
- docs/design/lld/example.md#section

## Design Decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| ... | ... | ... |

## Task Breakdown

| Task | Title | Phase | Priority | Complexity | Status | Dependencies |
|------|-------|-------|----------|------------|--------|--------------|
| NN | <Title> | 1 | P0 Critical / High / Medium / Low | Low / Medium / High | `pending` | None |

## Milestones
<!--
Optional. A plan milestone groups member tasks under a due date; it is not
a release tag. `python aidlc/cli status` reports each one's progress and
flags it OVERDUE once its due date has passed with a task still open. The
planning gate checks the table (standards PLN-4.8): every task is in the
Task Breakdown above, the due date is YYYY-MM-DD, a task sits in at most
one milestone, and each name is used once. Leave `None` to declare none.

| Milestone | Due | Tasks |
|-----------|-----|-------|
| <Name> | YYYY-MM-DD | NN, NN |
-->
None

## Execution Order & Dependencies

```
Task NN (description) ──── Task NN (description)
```

**Critical path:** Task NN → Task NN → ...

**Parallelizable:** Tasks NN and NN can run concurrently.

## Swarm Schedule
<!--
MANDATORY when the plan has 3 or more parallelisable tasks. Otherwise
write `Not applicable` here (this section is required and visible — do
not delete the heading).

When required:

**Wave 1** (start immediately, N parallel):
| Agent | Role | Task | Rationale |
|-------|------|------|-----------|
| A | backend-engineer | Task NN | ... |

**Wave 2** (depends on Wave 1 completion):
| ... | ... | ... | ... |
-->
Not applicable

## Impact Summary

| Metric | Count |
|--------|-------|
| New files | ~N |
| Modified files | ~N |
| Existing code changes | N (description) |

## Risks & Mitigations

| Risk | Likelihood | Impact | Mitigation |
|------|------------|--------|------------|
| ... | Low / Medium / High | Low / Medium / High / Critical | ... |

## Resolved Decisions
<!--
Open questions that came up during planning and got answered. `None`
is an acceptable sole entry for greenfield plans where no decisions
needed adjudicating.
-->

| # | Question | Decision |
|---|----------|----------|
| 1 | ... | ... |
