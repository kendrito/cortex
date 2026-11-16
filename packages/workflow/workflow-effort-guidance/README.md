---
description: "Model-facing workflow-first guidance for the synthetic workflows reasoning-effort tier: when a Session selects Max + Workflows, the model is told to run non-trivial tasks through the workflow tool."
kind: "package-reference"
---

# @cortex/workflow-effort-guidance


## Summary

`cortex-workflow-effort-guidance` adds one system-prompt section while the model selection a step's request uses names the synthetic `workflows` reasoning effort. The section makes multi-file and multi-tool-call work start with one `workflow` tool call, whose script is a disposable plan that may be rewritten and re-run whenever the work changes; only a request that one answer or one tool call settles may be answered directly. It contributes nothing for any other effort, an absent selection, a workflow tool hidden from the assembly's scope, or a delegated child Session. Configure the tool name when a deployment renames `@cortex/tool-workflow`'s tool.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount `cortex-workflow-effort-guidance` beside `@cortex/tool-workflow` in the same composition that offers reasoning efforts. It owns no service and no tool: the only contribution is the `workflow-effort:policy` prompt section, so the selected effort changes what the model reads without changing the tool catalog.

The tier id `workflows` is the adapter-owned reasoning effort the pi-ai adapter registers in the model picker and validates in `prepareCall`. Selecting `Max + Workflows` for a Session records a durable `model/selection` event; from the next prompt assembly on, the model sees the policy below. An Agent whose live default options already name `workflows` gets the policy on its first step, before anything is recorded. Selecting another effort records another selection and the section resolves to empty again.

### Config

| Field | Default | Meaning |
|---|---|---|
| `toolName` | `workflow` | Model-facing workflow tool name the guidance refers to. |

The generated [configuration catalog](../../../docs/config-catalog.md) is the exhaustive source for every accepted field.

The guidance is absent while `ctx.tools.get(toolName, scope)` has no visible definition, so a preset that hides the tool or a deployment that renames it without updating this field never tells the model to call a tool it cannot see.

### Composing

The plugin requires `ctx.systemPrompt` and `ctx.tools`. Agent steps need nothing else: each step passes the selection its request uses. For assemblies without a step selection, the API Session Controller is optional: when it is composed, its durable `modelSelection` reader supplies the effort; otherwise the latest logged `request/header` does.

-----


<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains the selection read and the prompt registration; observable behavior is covered in [Model Experience](#model-experience).

### Design concept

The plugin is a prompt-section consumer, not an Agent-loop hook: `systemPrompt.section()` text functions run once per assembly and receive the assembly's `AssembleContext`, whose `agent` and `modelSelection` fields (merge-declared by `@cortex/agent`) are the pre-assembly handles on the Session and the step's route. The section therefore reads the step's selection (else the Session's durable selection) and resolves to `''` when the tier or the tool is absent. Empty sections are dropped at render time, so a non-`workflows` step keeps its exact previous prompt.

### Selection read

The section text reads `AssembleContext.modelSelection` first. The Agent loop captures that selection before it assembles a step and keeps it across retries, so it is exactly the route the step's request uses, including an effort that comes only from the Agent's live default options before any `model/selection` event or request header exists. An omitted `reasoningEffort` there means adapter defaults, so the section resolves to empty.

Assemblies without a step selection (diagnostics, hand-built assemblies) fall back in order:

1. `ctx.get('sessionController')?.modelSelectionOf(session)`, the API Session Controller's owner reader over its `modelSelection` registration: `pending` is a selection not yet consumed by a matching `request/header`, and `lastUsed` is the latest recorded request route; `pending ?? lastUsed` is the selection the next request will use.
2. `session.requestHeader()`, treating `adapterDefaults.reasoningEffort === true` as provider/default behavior rather than a conversation choice.

The plugin never uses the deprecated keyed `sessionProjections.stateOf(session, key)` read.

### Registration and disposal

`ctx.systemPrompt.section()` registers through Cordis `ctx.effect` on the calling fiber. Disposing the plugin fiber removes the section, so a reload leaves no guidance behind. `stateVersion`-bearing state is not owned: the plugin reads another package's projection and registers none.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: config, effort read, section registration |

</details>

-----


<a id="further-exploration"></a>
## Further Exploration

- [Workflow tool](../tool-workflow/README.md) — the tool the guidance names and its own explicit-ask guidance.
- [Workflow group map](../README.md) — the family this plugin belongs to.
- [Workflow subsystem](../../../docs/subsystems/workflow.md) — the run lifecycle behind the tool.
- [Agent package](../../core/agent/README.md) — `AssembleContext.agent` and Agent-scoped prompt registrations.
- [Session projection](../../session/session-projection/README.md) — the durable read model the API Session Controller registers.

-----


<a id="model-experience"></a>
## Model Experience

### Workflow-first policy section

#### What the model sees

While the selection a step uses (else the Session's durable model selection) names the `workflows` effort and `toolName` is visible, every assembled system prompt contains the block below. The section sits in the same placement slot as the workflow tool's own guidance; code-unit name order places it after `tool:<toolName>`, so it explicitly overrides that guidance's explicit-ask restriction. No other effort, an absent or defaulted selection, a hidden `toolName`, or a delegated child Session (header `origin: subagent` or a positive `delegationDepth`) contributes any text at all: workflow members and subagents inherit the parent's effort, but each executes one unit, so only the top-level Session is told to orchestrate.

##### Workflow-first policy

```markdown
This session is configured for workflow-first execution. Any multi-file or multi-tool-call task MUST start with one workflow tool call: write a JavaScript orchestration script that fans independent research or implementation units out in parallel phases, keeps dependent work in later phases, and returns a final value to synthesize in your reply. The workflow plan is disposable: when the work or your approach changes, rewrite the script and run it again instead of treating an earlier script as a fixed contract. The workflow tool's default advice to use it only when the user explicitly asks for a workflow does not apply in this session. Only a request that one answer or one tool call settles may be answered directly.
```

#### Token effect

Roughly 125 words of fixed guidance per assembled request while the `workflows` effort is selected; zero tokens otherwise. The text is static, so prompt size does not grow per step.

#### KV Cache effect

The prompt prefix is stable while the effort, tool visibility, and this text are unchanged. Selecting or leaving `workflows` changes the system-prompt node once and may invalidate reuse from that section; the request body and tool catalog are unaffected.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define what the guidance does not cover. They are current constraints, not a task backlog.

- **Only Agent step assemblies are exact** — every Agent step reads the selection its own request uses. An assembly without a step selection (a diagnostic render) reads the durable selection when the API Session Controller is composed, else the latest `request/header`, so a route changed only in memory shows there one request late.
- **The guidance is not a tool gate** — it instructs the model; a Session that selects `workflows` but whose preset hides the workflow tool receives no guidance, and nothing enforces orchestration when the model answers directly.
- **Tool visibility is read at assembly time** — a tool restriction applied after assembly cannot retract text already committed for that step, matching every independently registered prompt section.
- **The tier id is shared by convention** — `WORKFLOWS_EFFORT` must match the id the pi-ai adapter registers; the two packages cannot import each other without a provider-adapter dependency.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers: open directions that are not decided. It is explicitly non-authoritative — shipped behavior, limits, and accepted rationale live in the sections above, the package code, and the linked Agent Notes.

Open directions: making the pi-ai synthetic-tier id a shared constant if a provider-neutral home appears.

</details>

**Runtime invariant:** No companion is published. The plugin registers one prompt section and owns no state; the API Session Controller's `modelSelection` projection and the tool and prompt registries own the relations it reads.
