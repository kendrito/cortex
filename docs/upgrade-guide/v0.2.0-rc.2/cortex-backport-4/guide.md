---
kind: upgrade-guide
description: "Cortex 0.2.0-rc.2.cortex.4 selectively backports newer upstream fixes; this page lists the plugin-facing changes and links each topic guide."
---

# Cortex backport 4 changes

## Change

Cortex `0.2.0-rc.2.cortex.4` takes selected units from upstream `origin/master` at `e8f7b93a34`, 166 commits after `dsh-v0.2.2-rc.2`, from upstream history that Cortex had not yet imported. [upstream.json](../../../../upstream.json) keeps the `0.2.0-rc.2` baseline; this is a partial backport. Topic guides cover the larger changes:

- [Projection handles](../session-projection-handles/guide.md): awaited `register()`, deprecated keyed `stateOf`, control frames with `changes[]`.
- [Store-owned Session writes](../session-store-writes/guide.md) and forks as independent Sessions.
- [Session model selection](../session-model-selection/guide.md): `agent.model`, step-fixed routes, deprecated `agent/request`.
- [Model-switch compaction](../model-switch-compaction/guide.md) and `headroomTokens` for small windows.
- [Approval requires the Projection registry](../approval-projection-dependency/guide.md).
- [Runtime-context reminders](../runtime-context-reminders/guide.md).
- [Headless permission options](../headless-permission-options/guide.md) and [Auto review Sessions](../auto-review-sessions/guide.md).
- [MCP server manager](../mcp-server-manager/guide.md).
- [Structured error codes](../structured-error-codes/guide.md), including built-in `LlmError` codes, and [caller-cancelled `run_code`](../ptc-caller-cancellation/guide.md).
- [Declared LLM request purposes](../llm-request-purposes/guide.md).
- [Image reads by complete reference](../attachment-read-reference/guide.md).
- [Generated worktree names](../generated-worktree-names/guide.md).
- The opt-in [apply_patch tool](../apply-patch-tool/guide.md) and [subagent model options](../subagent-model-options/guide.md).
- [pi-ai 1.3.0](../pi-ai-1-3/guide.md) and [SDK profiles](../sdk-profiles/guide.md).

Smaller changes:

- The wrapper that `ctx.throttle` and `ctx.debounce` return, still disposable, now declares a `void` return type; it already returned `undefined`. A disposed throttle wrapper no longer runs a leading call.
- Retry policies need at least one retryable code and delays above zero. Cortex already refused an empty code list and non-positive delays when it resolved a policy, so no previously working configuration fails. Settings → Models edits these rules and blocks invalid values.
- Agent instructions cap the user-global and project chains separately; a message that holds both chains can reach twice `maxBytes`.
- File tools expand a path that is `~` or starts with `~/` to the host user's home directory.
- The pi-ai adapter's `maxRequestImages` (default 50) bounds retained request images. A request above it fails with `IMAGE_OFFLOAD_REQUIRED`, and image offload then replaces the oldest images, `imageOffloadCountQuantum` at a time.
- Ordinary context injections appear in chat as collapsed "Injected context" rows.
- Without Node module internals, the Loader resolves a config's bare specifiers from its package scope and writes a self-ignoring `.cordis/` helper (`resolve.mjs`) there. Cortex keeps its own copies of built-in `@cortex/*` packages when that lookup fails.
- One model step is bounded: `modelStepTimeoutMs` (default `600000`) fails the turn with `MODEL_STEP_TIMEOUT`, and `maxStepAttempts` (default `8`) ends it with the last failure; `0` turns each off. `assistant/attempt` gains optional facts.

## Migration

1. Back up `$CORTEX_HOME` and Session files, install the locked dependencies, and build the host before the client.
2. Follow each topic guide that applies to your plugins or profiles.
3. Stop using the value returned by calling a throttle or debounce wrapper, and stop assigning the wrapper to the callback's type.
4. A workspace folder literally named `~` must be addressed as `./~/` in file tools.
5. Raise `maxRequestImages` only on routes whose provider accepts more images.
6. Raise `modelStepTimeoutMs` for routes with very long single responses.
7. Start the profile and run one short task to confirm activation.
