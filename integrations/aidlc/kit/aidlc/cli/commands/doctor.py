"""`aidlc doctor` — installation and configuration validator.

Walks the host project's AIDLC installation and reports on:

  - Config presence + parseability + schema/kit version
  - Required directories
  - Adapter installation (CLAUDE.md / AGENTS.md / AI_AGENT.md / settings)
  - Prompt logging mode (versioned vs local) + .gitignore alignment
  - Gate registry state
  - Template / verifier alignment
  - Git availability
  - Python version
  - Project-specific paths exist (per profile)
  - Agent registry loads and satisfies policy (when present)
  - Claude Code harness profile is valid; installed `claude` matches it
  - Verifiers import successfully

Output modes:
  - default: human-friendly PASS/WARN/FAIL lines, summary at the bottom
  - --json: machine-readable JSON for CI integration

Exit codes:
  0  — no required check failed (warnings allowed)
  1  — at least one required check failed (or --strict + warning)
  2  — usage error
"""

from __future__ import annotations

import argparse
import json
import re
import shlex
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

from aidlc.cli import config as cfg_mod

# "info" is a noteworthy fact that is not a problem: it never fails, even
# under --strict, and is counted separately from passes.
CheckLevel = Literal["pass", "info", "warn", "fail"]


@dataclass
class CheckResult:
    name: str
    level: CheckLevel
    message: str = ""

    def to_dict(self) -> dict:
        return {"name": self.name, "level": self.level, "message": self.message}


@dataclass
class DoctorReport:
    profile: str = ""
    adapters: list[str] = field(default_factory=list)
    checks: list[CheckResult] = field(default_factory=list)

    def add(self, name: str, level: CheckLevel, message: str = "") -> None:
        self.checks.append(CheckResult(name=name, level=level, message=message))

    def has_failure(self) -> bool:
        return any(c.level == "fail" for c in self.checks)

    def has_warning(self) -> bool:
        return any(c.level == "warn" for c in self.checks)

    def to_dict(self) -> dict:
        return {
            "profile": self.profile,
            "adapters": self.adapters,
            "checks": [c.to_dict() for c in self.checks],
            "summary": {
                "pass": sum(1 for c in self.checks if c.level == "pass"),
                "info": sum(1 for c in self.checks if c.level == "info"),
                "warn": sum(1 for c in self.checks if c.level == "warn"),
                "fail": sum(1 for c in self.checks if c.level == "fail"),
                "overall": "fail" if self.has_failure() else
                           ("warn" if self.has_warning() else "pass"),
            },
        }


# ---------------------------------------------------------------------------
# Individual check groups
# ---------------------------------------------------------------------------


_VERSION_PROBE = "import sys; print('%d.%d' % sys.version_info[:2])"


_HOOK_COMMAND_RE = re.compile(
    r"""^\s*(?P<interp>.+?)\s+["']?(?:\$CLAUDE_PROJECT_DIR/)?aidlc/cli["']?\s""")


def _rendered_interpreters(root: Path) -> list[str]:
    """The interpreter command of every AIDLC hook in the Claude settings files."""
    found: list[str] = []
    for name in ("settings.json", "settings.local.json"):
        path = root / ".claude" / name
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        for groups in ((data.get("hooks") or {}) if isinstance(data, dict) else {}).values():
            for group in groups if isinstance(groups, list) else []:
                for hook in (group.get("hooks") or []) if isinstance(group, dict) else []:
                    command = hook.get("command") if isinstance(hook, dict) else None
                    m = _HOOK_COMMAND_RE.match(command or "")
                    if m and m.group("interp") not in found:
                        found.append(m.group("interp"))
    return found


def _probe(command: str) -> tuple[bool, str]:
    """(ok, detail): whether `command` runs Python 3.11+."""
    try:
        argv = shlex.split(command, posix=True)
        proc = subprocess.run([*argv, "-c", _VERSION_PROBE], capture_output=True,
                              text=True, timeout=20, check=False)
    except (OSError, ValueError, subprocess.TimeoutExpired) as exc:
        return False, f"does not run ({exc})"
    version = proc.stdout.strip()
    m = re.fullmatch(r"(\d+)\.(\d+)", version)
    if proc.returncode == 0 and m and (int(m[1]), int(m[2])) >= (3, 11):
        return True, f"is Python {version}"
    return False, f"is not Python 3.11+ (exit {proc.returncode}, version {version or '?'})"


