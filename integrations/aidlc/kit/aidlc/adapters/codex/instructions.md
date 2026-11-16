# Codex extension instructions

Codex-specific operating notes that supplement [`AGENTS.md`](../../AGENTS.md). Installed at `aidlc/agent-instructions/codex.md` in the target project.

## Working directory

Codex sessions usually launch with the repository root as `cwd`. Trust that. When invoking the AIDLC CLI, prefer the repo-relative form:

```bash
python aidlc/cli check
python aidlc/cli check --gate planning
```

The CLI also accepts `--root <path>` if you've cd'd somewhere unusual.

## Start with resume

Codex runs hooks, but this adapter installs no hooks for an interactive Codex session (see "Hooks" below), so nothing injects the project's state when a session starts. Run `python aidlc/cli resume` before anything else:

```bash
python aidlc/cli resume          # tasks in flight and what blocks them, runs, next commands
python aidlc/cli resume --json   # the same, for a script
```

Commands under its Human heading are the human's to run, never yours. Run it again after anything that may have moved the state.

## Reading the lifecycle once per session

Load once per session:

- [`aidlc/core/operating-card.md`](../core/operating-card.md) — the loop, the rules, and where each is specified

The card is the only file to cache at session start. Read `aidlc/README.md`, `aidlc/process-flow.md`, `aidlc/standards.md`, and `aidlc/task-tracker.md` by section, when the card points there.

## Producing the agent manifest

Every code-writing session ends with a manifest at `aidlc/agent-handoffs/task-NN.yml`. Required header fields:

```yaml
schema_version: 1
task_id: 42
task_file: aidlc/tasks/task-42-example.md
agent:
  name: Codex
  model: <the model identifier you're running>
  role: <e.g. backend-engineer>
  adapter: codex
```

The full manifest schema is in [`aidlc/templates/agent-manifest.yml`](../templates/agent-manifest.yml).

If your session covers multiple tasks, write one manifest per task — do not bundle them.

## Running the gates

Before reporting completion:

```bash
python aidlc/cli check
```

The output groups findings by gate. A `FAIL` on a hard gate must be resolved before the task can move to `review`. A `WARN` on a soft gate is informational; record it in your manifest's `caveats:` field.

If a gate's verifier crashes (rare), report the crash verbatim — do not silently retry.

## Hooks: what Codex runs, and what this adapter installs

Codex runs hooks. The Codex harness profile (`aidlc/adapters/codex/harness-profile.toml`, section `[hooks]`) records the events it fires, `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, and `Stop`, and two facts that decide how far a hook can be trusted:

- **Trust.** A hook from a config override fires only with `--dangerously-bypass-hook-trust`, or with a trust record the kit's probes did not create. Without either, no hook fires at all.
- **Failure.** Codex fails open around a hook: one that crashes, prints something other than JSON, or outlives its timeout lets the call run.

**This adapter installs no hooks for an interactive Codex session.** No probe covers hook trust in a session you drive, and a guard that fails open would promise more than it holds. What a Claude Code hook does for a Claude session, you do by hand here; the parity table in [`aidlc/adapters/README.md`](../adapters/README.md) gives each manual equivalent:

| What a Claude Code hook does | In an interactive Codex session |
|------------------------------|---------------------------------|
| Inject `resume --brief` at session start and compaction | Run `python aidlc/cli resume` first, and again after a compaction |
| Keep the prompt log | `python aidlc/cli log prompt --manual ...`, below |
| Hold a session end or a push while a hard review is missing | `python aidlc/cli check` before you stop, and `python aidlc/cli check --gate integration` before `git push` |
| Deny the agent the human-approval commands | An instruction: `AGENTS.md`'s human-approval rule |

**Inside a run, the executor wires its own.** With `executor = "codex-headless"`, each workflow node is one `codex exec` session that the executor starts with `--dangerously-bypass-hook-trust` and its own `-c hooks.<Event>=...` overrides for `SessionStart`, `PreToolUse`, and `PostToolUse`, each running `aidlc hook codex <Event>`. That hook judges every tool call the node makes, the human-approval commands included, fails closed inside itself, and never touches your Codex configuration (ADR-007; see the adapter README).

## The prompt log, by hand

The AIDLC prompt log can be populated manually:

```bash
python aidlc/cli log prompt --manual "what the user asked"
python aidlc/cli log response --manual "what Codex answered" --id <####>
```

A manual prompt carries no session id, so its index row goes to the local `manual.md` under `aidlc/prompt/sessions/`; nothing versioned changes. At task close-out, run `python aidlc/cli log rollup` to add one `aidlc/prompt/history.md` row per session, and commit it.

Codex's own `UserPromptSubmit` and `Stop` hooks could run the same commands, and so can any harness's pre/post-prompt hooks; the adapter does not configure them, for the reason above. Both commands read JSON from stdin (looking for `prompt`, `response`, `transcript_path`, `cwd`, `session_id`, `model` keys), so any harness that surfaces those payload shapes will integrate cleanly; a payload's `session_id` names its session file.

**Privacy posture.** The default `prompt_log.versioned = false` keeps full prompt and response bodies local, and the per-session index under `aidlc/prompt/sessions/` is always local — only the small `aidlc/prompt/history.md` index is committed, and only after `log rollup`. Flip `versioned` to `true` only after a deliberate decision: bodies often contain pasted snippets, internal discussion, or NDA-covered context.

## When the kit's CLI evolves

The Codex adapter is a thin instruction layer; it does not lock to a specific CLI version. If `python aidlc/cli` behavior changes, this file should rarely need to change too — the contract is "read these docs, produce these artifacts, run this checker," and that's stable across CLI revisions.
