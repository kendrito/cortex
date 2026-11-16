# ADR-NNN: <Short Title of the Decision>

**Status:** Proposed | Accepted | Deprecated | Superseded by [ADR-MMM](ADR-MMM-...)
**Date:** YYYY-MM-DD
**Deciders:** <names / roles>
**Consulted:** <names / roles> *(optional)*
**Informed:** <names / roles> *(optional)*

> Architecture Decision Record. Captures a single irreversible (or expensive
> to reverse) technical decision and the reasoning behind it. Follows
> Michael Nygard's format. Once Accepted, the body of an ADR is
> append-only — to change the decision, write a new ADR that supersedes
> this one.

---

## Context

<What is the issue we're seeing that motivates this decision? What forces
are at play (technical, organisational, regulatory)? What constraints are
non-negotiable?>

<2 to 6 paragraphs. State the situation as it stands today, without yet
proposing a solution. A reader should finish this section feeling the same
pressure the deciders felt.>

## Decision

<We will <do X> because <Y>.>

<One short paragraph stating the decision in active voice. Include the
specific choice (framework name, protocol, data format) — vagueness here
defeats the purpose of an ADR.>

## Consequences

### Positive

- <What gets easier or better as a result of this decision>
- ...

### Negative

- <What gets harder or worse>
- <What we are now committed to>
- ...

### Neutral

- <Things that simply change without being clearly better or worse>

## Alternatives considered

### Option A — <name>

**Pros:**
- ...

**Cons:**
- ...

**Rejected because:** <one sentence>

### Option B — <name>

**Pros:**
- ...

**Cons:**
- ...

**Rejected because:** <one sentence>

> Always include at least two alternatives, even if one is "do nothing".
> An ADR with no alternatives is suspicious — it suggests the decision
> wasn't a decision, just an assumption.

## Implementation notes

<Optional. Concrete starting points, migration steps, feature-flag plans,
rollout phases. Keep this short — the LLD owns the implementation details.>

- ...

## Compliance / risk

<Does this decision affect security posture, regulatory compliance, data
residency, license terms? If yes, document explicitly.>

- ...

## References

- [Related HLD](../design/hld/DES-CSCI-NN-HLD.md)
- [Related REQ](../requirements/CSCI-NN-<NAME>.md#req-csci-nn-nnn-...)
- <External link to RFC, vendor doc, blog post that informed the decision>

## History

| Date | Author | Change |
|------|--------|--------|
| YYYY-MM-DD | <name> | Initial proposal |
| YYYY-MM-DD | <name> | Accepted |
