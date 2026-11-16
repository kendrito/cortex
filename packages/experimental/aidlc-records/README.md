---
description: "Declare the AIDLC plugin records and append them through one validated writer."
kind: "package-reference"
---

# @cortex/experimental-aidlc

## Summary

Durable AIDLC facts for a Session: whether AIDLC is on, the run state, which child agent does which job, what was detected, and a small tick that says the file-derived AIDLC body changed. They are stored as ignorable plugin records, so a build without this package still opens the Session and skips them. `ctx.aidlcRecords` validates every payload and refuses one over 16 KiB.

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

Mount the service beside the Session store. The AIDLC integration injects it on the host.

```yaml
- name: '@cortex/experimental-aidlc'
```

`ctx.aidlcRecords.append(session, type, data)` validates the payload, then appends it with `appendPluginRecord` and returns its sequence number. An invalid or oversized payload throws `AidlcRecordError` and leaves the log unchanged. `ctx.aidlcRecords.read(event)` (or the free function `readAidlcRecord`) returns a validated record, or `undefined` for any other event and for a stored payload that fails validation.

| Record | Payload |
|---|---|
| `plugin:aidlc/activate` | `{ on, by: 'user' or 'auto', reason }` |
| `plugin:aidlc/run` | `{ id, kind, state, phase, goal, note }` |
| `plugin:aidlc/agent` | `{ op: 'tag', 'end', 'move' or 'handoff', tag?, agentId, outcome?, to?, from? }` |
| `plugin:aidlc/detect` | `{ kind, pair, lines, files, score, signals, reversible, at, stopped }` |
| `plugin:aidlc/tick` | `{ rev, blocks }` |

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

| Source | Responsibility |
|---|---|
| [`src/payloads.ts`](src/payloads.ts) | Payload shapes, caps and validators, with no imports so the integration's contract can be compared with it |
| [`src/index.ts`](src/index.ts) | `PluginRecordMap` declarations, the `aidlcRecords` service and the validated reader |

Validation tolerates unknown extra fields, so records written by a newer build still fold in an older one. Strings are capped (ids 200, names 80, notes 400 characters); a tick lists distinct body block names. The records carry no file contents, names or emails.

No runtime invariant companion is published because the service is a stateless validator in front of `appendPluginRecord`; the Session log owns every stored record and the integration's projection owns the folded state.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Experimental plugin record catalog](../../../docs/experimental-persistence-catalog.md) — every declared plugin record.
- [Session](../../core/session/README.md) — `appendPluginRecord`, `pluginRecordOf` and the ignorable marker.

-----

<a id="model-experience"></a>
## Model Experience

### Stored AIDLC records

#### What the model sees

Nothing from these records: `plugin:aidlc/activate`, `run`, `agent`, `detect` and `tick` are ignorable plugin records that model request assembly never renders; the AIDLC integration folds them into its `aidlc` projection, and only that integration's own `aidlc:guide` prompt section and `aidlc:resume` reminder reach the model.

#### Token effect

None: appending or reading a record through `ctx.aidlcRecords` adds no tokens to any model request, whatever the payload size (at most 16 KiB, stored in the Session log only).

#### KV Cache effect

None: the package contributes no prompt text, tool schema or message, so appending records mid-run leaves the cached prompt prefix unchanged.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Best-effort across format migrations** — like every plugin record, a Session format migration keeps these records on a best-effort basis; the integration rebuilds everything else from workspace files.
- **No schema history** — the records stay outside the persistence schema and its compatibility history; readers validate each payload and skip one that fails.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The package name gives the record prefix: the catalog requires `plugin:<name after "experimental-">/`, so the package is named `@cortex/experimental-aidlc` to keep the `plugin:aidlc/*` names. The integration's contract (`integrations/aidlc/src/contract/records.ts`) declares the same shapes, and its parity test runs both validators over one set of inputs.

</details>
