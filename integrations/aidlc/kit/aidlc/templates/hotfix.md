# Hotfix NN: <Short Description of the Production Issue>

## Type
Hotfix

## Severity
P0 (Production down) | P1 (Production degraded) | P2 (Customer-visible bug, workaround exists)

## Detected
**When:** YYYY-MM-DD HH:MM UTC
**By:** <alert / customer report / self-discovery>
**Source:** <Sentry link / Datadog incident / support ticket / etc.>

## Status
pending | in_progress | review | complete (commit <sha>, YYYY-MM-DD)

---

> A hotfix is a task that bypasses Phase 2 (Design) under a time pressure
> waiver. It still requires a REQ-ID (or `## Requirements Waiver:`), still
> requires tests, and still passes through Phases 5-8 (Validation,
> Integration, Deploy, Audit). The shortcut is *only* the design phase.
> Hotfix tasks live in `aidlc/tasks/` like every other task (the gates look
> nowhere else) until they merge, then move to
> `aidlc/tasks/done/` like any other task.

---

## Symptom

<What is the user-observable failure? Copy-paste the error, the screenshot
caption, the customer message. Be precise — not "checkout broken" but
"POST /api/v1/orders returns 500 with `KeyError: 'shipping_zip'` for
addresses missing a ZIP".>

## Impact

| Dimension | Value |
|-----------|-------|
| Affected users | <count or "all" or "<segment>"> |
| Business effect | <revenue blocked / SLA breach / compliance flag / inconvenience> |
| Started at | YYYY-MM-DD HH:MM UTC |
| Mitigation in place? | <feature flag flipped, traffic re-routed, etc., or "none"> |

## Root Cause

<Why is this happening? Trace through the code path that produces the
failure. If you don't know the root cause yet, write what you've ruled out
and what you suspect — the section gets updated as the investigation
progresses.>

## Fix Strategy

<The minimum change that returns the system to a known-good state. Resist
the urge to refactor. Ship the smallest diff that resolves the symptom;
schedule the cleanup as a normal-priority task.>

```diff
- old code
+ new code
```

## Reproduction

```bash
<exact command(s) that reproduce the failure on a dev machine>
```

Expected (current, broken): `<observed output>`
Expected (after fix): `<intended output>`

## Verification

```bash
<commands that prove the fix works locally>
```

- [ ] Reproduction case now returns the intended output
- [ ] Unit/integration test covering this case added under `tests/...`
- [ ] No regression in the surrounding test suite

## Rollback

<If the fix turns out to introduce a worse problem, what's the rollback?>

```bash
git revert <fix-sha>
```

Confirm rollback restores the previous behaviour using the reproduction
steps above.

## Requirements & Design

### Requirements

- REQ-CSCI-NN-NNN — <existing REQ this hotfix protects>

OR if no REQ covers the symptom yet:

```markdown
## Requirements Waiver:
**Justification:** Active production incident; new REQ to be authored within 48h post-merge.
**Approver:** <tech-lead name>
**Date:** YYYY-MM-DD
```

### Design

```markdown
## Design Waiver:
**Justification:** Hotfix scope is one function; design captured in the
`Fix Strategy` section above. Follow-up LLD update tracked under task NN.
**Approver:** <tech-lead name>
**Date:** YYYY-MM-DD
```

## Files to Modify

| File | Change |
|------|--------|
| `path/to/file.py` | ... |

## Tests to Add

- [ ] `tests/unit/test_<module>.py::test_<reproduces_the_bug>` — verifies the bug, fails before the fix, passes after

## Post-incident follow-ups

> The hotfix closes the immediate gap. These follow-ups land under normal
> tasks and are mandatory — they are NOT optional cleanup.

- [ ] Author (or update) REQ covering the failure mode
- [ ] Update LLD section that explains the fixed behaviour
- [ ] Postmortem entry under `docs/operations/postmortems/YYYY-MM-DD-<slug>.md`
- [ ] Add monitoring / alert that would have caught this earlier
