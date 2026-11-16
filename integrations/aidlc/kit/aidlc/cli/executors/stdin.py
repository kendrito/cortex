"""A command executor that feeds the prompt on stdin.

The `aidlc review` reviewer takes its prompt on standard input rather than as
an argument, which matters for two reasons: a prompt is far larger than any
platform's argument limit, and an argument is visible in the process list to
every other user on the machine.

Otherwise identical to `CommandExecutor` — argv only, never a shell, deadline
enforced, output capped, environment allowlisted.

Verifies: REQ-AIDLC-012, REQ-AIDLC-019
"""

from __future__ import annotations

import subprocess
import time

from aidlc.cli.executors.base import (
    ExecutorCapabilities,
    InvocationRequest,
    InvocationResult,
    TerminalReason,
    Usage,
    truncate,
)
from aidlc.cli.executors.command import DEFAULT_OUTPUT_LIMIT, CommandExecutor


class StdinCommandExecutor(CommandExecutor):
    """Runs a fixed argv, writing `request.instructions` to stdin."""

    def __init__(self, argv: list[str], *, name: str = "stdin-command",
                 output_limit: int = DEFAULT_OUTPUT_LIMIT) -> None:
        super().__init__(argv_for=lambda _request: argv, name=name,
                         output_limit=output_limit)
        self._argv = argv

    def capabilities(self) -> ExecutorCapabilities:
        base = super().capabilities()
        return ExecutorCapabilities(
            name=base.name,
            structured_output=False,
            session_resume=False,
            streaming=False,
            cancellation=True,
            reports_usage=False,
            tools=base.tools,
        )

    def invoke(self, request: InvocationRequest) -> InvocationResult:
        started = time.monotonic()
        reason: TerminalReason = "completed"
        output = ""
        returncode: int | None = None
        try:
            proc = subprocess.run(
                self._argv,
                input=request.instructions,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=request.deadline_seconds,
                env=self._environment(request),
                cwd=request.cwd or None,
                check=False,
            )
            output = proc.stdout or ""
            returncode = proc.returncode
            if returncode != 0:
                reason = "failed"
        except subprocess.TimeoutExpired as exc:
            reason = "timeout"
            output = _as_text(exc.stdout)
        except FileNotFoundError:
            reason = "unavailable"
        except OSError as exc:
            reason = "unavailable"
            output = str(exc)

        capped, was_truncated = truncate(output, self._output_limit)
        return InvocationResult(
            reason=reason,
            output=capped,
            usage=Usage(duration_seconds=time.monotonic() - started),
            detail=f"exit {returncode}" if returncode is not None
                   else f"{self._argv[0]!r} could not be run",
            truncated=was_truncated,
        )


def _as_text(raw: object) -> str:
    if raw is None:
        return ""
    if isinstance(raw, bytes):
        return raw.decode("utf-8", errors="replace")
    return str(raw)


__all__ = ["StdinCommandExecutor"]
