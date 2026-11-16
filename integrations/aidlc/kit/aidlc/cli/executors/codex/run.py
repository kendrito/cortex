"""One attempt, one `codex exec` — the executor, its argv, its process.

`CodexExecutor` is assembled here from the sandbox, events, and full-access
mixins. An attempt runs as one `codex exec` process with the prompt on
stdin, in a home of its own; inside a run the AIDLC hook is wired through
`-c hooks.*`, and the process starts suspended in a kill-on-close job object
this process holds (`codex_os.Job`), so no Codex tree outlives its runner.
What the child inherits from the environment is allowlisted.

Design: docs/architecture/ADR-007-codex-executor-enforcement.md,
docs/design/lld/DES-AIDLC-V2-HARNESS-LLD.md §2.10

Verifies: REQ-AIDLC-024, REQ-AIDLC-020
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import threading
import time
from collections.abc import Sequence
from contextlib import suppress
from pathlib import Path
from typing import Any

from aidlc.cli.executors.base import (
    Degradation,
    ExecutorCapabilities,
    InvocationRequest,
    InvocationResult,
)
from aidlc.cli.executors.codex.events import (
    NODE_RESULT_STRICT,
    _executed_items,
    _resume_missing,
    _Run,
)
from aidlc.cli.executors.codex.home import (
    CodexHomes,
    _is_safe_name,
    default_home_root,
    default_workspace_base,
    operator_home,
    project_id,
)
from aidlc.cli.executors.codex.sandbox import SandboxMixin, Staffing
from aidlc.cli.executors.command import (
    DEFAULT_OUTPUT_LIMIT,
    CommandExecutor,
    _process_group_kwargs,
)

NAME = "codex-headless"
DEFAULT_TIER = "balanced"


# AgentSpec tools this executor can serve (ADR-007 decision 2). `network`
# runs only for an agent opted into full access; others are refused.
TOOLS = frozenset({"read", "search", "review", "write", "run-tests",
                   "run-build", "network"})


# Features that put account- or network-reaching tools in front of a node
# (probe_isolation.LOCKED_FEATURES; `code_mode_host` stays on).
LOCKED_FEATURES = (
    "apps", "multi_agent", "image_generation", "browser_use", "browser_use_external",
    "computer_use", "plugins", "remote_plugin", "tool_suggest", "skill_search", "goals",
    "realtime_conversation", "in_app_browser", "skill_mcp_dependency_install",
    "workspace_dependencies", "worktrees",
)


HOOK_EVENTS = ("SessionStart", "PreToolUse", "PostToolUse")
# The per-hook timeout Codex is given; the hook's own deadline is well
# inside it (hook_codex.DEADLINE_SECONDS).
HOOK_TIMEOUT = 120


# What a Codex process may inherit: what it needs to start, find its tools
# and temp dir, and reach the provider. A proxy URL carrying credentials is
# left out (the session's shell would see it).
_ENV_ALLOWLIST = frozenset({
    "PATH", "PATHEXT", "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "COMSPEC", "OS",
    "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS", "PSMODULEPATH",
    "TEMP", "TMP", "TMPDIR", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "HOME",
    "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "PROGRAMFILES", "PROGRAMFILES(X86)",
    "PROGRAMW6432", "COMMONPROGRAMFILES", "COMMONPROGRAMFILES(X86)",
    "USERNAME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "LC_CTYPE", "TERM",
    "XDG_RUNTIME_DIR", "PYTHONUTF8", "PYTHONIOENCODING",
    "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY",
})
_PROXY_VARS = frozenset({"HTTP_PROXY", "HTTPS_PROXY"})
_URL_USERINFO = re.compile(r"[A-Za-z][A-Za-z0-9+.-]*://[^/@\s]+@")


class CodexExecutor(SandboxMixin):
    """Runs one node attempt as one headless Codex session.

    `root` is the project a run belongs to. Without one (certification, a
    smoke test) the executor runs unhooked, with the tier default.
    `source_home` is the operator's Codex home the login is copied from;
    `home_root` is where per-attempt homes are made; `profile` is the Codex
    harness profile (loaded from the kit when not given); `platform` is
    `sys.platform` unless a test sets it.
    """

    def __init__(self, binary: str | Sequence[str], *,
                 root: Path | None = None,
                 config: dict | None = None,
                 registry: dict | None = None,
                 cwd: Path | None = None,
                 default_tier: str = DEFAULT_TIER,
                 env: dict[str, str] | None = None,
                 source_home: Path | None = None,
                 home_root: Path | None = None,
                 profile: dict | None = None,
                 platform: str | None = None,
                 sandbox_checks: bool = True,
                 retain_readers: bool = False,
                 workspace_base: Path | None = None,
                 guard: Any = None,
                 os_layer: Any = None,
                 output_limit: int = DEFAULT_OUTPUT_LIMIT,
                 name: str = NAME) -> None:
        super().__init__(None, cwd=cwd, output_limit=output_limit, name=name)
        self._binary = [binary] if isinstance(binary, str) else list(binary)
        if not self._binary or not all(self._binary):
            raise ValueError("CodexExecutor needs a binary")
        self.root = Path(root) if root is not None else None
        if self.root is not None and (not sandbox_checks or retain_readers):
            raise ValueError("sandbox_checks and retain_readers are for "
                             "certification only, never a project's run")
        self._config = config
        self._registry = registry
        self._default_tier = default_tier
        self._extra_env = dict(env or {})
        self._source_home = Path(source_home) if source_home else operator_home()
        self.homes = CodexHomes(home_root or default_home_root(), project_id(self.root),
                                self._source_home)
        self._profile = profile
        self._platform = platform or sys.platform
        # Certification against a CLI double (Task 102): the double has no
        # sandbox, so the platform and sandbox-setup refusals, which are
        # facts about the real CLI, are not checked. Never off for a run.
        self._sandbox_checks = sandbox_checks
        # Certification's resume probe resumes a read-only request; in a
        # run only a succeeded writer's home is kept (ADR-007 decision 3).
        self._retain_readers = retain_readers
        self._lock = threading.Lock()
        self._cancelled: set[tuple[str, str]] = set()
        # Enforcement inside a run (Task 103). `os_layer` and `guard` are
        # the OS mechanisms and the read-guard registry; a test replaces
        # them, a run uses `codex_os` and a registry per project.
        if os_layer is None:
            from aidlc.cli.executors import codex_os as os_layer
        self._os = os_layer
        self._workspace_base = Path(workspace_base) if workspace_base \
            else default_workspace_base()
        self._guard = guard
        self._guarded: set[str] = set()       # runs this process registered
        self._jobs: set[Any] = set()          # one per attempt in flight
        self._group: Any = False              # False: not looked up yet
        self._processes: dict[str, list[Any]] = {}   # run -> Codex ProcessIds

    # -- contract ------------------------------------------------------------

    def capabilities(self) -> ExecutorCapabilities:
        return ExecutorCapabilities(
            name=self._name,
            structured_output=True,
            session_resume=True,
            streaming=False,
            cancellation=True,
            reports_usage=True,
            reports_cost=False,
            tools=TOOLS,
        )

    def invoke(self, request: InvocationRequest) -> InvocationResult:
        staffing = self.staffing(request)
        refusal = self.preflight(request, staffing)
        if refusal:
            return InvocationResult("policy_denied", detail=refusal)

        degraded: list[Degradation] = []
        if staffing.full_access:
            degraded.append(Degradation(
                "os_confinement",
                f"full access (opt-in for {staffing.agent_id}): no OS sandbox; "
                "project code this node runs is unconfined"))

        try:
            self.homes.run_dir(request.run_id)
        except ValueError as exc:
            return InvocationResult("policy_denied", detail=f"codex-run-id: {exc}")
        if self.enforcing and self._sandboxed(staffing):
            refusal = self._install_guard(request)
            if refusal:
                return InvocationResult("policy_denied", detail=refusal)

        home: Path | None = None
        resume = False
        fresh = False   # a home this invocation created and must not leak
        try:
            if request.session_id:
                home = self.homes.retained(request.run_id, request.session_id)
                resume = home is not None
                if not resume:
                    degraded.append(Degradation(
                        "session_resume",
                        f"thread {request.session_id} has no retained home; "
                        "context rebuilt from the ledger"))
            if home is None:
                home = self.homes.create(request.run_id,
                                         sandbox_setup=self._sandboxed(staffing))
                fresh = True
            run = self._run(request, staffing, home, resume=resume)
            if resume and _resume_missing(run):
                if self.enforcing and _executed_items(run.stdout):
                    # Unreachable while `_resume_missing` requires that no
                    # turn started; checked anyway, since a discarded
                    # session is never attested and its work would stay.
                    return InvocationResult(
                        "policy_denied", detail="codex-attestation: the resume "
                        "failed after the session had executed calls; nothing "
                        "from the attempt is integrated")
                degraded.append(Degradation(
                    "session_resume",
                    f"thread {request.session_id} could not be resumed; "
                    "context rebuilt from the ledger"))
                first = run.seconds
                home = self.homes.create(request.run_id,
                                         sandbox_setup=self._sandboxed(staffing))
                fresh, resume = True, False
                run = self._run(request, staffing, home, resume=False)
                run.seconds += first
            result = self._interpret(request, run, degraded)
            if self.enforcing:
                result = self._attest(request, run, result)
            self._dispose(request, result, home, resumed=resume)
            fresh = False
            return result
        finally:
            # Whatever raised, a home this attempt created and did not hand
            # on is removed: it holds a copy of the login.
            if fresh and home is not None:
                self.homes.remove(home)

    def cancel(self, run_id: str, node_id: str) -> bool:
        with self._lock:
            if (run_id, node_id) not in self._running:
                return False
            self._cancelled.add((run_id, node_id))
        return super().cancel(run_id, node_id)

    def settle_run(self, run_id: str) -> None:
        """The run has ended: release the read guard and remove every home
        it kept. Both are attempted; the first failure is raised."""
        failure: BaseException | None = None
        try:
            self.release_run(run_id)
        except Exception as exc:
            failure = exc
        self.homes.settle(run_id)
        if self.enforcing:
            with suppress(OSError, ValueError):
                run_dir = self._workspace_dir(run_id)
                if run_dir.is_dir() and not any(run_dir.iterdir()):
                    run_dir.rmdir()   # kept (failed) worktrees stay as evidence
        if failure is not None:
            raise failure

    def release_run(self, run_id: str) -> None:
        """This process stops driving `run_id`: leave the read guard (the
        last run to leave removes its entries). Retained homes stay until
        `settle_run`."""
        # Close the job first: whatever a tool left running is killed before
        # the guard it could read through is lifted.
        with self._lock:
            jobs, self._jobs = self._jobs, set()
        for job in jobs:
            job.close()
        alive = getattr(self._os, "alive", None)
        if alive is None:
            from aidlc.cli.executors import codex_os
            alive = codex_os.alive
        deadline = time.monotonic() + 15
        for process in self._processes.pop(run_id, []):
            while alive(process) and time.monotonic() < deadline:
                time.sleep(0.1)
        if run_id not in self._guarded:
            return
        self.guard().leave(run_id)      # raises, keeping the hold, if any still lives
        self._guarded.discard(run_id)

    def reap_homes(self) -> list[str]:
        """Remove the homes of runs that have ended (left by a crash);
        called at `run start` and `resume`. A run still live is untouched."""
        reaped = []
        for run_id in self.homes.runs():
            if self._run_over(run_id) or not self._ledger_exists(run_id):
                self.homes.settle(run_id)
                reaped.append(run_id)
        return reaped

    def _ledger_exists(self, run_id: str) -> bool:
        from aidlc.cli.orchestration import ledger as led

        if self.root is None or not _is_safe_name(run_id):
            return True   # never reap what cannot be checked
        return (led.runs_dir(self.root) / run_id).exists()

    # -- argv and prompt -----------------------------------------------------

    def argv(self, request: InvocationRequest, staffing: Staffing, home: Path, *,
             resume: bool = False) -> list[str]:
        cwd = request.cwd or (str(self._cwd) if self._cwd else os.getcwd())
        schema_file, last_file = home / "node-result.schema.json", home / "last-message.txt"
        argv = [
            *self._binary, "exec", "--json", "--skip-git-repo-check",
            "-C", cwd,
            "--ignore-user-config", "--ignore-rules",
            "--output-schema", str(schema_file),
            "-o", str(last_file),
            "-m", staffing.model,
            "-c", f"model_reasoning_effort={staffing.effort}",
        ]
        if staffing.full_access:
            argv += ["--sandbox", "danger-full-access"]
        else:
            argv += ["--sandbox", "workspace-write"]
            if self.windows:
                argv += ["-c", "windows.sandbox=elevated"]
        argv += ["-c", "shell_environment_policy.inherit=core",
                 "-c", "project_doc_max_bytes=0",
                 "-c", "web_search=disabled"]
        for feature in LOCKED_FEATURES:
            argv += ["-c", f"features.{feature}=false"]
        if self.enforcing:
            argv.append("--dangerously-bypass-hook-trust")
            argv += self.hook_overrides(request)
        if resume and request.session_id:
            argv += ["resume", request.session_id]
        argv.append("-")
        return argv

    def hook_overrides(self, request: InvocationRequest) -> list[str]:
        """`-c hooks.<Event>=[...]` for the AIDLC hook: the running kit's
        interpreter and CLI by absolute path, the project, and the subject.
        PowerShell runs `commandWindows`, through the call operator and with
        `; exit $LASTEXITCODE` (`hooks.exit_2_blocks_with_explicit_exit`)."""
        import shlex

        from aidlc.cli.orchestration import harness_policy as hp

        subject = hp.parse_subject(f"{request.run_id}:{request.node_id}:"
                                   f"{request.attempt}:{request.agent_id}")
        if subject is None:
            raise ValueError("the attempt cannot be named as a hook subject")
        assert self.root is not None        # only an enforcing executor wires hooks
        python = Path(sys.executable).as_posix()
        cli = Path(__file__).resolve().parents[2].as_posix()   # this kit's aidlc/cli
        root = Path(self.root).resolve().as_posix()
        out: list[str] = []
        for event in HOOK_EVENTS:
            tail = ["hook", "codex", event, "--subject", subject.value()]
            posix = " ".join(shlex.quote(x) for x in [python, cli, "--root", root, *tail])
            windows = (f"& {_ps_quote(python)} {_ps_quote(cli)} --root {_ps_quote(root)} "
                       + " ".join(tail) + "; exit $LASTEXITCODE")
            entry = (f"type={json.dumps('command')},command={json.dumps(posix)},"
                     f"commandWindows={json.dumps(windows)},timeout={HOOK_TIMEOUT}")
            out += ["-c", f"hooks.{event}=[{{hooks=[{{{entry}}}]}}]"]
        return out

    def prompt(self, request: InvocationRequest, staffing: Staffing, *,
               resume: bool = False) -> str:
        """The node prompt (Harness LLD §3.2). The role body goes first:
        Codex has no appended system prompt, and the workspace's AGENTS.md
        is suppressed (`project_doc_max_bytes=0`)."""
        header = (f"AIDLC-RUN {request.run_id} NODE {request.node_id} "
                  f"ATTEMPT {request.attempt}")
        where = request.cwd or (str(self._cwd) if self._cwd else "")
        scope = ", ".join(request.write_scope) or "none (read-only node)"
        if resume:
            failure = request.failure or {}
            lines = [header,
                     "This is a repair attempt of the work you did earlier in "
                     "this session."]
            if failure:
                lines += [f"Failure to address (reported by "
                          f"{failure.get('node', '?')} on attempt "
                          f"{failure.get('attempt', '?')}):",
                          str(failure.get("reason", ""))]
            else:
                lines.append(f"Continue: {request.instructions}")
            if "read-only" in request.instructions:
                lines.append("Test paths are read-only in a repair: fix the "
                             "code, not the test that caught it.")
            lines += [f"Working directory: {where or 'unchanged'}; earlier "
                      "paths may no longer exist; re-read what you need.",
                      f"Write scope: {scope}",
                      "Return: the NODE_RESULT schema."]
            return "\n".join(lines) + "\n"
        lines = [header, staffing.role, "",
                 f"Task: {request.instructions}",
                 f"Working directory: {where or 'the current directory'}",
                 f"Write scope: {scope}",
                 "You cannot commit: the runner commits your work."]
        if request.context:
            lines += ["Context manifest:", request.context]
        lines.append("Return: the NODE_RESULT schema: status `succeeded` or "
                     "`failed`, a one-paragraph summary, and on failure the "
                     "reason in `failure`.")
        return "\n".join(lines) + "\n"

    # -- running -------------------------------------------------------------

    def _child_environment(self, request: InvocationRequest, home: Path) -> dict[str, str]:
        from aidlc.cli.executors import codex as package

        # Read from the package when called: that is where a test sets it.
        env = {k: v for k, v in os.environ.items()
               if k.upper() in package._ENV_ALLOWLIST
               and not (k.upper() in _PROXY_VARS and _URL_USERINFO.search(v))}
        env.update(request.env)
        env.update(self._extra_env)
        env.setdefault("PYTHONUTF8", "1")
        # Set last: nothing a caller passes replaces the attempt's home.
        env["CODEX_HOME"] = str(home)
        return env

    def _run(self, request: InvocationRequest, staffing: Staffing, home: Path, *,
             resume: bool) -> _Run:
        # NODE_RESULT's strict form; any other schema was refused in
        # preflight (`codex-schema-unsupported`).
        (home / "node-result.schema.json").write_text(
            json.dumps(NODE_RESULT_STRICT, sort_keys=True), encoding="utf-8")
        last_file = home / "last-message.txt"
        with suppress(OSError):
            last_file.unlink()
        argv = self.argv(request, staffing, home, resume=resume)
        run = _Run(argv=argv)
        # One job per attempt, closed when the attempt ends: whatever its
        # tools left running dies with it (Windows; POSIX: the supervisor).
        job = self._os.Job() if self.enforcing else None
        if job is not None:
            argv = job.wrap(argv)
            with self._lock:
                self._jobs.add(job)
        cwd = request.cwd or (str(self._cwd) if self._cwd else None)
        key = (request.run_id, request.node_id)
        started = time.monotonic()
        try:
            process = subprocess.Popen(
                argv, cwd=cwd,
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                env=self._child_environment(request, home),
                text=True, encoding="utf-8", errors="replace",
                **(job.popen_kwargs() if job is not None else _process_group_kwargs()))
        except OSError as exc:
            self._close_job(job)
            run.reason = "unavailable"
            run.stderr = f"{self._binary[0]!r} could not be started: {exc}"
            return run
        if job is not None:
            # Started suspended: in the job before it can start anything,
            # and on the guard's record before it can read anything.
            try:
                job.adopt(process)
                identity = self._os.identify(process.pid)
                if identity is not None:
                    self._processes.setdefault(request.run_id, []).append(identity)
                    if request.run_id in self._guarded:
                        self.guard().add_process(request.run_id, identity)
            except Exception as exc:
                self._kill_tree(process)
                with suppress(subprocess.TimeoutExpired, ValueError, OSError):
                    process.communicate(timeout=10)
                self._close_job(job)
                run.reason = "unavailable"
                run.stderr = (f"codex-job: the Codex process could not be bound to "
                              f"this runner, so it was killed: {exc}")
                return run
        with self._lock:
            self._running[key] = process
        try:
            try:
                run.stdout, run.stderr = process.communicate(
                    input=self.prompt(request, staffing, resume=resume),
                    timeout=request.deadline_seconds)
            except subprocess.TimeoutExpired:
                self._kill_tree(process)
                with suppress(subprocess.TimeoutExpired, ValueError):
                    run.stdout, run.stderr = process.communicate(timeout=10)
                run.reason = "timeout"
            run.returncode = process.returncode
        finally:
            self._close_job(job)
            with self._lock:
                self._running.pop(key, None)
                if key in self._cancelled:
                    self._cancelled.discard(key)
                    run.reason = "cancelled"
            run.seconds = time.monotonic() - started
        with suppress(OSError):
            run.last_message = last_file.read_text(encoding="utf-8")
        return run

    def _close_job(self, job: Any) -> None:
        if job is None:
            return
        with self._lock:
            self._jobs.discard(job)
        job.close()

    @staticmethod
    def _kill_tree(process: subprocess.Popen) -> None:
        """POSIX: ask first (SIGTERM), so the supervisor kills the Codex
        process group it leads; then kill as every executor does."""
        from aidlc.cli.executors import codex_os

        if not codex_os.WINDOWS:
            import signal
            with suppress(OSError):
                os.kill(process.pid, signal.SIGTERM)
            with suppress(subprocess.TimeoutExpired):
                process.wait(timeout=3)
        CommandExecutor._kill_tree(process)

    def _dispose(self, request: InvocationRequest, result: InvocationResult,
                 home: Path, *, resumed: bool) -> None:
        """Keep a succeeded writer's home for its repair; remove the rest."""
        if result.ok and result.session_id and (request.write_scope or self._retain_readers):
            self.homes.retain(request.run_id, result.session_id, home)
            return
        if resumed and request.session_id:
            # The producer's home stays until the run settles: a later
            # repair may resume the same thread again.
            return
        self.homes.remove(home)


def _ps_quote(value: str) -> str:
    """A PowerShell single-quoted literal: nothing inside is expanded."""
    return "'" + value.replace("'", "''") + "'"
