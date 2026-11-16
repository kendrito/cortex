"""`aidlc manifest` — agent-manifest helpers.

Two subcommands:

  init      Create a starter manifest at aidlc/agent-handoffs/task-NN.<ext>
            from the matching task file. Pre-fills schema_version, task_id,
            task_file, agent.{name,model,role,adapter}, started_at, and
            empty placeholders for the remaining fields. Inferring files
            changed via git is best-effort.

  finalize  Append test-run results to an existing manifest. Each --tests
            argument has the form 'COMMAND:passed=N:failed=N:exit=N'.

The on-disk format is YAML by default (human-friendly); pass
`--format json` on `init` to use JSON instead. Both formats are accepted
by the verifier.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path

from aidlc.cli import config as cfg_mod
from aidlc.cli.fsutil import atomic_write_text


def _now_iso() -> str:
    return datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def _find_task_file(root: Path, task_id: int) -> Path | None:
    aidlc_root = root / "aidlc"
    for sub in (aidlc_root / "tasks", aidlc_root / "tasks" / "done"):
        if not sub.exists():
            continue
        for p in sub.glob(f"task-{task_id}-*.md"):
            return p
        # also tolerate zero-padded
        for p in sub.glob(f"task-{task_id:02d}-*.md"):
            return p
    return None


def _git_changed_files(root: Path, n: int = 20) -> list[str]:
    try:
        proc = subprocess.run(
            ["git", "-C", str(root), "log", f"-n{n}", "--name-status",
             "--pretty=format:"],
            check=False, capture_output=True, timeout=10,
            text=True, encoding="utf-8", errors="replace",
        )
    except (FileNotFoundError, subprocess.TimeoutExpired):
        return []
    if proc.returncode != 0:
        return []
    return [line.strip() for line in proc.stdout.splitlines() if line.strip()]


def _starter_data(
    *,
    task_id: int,
    task_rel: str,
    name: str,
    model: str,
    role: str,
    adapter: str,
) -> dict:
    return {
        "schema_version": 1,
        "task_id": task_id,
        "task_file": task_rel.replace("\\", "/"),
        "agent": {
            "name": name,
            "model": model,
            "role": role,
            "adapter": adapter,
        },
        "started_at": _now_iso(),
        "completed_at": "",
        "commits": [],
        "files_created": [],
        "files_modified": [],
        "tests_added": [],
        "tests_run": {"commands": []},
        "rtm_delta": {
            "new_orphan_reqs": [],
            "new_orphan_tests": [],
            "resolved_orphans": [],
        },
        "caveats": "",
    }


def _emit_yaml(data: dict, indent: int = 0) -> str:
    """Serialize the constrained shape we produce to a YAML subset.

    Matches the parser in aidlc/cli/verifiers/agent_manifest.py — keep
    them in lockstep. No anchors, no flow style, no multi-line strings
    other than the block-scalar `caveats`.
    """
    out: list[str] = []

    def fmt_scalar(v: object) -> str:
        if v is None:
            return "null"
        if isinstance(v, bool):
            return "true" if v else "false"
        if isinstance(v, int):
            return str(v)
        if isinstance(v, str):
            if v == "":
                return '""'
            # Quote strings that contain YAML-significant characters or
            # leading whitespace.
            if any(c in v for c in (":", "#", "{", "}", "[", "]", "&", "*", "!",
                                    "|", ">", "'", '"', "%", "@", "`")) or \
               v.strip() != v:
                return '"' + v.replace("\\", "\\\\").replace('"', '\\"') + '"'
            return v
        raise TypeError(f"unsupported scalar: {type(v).__name__}")

    def emit_value(key: str, value: object, ind: int) -> None:
        line_pad = "  " * ind
        if isinstance(value, dict):
            if not value:
                out.append(f"{line_pad}{key}: {{}}")
                return
            out.append(f"{line_pad}{key}:")
            for k, v in value.items():
                emit_value(k, v, ind + 1)
        elif isinstance(value, list):
            if not value:
                out.append(f"{line_pad}{key}: []")
                return
            out.append(f"{line_pad}{key}:")
            for item in value:
                if isinstance(item, dict):
                    if not item:
                        out.append(f"{line_pad}  - {{}}")
                        continue
                    keys = list(item.keys())
                    first_k = keys[0]
                    first_v = item[first_k]
                    if isinstance(first_v, (dict, list)):
                        out.append(f"{line_pad}  -")
                        for k in keys:
                            emit_value(k, item[k], ind + 2)
                    else:
                        out.append(f"{line_pad}  - {first_k}: {fmt_scalar(first_v)}")
                        for k in keys[1:]:
                            v = item[k]
                            if isinstance(v, (dict, list)):
                                emit_value(k, v, ind + 2)
                            else:
                                out.append(f"{line_pad}    {k}: {fmt_scalar(v)}")
                else:
                    out.append(f"{line_pad}  - {fmt_scalar(item)}")
        else:
            # Special-case multi-line strings as block scalar
            if isinstance(value, str) and "\n" in value:
                out.append(f"{line_pad}{key}: |")
                for ln in value.splitlines():
                    out.append(f"{line_pad}  {ln}")
            else:
                out.append(f"{line_pad}{key}: {fmt_scalar(value)}")

    for k, v in data.items():
        emit_value(k, v, indent)
    return "\n".join(out) + "\n"


def _write_manifest(path: Path, data: dict, fmt: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    if fmt == "json":
        atomic_write_text(path, json.dumps(data, indent=2) + "\n", encoding="utf-8")
    else:
        atomic_write_text(path, _emit_yaml(data), encoding="utf-8")


def _read_manifest(path: Path) -> dict | None:
    text = path.read_text(encoding="utf-8")
    if path.suffix.lower() == ".json":
        try:
            data = json.loads(text)
        except json.JSONDecodeError:
            return None
        return data if isinstance(data, dict) else None
    from aidlc.cli.yaml_lite import YamlLiteError, yaml_loads
    try:
        return yaml_loads(text)
    except YamlLiteError:
        return None


def _handoff_path(base: Path, task_id: int, fmt: str) -> Path:
    suffix = ".json" if fmt == "json" else ".yml"
    return base / f"task-{task_id}{suffix}"


def _existing_handoff(base: Path, task_id: int) -> Path | None:
    for ext in (".yml", ".yaml", ".json"):
        p = base / f"task-{task_id}{ext}"
        if p.exists():
            return p
    return None


def _handoff_base(root: Path) -> Path:
    """Resolve the handoff dir from config (honors [swarming].handoff_dir)."""
    try:
        cfg = cfg_mod.resolved(root)
    except cfg_mod.ConfigError:
        cfg = {}
    return cfg_mod.swarming_paths(cfg, root)[0]


# ---------------------------------------------------------------------------
# Subcommand handlers
# ---------------------------------------------------------------------------


def _cmd_init(args: argparse.Namespace, root: Path) -> int:
    task_path = _find_task_file(root, args.task)
    if task_path is None:
        print(f"aidlc manifest init: no task-{args.task}-*.md found under "
              "aidlc/tasks/ or aidlc/tasks/done/", file=sys.stderr)
        return 1
    task_rel = str(task_path.relative_to(root))

    base = _handoff_base(root)
    existing = _existing_handoff(base, args.task)
    if existing and not args.force:
        print(f"aidlc manifest init: {existing.relative_to(root)} already "
              "exists (pass --force to overwrite)", file=sys.stderr)
        return 1

    data = _starter_data(
        task_id=args.task,
        task_rel=task_rel,
        name=args.name,
        model=args.model,
        role=args.role,
        adapter=args.adapter,
    )
    out_path = _handoff_path(base, args.task, args.format)
    _write_manifest(out_path, data, args.format)
    print(f"aidlc manifest init: wrote {out_path.relative_to(root)}")
    return 0


def _parse_test_arg(arg: str) -> dict | None:
    """Parse `'cmd:passed=N:failed=N:exit=N'` into a manifest entry."""
    parts = arg.split(":")
    if not parts:
        return None
    cmd = parts[0].strip()
    if not cmd:
        return None
    entry: dict = {"command": cmd, "passed": 0, "failed": 0, "skipped": 0,
                   "exit_code": 0}
    for p in parts[1:]:
        if "=" not in p:
            continue
        k, _, v = p.partition("=")
        k = k.strip().lower()
        v = v.strip()
        try:
            iv = int(v)
        except ValueError:
            continue
        if k in ("passed", "failed", "skipped"):
            entry[k] = iv
        elif k in ("exit", "exit_code", "rc"):
            entry["exit_code"] = iv
    return entry


def _cmd_finalize(args: argparse.Namespace, root: Path) -> int:
    existing = _existing_handoff(_handoff_base(root), args.task)
    if existing is None:
        print(f"aidlc manifest finalize: no manifest for task {args.task} "
              "under aidlc/agent-handoffs/", file=sys.stderr)
        return 1
    data = _read_manifest(existing)
    if data is None:
        print(f"aidlc manifest finalize: could not parse {existing}",
              file=sys.stderr)
        return 1

    tr = data.setdefault("tests_run", {})
    cmds = tr.setdefault("commands", [])
    for arg in args.tests or []:
        entry = _parse_test_arg(arg)
        if entry is None:
            print(f"aidlc manifest finalize: ignoring malformed --tests {arg!r}",
                  file=sys.stderr)
            continue
        cmds.append(entry)

    data["completed_at"] = _now_iso()

    fmt = "json" if existing.suffix.lower() == ".json" else "yaml"
    _write_manifest(existing, data, fmt)
    print(f"aidlc manifest finalize: updated {existing.relative_to(root)}")
    return 0


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------


def run(args: argparse.Namespace) -> int:
    root = cfg_mod.project_root(getattr(args, "root", None))
    action = getattr(args, "manifest_action", None)
    if action == "init":
        return _cmd_init(args, root)
    if action == "finalize":
        return _cmd_finalize(args, root)
    print(f"aidlc manifest: unknown action {action!r}", file=sys.stderr)
    return 2
