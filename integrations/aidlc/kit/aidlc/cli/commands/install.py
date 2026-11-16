"""`aidlc install <integration>` — install optional integrations.

The kit ships with a small registry of optional Python packages that
host projects can pull in via the CLI rather than copy-pasting pip
commands from the docs. Today the only entry is `graphify`
(https://graphify.net/), pinned to the version the kit was last
validated against; new entries are a one-line addition to
`_INTEGRATIONS` below.

For integrations that ship their own per-tool installers (graphify
registers a `/graphify` skill for Claude Code, a `~/.codex/config.toml`
entry for Codex, etc.), `aidlc install` also wires the integration into
whichever AI-coding-agent adapter the project already uses. The adapter
is auto-detected from its marker file (CLAUDE.md → claude-code,
AGENTS.md → codex, AI_AGENT.md → generic) unless `--agent` is passed
explicitly. This mirrors the adapter selection in `aidlc init`.

The command is opt-in — `aidlc init` never invokes it. That keeps the
install path predictable for users who don't want or can't reach
external indexes (e.g. air-gapped CI).

Usage:
    aidlc install graphify                 # pip + per-tool setup for detected adapters
    aidlc install graphify --agent codex   # force a specific adapter
    aidlc install graphify --python ./venv/bin/python
    aidlc install graphify --no-agent-setup  # pip install only
    aidlc install graphify --dry-run       # print the commands, don't run
"""

from __future__ import annotations

import argparse
import subprocess
import sys
from pathlib import Path
from typing import NamedTuple

from aidlc.cli import config as cfg_mod


class _Integration(NamedTuple):
    package: str        # pip distribution name (what `pip install` takes)
    version: str
    homepage: str
    module: str | None  # import name for `python -m <module>`; None = no per-tool setup


# name (as typed on the CLI) -> integration metadata.
# NB: graphify's pip distribution is `graphifyy` (two y's) while its import
# module is `graphify` (one y) — they are deliberately different.
_INTEGRATIONS: dict[str, _Integration] = {
    "graphify": _Integration(
        package="graphifyy",
        version="0.8.13",
        homepage="https://graphify.net/",
        module="graphify",
    ),
}


# AIDLC adapter name -> the integration's per-tool install subcommand.
# Adapters absent from this map have no per-tool installer (e.g. generic).
_GRAPHIFY_TOOLS: dict[str, str] = {
    "claude-code": "claude",
    "codex": "codex",
}

# Adapter -> marker file used to auto-detect which adapter(s) a project uses.
# Matches the destination files written by `aidlc init`'s ADAPTERS map.
_ADAPTER_MARKERS: dict[str, str] = {
    "claude-code": "CLAUDE.md",
    "codex": "AGENTS.md",
    "generic": "AI_AGENT.md",
}


def _pip_command(python: str, integration: _Integration) -> list[str]:
    return [python, "-m", "pip", "install",
            f"{integration.package}=={integration.version}"]


def _agent_command(python: str, integration: _Integration, tool: str) -> list[str]:
    assert integration.module is not None
    return [python, "-m", integration.module, tool, "install"]


def _detect_adapters(root: Path) -> list[str]:
    """Return the adapters in use, inferred from marker files in the root."""
    return [a for a, marker in _ADAPTER_MARKERS.items() if (root / marker).exists()]


def _run(cmd: list[str]) -> int:
    """Run a command, returning its exit code. -1 if the binary is missing."""
    try:
        completed = subprocess.run(cmd, check=False)
    except FileNotFoundError as exc:
        print(f"aidlc install: command not found: {exc}", file=sys.stderr)
        return -1
    return completed.returncode


def run(args: argparse.Namespace) -> int:
    name: str = args.integration
    integration = _INTEGRATIONS.get(name)
    if integration is None:
        print(
            f"aidlc install: unknown integration {name!r}; "
            f"valid: {sorted(_INTEGRATIONS)}",
            file=sys.stderr,
        )
        return 2

    python = args.python or sys.executable
    root = cfg_mod.project_root(args.root)

    # Decide which adapters to wire the integration into.
    do_agent_setup = (
        integration.module is not None and not getattr(args, "no_agent_setup", False)
    )
    selected_adapters: list[str] = []
    if do_agent_setup:
        selected_adapters = (
            list(args.agent) if getattr(args, "agent", None)
            else _detect_adapters(root)
        )

    pip_cmd = _pip_command(python, integration)

    # --- dry-run: show everything, run nothing -----------------------------
    if args.dry_run:
        print(f"aidlc install: would run: {' '.join(pip_cmd)}")
        for adapter in selected_adapters:
            tool = _GRAPHIFY_TOOLS.get(adapter)
            if tool is None:
                print(f"aidlc install: would skip {adapter} "
                      f"({name} has no per-tool installer for it)")
                continue
            cmd = _agent_command(python, integration, tool)
            print(f"aidlc install: would run: {' '.join(cmd)}")
        return 0

    # --- pip install -------------------------------------------------------
    print(f"aidlc install: {integration.package}=={integration.version} "
          f"(from {integration.homepage})")
    print(f"  $ {' '.join(pip_cmd)}")
    rc = _run(pip_cmd)
    if rc != 0:
        status = "not found" if rc == -1 else f"status {rc}"
        print(f"aidlc install: pip step failed ({status})", file=sys.stderr)
        return 1 if rc == -1 else rc
    print(f"aidlc install: installed {integration.package}=={integration.version}")

    # --- per-tool setup ----------------------------------------------------
    if do_agent_setup and not selected_adapters:
        print("aidlc install: no AI-agent adapter detected (no CLAUDE.md / "
              "AGENTS.md / AI_AGENT.md). Skipping per-tool setup; pass "
              "--agent to force one.")

    worst = 0
    for adapter in selected_adapters:
        tool = _GRAPHIFY_TOOLS.get(adapter)
        if tool is None:
            print(f"aidlc install: {name} has no per-tool installer for "
                  f"adapter {adapter!r}; skipping.")
            continue
        cmd = _agent_command(python, integration, tool)
        print(f"aidlc install: wiring {name} into {adapter} ({tool})")
        print(f"  $ {' '.join(cmd)}")
        rc = _run(cmd)
        if rc != 0:
            status = "not found" if rc == -1 else f"status {rc}"
            print(f"aidlc install: per-tool setup for {adapter} failed "
                  f"({status})", file=sys.stderr)
            worst = 1 if rc == -1 else rc

    return worst
