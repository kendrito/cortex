"""Whether an attempt may run, and where — refusals, worktrees, the read guard.

Every refusal happens before a token is spent (`preflight`): an untrue
profile fact, a schema other than NODE_RESULT, a network grant without full
access, an unconfined platform, a missing login, a project `.codex/`. Inside
a run the attempt runs in its own worktree outside the project, under an
owner-only directory the sandbox can traverse but not list
(`workspace_root`), and while a sandboxed attempt runs the read guard denies
the sandbox group every project deny rule (`codex_guard.py`).

Design: docs/architecture/ADR-007-codex-executor-enforcement.md,
docs/design/lld/DES-AIDLC-V2-HARNESS-LLD.md §2.10

Verifies: REQ-AIDLC-024, REQ-AIDLC-020
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from aidlc.cli.executors.base import InvocationRequest
from aidlc.cli.executors.claude import _role_body
from aidlc.cli.executors.codex.events import EventsMixin
from aidlc.cli.executors.codex.full_access import FullAccessMixin
from aidlc.cli.executors.codex.home import _name, project_id

HARNESS = "codex"


# The hook, the read guard, and attestation are built (Task 103; ADR-007
# decisions 2, 4, 5), so a project's run is served.
ENFORCEMENT_READY = True


# Profile facts every invocation depends on (ADR-007 decision 4): each must
# be exactly `true`.
REQUIRED_FACTS: tuple[str, ...] = ("isolation.copied_login_leaves_operator_login",)
# ...and every invocation inside a run: the hook fires from `-c`, a JSON
# deny blocks, and attestation's two checks rest on probed behaviour.
ENFORCEMENT_FACTS: tuple[str, ...] = (
    "hooks.config_override_fires", "hooks.json_deny_blocks",
    "hooks.one_item_per_executed_call", "hooks.post_tool_use_id_matches",
    "hooks.session_id_is_thread_id",
)
# ...and every sandboxed one on Windows: the read guard holds, and a
# worktree under a traverse-only parent is usable (Task 103's probe).
GUARD_FACTS: tuple[str, ...] = (
    "sandbox_windows.runs_dir_read_refused", "sandbox_windows.deny_rules_read_refused",
    "sandbox_windows.traverse_only_parent_usable",
)


TERMINAL_RUN_STATES = frozenset({"succeeded", "failed", "budget_exhausted",
                                 "cancelled"})


@dataclass(frozen=True)
class Staffing:
    """What the executor needs from the node's AgentSpec and the config."""
    agent_id: str
    tier: str
    model: str
    effort: str
    full_access: bool
    role: str