def _check_hook_interpreter(report: DoctorReport, raw: dict | None,
                            root: Path | None = None) -> None:
    """Run the interpreter each AIDLC hook names, the way the hooks will (Task 109).

    What matters is what the rendered `.claude/settings.json` runs, not what
    the config says it should: a stale render, or the shipped example's bare
    `python`, is what executes. A hook whose interpreter does not run is a
    failure — the policy hook then blocks every tool call. With no AIDLC hook
    wired, the configured `[hooks].python` is probed and only warned about.
    """
    fix = ("set [hooks].python in aidlc/aidlc.config.toml to a Python 3.11+ "
           "command (python, python3, py -3.12), then re-render with `aidlc hooks "
           "render --harness claude-code --apply` (or edit the example's commands)")
    rendered = _rendered_interpreters(root) if root is not None else []
    if rendered:
        for command in rendered:
            ok, detail = _probe(command)
            name = f"hook interpreter ({command}, from .claude settings)"
            report.add(name, "pass" if ok else "fail", f"{command} {detail}" if ok
                       else f"the AIDLC hooks run {command!r}, which {detail}; {fix}")
        return
    command = cfg_mod.hooks_python(raw or {})
    ok, detail = _probe(command)
    report.add("hook interpreter ([hooks].python)", "pass" if ok else "warn",
               f"{command} {detail}" if ok else
               f"{command!r} {detail}; no AIDLC hook is wired yet, but rendered "
               f"hooks would run it — {fix}")


def _check_python(report: DoctorReport) -> None:
    major, minor = sys.version_info.major, sys.version_info.minor
    if (major, minor) >= (3, 11):
        report.add("python >= 3.11", "pass",
                   f"running Python {major}.{minor}")
    else:
        report.add("python >= 3.11", "fail",
                   f"AIDLC requires 3.11+ (tomllib); got {major}.{minor}")


def _check_config(report: DoctorReport, root: Path) -> dict | None:
    cfg_path = cfg_mod.config_path(root)
    if not cfg_path.exists():
        report.add("config file exists", "fail",
                   f"{cfg_path.relative_to(root)} not found — run `aidlc init`")
        return None
    report.add("config file exists", "pass")
    try:
        raw = cfg_mod.load(root)
    except cfg_mod.ConfigError as exc:
        report.add("config parses", "fail", str(exc))
        return None
    report.add("config parses", "pass")

    sv = raw.get("schema_version")
    if sv == 1:
        report.add("schema_version supported", "pass", "schema_version=1")
    else:
        report.add("schema_version supported", "fail",
                   f"got {sv!r}, expected 1")

    kit_version = raw.get("kit_version")
    if kit_version:
        report.add("kit_version present", "pass", f"kit_version={kit_version}")
    else:
        report.add("kit_version present", "warn",
                   "kit_version not set in aidlc.config.toml")

    problems = cfg_mod.validate(raw)
    if problems:
        report.add("config validates", "fail",
                   "; ".join(problems))
    else:
        report.add("config validates", "pass")

    deprecated = cfg_mod.reviewer_model_deprecation(raw)
    if deprecated:
        report.add("review model tier", "info", deprecated)

    report.profile = raw.get("profile", "")
    return raw


def _check_directories(report: DoctorReport, root: Path) -> None:
    required = [
        "aidlc/tasks",
        "aidlc/tasks/done",
        "aidlc/plans",
        "aidlc/plans/done",
        "aidlc/templates",
    ]
    for rel in required:
        p = root / rel
        if p.exists() and p.is_dir():
            report.add(f"directory: {rel}", "pass")
        else:
            report.add(f"directory: {rel}", "fail", f"{p} missing")


def _detect_adapters(root: Path) -> list[str]:
    found: list[str] = []
    if (root / "CLAUDE.md").exists():
        found.append("claude-code")
    if (root / "AGENTS.md").exists():
        found.append("codex")
    if (root / "AI_AGENT.md").exists():
        found.append("generic")
    return found


