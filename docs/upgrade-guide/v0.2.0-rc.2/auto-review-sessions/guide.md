---
kind: upgrade-guide
description: "Auto review Sessions keep their preset across shutdown, require the integration when reopened, and recognize user-sourced instructions from every input transport."
---

# Auto review Sessions

## Change

Application shutdown previously could change a live Auto review Session to Full access, depending on disposal order. Shutdown now preserves Auto and its approval policy. Removing the Auto review plugin from a running application still changes its live Auto Sessions to Full access. A saved Auto Session requires the Auto review integration before it can reopen; this also applies when a headless invocation requests another permission preset, because restore validates the saved selection before applying the new flag. Existing policy records are not rewritten.

Experimental Auto review now recognizes text with `source.kind: 'user'` as task instructions without a browser `rpcId`. This covers headless, SDK, ACP, custom producers that submit as the user, and existing user-sourced history. An explicit instruction can authorize a medium-risk action within its stated scope. A child's own creation prompt and direct-parent messages keep their subordinate role; inherited and unverified creation prompts remain facts. Machine-authored messages never use the `user` source kind.

## Migration

1. Keep the Auto review integration enabled in the profile that reopens the Session. If you loaded it through a one-off `--patch` overlay, pass that overlay again on resume.
2. To change a saved Auto Session to another preset, first reopen it with the integration present, then select the new preset. Headless callers can pass `--session-id <id> --permission-mode <preset>` with the same Auto overlay.
3. Check custom calls that create user messages. Use the user source only for input submitted as the user's task, and give injected or background content its own `MessageSourceMap` entry.
4. Before resuming Auto, review existing user-sourced instructions that could authorize medium-risk actions, and replace an obsolete scope explicitly in the next task.
5. Close and reopen a Session with the integration present and verify that its preset remains Auto.

See [headless supervision](../../../../packages/experimental/auto-review/README.md#headless-supervision).
