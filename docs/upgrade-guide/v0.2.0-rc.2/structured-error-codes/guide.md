---
kind: upgrade-guide
description: "Terminal, attachment, sandbox, subprocess, and file-tool failures now carry HarnessError codes, and new LlmError accepts only built-in failure codes."
---

# Structured error codes

## Change

More failures are `HarnessError` subclasses from `@cortex/error`, so tool results record `error: { name, code }` and failed turns record the code instead of `UNKNOWN`.

- `TerminalBackendCleanupError` from `@cortex/terminal` extends `TerminalError` instead of `AggregateError`: it is a `HarnessError` with code `CLEANUP_FAILED`. The constructor, `name`, `spawnError`, `cleanupError`, and the ordered `errors` list are unchanged; `errors` is typed `readonly unknown[]`, and `cause` is an `AggregateError` of the same two failures. `error instanceof AggregateError` is now `false`.
- `AttachmentError` from `@cortex/attachment` extends `HarnessError`; its name and every `ATTACHMENT_*` and image admission code are unchanged. An adapter that cannot read an image attachment now fails the turn with that code (such as `ATTACHMENT_NOT_FOUND` or `IMAGE_TOO_LARGE`) instead of `UNKNOWN`, and a tool that lets an `AttachmentError` escape records it on its `tool/result`.
- New error classes and codes: `SandboxEscalationError`, `SandboxPreparationError` (`SANDBOX_PREPARATION_FAILED`, `SANDBOX_INVALID_TEMP_ROOT`), `SubprocessError`, `WorkingDirectoryError`, `ShellEnvError`, `ImageInputError` (for example `IMAGE_UNSUPPORTED_MODEL`), LSP failure codes, `JobError` codes such as `JOB_OWNER_REGISTRY_UNAVAILABLE`, and `FS_ALREADY_EXISTS` for a create-only file command that finds an existing target. Tool argument problems raise `ToolArgsError`, and a tool that needs a missing Agent context raises `ToolContextUnavailableError`.
- In `@cortex/llm`, the `LlmError` constructor's `code` is now `BuiltinLlmFailureCode`: a key of `LLM_FAILURE_CODES` or `HTTP_<status>`. Runtime behavior and `LlmFailure.code` are unchanged, but an out-of-tree adapter or test double that constructs `LlmError` with any other code no longer compiles.

Guards are unchanged: a temp root inside the workspace is still refused before any ACL change, and containment checks still throw.

## Migration

1. Replace `error instanceof AggregateError` checks meant for terminal cleanup with `error instanceof TerminalBackendCleanupError`, or check `error.code === 'CLEANUP_FAILED'` on a `TerminalError`. Narrow each `unknown` element of `errors` before use, or read `spawnError` and `cleanupError`.
2. If analytics or retry rules treat `UNKNOWN` model failures as a catch-all, add the attachment codes; identify these failures with `isAttachmentError`.
3. Where code catches `HarnessError` before a specific subclass, move the specific check first when the two need different handling.
4. Readers that compare old and new Session logs should treat `UNKNOWN` and the new codes as the same failure class; earlier logs are not rewritten.
5. Replace each `new LlmError(message, code, options)` whose `code` is not built-in with `LlmError.fromFailure({ message, code, ...facts }, { cause })`, where `facts` holds any `status`, `providerRetryAfterMs`, `requestId`, or `offloadImages`. Re-raise a stream failure with `LlmError.fromFailure(finish.failure)`.
6. Re-record snapshots whose `tool/result` rows now gain an `error` object, then typecheck consuming projects.
