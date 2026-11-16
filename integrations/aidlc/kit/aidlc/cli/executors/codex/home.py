"""Where Codex comes from and where it keeps its state — one home per attempt.

The binary is `$AIDLC_CODEX_BIN`, the codex reviewer's `runner_bin`, or
PATH, never a guess. Each attempt gets its own `CODEX_HOME` (ADR-007
decision 3): owner-only, outside the project and the system temp dir,
holding a copy of the operator's login and, on Windows, the elevated
sandbox's setup records. A home is removed when its attempt ends, except a
succeeded writer's, kept until the run settles so a repair can resume its
thread. A home that cannot be removed raises `HomeCleanupError`: it holds
copied credentials. A run id is user input and a thread id provider data;
neither becomes a path component unless `_is_safe_name` holds.

Design: docs/architecture/ADR-007-codex-executor-enforcement.md,
docs/design/lld/DES-AIDLC-V2-HARNESS-LLD.md §2.10

Verifies: REQ-AIDLC-024, REQ-AIDLC-020
"""

from __future__ import annotations

import hashlib
import os
import re
import shutil
import stat
import sys
import uuid
from collections.abc import Mapping
from pathlib import Path
from typing import Any

BIN_ENV = "AIDLC_CODEX_BIN"


# The elevated Windows sandbox's one-time setup, relative to a Codex home
# (`sandbox_windows.unseeded_home_writes = false`).
SANDBOX_SETUP = (".sandbox/setup_marker.json", ".sandbox-secrets/sandbox_users.json",
                 "cap_sid", ".sandbox_migration")


class HomeCleanupError(RuntimeError):
    """A per-attempt CODEX_HOME, holding copied credentials, was left behind."""


# ---------------------------------------------------------------------------
# Finding the binary and the operator's Codex home
# ---------------------------------------------------------------------------


def resolve_codex(cfg: dict | None = None,
                  env: Mapping[str, str] | None = None) -> str | None:
    """The `codex` this executor runs, or None.

    `$AIDLC_CODEX_BIN` (what `doctor` and the probes read) > `[review]
    runner_bin` when the reviewer is codex > PATH. The desktop app's CLI is
    in a hashed directory off PATH and is never guessed. An override that
    does not exist is None, never a fallback to something else.
    """
    from aidlc.cli.executors.claude import resolve_binary

    environ = os.environ if env is None else env
    override = str(environ.get(BIN_ENV) or "").strip()
    if override:
        return resolve_binary("codex", override)
    review = (cfg or {}).get("review") or {}
    configured = ""
    if isinstance(review, dict) and str(review.get("runner") or "") == "codex":
        configured = str(review.get("runner_bin") or "").strip()
    return resolve_binary("codex", configured)


def operator_home(env: Mapping[str, str] | None = None) -> Path:
    """The operator's own Codex home: `$CODEX_HOME`, else `~/.codex`. Only
    ever read from (the login and the sandbox setup are copied out)."""
    environ = os.environ if env is None else env
    configured = str(environ.get("CODEX_HOME") or "").strip()
    return Path(configured) if configured else Path.home() / ".codex"


def default_home_root(env: Mapping[str, str] | None = None) -> Path:
    """Where per-attempt homes live: private, outside the project, and not
    the system temp dir (`isolation.temp_home_refuses_helper_aliases`)."""
    environ = os.environ if env is None else env
    if sys.platform == "win32":
        base = environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
        return Path(base) / "aidlc" / "codex-homes"
    state = environ.get("XDG_STATE_HOME") or str(Path.home() / ".local" / "state")
    return Path(state) / "aidlc" / "codex-homes"


def default_workspace_base(env: Mapping[str, str] | None = None) -> Path:
    """Where `codex-headless` attempt worktrees live (ADR-007 decision 5)."""
    return default_home_root(env).parent / "worktrees"


def default_full_access_base(env: Mapping[str, str] | None = None) -> Path:
    """Where the last confirmed `full_access` of each project is kept."""
    return default_home_root(env).parent / "full-access"


def project_id(root: Path | None) -> str:
    if root is None:
        return "adhoc"
    return hashlib.sha256(str(Path(root).resolve()).lower().encode()).hexdigest()[:16]


# ---------------------------------------------------------------------------
# Per-attempt homes
# ---------------------------------------------------------------------------


def _private_mkdir(path: Path) -> None:
    """Make `path` private. On Windows a plain `mkdir` under `%APPDATA%`
    inherits `CodexSandboxUsers:(RX)` (Codex's own sandbox setup grants it
    on the profile's AppData), so a protected owner-only DACL is set and
    read back (`codex_os.private_dir`)."""
    from aidlc.cli.executors import codex_os

    codex_os.private_dir(path)


def _remove_tree(path: Path) -> None:
    def retry(func: Any, target: str, _exc: Any) -> None:
        os.chmod(target, stat.S_IWRITE | stat.S_IREAD)
        func(target)
    if not path.exists():
        return
    if sys.version_info >= (3, 12):
        shutil.rmtree(path, onexc=retry)
    else:  # Python 3.11 has only the older hook
        shutil.rmtree(path, onerror=retry)


