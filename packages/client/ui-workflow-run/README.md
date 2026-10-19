---
description: "Durable workflow-run Conversation Node and the live Workflows sidebar for the cortex web client: reconstructs top-level workflow runs as chat nodes and as a run/phase/agent monitor."
kind: "package-reference"
---

# @cortex/client-ui-workflow-run

English | [中文](README.zh.md)

## Summary

Use `cortex-client-ui-workflow-run` to inspect each durable top-level workflow run as an independent Chat node and to monitor every run of the viewed Session in the right Sidebar. The Sidebar lists runs newest first, shows every phase the workflow declared before its agents exist, groups agents by phase, and shows each agent's task label, status, and elapsed time live in a compact monospace presentation; it also reveals itself once when a Session's first run appears. The panel is a read-only monitor: scripts, outputs, errors, usage, topology, cancellation, and agents' full transcripts stay outside this surface.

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

A top-level workflow run through `cortex-tool-workflow` appears in the conversation as its own node: expand the run to see its phases, and expand a phase to see its members. The Chat node's phase groups come only from members that started (the Sidebar shows the declared plan instead), and settlement changes status without removing or reordering members.

### Navigating the node

Run and phase headers keep 6px gaps between their title, count, and status fields, with the status aligned to the right. The run uses a 32-pixel row with persistent chevrons, an inline state dot, and status text; phases use disclosure rows with title and member count in the main area and a fixed aggregate-status tail; members use a 16-pixel dot slot, a truncating name area, and a fixed status column. Opening a member's child Session requires both member and child to be running, and the child must belong to the current Session's direct-child catalog. Child activity uses the unified UI status, falling back to the Session summary when unknown. Session summaries do not establish membership; absent, wrong-parent, or terminal catalog entries remain non-interactive.

### State and completion

Completion updates the visible status immediately but delays its automatic close while focus remains inside the content. A closed Turn or Step with missing terminal events presents the affected run or members as interrupted without changing the tool result.

### The Workflows sidebar

The package registers the `workflows` page type and opens it from the guide's Workflows capsule, from another plugin through `ctx.sidebarRight.openTab('workflows')`, or from a shortcut. The body reads the Host's `workflowRuns` session projection rather than the conversation transcript, so it survives reloads, works before any Chat node is materialized, and reflects runs whose node is outside the loaded history window.

The run list is newest first; the detail below it selects the newest live run until the user picks another row, and keeps that choice while the row exists. Each run header shows name, settlement status, agent count, and elapsed time. The phase list follows the run's declared plan: every phase from `meta.phases` appears immediately, in declared order, before any of its agents start, and a phase without a started member shows a pending count instead of an agent count. Phases created at runtime by later members (or by members with no phase) follow the declared ones in first-start order, so an undeclared phase still appears as soon as its first agent starts. Each phase header shows its exact title and agent count above its member rows. A member row shows its status dot, its task label (the child's label, which the workflow runtime derives from the prompt's first line), and either its live elapsed time or its settled duration. Live runs and members tick once per second; settled records show their durable duration.

The Sidebar also reveals the Workflows page by itself the first time a run is created for the Session on screen, so the user lands on the monitor without finding the guide first. This is one-shot per Session per page load: it opens the page at most once, does not open or refocus a page that is already open, does not reopen it after the user closes it, and does not open for a Session whose stored runs already existed when the Session was first loaded. The opener reads the same `workflowRuns` projection, so it needs no conversation transcript and never changes workflow state; a deployment that hides the page type simply gets no automatic open.

A durable run without an end record can be live or interrupted, and the projection cannot tell those apart. The body therefore treats a durable `running` run as interrupted once the viewed Session is no longer running and no background workflow job of that Session is still running or stopping, and keeps it live while the Session state is still unknown. A background run outlives the turn that started it, so the body watches the Session's job roster through the optional `ctx.jobs` client; a composition without it reads Session state alone. The panel never cancels a run or mutates workflow state.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The node is a deterministic replay of durable session events: `tool-workflow/run-start` creates one Context keyed by `runId`, and member starts, member endings, and the run ending update that Context in log order. A history tail containing only updates remains pending until an older page supplies the unique start, after which prepend, complete replay, and live append produce the same state.