def _check_adapters(report: DoctorReport, root: Path) -> None:
    adapters = _detect_adapters(root)
    report.adapters = adapters
    if not adapters:
        report.add("at least one adapter installed", "warn",
                   "no CLAUDE.md / AGENTS.md / AI_AGENT.md at root")
    else:
        report.add("at least one adapter installed", "pass",
                   ", ".join(adapters))
    if "claude-code" in adapters:
        if (root / ".claude" / "settings.json").exists():
            report.add("claude-code: .claude/settings.json", "pass")
        else:
            report.add("claude-code: .claude/settings.json", "warn",
                       "CLAUDE.md present but .claude/settings.json missing")


def _check_prompt_log(report: DoctorReport, root: Path, raw: dict | None) -> None:
    if not raw:
        return
    plog = raw.get("prompt_log") or {}
    enabled = bool(plog.get("enabled", False))
    versioned = bool(plog.get("versioned", False))
    report.add("prompt_log.enabled", "pass" if enabled else "warn",
               f"enabled={enabled}")
    if not enabled:
        return
    label = "prompt_log: versioned bodies" if versioned else "prompt_log: local-only bodies"
    report.add(label, "pass" if not versioned else "warn",
               "responses/ committed to git" if versioned
               else "responses/ stays local (default privacy posture)")
    gi = root / ".gitignore"
    needle = "aidlc/prompt/responses/"
    if not versioned:
        if not gi.exists():
            report.add(".gitignore covers responses/", "warn",
                       ".gitignore missing; run `aidlc init` again to add it")
        else:
            existing = gi.read_text(encoding="utf-8")
            covered = any(line.strip() == needle or line.strip() == needle.rstrip("/")
                          for line in existing.splitlines())
            if covered:
                report.add(".gitignore covers responses/", "pass")
            else:
                report.add(".gitignore covers responses/", "warn",
                           f"add `{needle}` to .gitignore")
    else:
        report.add(".gitignore alignment", "pass",
                   "versioned mode; responses/ committed")
    # The per-session index is local whatever `versioned` is (Task 117), or
    # every logged prompt dirties the working tree. Reported, never written.
    from aidlc.cli.commands.init_cmd import (
        _PROMPT_SESSIONS_GITIGNORE_LINE,
        gitignore_covers,
    )
    sessions = _PROMPT_SESSIONS_GITIGNORE_LINE
    text = gi.read_text(encoding="utf-8") if gi.exists() else ""
    if gitignore_covers(text, sessions):
        report.add(".gitignore covers sessions/", "pass")
    else:
        report.add(".gitignore covers sessions/", "warn",
                   f"add `{sessions}` to .gitignore (`aidlc upgrade --apply` adds it)")


def _check_gates_registry(report: DoctorReport, root: Path) -> None:
    gates_path = root / "aidlc" / "core" / "gates.yml"
    if not gates_path.exists():
        report.add("gate registry: core/gates.yml", "warn",
                   "registry not present; CLI will use built-in fallback labels")
        return
    report.add("gate registry: core/gates.yml", "pass")
    try:
        from aidlc.cli import gates as gates_mod
        gates = gates_mod.load_gates(root)
        if gates:
            report.add("gate registry: parses", "pass",
                       f"{len(gates)} gate(s) registered")
        else:
            report.add("gate registry: parses", "warn", "registry empty")
    except Exception as exc:
        report.add("gate registry: parses", "fail", f"{type(exc).__name__}: {exc}")


def _check_verifiers(report: DoctorReport) -> None:
    try:
        from aidlc.cli.verifiers import (  # noqa: F401
            agent_manifest,
            audit,
            deployment,
            design_refs,
            implementation,
            intake,
            rtm,
            task_schema,
        )
        report.add("verifiers import", "pass")
    except Exception as exc:
        report.add("verifiers import", "fail",
                   f"{type(exc).__name__}: {exc}")


