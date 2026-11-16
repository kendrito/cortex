# Task 2: Port the parser module

## Type
<!-- One of: Feature | Bug Fix | Infrastructure | Refactor | Hotfix | Documentation -->
Feature

## Status:
in_progress (2026-11-12)
<!--
Allowed values:
  pending
  in_progress (YYYY-MM-DD)
  review
  complete (commit <sha>, YYYY-MM-DD)
  abandoned (YYYY-MM-DD, reason)
-->

## User Story
As a <role>, I want <capability> so that <benefit>.

## Priority:
<!-- One of: P0 Critical | High | Medium | Low -->
Medium

## Complexity:
<!-- One of: Low | Medium | High -->
Medium

## Phase:
<!-- Integer phase number from the owning plan, or `standalone` -->
standalone

## Scope Classification
<!-- One of: Trivial | Standard | Architectural -->
Standard

## Requirements
<!--
List the REQ-IDs this task satisfies. The intake gate (G-REQ) requires
at least one valid REQ-ID OR a Requirements Waiver block immediately
below this section.
-->
- REQ-001

## Requirements Waiver:
<!--
Optional. Required only when no REQ applies (e.g., docs-only PRs).
Format:
  Reason: <2-3 sentences>
  Approver: <name / role>
  Date: YYYY-MM-DD
  Sunset: YYYY-MM-DD
-->

## Design References
<!--
Cite HLD/LLD/ADR paths + sections. The design gate (G-DES) requires
at least one reference for Standard or Architectural scope, OR a
Design Waiver block immediately below this section.
-->
- docs/design/lld/example.md#section

## Design Waiver:
<!--
Optional. Allowed for Trivial / docs-only changes. Format matches
Requirements Waiver above.
-->

## Current State
<!-- What exists today relevant to this task -->
- ...

## Implementation Plan

### Sub-Task NN.1 â€” <description>

**File(s):** `path/to/file.py`

<!-- Detailed implementation steps, code sketches, approach -->

**Acceptance criteria:**
- [ ] ...

## Files to Create
<!-- New files this task introduces (or `None`) -->
| File | Purpose |
|------|---------|
| `path/to/new_file.py` | ... |

## Files to Modify
<!-- Existing files this task changes (or `None`) -->
| File | Change |
|------|--------|
| `path/to/existing.py` | ... |

## Dependencies
<!-- Upstream task IDs OR `None` -->
- None

## Testing

### Unit Tests
- [ ] ...

### Integration Tests
- [ ] ...

### E2E Tests
- [ ] ...

### Verification Commands
```bash
# Commands that confirm acceptance criteria are met
python -m pytest tests/unit/test_relevant.py -v
```

## Test Waiver:
<!--
Optional. For pure refactor / docs-only changes verified by existing
tests. Format:
  Reason: <2-3 sentences>
  Existing tests: <which tests already cover this>
  Approver: <name / role>
  Date: YYYY-MM-DD
  Sunset: YYYY-MM-DD
-->

## Test Modification:
<!--
Optional â€” REQUIRED when this task deletes, weakens, skips, or retargets
an EXISTING test (the test-integrity check, G-IMP, flags these and looks
for this block naming the affected file). Never change a test to make a
broken change pass. Format:
  Reason: <why the test change is legitimate, not tampering>
  Approver: <name / role>
  Date: YYYY-MM-DD
  Files: <test file path(s) modified>
-->

## Risks
<!-- Bulleted list, or `None foreseen` -->
- None foreseen

## Acceptance Criteria
- [ ] All new/changed tests pass
- [ ] No regressions in existing test suite
- [ ] ...

<!--
OPTIONAL, POST-COMPLETION ONLY (standards.md TSK-3.4). When a task is
complete, the audit gate (G-AUD) checks that every path in the first column
of `## Files to Create` exists (globs and {a,b} sets need one match; a
trailing `/` means a directory). If a declared path was built elsewhere,
moved to a later task, or never built, append this block AFTER Acceptance
Criteria instead of rewriting the original sections. Remove the comment
markers to use it. Disposition is exactly one of:
  relocated -> <existing path>
  deferred -> Task NN          (task file must exist)
  dropped: <non-empty reason>
  added: <non-empty reason>     (a file the task changed but did not declare;
                                 TSK-3.5 â€” the path is not in Files to Create)

## Deviations:

| Declared | Disposition | Notes |
|----------|-------------|-------|
| `path/to/new_file.py` | relocated -> `path/to/actual_file.py` | Commit abc1234 |
-->

<!--
REQUIRED FOR BUG FIX TASKS (the planning gate, G-PLN, enforces a
non-empty `## Failure Details` section on any active task typed
`Bug Fix`). This records the pre-fix failing test â€” the machine-checkable
half of red-green. Remove the surrounding comment markers and fill it in.

## Failure Details

- **Test File:** `tests/unit/test_example.py:123`
- **TEST-ID:** TEST-UNIT-XXXX
- **Verifies:** REQ-XXX
- **Assertion:** `assert ...` â€” got `...`

### Reproduction

```bash
python -m pytest tests/unit/test_example.py::test_name -v
```

## Root Cause Analysis

[Why the bug exists â€” trace through the code path]

## Fix Strategy

[Specific code change with before/after or pseudocode]
-->

