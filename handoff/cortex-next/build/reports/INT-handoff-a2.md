# INT-handoff-a2: integrator pass (hand-off, attempt 2, 2026-11-15 17:14 to 17:35)

Free C: 17.9 GB at start, 14.3 GB at the end (floor 3 GB, ok). Node v22, pnpm from node_modules\.bin. No rig lane, no lock, no e2e, no browser, no scenario, no model call.

Result: GREEN. The four failures of INT-handoff-a1 are fixed in the tree and every step now passes; what is left is the known environment set only.

## What changed since a1 (5 files, 17:06 to 17:10)
- `integrations/aidlc/src/host/loop/guard-lines.ts` (new, node-free) and `loop/cards.ts:10` now imports `guardReasonLines` from it: a1 failure 1 (A11 blocker) fixed, `integrations/aidlc` builds, `lib/client.js` and `lib/client.dev.js` are current (17:17).
- `apps/cli/tests/aidlc-host-seam.types.ts:54` has `isSeeded?: boolean`: a1 failure 2 (A23) fixed.
- `packages/client/ui-chat/tests/process-groups.client.spec.ts` uses `status: 'settled'`: a1 failure 3 (B08) fixed.
- `packages/client/ui-user-questions/tests/QuestionReplyView.client.spec.tsx` no longer passes `options`: a1 failure 4 (B11) fixed.

## Step 1: integrator items
No new integrator item since a1 (only requests/A11.md changed after a1, items 77 to 81, none for the integrator). No dependency row requested, so no install.
Open, not integrator, not blocking: requests/A11.md item 81 (A10): `src/host/guards.ts:1140` still holds its own copy of `guardReasonLines` beside the new `loop/guard-lines.ts`; A10 should replace the copy with a re-export so there is one cut rule. Both copies pass the suites today.

## Steps 2 to 5 (all exit 0)
- `build:lib:host` (tsc -b tsconfig.host.json 0 errors, tsdown, desktop bundle), `build:lib:client` (tsc -b tsconfig.client.json 0 errors, tsdown), `build:web`, `build:integrations --skip-install` (memos, memos-brain, progress-board, aidlc all built).
- Catalogs: the sources of every catalog are unchanged since the a1 regeneration, and all `--check` gates pass on the current tree: verify-tsconfig-paths, persistence-catalog, cordis-inspect-catalog, tool-catalog, workflow-guest, config-catalog, plugin-packages, dependency-catalog, session-format-catalog, doc-graphs, module-graph, third-party-notices, client-catalog, cordis-catalog, cordis-api. Also exit 0: verify-plugin-record-callers, verify-default-product-isolation, constraints, verify-package-readme-model-experience, verify-type-equiv, verify-persistence-changes.
- `npm run typecheck` in integrations/aidlc, progress-board, memos-brain: exit 0.

## Step 6: suites
| Suite | Result |
|---|---|
| aidlc `test:suites` | 1754 tests, 1751 pass, 0 fail, 3 skipped (symlink EPERM, known) |
| aidlc `test:client` | 196 / 196 |
| progress-board | 17 / 17 |
| memos-brain | 15 / 15 |
| memos (vitest) | 227 tests, 224 pass, 3 skipped, 0 fail |
| vitest `packages/client/ui-chat`, `packages/client/ui-user-questions` (the two packages whose specs were fixed) | 54 files, 838 / 838 |
Not repeated (unchanged since a1, results stand): ui-plugin-manager, web-app, optional-bundles (1114 / 1114 with the two above), app-boot and plugin-manager symlink EPERM pair, assembly-test-client 5 (memos-brain client import, since wave 1).

## Step 7: grep gates (all added lines of `git diff HEAD` plus untracked files, 388,609 lines, lib and lockfile excluded)
- 0 lines: `api.deepseek.com`, `productAnalytics`, `npmmirror`, `DSH_`, `openrouter.ai`.
- `track(`: 47 lines, all the local promise tracker (`this.track(...)` in aidlc `host/campaign/host.ts`, `host/loop/loop.ts`, `pane/components/full/rescue.ts`, `lifecycle.track` in two test files); no analytics.
- `readStored`: only `readStoredEvents` in `packages/core/agent-loop/tests/resume.spec.ts` (test helper).
- `masked`: prose only (docs, comments, README text about masking secrets and paths); no masked key preview.
- `dsh-`: upstream tag name `dsh-v0.2.2-rc.2` in release docs, the persisted literal `dsh-session-title-llm` in persistence schema snapshots, and the third-party package name `@michengai/dsh-skills-manager` in a desktop test; no shipped UI string.
- `fetch(` in non-test code: `integrations/aidlc/src/client/index.ts:75` (the pane's same-origin state fetch), `apps/desktop/scripts/aidlc-kit-unpack.mjs:323` (`http://127.0.0.1:<port>/json/list`) and `:367` (same-origin path inside the page), `integrations/aidlc/scripts/build-dev.mjs:87` (a token list the build uses to refuse network calls). No fetch to a non-loopback host. No new XMLHttpRequest, WebSocket, EventSource, undici, axios or node http/net/dns/tls outside the vendored `web-tree-sitter` files and those two scripts.
- Maker names: only in the vendored AIDLC kit (`integrations/aidlc/kit/**`, adapter data), the neutralising tables and their tests (`src/snapshot/neutral.ts`), and upstream provider-adapter tests; none in Cortex UI text.

## Step 8: rig tests
`aidlc-rig` `node --test test/*.test.mjs`: 305 / 305 (the host seam mirror test passes).

## Failures left (pkg none, environment)
- `packages/boot/app-boot/tests/linked-resolution-matrix.spec.ts` (file unmodified): run alone with a 570 s limit, 2312 cases passed, then case `M2052 placement single-pnpm react runtime=true declarations=5 copies=10 importer=source` hit `Error: Test timed out in 5000ms` and the fork ended (`Worker exited unexpectedly`); 2487 cases not run. a1 stopped at a different point (2756 passed). A per-case 5 s limit on a file-system-heavy fixture on this disk, no assertion failure; the company team should run it on their machine.
- Symlink EPERM (aidlc 3 skipped; app-boot 2 from a1), assembly-test-client 5 (from a1), verify-md-links absent-folder targets (from a1).

## Housekeeping
No source file edited by the integrator in this pass. Scratch (`scratchpad\inth2`) and the two `cortex-linked-matrix-*` temp folders of the stopped matrix run deleted. No process of mine remains.
