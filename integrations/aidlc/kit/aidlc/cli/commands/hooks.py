"""`aidlc hooks` — install/uninstall/status git hooks, and the `run`
stage handler they invoke.

This gives the `[hooks].pre_commit_validation` knob its first real
consumer (Task 25). The installed hooks are thin wrappers that call
`aidlc hooks run --stage <stage>`; the Python side decides which gates to
run based on the resolved profile:

  pre-commit  →  planning gate (task/plan schema) always; on `full`,
                 also design + implementation
  pre-push    →  full `aidlc check` (all enabled gates), G-VAL judged
                 from the `[paths].test_results` JUnit XML (Task 118)

When `pre_commit_validation` resolves to "off" (or any falsey/none
value), `run` exits 0 immediately — a no-op without uninstalling.

Foreign (non-AIDLC) hooks are never overwritten without --force. AIDLC
hooks are identified by the `AIDLC-managed hook` marker line.

`aidlc hooks render --harness claude-code [--apply | --check]` (Task 75)
wires the *harness* hooks: it merges the AIDLC-managed policy/ledger groups
into `.claude/settings.json` (Harness LLD §2.8.5), changing no other byte.
It is run when the `claude-code` engine is set up, never by `aidlc init` —
a project that does not use that engine pays nothing for the hooks.
"""

from __future__ import annotations

import argparse
import stat
import subprocess
import sys
from pathlib import Path

from aidlc.cli import config as cfg_mod
from aidlc.cli.fsutil import atomic_write_text

_MARKER = "AIDLC-managed hook"
_HOOKS = ("pre-commit", "pre-push")


def hooks_python(root: Path) -> str:
    """`[hooks].python` for `root`, or the default when the config is unreadable."""
    try:
        return cfg_mod.hooks_python(cfg_mod.resolved(root))
    except cfg_mod.ConfigError:
        return cfg_mod.hooks_python({})


def _git_hooks_dir(root: Path) -> Path | None:
    """Resolve the repo's hooks directory (honors core.hooksPath / worktrees)."""
    try:
        proc = subprocess.run(
            ["git", "-C", str(root), "rev-parse", "--git-path", "hooks"],
            check=False, capture_output=True, timeout=10,
            text=True, encoding="utf-8", errors="replace",
        )
    except (FileNotFoundError, subprocess.TimeoutExpired):
        return None
    if proc.returncode != 0:
        return None
    p = Path(proc.stdout.strip())
    if not p.is_absolute():
        p = root / p
    return p


def _template(root: Path, name: str) -> Path:
    return root / "aidlc" / "templates" / "hooks" / name


def _is_aidlc_hook(path: Path) -> bool:
    try:
        return _MARKER in path.read_text(encoding="utf-8", errors="ignore")
    except OSError:
        return False


