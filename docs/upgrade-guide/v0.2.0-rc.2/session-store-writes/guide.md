---
kind: upgrade-guide
description: "Store-owned Sessions reject writes before their creation announcement completes and after removal; forks become independent Sessions."
---

# Store-owned Session writes follow publication

## Change

`Session.append()` and `appendPluginRecord()` on store-owned instances reject writes until the instance enters a `SessionStore` and its synchronous `session/created` dispatch completes, and after it leaves. Store ownership starts at `prepare()` or `enter()`. Creation listeners cannot append; a failed announcement leaves writes disabled. Independent `Session.create()` and `Session.fromRestore()` instances remain writable without notifying store observers. The Agent factory completes `session/created` before invoking setup; `agent/created` still follows setup. During `session/created`, `ctx.agents.get(session.id)` returns `undefined`, and setup events reach live Session subscribers as well as persisted history.

A failed setup keeps constructor history and setup events already written to persistence, so a failed seeded creation, including a fork, can leave a stored Session whose identity is no longer available for a new creation.

Permission facts from `@cortex/permission-presets` are pinned in a prepended `agent/created` listener, so a bare Session created without an Agent has no pinned permission facts. The plugin now requires the `agents` service.

Forks are independent Sessions: `fork()` closes any open tail and records no `parentSession`. Only a header with `origin: 'subagent'` marks a child, so Session lists show forks as top-level rows, and ACP resume and headless `--session-id` accept them. Historical fork headers with `parentSession` stay readable.

## Migration

1. Use `ctx.sessions.create()` for a writable Session owned by the calling fiber. For explicit lifecycle ownership, call `prepare()`, `enter()`, and `announce()` before appending, and keep the returned disposer until closing events finish.
2. Keep `Session.create()` and `Session.fromRestore()` for independent log construction. Build history before `enter()`, or pass it as the seed to `prepare()`; seeded events are the only events that can precede `session/created`.
3. Move writes and Agent-dependent work out of `session/created` listeners into setup or `agent/created`.
4. Replace setup-installed observers of their own `session/created` with `agent/created` listeners.
5. After a failed creation with persisted history, retry with `ctx.agents.resume({ resumeSessionId })` instead of `create()` on the same id.
6. Custom profiles that mount `@cortex/permission-presets` must also mount `@cortex/agent`, and code that reads permission facts must create the Agent first.
7. Code that treated `parentSession` as "this is a fork" must check `origin === 'subagent'` for children instead.
