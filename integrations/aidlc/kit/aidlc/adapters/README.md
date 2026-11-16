# AIDLC Adapters

Thin integration layers that translate a specific AI-coding agent's surface (settings, hooks, instruction files, slash commands) into the same AIDLC lifecycle defined in [`../core/README.md`](../core/README.md).

> The lifecycle is the contract. Adapters are how each agent meets the contract.

## Available adapters

| Adapter | Drop-in files | Notes |
|---------|---------------|-------|
| [`claude-code/`](claude-code/) | `CLAUDE.md` (root), `.claude/settings.json` | Claude Code (CLI, Desktop, Web, IDE). The settings file's hooks keep the prompt log, run the stop, push, and human-approval guards, and inject `resume` at session start and compaction. |
| [`codex/`](codex/) | `AGENTS.md` (root), `aidlc/agent-instructions/codex.md` | OpenAI Codex CLI / IDE plugins. Codex runs hooks, but the adapter installs no hooks for an interactive Codex session; the `codex-headless` executor wires its own for each node. |
| [`generic/`](generic/) | `AI_AGENT.md` (root) | Fallback for any AI agent that reads a single instruction file. Instructions only. |

## Interactive-session parity

What each adapter gives a session a person drives, as opposed to an
orchestration run. A cell starts `Installed:` when the adapter's files wire
it, and `Not installed:` when they do not; then it gives the command that
does the job, or stands in for it. `init` copies the Claude Code example to
`.claude/settings.json` only when the project has none.

| Capability | Claude Code | Codex | Generic |
|------------|-------------|-------|---------|
| Session start and compaction | Installed: `SessionStart` and `PreCompact` run `python aidlc/cli resume --brief`, which puts the work in flight and the next commands in the agent's context. | Not installed: `AGENTS.md` tells the agent to run `python aidlc/cli resume` first, and again after a compaction or whenever the state may have moved. | Not installed: `AI_AGENT.md` tells the agent to run `python aidlc/cli resume` first, unless the harness runs it at session start. |
| Prompt log | Installed: `UserPromptSubmit` runs `python aidlc/cli log prompt`, and `Stop` runs `python aidlc/cli log response`. | Not installed: `python aidlc/cli log prompt --manual "<prompt>"`, then `python aidlc/cli log response --manual "<response>" --id <####>`. | Not installed: wire the harness's prompt hooks to `python aidlc/cli log prompt` and `python aidlc/cli log response`, or log by hand with `--manual`. |
| Stop guard | Installed: `Stop` runs `python aidlc/cli review stop-guard`, which keeps a session from ending while a task in review lacks a passing review on a hard gate. | Not installed: run `python aidlc/cli check` before you end a session; the same missing review is an error there. | Not installed: run `python aidlc/cli check` before you end a session. |
| Push guard | Installed: `PreToolUse` on `Bash` runs `python aidlc/cli review push-guard`, which denies `git push` and `gh pr merge` while the integration review is missing or stale. | Not installed: run `python aidlc/cli check --gate integration` before `git push`. | Not installed: run `python aidlc/cli check --gate integration` before `git push`. |
| Human-approval guard | Installed: `PreToolUse` on every tool runs `python aidlc/cli review guard`, always on. It denies the agent `review approve`, `review init --human`, `review finalize`, `run approve`, `run answer`, and any write under `aidlc/reviews/`. | Not installed: `AGENTS.md` states the rule as an instruction, and the human runs `python aidlc/cli review approve --task NN --gate <gate>` in their own terminal. Inside a `codex-headless` run, the executor's hook denies those commands to each node. | Not installed: `AI_AGENT.md` states the rule as an instruction, and the human runs `python aidlc/cli review approve --task NN --gate <gate>` in their own terminal. |
| Gate check at commit and push | Not installed: `python aidlc/cli hooks install` adds the git `pre-commit` and `pre-push` hooks, the same for every adapter. | Not installed: `python aidlc/cli hooks install`, as for Claude Code. | Not installed: `python aidlc/cli hooks install`, as for Claude Code. |
| Orchestration hooks | Not installed: when the `claude-code` engine is set up, `python aidlc/cli hooks render --harness claude-code --apply` merges seven AIDLC-managed groups: `PreToolUse`, `PostToolUse`, `SubagentStart`, `SubagentStop`, `Stop`, `SessionStart`, and `PreCompact`. | Not installed: nothing to install. The `codex-headless` executor wires `SessionStart`, `PreToolUse`, and `PostToolUse` to `python aidlc/cli hook codex <Event>` for each node, through `-c hooks.*` overrides. | Not installed: a headless executor wires its own hooks; start one with `python aidlc/cli run start <workflow> --task NN`. |
| Run entry point | Not installed: `/aidlc-run <workflow>` once `python aidlc/cli workflows render --target claude-code --apply` has rendered it, or `python aidlc/cli run start <workflow> --task NN`. | Not installed: `python aidlc/cli run start <workflow> --task NN`, with `executor = "codex-headless"` under `[orchestration]`. | Not installed: `python aidlc/cli run start <workflow> --task NN`, with a headless executor. |
| Native subagents | Not installed: `python aidlc/cli agents render --adapter claude-code --native --apply` writes each spec as a Claude Code subagent and each pack as a skill. | Not installed: Codex has no native render. A run starts each spec as its own `codex exec` session, and `python aidlc/cli agents list` shows the specs. | Not installed: `python aidlc/cli agents list` shows the specs. |

