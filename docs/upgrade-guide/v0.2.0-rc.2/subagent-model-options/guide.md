---
kind: upgrade-guide
description: "Subagent tools replace modelSelectionSettings with modelSelection and modelDiscovery, and the Host records the selection policy at Agent creation."
---

# Subagent model selection and discovery options

## Change

`@cortex/tool-subagent` replaces `modelSelectionSettings` with two options that both default to `false`:

- `modelSelection` exposes the optional child `provider`, `model`, and `reasoning_effort` fields. It requires a provider with `agentOptions` support. `reasoning_effort` requires `provider` and `model` in the same call.
- `modelDiscovery` registers the shared `list_subagent_models` tool for the instance's tool scope. It does not enable selection. A second discovery owner in one scope fails registration, and discovery is removed when its owning instance unloads, even if other instances remain. Discovery calls fail if `llm` is unavailable.

Before, `modelSelectionSettings: true` sampled the Host preference, exposed the route fields, and registered `list_subagent_models` in one step. A configuration that still sets it gets neither selection nor discovery.

The Host `@cortex/tool-subagent/model-selection-settings` service now requires `sessions` and `sessionProjections`. It records the policy during Agent creation, independently of tool installation, so Sessions created before delegation tools are mounted are covered. Child Sessions inherit the policy, restored Sessions keep it, and later setting edits affect only new Sessions.

Without a recorded policy, discovery and explicit selection permit only the parent Agent's current route. Before, selection was disabled in that case.

Enabling the Host setting with an empty allowed-model list is rejected when the next top-level Session is created, even without delegation tools.

Shipped Web and Desktop presets enable both options on the `spawn` tool and leave the `fork` tool's route fields off. `@cortex/tool-subagent-control/list-agents` is unchanged.

`apply(ctx, config)` no longer takes a Session argument.

## Migration

1. In custom `cordis.yml`, patches, or direct plugin configuration, rename `modelSelectionSettings: true` to `modelSelection: true`. Add `modelDiscovery: true` on one delegation instance per tool scope that needs `list_subagent_models`.
2. Mount `@cortex/tool-subagent/model-selection-settings` in the Host before creating Agents when Sessions need user-authorized alternative routes, and supply its `sessions` and `sessionProjections` services. If its setting is enabled, supply a non-empty allowed-model list.
3. Direct `apply(ctx, config, session)` callers drop the Session argument.
4. Create a fresh Session and verify that `list_subagent_models` is registered once and that a call naming only `reasoning_effort` is refused. Discovery must return the authorized routes when the preference is enabled, or only the parent route otherwise. Unload the discovery-owning instance and verify that the tool disappears.
