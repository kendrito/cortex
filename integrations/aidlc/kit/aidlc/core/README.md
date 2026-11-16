# AIDLC Core

The lifecycle-bearing parts of the kit. **Tool-agnostic.** Whether your agent is Claude Code, Codex, Cursor, Continue, Aider, a script, or a human at a keyboard, this is the surface they all see.

> If a rule mentions `.claude/`, `CLAUDE.md`, `AGENTS.md`, or any specific harness, it lives in [`../adapters/`](../adapters/), **not here.**

## What's in core

| Concept | File | Role |
|---------|------|------|
| Lifecycle phases (8) and gates (8) | [`../README.md`](../README.md) | The contract |
| Step-by-step procedure | [`../process-flow.md`](../process-flow.md) | How to walk a change through the contract |
| One-page operating card | [`operating-card.md`](operating-card.md) | The loop and the rules, each linked to its section; the only document an instruction file loads every session |
| Per-artifact standards | [`../standards.md`](../standards.md) | What a passing artifact looks like |
| Profile defaults | [`../profiles.md`](../profiles.md), [`../cli/profiles.py`](../cli/profiles.py) | minimal / standard / full calibration |
| Gate registry | [`gates.yml`](gates.yml) | Machine-readable gate IDs, labels, verifier names |
| Config schema | [`../aidlc.config.toml`](../aidlc.config.toml) | What each host project edits |
| Verifiers | [`../cli/verifiers/`](../cli/verifiers/) | One Python module per gate |
| Templates | [`../templates/`](../templates/) | Per-artifact starting shapes |
| Task / plan tracking | [`../tasks/`](../tasks/), [`../plans/`](../plans/), [`../task-tracker.md`](../task-tracker.md) | Active state |
| Agent manifests | [`../templates/agent-manifest.yml`](../templates/agent-manifest.yml) | Required output of every code-writing agent invocation |

## What's *not* in core

- **Agent-specific instructions, hooks, settings, slash commands** — those live in [`../adapters/`](../adapters/). Adapters are thin glue. They translate an agent's specific surface (Claude Code's hooks, Codex's `AGENTS.md`) into the same lifecycle.
- **Project-specific paths, components, REQ-ID conventions** — those live in the host project's `aidlc.config.toml`. The core docs use generic placeholders; the config file makes them concrete.
- **Worked examples for specific projects** — those live in [`../examples/`](../examples/).

## How to extend the core

Adding a new gate, lifecycle phase, or artifact type is a core change. Editing the kit's flagship lifecycle:

1. Update [`../README.md`](../README.md) (the lifecycle spec).
2. Update [`../process-flow.md`](../process-flow.md) (step-by-step).
3. Update [`../standards.md`](../standards.md) (enforceable rules).
4. Update [`gates.yml`](gates.yml) if a gate identity, label, or verifier name changes.
5. Update [`../cli/verifiers/`](../cli/verifiers/) — add or change the verifier.
6. Update [`../profiles.md`](../profiles.md) and [`../cli/profiles.py`](../cli/profiles.py) — pick a default state per profile.
7. Update [`../templates/`](../templates/) — add or extend the template.
8. Update tests under `../../tests/` (kit repository: `tests/`).

If your change *only* affects a single agent's experience (e.g., a new Claude Code slash command, a Codex prompt tweak), it does not belong in core — it belongs in that agent's adapter directory.

## Why the split

Before this split, the kit was Claude-Code-shaped: `CLAUDE.md` lived at the repo root, hooks were assumed, the prompt log was wired to a Claude-specific event surface. Adopters who used Codex, Aider, or other agents had to mentally subtract the Claude-specific bits from the docs to find the underlying lifecycle.

Splitting core from adapters makes that mental subtraction unnecessary: the lifecycle stands on its own; each agent gets a focused integration layer.
