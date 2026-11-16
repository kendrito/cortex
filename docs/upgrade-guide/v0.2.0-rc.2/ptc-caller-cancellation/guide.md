---
kind: upgrade-guide
description: "A caller-cancelled run_code result records AbortError with code ABORTED instead of CODE_RUN_FAILED."
---

# Caller-cancelled run_code uses the standard tool abort code

## Change

When the caller cancels a running `run_code` call and the runtime reports an abort, its `tool/result` error changes from `CodeRunFailedError` / `CODE_RUN_FAILED` to `AbortError` / `ABORTED`. The result content is `Error: tool call aborted`; it no longer carries the runtime diagnostic, captured output, or sandbox summary. SDK clients and Session consumers that classify these results are affected.

The Agent still records the specific cancellation cause in `turn/end`, including a hook's `reason`. Timeouts, cleanup failures, an exhausted tool-call allowance, and runtime-local aborts without caller cancellation keep `CODE_RUN_FAILED`. Cancellation still waits for cleanup and does not roll back completed tool effects.

## Migration

1. In consumers of new `tool/result` events, classify caller cancellation by `data.error.code === 'ABORTED'`. Read the Agent cancellation cause from the matching `turn/end` event's `data.reason.reason` when `data.reason.kind === 'aborted'`.
2. Keep accepting `CODE_RUN_FAILED` when reading earlier PTC cancellation results. Existing Session logs are not rewritten.
3. Cancel a running `run_code` call and confirm that its result has code `ABORTED`, followed by a `turn/end` event that carries the original cancellation cause. Confirm that ordinary runtime failures still report `CODE_RUN_FAILED`.
