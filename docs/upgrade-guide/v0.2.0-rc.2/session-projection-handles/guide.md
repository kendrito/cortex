---
kind: upgrade-guide
description: "Session projection registration resolves asynchronously to a retained reader; the callable result and registry-level state reads are deprecated, and control frames carry one change list per event."
---

# Session projection registration handles

## Change

`SessionProjectionRegistry.register(definition)` from `@cortex/session-projection` changes from a synchronous disposer to `Promise<ProjectionHandle<S>>`. Awaiting it yields a handle with `stateOf(session)`, `readerFor(session)`, and `dispose()`; registration errors reject it. The runtime value is a callable thenable, not a native Promise: calling it still releases the registration, but that call is deprecated. `typeof registration` is `"function"` and `registration instanceof Promise` is false.

Registry-level `stateOf(session, key)` is deprecated and logs one warning per key. It returns `undefined` when no plugin currently registers the key. Its result is typed `unknown` for every key: the legacy `SessionProjectionStateMap` table no longer exists, and state types come from `ProjectionDefinition<K, S>`. After the last registration is released, the unit leaves live drives and snapshots; a Session checkpoint keeps its last cell, and retained handles still fold new events.

`AgentRegistry` owns turn and step positions and serves `ctx.agents.turnBoundaryOf(session)`; `@cortex/agent-loop` no longer exports `turnBoundaryProjectionDefinition`. Preset and context-pressure reads use `ctx.agentPresets.presetForSession(session)` and `ctx.tokenMeter.contextPressure(session)`. `installModelSelectionProjection` is removed; `AgentLoop` registers `modelSelection` itself.

Session list rows carry only summary keys: a unit whose `SessionProjectionMap` entry is marked `SessionProjectionSummaryExcluded` declares `wire.summary: false`. The Session control stream sends one projection frame per committed event, shaped `{ type: 'projection', sessionId, seq, changes: [{ key, val }] }`, instead of one frame per key.

## Migration

1. Mount `SessionProjectionRegistry` before `AgentRegistry` and other projection owners in custom compositions.
2. Await `ctx.sessionProjections.register(definition)` in an asynchronous `apply()` or `[Service.init]()` and retain the handle before publishing dependent operations. Pass the state type as the second `ProjectionDefinition<K, S>` argument; remove any `SessionProjectionStateMap` augmentation, since that table no longer exists.
3. Replace `registry.stateOf(session, key)` with the owning service's reader, such as `ctx.agents.turnBoundaryOf(session)`, or `handle.stateOf(session)` inside the owner. Replace calls to the registration result with an awaited `handle.dispose()`; fiber disposal still releases registrations.
4. Where a native Promise is required, wrap the result in `Promise.resolve(registration)`, including in Vitest `.rejects` assertions.
5. Remove `installModelSelectionProjection(ctx)` calls. Tests that need the unit without an `AgentLoop` register `modelSelectionProjectionDefinition` from `@cortex/agent`.
6. Large projections that list rows do not need should declare `wire.summary: false` and mark their map entry.
7. Clients that parse control frames read the `changes` array; each entry replaces one key's whole value.
8. Typecheck custom plugins, then verify activation, a Session state read, a rejected registration, and owner disposal.
