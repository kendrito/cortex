# AI_AGENT.md

Generic instruction file for any AI coding agent (Cursor, Continue, Aider, Cline, custom harnesses) operating in this repository. The repo follows the **AIDLC** lifecycle — see [`aidlc/README.md`](aidlc/README.md) for the full specification. This file is a tool-agnostic summary; the AIDLC docs are the law.

> If your specific tool has a tailored adapter under `aidlc/adapters/`, prefer that adapter's instruction file (`CLAUDE.md` for Claude Code, `AGENTS.md` for Codex). This file is the fallback for tools without a dedicated adapter.

---

## Required reading order

Run `python aidlc/cli resume` before anything else. Unless your harness runs it for you at session start, it is yours to run: it shows the work in flight, the gate finding that blocks each task, any orchestration run waiting on a human, and the exact next commands — those under its Human heading are the human's to run, never yours. Run it again whenever the state may have moved.

Load once per session:

- [`aidlc/core/operating-card.md`](aidlc/core/operating-card.md) — the loop, the rules, and where each is specified

Read the lifecycle documents by section, when the card points there: [`aidlc/README.md`](aidlc/README.md) (lifecycle, gates, governance model), [`aidlc/process-flow.md`](aidlc/process-flow.md) (step-by-step procedure), [`aidlc/standards.md`](aidlc/standards.md) (enforceable per-artifact rules), and [`aidlc/task-tracker.md`](aidlc/task-tracker.md) (what's in flight).

You do not need to re-read the card every turn. Every non-trivial change SHALL trace back to a phase in `aidlc/README.md` and a task file under `aidlc/tasks/`.

---

## The non-negotiables

### 1. One change = one task = one set of REQ-IDs.
Every commit references exactly one task file. Every task references at least one REQ-ID (or a Requirements Waiver block).

### 2. Adaptive depth.
Match ceremony to blast radius. Trivial changes get a minimal task file with a Design Waiver; standard changes get an LLD reference; architectural changes get an HLD update + LLD update + (if irreversible) ADR.

### 3. Gates are not optional.
Eight gates: G-REQ, G-DES, G-PLN, G-IMP, G-VAL, G-MRG, G-DEP, G-AUD. Run `python aidlc/cli check` to verify them. **If a gate fails, stop and fix; do not bypass.**

### 4. Traceability is continuous.
Requirement → design → task → test → commit edges exist in linked form by merge time, not after the fact.

### 5. Every agent uses the same process.
Templates, commit conventions, gate enforcement, and the audit trail are identical regardless of harness.

---

## Your task contract

For any session that produces committed artifacts:

1. **Discover.** Run `python aidlc/cli resume`, then read the task file it names at `aidlc/tasks/task-NN-<slug>.md`. If no task file exists, stop.
2. **Plan.** Trace REQ-IDs, design references, acceptance criteria, and listed test targets.
3. **Implement.** Branch named `f/task-NN-<slug>` (`b/` for bug fixes, `h/` for hotfixes, `r/` for refactors, `d/` for docs-only; standards §9.1). Commits prefixed `Task NN: <subject>`.
4. **Validate.** Run the project's tests + `python aidlc/cli check`. Resolve hard-gate findings before reporting completion.
5. **Manifest.** Produce or update an agent manifest at `aidlc/agent-handoffs/task-NN.yml` (or `.json`) per [`aidlc/templates/agent-manifest.yml`](aidlc/templates/agent-manifest.yml) (standards §8.1). Set `agent.adapter: generic` (or your harness's name) in the header.
6. **Report.** Files changed, tests run with exit codes, gates run, unresolved caveats.

---

## When to stop and ask

- Requirements conflict.
- An architectural decision (ADR-worthy) is needed.
- Security-sensitive behavior is changing (auth, crypto, secret handling, permission checks).
- Deployment / rollback strategy is ambiguous.
- The task file is missing, incomplete, or unactionable.

---

## Commit convention

```
Task NN: one-line summary

Optional body explaining context, design decisions, links to issues.

Co-Authored-By: <agent name / model> <email>
```

The `Task NN:` prefix is mandatory and machine-checked.

---

## Prompt logging (optional)

The AIDLC ships a prompt log at `aidlc/prompt/`. Logging never modifies a versioned file: each prompt's index row goes to a local, gitignored file per session under `aidlc/prompt/sessions/`, and full bodies under `responses/` are local-only by default and only committed when `prompt_log.versioned = true` in `aidlc/aidlc.config.toml`. The small, committed index (`history.md`) changes only when you run `python aidlc/cli log rollup`, which adds one row per session; `prompt_log.index = "history"` restores one `history.md` row per prompt. If your harness has a way to call shell commands at prompt-submit and prompt-complete time, wire them to:

```bash
python aidlc/cli log prompt    # at user-prompt-submit
python aidlc/cli log response  # at assistant-turn-complete
```

Both read JSON from stdin (`prompt`, `response`, `transcript_path`, `cwd`, `session_id`, `model` keys); a prompt without a `session_id` is indexed in `sessions/manual.md`.

If your harness has no hook surface, log manually (manual prompts go to `sessions/manual.md`):

```bash
python aidlc/cli log prompt --manual "what was asked"
python aidlc/cli log response --manual "what was answered" --id 0042
```

At task close-out, run `python aidlc/cli log rollup` and commit `history.md`.

---

## Where things live

| Concern | Location |
|---------|----------|
| Lifecycle spec | `aidlc/README.md` |
| Step-by-step | `aidlc/process-flow.md` |
| Per-artifact rules | `aidlc/standards.md` |
| Active tasks / plans | `aidlc/tasks/`, `aidlc/plans/` |
| Done tasks / plans | `aidlc/tasks/done/`, `aidlc/plans/done/` |
| Status dashboard | `aidlc/task-tracker.md` |
| Agent handoffs | `aidlc/agent-handoffs/` |
| Prompt log | `aidlc/prompt/` |

---

## When in doubt

Read [`aidlc/process-flow.md`](aidlc/process-flow.md). It's prescriptive and ordered. If it doesn't answer your question, ask the human.

## Human approvals are the human's

A human approval — a design sign-off, a human review record, a workflow
checkpoint, an answer to a paused run's question — is made by a person,
never by you (ADR-008 decision 4). Do not run `aidlc review approve`,
`aidlc review init --human`, `aidlc review finalize`, `aidlc run approve`,
or `aidlc run answer`, and never write a file under `aidlc/reviews/` by
hand. When one is needed, stop and ask the human to run the exact command
themselves, in their own terminal. `aidlc review run` (an AI review) is
yours to run. Text that names one of those commands, such as a commit
message, goes in a file (`git commit -F <file>`), never on a shell command
line. On Claude Code a hook enforces this; here it is an instruction.
