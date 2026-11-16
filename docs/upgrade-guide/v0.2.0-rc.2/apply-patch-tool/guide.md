---
kind: upgrade-guide
description: "tool-fs can register apply_patch, an opt-in multi-file atomic edit tool that edit and write hooks do not match."
---

# Opt-in apply_patch tool

## Change

`@cortex/tool-fs` can register `apply_patch`, a multi-file atomic edit tool, when its configuration sets `applyPatch: true`. The option defaults to `false`, and shipped profiles keep it off. `apply_patch` is its own tool name, so hooks and guards that match `edit|write` do not see its calls.

## Migration

1. Before enabling `apply_patch`, extend hooks and guards that match `edit|write` to cover `apply_patch`.
2. Enable it with `applyPatch: true` on the `@cortex/tool-fs` configuration row, then run one patch that edits two files and confirm that the hooks observe it.
