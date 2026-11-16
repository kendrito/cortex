# Task NN: <Imperative Verb Phrase>

<!--
Trivial scope (standards.md §3.2, TSK-3.7): one existing file, one concept,
no contract or schema change. These nine sections are all a Trivial task
needs. If the change touches a second file or creates one, it is not
Trivial: copy templates/task.md and declare Standard.
-->

## Type
<!-- One of: Feature | Bug Fix | Infrastructure | Refactor | Hotfix | Documentation.
     A Bug Fix also needs a Failure Details section (standards.md §3.3). -->
Feature

## Status:
pending
<!-- pending | in_progress (YYYY-MM-DD) | review | complete (commit <sha>, YYYY-MM-DD)
     | abandoned (YYYY-MM-DD, reason) -->

## Scope Classification
Trivial

## Requirements
<!-- The REQ-ID(s) this change serves; reuse an existing one. -->
- REQ-001

## Design References
<!--
An HLD/LLD/ADR path, or replace this section with a Design Waiver block
(Reason, Approver, Date, Sunset).
-->
- docs/design/lld/example.md#section

## Implementation Plan
<!-- One or two lines: what changes, and why. -->
- ...

## Files to Modify
<!-- Exactly one existing file. -->
| File | Change |
|------|--------|
| `path/to/file.py` | ... |

## Testing
<!-- The command that shows the change works. -->
```bash
python -m pytest tests/unit/test_relevant.py -q
```

## Acceptance Criteria
- [ ] ...
