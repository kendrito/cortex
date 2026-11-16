# Waiver Blocks

Reference card for the three waiver formats permitted in task files. Waivers are explicit escape hatches: they bypass a normally-required artifact at a specific gate. Every waiver MUST include a justification, an approver, and a date. The kit's task-schema verifier validates the shape of each waiver block on every `aidlc check`; host projects that want a recurring rate report can layer a `scripts/audit_waivers.py` (or equivalent) on top — that script is host-project optional automation, not bundled with AIDLC.

Copy the relevant block into the matching section of your task file (`aidlc/tasks/task-NN-<slug>.md`).

---

## `## Requirements Waiver:`

Use when a change has no behavioural impact and therefore does not need a REQ-ID. Typical cases: docs-only PRs, comment-only edits, build/CI tweaks that don't touch shipped code.

```markdown
## Requirements Waiver:

**Justification:** This change touches only the `README.md` install instructions; no shipped code or configuration is modified, so no REQ governs it.
**Approver:** <name / role>
**Date:** YYYY-MM-DD
**Scope:** Limited to <files / paths>. Any expansion of scope invalidates this waiver.
```

**Permitted for:** Trivial scope only. Standard or architectural scope changes always require a REQ-ID.

---

## `## Design Waiver:`

Use when scope is "trivial" per the ceremony matrix and an HLD/LLD update is therefore not warranted.

```markdown
## Design Waiver:

**Justification:** Single-line change to the SQL query in `repository.py`. The existing LLD section "Snapshot Upsert" already covers the design; the change is a typo fix in the WHERE clause.
**Approver:** <name / role>
**Date:** YYYY-MM-DD
**Existing design reference:** `docs/design/lld/DES-CSCI-NN-LLD-<TOPIC>.md#snapshot-upsert`
```

**Permitted for:** Trivial scope only. Standard scope requires at minimum an LLD update or a design reference; architectural scope cannot be design-waived.

---

## `## Test Waiver:`

Use when scope has no behavioural change and is verified by existing tests. Typical cases: pure refactor that preserves identical observable behaviour, dependency upgrade that's covered by smoke tests, formatting-only edits.

```markdown
## Test Waiver:

**Justification:** This task extracts a helper function from `service.py` into a new module. Behaviour is byte-identical; existing tests (`tests/unit/test_service.py`) exercise every code path. No new tests are needed.
**Approver:** <name / role>
**Date:** YYYY-MM-DD
**Coverage evidence:** `pytest --cov=app.services.module` reports 100% line + branch coverage on the moved code.
```

**Permitted for:** Refactor / cleanup tasks where existing test coverage is verifiably complete. Never permitted for new features or bug fixes.

---

## Auditing waivers

Waivers are not a problem in themselves — they are a *signal*. Patterns that warrant attention:

- A single contributor produces > 30% waivered tasks → coaching opportunity, the work may be misclassified.
- A single team produces > 20% Test Waivers → the testing strategy may have a gap.
- A single REQ has Requirements Waivers attached to multiple downstream tasks → the REQ is likely too narrow; expand it.

Detection of those patterns is host-project optional automation: the kit does not bundle an audit script. A typical implementation walks `aidlc/tasks/done/` for waiver blocks and tallies per contributor / per period, e.g. via `python scripts/audit_waivers.py --period 30d` writing to `docs/reports/waiver-audit-YYYY-MM-DD.md`. Wire it into your project's CI or schedule when you want recurring visibility.