def _check_template_alignment(report: DoctorReport, root: Path) -> None:
    """Spot-check that bundled templates include the sections / keys their
    respective verifiers expect.
    """
    # Task templates: one per section set the schema verifier enforces
    # (standards §3.2) — the full set, and the Trivial set (Task 119).
    for check, name, scope in (
        ("task template alignment", "task.md", "Standard"),
        ("trivial task template alignment", "task-trivial.md", "Trivial"),
    ):
        task_path = root / "aidlc" / "templates" / name
        if not task_path.exists():
            report.add(check, "warn", f"templates/{name} not present")
            continue
        try:
            from aidlc.cli.verifiers.task_schema import required_headings
            text = task_path.read_text(encoding="utf-8", errors="ignore")
            required = required_headings(scope)
            missing = [h for h in required if h not in text]
            if missing:
                report.add(check, "fail",
                           f"templates/{name} missing: {', '.join(missing)}")
            else:
                report.add(check, "pass",
                           f"all {len(required)} required headings present")
        except Exception as exc:
            report.add(check, "fail",
                       f"could not import task_schema.required_headings: {exc}")

    # Plan template
    plan_path = root / "aidlc" / "templates" / "plan.md"
    if not plan_path.exists():
        report.add("plan template alignment", "warn",
                   "templates/plan.md not present")
    else:
        try:
            from aidlc.cli.verifiers.plan_schema import REQUIRED_SECTIONS
            text = plan_path.read_text(encoding="utf-8", errors="ignore")
            missing = [s for s in REQUIRED_SECTIONS if s not in text]
            if missing:
                report.add("plan template alignment", "fail",
                           f"plan template missing: {', '.join(missing)}")
            else:
                report.add("plan template alignment", "pass",
                           f"all {len(REQUIRED_SECTIONS)} required sections present")
        except Exception as exc:
            report.add("plan template alignment", "fail",
                       f"could not import plan_schema.REQUIRED_SECTIONS: {exc}")

    # Manifest template
    manifest_path = root / "aidlc" / "templates" / "agent-manifest.yml"
    if not manifest_path.exists():
        report.add("manifest template alignment", "warn",
                   "templates/agent-manifest.yml not present")
    else:
        try:
            from aidlc.cli.verifiers.agent_manifest import REQUIRED_TOP_KEYS
            text = manifest_path.read_text(encoding="utf-8", errors="ignore")
            missing = [k for k in REQUIRED_TOP_KEYS if f"{k}:" not in text]
            if missing:
                report.add("manifest template alignment", "fail",
                           f"manifest template missing keys: {', '.join(missing)}")
            else:
                report.add("manifest template alignment", "pass",
                           f"all {len(REQUIRED_TOP_KEYS)} required keys present")
        except Exception as exc:
            report.add("manifest template alignment", "fail",
                       f"could not import REQUIRED_TOP_KEYS: {exc}")


def _check_adapter_sources(report: DoctorReport, root: Path) -> None:
    """Verify every source file the init adapter map references actually
    exists in the kit.

    `ADAPTERS` paths are kit-relative. Resolve them against the same kit
    root `init_cmd.run()` uses (`_kit_root()` falling back to `root`), so
    doctor checks where `aidlc init` would actually read from rather than
    requiring every target to mirror the kit layout.
    """
    try:
        from aidlc.cli.commands.init_cmd import ADAPTERS, _kit_root
    except Exception as exc:
        report.add("init adapter map", "fail",
                   f"could not import init_cmd.ADAPTERS: {exc}")
        return
    kit = _kit_root() or root
    missing: list[str] = []
    for agent, files in ADAPTERS.items():
        for src_rel, _dst_rel in files:
            if not (kit / src_rel).exists():
                missing.append(f"{agent} -> {src_rel}")
    if missing:
        report.add("init adapter map", "fail",
                   f"adapter source file(s) missing in kit: {'; '.join(missing)}")
    else:
        n = sum(len(v) for v in ADAPTERS.values())
        report.add("init adapter map", "pass",
                   f"all {n} adapter source file(s) present")


def _check_package_metadata(report: DoctorReport, root: Path) -> None:
    """Sanity-check pyproject.toml when present."""
    pp = root / "pyproject.toml"
    if not pp.exists():
        report.add("pyproject.toml", "warn",
                   "package metadata not present (drop-in mode only)")
        return
    try:
        import tomllib
        data = tomllib.loads(pp.read_text(encoding="utf-8"))
    except Exception as exc:
        report.add("pyproject.toml", "fail", f"failed to parse: {exc}")
        return
    name = (data.get("project") or {}).get("name")
    if not name:
        report.add("pyproject.toml [project].name", "warn", "missing or empty")
    else:
        report.add("pyproject.toml [project].name", "pass", f"name={name}")
    scripts = (data.get("project") or {}).get("scripts") or {}
    if "aidlc" not in scripts:
        report.add("pyproject.toml console script", "warn",
                   "[project.scripts].aidlc not set; package mode won't expose `aidlc` binary")
    else:
        report.add("pyproject.toml console script", "pass",
                   f"aidlc -> {scripts['aidlc']}")


