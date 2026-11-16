# Runbook: <Operation Name>

**Document ID:** RUN-<NN>
**Version:** 1.0
**Last Updated:** YYYY-MM-DD
**Owner:** <team / role>
**Severity:** Routine | High | Critical

> Runbooks describe how a *human operator* performs a procedure under
> specific conditions. They are the artifact the on-call engineer reads
> at 3am. Optimise for legibility under stress: short sentences,
> copy-pasteable commands, every assumption stated explicitly.

---

## When to use this runbook

<One paragraph. Describe the trigger condition: an alert firing, a deployment
event, a periodic maintenance window. If the answer is "always" the doc is
probably documentation, not a runbook — split it.>

## Pre-conditions

Confirm before starting:

- [ ] You have <permission level> to run the procedure
- [ ] No active incident in <relevant subsystem>
- [ ] <other gating condition>

## Inputs

| Input | Source | Example |
|-------|--------|---------|
| `RELEASE_TAG` | git tag from CI | `v1.42.0` |
| `BACKUP_FILE` | most recent in `backups/` | `2026-04-25-1830.dump` |

## Procedure

### Step 1 — <action>

```bash
<exact command, no placeholders without context>
```

Expected output:

```
<copy-paste of expected output, with markers for things that vary>
```

If the output differs:
- <specific recovery action>

### Step 2 — <action>

...

### Step N — Verification

Confirm the operation succeeded:

```bash
<verification command>
```

Expected: `<observable outcome>`.

## Rollback

If the procedure fails partway through, recover with:

```bash
<rollback command(s)>
```

Document the *exact* state the rollback returns the system to. If full
rollback is impossible (e.g., partial schema migration), describe the
manual recovery path.

## Common failure modes

| Symptom | Likely cause | Action |
|---------|--------------|--------|
| <error message> | <cause> | <fix> |
| Timeout after N seconds | <cause> | <fix> |

## Escalation

Escalate to <person / channel> if:

- <condition 1>
- <condition 2>

Include in the escalation message:

- The runbook ID and step where you got stuck
- The exact command output
- Any deviation from the expected pre-conditions

## Related artifacts

- [Related ADR](../architecture/ADR-NNN-...)
- [Migration script](../../backend/alembic/versions/NNNN_...)
- [Monitoring dashboard](<URL>)

## Change history

| Version | Date | Author | Changes |
|---------|------|--------|---------|
| 1.0 | YYYY-MM-DD | <name> | Initial draft |
