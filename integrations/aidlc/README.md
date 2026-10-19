# Cortex AIDLC

Runs chosen Cortex sessions under the [AIDLC](#getting-the-kit) lifecycle: a file-based development process kept in the workspace's `aidlc/` folder, with phases closed by gates (G-REQ through G-AUD), tasks under `aidlc/tasks/`, a task tracker, a prompt log and review records.

This integration does not contain AIDLC. It drives an AIDLC kit you install separately, by running the kit's own command-line interface.

## Getting the kit

AIDLC is distributed by its authors; this repository does not ship or mirror it. Get a copy of the kit from them (version 0.2.0 or later) and keep it in a folder outside your projects. The kit needs Python 3.11 or newer and nothing else.

Put the kit in a folder named `aidlc` beside the Cortex checkout, in the Cortex home, or in your user folder, and Cortex finds it on its own: switching AIDLC on is the only step. To use a kit somewhere else, point Cortex at it, either way:

- **Plugins → AIDLC → Kit folder**: the absolute path of the folder that holds `aidlc/cli`.
- **`AIDLC_KIT`** environment variable, used when the setting is empty.

A setting or `AIDLC_KIT` always wins over the folders Cortex looks in.

The AIDLC card checks the kit when it opens and shows the version it found, or why it cannot use it.

## Settings

All on the AIDLC card on the Plugins page:

| Setting | Default | What it does |
|---|---|---|
| Enable AIDLC | off | Shows the AIDLC toggle in the composer of new sessions. Off means no session can use AIDLC and nothing below runs. |
| Kit folder | empty (uses `AIDLC_KIT`, then an `aidlc` folder beside Cortex, in the Cortex home or in your user folder) | Where the kit is installed. A kit inside the session's own workspace is refused. |
| Python | `python` | The interpreter that runs the kit. |
| Profile | `minimal` | Profile a first install in a workspace uses (`minimal`, `standard`, `full`). |
| Adoption mode | `governance` | Mode a first install uses (`governance`, `assisted`, `orchestrated`). |

## What the toggle does

With AIDLC enabled, a new (blank) session shows an **AIDLC** chip at the left of the composer, titled "Run this session under the AIDLC lifecycle".

- Click it to switch the session on, click again to switch it off. The choice is fixed when you send the first message: the chip disappears and an AIDLC session shows a read-only **AIDLC** badge in its header.
- The first time you switch it on in a workspace with no `aidlc/aidlc.config.toml`, a popover lists what the kit's install would write (from the kit's own `init --dry-run`). **Apply and turn on** installs it with `init --agent generic --mode <mode> --profile <profile> --non-interactive` and then switches the session on. **Cancel** leaves the session off and writes nothing. Cortex never installs without that confirmation.
- The same is available as a command: `/aidlc on`, `/aidlc off`, `/aidlc status`, and `/aidlc init` (typing it is the confirmation).

A session running under AIDLC gets:

- **Lifecycle guidance**: a short prompt section written for Cortex (it points the agent at the project's own `aidlc/` documents rather than restating them), plus the kit's live `resume --brief` view, refreshed after every turn.
- **Tools**: `aidlc_status`, `aidlc_check` (optionally one gate) and `aidlc_resume`, each returning the kit's JSON.
- **Prompt logging**: each prompt and the turn's final reply go to the kit's prompt log (`log prompt` / `log response`) under `aidlc/prompt/`.
- **Guards** before shell and file-writing tools: Cortex's `bash`/`terminal_send` and `pwsh` calls are shown to the kit as `Bash`/`PowerShell`, and `write`, `edit` and `str_replace_editor` as `Write`/`Edit`. The kit's `review guard` (human approvals and review records) judges every such call, and `review push-guard` judges `git push` and `gh pr merge`. Exit 2 denies the call with the kit's reason. Subagents of an AIDLC session are guarded the same way.
- **Stop guard**: at the end of a turn the kit's `review stop-guard` can hold the turn open once, when a hard gate lacks a passing review.

If the kit is missing, misconfigured or crashes, the guards fail open: the call goes ahead, the agent gets one warning per session, and the header badge turns amber with the reason in its tooltip. A broken kit never blocks a session.

## Safety

- The kit always runs from the configured install, never from the copy of `aidlc/cli` that `init` writes into the repository.
- Python runs isolated (`-I -S -B`): the workspace is not on its module path and `PYTHON*` variables are ignored. The environment is Cortex's scrubbed subprocess environment plus `CLAUDE_PROJECT_DIR` set to the session workspace.
- Only `init`, `status`, `check`, `resume`, `log` and the three review guards are ever run. Commands that reach the network or a model (`doctor`, `install`, `review run`) and the commands that create or seal a human approval are never run.
- The HTTP routes (`/api/aidlc/state|plan|init|kit`) take a session id and derive the workspace from the live session, never from the request.

## How it is built

- `src/core.ts`: the pure model (settings, the projection fold, tool mapping, guard verdicts, how the kit is located and invoked).
- `src/host.ts`: the Cortex host plugin (projection, prompt, tools, command, hooks, routes).
- `src/client.ts`: the composer chip and consent popover, the header badge and the Plugins card.

The on/off state is the `aidlc` session projection, folded from the session's own `/aidlc on|off` command records, so it survives resume and fork without a custom event type. The plugin is protected (it always loads, so the plugin manager cannot unload it), and its own card on the Plugins page is the user-facing switch.

```sh
npm ci --ignore-scripts
npm run build
npm test                 # fake kit fixture
AIDLC_KIT=/path/to/kit npm test   # also runs the real-kit test
```

Inside the Cortex repository, `pnpm run build:integrations` installs, links and builds it with the other built-in integrations.
