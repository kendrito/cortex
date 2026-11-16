# Adapter: Claude Code

Integration layer for [Claude Code](https://claude.com/claude-code) — Anthropic's official CLI / IDE extension / web app for AI-driven coding.

## What gets installed

When `aidlc init --agent claude-code` runs, the installer copies:

| Source (in this adapter) | Destination (in target project) | Purpose |
|--------------------------|----------------------------------|---------|
| `CLAUDE.md` | `<project>/CLAUDE.md` | Instruction file Claude Code loads at session start |
| `settings.json.example` | `<project>/.claude/settings.json` | Hooks wiring the prompt log, the stop, push, and human-approval guards, and `resume --brief` at session start and compaction (the policy/ledger hooks are added separately, below) |

The first time `init` runs and there is no existing `.claude/settings.json`, the example is copied; if a real settings file already exists, the install leaves it alone (you may merge the hooks manually).

## How the hooks work

`settings.json.example` registers these Claude Code hooks:

- **`UserPromptSubmit`** → `python aidlc/cli log prompt`. Reads the user's prompt from stdin, allocates the next 4-digit ID, appends a row to the session's local index `aidlc/prompt/sessions/<session>.md`, and writes the prompt body to `aidlc/prompt/responses/<id>.md`.
- **`Stop`** → `python aidlc/cli log response`. Reads the assistant's final turn from the payload (Claude Code includes it in the Stop event) and appends it under a `## Response` section in the same `<id>.md`. Then `python aidlc/cli review stop-guard` blocks the session from ending while a task in review lacks a passing review on a hard reviewable gate.
- **`PreToolUse`**, matcher `Bash` → `python aidlc/cli review push-guard || exit 2`. Denies `git push` and `gh pr merge` until the integration review passes. Like the stop guard, it is a no-op where review is not a hard gate (minimal, standard) and honours a `## Review Waiver:`.
- **`PreToolUse`**, matcher `*` → `python aidlc/cli review guard || exit 2`. The always-on human-approval guard (ADR-008 decision 4): in every session it denies the agent the commands that create or seal a human approval — `review approve`, `review init --human`, `review finalize` of a human record, `run approve`, and `run answer` — and any write under `aidlc/reviews/`. The human runs those with `!` or in their own terminal.
- **`SessionStart`** and **`PreCompact`** → `python aidlc/cli resume --brief`. Where the work is and the next commands, put in the agent's context at session start, after `/clear`, and around a compaction. The rendered policy hooks (below) add `SessionStart` and `PreCompact` groups of their own that print the same view: drop these two once those are rendered, or the view appears twice.

What an interactive Codex or generic session gets instead of each hook is in the [parity table](../README.md#interactive-session-parity).

The prompt log is an append-only, file-based transcript of every prompt and response, surviving `/clear`, session resumes, and harness upgrades. Neither hook modifies a versioned file: `sessions/` is always gitignored, and `responses/` is unless `prompt_log.versioned = true`. The versioned index, `aidlc/prompt/history.md`, changes only when you run `python aidlc/cli log rollup`, which adds one row per session (`prompt_log.index = "history"` restores one row per prompt). See [`aidlc/prompt/README.md`](../../prompt/README.md) for the full schema.

### Policy and ledger hooks (orchestration runs)

These are **not** installed by `aidlc init`. They are added when the
`claude-code` execution engine is set up, by

```bash
python aidlc/cli hooks render --harness claude-code --apply    # --check: exit 1 if stale
```

which merges seven AIDLC-managed groups — `PreToolUse` and `PostToolUse`
(matcher `*`), `SubagentStart`, `SubagentStop`, `Stop`, `SessionStart`, and
`PreCompact` — each running
`python "$CLAUDE_PROJECT_DIR/aidlc/cli" hook <Event>` (Harness LLD §2.6,
§2.8). `SessionStart` and `PreCompact` print `resume --brief` (Task 114). A
project that never uses the engine pays nothing for them.

- **Outside an orchestration run** (no `aidlc/.runs/<run>/active` marker)
  they do nothing and print nothing. Several runs may be active at once;
  each event is routed to its run by the agent's run header, claim, or
  binding (Task 115).
- **Inside a run** `PreToolUse` judges every *subagent* tool call against the
  agent's spec, its node's write scope, the always-protected paths, and the
  project policy file (`aidlc/policy.yaml`, else
  `aidlc/templates/policies/local-safe.yaml`), and blocks a refusal with exit
  code 2. It fails closed: an unreadable ledger or policy denies. The session
  you drive yourself (the main thread) is never judged by it. The other
  events record the run ledger.
- **Keeping it current:** re-running `aidlc hooks render --harness claude-code --apply` rewrites
  only those seven groups and leaves every other byte of your settings file
  alone; `--check` fails when they are stale. A group of yours that also
  contains an AIDLC hook is refused rather than edited.

## Native subagents and skills

To run your own specialists as Claude Code subagents, render the registry
natively:

```bash
python aidlc/cli agents render --adapter claude-code --native            # dry run
python aidlc/cli agents render --adapter claude-code --native --apply    # write
python aidlc/cli agents render --adapter claude-code --native --check    # CI: exit 1 on drift
```

This writes `.claude/agents/aidlc-<id>.md` for every spec in `aidlc/agents/`
and `.claude/skills/aidlc-<ns>-<name>/SKILL.md` for every pack, renders the
`CLAUDE.md` managed region, and merges the policy/ledger hooks above — one
command sets up the `claude-code` engine. Each subagent gets only the Claude
tools its spec's tools map to, `disallowedTools: Agent` unless it is a
planner, the model its tier maps to in `[orchestration.tiers.claude-code]`,
and its packs as preloaded skills. The role body comes from
`templates/agent-body.md` (copy it to your project's
`aidlc/adapters/claude-code/templates/` to change it).

- Files without the `aidlc-` prefix are yours and are never touched.
- Rendered files carry a managed header with a checksum. Edit the spec or
  pack, not the rendered file: a hand-edited file stops the render (nothing
  is written) until you re-run with `--takeover`, which backs the edit up to
  `aidlc/.render-backup/` first.
- A spec or pack you delete has its rendered file removed on the next
  `--apply`.
- Keep `CLAUDE.md` short: every subagent inherits it, and the render warns
  when it passes 8 KB.

## Running workflows in Claude Code (`/aidlc-run`)

The end-to-end operator guide — configure the team, render, start a new
session, run, approve and resume, supervise, audit — is
`docs/guides/claude-code-agent-team.md` (kit repository).
This section is the adapter's part of it.

With `[orchestration] engine = "claude-code"` (or `--engine claude-code`),
a workflow runs inside an interactive Claude Code session as a saved
Workflow script, under the hooks above.

**Every agent runs in its own worktree, and the hook integrates it**
(Task 93, ADR-006). Each `agent()` call passes `isolation: 'worktree'`;
when the hook arms the attempt it checks the agent's cwd is a clean
harness worktree of this project and resets it to the run's integration
branch, and when a writer finishes it checks the changes against the
node's write scope and cherry-picks them onto that branch, under a lock. A
reader that changed anything fails as a policy violation. Clean worktrees
are handed back to Claude Code to remove; a failed attempt's stays as
evidence. The project must be a git repository; the result is the branch
`aidlc/run/<run>/integration`, which a human merges.


```bash
python aidlc/cli agents render --adapter claude-code --native --apply   # agents, skills, hooks
python aidlc/cli workflows render --target claude-code --apply          # scripts + /aidlc-run
python aidlc/cli workflows render --target claude-code --check          # CI: exit 1 on drift
```

**Then start a new Claude Code session.** Saved workflows are discovered
only at session start, so the session that rendered them cannot run them
(rendered agents are listed from its next turn, which is not enough for
`/aidlc-run`). In the new session:

```text
/aidlc-run independent-qa                  # start; stops at approvals
python aidlc/cli run approve <run> approve # a human decides
/aidlc-run --resume <run>                  # completed agents replay from cache
```

- `workflows render` writes `.claude/workflows/aidlc-<id>.js` for every
  workflow this engine runs (LF bytes; the Workflow runtime refuses CRLF — add
  `.claude/workflows/*.js text eol=lf` to `.gitattributes` if you commit
  them) and the `aidlc-run` skill, from `templates/workflow.js.tmpl` and
  `templates/aidlc-run.SKILL.md` (a project copy of either wins). Ownership
  follows the native render: managed header, `--takeover` for hand edits.
- `aidlc run start <workflow> --engine claude-code --json` creates the run,
  writes its marker `aidlc/.runs/<run>/active`, and prints what the skill
  passes to the Workflow tool. It refuses — naming the fix — when a script,
  an agent, or the hooks are missing or stale, and (exit 2) when the
  workflow could write where another active run could.
- **No result counts unless the hook armed it.** The hook holds each
  agent's first tool call once and hands it a receipt; the script refuses
  any result without the right receipt, and the hook refuses any success it
  did not arm. If the hooks are not running, the run stops at its first
  node with a message instead of running unenforced.
- **Parallelism follows write scopes.** Nodes run together up to
  `max_concurrent_nodes`; the three `independent-qa` reviewers run at
  once. Only writers whose scopes overlap serialize: the script holds one
  lock per overlapping pair, and nothing coarser.
- **Supervise without a session.** `python aidlc/cli run watch <run>`
  prints one line per ledger event and exits 0/1 at the end, 3 when a
  human is needed (made for Claude Code's Monitor tool);
  `python aidlc/cli run status <run> --json` is a cheap read-only check-in
  for `/loop` or cron.
- **Headless instead.** `[orchestration] engine = "aidlc"` with
  `executor = "claude-headless"` runs any workflow — including the build
  workflows this engine refuses — as one `claude -p` per node, under the
  same hook, with no interactive session; writers' work is integrated on
  a run branch that later nodes start from.

## Required reading the agent picks up

When Claude Code reads `CLAUDE.md` at session start, the file sends it to `python aidlc/cli resume` (the `SessionStart` hook injects the brief form) and then to one file, under `Load once per session:`:

- [`aidlc/core/operating-card.md`](../../core/operating-card.md) — the loop, the rules, and where each is specified

The card links the lifecycle documents by section, and the agent reads them when it points there:

- [`aidlc/README.md`](../../README.md) — lifecycle, gates, governance
- [`aidlc/process-flow.md`](../../process-flow.md) — step-by-step procedure
- [`aidlc/standards.md`](../../standards.md) — enforceable per-artifact rules
- [`aidlc/task-tracker.md`](../../task-tracker.md) — what's currently in flight

Those documents are the *contract*; the card is their one-page summary, and `CLAUDE.md` is a Claude-shaped reminder pointing at both. `CLAUDE.md` plus the card stays at or under 24 KB (`tests/test_context_budget.py` in the kit), because every session pays for it and every subagent inherits `CLAUDE.md`.

## Customising for your project

`CLAUDE.md` is intentionally generic. Most adopting projects add a project-specific section near the bottom — e.g., paths to dev runbooks, environment-bringup commands, your team's commit style — without editing the AIDLC sections at the top. Treat the AIDLC sections as the kit's "stdlib"; treat your additions as the project's "userland."

## What this adapter does NOT do

- It does not encode lifecycle rules. Those live in [`../../README.md`](../../README.md). If you find yourself adding rules to `CLAUDE.md`, push them up to the lifecycle spec instead.
- It does not assume any non-Claude harness. Codex, Aider, Cursor, etc. each get their own adapter under `../`.
- It does not require the prompt-log hooks to function. The lifecycle works without prompt logging — those hooks are an *audit* feature, not a *correctness* feature. The policy/ledger hooks are different: the `claude-code` engine refuses to start without them, and a run whose agents they do not reach stops at its first node.

## Updating the adapter

When the lifecycle changes:

1. Update [`../../README.md`](../../README.md), [`../../process-flow.md`](../../process-flow.md), [`../../standards.md`](../../standards.md) (core).
2. Update this adapter's `CLAUDE.md` *only* if the way an agent should read or summarise the lifecycle changed.
3. Update `settings.json.example` *only* if a hook it registers changed (the prompt log, the review guards, `resume`), and this README's hook list with it.

The goal is for `CLAUDE.md` and `settings.json.example` to be small and stable; most lifecycle drift should not require touching them.
