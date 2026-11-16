# DES-CSCI-NN-HLD: <Component Name> High-Level Design

**Document ID:** DES-CSCI-NN-HLD
**Version:** 1.0
**Date:** YYYY-MM-DD
**Status:** Draft | Approved | Superseded
**Owner:** <name / role>
**CSCI:** CSCI-NN — <CSCI Title>

> The HLD is the contract. It describes *what* the component is, *what* it
> guarantees, and *how* it interfaces with the rest of the system. It does
> not describe *how* the component is built internally — that's the LLD's
> job.

---

## 1. Purpose

<One paragraph. What problem does this component solve? What does it own?>

## 2. Requirements covered

| REQ-ID | Title | Coverage |
|--------|-------|----------|
| REQ-CSCI-NN-NNN | ... | Full / Partial |
| REQ-CSCI-NN-NNN | ... | Full / Partial |

> "Partial" is fine when an REQ spans multiple components. The matrix should
> add up to "Full" when joined across all HLDs.

## 3. Component context

```
                ┌──────────────┐
   upstream ───▶│ <component>  │───▶ downstream
                └──────────────┘
                       │
                       ▼
                  <data store>
```

<Replace with your real upstream / downstream / dependency picture. Mermaid
or ASCII both fine. Name every external box and put its CSCI ID in
parentheses.>

## 4. Public interface

The component exposes the following:

| Surface | Form | Stability | Owner of changes |
|---------|------|-----------|------------------|
| `POST /api/v1/...` | REST | v1 stable | this CSCI |
| `Module.function()` | Python | internal | this CSCI |
| `EventBus("topic.x")` | message | versioned | this CSCI |

> If the surface is "internal", document why callers across CSCI boundaries
> are NOT permitted (e.g., "shared SQLAlchemy session — must remain process-local").

## 5. Internal structure

```
<component>/
├── service.py         # public API surface
├── domain.py          # pure dataclasses
├── repository.py      # storage adapter
└── ...
```

> Names are illustrative. The detailed module breakdown lives in the LLD.
> Mention only the boxes that have cross-component significance here.

## 6. Data ownership

| Entity | Storage | Schema owner | Access pattern |
|--------|---------|--------------|----------------|
| `<entity>` | `<table>` | this CSCI | Read+Write |
| `<other>` | `<table>` | other CSCI | Read-only via API |

> Cross-CSCI table writes are forbidden. Document any read-only joins
> explicitly.

## 7. Non-functional properties

| Property | Target | How verified |
|----------|--------|--------------|
| Availability | <e.g., 99.9% / best-effort> | <prod monitoring / SLO> |
| Latency p95 | <e.g., < 200ms> | <load test, dashboard> |
| Throughput | <e.g., 500 rps sustained> | <load test> |
| Recovery | <RTO/RPO> | <DR runbook> |
| Security | <auth model, data classification> | <threat model link> |

## 8. Failure modes

| Mode | Trigger | Detection | Mitigation |
|------|---------|-----------|------------|
| <upstream timeout> | <network> | <metric / alert> | <retry / circuit-break / fail-open> |
| ... | ... | ... | ... |

## 9. Open questions

> Use this section to surface unresolved design questions. Each one becomes
> either an ADR or a follow-up REQ. Do not delete this section after the HLD
> ships — leave the resolved questions with their answers.

| # | Question | Resolution |
|---|----------|-----------|
| 1 | ... | ... |

## 10. Change history

| Version | Date | Author | Changes |
|---------|------|--------|---------|
| 1.0 | YYYY-MM-DD | <name> | Initial draft |
