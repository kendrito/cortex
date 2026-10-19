---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-10-18-workflow-phases-planned

English | [中文](2026-10-18-workflow-phases-planned.zh.md)

## Summary

Records the declared workflow phase plan as a new durable tool-workflow Session event.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-10-18-workflow-phases-planned
baseline: false
changes:
  - root: "event:tool-workflow/phases-planned"
    previous: null
    after: "989804e1cce0b1a123b06a54d5e7168cf980ff829006327c6b33cba9aebd9e2e"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

New records use tool-workflow/phases-planned, written after tool-workflow/run-start and before any member start when meta.phases declares titles. Older readers refuse a log containing this required event type because it is not marked ignorable; the consuming tool, its invariant, and the workflowRuns projection are updated together. A run without meta.phases writes exactly the previous event types, and no existing record changes shape.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/workflow/tool-workflow/tests/projection.spec.ts packages/workflow/tool-workflow/tests/invariant.spec.ts: 42 tests passed before recording.

<a id="dev-note"></a>
## Dev Note

None.
