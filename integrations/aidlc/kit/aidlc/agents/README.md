# Agent registry

**Project-owned.** `aidlc upgrade` never rewrites anything here except
`defaults/`, which ships with the kit.

One AgentSpec per file. A spec declares *executable capability* — what a worker
can do, what it may read, what tools it may call. It is deliberately separate
from `aidlc/team.json`, which declares *people and authority*: a roster changes
when staffing changes, a capability changes when the codebase does.

Schema, field rules, and resolution order:
Registry LLD (kit repository: `docs/design/lld/DES-AIDLC-V2-REGISTRY-LLD.md`).
Worked examples: [`aidlc/schemas/`](../schemas/README.md).

## Resolution order

Later layers replace earlier ones **as whole records**, never field-by-field:

1. `aidlc/agents/defaults/` — ships with the kit
2. `aidlc/agents/` — yours; declare the same `id` to replace a default
3. explicit run-time overrides

Whole-record replacement is deliberate. Deep-merging permission lists is how a
project ends up holding a tool it never granted, inherited from a default it
never read.

## Two rules that fail closed

- **`permissions.tools` is required.** Write `tools: []` for a worker that
  needs none. An absent allowlist must never mean "every tool", because that
  convention widens permissions whenever someone deletes a line.
- **`extensions` may not carry permissions.** Adapter namespaces hold
  preferences; anything security-relevant lives in the core `permissions`
  block, where every adapter enforces the same one.

## Validating

```bash
python aidlc/cli doctor        # registry diagnostics
```

With `orchestration.mode = "off"` (the default) the registry is inert: it is
validated if present and read by nothing.