def _check_git(report: DoctorReport, root: Path) -> None:
    git_dir = root / ".git"
    if not git_dir.exists():
        report.add("git repo detected", "warn",
                   "no .git/ — many gates degrade to no-op without it")
    else:
        report.add("git repo detected", "pass")


def _check_hooks(report: DoctorReport, root: Path, raw: dict | None) -> None:
    """Report git-hook installation state. Hooks are opt-in, so absence is
    reported as a passing 'optional' note, never a failure."""
    if not (root / ".git").exists():
        return
    from aidlc.cli.commands import hooks as hooks_cmd
    hooks_dir = hooks_cmd._git_hooks_dir(root)
    if hooks_dir is None:
        return
    managed = [n for n in hooks_cmd._HOOKS
               if (hooks_dir / n).exists() and hooks_cmd._is_aidlc_hook(hooks_dir / n)]
    foreign = [n for n in hooks_cmd._HOOKS
               if (hooks_dir / n).exists() and not hooks_cmd._is_aidlc_hook(hooks_dir / n)]
    if managed:
        report.add("git hooks (AIDLC)", "pass",
                   f"{', '.join(managed)} installed")
    else:
        report.add("git hooks (AIDLC)", "pass",
                   "not installed (optional — run `aidlc hooks install` to "
                   "enforce gates at commit/push time)")
    if foreign:
        report.add("git hooks (foreign)", "warn",
                   f"{', '.join(foreign)} present and not AIDLC-managed "
                   "(left untouched; use `aidlc hooks install --force` to manage)")
    pcv = (raw.get("hooks") or {}).get("pre_commit_validation") if raw else None
    if managed and pcv in ("off", "none", "disabled"):
        report.add("hooks.pre_commit_validation", "warn",
                   "resolves to 'off' — installed hooks are a no-op")


def _check_ci(report: DoctorReport, root: Path) -> None:
    """CI-workflow presence (local) + best-effort branch-protection probe.

    Both are advisory: a project without CI or protection gets a warning,
    never a hard failure, and the protection probe degrades to silence on
    any network / auth / tooling gap so offline `doctor` stays usable."""
    wf_dir = root / ".github" / "workflows"
    if wf_dir.exists():
        found = False
        for wf in list(wf_dir.glob("*.yml")) + list(wf_dir.glob("*.yaml")):
            try:
                text = wf.read_text(encoding="utf-8", errors="ignore")
            except OSError:
                continue
            if "aidlc/cli check" in text or "aidlc check" in text:
                found = True
                break
        if found:
            report.add("CI gate workflow", "pass", "an aidlc check job is present")
        else:
            report.add("CI gate workflow", "warn",
                       "no workflow runs `aidlc check`; copy "
                       "aidlc/templates/ci/github-actions-aidlc.yml")
    else:
        report.add("CI gate workflow", "warn",
                   "no .github/workflows/; copy "
                   "aidlc/templates/ci/github-actions-aidlc.yml to enforce "
                   "gates on PRs")

    # Branch-protection probe — opt-out in CI, never fails/raises.
    import os as _os
    import shutil as _shutil
    if _os.environ.get("CI") or not _shutil.which("gh"):
        return
    try:
        slug = subprocess.run(
            ["gh", "repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"],
            cwd=str(root), capture_output=True, timeout=8,
            text=True, encoding="utf-8", errors="replace",
        )
        if slug.returncode != 0 or not slug.stdout.strip():
            return
        repo = slug.stdout.strip()
        prot = subprocess.run(
            ["gh", "api", f"repos/{repo}/branches/main/protection"],
            cwd=str(root), capture_output=True, timeout=8,
            text=True, encoding="utf-8", errors="replace",
        )
        if prot.returncode == 0:
            report.add("branch protection (main)", "pass", "protected")
            return
        # A 403 "upgrade your plan" is not the same finding as an unprotected
        # branch: the API is telling us the feature does not exist for this
        # repository, so there is nothing the maintainer can configure and
        # nothing for doctor to validate. Warning every run would be noise
        # that `--strict` turns into an unfixable failure. Report it, but
        # don't claim a misconfiguration that isn't one.
        detail = (prot.stdout or "") + (prot.stderr or "")
        if "Upgrade to GitHub Pro" in detail or "upgrade your plan" in detail.lower():
            report.add("branch protection (main)", "pass",
                       "unavailable on this repository's plan (private repo "
                       "without protected branches) — CI status checks are "
                       "the only enforcement; see docs/operations/"
                       "branch-protection.md")
        else:
            report.add("branch protection (main)", "warn",
                       "main is not protected — see docs/operations/"
                       "branch-protection.md")
    except (FileNotFoundError, subprocess.TimeoutExpired, OSError):
        return


