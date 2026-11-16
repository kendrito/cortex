# Owner decisions for the build (2026-11-13)

Answers given by the owner in chat on 2026-11-13, plus the plan defaults (MASTER-PLAN.md section G) he did not change.

1. Rust and C++ compilers: INSTALLED 2026-11-13 by the orchestrator at the owner's request (rustup + Rust 1.100 GNU target, GCC 16.2 MinGW-w64). Paths, the PATH note and the json11 build flag are in build\TOOLCHAIN.md: read it before any Rust or C++ step. (Earlier text: the owner would install them himself before wave 8.) Plan for the full live C++ to Rust loop (L5 with toolchains). Cortex installs nothing. Re-check `where cargo rustc g++ clang++ cl` at the end of wave 7; if still missing, ask the orchestrator to remind him.
2. Kit licence notice: default (ship MIT text naming "AIDLC contributors", list it in third-party notices).
3. Workspace without AIDLC files: default (one "Set up AIDLC and continue" consent before the first lifecycle file is written).
4. Backport gates: default (pi-ai 1.3.0 tarball audit before install; apply_patch on only if L13 passes all four cases).
5. Desktop app: IN SCOPE (owner: "Fix desktop too"). A22 repairs packaging; L19 proves a packed-app AIDLC turn.
6. Parser grammars: APPROVED DOWNLOAD (owner: yes). The integrator fetches the tree-sitter runtime and the C, C++ and Rust grammars (pinned, MIT, about 5 MB) once from the npm registry, checks hashes and licences; nothing is fetched at run time.
7. Campaign builds and registries: default (listed in the campaign design approval, offline first, "offline only" selectable).
8. Kit wording in workspace files: default (generic adapter, pane text neutralised, request filed with the kit).

Also approved by the owner: downloading a small open-source C++ library as the parser test corpus, and installing the npm packages the upstream takes need (after the audit the backport plan requires).

Owner bar (2026-11-13): "make sure there are no bugs and everything is optimized to work perfectly and the way it looks / acts in the mock up." Nothing is committed or pushed.

Machine limits: C: drive had 12 GB free at build start, 32 GB RAM shared with other work (about 8 GB free). Runners check free disk before heavy steps and stop at under 4 GB; one heavy build at a time; delete temporary captures and build scratch as you go.

9. Per-repo AIDLC settings (owner, 2026-11-13 evening, during the build): add one settings layer in the pane where a person configures the kit itself per repo (preset, mode, each gate, required documents, reviews, test results file, prompt log, audit start), saved in the repo's own aidlc/aidlc.config.toml so every new chat in that repo uses it. Default for new repos: "Light" = profile minimal + mode assisted, no human sign-offs (owner: "the lightest, minimal, most hands-off"). Agents cannot change it (guard). Spec: MASTER-PLAN A.8b. Owners: A10, A11, A08a, A08b, A20, A04, A23, A22 (open items in requests\OWNER-repo-settings.md).

10. Desktop packaging, MemOS native module (orchestrator, 2026-11-14, settles requests\A22.md item 2; covered by decision 5 "Fix desktop too"): the packaging-time better-sqlite3 Electron prebuild is APPROVED. `prepare-cortex.ts` step `runtime:electron-native` runs better-sqlite3's own bundled prebuild-install for the packed app's Electron version and checks it on Electron-as-Node (`select 1`). The binary comes from the same better-sqlite3 release source that `pnpm run build:integrations` already uses (`npm rebuild better-sqlite3`); it is fetched only while packaging, never by the app at run time. In the sealed runtime project the install scripts of better-sqlite3, onnxruntime-node and sharp stay off (`allowBuilds` false). If no prebuild exists for the Electron version, the step fails loudly and MemOS moves to `node:sqlite` (MemOS owner) instead.
