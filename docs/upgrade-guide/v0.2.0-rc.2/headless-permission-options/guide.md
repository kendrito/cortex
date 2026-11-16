---
kind: upgrade-guide
description: "Headless runs accept permission, approval, and extra-directory options; compositions that disable the command-line provider must supply their sandbox policy directly."
---

# Headless permission options

## Change

`cortex --profile headless` accepts `--permission-mode <preset>`, `--approval-policy ask|never`, and repeatable `--add-dir <path>`. The preset is applied before the task runs, including on resume, and overrides runner configuration and the Session's saved selection; omission keeps normal defaults and saved policy. `--approval-policy` applies after preset selection, and `never` rejects calls that need human approval. `--add-dir` grants an additional physical absolute directory under `workspace-write` for this invocation only; on Windows the grants apply to the harness `write` and `edit` tools only, while subprocesses keep workspace and private-temp access. The process fallback mode still comes from `CORTEX_PERMISSION_MODE` (default `workspace-write`).

With `--json`, the terminal `final` event carries `sessionId` and the durable turn `reason` (or `null`), and `tool_result.error` keeps the structured `{ name, code, reason? }` fields.

The headless bundle reads `--add-dir` through `headlessStartup` before activating `sandbox-policy`. An overlay that disables `headless-startup` must also remove that dependency from `sandbox-policy`; otherwise the policy and the tools that depend on it stay pending. Ordinary headless invocations need no configuration change.

## Migration

1. In an overlay that disables `headless-startup`, supply the policy directly and keep any existing policy settings:

   ```yaml
   - id: sandbox-policy
     inject: []
     config:
       mode: !!js process.env.CORTEX_PERMISSION_MODE ?? 'workspace-write'
       workspaceRoot: !!js process.cwd()
   ```

2. If the overlay keeps command-line startup but replaces `headless-runner` or `sandbox-policy`, keep their `headlessStartup` bindings from the [headless bundle](../../../../packages/bundle/headless/cordis.patch.yml).
3. Supervisors that resume a task repeat `--permission-mode`, `--approval-policy`, and every `--add-dir` grant; they are not saved with the Session.
4. Treat a run as complete only when the process exits 0 and `final.reason.kind` is `completed`.
5. Launch a small task through the custom profile and verify that its tools activate. If startup remains enabled, pass `--add-dir` and check that a write to that directory succeeds.

See the [headless package reference](../../../../packages/bundle/headless/README.md#use-this-package).