def _check_swarming(report: DoctorReport, root: Path) -> None:
    """When swarming resolves enabled, the team roster file should exist."""
    try:
        cfg = cfg_mod.resolved(root)
    except cfg_mod.ConfigError:
        return
    if not (cfg.get("swarming") or {}).get("enabled"):
        return
    _handoff, team = cfg_mod.swarming_paths(cfg, root)
    if team.exists():
        report.add("swarming team roster", "pass", str(team.name))
    else:
        try:
            rel = team.relative_to(root)
        except ValueError:
            rel = team
        report.add("swarming team roster", "warn",
                   f"swarming is enabled but {rel} does not exist — "
                   "role ownership (PLN-4.3) cannot be checked")


def _check_agent_registry(report: DoctorReport, root: Path) -> None:
    """Report on the agent registry, when a project has one.

    Absence is not a finding: the registry is optional, and a
    governance-only consumer with `orchestration.mode = "off"` should see no
    mention of it. What is a finding is a registry that exists but would fail
    closed at run time — better to learn that from doctor than from a run.
    """
    from aidlc.cli.agents import registry as reg_mod
    from aidlc.cli.agents import validation as val_mod

    directory = reg_mod.agents_dir(root)
    if not directory.is_dir():
        return

    try:
        registry = reg_mod.load_registry(root)
    except reg_mod.RegistryError as exc:
        report.add("agent registry: loads", "fail", str(exc))
        return

    if not registry:
        report.add("agent registry", "pass",
                   "directory present, no specs declared yet")
        return

    report.add("agent registry: loads", "pass",
               f"{len(registry)} spec(s): {', '.join(sorted(registry))}")

    _check_capability_packs(report, root, registry)

    _check_adapter_render(report, root, registry)

    findings = val_mod.validate_registry(registry)
    errors = [f for f in findings if f.level == "error"]
    warnings = [f for f in findings if f.level == "warning"]
    if errors:
        report.add("agent registry: policy", "fail",
                   "; ".join(str(f) for f in errors[:5]))
    elif warnings:
        report.add("agent registry: policy", "warn",
                   "; ".join(str(f) for f in warnings[:5]))
    else:
        report.add("agent registry: policy", "pass",
                   "tool, scope, and separation-of-duties rules satisfied")


def _check_capability_packs(report: DoctorReport, root: Path,
                            registry: dict) -> None:
    """Packs load, and every pack a spec names actually exists."""
    from aidlc.cli.agents import packs as packs_mod

    if not packs_mod.packs_dir(root).is_dir():
        return
    try:
        available = packs_mod.load_packs(root)
    except packs_mod.PackError as exc:
        report.add("capability packs: load", "fail", str(exc))
        return

    problems = packs_mod.validate_packs(available)
    unresolved: list[str] = []
    for spec in registry.values():
        resolution = packs_mod.resolve_for(spec, available)
        for missing in resolution.missing:
            unresolved.append(f"{spec.id} names missing pack {missing!r}")
        unresolved.extend(resolution.incompatible)

    if problems or unresolved:
        report.add("capability packs", "fail",
                   "; ".join((*problems, *unresolved))[:400])
    else:
        report.add("capability packs", "pass",
                   f"{len(available)} pack(s); every declared pack resolves")


def _check_adapter_render(report: DoctorReport, root: Path,
                          registry: dict) -> None:
    """Adapter instruction files match the registry.

    A drifted managed region means a harness is bootstrapping from stale
    rules, which is worse than having none: it looks current.
    """
    from aidlc.cli.agents import rendering as render_mod

    try:
        results = render_mod.render_all(root, registry)
    except render_mod.RenderError as exc:
        report.add("adapter instructions", "fail", str(exc))
        return
    if not results:
        return

    conflicts = [r for r in results if r.action == "conflict"]
    drifted = [r for r in results if r.changed]
    if conflicts:
        report.add("adapter instructions", "warn",
                   "hand-edited managed region in "
                   + ", ".join(r.path for r in conflicts)
                   + " — run `aidlc agents render --takeover` or move the "
                     "edit outside the markers")
    elif drifted:
        report.add("adapter instructions", "warn",
                   ", ".join(r.path for r in drifted)
                   + " out of date — run `aidlc agents render --apply`")
    else:
        report.add("adapter instructions", "pass",
                   f"{len(results)} file(s) current")


