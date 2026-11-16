"""Full access — an opt-in grant read from the commit, never the working tree.

An agent opted into `[orchestration.codex] full_access` runs without the OS
sandbox. The grant a run uses is the snapshot `aidlc run start` recorded
from HEAD's committed config (ADR-007 decision 7); a committed change
since refuses the attempt (`codex-full-access-changed`), and `run start`
refuses a grant that differs from the one the operator last confirmed,
which is kept outside the project.

Design: docs/architecture/ADR-007-codex-executor-enforcement.md,
docs/design/lld/DES-AIDLC-V2-HARNESS-LLD.md §2.10

Verifies: REQ-AIDLC-024, REQ-AIDLC-020
"""

from __future__ import annotations

import json
import os
import subprocess
import uuid
from collections.abc import Sequence
from pathlib import Path

from aidlc.cli.executors.codex.home import project_id
from aidlc.cli.executors.command import CommandExecutor

CONFIG_FILE = "aidlc/aidlc.config.toml"


class FullAccessMixin(CommandExecutor):
    """The run's recorded grant, and the refusal when HEAD's differs."""

    root: Path | None

    def full_access_snapshot(self, run_id: str) -> tuple[str, ...] | None:
        """The `full_access` value `run start` recorded for this run, or None."""
        from aidlc.cli.orchestration import ledger as led

        if self.root is None:
            return None
        try:
            with led.open_ledger(self.root, run_id, create=False) as ledger:
                events = ledger.events_of_type(run_id, ("codex.full_access",))
        except Exception:
            return None
        if not events:
            return None
        agents = events[0].payload.get("agents") or []
        return tuple(str(a) for a in agents if isinstance(a, str))

    def _full_access_refusal(self, run_id: str) -> str:
        """`codex-full-access-changed` when the committed grant differs from
        the run's snapshot (or the run has none and the commit grants any)."""
        try:
            committed = committed_full_access(self.root)
        except ValueError as exc:
            return f"codex-full-access-changed: the committed config cannot be read ({exc})"
        recorded = self.full_access_snapshot(run_id) or ()
        if set(committed) == set(recorded):
            return ""
        added = sorted(set(committed) - set(recorded))
        removed = sorted(set(recorded) - set(committed))
        return ("codex-full-access-changed: [orchestration.codex] full_access in "
                f"HEAD's {CONFIG_FILE} differs from the value this run started "
                f"with (added {added or 'none'}, removed {removed or 'none'}). A "
                "grant never changes mid-run: finish or cancel the run, and start "
                "a new one with --confirm-full-access.")


def committed_full_access(root: Path | None) -> tuple[str, ...]:
    """`[orchestration.codex] full_access` in HEAD's committed config
    (`git show HEAD:aidlc/aidlc.config.toml`), never the working tree's.
    No committed config is no grant; a config that is not TOML raises
    ValueError (the caller refuses)."""
    import tomllib

    from aidlc.cli import config as cfg_mod

    if root is None:
        return ()
    try:
        proc = subprocess.run(["git", "-C", str(root), "show", f"HEAD:{CONFIG_FILE}"],
                              capture_output=True, text=True, encoding="utf-8",
                              errors="replace", timeout=30)
    except (OSError, subprocess.SubprocessError) as exc:
        raise ValueError(f"git show HEAD:{CONFIG_FILE} failed: {exc}") from exc
    if proc.returncode != 0:
        return ()
    try:
        data = tomllib.loads(proc.stdout)
    except tomllib.TOMLDecodeError as exc:
        raise ValueError(f"HEAD:{CONFIG_FILE} is not valid TOML: {exc}") from exc
    return cfg_mod.codex_full_access(data)


def last_confirmed_full_access(root: Path, base: Path | None = None) -> tuple[str, ...]:
    """The `full_access` value the operator last ran with in this project,
    kept outside it; () for a project with no earlier Codex run."""
    from aidlc.cli.executors import codex as package

    # Read from the package when called: that is where a test sets it.
    path = (base or package.default_full_access_base()) / f"{project_id(root)}.json"
    try:
        value = json.loads(path.read_text(encoding="utf-8")).get("agents") or []
    except (OSError, ValueError, AttributeError):
        return ()
    return tuple(str(v) for v in value if isinstance(v, str))


def record_confirmed_full_access(root: Path, agents: Sequence[str], *,
                                 base: Path | None = None) -> None:
    from aidlc.cli.executors import codex as package
    from aidlc.cli.executors import codex_os

    # Read from the package when called: that is where a test sets it.
    directory = codex_os.private_dir(base or package.default_full_access_base())
    path = directory / f"{project_id(root)}.json"
    temp = directory / f".{path.name}.{uuid.uuid4().hex}.tmp"
    temp.write_text(json.dumps({"project": str(Path(root).resolve()),
                                "agents": sorted(set(agents))}), encoding="utf-8")
    os.replace(temp, path)


def full_access_change(committed: Sequence[str],
                       previous: Sequence[str]) -> tuple[list[str], list[str]]:
    """(added, removed) agents between two `full_access` values."""
    return (sorted(set(committed) - set(previous)),
            sorted(set(previous) - set(committed)))
