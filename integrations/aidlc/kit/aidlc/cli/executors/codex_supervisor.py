"""Bind a Codex process tree to its runner and its attempt on POSIX (Task 103).

    python codex_supervisor.py <runner-pid> <command> [args...]

Windows binds every `codex exec` to its attempt with a kill-on-close job
object (`codex_os.Job`, closed when the attempt ends). POSIX has no such
object without privileges, so the runner starts this supervisor instead.
It runs the command as the leader of a **process group of its own**,
passing stdin, stdout, and stderr straight through, and kills that whole
group (the command and everything it started that stayed in the group):

- when the command exits, so a background descendant does not outlive its
  attempt; the supervisor then exits with the command's status;
- when its parent, the runner, goes away: a parent-death signal on Linux,
  and on every POSIX system a check twice a second that the parent pid is
  still the runner's;
- when it is sent SIGTERM, SIGINT, or SIGHUP (the executor's cancel and
  deadline send SIGTERM first, then kill the supervisor).

A descendant that starts a session of its own (`setsid`) leaves the group
and is not covered: POSIX offers nothing an unprivileged process can hold
that would follow it (recorded in ADR-007 as residual risk).

Not imported by the kit: it is run as a program.

Verifies: REQ-AIDLC-019
"""

from __future__ import annotations

import contextlib
import os
import signal
import subprocess
import sys
import threading
import time

_group: list[int] = []


def _kill_group() -> None:
    if sys.platform != "win32" and _group:
        with contextlib.suppress(OSError):
            os.killpg(_group[0], signal.SIGKILL)


def _stop(*_args: object) -> None:
    _kill_group()
    os._exit(137)


def main(argv: list[str]) -> int:
    if sys.platform == "win32":             # Windows binds Codex with a job object
        print("codex_supervisor.py is for POSIX", file=sys.stderr)
        return 2
    if len(argv) < 2:
        print("usage: codex_supervisor.py <runner-pid> <command> [args...]",
              file=sys.stderr)
        return 2
    runner = int(argv[0])
    if sys.platform.startswith("linux"):
        try:
            import ctypes
            libc = ctypes.CDLL(None, use_errno=True)
            libc.prctl(1, signal.SIGTERM)   # PR_SET_PDEATHSIG
        except OSError:
            pass
    stops = {signal.SIGTERM, signal.SIGINT, signal.SIGHUP}
    for sig in stops:
        signal.signal(sig, _stop)
    # Held back until the child's group is known: a stop that arrives while
    # the child is being started is delivered once there is a group to kill.
    signal.pthread_sigmask(signal.SIG_BLOCK, stops)
    if os.getppid() != runner:
        return 137                          # the runner died before we started
    child = subprocess.Popen(
        argv[1:], process_group=0,
        preexec_fn=lambda: signal.pthread_sigmask(signal.SIG_SETMASK, set()))
    _group.append(child.pid)
    signal.pthread_sigmask(signal.SIG_UNBLOCK, stops)
    if os.getppid() != runner:
        _stop()

    def watch() -> None:
        while child.poll() is None:
            if os.getppid() != runner:
                _stop()
            time.sleep(0.5)

    threading.Thread(target=watch, daemon=True).start()
    code = child.wait()
    _kill_group()                           # whatever the command left behind
    return code


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
