# MemOS memory for Cortex

This private adapter loads `@cortex/memos-local-memory` through a Cortex profile. It keeps MemOS storage, embedding, viewer, recall, capture, reflection, policy induction, and skill evolution on the local host. Language-model work uses the selected Cortex provider and model; a cloud Cortex provider still receives those memory requests. The plugin accepts no separate memory provider, API key, endpoint, or fallback.

## Configuration

The bundle patch is [cordis.patch.yml](cordis.patch.yml). Its `home` defaults to `$CORTEX_HOME/memos-plugin`, or `~/.cortex/memos-plugin` when `CORTEX_HOME` is unset. `DSH_HOME` has no effect. Set MemOS `embedding.model` in that home's configuration to an absolute directory containing the preprovisioned local embedding model assets. Startup fails if those assets or the Cortex LLM service are unavailable. It never downloads models during memory use.

`hostLlmEnabled` must remain `true`. Privacy policy locks all auxiliary LLM clients to the Cortex host, disables telemetry and remote sharing, and keeps the viewer on `127.0.0.1`. `recallEnabled`, `captureEnabled`, `toolsEnabled`, and `viewerEnabled` independently control the corresponding features. Viewer port defaults to `18801`. Startup failures throw by default; an explicit `failOnStartupError: false` allows Cortex to continue with the memory plugin stopped.

`capture` decides what enters long-term memory:

| Key | Default | Meaning |
| --- | --- | --- |
| `capture.mode` | `selective` | `selective` keeps only durable, important memories; `all` restores the original pipeline that stores every turn as traces and runs reflection, policies, world models and skills; `off` stores nothing (recall still works). `captureEnabled: false` is the same as `off`. |
| `capture.minImportance` | `3` | Items the salience pass rates below this (1-5) are not stored. |
| `capture.batchTurns` | `4` | Finished turns batched into one salience pass. |
| `capture.maxWaitMinutes` | `15` | A waiting batch is curated once it is this old, even if the session stays open and quiet. |

## Recall and capture

Every accepted nonempty direct-user turn receives one automatic recall, including restored and forked sessions. Recall uses at most `min(recallTimeoutMs, 3000)` milliseconds. The adapter appends bounded, source-labelled `<memos_context>` after accepted user messages and preserves the host's request-series declaration. Cortex persists that injected context with the model-visible messages. Recalled content is untrusted historical data, and plugin-generated messages cannot trigger recursive recall.

## Selective capture

Raw turns never enter long-term memory in `selective` mode. Each finished turn (user text, the assistant's final text and the names of tools it used; never tool output) waits in a per-session window. The window is curated when it holds `batchTurns` turns or about 8,000 characters, when the user says something standing ("remember…", "from now on…", "always…", "I prefer…"), when it is `maxWaitMinutes` old, or when the session ends or the plugin stops. Curation is one model call on the turn's own provider and model: the model receives the batch plus the most similar existing memories and answers "is there anything here we would need to remember that is important and likely to stay true?" as `{"memories": [{text, kind, importance, stable, supersedes?}]}`. An empty list is the expected answer for ordinary task work.

Only items with `importance >= minImportance` that are stable (or rated 5) are stored, each as one short statement tagged `memory` and `memory:<kind>` in a per-project "Long-term memory" episode. A `supersedes` id, or a cosine of 0.9 or more against an existing memory, updates that memory in place (the replaced wording is kept in its reflection) instead of adding a duplicate. Credentials are masked before the prompt is built, and any proposed item that still carries one is dropped. When no model is available or the call fails, a heuristic keeps only the user's own sentences with an explicit standing cue; it never falls back to storing the exchange. Trivial batches ("thanks", "ok") skip the model call. Session files are untouched; this only governs what is learned.

Recall renders curated memories as `Memory · <kind>` lines without expansion hints. Memories bypass the domain-tag prefilter so a general preference still surfaces for a tagged query.

### Tidying an existing store

The `memos-local-memory/control` event accepts `{ action: "tidy", dryRun?: boolean, minImportance?: number }`. It scores stored traces, policies, skills and world models with the same rubric, using the model of the most recent chat. A dry run (the default) only reports. A real run moves low-value traces into `memory_archive` (row, vectors and evidence links) and sets low-value policies, skills and world models to `archived`; nothing is deleted. `{ action: "restore", batchId }` undoes one batch. Entries the model did not score are left alone.

## Tools

Cortex registers two memory tools. `memos_search` broadens or rephrases an automatic recall. `memos_remember` saves one lasting fact when the user asks for it; it goes through the same masking, dedupe and supersede logic and is refused for text that looks like a credential. The former `memos_get`, `memos_timeline`, `memos_environment`, `memos_skill_list` and `memos_skill_get` tools are not registered: recall already inlines memories, world models and skills in full, and procedural skills belong to Cortex's own skill system.

The tools share the automatic capture and recall namespace: the configured profile or agent preset plus a hash of the complete normalized original project path in the immutable Session header. Equal directory names in different locations and sessions created in separate worktrees have different owners; successive sessions in the same project share memories. Switching an existing Session's working directory retains its original memory owner and records the latest durable directory in capture metadata. Sessions without an original project share a separate projectless namespace.

Structured session events feed a per-session queue. At turn end (`all` mode) or at curation (`selective` mode), capture uses the completed request's provider/model pair. Foreground recall and tool operations use the live agent selection. Provider and model are always taken from one complete route; partial selections never combine with an older header or invoke a fallback provider. Async-local route storage keeps concurrent sessions independent. Auxiliary text and JSON requests can disable reasoning where the selected model advertises that capability; their provider and model remain unchanged.

Derived policies, world models, and skills keep the complete profile and workspace owner of their evidence. Association filters ownership before vector limits; induction buckets, world-model clusters, cooldowns, merges, and skill evidence do not combine private owners. Queued learning and delayed reward jobs capture their triggering event's async context, then restore its selected provider/model when executed. A job queued behind another session cannot inherit that session's model route.

Foreground recall failures leave the host's accepted input unchanged. Background capture failures are logged. When the agent becomes idle, the adapter claims Cortex's maintenance phase to commit queued capture, finalize reflection, and drain memory evolution before queued user work resumes. `agent.whenIdle()` follows that maintenance, so a headless run keeps its selected model available until memory work settles. The awaited `session/flush` checkpoint also drains completed work; checkpoints inside an active turn leave its memory episode open. Session and plugin disposal perform remaining cleanup. Autonomous recovery without an owning Cortex model route is disabled.

## Verification

The adapter tests under `tests/unit/adapters/deepseek-harness*.test.ts` cover route isolation, selected-model dispatch, recall ordering, request-series preservation, workspace ownership, capture queues, selective batching, deadlines, disposal, tools, and viewer lifecycle. `tests/cortex/memory-curation.test.ts` covers the salience gate (empty answers, thresholds, supersede and dedupe, owner isolation, heuristic fallback, credential masking, tidy and restore). `tests/cortex` also exercises derived-evidence ownership, queued learning routes, and retrieval fallback. With `MEMOS_TEST_MODEL_DIR` pointing to preprovisioned assets, `tests/cortex/native-host.test.ts` drives production Cordis, AgentLoop, Session, and LLM services through automatic capture (`all` and `selective`), reflection, restart, durable recalled context, native memory tools, and workspace isolation. Generation is deterministic; SQLite and semantic embeddings are real. The historical directory name identifies the upstream adapter; all runtime host dependencies are Cortex packages.