def _make_executable(path: Path) -> None:
    try:
        mode = path.stat().st_mode
        path.chmod(mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    except OSError:
        pass


# ---------------------------------------------------------------------------
# install / uninstall / status
# ---------------------------------------------------------------------------


def _install(root: Path, force: bool) -> int:
    hooks_dir = _git_hooks_dir(root)
    if hooks_dir is None:
        print("aidlc hooks: not a git repo (or git unavailable); cannot install",
              file=sys.stderr)
        return 1
    hooks_dir.mkdir(parents=True, exist_ok=True)
    installed, skipped = [], []
    for name in _HOOKS:
        tpl = _template(root, name)
        if not tpl.exists():
            print(f"aidlc hooks: template missing: {tpl}", file=sys.stderr)
            return 1
        dst = hooks_dir / name
        if dst.exists() and not _is_aidlc_hook(dst) and not force:
            skipped.append(name)
            continue
        atomic_write_text(dst, tpl.read_text(encoding="utf-8"), encoding="utf-8", newline="\n")
        _make_executable(dst)
        installed.append(name)
    for name in installed:
        print(f"  installed {name}")
    for name in skipped:
        print(f"  SKIPPED {name}: a non-AIDLC hook already exists "
              f"(re-run with --force to replace)")
    if skipped:
        return 1
    print("aidlc hooks: installed. Set hooks.pre_commit_validation = \"off\" "
          "to disable without uninstalling.")
    return 0


def _uninstall(root: Path) -> int:
    hooks_dir = _git_hooks_dir(root)
    if hooks_dir is None:
        print("aidlc hooks: not a git repo (or git unavailable)", file=sys.stderr)
        return 1
    removed = []
    for name in _HOOKS:
        dst = hooks_dir / name
        if dst.exists() and _is_aidlc_hook(dst):
            try:
                dst.unlink()
                removed.append(name)
            except OSError as exc:
                print(f"  could not remove {name}: {exc}", file=sys.stderr)
    for name in removed:
        print(f"  removed {name}")
    if not removed:
        print("aidlc hooks: no AIDLC-managed hooks to remove")
    return 0


def _status(root: Path) -> int:
    hooks_dir = _git_hooks_dir(root)
    if hooks_dir is None:
        print("aidlc hooks: not a git repo (or git unavailable)", file=sys.stderr)
        return 1
    for name in _HOOKS:
        dst = hooks_dir / name
        if not dst.exists():
            state = "missing"
        elif _is_aidlc_hook(dst):
            state = "installed (AIDLC)"
        else:
            state = "foreign (not AIDLC — left untouched)"
        print(f"  {name}: {state}")
    return 0


# ---------------------------------------------------------------------------
# run (invoked by the installed hooks)
# ---------------------------------------------------------------------------


def _pcv_off(cfg: dict) -> bool:
    val = cfg.get("hooks", {}).get("pre_commit_validation")
    return val in (None, False, "off", "none", "disabled")


def _run_stage(root: Path, stage: str) -> int:
    try:
        cfg = cfg_mod.resolved(root)
    except cfg_mod.ConfigError as exc:
        print(f"aidlc hooks run: {exc}", file=sys.stderr)
        return 0  # never block on a config error
    if _pcv_off(cfg):
        return 0

    from aidlc.cli.commands import check as check_cmd

    pcv = cfg.get("hooks", {}).get("pre_commit_validation")
    # `None` is check's "run every enabled gate" sentinel, so the list is
    # deliberately heterogeneous.
    gates: list[str | None]
    if stage == "pre-commit":
        gates = ["planning"] if pcv == "task_schema_only" \
            else ["planning", "design", "implementation"]
    else:  # pre-push: full check
        gates = [None]

    # Pre-push judges G-VAL from the last test run (Task 118): run
    # `python -m pytest --junitxml=build/junit.xml` (or the configured path)
    # before pushing, or coverage is reported as static.
    results = cfg_mod.results_spec(cfg) if stage == "pre-push" else None

    rc = 0
    for gate in gates:
        ns = argparse.Namespace(root=str(root), gate=gate, strict=False, results=results)
        rc = max(rc, check_cmd.run(ns))
    return rc


# ---------------------------------------------------------------------------
# entry
# ---------------------------------------------------------------------------


def _render_harness(root: Path, args: argparse.Namespace) -> int:
    """Merge the harness hooks into its settings file. Dry run by default;
    `--check` exits 1 when the file is stale (for CI and `render --check`
    in the engine's own tooling)."""
    from aidlc.cli import claude_settings as cs

    harness = getattr(args, "harness", "")
    if harness != "claude-code":
        print(f"aidlc hooks render: unsupported harness {harness!r}; "
              "supported: claude-code", file=sys.stderr)
        return 2
    target = Path(getattr(args, "settings", None) or cs.default_settings_path(root))
    apply = bool(getattr(args, "apply", False))
    check = bool(getattr(args, "check", False))
    try:
        result = cs.render_file(target, write=apply and not check,
                                python=hooks_python(root))
    except cs.SettingsError as exc:
        print(f"aidlc hooks render: {exc}", file=sys.stderr)
        return 1
    if check:
        if result.changed:
            print(f"aidlc hooks render: {target} is out of date; run "
                  "`aidlc hooks render --harness claude-code --apply`",
                  file=sys.stderr)
            return 1
        print(f"{target}: AIDLC {harness} hooks up to date")
        return 0
    if not apply:
        state = "would change" if result.changed else "up to date"
        print(f"{target}: {state} (dry run; pass --apply to write)")
        return 0
    print(f"{target}: AIDLC {harness} hooks "
          f"{'written' if result.written else 'up to date'}")
    return 0


def run(args: argparse.Namespace) -> int:
    root = cfg_mod.project_root(getattr(args, "root", None))
    action = args.hooks_action
    if action == "install":
        return _install(root, getattr(args, "force", False))
    if action == "uninstall":
        return _uninstall(root)
    if action == "status":
        return _status(root)
    if action == "run":
        return _run_stage(root, args.stage)
    if action == "render":
        return _render_harness(root, args)
    print(f"aidlc hooks: unknown action {action!r}", file=sys.stderr)
    return 2
