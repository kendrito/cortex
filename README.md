# Cortex

> **Hand-off build 0.2.0-rc.2.cortex.4.** This branch hands the build to the team that will test it. Start with [handoff/README.md](handoff/README.md): the hand-off notes, the current status (no live scenario has passed yet), the full test plan and the test rig.

Cortex is a security-focused, plugin-based agent harness built on [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) and [Cordis](https://github.com/cordiverse/cordis). The exact imported version, tag, and commit are pinned in [upstream.json](upstream.json); [the synchronization record](docs/cortex-upstream-sync.md) documents the imported scope and Cortex's security exclusions.

## Privacy policy

The shipped profiles have no telemetry exporters, product analytics service, DeepSeek account onboarding, automatic session uploads, official provider defaults, or web grounding packages. Neither `web_search` nor `web_fetch` is registered. Settings → Models configures only an HTTP(S) loopback OpenAI-compatible gateway, such as a local LiteLLM instance. Existing external provider entries cannot be added, edited, deleted, or probed through that UI. Advanced file configuration remains an administrator-controlled capability.

Both Codex and Claude Code subagent providers are available. Cortex disables their supported telemetry and feedback settings and excludes their web search/fetch features when launching them. The experimental Stagehand browser dependency is patched to disable trace collection and export. Desktop update checks and remote update feeds are disabled. Plugin installation has no default fallback registry or automatic registry probes. These settings do not make tool execution a network firewall: configured models, browser automation, shell commands, explicitly configured MCP servers, and downloads can use the network when invoked.

[SECURITY-AUDIT.md](SECURITY-AUDIT.md) describes the earlier fork revision only. It is not an audit of this updated tree. See [the synchronization and migration notes](docs/cortex-upstream-sync.md) for scope, retained restrictions, compatibility changes, and validation limits.

## Run

Use Node.js within the supported engine range and the package manager version declared in `package.json`.

```sh
pnpm install
pnpm run build
pnpm run build:integrations
pnpm cortex web
```

`build:integrations` installs and builds the built-in integrations under `integrations/` (local memory, Brain, the progress board, Skills Manager and AIDLC). Each is a standalone npm project, so the workspace build does not reach it; the step reaches the npm registry the first time.

The Web UI listens on `http://127.0.0.1:3080` by default. Configure a local model gateway before starting a model turn. Other entry points include `pnpm cortex --profile headless "run the tests"`, `pnpm cortex --profile tui`, and `pnpm cortex --dump-config`.

Windows web and desktop profiles enable the experimental native Computer Use driver by default. It can observe and interact with the desktop through session tools; screenshots used by an image-capable model are sent to your configured model provider. See [Computer Use](docs/subsystems/computer-use.md) for permissions and disabling or switching providers. Headless and SDK profiles do not enable it automatically.

Web and desktop profiles also enable Playwright browser automation and local full-text conversation search. Browser automation does not add web grounding tools. The embedded code editor is removed; Cortex does not launch a VS Code or code-server sidecar.

Five features ship built in. Four are not listed on the Plugins page, so they cannot be switched off or uninstalled there:

- **Local memory** ([MemOS](integrations/memos/README.md)) recalls past context and, after each few turns, keeps only what is important and likely to stay true (preferences, standing rules, decisions, stable project facts) on this machine.
- **Brain** ([memos-brain](integrations/memos-brain/README.md)) explores what memory has learned. Its tab is also where memory is paused, or reset to forget everything learned.
- **Progress board** ([progress-board](integrations/progress-board/README.md)) sits above the composer with an estimated bar, the agent's task list and a live row per subagent.
- **Skills Manager** ([skills-manager](integrations/skills-manager/CORTEX-PORT.md)) manages local skills in Settings → Skills. It is a port of an Apache-2.0 project and keeps that license.

The fifth, **AIDLC** ([docs/cortex-aidlc.md](docs/cortex-aidlc.md)), is on from the start. A request that needs a plan starts it for that session; **Plugins → AIDLC → Auto start** chooses `auto`, `suggest` or `off`, and `/aidlc on` and `/aidlc off` start or leave it by hand. AIDLC kit 0.2.0 ships with Cortex, so nothing is installed separately; gate checks and approvals need CPython 3.11 or newer. Nothing is written to a workspace before you click **Set up AIDLC**.

On Windows x64, [Testy](packages/extensions/testy/README.md) is included as an optional built-in plugin. Describe a workflow to discover the application, create and run an AI test, and review screenshots and assertions inside Cortex. Testy uses the selected Cortex model and is also available as MCP tools in chats.

## Configuration

Configuration lives in `$CORTEX_HOME` (default `~/.cortex`). The active profile's `cordis.patch.yml` holds provider routes, model selections, and UI preferences; `.credentials.yaml` holds referenced credentials; `AGENTS.md` supplies workspace instructions. Legacy `settings.yaml` is imported once and renamed to `settings.yaml.imported`; rejected sections remain in that backup. Back up the home directory and persisted sessions before upgrading. Consult the [upstream upgrade guides](docs/upgrade-guide) alongside the [Cortex migration notes](docs/cortex-upstream-sync.md).

## Development

Start with [development](docs/development.md) and [architecture](docs/architecture.md). `pnpm run typecheck`, `pnpm run lint`, and `pnpm run test` cover separate validation surfaces. Real model fixture recording requires an explicitly configured local test gateway; it is not part of a keyless test run.

Cortex versions combine the imported DeepSeek version with a Cortex release counter, such as `0.2.0-rc.2.cortex.1`. Annotated `cortex-v<version>` tags include the upstream baseline. See [preparing and tagging a version](docs/cortex-releases.md) for the version update and GitHub tagging procedure.

## Licence

[MIT](LICENSE). Upstream and third-party attribution remains in the source tree.