class CodexHomes:
    """The per-attempt `CODEX_HOME`s of one project's runs.

    Layout: `<home_root>/<project-id>/<run_id>/<random>/`, plus one index
    file per retained session, `<run_id>/sessions/<thread_id>`, naming the
    home it lives in. A file per session, written whole and renamed into
    place, so concurrent writers never share a read-modify-write, and a
    repair in a later runner process can still find its producer's home.

    Every path is checked to lie strictly inside this project's directory
    before it is created or removed: a run id is user input.
    """

    SESSIONS = "sessions"

    def __init__(self, home_root: Path, project: str, source: Path) -> None:
        self.root = Path(home_root) / project
        self.source = Path(source)
        self._private = False

    def run_dir(self, run_id: str) -> Path:
        return self._inside(self.root / _name(run_id, "run id"))

    def _inside(self, path: Path) -> Path:
        """`path`, if it is strictly inside this project's directory."""
        root = self.root.resolve()
        resolved = path.resolve()
        if resolved == root or root not in resolved.parents:
            raise ValueError(f"{path} is not inside {self.root}")
        return path

    def create(self, run_id: str, *, sandbox_setup: bool) -> Path:
        """A fresh home with the login (and the sandbox setup) copied in.
        A failure part-way removes what was copied before re-raising.

        The project's directory is made private before anything is created
        in it, and everything below inherits that: a sandboxed command can
        read neither the login nor the sandbox accounts' records."""
        if not self._private:
            _private_mkdir(self.root)
            self._private = True
        run_dir = self.run_dir(run_id)
        run_dir.mkdir(exist_ok=True)
        home = run_dir / uuid.uuid4().hex
        home.mkdir()
        try:
            shutil.copy(self.source / "auth.json", home / "auth.json")
            if sandbox_setup:
                for rel in SANDBOX_SETUP:
                    source = self.source / rel
                    if source.exists():
                        (home / rel).parent.mkdir(parents=True, exist_ok=True)
                        shutil.copy(source, home / rel)
        except BaseException:
            self.remove(home)
            raise
        return home

    def remove(self, home: Path) -> None:
        from aidlc.cli.executors import codex as package

        self._inside(home)
        try:
            # Read from the package when called: that is where a test sets it.
            package._remove_tree(home)
        except OSError as exc:
            raise HomeCleanupError(
                f"could not remove the Codex home {home}, which holds a copy of "
                f"the login; delete it by hand: {exc}") from exc
        if home.exists():
            raise HomeCleanupError(
                f"the Codex home {home} still exists after removal; it holds a "
                "copy of the login — delete it by hand")

    def retain(self, run_id: str, thread_id: str, home: Path) -> None:
        index = self.run_dir(run_id) / self.SESSIONS
        index.mkdir(parents=True, exist_ok=True)
        target = index / _name(thread_id, "thread id")
        temp = index / f".{target.name}.{uuid.uuid4().hex}.tmp"
        temp.write_text(home.name, encoding="utf-8")
        os.replace(temp, target)

    def retained(self, run_id: str, thread_id: str) -> Path | None:
        try:
            entry = self.run_dir(run_id) / self.SESSIONS / _name(thread_id, "thread id")
            name = entry.read_text(encoding="utf-8").strip()
        except (OSError, ValueError):
            return None
        try:
            home = self._inside(self.run_dir(run_id) / _name(name, "home"))
        except ValueError:
            return None
        return home if home.is_dir() else None

    def settle(self, run_id: str) -> None:
        """Remove every home of a run (it has ended)."""
        run_dir = self.run_dir(run_id)
        if run_dir.exists():
            self.remove(run_dir)

    def runs(self) -> list[str]:
        if not self.root.is_dir():
            return []
        return sorted(p.name for p in self.root.iterdir() if p.is_dir())


_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}")
# Windows device names, with or without an extension (`CON`, `nul.txt`,
# `COM1`): never usable as a file name there.
_WINDOWS_RESERVED = re.compile(r"(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(\..*)?",
                               re.IGNORECASE)


def _is_safe_name(value: str) -> bool:
    """Whether `value` can be one path component on every platform: a
    restricted character set, no `.` or `..`, no trailing dot (Win32 strips
    it, so `a.` would alias `a`), and no Windows device name."""
    return bool(value) and _NAME.fullmatch(value) is not None \
        and not value.endswith(".") \
        and _WINDOWS_RESERVED.fullmatch(value) is None


def _name(value: str, what: str) -> str:
    """`value` as a single path component, or ValueError. A run id is
    user input and a thread id is provider data; neither becomes a path
    unless `_is_safe_name` holds."""
    if not _is_safe_name(value or ""):
        raise ValueError(f"{what} {value!r} is not a safe directory name")
    return value
