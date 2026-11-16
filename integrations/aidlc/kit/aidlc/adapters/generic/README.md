# Adapter: Generic

Fallback integration for any AI coding agent that doesn't have a dedicated adapter under `../`. Works for Cursor, Continue, Aider, Cline, custom internal harnesses, and one-off scripts.

## What gets installed

When `aidlc init --agent generic` runs, the installer copies:

| Source (in this adapter) | Destination (in target project) | Purpose |
|--------------------------|----------------------------------|---------|
| `AI_AGENT.md` | `<project>/AI_AGENT.md` | Tool-agnostic instruction file the agent (or human) reads at session start |

Most "generic" agents read whatever instruction file is provided to them at session start; `AI_AGENT.md` gives them the AIDLC contract in a small, focused document.

## What this adapter does NOT include

- A settings file. There is no shared settings format across "all other agents."
- Hook wiring. Hook surfaces vary; `AI_AGENT.md` documents how to wire prompt logging if your harness has hooks, and how to log manually if not.
- Tool-specific quirks. Anything specific to one harness belongs in a dedicated adapter.

## When to use this vs a dedicated adapter

- **Use a dedicated adapter** (`claude-code`, `codex`) when one exists for your tool — those provide tighter integration: Claude Code's settings file wires hooks (the prompt log, the review guards, `resume` at session start), while the Codex adapter installs instruction files only, in Codex's format, and documents the `codex-headless` executor. The [parity table](../README.md#interactive-session-parity) says what each adapter installs and what stands in where it installs nothing.
- **Use this generic adapter** when no dedicated adapter exists yet, or when you want a single instruction file regardless of which agent reads it.
- **Combine adapters** if you have multiple agents in one project: `--agent claude-code --agent codex --agent generic` is valid.

## Promoting to a dedicated adapter

If you find yourself patching `AI_AGENT.md` with workarounds for a specific tool, that's the signal to create a dedicated adapter. Copy `AI_AGENT.md` to `aidlc/adapters/<your-tool>/<TOOL>.md`, write a `README.md` for that adapter, and register it in the `--agent` choices in `aidlc/cli/__main__.py` and the adapter map in `aidlc/cli/commands/init_cmd.py`.
