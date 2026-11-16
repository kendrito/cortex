---
kind: upgrade-guide
description: "Session model choices are fixed at step preparation through agent.model, and agent/request can no longer change provider, model, or reasoning effort."
---

# Session model selection applies at the next step

## Change

`AgentLoop` owns the durable `modelSelection` projection and exposes an `AgentModel` on each Agent's `model` property: `current()` reads the next step's choice and `select(selection)` records a complete one. The Session controller no longer registers the projection. Resume restores recorded choices, including unused ones, before falling back to `AgentOptions`; configured resumes, headless adoption, and SDK resume record their deployment route, and an omitted effort keeps a saved explicit effort only for the same route.

Each step captures its selection before prompt assembly and keeps it across retries. `agent/pre-step` carries it as `modelSelection`, and `AssembleContext.modelSelection` carries the same value. ACP model and reasoning changes take effect at the next model step, including a tool continuation in the current turn.

`agent/request` is deprecated. Existing listeners still run on each main-loop request attempt and may adjust other controls, but a listener that proposes another provider, model, or reasoning effort now throws ("agent/request proposed ... after step preparation fixed ...") and fails the step. `installModelSelection(agentCtx)` installs only the switch-notice listener; its selection argument and `ModelSelectionRef` are removed. `ModelSelection` and `ModelSelectionProjection` come from `@cortex/agent/types`.

## Migration

1. In custom compositions, mount `@cortex/session-projection` with `@cortex/agent-loop`; no separate model-selection service is needed.
2. Replace selection hooks and `agent/request` route rewrites with `agent.model.select({ provider, model, reasoningEffort })` before step preparation. For a new Agent, pass the route in `agentOptions` or select it in setup.
3. Read the fixed route from the `agent/pre-step` payload's `modelSelection` or from `AssembleContext.modelSelection`, not from a request header.
4. Set the output cap through `AgentOptions.maxTokens`. Keep an existing `agent/request` listener only for other request controls.
5. To override a saved route during programmatic resume, call `agent.model.select(selection)` in the Agent setup callback; `agentOptions` alone only supplies a fallback.
6. Direct `SessionReferenceResolver.prepare()` callers pass the route as the fourth argument, before the optional signal.
7. Keep `installModelSelection(agentCtx)` in Agent setup for switch notices and remove its old selection argument.
8. Verify that a mid-turn change is recorded as `model/selection`, the next step uses it, and resume keeps an unused choice.
