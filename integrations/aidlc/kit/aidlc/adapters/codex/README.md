# Adapter: Codex

Integration layer for [OpenAI Codex](https://openai.com/codex) — the OpenAI CLI / IDE plugins for AI-driven coding.

## What gets installed

When `aidlc init --agent codex` runs, the installer copies:

| Source (in this adapter) | Destination (in target project) | Purpose |
|--------------------------|----------------------------------|---------|
| `AGENTS.md` | `<project>/AGENTS.md` | Instruction file Codex reads at session start |
| `instructions.md` | `<project>/aidlc/agent-instructions/codex.md` | Codex-specific operating notes (manifest format, gate runs, the hooks Codex runs and what stands in for them in a session you drive) |

`AGENTS.md` is the file Codex's harnesses look for at the repository root. The detailed instructions live in `aidlc/agent-instructions/codex.md` so they don't crowd the root.

## Codex's task contract

Codex is expected to:

1. Run `python aidlc/cli resume`, then load the operating card (`aidlc/core/operating-card.md`) once per session; read `aidlc/README.md`, `aidlc/process-flow.md`, `aidlc/standards.md`, and `aidlc/task-tracker.md` by section, when the card points there.
2. Never implement code without a task file unless explicitly performing discovery.
3. Follow the gate sequence: G-REQ → G-DES → G-PLN → G-IMP → G-VAL → G-MRG → G-DEP → G-AUD.
4. Produce or update an agent manifest for code/test/doc changes.
5. Run `python aidlc/cli check` before reporting completion.
6. Report files changed, tests run (with exit codes), gates run, unresolved caveats.
7. **Stop and ask for human input** when requirements conflict, an architectural decision is needed, security-sensitive behavior is changing, or the deployment / rollback strategy is ambiguous.

The full contract is in [`AGENTS.md`](AGENTS.md).

## Hooks: your own sessions, and runs

Codex runs hooks: the harness profile's `[hooks]` section records `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, and `Stop`, which fire only with `--dangerously-bypass-hook-trust` (or a trust record) and fail open when the hook crashes or times out. Even so, the adapter installs no hooks for an interactive Codex session: no probe covers hook trust in a session you drive, and a guard that fails open would promise more than it holds. A follow-up task with such a probe can add opt-in hooks.

So in your own sessions, what a Claude Code hook does is done by hand: `python aidlc/cli resume` first; the prompt log through `python aidlc/cli log prompt --manual "..."` (or a hook of your own piping the JSON payload to the same command); `python aidlc/cli check` where Claude Code's stop and push guards would hold you; and the human-approval rule as the instruction in `AGENTS.md`. The parity table in [`../README.md`](../README.md#interactive-session-parity) lists each one against Claude Code and the generic adapter.

The team executor below wires its own hooks, per node, and never touches your Codex configuration.

## Running the agent team on Codex (`codex-headless`)

With the `aidlc` engine, every workflow node can run as one headless `codex exec` session (ADR-007 (kit repository: `docs/architecture/ADR-007-codex-executor-enforcement.md`), Harness LLD §2.10). Select it in `aidlc/aidlc.config.toml`:

```toml
[orchestration]
mode = "local"
engine = "aidlc"
executor = "codex-headless"
```

**What it needs**

- **The Codex CLI.** `$AIDLC_CODEX_BIN`, else `[review] runner_bin` when the reviewer is codex, else `codex` on PATH. The desktop app's bundled CLI sits in a hashed directory under `%LOCALAPPDATA%\OpenAI\Codex\bin\` that is not on PATH: point `AIDLC_CODEX_BIN` at its `codex.exe`. `aidlc doctor` warns when the installed CLI differs from the version the harness profile was verified with (`aidlc/adapters/codex/harness-profile.toml`); re-run the live probes then (`AIDLC_LIVE_HARNESS=1 python -m pytest tests/conformance/codex`).
- **A login.** `codex login` (a ChatGPT login was verified; an API-key login was not). Each attempt runs in its own private `CODEX_HOME` holding a copy of it; your `~/.codex` is only read.
- **Windows, for sandboxed nodes.** The elevated Windows sandbox must have been set up once (run Codex, the desktop app or `codex` in a terminal, as yourself). Linux's sandbox is unverified, so there only agents opted into full access run; others are refused before any token is spent.
- **A Python the sandbox can run, for test nodes.** Sandboxed commands run as Codex's sandbox accounts, which cannot read a Python installed for your user only (`%LOCALAPPDATA%\Programs\Python`). Install Python for all users, or opt the agents that run tests into full access (below).

**What holds a node** (the details are ADR-007's)

- The AIDLC hook judges every tool call before it runs. It fails closed inside itself, because Codex lets a crashed hook's call through. A result counts only when the hook armed, allowed every call that ran, and saw each one complete with the input it judged (attestation); otherwise the attempt fails and nothing is integrated.
- Codex's sandbox confines writes and the network to the node's own worktree, which lives outside the project, in an owner-only directory.
- The read guard denies Codex's sandbox accounts the whole project, and every deny-rule path in the node's worktree, while a Codex run is active. **Side effect:** your own sandboxed Codex sessions cannot read the project during a run either.
- Each attempt has its own home, environment allowlist, and kill-on-close job, so nothing it started outlives it.
- Codex reports tokens, not cost: a run whose budget sets `max_cost_cents` is refused; `max_tokens` applies.

**Full access, by explicit opt-in.** Work that cannot run in the sandbox (package installs, the network, caches outside the worktree, a per-user Python) can run unconfined for the agents you list:

```toml
[orchestration.codex]
full_access = ["tester"]      # agent ids, or ["*"]
```

The value is read from the *committed* config at `run start`. A grant that differs from the last Codex run's (a project's first run compares against `[]`) is refused until you pass `aidlc run start ... --confirm-full-access`, and a commit that changes it mid-run refuses the next attempt. An opted-in node is no more confined than a Claude node: the hook still judges the model's own calls, but project code its test or build commands run can do anything you can. Each such attempt is recorded as an `os_confinement` degradation, and `doctor` reports the setting.

**Residual risks, on the record** (ADR-007): project code a sandboxed node runs can read your `AppData`; a live worktree can be read by another sandboxed Codex session that knows its random path; under full access, a call the hook fails open on runs with your rights and is caught only afterwards.

## What this adapter does NOT do

- It does not encode lifecycle rules. Those live in [`../../README.md`](../../README.md).
- It does not assume Claude Code is also installed. A Codex-only project should never need a `CLAUDE.md` or `.claude/`.
- It does not require a specific Codex version. The contract is documents-and-CLI; both are stable.

## Updating the adapter

When the lifecycle changes:

1. Update [`../../README.md`](../../README.md), [`../../process-flow.md`](../../process-flow.md), [`../../standards.md`](../../standards.md) (core).
2. Update `AGENTS.md` *only* if the way an agent should read or summarise the lifecycle changed.
3. Update `instructions.md` if the manifest schema, gate-run command, or hook strategy changed.
