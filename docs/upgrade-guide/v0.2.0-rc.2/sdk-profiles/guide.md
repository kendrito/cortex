---
kind: upgrade-guide
description: "The sdk profile adds native desktop tools and model context, and sdk-minimal stops model and tool dispatch when a Session checkpoint cannot complete."
---

# SDK profile changes

## Change

The `sdk` profile now mounts `present`, `ask_user_question`, the schedule tools, file-reference guidance, and time context. It does not start a Web server, and native tool execution remains the default. Schedule delivery resolves the original Session through `schedule/resolve-agent`. `sdk-minimal` keeps its own roster.

The `sdk-minimal` profile enables `session-checkpoint-policy`. It waits for Session history to flush before model requests, top-level tool execution, and agent steps. Previously these could proceed while JSONL writes were buffered, and persistence errors could stay background warnings. A checkpoint failure now stops the dependent operation. First-use file-lock initialization runs before the first model request, and checkpoint writes add to request latency. The Session format does not change, and forced termination can still lose a final unflushed response.

SDK hosts can also answer approvals: with `approvalRequests: true` and a client `onRequest` handler, approval requests reach the client, and a missing handler fails approvals closed.

## Migration

1. Keep selecting `sdk`. Provide `onUserQuestion` to answer built-in questions over the native protocol, or keep an in-process `user-questions/request` answerer; without one, the tool reports `NO_PROVIDER`.
2. Working directory and model still come from SDK initialization.
3. Custom compositions that need the previous model-visible roster can disable the `present`, `tool-ask-user`, `schedule`, `file-reference-local`, `deliverable-file-references`, and `time-context` rows. Review pinned prompts and tool schemas before upgrading.
4. For `sdk-minimal`, keep `CORTEX_HOME` writable and let request deadlines cover storage initialization and checkpoint writes. Keep the enabled `session-checkpoint-policy` default alongside `sessions`.
5. Run a short SDK turn, close normally, and resume the Session with the same home and Session id to verify restoration. Investigate checkpoint failures before retrying model or tool work.

See the [SDK client reference](../../../../packages/sdk/client/README.md).
