"""Agent manifest verifier (gate: implementation / G-IMP).

Walks `aidlc/agent-handoffs/*.yml` and `aidlc/agent-handoffs/*.json`,
parses each, and validates against the schema documented in
`aidlc/templates/agent-manifest.yml` and `aidlc/standards.md` §8.

YAML is parsed by a small purpose-built reader (no external dependency).
The reader handles the constrained subset the manifest uses:
  - `key: value` scalar pairs
  - `- value` list items (scalars or maps)
  - nested maps via two-space indentation
  - `|` block scalar (folded literal preserved)
  - `#` comments
  - quoted strings (single or double) and bare scalars

JSON is parsed by the stdlib.

Validation rules (see standards.md §8):
  1. Required top-level keys exist.
  2. `task_file` exists and matches `task_id`.
  3. `agent.adapter` is in {claude-code, codex, generic}.
  4. Every `files_created[*].path` and `files_modified[*].path` exists
     (unless explicitly marked deleted: true).
  5. REQ-IDs cited match the configured req_id regex.
  6. TEST-IDs cited match the configured test_id regex.
  7. `design_refs` resolve as files relative to the project root.
  8. `tests_run.commands[*]` includes a `command` and an `exit_code`.
  9. Any failed test command (non-zero exit_code) is an error.
  10. Timestamps are ISO-8601-shaped; completed_at >= started_at.

When the agent_manifest artifact is `off` (minimal profile default),
this verifier is a no-op. When `optional`, missing manifests are info,
present-but-broken manifests are findings. When `required`, missing
manifests for tasks with recent agent-authored changes are errors.
"""

from __future__ import annotations

import json
import re
from datetime import datetime
from pathlib import Path

from aidlc.cli import config as cfg_mod
from aidlc.cli.verifiers.common import Finding
from aidlc.cli.verifiers.task_schema import task_status_from_text
from aidlc.cli.yaml_lite import YamlLiteError, yaml_loads

VALID_ADAPTERS = {"claude-code", "codex", "generic"}

REQUIRED_TOP_KEYS = (
    "schema_version",
    "task_id",
    "task_file",
    "agent",
    "started_at",
    "completed_at",
    "commits",
    "files_created",
    "files_modified",
    "tests_run",
    "rtm_delta",
    "caveats",
)

# Reasons an entry can be excluded from a context bundle. Closed, because
# "denied" and "budget" are different diagnoses and a free-form reason field
# collapses them into prose nobody can aggregate.
CONTEXT_REASONS = {"included", "denied", "budget", "duplicate", "unreadable"}

_ISO_RE = re.compile(
    r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$"
)


def _load_manifest(path: Path) -> tuple[dict | None, str | None]:
    """Return (parsed_dict, error_message). Exactly one is None."""
    try:
        text = path.read_text(encoding="utf-8")
    except OSError as exc:
        return None, f"could not read manifest: {exc}"
    if path.suffix.lower() == ".json":
        try:
            data = json.loads(text)
        except json.JSONDecodeError as exc:
            return None, f"JSON parse error: {exc}"
        if not isinstance(data, dict):
            return None, "manifest root must be a JSON object"
        return data, None
    try:
        return yaml_loads(text), None
    except YamlLiteError as exc:
        return None, f"YAML parse error: {exc}"


# ---------------------------------------------------------------------------
# Validation
# ---------------------------------------------------------------------------


