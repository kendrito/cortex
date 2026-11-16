"""Progressive adoption — three modes, previewable, reversible.

A team adopting AIDLC into an existing repository is being asked to trust a
tool that writes into their tree. The three properties that make that
reasonable are the whole of this module:

**Nothing happens that was not previewed.** `plan()` computes every change and
writes nothing. `apply()` executes a plan it was handed. The preview and the
execution read the same function, so a preview that disagrees with what
happens is not possible by construction — the alternative, two code paths that
are supposed to agree, is a promise nobody can keep.

**A rerun changes nothing.** Adoption is not a one-shot: teams re-run after a
kit upgrade, after a mode change, after a colleague's half-finished attempt.
A second run must be a no-op, and a mode change must be *only* the delta.

**Uninstall removes what it installed, and nothing else.** The manifest records
a digest per installed file. A file whose digest still matches was never
touched by a human and is safe to remove; a file that changed is *kept*, and
the removal is reported as skipped. Deleting a file somebody edited, because a
tool put it there first, is the failure that makes people never run the
uninstaller again — and never trust the installer either.

The three modes are cumulative, and the ordering is a claim about risk:

  governance    — the lifecycle only. Tasks, gates, traceability, hooks.
                  Nothing executes anything. This is the drop-in.
  assisted      — plus the agent registry and capability packs. A single
                  agent gets scoped context. Still nothing orchestrates.
  orchestrated  — plus workflows, schemas, and the local run ledger. Runs
                  execute, with budgets and write scopes.

Capabilities are *discovered*, never assumed: `aidlc/cli/agents/discovery.py`
reads what is on disk, and pack selection follows from that. A project roster
hardcoded into an instruction file goes stale the first time somebody adds a
service.

Design: docs/design/hld/DES-AIDLC-V2-AGENT-ORCHESTRATION-HLD.md#8-deployment-and-compatibility

Verifies: REQ-AIDLC-009, REQ-AIDLC-019, REQ-AIDLC-020
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal

from aidlc.cli.fsutil import atomic_write_text

MANIFEST_NAME = ".aidlc-install.json"
MANIFEST_VERSION = 1
BACKUP_DIR = ".adopt-backup"

ModeName = Literal["governance", "assisted", "orchestrated"]

# Ordered weakest-to-strongest. The order is what makes "upgrade" and
# "downgrade" meaningful, and what lets a plan compute a delta rather than
# reinstalling everything.
MODE_ORDER: tuple[ModeName, ...] = ("governance", "assisted", "orchestrated")


@dataclass(frozen=True)
class ModeSpec:
    """What a mode installs, offers, and promises.

    `paths` are relative to the target's `aidlc/` directory and are
    *cumulative*: a mode installs its own paths plus every weaker mode's.
    Stating them per-mode rather than as a full list is what makes the delta
    between two modes computable instead of hand-maintained.
    """
    name: ModeName
    summary: str
    paths: tuple[str, ...]
    commands: tuple[str, ...]
    guarantees: tuple[str, ...]
    orchestration: str          # what `orchestration.mode` becomes

    @property
    def rank(self) -> int:
        return MODE_ORDER.index(self.name)


MODES: dict[ModeName, ModeSpec] = {
    "governance": ModeSpec(
        name="governance",
        summary=("The lifecycle only. Tasks, gates, traceability, hooks. "
                 "Nothing executes anything."),
        # Kit-owned content only. `tasks/`, `plans/`, `prompt/`, and
        # `reviews/` hold the *project's* work and are scaffolded empty by
        # `init`, never copied — installing the kit's own task history into a
        # consumer would hand them commit SHAs that exist in no repository
        # they can see.
        paths=(
            "README.md", "process-flow.md", "standards.md", "profiles.md",
            "core/", "templates/", "cli/", "adapters/",
            "examples/conftest.py", "examples/project-magnum/",
            "examples/walkthrough/",
        ),
        commands=("check", "doctor", "status", "resolve", "retrofit",
                  "migrate", "manifest", "hooks", "review", "upgrade"),
        guarantees=(
            "Gate verdicts are deterministic: the same tree gives the same "
            "answer on every machine.",
            "No subprocess is spawned on the gate path.",
            "Removing the kit leaves the repository exactly as it was.",
        ),
        orchestration="off",
    ),
    "assisted": ModeSpec(
        name="assisted",
        summary=("Adds the agent registry and capability packs. One agent "
                 "gets scoped context and a declared tool allowlist."),
        paths=("agents/", "packs/", "core/agent-operating-contract.md"),
        commands=("agents list", "agents show", "agents add", "agents discover",
                  "agents validate", "agents apply", "agents render",
                  "agents diff"),
        guarantees=(
            "An agent's permissions are declared, not inferred; a spec that "
            "grants what it did not declare fails validation.",
            "Context assembly is bounded and reports what it dropped.",
            "Discovery suggests; it never enables.",
        ),
        orchestration="off",
    ),
    "orchestrated": ModeSpec(
        name="orchestrated",
        summary=("Adds workflows, schemas, and the local run ledger. Runs "
                 "execute under budgets, write scopes, and a resumable log."),
        paths=("workflows/", "schemas/", "evals/README.md",
               "examples/reference-stack/"),
        commands=("run start", "run status", "run watch", "run events",
                  "run approve", "run resume", "run cancel", "run recover",
                  "run replay", "run verify", "run export", "run list",
                  "run workflows", "run explain", "workflows render"),
        guarantees=(
            "A run is resumable: the ledger is the state, and replay "
            "reconstructs it.",
            "Overlapping write scopes are serialized, never merged.",
            "Budgets bound wall-clock, attempts, and bytes; exhaustion is a "
            "recorded terminal reason, not a hang.",
        ),
        orchestration="local",
    ),
}


class AdoptionError(RuntimeError):
    """Raised when a mode is unknown or a plan cannot be built."""


def resolve_mode(name: str) -> ModeSpec:
    if name not in MODES:
        raise AdoptionError(
            f"unknown adoption mode {name!r}; known: {list(MODE_ORDER)}")
    return MODES[name]


def cumulative_paths(mode: str) -> tuple[str, ...]:
    """Every path a mode installs, including the weaker modes it contains.

    Deduplicated but order-preserving, so a plan reads in the order a person
    would adopt them rather than alphabetically.
    """
    spec = resolve_mode(mode)
    out: list[str] = []
    for name in MODE_ORDER[: spec.rank + 1]:
        for path in MODES[name].paths:
            if path not in out:
                out.append(path)
    return tuple(out)


def commands_for(mode: str) -> tuple[str, ...]:
    spec = resolve_mode(mode)
    out: list[str] = []
    for name in MODE_ORDER[: spec.rank + 1]:
        out.extend(MODES[name].commands)
    return tuple(out)


def guarantees_for(mode: str) -> tuple[str, ...]:
    spec = resolve_mode(mode)
    out: list[str] = []
    for name in MODE_ORDER[: spec.rank + 1]:
        out.extend(MODES[name].guarantees)
    return tuple(out)


# ---------------------------------------------------------------------------
# Change plans
# ---------------------------------------------------------------------------

Action = Literal["create", "overwrite", "keep", "remove", "skip"]


@dataclass(frozen=True)
class Change:
    """One thing a plan would do, and why.

    `reason` is not decoration. A plan somebody has to reverse-engineer is a
    plan they approve without reading.
    """
    action: Action
    path: str
    reason: str

    @property
    def writes(self) -> bool:
        return self.action in ("create", "overwrite", "remove")

    def __str__(self) -> str:  # pragma: no cover - display only
        return f"{self.action:<9} {self.path}  — {self.reason}"


@dataclass(frozen=True)
class Plan:
    """A previewed set of changes. Building one writes nothing."""
    mode: str
    changes: tuple[Change, ...] = ()
    capabilities: tuple[str, ...] = ()
    notes: tuple[str, ...] = ()

    @property
    def writing(self) -> tuple[Change, ...]:
        return tuple(c for c in self.changes if c.writes)

    @property
    def is_noop(self) -> bool:
        """True when applying this plan would change nothing.

        The property a rerun has to have. A plan that is not a no-op on the
        second run means the first run did not finish, or the installer is
        rewriting files it already wrote.
        """
        return not self.writing

    def counts(self) -> dict[str, int]:
        out: dict[str, int] = {}
        for change in self.changes:
            out[change.action] = out.get(change.action, 0) + 1
        return out

    def render(self) -> str:
        head = [f"adoption plan: mode={self.mode}"]
        if self.capabilities:
            head.append(f"  capabilities detected: "
                        f"{', '.join(self.capabilities)}")
        if self.is_noop:
            head.append("  nothing to do — this tree already matches the "
                        "requested mode")
        for change in self.changes:
            head.append(f"  {change}")
        counts = self.counts()
        if counts:
            head.append("  " + ", ".join(f"{v} {k}"
                                         for k, v in sorted(counts.items())))
        head.extend(f"  note: {n}" for n in self.notes)
        return "\n".join(head)


# ---------------------------------------------------------------------------
# Manifest — what makes uninstall safe
# ---------------------------------------------------------------------------


def digest(path: Path) -> str:
    """SHA-256 of a file's bytes.

    Bytes, not text: a file whose line endings were normalized by a checkout
    is a file that changed, and pretending otherwise would let uninstall
    delete something a tool rewrote.
    """
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


@dataclass(frozen=True)
class Manifest:
    """The record of an install. Without it, uninstall is guesswork."""
    mode: str
    kit_version: str = ""
    installed_at: str = ""
    files: dict[str, str] = field(default_factory=dict)   # rel -> sha256
    version: int = MANIFEST_VERSION
    # Files written outside aidlc/ (CLAUDE.md, AGENTS.md, .claude/...),
    # relative to the project root (Task 107). Same digest rule as `files`.
    external: dict[str, str] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {
            "version": self.version,
            "mode": self.mode,
            "kit_version": self.kit_version,
            "installed_at": self.installed_at,
            "files": dict(sorted(self.files.items())),
            "external": dict(sorted(self.external.items())),
        }


def manifest_path(target: Path) -> Path:
    return target / "aidlc" / MANIFEST_NAME


def load_manifest(target: Path) -> Manifest | None:
    path = manifest_path(target)
    if not path.is_file():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise AdoptionError(
            f"{path} is unreadable ({exc}). Uninstall refuses to guess what it "
            "installed; repair or delete the manifest by hand.") from exc
    return Manifest(
        mode=data.get("mode", ""),
        kit_version=data.get("kit_version", ""),
        installed_at=data.get("installed_at", ""),
        files=dict(data.get("files") or {}),
        version=int(data.get("version", MANIFEST_VERSION)),
        external={k: v for k, v in dict(data.get("external") or {}).items()
                  if isinstance(k, str) and isinstance(v, str)},
    )


def save_manifest(target: Path, manifest: Manifest) -> None:
    path = manifest_path(target)
    path.parent.mkdir(parents=True, exist_ok=True)
    atomic_write_text(path, json.dumps(manifest.to_dict(), indent=2) + "\n",
                    encoding="utf-8")


# ---------------------------------------------------------------------------
# Planning
# ---------------------------------------------------------------------------


def _iter_source_files(kit_aidlc: Path, rel: str):
    """Every file a path entry covers, relative to `aidlc/`.

    A trailing `/` is a directory; anything else is a single file. Missing
    entries yield nothing rather than raising — a mode may reference a path an
    older kit does not ship, and refusing to install anything because of one
    absent optional directory helps nobody.
    """
    src = kit_aidlc / rel.rstrip("/")
    if not src.exists():
        return
    if src.is_file():
        yield rel.rstrip("/"), src
        return
    for path in sorted(src.rglob("*")):
        if path.is_file() and "__pycache__" not in path.parts:
            yield path.relative_to(kit_aidlc).as_posix(), path


def plan(kit: Path, target: Path, mode: str, *,
         overwrite_modified: bool = False,
         capabilities: tuple[str, ...] = ()) -> Plan:
    """Compute every change adopting `mode` would make. Writes nothing.

    A file already present and byte-identical is `keep`. A file present and
    *different* is `skip` unless `overwrite_modified` — the default protects
    local edits, because silently reverting somebody's change is how an
    installer earns a reputation it never loses.
    """
    spec = resolve_mode(mode)
    kit_aidlc = kit / "aidlc"
    if not kit_aidlc.is_dir():
        raise AdoptionError(f"{kit} is not a kit checkout: no aidlc/ directory")

    previous = load_manifest(target)
    changes: list[Change] = []
    notes: list[str] = []

    # Attributed to the *weakest* mode that introduces a file, and each file
    # appears once. A plan that lists the same path twice, under two labels,
    # is a plan a reader stops trusting.
    seen: set[str] = set()
    for name in MODE_ORDER[: spec.rank + 1]:
        for rel in MODES[name].paths:
            for rel_file, src in _iter_source_files(kit_aidlc, rel):
                if rel_file in seen:
                    continue
                seen.add(rel_file)
                dst = target / "aidlc" / rel_file
                if not dst.exists():
                    changes.append(Change("create", f"aidlc/{rel_file}",
                                          f"{name} mode"))
                elif digest(dst) == digest(src):
                    changes.append(Change("keep", f"aidlc/{rel_file}",
                                          "already identical"))
                elif overwrite_modified:
                    changes.append(Change("overwrite", f"aidlc/{rel_file}",
                                          "differs; --force was given"))
                else:
                    changes.append(Change(
                        "skip", f"aidlc/{rel_file}",
                        "present and modified locally; pass --force to "
                        "replace"))

    # A downgrade removes what the stronger mode added — and only that. Files
    # outside the manifest were never ours to delete.
    if previous is not None and previous.mode in MODES:
        old_rank = MODES[previous.mode].rank
        if old_rank > spec.rank:
            keep = set(cumulative_paths(mode))
            for name in MODE_ORDER[spec.rank + 1: old_rank + 1]:
                for rel in MODES[name].paths:
                    if rel in keep:
                        continue
                    changes.extend(_removals_for(target, previous, rel))
            notes.append(
                f"downgrading {previous.mode} -> {mode}: only files this "
                "installer created are removed, and only those still "
                "byte-identical to what it wrote")

    return Plan(mode, tuple(changes), tuple(capabilities), tuple(notes))


def _removals_for(target: Path, manifest: Manifest, rel: str) -> list[Change]:
    """Removals for one path entry, honouring the digest rule."""
    prefix = rel.rstrip("/")
    out: list[Change] = []
    for rel_file, recorded in sorted(manifest.files.items()):
        if not (rel_file == prefix or rel_file.startswith(prefix + "/")):
            continue
        if _files_key_problem(target, rel_file):
            continue
        path = target / "aidlc" / rel_file
        if not path.exists():
            continue
        if digest(path) == recorded:
            out.append(Change("remove", f"aidlc/{rel_file}",
                              "installed by this mode, unmodified since"))
        else:
            out.append(Change("skip", f"aidlc/{rel_file}",
                              "modified since install; kept"))
    return out


def apply(kit: Path, target: Path, plan_: Plan, *,
          backup: bool = True) -> Manifest:
    """Execute a plan and record what was installed.

    Only the plan's own changes happen. Nothing is recomputed here — if the
    tree moved under the preview, the preview is what runs, and the next plan
    will show the difference. A second code path that re-decides would make the
    preview advisory, which is the same as not having one.
    """
    kit_aidlc = kit / "aidlc"
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    backup_root = target / "aidlc" / BACKUP_DIR / stamp

    previous = load_manifest(target)
    files: dict[str, str] = dict(previous.files) if previous else {}

    for change in plan_.changes:
        rel_file = change.path[len("aidlc/"):]
        dst = target / "aidlc" / rel_file
        if change.action in ("create", "overwrite"):
            src = kit_aidlc / rel_file
            if not src.is_file():
                continue
            if change.action == "overwrite" and backup and dst.exists():
                bak = backup_root / rel_file
                bak.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(dst, bak)
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)
            files[rel_file] = digest(dst)
        elif change.action == "remove":
            if backup and dst.exists():
                bak = backup_root / rel_file
                bak.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(dst, bak)
            if dst.exists():
                dst.unlink()
            files.pop(rel_file, None)
            _prune_empty(dst.parent, target / "aidlc")
        elif change.action == "keep":
            # Recorded so a file that was already correct is still removable
            # by uninstall. A file the installer relies on but does not claim
            # is one that outlives the uninstall for no stated reason.
            if dst.is_file():
                files.setdefault(rel_file, digest(dst))

    manifest = Manifest(
        mode=plan_.mode,
        kit_version=kit_version(kit),
        installed_at=datetime.now(UTC).isoformat(timespec="seconds"),
        files=files,
        external=dict(previous.external) if previous else {},
    )
    if previous is not None and (previous.version, previous.mode,
                                 previous.kit_version, previous.files) == (
            manifest.version, manifest.mode, manifest.kit_version,
            manifest.files):
        # Nothing about the install changed, so neither does its record: a
        # rerun is a no-op on disk, the install record included (Task 96).
        return previous
    save_manifest(target, manifest)
    return manifest


def _prune_empty(path: Path, stop: Path) -> None:
    """Remove directories emptied by a removal, never past `stop`."""
    stop = stop.resolve()
    current = path.resolve()
    while current != stop and stop in current.parents:
        try:
            next(current.iterdir())
            return
        except StopIteration:
            current.rmdir()
            current = current.parent
        except OSError:
            return


def kit_version(kit: Path) -> str:
    for candidate in (kit / "aidlc" / "core" / "VERSION", kit / "VERSION"):
        if candidate.is_file():
            return candidate.read_text(encoding="utf-8").strip()
    return ""


# ---------------------------------------------------------------------------
# Uninstall
# ---------------------------------------------------------------------------

# The only files outside `aidlc/` (or beside it) that `init` writes and the
# manifest may claim (Task 107). The manifest is committed project content,
# so uninstall treats its `external` keys as untrusted: a key not on this list
# is never removed, however it got there.
EXTERNAL_FILES: frozenset[str] = frozenset({
    "CLAUDE.md", ".claude/settings.json", ".claude/settings.json.example",
    "AGENTS.md", "aidlc/agent-instructions/codex.md", "AI_AGENT.md",
})


def _files_key_problem(target: Path, rel_file: str) -> str | None:
    """Why a `files` manifest key must not be removed, or None.

    The install record is committed project content, so its keys are
    untrusted: a key must be a plain relative path that stays inside
    `aidlc/` once resolved, spelled with forward slashes, and neither it
    nor the path it resolves to may be project-owned (NEVER_REMOVE). Both
    are compared case-insensitively, and a component ending in a dot or a
    space is refused: on NTFS and default APFS `TASKS/t.md`, `tasks./t.md`
    and `tasks /t.md` all name `tasks/t.md`.
    """
    parts = rel_file.split("/")
    if (not rel_file or "\\" in rel_file or rel_file.startswith("/")
            or ":" in parts[0]
            or any(p in ("", ".", "..") or p != p.rstrip(". ") for p in parts)):
        return "not a plain path inside aidlc/; never removed"
    base = (target / "aidlc").resolve()
    try:
        resolved = (base / rel_file).resolve().relative_to(base).as_posix()
    except ValueError:
        return "resolves outside aidlc/; never removed"
    protected = _is_protected(rel_file) or _is_protected(resolved)
    if protected:
        return f"project-owned ({protected}); never removed"
    return None


def _external_problem(target: Path, rel_file: str) -> str | None:
    """Why an `external` manifest key must not be removed, or None.

    The key must be on the fixed list and must name its file directly: a
    link anywhere on the way (`aidlc/agent-instructions` pointing into
    `aidlc/tasks/`, say) would make the removal land on a project file.
    """
    if rel_file not in EXTERNAL_FILES:
        return "not an adapter file aidlc installs; never removed"
    root = target.resolve()
    resolved = (target / rel_file).resolve()
    try:
        resolved.relative_to(root)
    except ValueError:
        return "resolves outside the project; never removed"
    if os.path.normcase(str(resolved)) != os.path.normcase(str(root / rel_file)):
        return "reached through a link; never removed"
    return None


# Never removed by uninstall, whatever the manifest says. These hold the
# project's own work; a manifest entry for one of them is a bug, and the
# uninstaller refusing is cheaper than the alternative.
NEVER_REMOVE: tuple[str, ...] = (
    "tasks/", "plans/", "prompt/", "reviews/", "agent-handoffs/",
    "task-tracker.md", "aidlc.config.toml", "team.json",
)


def _is_protected(rel_file: str) -> str | None:
    """The NEVER_REMOVE rule `rel_file` falls under, ignoring case."""
    key = rel_file.casefold()
    for rule in NEVER_REMOVE:
        if rule.endswith("/"):
            if key.startswith(rule):
                return rule
        elif key == rule:
            return rule
    return None


def plan_uninstall(target: Path) -> Plan:
    """What removing the kit would do. Writes nothing.

    Three outcomes per file, and the last two are the point:
      remove — installed by us, unmodified since
      skip   — modified since install; the human's edit wins
      skip   — the project's own work, never ours to delete
    """
    manifest = load_manifest(target)
    if manifest is None:
        raise AdoptionError(
            f"no install manifest at {manifest_path(target)}. This tree was "
            "not installed by `aidlc init` (or the manifest was deleted), so "
            "uninstall cannot tell its files from yours and refuses to guess.")

    changes: list[Change] = []
    for rel_file, recorded in sorted(manifest.files.items()):
        problem = _files_key_problem(target, rel_file)
        if problem:
            changes.append(Change("skip", f"aidlc/{rel_file}", problem))
            continue
        path = target / "aidlc" / rel_file
        if not path.exists():
            continue
        if digest(path) == recorded:
            changes.append(Change("remove", f"aidlc/{rel_file}",
                                  "installed by aidlc, unmodified since"))
        else:
            changes.append(Change(
                "skip", f"aidlc/{rel_file}",
                "modified since install; your edit is kept"))

    for rel_file, recorded in sorted(manifest.external.items()):
        problem = _external_problem(target, rel_file)
        if problem:
            changes.append(Change("skip", rel_file, problem))
            continue
        path = target / rel_file
        if not path.exists():
            continue
        if digest(path) == recorded:
            changes.append(Change("remove", rel_file,
                                  "adapter file installed by aidlc, unmodified since"))
        else:
            changes.append(Change("skip", rel_file,
                                  "adapter file modified since install; your edit is kept"))

    notes = [
        "Files created after the install — your tasks, plans, config, and "
        "prompt log — are not in the manifest and are never touched.",
    ]
    kept = sum(1 for c in changes if c.action == "skip")
    if kept:
        notes.append(f"{kept} file(s) will be left behind. Remove the aidlc/ "
                     "directory by hand if you want them gone too.")
    return Plan(manifest.mode, tuple(changes), notes=tuple(notes))


def uninstall(target: Path, plan_: Plan) -> int:
    """Execute an uninstall plan. Returns the number of files removed."""
    removed = 0
    for change in plan_.changes:
        if change.action != "remove":
            continue
        path = target / change.path
        if path.is_file():
            path.unlink()
            removed += 1
            stop = target / "aidlc" if change.path.startswith("aidlc/") else target
            _prune_empty(path.parent, stop)

    manifest = load_manifest(target)
    if manifest is not None:
        gone = {c.path for c in plan_.changes if c.action == "remove"}
        remaining = {k: v for k, v in manifest.files.items()
                     if f"aidlc/{k}" not in gone}
        external = {k: v for k, v in manifest.external.items() if k not in gone}
        if remaining or external:
            save_manifest(target, Manifest(
                mode=manifest.mode, kit_version=manifest.kit_version,
                installed_at=manifest.installed_at, files=remaining,
                external=external))
        else:
            manifest_path(target).unlink(missing_ok=True)
    return removed


# ---------------------------------------------------------------------------
# Capability discovery for adoption
# ---------------------------------------------------------------------------


def detect_capabilities(target: Path, *, threshold: float = 0.5
                        ) -> tuple[str, ...]:
    """What this repository appears to be, from what is on disk.

    Delegates to the discovery scanner rather than re-deriving markers: two
    detectors that are supposed to agree eventually do not, and the one nobody
    is looking at is the one that drifts.
    """
    from aidlc.cli.agents import discovery

    return tuple(s.capability for s in discovery.discover(target)
                 if s.confidence >= threshold)


def packs_for_capabilities(kit: Path, capabilities) -> tuple[str, ...]:
    """Pack ids whose `applies_to` matches a discovered capability.

    This is why the roster is not written down anywhere: a pack declares what
    it applies to, the repository declares what it is, and the intersection is
    computed. A hardcoded list in an instruction file is stale the first time
    somebody adds a service.
    """
    from aidlc.cli.yaml_lite import yaml_loads

    wanted = set(capabilities)
    out: list[str] = []
    packs_root = kit / "aidlc" / "packs" / "defaults"
    for pack_yml in sorted(packs_root.rglob("pack.yml")):
        try:
            data = yaml_loads(pack_yml.read_text(encoding="utf-8"))
        except Exception:
            continue
        applies = set(data.get("applies_to") or ())
        if applies & wanted:
            out.append(str(data.get("id") or
                           pack_yml.parent.relative_to(packs_root).as_posix()))
    return tuple(out)


def describe_modes() -> str:
    """Human-readable mode table — what the docs and `--help` both render."""
    lines = []
    for name in MODE_ORDER:
        spec = MODES[name]
        lines.append(f"{spec.name}")
        lines.append(f"  {spec.summary}")
        lines.append(f"  commands: {', '.join(commands_for(name))}")
        lines.append(f"  orchestration.mode = {spec.orchestration!r}")
        for guarantee in spec.guarantees:
            lines.append(f"  - {guarantee}")
        lines.append("")
    return "\n".join(lines).rstrip() + "\n"


__all__ = [
    "BACKUP_DIR",
    "MANIFEST_NAME",
    "MANIFEST_VERSION",
    "MODES",
    "MODE_ORDER",
    "NEVER_REMOVE",
    "Action",
    "AdoptionError",
    "Change",
    "Manifest",
    "ModeName",
    "ModeSpec",
    "Plan",
    "apply",
    "commands_for",
    "cumulative_paths",
    "describe_modes",
    "detect_capabilities",
    "digest",
    "guarantees_for",
    "kit_version",
    "load_manifest",
    "manifest_path",
    "packs_for_capabilities",
    "plan",
    "plan_uninstall",
    "resolve_mode",
    "save_manifest",
    "uninstall",
]
