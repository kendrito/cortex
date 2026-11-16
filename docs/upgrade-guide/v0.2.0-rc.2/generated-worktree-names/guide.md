---
kind: upgrade-guide
description: "Generated worktree names use the first eight hexadecimal digits of the Session UUID and four random digits instead of a full UUID."
---

# Update consumers of generated worktree names

## Change

When `name` is omitted from `create_worktree` or `ctx.worktrees.create`, the generated branch and checkout name was `<namePrefix><UUID>`. It is now `<namePrefix><first eight hexadecimal digits of the Session UUID>-<four random hexadecimal digits>`, such as `worktree-6b1f02c4-9a3e` with the default prefix. A Session id without a UUID gets `<namePrefix><eight random hexadecimal digits>`.

Cortex keeps `worktree-` as the default `namePrefix`. Scripts and ignore rules that expect a full UUID suffix need updating. Explicit names, the checkout pool, and existing checkout directories and branches are unchanged. `namePrefix` controls only the prefix, not the suffix format.

## Migration

1. Update scripts and ignore rules that recognize generated names. Prefer the returned `path` and `branch` fields over rebuilding them from the old pattern; the [worktree service reference](../../../../packages/experimental/worktree/README.md#use-this-package) describes these fields.
2. Supply an explicit `name` when an integration requires a particular complete name.
3. Create a worktree with `name` omitted, inspect its returned `branch` and `path`, and confirm that the updated automation recognizes it. Existing worktrees need no renaming.