def _validate_manifest(
    root: Path,
    rel_path: str,
    data: dict,
    cfg: dict,
) -> list[Finding]:
    findings: list[Finding] = []

    def err(msg: str) -> None:
        findings.append(Finding(
            level="error",
            gate="implementation",
            message=msg,
            location=rel_path,
        ))

    def warn(msg: str) -> None:
        findings.append(Finding(
            level="warning",
            gate="implementation",
            message=msg,
            location=rel_path,
        ))

    # 1. Required keys
    missing = [k for k in REQUIRED_TOP_KEYS if k not in data]
    if missing:
        err(f"missing required key(s): {', '.join(missing)}")

    # Schema version
    sv = data.get("schema_version")
    if sv != 1:
        err(f"unsupported schema_version {sv!r}; expected 1")

    # Task file existence + ID match
    tfile = data.get("task_file")
    tid = data.get("task_id")
    if isinstance(tfile, str) and tfile:
        tpath = root / tfile
        if not tpath.exists():
            err(f"task_file does not exist: {tfile}")
        else:
            m = re.search(r"task-(\d+)-", Path(tfile).name)
            if m and isinstance(tid, int) and int(m.group(1)) != tid:
                err(f"task_id ({tid}) does not match task_file {tfile} "
                    f"(file says {m.group(1)})")

    # Agent adapter
    agent = data.get("agent")
    if isinstance(agent, dict):
        adapter = agent.get("adapter")
        if adapter not in VALID_ADAPTERS:
            err(f"agent.adapter {adapter!r} not in {sorted(VALID_ADAPTERS)}")
        if not agent.get("name"):
            err("agent.name is empty")
        if not agent.get("model"):
            warn("agent.model is empty (recommended for audit clarity)")
    elif "agent" in data:
        err("agent must be a mapping")

    # Timestamps
    started = data.get("started_at")
    completed = data.get("completed_at")
    started_dt: datetime | None = None
    completed_dt: datetime | None = None
    if isinstance(started, str):
        if not _ISO_RE.match(started):
            err(f"started_at {started!r} is not ISO-8601 shaped")
        else:
            try:
                started_dt = datetime.fromisoformat(started.replace("Z", "+00:00"))
            except ValueError as exc:
                err(f"started_at {started!r} unparseable: {exc}")
    if isinstance(completed, str):
        if not _ISO_RE.match(completed):
            err(f"completed_at {completed!r} is not ISO-8601 shaped")
        else:
            try:
                completed_dt = datetime.fromisoformat(completed.replace("Z", "+00:00"))
            except ValueError as exc:
                err(f"completed_at {completed!r} unparseable: {exc}")
    if started_dt and completed_dt and completed_dt < started_dt:
        err(f"completed_at ({completed}) is before started_at ({started})")

    # File existence + identifier shapes
    req_re = re.compile(cfg["identifiers"].get("req_id_format", r"REQ-\d{3}"))
    test_re = re.compile(cfg["identifiers"].get("test_id_format", r"TEST-\d{4}"))

    def _check_file_block(block_name: str, items: object) -> None:
        if items is None or items == "":
            return
        if not isinstance(items, list):
            err(f"{block_name} must be a list")
            return
        for i, entry in enumerate(items):
            if not isinstance(entry, dict):
                err(f"{block_name}[{i}] must be a mapping")
                continue
            path_str = entry.get("path")
            if not path_str:
                err(f"{block_name}[{i}] missing 'path'")
                continue
            if not entry.get("deleted") and not (root / path_str).exists():
                err(f"{block_name}[{i}] path does not exist: {path_str}")
            refs = entry.get("references") or {}
            if isinstance(refs, dict):
                for rid in refs.get("req_ids", []) or []:
                    if isinstance(rid, str) and not req_re.fullmatch(rid):
                        err(f"{block_name}[{i}] references.req_ids: "
                            f"{rid!r} doesn't match {req_re.pattern!r}")
                for tidc in refs.get("test_ids", []) or []:
                    if isinstance(tidc, str) and not test_re.fullmatch(tidc):
                        err(f"{block_name}[{i}] references.test_ids: "
                            f"{tidc!r} doesn't match {test_re.pattern!r}")
                for ref in refs.get("design_refs", []) or []:
                    if not isinstance(ref, str):
                        continue
                    bare = ref.split("#", 1)[0]
                    if bare and not (root / bare).exists():
                        err(f"{block_name}[{i}] design_refs: {bare} does not exist")

    _check_file_block("files_created", data.get("files_created"))
    _check_file_block("files_modified", data.get("files_modified"))

    _check_context_block(data.get("context"), err)

    # tests_added
    tests_added = data.get("tests_added")
    if isinstance(tests_added, list):
        for i, entry in enumerate(tests_added):
            if not isinstance(entry, dict):
                err(f"tests_added[{i}] must be a mapping")
                continue
            tidc = entry.get("test_id")
            if isinstance(tidc, str) and not test_re.fullmatch(tidc):
                err(f"tests_added[{i}].test_id {tidc!r} doesn't match "
                    f"{test_re.pattern!r}")
            verifies = entry.get("verifies", [])
            if isinstance(verifies, str):
                verifies = [verifies]
            if isinstance(verifies, list):
                for rid in verifies:
                    if isinstance(rid, str) and not req_re.fullmatch(rid):
                        err(f"tests_added[{i}].verifies: {rid!r} doesn't match "
                            f"{req_re.pattern!r}")

    # tests_run
    tests_run = data.get("tests_run")
    if isinstance(tests_run, dict):
        commands = tests_run.get("commands")
        if commands is None or (isinstance(commands, list) and not commands):
            err("tests_run.commands is empty (at least one command required)")
        elif isinstance(commands, list):
            for i, entry in enumerate(commands):
                if not isinstance(entry, dict):
                    err(f"tests_run.commands[{i}] must be a mapping")
                    continue
                if not entry.get("command"):
                    err(f"tests_run.commands[{i}] missing 'command'")
                if "exit_code" not in entry:
                    err(f"tests_run.commands[{i}] missing 'exit_code'")
                else:
                    code = entry["exit_code"]
                    if not isinstance(code, int):
                        err(f"tests_run.commands[{i}].exit_code must be an int")
                    elif code != 0:
                        err(f"tests_run.commands[{i}] failed (exit_code={code}): "
                            f"{entry.get('command')!r}")

    return findings


