---
kind: upgrade-guide
description: "The Web and Desktop profiles add a Settings-driven MCP server manager with credential templates; MCP tool-name conflicts now close the connection."
---

# MCP server manager and credential templates

## Change

The Web and Desktop profiles mount `@cortex/mcp-manager` once as the `mcp-manager` row of `@cortex/web-app`, with `inject: [credentials]`. It runs servers from its volatile `config.servers` (edited through owner Settings) and servers that installed plugins register for their own lifetime, and it serves `list`, `watch`, `restart`, and `probe` as `ctx.mcpManager` and `ctx.remote.mcpManager`. Cortex keeps `servers` writable only through the owner's Settings; plugins add servers only through `register(name, entry)`, and the status list names each server's source, transport, and remote endpoint origin. Other profiles keep configuring one `@cortex/mcp-client` row per server.

`@cortex/mcp-client` gains `startupTimeoutMs` (an optional whole-attempt budget), `closeTimeoutMs` (default 5,000 ms), and `expandTemplates` (default `false`). With `expandTemplates: true`, `command`, `args`, `env` values, `cwd`, `url`, and `headers` values accept `${credential:REF}`, resolved by the current credentials provider and replaced by `[redacted]` in diagnostics. A missing value puts the instance in `waiting-credentials`.

A tool-list update whose names collide with an already registered tool is rejected as a whole: the attempted generation rolls back and the connection closes before the reconnect policy applies.

## Migration

1. Move secrets out of MCP entries into the credentials provider and reference them with `${credential:REF}`; in a direct `mcp-client` row, also set `expandTemplates: true` and compose the row with `inject: [credentials]`.
2. Give each server a distinct `serverName` within its registration scope so tool names stay unique; a conflict now disconnects that server.
3. Plugins that start their own MCP servers can call `ctx.mcpManager.register(name, entry)` for their own lifetime instead of editing configuration.
4. Set `startupTimeoutMs` where a slow server should not hold startup indefinitely.
5. Open Settings, confirm each server's status, and use probe to test an entry before enabling it.

See the [MCP manager reference](../../../../packages/mcp/mcp-manager/README.md#use-this-package) and [MCP subsystem](../../../subsystems/mcp.md).