def _check_harness_profile(report: DoctorReport, root: Path,
                           raw: dict | None = None) -> None:
    """The pinned Claude Code harness profile, and the installed harness.

    A malformed profile is a kit defect (fail). A harness that differs from
    the verified version is a warning when the project selects
    `engine = "claude-code"` — it runs on those facts — and info otherwise:
    the facts may still hold, nobody has checked, and nothing here depends
    on them. No `claude` binary is not a finding either — a project that
    never selects the `claude-code` engine has no reason to install one.
    """
    from aidlc.cli import harness_profile as hp

    if raw is None:
        try:
            raw = cfg_mod.load(root)
        except cfg_mod.ConfigError:
            raw = {}
    engine = cfg_mod.orchestration_engine(raw)

    path = hp.profile_path(root)
    if not path.exists():
        return
    try:
        profile = hp.load_profile(path)
    except hp.ProfileError as exc:
        report.add("claude-code harness profile", "fail", str(exc))
        return
    problems = hp.validate_profile(profile)
    if problems:
        report.add("claude-code harness profile", "fail", "; ".join(problems[:5]))
        return
    report.add("claude-code harness profile", "pass",
               f"verified with {profile['verified_with']} on {profile['verified_on']}")
    result = hp.check_installed(profile, hp.find_claude_binary(), engine=engine)
    report.add("claude-code harness version", result.level, result.message)


def _check_codex_harness_profile(report: DoctorReport, root: Path,
                                 raw: dict | None = None) -> None:
    """The pinned Codex CLI profile, and the installed CLI (Task 99).

    The same rules as the Claude profile: a malformed profile fails; a CLI
    that differs from the verified version is a warning only when the
    project runs its nodes on Codex (`executor = "codex-headless"`), info
    otherwise; no `codex` binary is not a finding.
    """
    from aidlc.cli import harness_profile as hp

    if raw is None:
        try:
            raw = cfg_mod.load(root)
        except cfg_mod.ConfigError:
            raw = {}
    path = hp.profile_path(root, hp.CODEX)
    if not path.exists():
        return
    try:
        profile = hp.load_profile(path)
    except hp.ProfileError as exc:
        report.add("codex harness profile", "fail", str(exc))
        return
    problems = hp.validate_profile(profile, hp.CODEX)
    if problems:
        report.add("codex harness profile", "fail", "; ".join(problems[:5]))
        return
    report.add("codex harness profile", "pass",
               f"verified with {profile['verified_with']} on {profile['verified_on']}")
    level = hp.codex_mismatch_level(cfg_mod.orchestration_executor(raw))
    result = hp.check_installed(profile, hp.find_codex_binary(), harness=hp.CODEX,
                                level=level)
    report.add("codex harness version", result.level, result.message)
    granted = cfg_mod.codex_full_access(raw)
    if granted:
        # A deliberate opt-in (ADR-007 decision 7), reported so it is never
        # forgotten; info rather than a warning, so it does not fail
        # `doctor --strict` for a project that chose it.
        who = "every agent" if cfg_mod.FULL_ACCESS_ALL in granted \
            else ", ".join(granted)
        report.add("codex full access", "info",
                   f"[orchestration.codex] full_access grants {who}: their "
                   "Codex nodes run without the OS sandbox, and project code "
                   "they run is unconfined (ADR-007 decision 7)")
    _check_codex_run_state(report, root, granted)


