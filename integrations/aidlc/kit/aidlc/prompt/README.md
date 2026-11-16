# Prompt Log

Record of every Claude prompt and response in this repository. The log survives `/clear`, session resumes, and harness upgrades.

> **Logging never dirties the working tree.** Each prompt is recorded in local files: its index row in `sessions/<session>.md` and its full body in `responses/####.md`. The versioned index, `history.md`, changes only when you run `python aidlc/cli log rollup`, which adds one row per session. `sessions/` is always gitignored. `responses/` is gitignored unless the project opts in via `prompt_log.versioned = true` in `aidlc.config.toml`. Bodies often contain pasted snippets, internal discussion, and other content you may not want versioned, so decide the privacy/audit trade-off deliberately before flipping the toggle.

---

## Layout

```
aidlc/prompt/
├── README.md          # this file
├── history.md         # versioned index, one row per session (added by `log rollup`)
├── sessions/          # local, gitignored: one index file per session
│   ├── 8c34f68b-a76b-496c-91c9-ffca4ea97639.md
│   └── manual.md      # prompts logged with no session id (--manual, Codex, generic)
└── responses/         # local unless prompt_log.versioned = true
    ├── 0001.md        # full prompt + full response for ID 0001
    ├── 0002.md
    └── ...
```

The 4-digit ID in a session file matches the filename in `responses/`. They are the same number.

### Index modes

`prompt_log.index` in `aidlc.config.toml` decides where a prompt's index row goes:

| Mode | A logged prompt writes | `history.md` changes |
|------|------------------------|----------------------|
| `session` (default) | a row in `sessions/<session>.md` | only through `aidlc log rollup` — one row per session |
| `history` | a row in `history.md`, one per prompt | on every prompt (the working tree is never clean) |

`aidlc doctor` fails the config on any other value, and logging then behaves as `session`. The rest of this page describes the default, `session`.

### `sessions/<session>.md` schema

```markdown
# Session 8c34f68b-a76b-496c-91c9-ffca4ea97639

| #### | Timestamp (UTC)      | Prompt preview                                 |
|------|----------------------|------------------------------------------------|
| 0001 | 2026-04-25T14:30:11Z | lets revisit our work on the aidlc; I need... |
| 0002 | 2026-04-25T14:42:03Z | shouldnt we put templates for requirements... |
```

The file name is the session id from the hook payload reduced to letters, digits, and `-`; a prompt without one goes to `manual.md`. The preview is the first ~80 characters of the prompt with newlines stripped. The full text lives in `responses/####.md`.

### `history.md` schema

```markdown
| Session                              | First (UTC)          | Last (UTC)           | Prompts | Prompt preview                                 |
|--------------------------------------|----------------------|----------------------|---------|------------------------------------------------|
| 8c34f68b-a76b-496c-91c9-ffca4ea97639 | 2026-04-25T14:30:11Z | 2026-04-25T16:02:40Z | 14      | lets revisit our work on the aidlc; I need... |
```

One row per session: its first and last prompt timestamps, how many prompts it logged, and the first prompt's preview. With `prompt_log.index = "history"` the table instead has one `| #### | Timestamp (UTC) | Session | Prompt preview |` row per prompt.

### `responses/####.md` schema

```markdown
# Prompt 0001

**Timestamp:** 2026-04-25T14:30:11Z
**Session:** session-abc12
**Working directory:** /path/to/project
**Model:** claude-opus-4-7

## Prompt

<full user prompt text, verbatim>

## Response

<full assistant response text, verbatim>
```

---

## How it gets populated

### Automatic (Claude Code with hooks)

Two hooks in `.claude/settings.json` call `aidlc/cli log`:

- `UserPromptSubmit` → `aidlc log prompt`. Allocates the next ID, appends the index row to the session's file, and stages the prompt body in `responses/<id>.md`.
- `Stop` → `aidlc/cli log response`. Reads the latest assistant turn from the transcript JSONL and appends it to the same `<id>.md` file.

If you copied this kit per the `README.md` install instructions, both hooks are wired up. New prompts log themselves with no further action.

### Rolling sessions into `history.md`

```bash
python aidlc/cli log rollup
```

Adds one `history.md` row for each session in `sessions/` that does not have one yet, then you commit `history.md` like any other change — at task close-out is a natural time. A session already in the index is skipped, so a second rollup adds nothing; prompts logged to a session after its rollup (a session still open, or `manual.md`) stay in `sessions/` and `responses/`. On `standard` and stronger profiles, `python aidlc/cli check` lists the sessions not yet rolled up as an audit-gate `info` finding (locally only: CI has no `sessions/`).

### Manual fallback

If you're working outside Claude Code (web app, API, another harness):

```bash
# Log a prompt — prints the assigned ID
python aidlc/cli log prompt --manual "the full prompt text here"

# Log the response, paired to that ID
python aidlc/cli log response --manual "the full response text here" --id 0042
```

The `--id` flag pairs a manual response to a previously-logged prompt. If you omit `--id`, the script pairs to the most recent prompt entry. Manual prompts carry no session id, so their index rows go to `sessions/manual.md`.

---

## Conventions

- **Append-only.** Never edit `history.md` or session rows after the fact. If a prompt was misclassified or contained a secret, leave the row and edit the response file body to `[REDACTED — see commit abc123 for rationale]`.
- **One ID per round trip.** A round trip is *one user prompt → one assistant final response*. Tool-use loops, plan-mode toggles, and thinking blocks are part of the same round trip; they live inside the response body.
- **No gaps.** IDs are sequential. If something fails partway through (the prompt logged but the response didn't), the next prompt still increments — but a missing `## Response` section in `<id>.md` is a known recoverable state. Run `python aidlc/cli log reconcile` to fill in missing responses from the transcript file.
- **Versioned vs. ignored.** `history.md` is versioned and changes only through `aidlc log rollup`. `sessions/` is always gitignored: `init` and `upgrade` add `aidlc/prompt/sessions/` to the project's `.gitignore`, and `aidlc doctor` warns when the line is missing. Whether to commit `responses/` is a project choice, controlled by `prompt_log.versioned`. The default is `false` (local-only): `init` adds `aidlc/prompt/responses/` to `.gitignore`. Setting it to `true` commits the bodies alongside the code that came out of them — useful for compliance-heavy projects, dangerous if prompts contain secrets.

---

## Privacy

The prompt log captures everything you typed and everything Claude responded with. Treat it like the rest of your codebase:

- Don't paste production credentials, customer PII, or NDA-covered content into prompts you don't want preserved.
- If something sensitive lands in `responses/####.md` after the fact, redact it: replace the body with `[REDACTED — <reason>]` and commit the redaction. The index row stays.
- A session's first-prompt preview reaches `history.md` at rollup; if that preview leaked something, edit the row before committing the rollup.
- For deeper audit, `git log -p aidlc/prompt/` shows every change ever made to the versioned log, redactions included.