class SandboxMixin(EventsMixin, FullAccessMixin):
    """Configuration, staffing, and every refusal before launch."""

    _config: dict | None
    _registry: dict | None
    _default_tier: str
    _profile: dict | None
    _platform: str
    _sandbox_checks: bool
    _source_home: Path
    _os: Any
    _workspace_base: Path
    _guard: Any
    _guarded: set[str]
    _group: Any

    @property
    def enforcing(self) -> bool:
        """Whether invocations serve a project's run (and need Task 103)."""
        return self.root is not None

    @property
    def windows(self) -> bool:
        return self._platform == "win32"

    # -- configuration -------------------------------------------------------

    def config(self) -> dict:
        if self._config is None:
            self._config = {}
            if self.root is not None:
                from aidlc.cli import config as cfg_mod
                try:
                    self._config = cfg_mod.resolved(self.root)
                except cfg_mod.ConfigError:
                    self._config = {}
        return self._config

    def profile(self) -> dict:
        if self._profile is None:
            from aidlc.cli import harness_profile as hp
            try:
                self._profile = hp.load_profile(hp.profile_path(self.root, hp.CODEX))
            except hp.ProfileError:
                self._profile = {}
        return self._profile

    def fact(self, key: str) -> Any:
        from aidlc.cli import harness_profile as hp
        return hp.get_fact(self.profile(), key)

    def _spec(self, agent_id: str):
        if self._registry is None:
            self._registry = {}
            if self.root is not None:
                from aidlc.cli.agents import registry as reg
                self._registry = reg.load_registry(self.root)
        return self._registry.get(agent_id)

    def staffing(self, request: InvocationRequest) -> Staffing:
        from aidlc.cli import config as cfg_mod

        cfg = self.config()
        spec = self._spec(request.agent_id)
        tier = spec.tier if spec is not None else self._default_tier
        model = cfg_mod.tier_models(cfg, HARNESS).get(tier) or tier
        effort = str(getattr(spec, "effort", "") or "") if spec is not None else ""
        effort = effort or cfg_mod.tier_efforts(cfg, HARNESS).get(tier) or "medium"
        if self.enforcing:
            # The run's snapshot of the committed config, never the working
            # tree (ADR-007 decision 7); none recorded is no grant.
            granted = self.full_access_snapshot(request.run_id) or ()
            full = cfg_mod.FULL_ACCESS_ALL in granted or request.agent_id in granted
        else:
            # Without a project (a smoke test) the config says; certification
            # strips the setting before it gets here (Task 102).
            full = cfg_mod.full_access_granted(cfg, request.agent_id)
        return Staffing(request.agent_id, tier, model, effort, full,
                        _role_body(spec, request))

    def _sandboxed(self, staffing: Staffing) -> bool:
        """Whether the attempt runs the elevated Windows sandbox, which is
        what needs the setup records in its home."""
        return self.windows and not staffing.full_access

    # -- pre-launch refusals (ADR-007; Harness LLD §2.10) ----------------------

    def preflight(self, request: InvocationRequest,
                  staffing: Staffing | None = None) -> str:
        """Why this attempt is refused before any token is spent, or ""."""
        staffing = staffing or self.staffing(request)
        if self.enforcing and not ENFORCEMENT_READY:
            return ("codex-enforcement-not-built: codex-headless runs a "
                    "project's nodes only under the enforcement ADR-007 "
                    "decides (the hook, the read guard, attestation), which "
                    "Task 103 builds. Use executor = \"claude-headless\" "
                    "until then.")
        for key in REQUIRED_FACTS:
            value = self.fact(key)
            if value is not True:
                return (f"codex-fact-not-true: the Codex harness profile "
                        f"records {key} = {value!r}; this executor runs only "
                        "when it is true. Re-verify: AIDLC_LIVE_HARNESS=1 "
                        "python -m pytest tests/conformance/codex -v")
        if not self.schema(request)[1]:
            return ("codex-schema-unsupported: this request asks for its own "
                    "result schema. The Codex executor returns NODE_RESULT "
                    "only (its strict form is the one schema it can send and "
                    "read back exactly); run the node on another executor.")
        if self.enforcing:
            for key in ENFORCEMENT_FACTS + (GUARD_FACTS if self._sandboxed(staffing)
                                            else ()):
                value = self.fact(key)
                if value is not True:
                    return (f"codex-fact-not-true: the Codex harness profile "
                            f"records {key} = {value!r}; enforcement rests on it. "
                            "Re-verify: AIDLC_LIVE_HARNESS=1 python -m pytest "
                            "tests/conformance/codex -v")
            refusal = self._full_access_refusal(request.run_id)
            if refusal:
                return refusal
            refusal = self._workspace_refusal(request)
            if refusal:
                return refusal
        if "network" in request.tools and not staffing.full_access:
            return (f"codex-network-grant: node {request.node_id!r} holds "
                    "`network`, and the Codex sandbox has no network. Opt "
                    f"{staffing.agent_id!r} into [orchestration.codex] "
                    "full_access, or run the node on another executor.")
        if not staffing.full_access and self._sandbox_checks:
            section = "sandbox_windows" if self.windows else "sandbox_linux"
            if self.fact(f"{section}.write_outside_refused") is not True:
                return (f"codex-platform-unconfined: the Codex harness profile "
                        f"does not show the sandbox confining writes on "
                        f"{self._platform} ([{section}] write_outside_refused). "
                        "Probe it (tests/conformance/codex), or opt the agent "
                        "into full access.")
            if self.windows and not (self._source_home /
                                     ".sandbox" / "setup_marker.json").is_file():
                return ("codex-sandbox-not-set-up: the elevated Windows sandbox "
                        f"has not been set up in {self._source_home}. Run "
                        "Codex once (the desktop app, or `codex` in a "
                        "terminal) to set it up; this executor never runs "
                        "that setup itself.")
        if not (self._source_home / "auth.json").is_file():
            return (f"codex-not-logged-in: there is no Codex login in "
                    f"{self._source_home}. Run `codex login`.")
        cwd = Path(request.cwd) if request.cwd else self._cwd
        if cwd is not None and (Path(cwd) / ".codex").exists():
            return (f"codex-project-config: {cwd} contains .codex/. A "
                    "project's own Codex hooks would run outside the "
                    "sandbox, as the operator, so such a worktree is refused "
                    "(ADR-007 decision 3).")
        return ""

    def _workspace_refusal(self, request: InvocationRequest) -> str:
        """A run's attempt must be in its own worktree outside the project."""
        cwd = request.cwd or (str(self._cwd) if self._cwd else "")
        if not cwd:
            return "codex-workspace: the attempt has no working directory"
        assert self.root is not None        # enforcing: checked by the caller
        real = Path(os.path.realpath(cwd))
        project = Path(os.path.realpath(self.root))
        if _within(real, project):
            return (f"codex-workspace-in-project: {cwd} is inside the project. A "
                    "Codex node runs only in a worktree outside it (ADR-007 "
                    "decision 5); this run has no worktree isolation (is the "
                    "project a git repository with a commit?).")
        try:
            base = Path(os.path.realpath(self._workspace_dir(request.run_id)))
        except ValueError as exc:
            return f"codex-workspace: {exc}"
        if not _within(real, base) or _same_path(real, base):
            return (f"codex-workspace: {cwd} is not one of this run's worktrees "
                    f"under {base}")
        return ""

    def _install_guard(self, request: InvocationRequest) -> str:
        """Register the run with the read guard (once) and deny every
        project and worktree path the read-deny set covers. A failure is a
        refusal (`codex-read-guard`)."""
        from aidlc.cli.executors import codex_guard

        assert self.root is not None        # enforcing: checked by the caller
        try:
            registry = self.guard()
            if request.run_id not in self._guarded:
                registry.register(request.run_id, self._os.this_process())
                self._guarded.add(request.run_id)
            patterns = codex_guard.deny_patterns(self.root, self._registry_or_load())
            # The whole project (inheritable, so a file created mid-run is
            # covered too), and each deny-rule path on its own.
            targets = [Path(self.root), *codex_guard.deny_targets(self.root, patterns)]
            if request.cwd:
                targets += codex_guard.deny_targets(Path(request.cwd), patterns)
            registry.protect(request.run_id, targets)
        except Exception as exc:
            return (f"codex-read-guard: the read guard could not be installed or "
                    f"verified, so the attempt is refused before launch: {exc}")
        return ""

    def _registry_or_load(self) -> dict:
        self._spec("")            # loads the registry on first use
        return self._registry or {}

    # -- where it runs, and the read guard -----------------------------------

    def workspace_root(self, run_id: str) -> Path | None:
        """Where the runner creates this run's attempt worktrees: outside
        the project, in an owner-only directory the sandbox group may
        traverse but not list (ADR-007 decision 5). None without a project."""
        if not self.enforcing:
            return None
        from aidlc.cli.orchestration import workspaces as ws

        try:
            run_dir = self._workspace_dir(run_id)
            traverse = self.group_sid() if self.windows else None
            for path in (self._workspace_base, run_dir.parent, run_dir):
                self._os.private_dir(path, traverse_sid=traverse)
        except Exception as exc:
            raise ws.WorkspaceError(
                f"codex-workspace: cannot prepare a private worktree directory "
                f"for run {run_id}: {exc}") from exc
        return run_dir

    def _workspace_dir(self, run_id: str) -> Path:
        return self._workspace_base / project_id(self.root) / _name(run_id, "run id")

    def group_sid(self) -> str | None:
        if self._group is False:
            self._group = self._os.sandbox_group_sid()
        return self._group or None

    def guard(self):
        """This project's read-guard registry."""
        if self._guard is None:
            from aidlc.cli.executors import codex_guard

            self._guard = codex_guard.Registry(
                self.root, project_id(self.root), group_sid=self.group_sid(),
                run_over=self._run_over)
        return self._guard

    def _run_over(self, run_id: str) -> bool:
        """Whether `run_id` has ended in its ledger (False when unknown)."""
        from aidlc.cli.orchestration import ledger as led

        if self.root is None:
            return False
        try:
            with led.open_ledger(self.root, run_id, create=False) as ledger:
                row = ledger.run_row(run_id)
        except Exception:
            return False
        return row is not None and str(row["state"]) in TERMINAL_RUN_STATES


def _same_path(a: Path, b: Path) -> bool:
    return os.path.normcase(str(a)) == os.path.normcase(str(b))


def _within(path: Path, base: Path) -> bool:
    """Whether `path` is `base` or below it (both already resolved)."""
    nb = os.path.normcase(str(base)).rstrip("\\/")
    np_ = os.path.normcase(str(path))
    return np_ == nb or np_.startswith(nb + os.sep)