def _check_codex_run_state(report: DoctorReport, root: Path,
                           working: tuple[str, ...]) -> None:
    """Task 103: a working-tree `full_access` that HEAD does not carry (a
    run uses only the committed value), and a read guard nobody holds."""
    from aidlc.cli.executors import codex as codex_mod
    from aidlc.cli.executors import codex_guard

    try:
        committed = codex_mod.committed_full_access(root)
    except ValueError as exc:
        report.add("codex full access (committed)", "warn",
                   f"HEAD's config cannot be read: {exc}")
        committed = None
    if committed is not None and set(committed) != set(working):
        report.add("codex full access (committed)", "warn",
                   f"the working tree's [orchestration.codex] full_access "
                   f"{sorted(working)} differs from HEAD's {sorted(committed)}; a "
                   "Codex run uses the committed value only, and a changed one "
                   "needs `aidlc run start --confirm-full-access`")
    registry = codex_guard.Registry(root, codex_mod.project_id(root))
    stale = registry.leftovers()
    if stale:
        report.add("codex read guard", "warn",
                   f"the read guard is still held for run(s) {', '.join(stale)} "
                   "whose runner and Codex processes are gone (a crash), or "
                   "its removal failed (`(no run)`). Its deny entries stay on "
                   f"this project's files; the registry is {registry.path}")


def _check_paths(report: DoctorReport, root: Path, raw: dict | None) -> None:
    if not raw:
        return
    paths = raw.get("paths") or {}
    project_type = (raw.get("project") or {}).get("type", "greenfield")
    # Source/tests are advisory: missing on a fresh greenfield install is
    # expected (no code yet). On brownfield they should exist; flag at warn
    # so doctor stays useful as a cross-check, never hard-fails on day-1.
    for key in ("source", "tests"):
        v = paths.get(key, [])
        items = v if isinstance(v, list) else [v]
        if not items:
            report.add(f"paths.{key}", "warn", "empty (run `aidlc retrofit` to populate)")
            continue
        present = [p for p in items if (root / p).exists()]
        if present:
            report.add(f"paths.{key}", "pass", f"{len(present)}/{len(items)} present")
        elif project_type == "brownfield":
            report.add(f"paths.{key}", "warn",
                       f"none of {items} exist on disk; run `aidlc retrofit` "
                       "to scan for actual paths")
        else:
            report.add(f"paths.{key}", "warn",
                       f"none of {items} exist on disk (greenfield: expected "
                       "until first code lands)")


# ---------------------------------------------------------------------------
# Output rendering
# ---------------------------------------------------------------------------


_LEVEL_LABEL = {"pass": "PASS", "info": "INFO", "warn": "WARN", "fail": "FAIL"}


def _render_human(report: DoctorReport, strict: bool) -> str:
    lines: list[str] = []
    lines.append("AIDLC Doctor")
    lines.append(f"Profile: {report.profile or '(unknown)'}")
    lines.append(f"Adapters: {', '.join(report.adapters) or '(none detected)'}")
    lines.append("")
    for c in report.checks:
        msg = f": {c.message}" if c.message else ""
        lines.append(f"{_LEVEL_LABEL[c.level]:4s} {c.name}{msg}")
    lines.append("")
    summary = report.to_dict()["summary"]
    overall = "FAIL" if report.has_failure() else (
        "FAIL" if (strict and report.has_warning()) else
        ("WARN" if report.has_warning() else "PASS")
    )
    lines.append(
        f"Overall: {overall} "
        f"({summary['pass']} pass, {summary['info']} info, {summary['warn']} warn, "
        f"{summary['fail']} fail)"
    )
    return "\n".join(lines) + "\n"


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------


def run(args: argparse.Namespace) -> int:
    root = cfg_mod.project_root(getattr(args, "root", None))
    report = DoctorReport()

    _check_python(report)
    raw = _check_config(report, root)
    _check_directories(report, root)
    _check_adapters(report, root)
    _check_adapter_sources(report, root)
    _check_prompt_log(report, root, raw)
    _check_gates_registry(report, root)
    _check_verifiers(report)
    _check_template_alignment(report, root)
    _check_package_metadata(report, root)
    _check_git(report, root)
    _check_hooks(report, root, raw)
    _check_hook_interpreter(report, raw, root)
    _check_ci(report, root)
    _check_swarming(report, root)
    _check_agent_registry(report, root)
    _check_harness_profile(report, root, raw)
    _check_codex_harness_profile(report, root, raw)
    _check_paths(report, root, raw)

    use_json = getattr(args, "json", False)
    strict = getattr(args, "strict", False)

    if use_json:
        print(json.dumps(report.to_dict(), indent=2))
    else:
        sys.stdout.write(_render_human(report, strict))

    if report.has_failure():
        return 1
    if strict and report.has_warning():
        return 1
    return 0
