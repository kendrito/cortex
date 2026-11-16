---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-13-skill-catalog-incomplete

English | [中文](2026-11-13-skill-catalog-incomplete.zh.md)

## Summary

Adds an optional incomplete flag to the skill-catalog attribution that Sessions record for catalog messages, so a catalog built from partially failed skill discovery can be told apart from a confirmed complete one.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-11-13-skill-catalog-incomplete
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-10-10-cortex-local-capabilities"
    after: "64d75db203162c618c822c027605b9a757565ccbdc363335f3ba3ba8d1847fa3"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-10-10-cortex-local-capabilities"
    after: "b0240d94c0607be7d00530bcbd629e93074b1caec5450f717bcfe0e33fe01e8f"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-10-10-cortex-local-capabilities"
    after: "061cbff26ea521fb1caaaa3e0c57247b779d8c32e46f588d8c1cfbc6ac1d8e37"
    decision: same-version
  - root: "event:testy/model-request"
    previous: "2026-10-10-cortex-local-capabilities"
    after: "fdc65375b2973c6b9d3c216562ddb8771bf8265f32a3b4dfd3ecabe410f0adc7"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-10-10-cortex-local-capabilities"
    after: "4f7042b713eeebb161b8e403a575921407c0dbc97ddf1b70c62a07aac6f49b9f"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

The change is an optional property added to the skill-catalog source on the user and developer message slots, so it is a same-version change. Old logs never carry the property and replay unchanged: an absent flag means the catalog was complete. An older reader ignores the unknown optional property on a newer log and renders the catalog message as before. No event is removed, renamed, retyped or made required.

<a id="verification"></a>
## Verification

Run the persistence catalog generator and the persistence change check after this record: every affected root matches the recorded digest. The skill-filesystem, skill and tool-skill package suites cover a catalog with an unreadable skill root (the flag is set) and a fully readable one (the flag is absent).

<a id="dev-note"></a>
## Dev Note

None.
