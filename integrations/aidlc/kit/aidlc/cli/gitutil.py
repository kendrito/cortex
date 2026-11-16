"""The one place the kit runs git (Task 121).

Six modules each carried their own `subprocess.run(["git", ...])`, with
three return contracts and three timeouts. The call itself lives here once;
each caller keeps what is genuinely its own — its timeout, the `-c` flags it
needs, and what a failure means to it (a `None` it reports as "no git", or a
`WorkspaceError` that fails a node).

`run` never raises for a missing git or a timeout: it returns None, so a
caller can tell "git said no" (a non-zero return code) from "no git" and
decide which of the two it can tolerate. The kit must work where git is not
installed.

Design: docs/design/lld/DES-AIDLC-V2-HARNESS-LLD.md §5

Verifies: REQ-AIDLC-013, REQ-AIDLC-015
"""

from __future__ import annotations

import subprocess
from collections.abc import Iterable
from pathlib import Path


def run(root: Path | str, *args: str, timeout: float = 10,
        config: Iterable[str] = ()) -> tuple[int, str, str] | None:
    """Run `git -c <config>... -C root <args>`.

    Returns `(returncode, stdout, stderr)` — text, decoded as UTF-8 with
    undecodable bytes replaced — or None when git is not installed or did
    not finish within `timeout` seconds. Each entry of `config` is one
    `name=value` setting, passed as `-c name=value` before `-C`.
    """
    flags = [flag for setting in config for flag in ("-c", setting)]
    try:
        proc = subprocess.run(
            ["git", *flags, "-C", str(root), *args],
            check=False,
            capture_output=True,
            text=True, encoding="utf-8", errors="replace",
            timeout=timeout,
        )
    except (FileNotFoundError, subprocess.TimeoutExpired):
        return None
    return proc.returncode, proc.stdout, proc.stderr


__all__ = ["run"]