# ---------------------------------------------------------------------------
# Verifier entry
# ---------------------------------------------------------------------------


_TASK_FILE_RE = re.compile(r"^task-(\d+)-[a-z0-9-]+\.md$")


def _active_tasks_requiring_manifest(root: Path) -> list[tuple[int, Path]]:
    """Return [(task_id, task_path), ...] for active tasks whose status is
    `in_progress` or `review`.

    Only files under `aidlc/tasks/` (not `tasks/done/`) are considered;
    a completed task by definition has its manifest already in handoffs/.
    Status extraction reuses `task_schema.task_status_from_text`, so it
    survives templates that put the status value on the line after
    `## Status:` and HTML comments between the heading and the value.
    """
    out: list[tuple[int, Path]] = []
    tasks_dir = root / "aidlc" / "tasks"
    if not tasks_dir.exists():
        return out
    for f in tasks_dir.glob("task-*.md"):
        m = _TASK_FILE_RE.match(f.name)
        if not m:
            continue
        try:
            text = f.read_text(encoding="utf-8")
        except OSError:
            continue
        status = task_status_from_text(text)
        if not status:
            continue
        if status.startswith("in_progress") or status == "review":
            out.append((int(m.group(1)), f))
    return out


def _existing_handoff_for_task(handoff_dir: Path, task_id: int) -> Path | None:
    for ext in (".yml", ".yaml", ".json"):
        p = handoff_dir / f"task-{task_id}{ext}"
        if p.exists():
            return p
    return None


