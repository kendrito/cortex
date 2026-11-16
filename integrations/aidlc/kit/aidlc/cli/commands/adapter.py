"""`aidlc adapter certify <executor>` — prove what an executor supports.

    aidlc adapter certify fake
    aidlc adapter certify command
    aidlc adapter certify claude-headless [--binary PATH] [--tier fast]
    aidlc adapter certify codex-headless [--binary PATH] [--tier fast]

Runs the conformance probes in `aidlc/cli/executors/certification.py`
against one executor and prints the level it reached (`none` < `basic` <
`standard` < `advanced`) with every probe's outcome. The same probes run in
CI over every shipped executor (`tests/conformance/test_executor_conformance.py`),
the Claude one against a scripted double.

`claude-headless` certifies against the `claude` binary the runner would
use (`$AIDLC_CLAUDE_BIN`, `[review] runner_bin`, PATH, `~/.local/bin`) or
the one `--binary` names. Against a real binary that is **three model
calls** (plain, structured, resumed) at the chosen tier (default `fast`),
each capped by `--max-budget-usd`, in a throwaway directory, with no hook
(there is no run to enforce). `--binary`
may name a Python script — a CLI double — which is run with this
interpreter.

`codex-headless` (Task 102) certifies against `$AIDLC_CODEX_BIN` or PATH,
or the binary `--binary` names: three model calls (plain, structured,
resumed) at the chosen tier, no project, no hook. Certification always runs
sandboxed: `[orchestration.codex] full_access` is ignored, because a
rootless call has no hook and no write-set check to stand behind it.
Against a CLI double (a `.py` script) the executor gets a scratch login
and home root, never the operator's, and skips the platform and
sandbox-setup refusals, which are facts about the real CLI. Against a real
binary, every refusal applies and the operator's login is copied into
per-attempt homes, which are removed afterwards. Either way the resume
probe resumes a read-only request, so certification keeps completed reader
homes until it settles; a run keeps only a succeeded writer's.

Exit codes: 0 the certificate is trustworthy and meets `--require`;
1 it does not (a declared capability failed its probe, or the level is
too low); 2 usage error or no binary.

Design: docs/design/lld/DES-AIDLC-V2-HARNESS-LLD.md §2.7,
docs/reference/adapter-support.md

Verifies: REQ-AIDLC-024, REQ-AIDLC-012, REQ-AIDLC-020
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import tempfile
from pathlib import Path

EXECUTORS = ("fake", "command", "claude-headless", "codex-headless")
DEFAULT_BUDGET_USD = 0.25
DEFAULT_DEADLINE = 180


def _claude_argv(args, root: Path) -> tuple[list[str] | None, str]:
    """(binary argv, "") or (None, why)."""
    from aidlc.cli import config as cfg_mod
    from aidlc.cli.executors import claude as claude_mod

    named = str(getattr(args, "binary", "") or "").strip()
    if named:
        path = Path(named).expanduser()
        if path.suffix == ".py":
            if not path.is_file():
                return None, f"--binary {named!r} does not exist"
            return [sys.executable, str(path.resolve())], ""
        found = claude_mod.resolve_binary("claude", named)
        return ([found], "") if found else \
            (None, f"--binary {named!r} was not found")
    try:
        cfg = cfg_mod.resolved(root)
    except cfg_mod.ConfigError:
        cfg = {}
    found = claude_mod.resolve_claude(cfg)
    if found is None:
        return None, (f"no `claude` binary was found (${claude_mod.BIN_ENV}, "
                      "[review] runner_bin, PATH, ~/.local/bin); pass --binary")
    return [found], ""


def _codex_argv(args, root: Path) -> tuple[list[str] | None, str]:
    """(binary argv, "") or (None, why), for codex-headless."""
    from aidlc.cli import config as cfg_mod
    from aidlc.cli.executors import claude as claude_mod
    from aidlc.cli.executors import codex as codex_mod

    named = str(getattr(args, "binary", "") or "").strip()
    if named:
        path = Path(named).expanduser()
        if path.suffix == ".py":
            if not path.is_file():
                return None, f"--binary {named!r} does not exist"
            return [sys.executable, str(path.resolve())], ""
        found = claude_mod.resolve_binary("codex", named)
        return ([found], "") if found else (None, f"--binary {named!r} was not found")
    try:
        cfg = cfg_mod.resolved(root)
    except cfg_mod.ConfigError:
        cfg = {}
    found = codex_mod.resolve_codex(cfg)
    if found is None:
        return None, (f"no `codex` binary was found (${codex_mod.BIN_ENV}, "
                      "[review] runner_bin when the reviewer is codex, PATH); "
                      "pass --binary")
    return [found], ""


def _certify_codex(args, root: Path):
    from aidlc.cli import config as cfg_mod
    from aidlc.cli import harness_profile as hp
    from aidlc.cli.executors import certification as cert
    from aidlc.cli.executors.codex import CodexExecutor

    argv, problem = _codex_argv(args, root)
    if argv is None:
        return None, problem
    try:
        cfg = cfg_mod.resolved(root)
    except cfg_mod.ConfigError:
        cfg = {}
    double = argv[-1].endswith(".py")
    # Never full access: certification has no hook and no write-set check.
    cfg = dict(cfg)
    orchestration = dict(cfg.get("orchestration") or {})
    orchestration.pop("codex", None)
    cfg["orchestration"] = orchestration
    version = _version(argv, hp.CODEX)
    print(f"aidlc adapter: certifying codex-headless against {argv[-1]} "
          f"({version}): three calls at tier {args.tier!r}"
          + (" (a CLI double: scratch login, no sandbox checks)" if double else ""),
          file=sys.stderr)
    with tempfile.TemporaryDirectory(prefix="aidlc-certify-") as scratch:
        work = Path(scratch) / "work"
        work.mkdir()
        (work / "README.txt").write_text(
            "AIDLC adapter certification scratch directory.\n", encoding="utf-8")
        extra: dict = {}
        if double:
            login = Path(scratch) / "login"
            (login / ".sandbox").mkdir(parents=True)
            (login / "auth.json").write_text("{}", encoding="utf-8")
            (login / ".sandbox" / "setup_marker.json").write_text("{}", encoding="utf-8")
            extra = {"source_home": login, "home_root": Path(scratch) / "homes",
                     "sandbox_checks": False}
        executor = CodexExecutor(argv, config=cfg, cwd=work, default_tier=args.tier,
                                 retain_readers=True, **extra)
        try:
            return cert.certify(executor, version=version,
                                deadline_seconds=args.deadline), ""
        finally:
            executor.settle_run("certification")


def _version(argv: list[str], harness=None) -> str:
    from aidlc.cli import harness_profile as hp

    try:
        proc = subprocess.run([*argv, "--version"], capture_output=True,
                              text=True, encoding="utf-8", errors="replace",
                              timeout=30, check=False,
                              stdin=subprocess.DEVNULL)
    except (OSError, subprocess.SubprocessError):
        return "unknown"
    return hp.harness_version(proc.stdout, harness) or "unknown"


def _certify(args, root: Path):
    from aidlc.cli import config as cfg_mod
    from aidlc.cli.executors import certification as cert

    name = args.executor
    if name == "fake":
        from aidlc.cli.executors.fake import FakeExecutor
        return cert.certify(FakeExecutor(), version="builtin"), ""
    if name == "command":
        from aidlc.cli.executors.command import CommandExecutor

        # The transport, certified with a command whose output is known.
        executor = CommandExecutor(
            argv_for=lambda _request: [sys.executable, "-c", "print('ok')"])
        return cert.certify(executor, version="builtin"), ""
    if name == "codex-headless":
        return _certify_codex(args, root)

    from aidlc.cli.executors.claude import ClaudeExecutor

    argv, problem = _claude_argv(args, root)
    if argv is None:
        return None, problem
    try:
        cfg = cfg_mod.resolved(root)
    except cfg_mod.ConfigError:
        cfg = {}
    version = _version(argv)
    print(f"aidlc adapter: certifying claude-headless against {argv[-1]} "
          f"({version}): three calls at tier {args.tier!r}, each capped at "
          f"${args.max_budget_usd:.2f}", file=sys.stderr)
    with tempfile.TemporaryDirectory(prefix="aidlc-certify-") as scratch:
        (Path(scratch) / "README.txt").write_text(
            "AIDLC adapter certification scratch directory.\n",
            encoding="utf-8")
        executor = ClaudeExecutor(argv, config=cfg, cwd=Path(scratch),
                                  default_tier=args.tier,
                                  max_budget_usd=args.max_budget_usd)
        return cert.certify(executor, version=version,
                            deadline_seconds=args.deadline), ""


def run(args: argparse.Namespace) -> int:
    from aidlc.cli import config as cfg_mod
    from aidlc.cli.executors import certification as cert

    if getattr(args, "adapter_action", "") != "certify":
        print("aidlc adapter: pick a subcommand: certify", file=sys.stderr)
        return 2
    if args.executor not in EXECUTORS:
        print(f"aidlc adapter certify: executor must be one of "
              f"{list(EXECUTORS)}", file=sys.stderr)
        return 2
    root = cfg_mod.project_root(getattr(args, "root", None))
    certificate, problem = _certify(args, root)
    if certificate is None:
        print(f"aidlc adapter certify: {problem}", file=sys.stderr)
        return 2

    required = str(getattr(args, "require", "none") or "none")
    meets = cert.at_least(certificate, required)  # type: ignore[arg-type]
    if args.format == "json":
        payload = certificate.to_dict()
        payload["required"] = required
        payload["meets_required"] = meets
        print(json.dumps(payload, indent=2, sort_keys=True))
    else:
        print(certificate.render())
        if not meets:
            print(f"\n  Below the required level {required!r}.")
    return 0 if certificate.trustworthy and meets else 1


__all__ = ["EXECUTORS", "run"]
