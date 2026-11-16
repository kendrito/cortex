# RTM Waivers Baseline

**Document ID:** RTM-WAIV
**Version:** 1.0
**Last Updated:** YYYY-MM-DD
**Owner:** Tech-Lead

> Explicit list of pre-existing orphans in the Requirements Traceability Matrix. Every entry here is a known gap that has been triaged and accepted — `python aidlc/cli check --gate validation` will not fail the build for orphans listed below, but it WILL fail for any new orphan that is not listed.
>
> The point of this file is to draw a line in the sand: today's orphans are tolerable; tomorrow's are not.

---

## How this file works

When `python aidlc/cli check --gate validation` runs, it builds the current set of orphans (REQs with no test, tests with no `Verifies:` tag, design refs that don't resolve) and compares against the entries below. A delta in either direction is a CI failure:

- **New orphan, not waived** → fix it before merging
- **Waived orphan, no longer an orphan** → remove the waiver entry; CI will then fail until the entry is gone

To **add** a waiver: append a row to the relevant table below, providing all four fields (ID, reason, owner, target date). To **remove** a waiver: delete the row.

---

## Waived: REQs without tests

| REQ-ID | Reason | Owner | Target removal |
|--------|--------|-------|----------------|
| REQ-CSCI-XX-NNN | <one-sentence reason — e.g., "manual procedure, automated coverage scheduled in Q3"> | <name / role> | YYYY-MM-DD |

> Empty above the YYYY-MM-DD line means no waivers in this category, which is the goal state.

## Waived: Tests without `Verifies:` tags

| Test path | Reason | Owner | Target removal |
|-----------|--------|-------|----------------|
| `tests/unit/test_legacy.py::test_old_thing` | <reason> | <name / role> | YYYY-MM-DD |

## Waived: Tests verifying unknown REQs

| Test path | Reason | Owner | Target removal |
|-----------|--------|-------|----------------|
| `tests/unit/test_traceability_tool.py` | <reason — typically: "fixture payloads embed sample REQ-IDs that this project does not define"> | <name / role> | YYYY-MM-DD |

## Waived: Design references that don't resolve

| Reference | Reason | Owner | Target removal |
|-----------|--------|-------|----------------|
| `docs/design/lld/DES-CSCI-XX-LLD-<TOPIC>.md#section-name` | <reason — typically: "doc is being rewritten under task NN"> | <name / role> | YYYY-MM-DD |

## Waived: Other RTM violations

| Type | Identifier | Reason | Owner | Target removal |
|------|-----------|--------|-------|----------------|
| <e.g., "Missing CSCI parent doc"> | <e.g., "REQ-CSCI-99-001"> | <reason> | <name / role> | YYYY-MM-DD |

---

## Maintenance

- A waiver with a `Target removal` date in the past is a CI warning (not a failure). It signals that the gap has aged past its planned-fix window.
- The Tech-Lead reviews this file monthly. Waivers older than 90 days past their target are escalated.
- When the host project has zero entries in every table above, this file is "clean" and `python aidlc/cli check --gate validation` is operating in strict mode (no orphans permitted at all).

## Change history

| Version | Date | Author | Changes |
|---------|------|--------|---------|
| 1.0 | YYYY-MM-DD | <name> | Initial baseline |
