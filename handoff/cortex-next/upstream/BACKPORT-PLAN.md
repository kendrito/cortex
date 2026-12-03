# Cortex upstream backport plan (dsh-v0.2.1-rc.2 .. origin/master)

Written 2026-11-12 by the Fable orchestrator from `triage-00.md` .. `triage-11.md` (471 first-parent units, each file's "Fable review" is final), `maps/ui.md` and `maps/runtime.md`.
Upstream head used: `origin/master` = `e8f7b93a344964de3dca1ace9e72b6e4d6de87cb` (166 commits after tag `dsh-v0.2.2-rc.2`).
Cortex target: `main` at `3eda0d9cd5`, release `0.2.0-rc.2.cortex.3`.

This file is the work order for the build workflow: Opus workers in ONE shared checkout, no commits. Nothing in the Cortex checkout was changed to write it.

---

## 1. Highlights for the owner

What gets better, in plain words. PR numbers are upstream's.

1. **DeepSeek tool calls stop failing on harmless quirks** (#4719). Empty or irrelevant optional arguments, which Flash 1017 sends often through the test model gateway, are accepted and no longer rejected.
2. **Cheaper long runs through prompt caching** (#6606, #6986, #6958, #6222). Later reminders, post-compaction steps, tool additions and the Auto reviewer no longer break the cached prompt prefix on every step.
3. **Retry and "Continue" after a provider failure** (#7358, #7853, #8183, #7010). After a rate limit, timeout or dropped stream you press Continue without retyping; a retried send can no longer create a duplicate message; gateway errors are classified correctly; retry rules are editable in Models settings.
4. **Long sessions stay fast** (#6816, #6811, #7021, #7587, #6485, #7532). Several places that re-read the whole session on every step, every image or every send are replaced with small stored state; the session list is about two thirds smaller; live updates arrive as one frame per event.
5. **Long sessions stop getting stuck** (#7606, #6345, #7768, #7910). Sessions with many screenshots no longer hit a permanent HTTP 400; switching to a smaller model compacts first; a goal survives a restart; agents and subagents shut down cleanly with no zombie wake-ups.
6. **You can steer the orchestrator while it waits** (#6052), and background work costs fewer tokens (#6064, #6789): job results are inlined in the finish notice, subagent closing text is not repeated, and models stop polling subagents.
7. **Read-only tools run in parallel** (#8085) and file search prunes directories early (#7045): faster steps for every agent.
8. **Persistent bash no longer mangles `!`** (#6756), `~` paths resolve to the home folder (#6550), and worktree commands get a 5 minute limit so large repositories stop timing out (#7938).
9. **`apply_patch`, a multi-file atomic edit tool** (#6747), which DeepSeek models handle well. It lands switched off; the AIDLC work adds its guard mapping, then live tests decide the default.
10. **A better right pane base for the AIDLC redesign** (#6759, #6830, #6891, #6820, #7054, #5961 part): floating destination for tabs, panels that spring back on screen, a dock performance fix the pane needs, first-open slide, a programmatic "hide this tab", and a per-pane file tree with search (#7365).
11. **A faulty plugin no longer blanks the app** (#7733), and the plugin manager shows why a plugin failed to start (#5245 part, #7405). This protects the client from a bug in any new pane.
12. **Unattended runs** (#6450, #6523, #6351): headless Auto review with structured results, and SDK hosts can answer approvals and questions, which the live-test driver can use.
13. **New local views** (#6639, #7086, #7877): a Statistics view (cache hit rate, tokens, speed per turn), live raw tool results in the Trajectory, and coloured diff blocks in chat.
14. **Windows and desktop fixes** (#7663, #7887, #7709, #7098): no more HTTP 431 from piled-up cookies, no white flash at start, short-path installs work, Windows path links open the right file.
15. **Security kept or tightened while porting**: nine upstream changes that loosen a guard or leak data are taken only in a corrected form (see section 3.3), and 40 units are refused on policy.

Totals: **184 units taken** in 26 batches, plus **14 optional low-value units** in a final sweep (198). One pre-range commit is pulled in as a prerequisite. About 270 units are not taken (section 7).

---

## 2. Decisions

### 2.1 Baseline and version
- `upstream.json` **stays at `dsh-v0.2.0-rc.2`** (`639ed015...`). This is again a partial backport: Cortex is not at 0.2.1 parity (the chat flow rework, entry customization, persistent PTC, the Team redesign, the schedule rewrite and others are not imported), so `docs/cortex-releases.md` says the baseline does not move and only the Cortex counter advances.
- Next version: **`0.2.0-rc.2.cortex.4`**, tag `cortex-v0.2.0-rc.2.cortex.4`. The AIDLC work ships in the same release unless the owner wants two releases (then AIDLC is `.cortex.5`).
- The sync notes record the selection source as `origin/master` at `e8f7b93a344964de3dca1ace9e72b6e4d6de87cb` (after `dsh-v0.2.2-rc.2`, `ddac96760b6edf8fa0fe17cbdcf0b512f4c12b2c`).
- No file is changed by this plan; the version bump is the last step of the build workflow (`pnpm run release:cortex 0.2.0-rc.2.cortex.4`), done by the owner's release step, not by a batch.

### 2.2 Cross-shard conflicts resolved
| Unit | Earlier verdict | Final | Reason |
|---|---|---|---|
| #6418 agent controller admission (shard 01) | TAKE 3 | **dropped** | Reverted by #6738 and never re-landed: `origin/master` has no `packages/core/agent-controller` (checked). Do not build AIDLC gate holding on it. |
| #7413 minified client bundles (shard 05) | TAKE 3 | **dropped** | Exact revert #7430 (16 files, +301/-66 then +66/-301, checked). Master later has only whitespace compression from #5884, which is skipped. |
| #4484 multi-line `$$` math (shard 02) | TAKE 2 | **dropped** | Exact revert #7629 (9 files, +551/-23 then +23/-551, checked); Cortex already equals the post-revert file. |
| #6650 approval card | TAKE part (shard 02) vs "DEPENDS" (shard 08 note) | **TAKE generic half** | Shard 02 is the unit's own review. #7715 (warning notice) stays skipped. |
| #6568 unsized model default 1M | skip | skip | So #6300's "apply after #6568" note is void. |
| #6984 clipped-stat tooltip | "after #6673" | **TAKE, hand port alone** | #6673 (touch CSS sweep) is deferred; the Tooltip option is 12 lines. |
| Forge follow-ups (shard 06 rows 15, 17, 20, 30, 31) | DEPENDS | **not taken** | Their base #5960 is SKIP-POLICY (automatic GitHub lookups and polling). |
| #7347 `readerFor` | DEPENDS 1 | **TAKE, folded into #5966** | Its base is taken. |
| #6957 storage versions | DEPENDS 3 | **TAKE with #6734** | Its base is taken. |
| #7415 Windows writable roots | DEPENDS 3 | **TAKE after #6450** | Its base is taken; fence rules in the batch. |
| #6871 model drag reorder | DEPENDS 2 | **TAKE after #6663** | Its base is taken. |
| #8053, #8006 structured error codes | DEPENDS 3 | **TAKE after #7966** | Their base is taken. |
| #7892, #8126 part | DEPENDS | **TAKE with #6759** | Their base is taken. |
| #7714 apply_patch row links | DEPENDS 2 | **TAKE with #6747** | Its base is taken. |

### 2.3 Dependency chains: taken or dropped
- **Taken with their dependency**: #5275 → #5966 (+#6625, #7347) → #6298 → #6619 → #6755 → #7910; #6052 → #6064; #6450 → #6222, #7415; #6310 → #6537; #6606 → #7606, #7583; #7170 → #7531; #6591 → #6628 → #6663 → #6871; pre-range `b9bea234ce` → #6838; #6734 → #6957; #7966 → #8053, #8006; #6747 → #7559 part, #7714; #6759 → #7365, #7892, #8126 part; #6816 → #6498; #6669 → #6724; #6672 → #7478.
- **Dropped because the dependency is not worth it or not clean** (details in section 7): everything that needs persistent PTC (#5035), the executor split (#6539, so also #6024), the Team redesign (#7504 and its stack, so also #7519, #7697, #7195, #7773, #7772, #7986, #7796 team half), the schedule rewrite (#6189), the chat flow rework (#5305 stack), entry customization (#6697 stack), the composer facade rework (so #6426, #7427), context menus (#6951, so #7569, #7896), Forge (#5960), remote access (#6792, so #6486, #7003, #7154), Cordis rc.11 / Loader rc.8 (#6210, #6220), the `hoc` slot (#6586, so #7928), the vendor Office engine bump (#7300, #7871), the dsh-doc skill (#6633 and three followers), worktree reclaim (#7403, #8152), SDK slash commands (#6955).

### 2.4 Diffs I re-checked myself for this plan (riskiest sample)
1. #7413 / #7430: exact inverse; minify never re-landed. Dropped.
2. #4484 / #7629: exact inverse. Dropped.
3. #6418: no `agent-controller` package and no `agentController` reference at master. Dropped.
4. #5966: `register()` returns an awaited handle with `handle.stateOf(session)`; Cortex has 22 non-test files that call `sessionProjections.stateOf(`, among them `integrations/aidlc/src/host.ts:102,105,208`, `integrations/progress-board/src/host.ts:41`, `workflow/tool-workflow/src/index.ts:334`.
5. #6625: restores a deprecated registry `stateOf(session, key)` and a callable return value, so those files keep working until migrated. Take it in the same step.
6. #7587: Cortex `session-controller/src/control.ts:22` still uses `sessionProjections.onChanged` (one frame per key); the port applies.
7. #6747: Cortex `integrations/aidlc/src/core.ts` maps only `bash`, `terminal_send`, `pwsh`, `write`, `edit`, `str_replace_editor` to the kit guard. `apply_patch` would be unguarded in AIDLC sessions until mapped.
8. #7559: the diff sets `disabled: true` on `fs-observation-policy` in `bundle/base` (read-before-write guard off) and flips `applyPatch` to true. The first hunk is refused.
9. #7056: `file-link.ts` deletes the `/^[\\/]{2}/` rejection (UNC paths become openable) and `render.tsx` turns the link protocol allowlist into a denylist. Both guards are kept in Cortex.
10. #7349: Cortex `sandbox-windows-acl/src/token.ts:232` has `LUA_TOKEN`; removing it gives an elevated Cortex's sandboxed children administrator read access. Conditional port only.
11. #7021: Cortex has the "image must be referenced by this Session" check at `session-controller/src/commands.ts:405-410`; upstream deletes it. Kept, made cheap.
12. #5610: Cortex `media-references.ts:16` is `private, no-store`; upstream's `immutable` one-year cache is refused.
13. #7795: `credentials-local` gains `masked: maskCredential(stored)` sent to the browser (prefix, 9 key characters, length). Refused; UI-only port.
14. #6310: Cortex pins `@earendil-works/pi-ai@1.0.2` with its own patch file; the upgrade needs a tarball audit first.
15. Dock performance fix `082b2b2c04` named by the pane design: it is inside #6830 (with float clamping `22ea16f2e9` and corner pickup `dcaaa11e5e`), which is taken in B10.

---

## 3. Rules for every batch worker

### 3.1 Checkout rules (one shared tree, no commits)
- Work only inside your batch's footprint. If a hunk needs a file outside it, stop and report; do not edit it.
- **Shared files, row-scoped edits only** (re-read right before each edit, change only your own rows, never reformat or rewrite the file): root `package.json`, `pnpm-workspace.yaml`, `THIRD_PARTY_NOTICES*`, `packages/bundle/*/cordis.patch.yml` and `packages/bundle/web-app/presets/*.patch.yml`, `packages/api/remotes/src/client/index.ts`, `packages/client/ui-primitives/src/index.ts` and `icons/index.tsx`, root `tsconfig*.json` / `vitest` project lists, English locale tables.
- **Integrator-only files** (no batch edits them; the integrator regenerates them after each wave): `pnpm-lock.yaml`, `packages/extensions/tool-cordis/src/api-catalog.ts`, `packages/extensions/cordis-client-runner/src/client/slot-catalog.ts`, `packages/workflow/workflow-ptc/src/guest-source.ts`, `docs/persistence-changes/**` catalog and schema output, `docs/config-catalog*`. A batch that needs a new dependency, slot, API or persistence-change record writes one line to `cortex-next/upstream/batch-notes/<batch id>.md` under "Integrator requests".
- No worker runs `pnpm install`, a full build or the full test suite. Each worker runs only the typecheck and the named tests of the packages it touched. Installs, catalog regeneration and the full build belong to the integrator between waves.
- Never copy upstream snapshots, `.agents/**`, `*.zh.md`, `*.i18n.yaml`, non-English locale rows, `.github/**`, release or publish scripts, version bumps.

### 3.2 Renames and strips that always apply
- `@deepseek-ai/dsh-*` → `@cortex/*`; `@deepseek-ai/cordis` → `@cortex/cordis`, loader → `@cortex/cordis-plugin-loader`, schemastery → `@cortex/schemastery`; Python `deepseek_harness` → `cortex_harness`; `DSH_*` → `CORTEX_*`; `~/.dsh`, `dshHome` → `CORTEX_HOME`, `cortexHome`; CSS `--dsh-*` → `--cortex-*` (keep `--dsw-*` design tokens as they are); `dsh-auth-` → `cortex-auth-`; user-visible "DeepSeek Harness" / "dsh" → "Cortex".
- Strip every hunk under packages Cortex does not have: `llm/llm-deepseek*`, `web/*`, `ui-settings-account`, `ui-settings-web-search`, `ui-entry-customization`, `ui-plugin-market`, `boot/plugin-market`, `official-bundles`, `experimental/{liveshare,forge*,client-ui-forge,cua*,claude-code-mods,hooks-*,tool-session-query,tool-terminal,terminal-bundle,webhook,session-inspector,client-ui-cot-translation,creation-recommendations,plugin-recommendations,translator}`, `schedule/tool-schedule`, `core/tool-executor-*`, `team/*`, `context/harness-dev-context`, any `product-analytics` / telemetry line, `trackEntryClick`, `principal` fields.
- Persistence-change records carried by a unit are re-chained onto the Cortex tip (`2026-10-18-workflow-phases-planned`) by the integrator, never copied.

### 3.3 Guard rulings (binding; a batch that cannot honour one skips the unit)
| Unit | Ruling |
|---|---|
| #7559 | Do not disable `fs-observation-policy`; keep the "read before ..." prompt text. |
| #7056 | Keep the link protocol allowlist and the UNC (`\\host`, `//host`) rejection; add a spec for it. |
| #7021 | Keep "image is referenced by this Session", as a per-Session memo of referenced ids. |
| #5610 | Versioned `/api/file` responses stay `private, no-store`. |
| #7795 | No `masked` field, no credential package change; UI only. |
| #7349 | Keep `LUA_TOKEN` except for an unfiltered administrator token. |
| #6450 | Machine-authored messages never use source kind `user`; env name `CORTEX_PERMISSION_MODE`. |
| #7415 | Writable-root grants: first-party callers only, runtime-only, per live Session, ignored in read-only, no symlinks. |
| #6482 | WebSocket compression default `'none'`. |
| #6650 | `subject.icon` accepts only `data:` or same-origin sources. |
| #6472 | The copied Markdown header shows the log path relative to `CORTEX_HOME`. |
| #3372 | Add only `mcpManagerRemote`; `servers` writable only through owner settings; show plugin-registered and remote servers in status. |
| #6943 | Keep `fallbackRegistries` default `[]`. |
| #7170 / #7531 | No shipped listener copies the Session id into a header. |
| #6831 | Keep Cortex's image limits (20 MiB, 8192 px) unless the owner raises them. |
| #6207 | Take only if built-in specifiers still resolve to Cortex's own copies with the profile layout; else skip. |
| #7733 | `@cortex/client-ui-approval` (and permission presets, if in the roster) is in the required set; optional plugin failures are shown in the UI. |

---

## 4. Waves and batch order

Batches in one wave have disjoint file footprints and may run in parallel. A later wave starts only after the integrator has finished the earlier one (install if dependencies were requested, regenerate catalogs, host build then client build, targeted tests).

| Wave | Batches (parallel inside the wave) |
|---|---|
| 1 | B01, B02, B03, B04, B05, B06, B07, B08, B09, B10, B11, B12, B13, B14, B15 |
| 2 | B16, B17, B21 |
| 3 | B18, B19, B20, B22, B23 |
| 4 | B24, B25 |
| 5 | B26, B27 (optional) |
| 6 | Integrator: final regeneration, full build, privacy and composition regressions, live smoke on the rig, docs (section 8) |

If the workflow caps concurrency below 15, split wave 1 in any way; all fifteen are mutually independent. Same-package, different-file pairs to be aware of in wave 1 (typecheck noise only, no file conflict): B04 `tool-pwsh/src/render.ts` vs B07 `tool-pwsh/src/index.ts`; B08 vs B10 and B17 new files in `ui-primitives`; B02 vs B23 `ui-theme`.

**AIDLC sequencing rule: all backport waves land first, then the AIDLC build starts on top.** Reasons: #5966 changes the projection API the AIDLC host is rebuilt on, #7587 changes the control-frame shape the pane's live data rides on, B10 changes the right-sidebar contract the pane mounts in, and B19 changes fork/subagent classification the agent tree reads. The only exception is the list in section 6, which the AIDLC build owns.

**Superseded in part by `MASTER-PLAN.md` section E.1 (2026-11-13).** The master plan starts AIDLC packages that import nothing from the harness except the plugin-record declaration (contract, kit vendoring, pane model and components on a stand-alone harness, detection, campaign engine core) in waves 0 to 5, in parallel with the backport. Everything that touches the four areas named above still starts only after wave 6. What this means for the integrator: one new workspace member, `packages/experimental/aidlc-records`, exists from wave 0; link it once in wave 0, regenerate the plugin-record catalog then and after every wave, and keep `plugin-record-catalog.spec` and `verify-plugin-record-callers` in the per-wave checks; its web-bundle dependency and load rows are added only in wave 6. The projection proof spec from the master plan (A.1) is re-run after waves 2 and 3 and in wave 6.

---

## 5. Batches

Format per unit: `PR (hash)` value/size, then the port note. "Hand" = hand port into drifted Cortex code; "Patch" = apply the upstream hunks with renames.

### Wave 1

#### B01 Foundations: vendored Cordis, tooling, boot
- Footprint: `vendor/{cordis,loader,hmr,timer}`, `packages/boot/{config-editor,hmr}`, `packages/settings/settings`, `packages/extensions/cordis-client-runner/src/{index.ts,client/timer.ts}`, `scripts/**`, root `package.json` (one flag), `packages/util/values`, `packages/client/{modules,web}`, `packages/client/tsdown.client.ts`, `packages/host/frontend-static`, `packages/experimental/webworker-runtime/src/client/client.ts` + `node/builtin_modules/implemented/buffer.ts`, `apps/cli/src` + `apps/cli/tsdown.config.ts`.
- Risk: medium (vendor fiber code, client boot). Apply: Patch for most, Hand for #7733, #6901 part, #7528.
- Units, in order:
  1. #6598 (`5a66e46c4f`) 2/M. Persistence schema keyed by subgraph digest. Port the scripts; integrator regenerates `docs/persistence-changes` locally; never import upstream JSON. First, because later units carry records in this format.
  2. #6824 (`6db97a9b61`) 1/S. `clean` removes dangling pnpm links. Drift 0.
  3. #7055 (`63021ce0b4`) 2/S. Host type build heap 4096 → 8192 in `build:lib:host` only.
  4. #6192 (`230ac40b9f`) 3/S. Cordis unified config access, wrapper updates act on the canonical fiber. Skip `experimental/translator` and analytics test edits; hand-edit the 2-line `boot/hmr` hunk.
  5. #6193 (`23356d9c9c`) 2/M. Shared TimerService 1.1.4; delete `cordis-client-runner/src/client/timer.ts`. `ctx.throttle/debounce` now return `void`.
  6. #6207 (`1fd099f7e2`) 2/S. Loader resolves bare plugin specifiers from the config's package scope. Guard ruling 3.3; keep the plain `import()` fallback; skip if the check fails.
  7. #7451 (`68132b9a6a`) 3/S. Fewer allocations in `walkJsonValue`. Clean.
  8. #7518 (`9e52bf1009`) 2/S. Index Loader entries once per client-module flush.
  9. #7733 (`6e77ea0131`) 4/S. Web boot continues past failed optional client plugins. Required names renamed; guard ruling 3.3 (required set, visible failure notice).
  10. #7528 (`4a0a1452a2`) 3/S. `process.env.NODE_ENV` define in `staticLinkedConfig`. One line; skip gate scripts.
  11. #6901 part (`73931626be`) 2/S. Only weak ETag + 304 for non-index static files in `frontend-static` `serveStatic` (about 12 lines). Do not port resource routes or `readResource`.
  12. #6950 (`424cde1de2`) 2/S. Faster lazy bundle loads in the worker preview runtime. Clean.
  13. #7709 (`5f1811c91c`) 3/S. Windows 8.3 short path canonicalised for the installed bin entry. Module tag `@cortex/cli/installed-bin`.
  14. #7266 (`fbc30d138b`) 2/S. Drop other platforms' native packages from bundled pnpm. Bump Cortex's digest `format` 4 → 5, not to 8; skip `verify-packed-install.ts`.
  15. #8278 part (`e8f7b93a34`) 1/S. Only the `text-size-adjust` rule in `client/web/src/base.css`.
- Verify: typecheck `vendor/*`, `@cortex/settings`, `@cortex/client-modules`, `@cortex/client-web`, `@cortex/util-values`; run `vendor/cordis` and `vendor/timer` tests, `scripts/*.spec.ts` for persistence and clean, `client/web` boot tests, `scripts/client-bundle-purity.spec.ts` after the integrator build.
- Before: everything in waves 2+. AIDLC overlap: #7733 protects the new pane (the pane plugin must be optional, the approval UI required).

#### B02 Desktop shell
- Footprint: `apps/desktop/**`, `apps/desktop-host/src/index.ts`, `packages/client/ui-theme/src/client/index.ts` (one hunk).
- Risk: medium (`main.ts` is 2.5k lines away from upstream). Apply: Hand.
- Units:
  1. #6460 (`f10ece9ada`) 2/S. Desktop host exits right after acknowledging teardown (3 lines).
  2. #7663 (`58a3febaf2`) 3/S. Stale auth cookies → HTTP 431. `HostCookieStore` + `removeLegacyHostCookies` (prefix `cortex-auth-`), `welcome-backend.ts` takes the cookie as a header and uses plain `fetch`; keep `account-backend.ts` body untouched (pass `() => Promise.resolve(cookie)`); drop analytics lines; port the spec case.
  3. #7887 (`46bf9a9d44`) 3/S. Windows themed first paint and hardened `nativeThemeSet` IPC. Add a theme-preference read next to `readLocalePreference()` (main.ts:1050).
  4. #6556 part (`b90327fb9e`) 1/S. `uninstallDisplayName` and product-name copyright only; strip `author.name`.
  5. #6566 (`b064af6396`) 1/M. Windows installer rendering fixes; six sources drift 0; keep Cortex branding assets.
  6. #7523 (`4d5945cb72`) 1/S. Visible Developer tools menu item; do not carry the update-menu line.
- Verify: typecheck `apps/desktop`, `apps/desktop-host`; `web-document.spec.ts`, installer render test.
- Independent of AIDLC.

#### B03 Host small fixes
- Footprint: `packages/experimental/{worktree,tool-worktree}`, `packages/skill/{skill-filesystem,tool-skill,skill-office}`, `packages/preset/agent-preset/skills/cordis-plugin-development`, `packages/session/session-format-v0-to-v1`, `packages/subprocess/subprocess-local`, `packages/session-query/session-log-export`, `packages/session/session-persistence*` (snapshot `location`), `packages/client/file-upload/src/index.ts`.
- Risk: low. Apply: Patch, Hand for #5961 and #6472.
- Units:
  1. #7938 part (`0eaa64d1a6`) 3/S. Only `worktree/src/index.ts` `timeoutMs` 60 s → 300 s.
  2. #5961 part (`9dd1ecc1f4`) 2/S. `worktree/src/name.ts` + `resolve(agent, request)` so generated names carry the Session id; better `name` description. Keep Cortex's `namePrefix`; no `restore()`. (The `hide(tabId)` half is in B10.)
  3. #7214 (`ae38375654`) 4/M. One unreadable skill root no longer drops the whole catalog (`incomplete` flag).
  4. #6434 (`b1ce8a6e09`) 1/S. docx skill wording.
  5. #7456 (`48a2319b0e`) 2/S. Plugin-development skill: persist config through `configEditor`; `@cortex/credentials`.
  6. #7570 (`e5718bec14`) 3/S. v0 logs with subagent descriptor v1/v2 migrate again.
  7. #7601 (`3f0b2baa49`) 2/S. Linux: recheck the known live process-group member.
  8. #6746 part (`ad3ca91623`) 2/S. Only the Linux runner fix (clear `O_NONBLOCK` on child stdio); strip all `cua*`, `app-boot`, `native-command`.
  9. #6472 (`2a48671b83`) 3/M. Copy a session as Markdown. Guard ruling 3.3 (relative path).
  10. #6567 (`854043a205`) 3/S. file-upload releases its Agent resolver on owner reload. Clean.
- Verify: typecheck and tests of each touched package (`worktree`, `skill-filesystem`, `tool-skill`, `session-format-v0-to-v1`, `subprocess-local`, `session-log-export`, `file-upload`).
- Before: B20 (`skill-filesystem`), B24 (`file-upload`), B26 (`subprocess-local`).

#### B04 Subagent, jobs and shell notices
- Footprint: `packages/subagent/{subagent,tool-subagent,tool-subagent-control}`, `packages/jobs/tool-jobs`, `packages/shell/tool-bash/src/render.ts`, `packages/shell/tool-pwsh/src/render.ts`, `packages/shell/tool-bash-persistent`, preset rows for subagent tools in `bundle/web-app/presets/{standard,ptc,cordis}.patch.yml`, the `subagent-cortex-sdk` fixture.
- Risk: medium-high (#5275 is L with 67 lines of drift in `tool-subagent/src/index.ts`). Apply: Patch for drift-0 files, Hand for `index.ts` files.
- Units, in order:
  1. #5275 (`9f1de3b514`) 3/L. Split `modelSelection` from `modelDiscovery`; rewrite Cortex preset rows (spawn: both on, fork: off). Keep Cortex-local `persona` config.
  2. #7533 (`36a0cab333`) 3/S. `reasoning_effort` needs an explicit provider+model; no effort leak to a different child model. Rewrite the three conditional description strings by hand.
  3. #6789 (`43f4c9a4ee`) 4/S. One prompt sentence: end the turn while only waiting on subagents.
  4. #7796 part (`92fcc7c978`) 2/S. Only the `tool-subagent` sentence removal; the Team half is not taken.
  5. #6052 (`c818773a61`) 5/M. `job_output wait:true` is released by a user steer, settled exactly once. Only `job_output` is released; agent waits are AIDLC's own job (section 6).
  6. #6064 (`f228c3ffa6`) 4/M. Small job output inlined in the finish notice (`inlineOutputBytes` 2048), no duplicate subagent closing text, shorter promoted-job text. After #6052 (same file).
  7. #6756 (`cd9ee0ee4c`) 4/S. `set +H` in persistent bash.
- Verify: typecheck and tests of `subagent`, `tool-subagent`, `tool-subagent-control`, `tool-jobs` (include `steer-wait.spec.ts`), `tool-bash`, `tool-pwsh`, `tool-bash-persistent`; re-record Cortex's own prompt/schema snapshots.
- Before: B16 (#5966 edits `tool-subagent` and `subagent`), B19 (#7910 edits `subagent/src/manager.ts`), B22, B26. AIDLC overlap: subagent projections and settlement text feed the agent tree; backport first.

#### B05 LLM core and pi-ai adapter
- Footprint: `packages/llm/llm/src/{content.ts,index.ts}`, `packages/llm/llm-pi-ai/**`, `patches/@earendil-works__pi-ai@*.patch`, pi-ai rows in `pnpm-workspace.yaml`.
- Risk: medium-high (dependency upgrade behind an audit gate). Apply: Hand for adapter/context, Patch for `content.ts`, `stream.ts`.
- Units, in order:
  1. #6606 (`185a9d63dd`) 4/S. Later system messages stay in place as user-role `<system-reminder>` on models without mid-conversation system support. First: later units extend the same signature.
  2. #6310 (`6b14bac183`) 4/M. pi-ai 1.3.0: invalid completed tool arguments become `MALFORMED_RESPONSE`, reasoning is not replayed as text across models. **Gate: the integrator audits the published 1.3.0 tarballs of pi-ai and pi-telemetry for network code, install scripts and new dependencies before any install.** Exact pin, rebase the Cortex patch, add `supportsMidConvoEffort: 'withhold'`. Strip `provider-data.generated.ts`, `runtime-patch-policy.ts`, catalog tables. If the audit fails: skip this and #6537, keep the rest of the batch (the `argumentsError` handling in `stream.ts` is then skipped too).
  3. #6537 (`29959ed1ab`) 2/S. Gemini thought signatures over Chat Completions; two hunks inside the 1.3.0 patch file.
  4. #6958 (`012a7a2e4a`) 3/S. Addition-only tool declarations rebased on removal / first addition. `content.ts` drift 0.
  5. `5a17181af2` (inside #7504) 2/S. Do not copy unchanged request histories (`withoutDeveloperMessages`, `forAdapter`).
  6. #7606 (`f77e9a2757`) 4/S. `maxRequestImages` (default 50, quantum 10) wiring in pi-ai config/context/adapter.
  7. #7583 (`1e0ca162d9`) 2/M. Omit signed Anthropic thinking whose prefix changed (only the `anthropic-messages` wire API).
  8. #8183 (`cc215d9e82`) 4/S. Classify HTTP status only from the leading status in error text. Keep Cortex's `string` return type for now (B17 types it).
- Verify: typecheck `@cortex/llm`, `@cortex/llm-pi-ai`; their tests incl. `context.spec.ts`, `conversation-updates.spec.ts`; one live request on the rig (the test model gateway `deepseek/deepseek-v4.1-flash-1017`) after the wave.
- Before: B17, B22. Independent of AIDLC.

#### B06 Sandbox, headless Auto review
- Footprint: `packages/bundle/headless/src`, `packages/experimental/auto-review`, `packages/sandbox/{sandbox,sandbox-policy,sandbox-local,sandbox-windows-acl}`, `packages/fs/fs-sandbox/src/index.ts`, `packages/ssh/ssh/src/{helper.ts,schemas.ts}`, `packages/ptc-runtime/ptc-runtime-node` (the #7415 hunk only).
- Risk: high (guards). Apply: Patch for headless and sandbox (drift 0), Hand for auto-review and #7349.
- Units, in order:
  1. #6450 (`29a0861375`) 3/L. Headless unattended Auto review, `--permission-mode`, `--approval-policy`, `--add-dir`; Auto preserved across shutdown. Strip `ptc-runtime-node/src/persistent.ts`, telemetry/OAR fixtures. Guard ruling 3.3.
  2. #6222 (`e1a11ef09c`) 4/M. Auto-review requests cacheable across calls; read cwd through `ctx.workingDirectory.ensure`. Keep the policy text identical to upstream; port the full `auto-review.spec.ts`.
  3. #7415 (`ae24f608a6`) 3/M. Windows: extra writable directories honoured by file tools; session-scoped `registerWritableRoot`. Guard ruling 3.3.
  4. #7349 (`09c2587b7e`) 3/S. Conditional: omit `LUA_TOKEN` only for an unfiltered administrator token (`TokenElevationTypeDefault` with Administrators enabled); one Windows test; update the feature note.
- Verify: typecheck and tests of `bundle-headless`, `auto-review`, `sandbox*`, `fs-sandbox`, `ssh`; Cortex privacy/composition regressions after the wave.
- Before: B16, B17 (auto-review file), B19 (headless), B20 (`fs-sandbox`, `ssh/helper.ts`), B26. AIDLC overlap: the rule that AIDLC and orchestrator messages keep a non-`user` source kind; `registerWritableRoot` is the tool for an AIDLC state folder outside the workspace.

#### B07 File tools quick wins
- Footprint: `packages/fs/tool-fs-search/src/{glob.ts,grep.ts}`, `packages/fs/tool-fs/src/{read.ts,sandbox.ts}`, `packages/fs/fs-local`, `packages/goal/tool-goal/src/index.ts`, `packages/shell/tool-pwsh/src/index.ts`, `packages/context/agent-instructions/src/{render.ts,config.ts}`, `packages/client/ui-tool/src/client/tool/models/{search-card-model.ts,control-details-model.ts}` + `ToolDetails.tsx`.
- Risk: low. Apply: Patch (files within 0-6 lines of the pre-image), Hand for #6400.
- Units:
  1. #4719 (`699cecb83d`) 5/M. Tolerate unambiguous optional arguments (empty grep `include`, repeated standing sandbox mode, extra goal fields). No escalation path is loosened.
  2. #7045 (`faa2619933`) 4/S. Glob prunes traversal for literal directory prefixes.
  3. #7303 (`fdff707b82`) 3/S. Read guidance names line ranges (one sentence).
  4. #6550 (`1f63dc104d`) 3/S. Leading `~` expands to the home directory, before sandbox containment.
  5. #6400 (`114da79e42`) 3/M. Separate budgets for global and project AGENTS.md chains. Implement `isUserGlobalInstruction` with Cortex's `scopeForDisplayPath`; do not import #5693.
  6. #7730 (`e89d2b031f`) 2/S. Subagent list rows: description as title, name as subtitle.
- Verify: typecheck and tests of `tool-fs-search`, `tool-fs`, `fs-local`, `tool-goal`, `tool-pwsh`, `agent-instructions`, `ui-tool`.
- Before: B16 (`tool-goal`, `agent-instructions`), B20, B21, B22.

#### B08 Markdown, primitives and chat rendering
- Footprint: `packages/client/ui-primitives/src/**` except the new files B10 and B17 add, `packages/client/ui-chat/**`, `packages/util/workspace-path`.
- Risk: medium (many small hand merges in `render.tsx`, `ChatView`). Apply: mixed.
- Units, in order:
  1. #6213 (`3937d433c1`) 2/S. Single tildes stay literal.
  2. #7004 (`ce333bc5ea`) 3/S. Go grammar backtracking patch (`patchGoGrammar`); applies unchanged on `@shikijs/langs` 4.3.1.
  3. #7098 (`c262a09fd0`) 3/S. Backslashes kept in Windows-path link destinations. New dependency `micromark-util-decode-string` (integrator request + notices).
  4. #7056 (`2b6fedd33b`) 2/S. `path:24`, `:24-30`, `:24:5` file links. Guard ruling 3.3.
  5. #7877 (`36c44b9b7d`) 2/M. Diff/patch fences with row colours and per-file highlighting.
  6. #7691 (`77ef574af7`) 2/S. Copying rendered math copies the TeX source.
  7. #8206 (`3071dfcf2d`) 2/S. File-type lookups use Maps.
  8. #6889 (`918c01c1bf`) 2/S. Header menus and hover cards stay by their trigger (overlay top margin).
  9. #6984 (`06f960d705`) 2/S. Tooltip `onlyWhenClipped`; cut-off composer statistics in a tooltip. Hand port against Cortex `StatsPills.tsx`.
  10. #6564 part (`f313e7911b`) 2/S. Only `SegmentedTabs` `size="sm"`.
  11. #6577 (`40e4107e25`) 3/S. Relative file links open from the current working directory.
  12. #6287 (`37dfd82736`) 2/S. Running clock pauses while reconnecting; thread `connection.state` into `ChatView.tsx:280`.
  13. #6930 (`4349b4e5f2`) 3/S. Clip horizontal overflow in the transcript.
  14. #7527 (`fdd9f9f6d8`) 2/S. Load-earlier keeps the system-prompt card.
  15. #7578 (`c536530456`) 2/S. Reasoning display strips a leading `<signature>` block; strip the cot-translation hunk.
  16. #7532 (`984c0f62b6`) 3/S. Incremental assistant block visibility cache.
  17. #7830 (`917aab8204`) 2/S. Context injections shown as their own process group; keep Cortex's `permission`-command clause.
  18. #8118 (`c22c633a25`) 2/S. Multi-reasoning row spacing (`--cortex-assistant-block-gap`), round boot spinner line.
  19. #7075 (`22ddee3792`) 1/S. Process-row gap 4px (`--cortex-chat-flow-gap`).
- Verify: typecheck `@cortex/client-ui-primitives`, `@cortex/client-ui-chat`; their client specs (markdown, highlight, file-link incl. the new UNC spec, CodeBlock, conversation-nodes).
- Before: B17, B23, B24. AIDLC overlap: #7830 adds `context` to `ProcessActivity` (Cortex-local exhaustive maps in Workflows Studio / AIDLC need the new member; section 6); `SegmentedTabs sm` and diff fences are pane building blocks.

#### B09 Workspace rows and left sidebar
- Footprint: `packages/client/ui-workspace/**`, `packages/client/ui-slots` (the `inline` slot option only), `packages/client/ui-sidebar/src/client/SidebarRoot.{tsx,module.css}` + locales (one hunk).
- Risk: medium (`Rows.tsx` 73+ lines of drift). Apply: Hand.
- Units, in order:
  1. #6591 (`145ff90076`) 2/S. Working directory on Session hover cards.
  2. #6628 (`32f4993cd6`) 3/M. `sidebar.session.row.trailing` seat and keyboard activation of rows. Port the small `inline?: true` slot option from pre-range #5979.
  3. #6663 (`92d48e0579`) 1/S. Isolated native drag previews (`useRowDragPreview`).
  4. #6840 (`a8e48df916`) 2/S. Ignore the window-activating click in title rename.
  5. #6561 (`32dbb22170`) 2/S. Shortest distinguishing path suffix for same-named workspaces.
  6. #6616 (`2e527ca6f7`) 2/S. Sidebar search matches session id.
  7. #8022 (`7e00f186e2`) 1/S. Hide the inert New Session button on the Ungrouped header.
  8. #6583 (`62e5926995`) 1/S. Copy the local-build version from the sidebar brand; wrap Cortex's own mark.
  9. From #6619 (`ded424132e`): only the 3-line `navigation.ts` fix (explicit navigation survives a startup-restore failure; sites `:298`, `:340`). The rest of #6619 is in B19.
- Verify: typecheck `@cortex/client-ui-workspace`, `@cortex/client-ui-slots`, `@cortex/client-ui-sidebar`; rows and tree specs.
- Before: B17 (#6871 moves `useRowDragPreview`), B19 (#7039 tree ordering), B23. AIDLC overlap: the trailing row seat is where an AIDLC run badge goes.

#### B10 Dock kit, right sidebar, files and document preview
- Footprint: `packages/client/ui-dockkit/**`, `packages/client/ui-sidebar-right/**`, `packages/client/ui-sidebar-files/**`, `packages/client/ui-sidebar-documentpreview/**`, `packages/client/ui-open-in-app/**`, `packages/client/ui-subagent/**`, new files `ui-primitives/src/{ZoomControls.tsx,ZoomControls.module.css,document-zoom.ts}`.
- Risk: high (Cortex-local Workflows Studio sidebar work; dockkit older than the pre-images). Apply: Hand for dockkit and sidebar-right, Patch for the file tree (`face.ts`, `store.ts` byte-identical).
- Units, in order:
  1. #6820 (`58b3dc70e8`) 2/S. Middle-click closes right-sidebar tabs.
  2. #6948 (`da910572c5`) 2/S. Hide the drop caret when a drag would not change order.
  3. #7054 (`02bffe2f6b`) 2/S. Tab strip continues scroll from the last offset.
  4. #6830 (`09b2bc7acf`) 3/M. Floating panels spring back inside the viewport. Includes the dock performance fix `082b2b2c04` (tab bodies out of per-frame float re-renders) that the pane design requires, float clamping and corner pickup. Take its specs.
  5. #6891 (`c063b70b85`) 3/S. First-open slide with `@starting-style`.
  6. #5961 part (`9dd1ecc1f4`). `ISidebarRight.hide(tabId)` in `service.ts` (16 lines).
  7. #6152 (`d2552daf45`) 2/S. Fading highlight band on the line a code link lands on. Drift 0.
  8. #6875 (`aeb1078126`) 2/S. Shared `ZoomControls` in ui-primitives; stale zoom fix.
  9. #7529 (`568f93e617`) 2/S. Preview keeps scroll position across page loads.
  10. #7837 (`b56220bd3a`) 2/S. PDF text layer attached after layout.
  11. #6759 (`821043d6bf`) 4/L. Right sidebar `destination: 'float'`, `panel.isFloating`, replaceTab in floats, reveal flash; per-pane workspace file tree. Strip the open-in-app "open in float" context-menu hunk (needs #6951, not taken). Keep Cortex's Workflows Studio additions in `service.ts`, `slots.ts`, `SidebarRight.tsx`.
  12. #8126 part (`544fdb0b9c`) 2/S. The `:has()` subject fix (`data-files-navigator-row` in `FilesBody.tsx`, `PreviewFrame.tsx`). Strip all Forge hunks.
  13. #7892 (`4d4a7c36ad`) 1/S. Dark file-tree card layered by background.
  14. #6660 (`1cc040b535`) 2/M. Open-in-app outcome toasts in `shell.overlay`.
  15. #8001 (`d6aec866d3`) 2/S. Per-file-type cache of associated apps (controller half only).
  16. #6804 (`b3189f6fad`) 2/S. Subagent switcher row alignment.
  17. #7932 (`1f00b4defc`) 2/M. Subagent catalog: `prepareCatalog`, disclosure only for confirmed children, `idle` state, inline retry. Drop `migration-required` branches.
- Verify: typecheck `ui-dockkit`, `ui-sidebar-right`, `ui-sidebar-files`, `ui-sidebar-documentpreview`, `ui-open-in-app`, `ui-subagent`; their client specs (service, stores, seat, tab-info, flash, open-destination, geometry, spring); existing Workflows Studio sidebar e2e after the wave.
- Before: B21, B23. **AIDLC overlap: this is the pane's host framework. It must be fully landed and green before any AIDLC pane code is written.**

#### B11 Questions, approvals, goal bar, composer
- Footprint: `packages/client/ui-user-questions/src/client/QuestionComposer.*` + locales, `packages/client/ui-approval/**`, `packages/interaction/user-questions/src/{index.ts,types.ts}`, `packages/interaction/tool-ask-user`, `packages/client/ui-goal/**`, `packages/client/ui-deliverables/src/client/turn-deliverables.ts`, `packages/deliverables/tool-present/src/index.ts` (description), `packages/client/ui-conversation/**` (decorations, header and tab CSS, conversation assembler, file intake, keymap).
- Risk: medium. Apply: mixed.
- Units:
  1. #5609 (`d70d52ceb2`) 3/M. Long questions get compact, scrollable details so options stay reachable.
  2. #7407 (`6e7fae82ab`) 3/S. Multi-select pre-selects all recommended options.
  3. #6650 part (`c266317763`) 2/M. Shared `conversation.approval.card` slot factory and `intent.kind: 'approval'` validation. Strip all `cua*`. Guard ruling 3.3.
  4. #7137 (`a2a5f832d8`) 3/S. A skipped question counts as answered (tool descriptions).
  5. #7153 (`93fefc4fbd`) 4/S. Resume button for a blocked goal.
  6. #8032 (`0c2559a602`) 2/S. Goal bar action order and single pause/resume toggle. After #7153.
  7. #6786 (`ef5f92c0c5`) 2/S. `present` deliverables shown after the turn ends.
  8. #7043 (`884077bf72`) 2/S. Pasted paths decorated as whole tokens.
  9. #7164 (`92493ed592`) 2/S. Header actions clip and fade before utilities.
  10. #6887 (`a0cbe9331c`) 2/S. Active view-tab indicator stays visible; wider hit targets.
  11. #7537 (`d27dc27538`) 4/S. Conversation window rebuilds after a failed incremental flush.
  12. #7713 (`80e3e61577`) 2/M. Window-level file pastes routed to one composer. Port the `occurrence` election as upstream has it (the full-screen pane has a second composer).
- Verify: typecheck `ui-user-questions`, `ui-approval`, `user-questions`, `tool-ask-user`, `ui-goal`, `ui-deliverables`, `tool-present`, `ui-conversation`; their specs.
- Before: B16 (`user-questions`, `tool-present`), B23, B24. AIDLC overlap: gate approvals use the approval card and the question composer; the mini chat relies on #7713 and #7537. Backport first.

#### B12 Storage and schedule
- Footprint: `packages/storage/{storage,storage-domain,storage-json,storage-sqlite}`, `packages/schedule/schedule/src/index.ts` (+ storage use), `packages/client/ui-schedule/src/client/{TaskManagerPage.tsx,clear-ended.ts,locales}`.
- Risk: medium (persistence backend contract). Apply: Patch for storage, Hand for schedule.
- Units: #6734 (`7bf0640c13`) 3/M: atomic `deleteRecords`, `deleteMany`, "Clear inactive tasks", `unknown-state` quarantine. Then #6957 (`a3c3f107ef`) 3/M: compatible whole-unit versions, failed writes contained.
- Verify: storage contract tests for json and sqlite, `schedule` tests.
- Before: B22 (`schedule/src/tools.ts`), B25.

#### B13 Plugin manager
- Footprint: `packages/boot/plugin-manager/**`, `packages/boot/app-boot/src` (`assertBundlePlatform` only), `packages/util/package-manifest`, `packages/host/plugin-inventory`, `packages/client/ui-plugin-manager/**`.
- Risk: medium (`index.ts` 876 lines from upstream). Apply: Hand.
- Units, in order:
  1. pre-range `b9bea234ce` (part of #5812). `recordPendingBuilds` / `ignoredBuildNames` in `build-approval.ts` and its call site. Prerequisite of #6838.
  2. #6838 (`644eb3158e`) 3/S. Build-script approval for git-hosted packages; refuse `allowBuilds` keys whose URL carries a credential.
  3. #6943 (`7df9a5a93b`) 2/S. SSH transport for self-hosted Git plugins (probes only inside an explicit install). New dependency `hosted-git-info ^9` + types. Guard ruling 3.3.
  4. #6692 (`620a185354`) 2/M. `bundle.platforms` manifest field; unsupported bundles rejected at reconcile. Strip official-bundles, cua, recommendations hunks.
  5. #5245 part (`bf02b08da3`) 2/S. Startup failure `diagnostic` of a plugin row shown in the plugin manager. Strip everything `cua*`.
  6. #7405 (`ac006780c0`) 2/S. "Not running" status for selected bundles whose layer was skipped (UI only; strip backend `listedByDefault`).
- Verify: typecheck and tests of `plugin-manager` (`build-approval.spec.ts`, `git-transport`), `plugin-inventory`, `ui-plugin-manager`.
- AIDLC overlap: status display for the AIDLC bundle; no file overlap.

#### B14 MCP manager and client
- Footprint: `packages/mcp/mcp-client/**`, new `packages/mcp/mcp-manager`, one row in `api/remotes`, one row in `bundle/web-app/cordis.patch.yml`.
- Risk: medium-high (L, new package, behaviour change on tool-name conflicts). Apply: Patch for mcp-client (drift 0-22 lines), new package with renames.
- Units: #7202 (`10551d0e4e`) 3/S first: skip `listResources` when the server lacks the capability (keeps ACP stdout clean); skip the view-tab tooltip half. Then #3372 (`e2f5686a13`) 3/L: settings-driven server fleet, status, probe, startup budget, `${credential:REF}` templates with secret redaction. Guard ruling 3.3. Recheck Cortex browser-use / computer-use MCP launchers against the new `McpToolRegistrationError`.
- Verify: typecheck and tests of `mcp-client`, `mcp-manager`; browser-use and computer-use MCP launcher tests.
- Before: B22 (resource tool flags).

#### B15 Trajectory and Statistics view
- Footprint: `packages/client/ui-trajectory/**` (becomes host + client), new `packages/experimental/client-ui-stats`, one row in `api/remotes`.
- Risk: medium (Cortex-local Timeline/Toolbar/Turn files; 80-210 lines of drift). Apply: Hand for trajectory, new package with renames.
- Units, in order: #6649 (`27c1b4c56f`) 3/M input order after stop and re-send; #7399 (`426c231f73`) 3/S failure output text; #7069 (`50157d0586`) 2/S declared PTC language; #7490 (`bcaa348038`) 2/M fold nested sub-calls; #7086 (`65032e4414`) 3/M live raw tool results (memory-only host service, add only `toolResultsRemote`); #6639 (`037ffa43d9`) 3/L Statistics conversation view (type import from `@cortex/tools`, en + zh locales only, strip inspector-profile and release-script hunks).
- Verify: typecheck `ui-trajectory` (host and client configs), `client-ui-stats`; layout and stats-fold specs.
- AIDLC overlap: none in files; the live tool-result stream is a possible data source for the pane's activity layer.

### Wave 2

#### B16 Session projection API
- Footprint: `packages/session/{session-projection,session-projection-cache,session-stats,session-turn-outline,session-title,working-directory}`, `packages/todo/tool-todo`, `packages/api/session-controller/src/{control.ts,types.ts,list.ts,index.ts}` + `client/sessions/manager.ts`, and the consumer registrations #5966 rewrites in `core/{agent,agent-loop}`, `context/{time-context,tmux-context,agent-instructions}`, `goal/{goal,tool-goal}`, `plan/plan-mode`, `interaction/{permission-presets,user-questions}`, `llm/{llm-retry,token-meter}`, `preset/agent-preset-registry`, `sandbox/sandbox-policy`, `subagent/{subagent,tool-subagent}`, `terminal/terminal-bash`, `deliverables/tool-present`, `experimental/agent-team`, plus the Cortex-local `packages/workflow/{tool-workflow,workflow-effort-guidance}`.
- Risk: **highest of the plan** (347 files upstream, about 100 source files, breaking API). Apply: Hand, in upstream order. **No other host batch runs while B16 runs** (B17 and B21 are disjoint).
- Units, in order:
  1. #6485 (`d9ae93d0c4`) 4/M. Session list returns summary projections only. Sources drift 0. Cortex-local projections declare `summary: false` for large views.
  2. #5966 (`ac71b42560`) 3/L. `register()` returns an awaited `ProjectionHandle`; AgentRegistry owns turn state; readiness races fixed. Strip hunks for absent packages (list in triage-00 row 28).
  3. #6625 (`d07ee15204`) 3/M. Legacy runtime compatibility (callable return value, deprecated registry `stateOf`). Same step as #5966.
  4. #7347 (`fcca540841`) 1/S. `ProjectionHandle.readerFor(session)`; agent-loop uses it.
  5. #7587 (`945006c984`) 4/M. One projection frame per committed event: `onEventChanged`, `SessionProjectionUpdate {sessionId, seq, changes[]}`, `manager.ts` loops over `frame.changes`. Skip `history/*` hunks.
  6. `eb1713f856` (#7754 inside #7734) 3/S. Keep a released projection unit as a predecessor so a later checkpoint is never partial. Apply the idea to the registry as it stands after steps 2-5.
  - Cortex-local migrations inside this batch: `workflow/tool-workflow/src/index.ts:334` awaits the handle; `workflow/workflow-effort-guidance/src/index.ts:90` reads `modelSelection` through its handle or owner service. `integrations/aidlc` and `integrations/progress-board` are NOT touched here: the #6625 shim keeps them working, and the AIDLC build migrates them (section 6).
- Verify: typecheck every touched package (host build order matters: `session-projection` first); tests of `session-projection` (registry, summary, compatibility, unload), `session-controller` (control, list, manager), `agent-loop`, `goal`, `plan-mode`, `permission-presets`, `token-meter`, `tool-workflow`; Workflows Studio and AIDLC integration tests must still pass on the shim.
- After: B04, B06, B07, B11. Before: B18, B19, B24. **AIDLC overlap: direct (projection registration, control frames, session events). Backport first; the AIDLC host is then written once against handles and the new frame shape.**

#### B17 Models settings and request purposes
- Footprint: `packages/llm/llm/src/{types.ts,error.ts,retry-policy.ts,adapter-failure.ts}`, `packages/llm/llm-pi-ai/src/{adapter.ts,index.ts,types.ts,stream.ts}`, `packages/experimental/auto-review/src/index.ts` (one hunk), `packages/compaction/compaction-basic/src/types.ts`, `packages/session/session-title-llm/src/index.ts`, `packages/client/ui-settings-models/**`, `packages/client/ui-model-selection/src/client/ModelSelect.module.css`, new `ui-primitives/src/useRowDragPreview.ts`.
- Risk: medium. Apply: Hand.
- Units, in order:
  1. #7170 (`37c6524818`) 2/S. Typed `LlmRequestPurposeMap`; auto-review calls carry `purpose: 'auto-review'` and the Session id Cortex already sends on conversation requests. Strip upload and llm-deepseek hunks.
  2. #7531 (`548fa6b843`) 1/S. `llm-pi-ai/request-headers` waterfall; no listener ships. Guard ruling 3.3.
  3. #7010 (`7be4511492`) 3/M. Retry policy editor; `LLM_FAILURE_CODES` must list every code Cortex raises (drop the three account/upgrade codes); tolerant read for existing configs with an empty code list or zero delay.
  4. #6300 (`5c4c743ff3`) 2/M. Model picker opens with configured models checked.
  5. #6871 (`926a4580a1`) 2/M. Drag-reorder provider models; move `useRowDragPreview` to ui-primitives. Keep Cortex's loopback-only guards.
  6. #7795 part (`0d9f7f6ed0`) 2/S. Saved API keys: fixed-length placeholder, no copy/cut/reveal, staged removal through `operations.removeCredential`. Guard ruling 3.3.
  7. #7211 (`04b3164a27`) 2/S. Composer model seat collapses to an icon again (`max-width: 360px`).
- Verify: typecheck `llm`, `llm-pi-ai`, `auto-review`, `compaction-basic`, `session-title-llm`, `ui-settings-models`; Models UI restriction regressions (`lockdown.ts` unchanged).
- After: B05, B06, B08, B09. Before: B22 (`llm/src/error.ts`), B23.

#### B21 Files panel search
- Footprint: new `packages/util/ripgrep`, `packages/api/workspace-files`, `packages/fs/tool-fs-search/src/search-core.ts` (+ the `resolveRgPath` move), `packages/client/ui-sidebar-files/src/client/**` (search bar, exclusion settings), icon additions.
- Risk: medium. Apply: Patch after B10's file navigator exists.
- Unit: #7365 (`2d463af8d2`) 3/L. Strip the liveshare hunk and shortcut goldens. Same packaged ripgrep, `--no-config`, names and paths only.
- Verify: typecheck `ripgrep`, `workspace-files`, `tool-fs-search`, `ui-sidebar-files`; glob/grep tests still pass.
- After: B07, B10. Before: B22, B26.

### Wave 3

#### B18 Projection consumers
- Footprint: `packages/llm/token-meter`, `packages/interaction/user-approval`, `packages/context/time-context`.
- Risk: medium. Apply: Patch (written against handles, which now exist).
- Units: #6728 (`a6a5c41b3b`) 2/M token-meter `tokenMeasurement` projection, malformed events isolated; #6816 (`a9dd195400`) 4/S approval policy and turn-open state in a projection (no backward log scan per step); #6498 (`5219b36110`) 2/S clearer approval policy wording, after #6816; #6811 (`1696816d2c`) 3/S browser time zones kept in the projection (stateVersion 3).
- Verify: tests of the three packages; check SDK/minimal compositions that load `user-approval` also have `session-projection`.
- After: B16. Parallel with B19 (disjoint files).

#### B19 Core agent chain
- Footprint: `packages/core/{agent,agent-loop,session}`, `packages/api/session-controller/src/{agent.ts,commands.ts,index.ts,types.ts}` + `client/sessions/lineage.ts`, `packages/acp/acp`, `packages/bundle/headless/src/index.ts`, `packages/sdk/server/src/server.ts` (two small hunks), `packages/interaction/permission-presets`, `packages/subagent/subagent/src/{manager.ts,child-agent.ts}`, `packages/session/{session-title,session-format-v3-to-v4}`, `packages/client/ui-workspace/src/client/tree.ts`, `packages/client/{ui-conversation,ui-model-selection}` (one hunk each from #6298), `packages/experimental/{agent-team/src/roster.ts,client-ui-agent-team}`, `packages/goal/goal-round-driver`, `packages/compaction/compaction-basic/src/index.ts`, `packages/test-support/agent-loop-testkit`.
- Risk: high (session-controller `agent.ts`/`index.ts` differ 280/185 lines; a security-relevant permission-preset timing change). Apply: Hand, strictly in order. **Checkpoint after step 3: if #6298 cannot be merged cleanly, stop the chain there, keep steps 1-3, and port only "layer A" of #7910 (triage-11 row 6).**
- Units, in order:
  1. #6986 (`a677aca248`) 4/S. Series start with an unchanged prompt keeps the surviving system node (`runtime-context.ts:95`). One condition; take the two specs.
  2. #7321 (`a773ebb233`) 3/M. Runtime-context reminders in `<system-reminder>` framing, section-based change detection, stale compaction facts superseded.
  3. #6345 (`09b389cf55`) 4/M. Compact before a model switch; fail with `MODEL_SWITCH_COMPACTION_FAILED` if it cannot fit. Drift 0.
  4. #6298 (`b805300652`) 3/L. Request model determined before pre-step; `modelSelection` becomes a durable projection. Strip webhook, claude-code-mods, tool-terminal, llm-deepseek hunks.
  5. #6619 (`ded424132e`) 3/M. Store-owned Session publication order; permission presets pin facts at `agent/created`. Port `permission-presets/tests/initialization.spec.ts` with it; verify `tool-workflow/src/invariant.ts:166` only reads inside `session/created`.
  6. #6755 (`0d9036150e`) 3/M. Unified Agent initialization and rollback (write-handle leak fix).
  7. #7910 (`e49a941d65`) 4/M. Lifetime signal, no late wakes during teardown, cancel failures contained, subagent closes on agent disposal. Both layers now apply.
  8. #7039 (`92f6c1320b`) 4/M. Ordinary forks are independent sessions. Update the Cortex readers that treat `parentSession` alone as "child of": `experimental/agent-team/src/roster.ts:92,207,389`, `sdk/server/src/server.ts:118`, `session-title/src/index.ts:508`, `session-controller/src/client/sessions/lineage.ts:53` (the AIDLC reader is in section 6). Port the validator hunk with `fork-delivery.spec.ts`.
  9. #7768 (inside `8bd073392e`, the #7798 release-alignment commit, triage-08 row 22; only #7768 is kept) 4/S. Goal round aborted with reason `disposed` only disarms; the goal stays active across restarts. Strip all version bumps.
- Verify: tests of `agent-loop`, `agent`, `session`, `session-controller`, `permission-presets`, `subagent`, `acp`, `bundle-headless`, `goal-round-driver`, `compaction-basic`, `session-format-v3-to-v4`; native subagent smoke tests; privacy/composition regressions.
- After: B04, B06, B09, B16. Before: B24, B25. **AIDLC overlap: direct (agent lifecycle, fork vs subagent, session events). Backport first.**

#### B20 apply_patch
- Footprint: new `packages/fs/fs-patch`, `packages/fs/{fs,fs-local,fs-sandbox,fs-observation-policy,fs-ssh,tool-fs}`, `packages/ssh/ssh/src/helper.ts`, `packages/workspace/workspace-changes`, `packages/client/ui-tool` (diff card, file-mutation row), `packages/core/system-prompt` (section order), `packages/context/agent-instructions/src/index.ts` (`FILE_TOUCH_TOOL_NAMES`), `packages/skill/skill-filesystem/src/index.ts` (`mutationToolName`), two bundle rows.
- Risk: high (new write tool). Apply: Patch with renames (drift 12-72 lines per file).
- Units: #6747 (`92e8a6f604`) 4/L, then #7559 part (`847c738e1f`) 3/S (prompt wording kept from #6747; guard ruling 3.3), then #7714 (`e74ab10d10`) 2/S row summary links edited files.
- **Default in this batch: `applyPatch: false` in `bundle/base` and the standard preset** (upstream also ships it off at master). Keep `packages/fs/fs-patch/LICENSE` (Apache-2.0) and add it to the notices.
- Verify: `fs-patch` parser/applier tests, `tool-fs` apply-patch tests, `fs-sandbox` fence tests, `fs-observation-policy` tests (`fs/delete-intent`).
- After: B06, B07, B16, B03. Before: B26. **AIDLC overlap: the kit guard mapping for `apply_patch` (section 6) must exist before the default is flipped.**

#### B22 Tool registry polish and error identity
- Footprint: `packages/core/tools/src/{index.ts,ptc.ts}` (+ new `error-codes.ts`), new `packages/util/error`, `packages/llm/llm/src/error.ts` (re-export), `packages/jobs/jobs/src/error.ts`, `packages/terminal/terminal/src/index.ts`, `packages/guard/repeat-tool-reminder`, and one-line flags in `extensions/tool-cordis` tools, `fs/tool-fs-search`, `jobs/tool-jobs`, `mcp` resource tools, `schedule/schedule/src/tools.ts`, `subagent/tool-subagent-control/src/list-agents.ts`, `subagent/tool-subagent` list-models, `experimental/tool-agent-team`.
- Risk: medium (hand re-application to the tools monolith). Apply: Hand.
- Units: #8085 (`2c37d513ed`) 4/S `isConcurrencySafe` on `cordis_inspect_list/query`, `glob`, `grep`, `job_list` (not `job_output`), MCP resource list/templates/read, `schedule_list`, `list_agents`, `list_subagent_models`, `team_task_list/get`; #7770 (`b0dd2f044e`) 3/S run_code nested tool-call allowance (`maxSubCallsPerMinute`) in `ptc.ts`; #7330 (`e72d36764e`) 3/S caller cancellation classified as aborted at `ptc.ts:720`; #7966 (`7f98d178d1`) 3/M structured error identity and the new `@cortex/error` package.
- Verify: `core/tools` tests, `agent-loop` tool-call tests (parallel pool, ordered post-execute), `jobs`, `terminal`.
- After: B04, B05, B07, B12, B14, B17, B21. Before: B26.

#### B23 Client follow-ups: narrow layout, viewport, theme tokens
- Footprint: `packages/client/ui-layout/**`, `packages/client/ui-sidebar/**`, `ui-primitives/src/{HoverCard.tsx,Menu.tsx,Menu.module.css,useModalLayer.ts,useAnchoredPosition.ts,focus.ts,UserMessageBubble.*,use-clipboard-copy.ts,SearchBlock.tsx,TerminalBlock.tsx}`, `ui-dockkit/src/components/TabPanel.tsx` (one hunk), `ui-sidebar-right/src/client/shell/{ExpandButton.*,SidebarRight.module.css}`, `ui-model-selection/src/client/ModelSelect.tsx`, `ui-settings/**`, `ui-settings-general/**`, `ui-theme/src/**` (CSS and font rows), `ui-schedule` CSS, `ui-permission-presets` CSS, `ui-user-questions/src/client/QuestionReplyView.*`, `ui-chat/src/client/chat/{MessageItem.*,MessageIconActions.tsx}`, `ui-conversation` composer seat CSS.
- Risk: medium (wide, mostly CSS). Apply: Hand.
- Units, in order:
  1. #6888 tokens (`0f9a7601ce`) 2/M. Only the additive alias-token block in `design-platform.css`; module replacements go to B27. Check the brand-named static token before using `--dsw-alias-toast-action`.
  2. #6669 (`e98d49d094`) 2/M. Settings and task fields reflow on narrow screens.
  3. #6724 (`ee95ae7ced`) 2/S. Settings nav hover visible in dark theme. After #6669.
  4. #7356 (`3b432c3f40`) 1/S. Stacked font-family rows on narrow widths.
  5. #7624 (`516ca64acb`) 2/S. `settings.section.icon` slot.
  6. #6672 (`7bcc2cf8e1`) 2/M. Left sidebar becomes a drawer on narrow widths; focus restoration in HoverCard/Menu.
  7. #7478 (`087aacf33a`) 1/S. Narrow-width polish (frame, sidebar header, pin action).
  8. #7556 (`6397b4e59c`) 2/S. Right-sidebar expand button stays mounted on mobile; port the small `isMobileDevice()` helper from #6664 into `focus.ts` (the rest of #6664 is not taken).
  9. #6666 (`5f01833f80`) 2/M. Floating panels and menus follow the visual viewport. Strip session-inspector.
  10. #6362 (`0778dec09f`) 2/M. Answered question batches as shared message bubbles; apply the bubble swap to Cortex `MessageItem.tsx:222`; import PTC event types from `@cortex/tools`; delete `use-copy-feedback.ts`.
  11. #7591 (`8c2f5d85b2`) 2/M. Stable docked composer seat. First check the flicker reproduces in Cortex; port the CSS ideas only.
- Verify: typecheck all touched client packages; `sidebar-right-styles`, layout, menu and tooltip client specs; a narrow-width screenshot pass of the web client after the wave.
- After: B08, B09, B10, B11, B17. **AIDLC overlap: `AppFrame`, `SidebarRight.module.css`, `ExpandButton` and the theme tokens are pane surroundings; finish before pane work.**

### Wave 4

#### B24 Session controller prompt path
- Footprint: `packages/api/session-controller/src/{commands.ts,continuation.ts (new),media-references.ts,types.ts}` + `client/{contract/*,sessions/session.ts,sessions/service.ts}`, `packages/attachment/{attachment,attachment-local}`, `packages/client/file-upload/**`, `packages/client/ui-attachment/**`, `packages/client/ui-conversation/**` (InputBar, hub, facade, service, historical images), `packages/client/ui-chat/src/client/chat/{use-chat-viewport,use-chat-navigation,use-chat-scroll,ChatView}*` + TurnTriggerNodeView, `packages/client/ui-tool` image rows, `ui-primitives` markdown `api/file` URL hunk.
- Risk: high (`commands.ts` 261 lines from upstream; composer facade 481). Apply: Hand, in order.
- Units:
  1. #7853 (`f1b3487a51`) 4/S. Incremental per-Session prompt-receipt cache; no duplicate message on a retried send.
  2. #7358 (`2cee373847`) 4/L. Continue after a failed turn: `conversationContinuation` projection (registered with an awaited handle), `retry` source set in `commands.ts prompt()` when content is empty, retry button, "retry" receipt. Strip `principal`. Live check on the rig that an empty-content user message is accepted by the the test model gateway route.
  3. #7021 (`7bc30c4cba`) 3/M. Stored images read by complete reference. Guard ruling 3.3 (membership memo).
  4. #6831 (`8a6f773867`) 2/L. Composer images upload as soon as they are added. Guard ruling 3.3 (limits).
  5. #5610 (`2d130c7e61`) 3/S. Overwritten local Markdown images reload (stat first, 302 to `?v=`, per-mount `load` param). Guard ruling 3.3.
  6. #7472 (`7053f882a8`) 1/S. Fork title suffix skips numbers already used.
  7. #8019 (`336084d461`) 3/L + tests from #8093 (`85efe6f18b`). Earlier history preloaded with explicit consumption intent; `historyLoadStatus` in the snapshot.
- Verify: `session-controller` tests (commands, continuation, media-references, sessions), `attachment*`, `file-upload`, `ui-conversation` input specs, `ui-chat` viewport specs; live continuation test on the rig.
- After: B03, B08, B11, B16, B19. Before: B26. **AIDLC overlap: the pane's "Continue" control reuses the `conversationContinuation` projection; the mini chat sits on the same composer code. Backport first.**

#### B25 SDK
- Footprint: `packages/sdk/{protocol,server,client}`, `python/sdk/src/cortex_harness`, `packages/bundle/{sdk-app,sdk-minimal}`, new `packages/deliverables/deliverable-file-references`, `packages/schedule/schedule/src/index.ts` (resolve-agent waterfall), `packages/client/ui-deliverables/src/index.ts`, `apps/cli/tests/profiles/sdk/keyless-smoke.e2e.ts`.
- Risk: medium-high (7 source files conflict). Apply: Hand.
- Units, in order: #6369 (`7d656c0511`) 3/S sdk-minimal mounts the session checkpoint policy (one row); #6523 (`4fbe6e3f42`) 3/M internal approvals delegated to the stdio client (opt-in per connection, owner-scoped, one-shot); #6351 (`b88a1c2d14`) 2/L desktop tools, model context and native user questions for SDK hosts (no separate `tool-schedule` row; strip inspector bootstrap hunks); #6898 part (`1276a8e13a`) 2/S only the keyless smoke test fix for concatenated zstd frames.
- Verify: `sdk-server`, `sdk-client`, `sdk-protocol` tests, Python SDK unit tests, the keyless smoke e2e.
- After: B12, B19. AIDLC overlap: none in files; useful for the live-test driver.

### Wave 5

#### B26 Structured error codes
- Footprint: `packages/subprocess/*`, `packages/terminal/*`, `packages/shell/{shell-env,tool-bash,tool-pwsh}`, `packages/jobs/jobs-local`, `packages/sandbox/{sandbox,sandbox-policy,sandbox-windows-acl}` (error types only), `packages/session/working-directory`, `packages/fs/{fs,fs-local,tool-fs,tool-fs-search,tool-str-replace-editor}`, `packages/attachment/*`, `packages/deliverables/tool-present`, `packages/lsp/{lsp,lsp-stdio,tool-lsp}`.
- Risk: medium (two L units over many packages, mechanical). Apply: Patch where files are near the pre-image, Hand elsewhere.
- Units: #8053 (`74ae5f0da9`) 3/L shell, terminal, subprocess, sandbox, jobs, working-directory (every check kept, one stricter cwd rule); #8006 (`b43fcce60e`) 3/L fs, read_image, str-replace-editor, present, attachment, LSP, plus the LSP "capabilities from the handshake" fix.
- If time is short, take only the LSP handshake fix and the "classify only errno spawn failures" fix and leave the rest.
- Verify: tests of each touched package; sandbox escalation tests must show no weakened path.
- After: B03, B04, B06, B20, B21, B22, B24.

#### B27 Low-value sweep (optional, any order, skip freely)
- #6791 (`2839c53971`) sentence-case English copy in 11 packages; #6610 (`829c2d3913`) schedule empty-state illustration and illustration tokens; #6662 (`89b9e5b1e8`) Safari button outlines (strip `ui-settings-account`); #6394 (`dd466092de`) browser-use test flake fix; #7425 (`08c061f8a7`) inspector snapshot budget crash; #7848 (`50b159af26`) Perl highlighting patch (only if its spec passes on Cortex's `@shikijs/langs`); #7552 (`ce7073d512`) worker runtime ESM live bindings (two new dependencies); #7363 (`979f608f53`) bare URLs end before non-ASCII punctuation (two pnpm patches); #7502 zod part (`82582b7b40`) align zod, never the Stagehand bump; #6482 (`85a17ec9af`) gateway WebSocket compression, default `'none'`; #7979 part (`46f423f5a8`) Gemini protocol for hand-declared routes, `baseURL` required, no UI; #6658 part (`cc724905a2`) PWA `display: standalone` and PNG MIME with Cortex icons; #7787 (`a9b2873303`) macOS Paste and Match Style; #6978 part (`5c9029b57e`) `syncBuiltinESMExports()` after the PTC env clear; #6888 module part, literal → token replacements where the old literal still exists.
- Footprint: scattered single files; run after everything else so nothing conflicts.

### Wave 6: integrator checklist
1. Audit result for pi-ai 1.3.0 recorded (pass, or the fallback taken).
2. `pnpm install` with scripts disabled as the repository does; lockfile regenerated once.
3. Regenerate `tool-cordis` api-catalog, slot catalog, `workflow-ptc` guest source, persistence catalog and schema docs (records re-chained onto the Cortex tip), config catalog.
4. Host build, then client build; fix fallout.
5. Privacy and composition regressions, Models UI restriction tests, native subagent smoke tests, the telemetry-name guard (widened in cortex.3) over the new code.
6. Grep gates over the diff: no `api.deepseek.com`, no `productAnalytics`/`track(`, no `npmmirror`, no `readStored`, no `masked`, no `DSH_`/`dsh-` leftovers in shipped strings, no new `fetch(` to a non-loopback host outside user-configured routes.
7. Live smoke on the rig (`aidlc-rig/RIG.md`, port 3090, the test model gateway `deepseek/deepseek-v4.1-flash-1017`): a tool-heavy turn, a steer during `job_output wait`, a forced provider failure then Continue, a model switch with compaction, a subagent run, an AIDLC run on the legacy projection shim.
8. Docs (section 8).

---

## 6. What the AIDLC build owns (after the backport lands)

These touch `integrations/aidlc`, `integrations/progress-board`, the pane and its projections. They are deliberately not in any backport batch, so the AIDLC work writes each file once.

| From | AIDLC-side change |
|---|---|
| #5966 / #6625 (B16) | Rebuild `integrations/aidlc/src/host.ts` on awaited handles (`register` at :208, `stateOf` at :102; the read of another domain's `turnBoundary` at :105 goes through that owner's handle or service). Migrate `integrations/progress-board/src/host.ts:41` the same way. Remove reliance on the deprecated shim. |
| #6485 (B16) | Large AIDLC projections (plan, tasks, gates, team graph) declare `summary: false`; check `progress-board/src/board.ts` reads `todos` from the opened session. |
| #7587 (B16) | Pane code that listens to the control stream uses `{sessionId, seq, changes[]}`. |
| #7039 (B19) | `integrations/aidlc/src/host.ts:119` treats a session as a child only when `origin === 'subagent'`, not on `parentSession` alone. |
| #6747 (B20) | `integrations/aidlc/src/core.ts` `mapToolCall` gets an `apply_patch` case (one guard verdict per affected path; any deny denies the call; an unparseable patch is judged as a write to the workspace root). `progress-board/src/board.ts` `describeTool` gets a phrase. Then, after a live test on Flash 1017, flip `applyPatch: true` in `bundle/base` and the standard preset. |
| #6450 (B06) | AIDLC and orchestrator-relay messages keep a non-`user` source kind. |
| #7415 (B06) | If the AIDLC state folder lives outside the workspace, register it with `registerWritableRoot` from first-party code only. |
| #6052 (B04) | Orchestrator waits on agents need their own steer release (upstream released only `job_output`). |
| #7830 (B08) | Decide per injection whether AIDLC text travels as Context (now a visible "Injected context" row) or as pane/projection state; add `context` to Cortex-local `ProcessActivity` maps. |
| #6193 (B01) | Pane code does not use a return value from `ctx.throttle/debounce`. |
| #7733 (B01) | The pane's client plugin is optional at boot; its failure shows a notice, never a blank client. |
| #6759, #5961, #6830, #6891 (B10) | Pane mounts as a right-sidebar tab using `destination`, `panel.isFloating`, `hide(tabId)`; no change to the dock or sidebar core should be needed. |
| #6628 (B09) | AIDLC run badge in `sidebar.session.row.trailing`. |
| #6650, #5609 (B11) | Gate approvals use the approval card and the question composer. |
| #7358 (B24) | Pane "Continue" control reads `conversationContinuation`. |
| #7713 (B11) | Mini chat composer registers file intake with its own `occurrence`. |
| #7932 (B10) | Agent tree reads child catalogs with the `prepareCatalog` pattern. |
| Team rework (not taken) | Build the live agent diagram on Cortex's current `subagent` projections and a Cortex-own activity projection (`maps/runtime.md` section 7), not on `agentTeam`. Short agent names (the idea of #7697, `names.ts` is 113 self-contained lines) can be re-implemented on Cortex's manager if the design wants them. |
| Pane CSS rules learned upstream | `@media (hover: hover)` for hover affordances (#6673), no `:has()` without a subject (#8126), popovers on CSS anchors directly (#7700), scroll viewport marked `data-window-drag-exclude` if macOS desktop ships (#7642). |

---

## 7. Deliberately not taken

About 270 of the 471 units. Nothing here was dropped silently; the most valuable-looking ones are named with the reason.

### 7.1 Refused on policy (40 units by the shard counts, plus the Forge followers filed as not applicable)
| Group | Examples | Why |
|---|---|---|
| Hosted DeepSeek APIs, web search, web fetch | #6381, #6354 (also deletes an SSRF guard), #5263, #7022, #7565, #7868, #7322, #7419, #7614, #6944 half of #6991, #7027, #8157 | Sends prompts or data to a vendor service; web grounding is removed from Cortex. |
| Accounts, notifications, credits | #7550, account halves of #6792 | Account services are excluded. |
| Telemetry, analytics, fingerprinting | #6799 (entry analytics), `trackEntryClick` hunks in #7337, **#8225 (profile name in every provider User-Agent)** | Identifiers and tracking. |
| Session sharing over a relay (Liveshare) | #6748, #6749, #7543, #7899, #7564 body | Session upload and hosted relay. |
| Updater, release feeds, publishing | #6560, #6711, #7495, #7844, #7864, #7884, #7883, #7951, #7636, #7446, #7420, #7326, #7317, #6465 | No updater or publishing in Cortex. |
| Plugin promotion and remote market | #6631, #7034, #7071, **#6279 (plugin detail documents: reads READMEs from npm CDNs and a regional mirror, loads remote images)** | Remote market, mirrors, vendor promotion. |
| Loosened guards | **#6795 (agent may install Host plugins in standard mode)**, **#7695 (stored API keys readable by the browser)**, the refused hunks listed in 3.3 | Weakens security. |
| Code-host integration with automatic egress | **#5960 Forge (looks up and polls GitHub after every observed `git push`)** and its 20+ followers | Unprompted network use with the user's GitHub account. A user-triggered, off-by-default PR panel could be reconsidered later as Cortex-own work. |

### 7.2 Valuable, but too entangled with work Cortex never imported (deferred epics)
Each is a possible future project; none blocks the owner's goals.

| Epic | Units that wait on it | Value seen | Why not now |
|---|---|---|---|
| **Team redesign and subagent naming** | #7504 (917 files), #7519, #7697 (short agent names, value 4), #7195 (needs pre-range #5923), #7773, #7772, #7986, #7796 team half | Stable agent names and ids, wait status, settlement attribution | Sits on four unimported upstream stacks; the pane is a full redesign, so upstream's Team UI would not be reused. The agent diagram is built on Cortex's own projections (section 6). |
| **Tool executor split and step-time tool gating** | #6539, #6024 (conditional tool activation, value 3) | Hidden tools cost no schema tokens; AIDLC tools could appear only when relevant | The PTC half cannot apply without persistent PTC; B22 hand-ports into the monolith, and a split under it would redo that work. The final design does not use step-time gating. |
| **Persistent PTC** | pre-range #5035, #6688, #6763, #7579, #8014, #8180, #8154 (explicit `inspect` output, value 3), #8202, #8257, #6978 full | Stateful code mode; less output dumped into context | Nine units on a runtime Cortex never had. |
| **Schedule rewrite** | #6189, #7567, #7780, #7925, #7702 | Standalone host tasks, RRULE/cron | Whole-subsystem catch-up; not needed for AIDLC. |
| **Chat flow rework** | pre-range #5305, #6020, #5982 part, #6158, then #6321, #6312 (keep every reply visible when a turn folds, value 3), #6519, #6638, #7427 | Smoother long transcripts | About 6k lines of pre-range rework first. |
| **Composer facade rework** | #6426 (show a sent message only after the Host accepts it, value 3), #3206 (rich-text quotes) | Fewer phantom echoes | 500-1800 lines of drift; #7853 (taken) removes the duplicate-message half of the problem. |
| **Context menus** | #6951 (value 2, L), #7569, #7896, the context-menu halves of #6759 and #8001 | Right-click menus on files, sessions, messages | Adds two privileged desktop IPC channels that need hardening; the pane does not need it. Good candidate for a later release. |
| **Agent terminals in the sidebar** | #6699 (value 3, L) | Watch agent-run dev servers and take over | Needs the terminal bundle Cortex removed, and upstream lets the model read the user's own terminals by default (must be off). Worth a separate decision. |
| **Session controller split** | #7154 (passive follow, `observeState`, `wait`), #7003, #6792, #6486 | Observing a subagent without activating it | Built on remote access, which Cortex does not have; the pane gets its data from projections. |
| **Entry customization and left sidebar rework** | #6697 part b, #6883 half of #6991, #7207, #7337, #7089 | Pins and More menus | Needs a package Cortex lacks; left sidebar only. |
| **Framework sync** | #6210 (Cordis rc.11), #6220 (Loader rc.8, Include journal) | none direct | High conflict risk, no user benefit; later ports must adapt to Cortex's 4.0.4 fiber API. (#7701, `d3f7b8abe7`, was first filed here by mistake: it is a follow-up of #6485 `summaryKeys` and was TAKEN inside B16 on 2026-11-15, code only; its docs half, version guide, forge-session change and coverage-config lines were not ported.) |
| **Worktree reclaim on archive** | #7403, #8152 | Cleans up worktrees of archived sessions | Needs the newer worktree service (`restore`, creation records). |
| **CSS anchor positioning** | #7700, #7832 | none direct | API-breaking, 91 files; new pane popovers use CSS anchors directly instead. |
| **Others** | #6955 SDK slash commands (needs pre-range `session/resume`), #6584 desktop startup diagnostics (needs the boot rework), #6586 `hoc` slot and #7928 keyed fences, #7689 Python executable packaging, #6633 dsh-doc skill and three followers, #7300 / #7871 native Office tools (need a vendor-built engine bump: owner decision) | low to medium | Named dependency missing. |

### 7.3 Low value for the cost (could be taken later without harm)
#6174 plugin version list (two automatic registry lookups to strip, 554 lines of drift); #6618 plugin assets by URL (5 loader/build conflicts, Cortex inlines one PNG); #6673 touch CSS sweep (113 files, phone only); #6664 mobile composer (needs a lexical patch); #6615 image drag-out (new privileged IPC plus a hover fetch to remote hosts that must be removed); #6895 themable icon sprite (rewrites the icon file); #7933 atomic batch append (no caller anywhere upstream); #7564 `allowH2` option (no Cortex caller); #7642 macOS drag regions; #7463 install-failure argv record (nothing displays it); #6568 1M default context for unsized models (unsafe direction for local gateways; set explicit sizes on the the test model gateway test route instead).

### 7.4 Not applicable (the rest, about 150 units)
- macOS and new CUA family (`experimental/cua*`, 30+ units, including the Windows helper #8161): Cortex ships its own computer-use provider; importing the family would be a separate project.
- Forge UI followers, plugin market, official bundle catalog, recommendations UI: packages absent.
- CI, release, version bumps, snapshots, contributor docs and skills, test-only changes (about 60 units).
- Non-English locales (#6796, #6850, #6980, #7007, #7792): Cortex is English.
- Net-zero pairs: #6530/#6592, #6538/#6936, #6959/#6966, #6993/#7105, #7362/#7368, #7423/#7609, #5440/#6722, #6418/#6738, #7413/#7430, #4484/#7629, #7695/#7775.
- Already in Cortex: #7769 (Team policy wording), #7629.

Ideas worth remembering that are not ports: retry an oversized compaction summary with a smaller prefix (#6993, reverted upstream); the composer `prefill` facade (#7423, reverted); `section-reach.ts` and `toolbar-fold.ts` from Forge as pane design references; the upstream UI design review cases (`docs/ui-design-review-cases.md`).

---

## 8. Docs to update at the end (checklist)

- [ ] `docs/cortex-upstream-sync.md`: new "Selective backports" paragraph for `0.2.0-rc.2.cortex.4` naming the source (`origin/master` `e8f7b93a34...`, after `dsh-v0.2.2-rc.2`), what was selected, and that `upstream.json` keeps the `0.2.0-rc.2` baseline.
- [ ] Same file, "Excluded services": add the new exclusions (Forge code-host integration, Liveshare, plugin recommendations, stored-key read-back and masked previews, profile name in the User-Agent, agent-initiated plugin installs, MCP `servers` writable only by the owner).
- [ ] Same file: record every guard ruling of section 3.3 as kept Cortex behaviour (observation policy on, link allowlist and UNC rejection, attachment membership, `no-store` file responses, conditional `LUA_TOKEN`, WebSocket compression off, relative path in copied Markdown).
- [ ] Same file, "Upgrade actions": install picks up the pi-ai 1.3.0 patch (if the audit passed) and the new patches; host before client build unchanged.
- [ ] Same file, "Verification scope": what the live smoke covered and what was not certified.
- [ ] `docs/cortex-releases.md`: no rule change; add `0.2.0-rc.2.cortex.4` as the worked example of a third partial backport if examples are kept current.
- [ ] New upgrade guide `docs/upgrade-guide/v0.2.0-rc.2/cortex-backport-4/guide.md` (same folder style as `cortex-local-improvements`), covering:
  - [ ] Projection API: `register()` is awaited and returns a handle; registry `stateOf(session, key)` is deprecated (shim present); control frames carry `changes[]`.
  - [ ] `ctx.throttle` / `ctx.debounce` return `void`.
  - [ ] Subagent tools: `modelSelection` / `modelDiscovery` config split; `reasoning_effort` needs provider and model.
  - [ ] Forks are independent sessions (`origin: 'subagent'` marks children); ACP resume and headless accept forks.
  - [ ] `apply_patch` exists, off by default; hooks written for `edit|write` do not see it.
  - [ ] Retry policy validation (at least one retryable code, delays above zero) and the tolerant read.
  - [ ] `user-approval` now needs `session-projection` in the composition.
  - [ ] Agent instructions: separate budgets, total can reach twice `maxBytes`.
  - [ ] `~` expansion in file tools; a workspace folder literally named `~` needs `./~/`.
  - [ ] Model-switch compaction and `headroomTokens` for small windows; `maxRequestImages`.
  - [ ] MCP manager settings and `${credential:REF}` templates; tool-name conflicts now close the connection.
  - [ ] Headless flags `--permission-mode`, `--approval-policy`, `--add-dir` (Windows limitation), `CORTEX_PERMISSION_MODE`.
  - [ ] Loader `.cordis/resolve.mjs` helper in the config's package scope (if #6207 was taken).
  - [ ] Context injections are visible rows in chat.
- [ ] `THIRD_PARTY_NOTICES`: `fs-patch` (Apache-2.0, derived from Codex), `micromark-util-decode-string`, `hosted-git-info`, and any sweep dependencies taken.
- [ ] Package READMEs touched by behaviour changes (English only): `tool-jobs`, `subagent`, `user-approval`, `sandbox-windows-acl` feature note, `llm-pi-ai` (request headers leave the machine; leading-status limitation), `mcp-manager`, `fs-patch`.
- [ ] `docs/config-catalog` regenerated; persistence-change records re-chained and the catalog regenerated.
- [ ] `integrations/aidlc/README.md`: updated by the AIDLC build, not here; it must mention the `apply_patch` guard mapping.
- [ ] `SECURITY-AUDIT.md`: no claim change; add a dated note that this backport was reviewed unit by unit for egress and guards (point to `cortex-next/upstream`).
- [ ] Release step (owner): `pnpm run release:cortex 0.2.0-rc.2.cortex.4 --dry-run`, then the real run, `pnpm run release:verify --family cortex`, tag `cortex-v0.2.0-rc.2.cortex.4`.

---

## 9. Batch index

| Id | Title | Wave | Units | Risk | Touches AIDLC-adjacent files |
|---|---|---|---|---|---|
| B01 | Foundations: vendored Cordis, tooling, boot | 1 | 15 | medium | boot only |
| B02 | Desktop shell | 1 | 6 | medium | no |
| B03 | Host small fixes | 1 | 10 | low | no |
| B04 | Subagent, jobs and shell notices | 1 | 7 | medium-high | subagent projections |
| B05 | LLM core and pi-ai adapter | 1 | 8 | medium-high | no |
| B06 | Sandbox, headless Auto review | 1 | 4 | high | message source rule |
| B07 | File tools quick wins | 1 | 6 | low | no |
| B08 | Markdown, primitives and chat rendering | 1 | 19 | medium | chat activity maps |
| B09 | Workspace rows and left sidebar | 1 | 8 | medium | row slot |
| B10 | Dock kit, right sidebar, files, preview | 1 | 16 | high | **yes: pane framework** |
| B11 | Questions, approvals, goal bar, composer | 1 | 12 | medium | **yes: gates, mini chat** |
| B12 | Storage and schedule | 1 | 2 | medium | no |
| B13 | Plugin manager | 1 | 5 (+1 prerequisite) | medium | no |
| B14 | MCP manager and client | 1 | 2 | medium-high | no |
| B15 | Trajectory and Statistics view | 1 | 6 | medium | no |
| B16 | Session projection API | 2 | 6 | highest | **yes: projections, control frames** |
| B17 | Models settings and request purposes | 2 | 7 | medium | no |
| B21 | Files panel search | 2 | 1 | medium | right sidebar files |
| B18 | Projection consumers | 3 | 4 | medium | no |
| B19 | Core agent chain | 3 | 9 | high | **yes: agent lifecycle, forks** |
| B20 | apply_patch | 3 | 3 | high | **yes: kit guard mapping** |
| B22 | Tool registry polish and error identity | 3 | 4 | medium | no |
| B23 | Client follow-ups: narrow layout, viewport, tokens | 3 | 11 | medium | **yes: layout, sidebar CSS** |
| B24 | Session controller prompt path | 4 | 7 | high | **yes: continuation, composer** |
| B25 | SDK | 4 | 4 | medium-high | no |
| B26 | Structured error codes | 5 | 2 | medium | no |
| B27 | Low-value sweep (optional) | 5 | 14 | low | no |

Firm takes: 184. Optional: 14. Total: 198.
