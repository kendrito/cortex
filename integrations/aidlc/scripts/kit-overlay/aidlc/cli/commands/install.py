"""`aidlc install <integration>` and `aidlc graphify` — tools that ship with Cortex.

Nothing is downloaded and nothing is installed: Cortex carries Graphify (https://graphify.net/) and everything it
needs, pinned and checksummed. `aidlc install graphify` checks that the bundled copy runs on this machine;
`aidlc graphify` runs it. It works from local files only and refuses every internet connection.

Usage:
    aidlc install graphify           # check the bundled copy
    aidlc graphify update .          # build or refresh the code graph
    aidlc graphify query "<question>"
    aidlc graphify --help
"""

from __future__ import annotations

import argparse
import os
import subprocess
import sys
from pathlib import Path

from aidlc.cli import config as cfg_mod

# Where the bundle is when this file runs from the kit inside Cortex: <integration>/kit/aidlc/cli/commands/install.py
# and <integration>/vendor/graphify. A copy of the kit in a project names the bundle with AIDLC_GRAPHIFY_HOME.
_HOME_VARIABLE = "AIDLC_GRAPHIFY_HOME"


def _launcher() -> Path | None:
    configured = os.environ.get(_HOME_VARIABLE)
    home = Path(configured) if configured else Path(__file__).resolve().parents[4] / "vendor" / "graphify"
    launcher = home / "run.py"
    return launcher if launcher.is_file() else None


def _missing(command: str) -> int:
    print(
        f"aidlc {command}: this copy of the kit has no Graphify beside it. Run the kit that ships with Cortex, or set "
        f"{_HOME_VARIABLE} to Cortex's vendor/graphify folder. Nothing is downloaded.",
        file=sys.stderr,
    )
    return 1


def _command(python: str, launcher: Path, arguments: list[str]) -> list[str]:
    return [python, "-I", "-S", "-B", "-X", "utf8", str(launcher), *arguments]


def run(args: argparse.Namespace) -> int:
    launcher = _launcher()
    if launcher is None:
        return _missing("install")
    command = _command(args.python or sys.executable, launcher, ["--version"])
    if args.dry_run:
        print(f"aidlc install: would run: {' '.join(command)}")
        return 0
    try:
        checked = subprocess.run(command, check=False)
    except FileNotFoundError as exc:
        print(f"aidlc install: command not found: {exc}", file=sys.stderr)
        return 1
    if checked.returncode != 0:
        print("aidlc install: the bundled Graphify did not start", file=sys.stderr)
        return checked.returncode
    print("aidlc install: Graphify is included with Cortex; nothing to download. Run: aidlc graphify update .")
    return 0


def run_graphify(args: argparse.Namespace) -> int:
    launcher = _launcher()
    if launcher is None:
        return _missing("graphify")
    arguments = list(args.graphify_args)
    return subprocess.run(
        _command(sys.executable, launcher, arguments), cwd=cfg_mod.project_root(args.root), check=False,
    ).returncode
