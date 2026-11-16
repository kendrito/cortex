---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-15-assistant-attempt-facts

English | [中文](2026-11-15-assistant-attempt-facts.zh.md)

## Summary

Adds optional per-attempt facts to the assistant attempt event: the one-based attempt number within the step, the reason the attempt committed no message, the elapsed time of the step's model part, and the step's running token usage and streamed character count.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-11-15-assistant-attempt-facts
baseline: false
changes:
  - root: "event:assistant/attempt"
    previous: "2026-09-16-session-format-v4"
    after: "0bdc8f439ad43c0d5b32f7b75dd8e647963200b6d9a0c93701e60cb60da5e05d"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

All five properties are optional additions to the event body, written by the agent loop when it settles an attempt that committed no surface message (provider failure, stream fault, cancellation without visible text, or a step limit). Logs written before this change carry none of them and remain valid unchanged. No validator, migration, replay path or model-history derivation reads the new properties, so older readers ignore them without any change to replay and updated readers treat their absence as no recorded fact. The `stepUsage` value reuses the existing token usage type. The event discriminator, the required properties and the Session format version are unchanged, so the root is a same-version change.

<a id="verification"></a>
## Verification

The agent-loop step budget suite asserts the recorded attempt number, reason, elapsed time, usage and character totals on settled attempts, and the session and agent-loop suites replay attempt events without these properties. The persistence change check reported only optional property additions on this root before the record and accepts the root's recorded digest after it.

<a id="dev-note"></a>
## Dev Note

None.