def _check_context_block(context: object, err) -> None:
    """Validate `context` provenance when present. Never required.

    Optional by design: a manifest written before Task 47, or by a run with
    orchestration off, has no bundle to describe. What is checked is that a
    block which *is* present is trustworthy — in particular that it carries a
    digest rather than content, and that every exclusion states a reason from
    the closed set. A free-form reason collapses "denied" and "budget" into
    prose nobody can aggregate, and those are different diagnoses.
    """
    if context is None:
        return
    if not isinstance(context, dict):
        err("context must be a mapping")
        return

    if not context.get("digest"):
        err("context.digest is required when a context block is present — "
            "without it, nothing links the manifest to the bytes the agent saw")

    for key in ("budget_bytes", "used_bytes"):
        value = context.get(key)
        if value is not None and (not isinstance(value, int) or value < 0):
            err(f"context.{key} must be a non-negative integer, got {value!r}")

    budget = context.get("budget_bytes")
    used = context.get("used_bytes")
    if isinstance(budget, int) and isinstance(used, int) and used > budget:
        err(f"context.used_bytes ({used}) exceeds budget_bytes ({budget})")

    for block in ("included", "excluded"):
        entries = context.get(block)
        if entries is None:
            continue
        if not isinstance(entries, list):
            err(f"context.{block} must be a list")
            continue
        for i, entry in enumerate(entries):
            if not isinstance(entry, dict):
                err(f"context.{block}[{i}] must be a mapping")
                continue
            if not entry.get("path"):
                err(f"context.{block}[{i}] has no path")
            if "content" in entry:
                err(f"context.{block}[{i}] carries `content`. Manifests record "
                    "digests, not bytes — a manifest holding the repository's "
                    "content is an artifact holding its secrets.")
            if block == "excluded":
                reason = entry.get("reason")
                if reason not in CONTEXT_REASONS:
                    err(f"context.excluded[{i}].reason {reason!r} not in "
                        f"{sorted(CONTEXT_REASONS)}")
            elif not entry.get("digest"):
                err(f"context.included[{i}] has no digest; staleness cannot "
                    "be detected without one")


def verify(root: Path, cfg: dict) -> list[Finding]:
    findings: list[Finding] = []
    artifact_state = cfg_mod.artifact_state(cfg, "agent_manifest")
    if artifact_state == "off":
        # No manifests expected; if any are present they're informational.
        return findings

    handoff_dir, _team = cfg_mod.swarming_paths(cfg, root)
    try:
        handoff_dir_rel = str(handoff_dir.relative_to(root)).replace("\\", "/") + "/"
    except ValueError:
        handoff_dir_rel = str(handoff_dir).replace("\\", "/") + "/"

    # Discover manifests (validate any that exist)
    manifests: list[Path] = []
    if handoff_dir.exists():
        manifests = sorted(
            list(handoff_dir.glob("*.yml")) +
            list(handoff_dir.glob("*.yaml")) +
            list(handoff_dir.glob("*.json"))
        )

    # Validate every manifest that's present (regardless of profile)
    for path in manifests:
        rel = str(path.relative_to(root)).replace("\\", "/")
        data, err_msg = _load_manifest(path)
        if data is None:
            findings.append(Finding(
                level="error",
                gate="implementation",
                message=err_msg or "failed to parse manifest",
                location=rel,
            ))
            continue
        findings.extend(_validate_manifest(root, rel, data, cfg))

    # Required mode: every active in_progress/review task needs a manifest.
    if artifact_state == "required":
        active = _active_tasks_requiring_manifest(root)
        if active and not handoff_dir.exists():
            findings.append(Finding(
                level="error",
                gate="implementation",
                message=f"profile requires manifests but {handoff_dir_rel} "
                        "does not exist; "
                        f"{len(active)} active task(s) need manifests",
            ))
        else:
            for tid, task_path in active:
                hp = _existing_handoff_for_task(handoff_dir, tid) if handoff_dir.exists() else None
                if hp is None:
                    rel = str(task_path.relative_to(root)).replace("\\", "/")
                    findings.append(Finding(
                        level="error",
                        gate="implementation",
                        message=f"active task (status in_progress/review) has "
                                f"no manifest at "
                                f"{handoff_dir_rel}task-{tid}.{{yml,yaml,json}}",
                        location=rel,
                    ))

    return findings