### Disclosure choices

Ordinary running updates preserve the current choice, the first abnormal edge opens once, normal completion closes once, and a completed phase plus the outer run open again when a new running member starts under the same phase key. If an entire new clean cycle arrives in one render while the run remains active, the phase finishes folded but the outer run opens once to expose its updated summary. `WorkflowRunPanel` owns the phase choices, so closing and reopening the outer run does not reset them; a renderer remount reconstructs every initial choice from durable facts.

### Composition

The package registers its Definition, locale dictionary (English-only copy, registered for every built-in language), and `workflow-run` renderer as Cordis effects; removing the client entry retracts all three contributions. The shipped Web bundle includes the plugin after `ui-conversation` and `ui-tool`. The browser half also requires `ctx.sidebarRight` and `ctx.sessions`: it reads the on-screen Session from the Sidebar's `mounted` source, waits for that Session's retention before reading its projection face, and opens the page type it registered. The first-run opener owns its subscriptions through `ctx.effect`, so unloading the plugin stops the watcher.

### First-run reveal

The opener watches only the Session on screen. It treats the first defined `workflowRuns` value as the baseline (runs there are history), then reacts to the first later non-empty value by opening the registered page kind unless a page of that kind is already open for the Session. Opening marks the Session decided for the rest of the page load, so later runs never reopen a page the user closed. The decision set is in memory and intentionally not persisted: a reload starts a fresh page load, and stored runs still count as history.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

These pages cover the tool seam, the conversation host, and the tool presentation layer.

- [tool-workflow](../../workflow/tool-workflow/README.md) — the tool that owns the four `tool-workflow/*` Session events and the `workflowRuns` projection.
- [ui-conversation](../ui-conversation/README.md) — the chat surface hosting the `conversation.chat.node` slot.
- [ui-tool](../ui-tool/README.md) — the tool-call presentation layer this node sits beside.
- [ui-sidebar-right](../ui-sidebar-right/README.md) — the right Sidebar whose page-type seat hosts the Workflows tab.
- [Conversation subsystem](../../../docs/subsystems/conversation.md) — how a business-owned feature registers a Conversation node.

-----

<a id="model-experience"></a>
## Model Experience

None, as the package is a browser-side UI plugin layer that renders durable workflow records without changing model context.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define which runs produce records and what the node exposes; they are current package constraints.

- **Only top-level calls through `cortex-tool-workflow` produce these records** — nested PTC mode calls and direct `WorkflowEngine` consumers do not.
- **Navigation is intentionally live-only** — terminal members remain visible for review but never expose a cold-session opener from this node.
- **The node shows run, phase, member identity, and status only** — scripts, outputs, errors, logs, usage, static topology, and controls remain outside this surface.
- **The Workflows sidebar is a read-only monitor** — it lists the viewed Session's runs, offers no cancellation, approval, or replay controls, and shows no per-agent transcript, tool calls, or token accounting.
- **Declared phases come from the durable plan record** — a run recorded before the plan event existed, or without `meta.phases`, shows only phases derived from started members; declared phases never constrain execution.
- **The first-run reveal is per page load and per Session** — the decision set is in memory, a reload can reveal the page again for a new run, and the opener only understands the on-screen Session, never background Sessions.
- **The Chat node still reveals phases as members start** — the immediate planned-phase list is a Sidebar monitor feature; the transcript node replays durable records in order.
- **Sidebar liveness depends on the Session's run state and its workflow jobs** — a durable run without an end record is presented as interrupted only when the Session is known to be inactive and has no live workflow job; a Session whose status is still unknown keeps it live. Liveness is per Session, not per run: while any background workflow job is live, every open run of that Session reads as running.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

**Runtime invariant:** No companion is published. The browser plugin contributes one effect-owned Conversation Definition, keyed renderer, and dictionary; tests prove their disposal and the Host tool package owns the durable event invariant.
