"""A local process executor — argv only, deadline enforced, no shell.

The safest executor the kit ships, and the one whose defaults matter most,
because a command executor is where an orchestration layer most easily turns
into a remote code execution primitive.

Four rules:

**Never a shell.** `shell=True` would make every piece of untrusted content
that reaches an argument a potential command. The interface takes argv, and
that is the entire mitigation — there is no escaping to get right.

**A deadline is not optional.** Every invocation has one. On timeout the whole
process *tree* is killed, not just the parent: a child that outlives its parent
is a process nobody is watching and nobody will clean up.

**Output is capped, and truncation is reported.** Silent truncation is how a
diagnosis goes missing — the line the reader needed was in the part that got
cut, and nothing said so.

**The environment is allowlisted.** A subprocess inherits nothing by default.
Passing the parent environment is how a credential meant for one tool reaches
a different one.

Verifies: REQ-AIDLC-012, REQ-AIDLC-019
"""

from __future__ import annotations

import os
import shutil
import signal
import subprocess
import sys
import time
from contextlib import suppress
from pathlib import Path

from aidlc.cli.executors.base import (
    ExecutorCapabilities,
    ExecutorError,
    InvocationRequest,
    InvocationResult,
    TerminalReason,
    Usage,
    truncate,
)

DEFAULT_OUTPUT_LIMIT = 200_000

# Variables a child process genuinely needs. Everything else is dropped:
# a subprocess that inherits the parent environment inherits its credentials.
_ENV_ALLOWLIST = (
    "PATH", "HOME", "USERPROFILE", "TEMP", "TMP", "TMPDIR",
    "SYSTEMROOT", "COMSPEC", "LANG", "LC_ALL",
    "PYTHONUTF8", "PYTHONIOENCODING",
)


class CommandExecutor:
    """Runs one argv per invocation, in a working directory, under a deadline.

    `argv_for` maps a request to a command. A caller that does not supply one
    gets a refusal rather than a guess: inferring a command from instructions
    is exactly the shape of feature that turns prose into execution.
    """

    def __init__(self, argv_for=None, *, cwd: Path | None = None,
                 output_limit: int = DEFAULT_OUTPUT_LIMIT,
                 name: str = "command") -> None:
        self._argv_for = argv_for
        self._cwd = cwd
        self._output_limit = output_limit
        self._name = name
        self._running: dict[tuple[str, str], subprocess.Popen] = {}

    def capabilities(self) -> ExecutorCapabilities:
        return ExecutorCapabilities(
            name=self._name,
            structured_output=False,   # a process returns bytes, not a schema
            session_resume=False,      # each invocation is a fresh process
            streaming=False,
            cancellation=True,
            reports_usage=False,       # no tokens; duration only
            tools=frozenset({"run-tests", "run-build", "run-shell"}),
        )

    # -- invocation --------------------------------------------------------

    def invoke(self, request: InvocationRequest) -> InvocationResult:
        argv = self._resolve_argv(request)
        if not argv:
            return InvocationResult(
                "unavailable",
                detail="no argv resolved for this request; a command executor "
                       "will not infer a command from instructions")

        executable = shutil.which(argv[0]) if not Path(argv[0]).exists() else argv[0]
        if executable is None:
            return InvocationResult(
                "unavailable", detail=f"{argv[0]!r} is not on PATH")

        started = time.monotonic()
        key = (request.run_id, request.node_id)
        try:
            process = subprocess.Popen(
                argv,
                # The runner's per-node workspace wins over the default: a
                # writer must run inside its own worktree, never beside it.
                cwd=request.cwd or (str(self._cwd) if self._cwd else None),
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                stdin=subprocess.DEVNULL,
                env=self._environment(request),
                text=True,
                encoding="utf-8",
                errors="replace",
                # A new group/session is what makes killing the *tree*
                # possible. Without it, children outlive the parent.
                **_process_group_kwargs(),
            )
        except OSError as exc:
            return InvocationResult("unavailable", detail=str(exc))

        self._running[key] = process
        try:
            output, reason = self._wait(process, request.deadline_seconds)
        finally:
            self._running.pop(key, None)

        duration = time.monotonic() - started
        capped, was_truncated = truncate(output, self._output_limit)

        if reason == "completed" and process.returncode != 0:
            reason = "failed"  # a nonzero exit is a failure, not a completion

        return InvocationResult(
            reason=reason,
            output=capped,
            usage=Usage(duration_seconds=duration),
            detail=f"exit {process.returncode}" if process.returncode is not None
                   else "",
            truncated=was_truncated,
        )

    def _wait(self, process: subprocess.Popen,
              deadline_seconds: int) -> tuple[str, TerminalReason]:
        try:
            output, _ = process.communicate(timeout=deadline_seconds)
            return output or "", "completed"
        except subprocess.TimeoutExpired:
            self._kill_tree(process)
            # Drain whatever the process managed to emit before it was killed:
            # the reason it hung is usually in the last few lines.
            try:
                output, _ = process.communicate(timeout=10)
            except subprocess.TimeoutExpired:  # pragma: no cover - defensive
                output = ""
            return output or "", "timeout"

    def _resolve_argv(self, request: InvocationRequest) -> list[str]:
        if self._argv_for is None:
            return []
        argv = self._argv_for(request)
        if argv is None:
            return []
        if isinstance(argv, str):
            raise ExecutorError(
                "argv_for must return a list of arguments, not a string. A "
                "string would have to be split, and splitting is where shell "
                "injection lives.")
        return [str(part) for part in argv]

    def _environment(self, request: InvocationRequest) -> dict[str, str]:
        """Allowlisted parent variables plus the request's own.

        The request's `env` is where a caller puts a credential deliberately.
        Everything else the parent holds stays with the parent.
        """
        env = {name: os.environ[name] for name in _ENV_ALLOWLIST
               if name in os.environ}
        env.update(request.env)
        env.setdefault("PYTHONUTF8", "1")
        return env

    # -- cancellation ------------------------------------------------------

    def cancel(self, run_id: str, node_id: str) -> bool:
        process = self._running.get((run_id, node_id))
        if process is None:
            return False
        self._kill_tree(process)
        return True

    @staticmethod
    def _kill_tree(process: subprocess.Popen) -> None:
        """Kill the process and everything it started.

        A child that outlives its parent is a process nobody is watching, and
        on a shared machine it is still holding the workspace lock.
        """
        try:
            if sys.platform == "win32":
                subprocess.run(
                    ["taskkill", "/F", "/T", "/PID", str(process.pid)],
                    capture_output=True, check=False, timeout=10)
            else:
                os.killpg(os.getpgid(process.pid), signal.SIGKILL)
        except (OSError, subprocess.SubprocessError):
            # Already gone, or we cannot reach it. Fall back to the parent.
            with suppress(OSError):
                process.kill()


def _process_group_kwargs() -> dict:
    """Platform-specific flags that put the child in its own group."""
    if sys.platform == "win32":
        return {"creationflags": getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)}
    return {"start_new_session": True}


__all__ = ["DEFAULT_OUTPUT_LIMIT", "CommandExecutor"]