The human-approval rule is the same everywhere (ADR-008 decision 4): an
approval is a person's, and an agent that needs one stops and asks. Where no
hook guards the session, it holds only as an instruction. A follow-up task
with a probe of interactive hook trust can add opt-in hooks for Codex; until
then the commands above are the manual equivalents.

## What an adapter is allowed to do

- Provide an instruction file the agent reads on startup (`CLAUDE.md`, `AGENTS.md`, `AI_AGENT.md`).
- Provide a settings file specific to that agent (e.g., `.claude/settings.json`).
- Wire that agent's specific event surface to `aidlc/cli log` for the prompt log (when the agent has hooks).
- Document agent-specific quirks (working directory assumptions, model defaults, slash commands).

## Canonical versus generated instruction content

An adapter's instruction file has two halves with different owners, and
confusing them is how three copies of the same rule end up disagreeing.

| Content | Owner | Where |
|---------|-------|-------|
| The lifecycle | Canonical | [`../README.md`](../README.md) — normative phases, gates, runtime semantics |
| Agent behaviour | Canonical | [`../core/agent-operating-contract.md`](../core/agent-operating-contract.md) — one file, written for a reader |
| Product and adoption | Canonical | the repository root `README.md` |
| The bootstrap block | **Generated** | inside `<!-- AIDLC-MANAGED:BEGIN ... -->` markers in `CLAUDE.md` / `AGENTS.md` / `AI_AGENT.md` |

Everything **outside** the managed markers is yours and is never touched.
Everything **inside** is regenerated from the registry and any edit there is
overwritten:

```bash
python aidlc/cli agents diff       # what a render would change
python aidlc/cli agents render     # apply it
```

The generated region is deliberately concise. It is a bootstrap — enough for an
agent to find the contract — not a copy of it. Duplicating the full contract
into every adapter file produces three versions that drift, and nobody can tell
which one the agent actually read.

The managed region carries a checksum. A region edited by hand is *reported*,
not silently replaced, so an edit somebody meant to keep is a conversation
rather than a surprise.

## What an adapter is **not** allowed to do

- Change the lifecycle. Phases, gates, gate IDs, and artifact rules belong in [`../core/`](../core/).
- Override the standards. If an adapter wants to add a check, the check goes into a verifier in `../cli/verifiers/`, the standards are updated, and every adapter follows it.
- Demand a specific REQ-ID format, a specific commit prefix, or a specific component decomposition. Those are host-project knowledge in `aidlc.config.toml`.
- Assume any other adapter's setup. A Codex-only project should never need a `CLAUDE.md`.

## Installing an adapter

The CLI handles this:

```bash
# Default: claude-code
python aidlc/cli init --target /path/to/project

# Codex-only
python aidlc/cli init --target /path/to/project --agent codex

# Multi-agent project
python aidlc/cli init --target /path/to/project --agent claude-code --agent codex
```

For each `--agent`, the installer copies that adapter's files from `aidlc/adapters/<name>/` into the right destination (project root for instruction files, `.claude/` for Claude Code settings, etc.).

## Adding a new adapter

To add support for a new AI coding agent:

1. Create `aidlc/adapters/<name>/`.
2. Add a `README.md` describing the integration (what the agent expects, where files go, any quirks).
3. Add the agent's instruction file (`<NAME>.md` per that agent's convention).
4. If the agent has a hook surface, document how to wire it to `aidlc/cli log`.
5. Register the new adapter in `aidlc/cli/commands/init_cmd.py`'s adapter map and add it to the `--agent` choices in `aidlc/cli/__main__.py`.
6. Update this README with a row in the table above and a column in the parity table.

Keep the adapter focused. If you find yourself authoring lifecycle rules in the adapter README, those rules belong in core instead.
