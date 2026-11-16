"""`aidlc upgrade` — non-destructively bring an installed kit up to date.

The only prior way to re-install was `init --force`, which deletes the
target's entire aidlc/ (tasks, plans, tracker, prompt history). This
command instead replaces only KIT-OWNED files (docs, templates, core,
cli, adapters, examples) from the kit this CLI is running from, and never touches
PROJECT-OWNED files (config, tracker, tasks, plans, prompt, handoffs,
reviews). Ownership is declared in aidlc/core/ownership.yml.

Default is a dry-run: it prints the plan and changes nothing. `--apply`
performs the copy, backing up every replaced file under
aidlc/.upgrade-backup/<timestamp>/, then bumps kit_version in the
target config to the source kit's version.

The config is project-owned, so it is never replaced — but settings a newer
kit introduced are *added* when absent (Task 73: `[orchestration] engine`,
`[orchestration.tiers.<harness>]`, `[orchestration.effort.<harness>]`,
`[review] model_tier`). An addition never rewrites a value the project
already has; the edit is re-parsed and checked before it is written.

The project's .gitignore gains the prompt-log lines it lacks (Task 117):
`aidlc/prompt/sessions/` always, `aidlc/prompt/responses/` when
`prompt_log.versioned` is false — the same lines `init` writes.
"""

from __future__ import annotations

import argparse
import re
import shutil
import sys
import tomllib
from datetime import datetime
from pathlib import Path

from aidlc.cli import adoption
from aidlc.cli import config as cfg_mod
from aidlc.cli.commands.init_cmd import (
    _ensure_prompt_log_gitignore,
    _kit_root,
    missing_prompt_log_gitignore,
)
from aidlc.cli.fsutil import atomic_write_text
from aidlc.cli.yaml_lite import yaml_loads


def _load_ownership(kit_aidlc: Path) -> tuple[list[str], list[str]]:
    path = kit_aidlc / "core" / "ownership.yml"
    try:
        data = yaml_loads(path.read_text(encoding="utf-8"))
    except Exception:
        data = {}
    kit_owned = data.get("kit_owned") or [
        "agents/defaults/", "workflows/defaults/",
        "README.md", "process-flow.md", "standards.md", "profiles.md",
        "templates/", "core/", "cli/", "adapters/", "examples/",
    ]
    project_owned = data.get("project_owned") or [
        "agents/", "packs/", "workflows/", "evals/", "schemas/",
        "aidlc.config.toml", "task-tracker.md", "team.json",
        "tasks/", "plans/", "prompt/", "agent-handoffs/", "reviews/",
    ]
    return kit_owned, project_owned


def _matches(rel: str, rules: list[str]) -> bool:
    rel = rel.replace("\\", "/")
    for r in rules:
        r = r.replace("\\", "/")
        if r.endswith("/"):
            if rel == r[:-1] or rel.startswith(r):
                return True
        elif rel == r:
            return True
    return False


def _kit_owned_files(kit_aidlc: Path, kit_owned, project_owned) -> list[str]:
    """Relative (to aidlc/) paths of every kit-owned file in the source."""
    out: list[str] = []
    for p in kit_aidlc.rglob("*"):
        if not p.is_file():
            continue
        if "__pycache__" in p.parts or p.suffix == ".pyc":
            continue
        rel = str(p.relative_to(kit_aidlc)).replace("\\", "/")
        if _matches(rel, project_owned):
            continue
        if _matches(rel, kit_owned):
            out.append(rel)
    return sorted(out)


def _source_kit_version(kit_aidlc: Path) -> str | None:
    cfg = kit_aidlc / "aidlc.config.toml"
    try:
        m = re.search(r'^kit_version\s*=\s*"([^"]+)"', cfg.read_text(encoding="utf-8"),
                      re.MULTILINE)
        return m.group(1) if m else None
    except OSError:
        return None


def installed_mode(root: Path) -> str | None:
    """The adoption mode this install is in: the install manifest's, else
    the config's `adoption.mode`, else None (an install older than modes)."""
    try:
        manifest = adoption.load_manifest(root)
    except adoption.AdoptionError:
        manifest = None
    if manifest is not None and manifest.mode in adoption.MODES:
        return manifest.mode
    try:
        mode = (cfg_mod.load(root).get("adoption") or {}).get("mode")
    except cfg_mod.ConfigError:
        return None
    return mode if mode in adoption.MODES else None


def _plan(kit_aidlc: Path, target_aidlc: Path, mode: str | None = None):
    """Kit-owned files to add or replace. With a known mode, only the files
    that mode installs (Task 107): upgrading a governance install must not
    deliver the agent registry or the workflows a stronger mode adds."""
    kit_owned, project_owned = _load_ownership(kit_aidlc)
    in_mode = list(adoption.cumulative_paths(mode)) if mode else None
    adds, replaces, unchanged = [], [], []
    for rel in _kit_owned_files(kit_aidlc, kit_owned, project_owned):
        if in_mode is not None and not _matches(rel, in_mode):
            continue
        src = kit_aidlc / rel
        dst = target_aidlc / rel
        if not dst.exists():
            adds.append(rel)
        elif src.read_bytes() != dst.read_bytes():
            replaces.append(rel)
        else:
            unchanged.append(rel)
    return adds, replaces, unchanged


def run(args: argparse.Namespace) -> int:
    root = cfg_mod.project_root(getattr(args, "root", None))
    target_aidlc = root / "aidlc"
    if not (target_aidlc / "aidlc.config.toml").exists():
        print("aidlc upgrade: no aidlc/ install found at "
              f"{root} (run `aidlc init` first)", file=sys.stderr)
        return 1

    kit = _kit_root()
    if kit is None:
        print("aidlc upgrade: could not locate the kit source. Reinstall the "
              "kit package (pip install -U aidlc-kit) and retry.", file=sys.stderr)
        return 1
    kit_aidlc = kit / "aidlc"
    if kit_aidlc.resolve() == target_aidlc.resolve():
        print("aidlc upgrade: target is the kit itself — nothing to upgrade.")
        return 0

    mode = installed_mode(root)
    adds, replaces, unchanged = _plan(kit_aidlc, target_aidlc, mode)
    src_ver = _source_kit_version(kit_aidlc) or "unknown"

    config_path = target_aidlc / "aidlc.config.toml"
    config_text = config_path.read_text(encoding="utf-8")
    try:
        new_config, config_adds = cfg_mod.add_missing_team_settings(config_text)
    except cfg_mod.ConfigError as exc:
        print(f"aidlc upgrade: config left as is — {exc}", file=sys.stderr)
        new_config, config_adds = config_text, []

    try:
        versioned = bool((cfg_mod.resolved(root).get("prompt_log") or {})
                         .get("versioned", False))
    except cfg_mod.ConfigError:
        versioned = False
    ignore_adds = missing_prompt_log_gitignore(root, versioned)

    print(f"aidlc upgrade: source kit_version={src_ver}"
          + (f", installed mode={mode}" if mode else ""))
    print(f"  {len(adds)} to add, {len(replaces)} to replace, "
          f"{len(unchanged)} unchanged (project-owned files untouched)\n")
    for rel in adds:
        print(f"  ADD      aidlc/{rel}")
    for rel in replaces:
        print(f"  REPLACE  aidlc/{rel}")
    for item in config_adds:
        print(f"  CONFIG   add {item} to aidlc/aidlc.config.toml")
    for line in ignore_adds:
        print(f"  IGNORE   add {line} to .gitignore")
    legacy = _legacy_reviewer_note(config_text)
    if legacy:
        print(f"\n  note: {legacy}")

    if not getattr(args, "apply", False):
        print("\nDry run — nothing changed. Re-run with --apply to perform "
              "the upgrade.")
        return 0

    if not adds and not replaces and not config_adds and not ignore_adds:
        print("\nAlready up to date.")
        return 0

    stamp = datetime.now().strftime("%Y%m%dT%H%M%S")
    backup_dir = target_aidlc / ".upgrade-backup" / stamp
    for rel in replaces:
        bkp = backup_dir / rel
        bkp.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(target_aidlc / rel, bkp)
    for rel in adds + replaces:
        src, dst = kit_aidlc / rel, target_aidlc / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, dst)

    _record_upgraded(root, adds + replaces, src_ver if src_ver != "unknown" else "")

    if config_adds:
        atomic_write_text(config_path, new_config, encoding="utf-8")
    _ensure_prompt_log_gitignore(root, versioned)
    _bump_kit_version(config_path, src_ver)

    print(f"\nUpgraded. Replaced files backed up under "
          f"aidlc/.upgrade-backup/{stamp}/. kit_version -> {src_ver}.")
    print("Review the diff, run `aidlc check` and `aidlc doctor`, then commit.")
    return 0


def _record_upgraded(root: Path, rels: list[str], kit_version: str = "") -> None:
    """Re-record what upgrade wrote, and the kit version it came from, so
    uninstall still knows it is ours.

    Without this, every file a new kit version changed would read as
    "modified since install" and survive `aidlc uninstall`.
    """
    try:
        manifest = adoption.load_manifest(root)
    except adoption.AdoptionError:
        return
    if manifest is None or not rels:
        return
    files = dict(manifest.files)
    for rel in rels:
        path = root / "aidlc" / rel
        if path.is_file():
            files[rel] = adoption.digest(path)
    adoption.save_manifest(root, adoption.Manifest(
        mode=manifest.mode, kit_version=kit_version or manifest.kit_version,
        installed_at=manifest.installed_at, files=files,
        external=dict(manifest.external)))


def _legacy_reviewer_note(config_text: str) -> str | None:
    """Upgrade never removes a pinned reviewer model; it says it still wins."""
    try:
        data = tomllib.loads(config_text)
    except tomllib.TOMLDecodeError:
        return None
    note = cfg_mod.reviewer_model_deprecation(data)
    return (f"{note}. Upgrade leaves it in place; remove it to use the tier map."
            if note else None)


def _bump_kit_version(config_path: Path, version: str) -> None:
    if version == "unknown":
        return
    try:
        text = config_path.read_text(encoding="utf-8")
    except OSError:
        return
    new, n = re.subn(r'^(kit_version\s*=\s*)"[^"]*"',
                     rf'\g<1>"{version}"', text, count=1, flags=re.MULTILINE)
    if n:
        atomic_write_text(config_path, new, encoding="utf-8")
