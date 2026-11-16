"""Render the registry into native Claude Code subagents and skills (Task 74).

`aidlc agents render --adapter claude-code --native` turns every resolved
AgentSpec into `.claude/agents/aidlc-<id>.md` and every pack into
`.claude/skills/aidlc-<ns>-<name>/SKILL.md`, so Claude Code runs the project's
own specialists — their tools, model tier, and packs — instead of generic
agents. It also renders the `CLAUDE.md` managed region and merges the policy
and ledger hooks into `.claude/settings.json` (Harness LLD §2.8.5), because
this command is how a project sets up the `claude-code` engine.

Four rules shape it, each enforced here rather than documented:

**The harness profile bounds the frontmatter.** Claude Code 2.1.92 silently
ignores a frontmatter key it does not know (profile:
`unknown_fields_rejected = false`), so a misspelt or unsupported field would
fail open with no signal. Every emitted key is checked against
`[subagent_frontmatter] fields`; anything else is a render error naming the
spec and the field. `effort` is emitted (Task 88) only when the profile
records `effort_honoured = true` and lists it in `fields`; otherwise it is
withheld. Either way the resolved value and its source go into the managed
header. `omitClaudeMd` is never emitted.

**Deny by default.** An abstract tool with no Claude Code mapping (Harness
LLD §2.5) is a render error, never passed through. A spec whose tools map to
nothing is also an error: an empty `tools` line reads as "no restriction".

**Only `aidlc-` files are ours.** A user's `.claude/agents/foo.md` is never
read, written, or removed. Among `aidlc-` files, only one carrying this
renderer's managed header is regenerated or removed as stale; a hand-edited
one is a conflict unless `--takeover`, which backs it up first.

**Deterministic bytes.** Same registry, packs, config, and profile — same
bytes, LF line endings on every OS, so `--check` can fail a build on drift.

Design: docs/design/lld/DES-AIDLC-V2-HARNESS-LLD.md §2.4, §2.5, §3.1;
docs/design/lld/DES-AIDLC-V2-REGISTRY-LLD.md §6

Verifies: REQ-AIDLC-021, REQ-AIDLC-011
"""

from __future__ import annotations

import contextlib
import hashlib
import json
import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from aidlc.cli import claude_settings as cs
from aidlc.cli import config as cfg_mod
from aidlc.cli import harness_profile as hp
from aidlc.cli.agents import packs as packs_mod
from aidlc.cli.agents import rendering
from aidlc.cli.agents.packs import Pack
from aidlc.cli.agents.registry import AgentSpec
from aidlc.cli.agents.rendering import RenderError, RenderResult
from aidlc.cli.fsutil import atomic_write_text

HARNESS = "claude-code"
PREFIX = "aidlc-"
AGENTS_DIR = ".claude/agents"
SKILLS_DIR = ".claude/skills"
SKILL_FILE = "SKILL.md"
TEMPLATE_REL = Path("aidlc") / "adapters" / "claude-code" / "templates" / "agent-body.md"

# Harness LLD §2.5. Deny by default: an abstract tool missing here is a render
# error. `SendMessage` is deliberately absent (LLD §2.5 note): it maps to no
# spec tool, messaging defaults to typed node outputs (§3.4), and the hook's
# adjacency gate stays in place for when a spec can opt in.
TOOL_MAP: dict[str, tuple[str, ...]] = {
    "read": ("Read", "Grep", "Glob"),
    "search": ("Grep", "Glob"),
    "write": ("Edit", "Write", "NotebookEdit"),
    "run-tests": ("Bash",),
    "run-build": ("Bash",),
    "review": ("Read", "Grep", "Glob"),
    "network": ("WebFetch",),
}
# Emission order, so the same grant always renders the same line.
_TOOL_ORDER = ("Read", "Grep", "Glob", "Edit", "Write", "NotebookEdit",
               "Bash", "WebFetch")

# Only a planner may start subagents (harness_policy.SPAWN_TOOLS). Every other
# role gets the spawning tool in `disallowedTools` as a second layer beside
# the `tools` allowlist, which never contains it.
SPAWNING_ROLES = frozenset({"planner"})

DEFAULT_MAX_TURNS = 40

# Skill frontmatter is not a profile fact. The Task 72 probe loaded a skill
# with exactly these two keys, so those are the only two emitted.
SKILL_FIELDS = ("name", "description")
# The profile records no skill-description limit. 250 characters is a
# conservative bound, well inside the 1024 the Agent Skills format allows and
# short enough that the harness's skill listing does not truncate it. A pack
# summary over it is a render error, not a silent cut.
SKILL_DESCRIPTION_LIMIT = 250
# Skill names: lowercase letters, digits, hyphens, at most 64 characters.
SKILL_NAME_LIMIT = 64
_SKILL_NAME_RE = re.compile(r"^[a-z0-9][a-z0-9-]*$")

# Every rendered subagent inherits CLAUDE.md, so its size is paid on every
# spawn. Claude Code 2.1.286 does honour a per-agent `omitClaudeMd: true`
# (profile: omit_claude_md_supported = true, Task 87), but the kit
# deliberately never emits it (maintainer decision, 2026-09-30; Task 88):
# the agents need the project's CLAUDE.md, so the fix for size is a short
# CLAUDE.md, not an opt-out.
CLAUDE_MD_WARN_BYTES = 8 * 1024

_HEADER_RE = re.compile(
    r"^<!-- AIDLC-MANAGED:native (agent|skill)=(\S+) checksum=([0-9a-f]{16}) -->\n",
    re.MULTILINE)


# ---------------------------------------------------------------------------
# Inputs
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Profile:
    """The harness facts rendering depends on."""
    fields: tuple[str, ...]
    effort_honoured: bool
    agent_tool: str
    verified_with: str


def load_profile(root: Path) -> Profile:
    """Load and validate the project's (else the kit's) harness profile.

    An invalid profile is a render error: rendering against facts nobody
    probed is the assumption the profile exists to prevent.
    """
    path = hp.profile_path(root)
    try:
        data = hp.load_profile(path)
    except hp.ProfileError as exc:
        raise RenderError(f"harness profile: {exc}") from exc
    problems = hp.validate_profile(data)
    if problems:
        raise RenderError(f"harness profile {path} is invalid: {problems[0]}"
                          + (f" (+{len(problems) - 1} more)" if len(problems) > 1 else ""))
    fields = hp.get_fact(data, "subagent_frontmatter.fields")
    if not isinstance(fields, list):
        raise RenderError("harness profile: subagent_frontmatter.fields is "
                          "unverified; no frontmatter field can be emitted")
    agent_tool = hp.get_fact(data, "hooks.agent_tool_name")
    if not isinstance(agent_tool, str):
        raise RenderError("harness profile: hooks.agent_tool_name is unverified; "
                          "the spawning tool cannot be withheld by name")
    return Profile(
        fields=tuple(fields),
        effort_honoured=hp.get_fact(data, "subagent_frontmatter.effort_honoured") is True,
        agent_tool=agent_tool,
        verified_with=str(data.get("verified_with", "")),
    )


def load_template(root: Path) -> str:
    """The role-body template: the project's copy, else the kit's."""
    candidate = root / TEMPLATE_REL
    if not candidate.is_file():
        candidate = Path(__file__).resolve().parents[2] / TEMPLATE_REL.relative_to("aidlc")
    try:
        return _lf(candidate.read_text(encoding="utf-8"))
    except OSError as exc:
        raise RenderError(f"agent body template {candidate}: {exc}") from exc


def _load_config(root: Path) -> dict:
    try:
        return cfg_mod.load(root)
    except cfg_mod.ConfigError:
        return {}


# ---------------------------------------------------------------------------
# Mapping
# ---------------------------------------------------------------------------


def map_tools(spec: AgentSpec) -> tuple[str, ...]:
    """The Claude Code tools `spec`'s abstract tools grant (Harness LLD §2.5)."""
    granted: set[str] = set()
    for tool in spec.permissions.tools:
        mapped = TOOL_MAP.get(tool)
        if mapped is None:
            raise RenderError(
                f"{spec.id}: tool {tool!r} has no Claude Code mapping (Harness "
                f"LLD §2.5; mapped: {sorted(TOOL_MAP)}). An unmapped tool is a "
                "render error, never passed through.")
        granted.update(mapped)
    if not granted:
        raise RenderError(
            f"{spec.id}: no tools to render. Claude Code reads an absent "
            "`tools` line as every tool, so a spec with no tools cannot be "
            "rendered as a subagent.")
    return tuple(t for t in _TOOL_ORDER if t in granted)


def agent_name(spec_id: str) -> str:
    return f"{PREFIX}{spec_id}"


def skill_name(pack_id: str) -> str:
    name = PREFIX + pack_id.replace("/", "-")
    if len(name) > SKILL_NAME_LIMIT or not _SKILL_NAME_RE.match(name):
        raise RenderError(
            f"pack {pack_id}: skill name {name!r} must be lowercase letters, "
            f"digits, and hyphens, at most {SKILL_NAME_LIMIT} characters")
    return name


def resolve_model(spec: AgentSpec, cfg: Mapping[str, Any]) -> str:
    model = cfg_mod.resolve_tier_model(dict(cfg), spec.tier, HARNESS)
    if not model:
        raise RenderError(
            f"{spec.id}: tier {spec.tier!r} maps to no model; add it to "
            f"[orchestration.tiers.{HARNESS}]")
    return model


def resolve_effort(spec: AgentSpec, cfg: Mapping[str, Any]) -> tuple[str, str]:
    """(effort, where it came from). Same precedence as `agents show`."""
    if spec.effort:
        return spec.effort, "spec"
    effort = cfg_mod.tier_efforts(dict(cfg), HARNESS).get(spec.tier, "")
    return effort, (f"[orchestration.effort.{HARNESS}]" if effort else "unset")


def max_turns(spec: AgentSpec) -> int:
    raw = spec.budgets.get("max_turns")
    if raw is None:
        return DEFAULT_MAX_TURNS
    if isinstance(raw, bool) or not isinstance(raw, int) or raw < 1:
        raise RenderError(f"{spec.id}: budgets.max_turns must be a positive "
                          f"integer, got {raw!r}")
    return raw


# ---------------------------------------------------------------------------
# Serialization
# ---------------------------------------------------------------------------


_PLAIN_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 ,.()/_'+-]*$")
_YAML_WORDS = frozenset({"true", "false", "yes", "no", "on", "off", "null",
                         "y", "n", "~"})


def _scalar(value: Any) -> str:
    """A YAML scalar: plain when unambiguous, else a JSON (= YAML) string."""
    if isinstance(value, bool):
        raise RenderError(f"refusing to emit a boolean frontmatter value {value!r}")
    if isinstance(value, int):
        return str(value)
    text = str(value)
    if (_PLAIN_RE.match(text) and not text.endswith(" ")
            and text.lower() not in _YAML_WORDS
            and not re.fullmatch(r"[\d.+-]+", text)):
        return text
    return json.dumps(text, ensure_ascii=False)


def _frontmatter(pairs: list[tuple[str, Any]], allowed: tuple[str, ...],
                 who: str) -> str:
    lines = ["---"]
    for key, value in pairs:
        if key not in allowed:
            raise RenderError(
                f"{who}: frontmatter field {key!r} is not in the harness "
                f"profile's verified fields {list(allowed)}; the harness would "
                "ignore it silently, so it is not emitted")
        if isinstance(value, list):
            lines.append(f"{key}:")
            lines.extend(f"  - {_scalar(item)}" for item in value)
        else:
            lines.append(f"{key}: {_scalar(value)}")
    lines.append("---")
    return "\n".join(lines) + "\n"


def _fill(template: str, values: Mapping[str, str], who: str) -> str:
    def sub(match: re.Match[str]) -> str:
        key = match.group(1)
        if key not in values:
            raise RenderError(f"{who}: agent body template names unknown "
                              f"placeholder {{{{{key}}}}}")
        return values[key]
    return re.sub(r"\{\{(\w+)\}\}", sub, template)


def _digest(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


def _assemble(frontmatter: str, kind: str, ident: str, rest: str) -> str:
    """Frontmatter, then the checksum-bearing header, then the body.

    The header sits after the frontmatter because Claude Code only reads
    frontmatter that opens the file. The checksum covers every other byte and
    the header's own kind and id, so re-labelling a file is an edit too.
    """
    checksum = _digest(f"{kind}={ident}\n{frontmatter}{rest}")
    return (f"{frontmatter}<!-- AIDLC-MANAGED:native {kind}={ident} "
            f"checksum={checksum} -->\n{rest}")


def _lf(text: str) -> str:
    return text.replace("\r\n", "\n")


def ownership(text: str) -> tuple[str, str, str]:
    """(state, kind, id) of an existing file.

    state is "managed" (our header, checksum intact), "edited" (our header,
    checksum broken — a hand edit), or "foreign" (no header of ours).
    """
    text = _lf(text)
    match = _HEADER_RE.search(text)
    if match is None:
        return "foreign", "", ""
    kind, ident, recorded = match.groups()
    rest = text[:match.start()] + text[match.end():]
    state = "managed" if _digest(f"{kind}={ident}\n{rest}") == recorded else "edited"
    return state, kind, ident


# ---------------------------------------------------------------------------
# Rendering
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Artifact:
    rel: str            # posix path relative to the project root
    kind: str           # "agent" | "skill"
    ident: str          # spec id or pack id
    content: str


def render_agent(spec: AgentSpec, available: Mapping[str, Pack],
                 cfg: Mapping[str, Any], profile: Profile,
                 template: str) -> Artifact:
    """One subagent file (Harness LLD §2.4)."""
    tools = map_tools(spec)
    resolution = packs_mod.resolve_for(spec, dict(available))
    if not resolution.ok:
        raise RenderError(
            f"{spec.id}: packs do not resolve "
            f"(missing {list(resolution.missing)}, incompatible "
            f"{list(resolution.incompatible)}); `aidlc agents validate` says why")
    skills = [skill_name(p.id) for p in resolution.packs]
    model = resolve_model(spec, cfg)
    effort, effort_source = resolve_effort(spec, cfg)
    emit_effort = bool(effort) and profile.effort_honoured and "effort" in profile.fields

    summary = spec.summary.strip().rstrip(".") or spec.name
    description = (f"{summary}. Use for nodes requiring "
                   f"{', '.join(spec.capabilities)}.")
    pairs: list[tuple[str, Any]] = [
        ("name", agent_name(spec.id)),
        ("description", description),
        ("tools", ", ".join(tools)),
    ]
    if spec.role not in SPAWNING_ROLES:
        pairs.append(("disallowedTools", profile.agent_tool))
    pairs.append(("model", model))
    if emit_effort:
        pairs.append(("effort", effort))
    pairs.append(("maxTurns", max_turns(spec)))
    if skills:
        pairs.append(("skills", skills))
    frontmatter = _frontmatter(pairs, profile.fields, f"agent {spec.id}")

    if emit_effort:
        effort_note = f"Effort {effort} (from {effort_source}) is emitted."
    elif effort and not profile.effort_honoured:
        effort_note = (f"Effort {effort} (from {effort_source}) is withheld:\n"
                       "     the harness profile records subagent_frontmatter."
                       "effort_honoured\n     as unverified.")
    elif effort:
        effort_note = (f"Effort {effort} (from {effort_source}) is withheld:\n"
                       "     the harness profile's subagent_frontmatter.fields"
                       "\n     does not list it.")
    else:
        effort_note = "No effort is configured for this tier."
    note = (
        "<!-- Generated by `aidlc agents render --adapter claude-code --native`\n"
        f"     from {spec.id} {spec.version} ({spec.layer or 'unknown'} layer). "
        "Edits are overwritten:\n"
        "     change the spec and re-render instead.\n"
        f"     Resolved: tier {spec.tier} -> model {model}.\n"
        f"     {effort_note} -->\n\n")
    body = _fill(template, {
        "name": spec.name,
        "summary": spec.summary.strip() or spec.name,
        "role": spec.role,
        "capabilities": ", ".join(spec.capabilities),
        "tools": ", ".join(tools),
        "write_scope": (", ".join(f"`{g}`" for g in spec.permissions.write_scope)
                        or "none (read-only)"),
        "skills": ", ".join(f"`{s}`" for s in skills) or "none",
    }, f"agent {spec.id}")
    rest = note + body.rstrip("\n") + "\n"
    return Artifact(f"{AGENTS_DIR}/{agent_name(spec.id)}.md", "agent", spec.id,
                    _assemble(frontmatter, "agent", spec.id, rest))


def render_skill(pack: Pack) -> Artifact:
    """One pack as a skill: its summary is the description, content the body."""
    name = skill_name(pack.id)
    description = pack.summary.strip() or f"AIDLC {pack.id} guidance."
    if len(description) > SKILL_DESCRIPTION_LIMIT:
        raise RenderError(
            f"pack {pack.id}: summary is {len(description)} characters; a skill "
            f"description may be at most {SKILL_DESCRIPTION_LIMIT}. Shorten the "
            "pack summary.")
    frontmatter = _frontmatter([("name", name), ("description", description)],
                               SKILL_FIELDS, f"pack {pack.id}")
    note = (
        "<!-- Generated by `aidlc agents render --adapter claude-code --native`\n"
        f"     from pack {pack.id} {pack.version} ({pack.layer or 'unknown'} layer). "
        "Edits are overwritten:\n"
        "     change the pack and re-render instead. -->\n\n")
    content = _lf(pack.content).strip("\n")
    rest = note + (content + "\n" if content else "")
    return Artifact(f"{SKILLS_DIR}/{name}/{SKILL_FILE}", "skill", pack.id,
                    _assemble(frontmatter, "skill", pack.id, rest))


def render_artifacts(root: Path, registry: Mapping[str, AgentSpec], *,
                     available: Mapping[str, Pack] | None = None,
                     cfg: Mapping[str, Any] | None = None,
                     profile: Profile | None = None,
                     template: str | None = None) -> list[Artifact]:
    """Every subagent and skill file, in path order. Writes nothing."""
    if available is None:
        try:
            available = packs_mod.load_packs(root)
        except packs_mod.PackError as exc:
            raise RenderError(f"packs: {exc}") from exc
    cfg = _load_config(root) if cfg is None else cfg
    profile = load_profile(root) if profile is None else profile
    template = load_template(root) if template is None else template
    out = [render_agent(spec, available, cfg, profile, template)
           for spec in registry.values()]
    out.extend(render_skill(pack) for pack in available.values())
    return sorted(out, key=lambda a: a.rel)


# ---------------------------------------------------------------------------
# Planning and applying
# ---------------------------------------------------------------------------


@dataclass
class NativeReport:
    results: list[RenderResult] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)

    @property
    def conflicts(self) -> list[RenderResult]:
        return [r for r in self.results if r.action == "conflict"]

    @property
    def drifted(self) -> list[RenderResult]:
        return [r for r in self.results if r.changed]


@dataclass(frozen=True)
class _Step:
    result: RenderResult
    write: str | None = None        # content to write
    remove: bool = False
    backup: str | None = None       # hand-edited content to preserve first


def _existing(root: Path) -> list[str]:
    """Every `aidlc-` file this renderer could own, as posix relative paths."""
    found: list[str] = []
    agents = root / AGENTS_DIR
    if agents.is_dir():
        found.extend(f"{AGENTS_DIR}/{p.name}" for p in agents.iterdir()
                     if p.name.startswith(PREFIX) and p.suffix == ".md"
                     and (p.is_file() or p.is_symlink()))
    skills = root / SKILLS_DIR
    if skills.is_dir():
        found.extend(f"{SKILLS_DIR}/{d.name}/{SKILL_FILE}" for d in skills.iterdir()
                     if d.name.startswith(PREFIX) and (d / SKILL_FILE).exists())
    return sorted(found)


def _escapes(root: Path, rel: str) -> bool:
    """Whether writing `rel` would land outside the project (a symlink)."""
    path = root / rel
    if path.is_symlink():
        return True
    try:
        path.resolve().relative_to(root.resolve())
    except ValueError:
        return True
    return False


def _plan_file(root: Path, rel: str, artifact: Artifact | None,
               takeover: bool) -> _Step | None:
    path = root / rel
    if _escapes(root, rel):
        return _Step(RenderResult(rel, "conflict",
                                  "is a symlink or resolves outside the project; "
                                  "refusing to follow it"))
    if artifact is None:                                   # stale candidate
        before = _lf(path.read_text(encoding="utf-8"))
        state, _kind, ident = ownership(before)
        if state == "foreign":
            return None                                    # not ours: untouched
        if state == "edited" and not takeover:
            return _Step(RenderResult(
                rel, "conflict",
                f"stale ({ident} is no longer declared) but edited by hand; "
                "re-run with --takeover to back it up and remove it", before, before))
        return _Step(RenderResult(rel, "removed", f"{ident} is no longer declared",
                                  before, ""),
                     remove=True, backup=before if state == "edited" else None)

    if not path.exists():
        return _Step(RenderResult(rel, "created", "", "", artifact.content),
                     write=artifact.content)
    before = _lf(path.read_text(encoding="utf-8"))
    if before == artifact.content:
        return _Step(RenderResult(rel, "unchanged", "already current", before, before))
    state, _kind, _ident = ownership(before)
    if state == "managed":
        return _Step(RenderResult(rel, "updated", "regenerated", before,
                                  artifact.content), write=artifact.content)
    if not takeover:
        why = ("edited by hand" if state == "edited"
               else "not generated by aidlc (no managed header)")
        return _Step(RenderResult(
            rel, "conflict",
            f"{why}; regenerating would discard it. Re-run with --takeover "
            "(the current content is backed up to aidlc/.render-backup/ "
            "first), or move the edit into the spec or pack.", before, before))
    return _Step(RenderResult(rel, "updated", "took over; previous content backed up",
                              before, artifact.content),
                 write=artifact.content, backup=before)


def _write(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    atomic_write_text(path, content, newline="")


def render_native(root: Path, registry: Mapping[str, AgentSpec], *,
                  apply: bool = False, takeover: bool = False,
                  settings_path: Path | None = None) -> NativeReport:
    """Plan (and with `apply`, perform) the whole claude-code engine render.

    Covers the `CLAUDE.md` managed region, every subagent and skill, stale
    `aidlc-` files, and the managed hooks in `.claude/settings.json`. All or
    nothing: when any file is a conflict, nothing is written.
    """
    artifacts = render_artifacts(root, registry)
    expected = {a.rel: a for a in artifacts}
    report = NativeReport()
    steps: list[_Step] = []

    region = rendering.render_file(root, HARNESS, dict(registry), apply=False)
    if region.action == "conflict" and takeover:
        region = RenderResult(region.path, "updated",
                              "took over the hand-edited managed region; "
                              "previous content backed up", region.before, "")
    report.results.append(region)

    for rel in sorted(set(expected) | set(_existing(root))):
        step = _plan_file(root, rel, expected.get(rel), takeover)
        if step is not None:
            steps.append(step)
            report.results.append(step.result)

    settings = settings_path or cs.default_settings_path(root)
    settings_rel = _rel(root, settings)
    try:
        hooks = cs.render_file(settings, write=False)
        report.results.append(RenderResult(
            settings_rel,
            ("created" if not settings.exists() else "updated") if hooks.changed
            else "unchanged",
            "AIDLC policy/ledger hooks (Harness LLD §2.8.5)"))
    except cs.SettingsError as exc:
        report.results.append(RenderResult(settings_rel, "conflict", str(exc)))

    claude_md = root / rendering.ADAPTER_FILES[HARNESS]
    size = (len(_lf(region.after).encode("utf-8")) if region.after
            else (claude_md.stat().st_size if claude_md.exists() else 0))
    if size > CLAUDE_MD_WARN_BYTES:
        report.warnings.append(
            f"{rendering.ADAPTER_FILES[HARNESS]} is {size} bytes (> "
            f"{CLAUDE_MD_WARN_BYTES}). Every subagent inherits it — the "
            "rendered agents deliberately do not opt out with `omitClaudeMd`, "
            "though Claude Code supports it — so each spawn pays for it. Move "
            "detail into packs, which load only where a spec asks for them.")

    if not apply or report.conflicts:
        return report

    rendering.render_file(root, HARNESS, dict(registry), apply=True, takeover=takeover)
    for step in steps:
        rel = step.result.path
        if step.backup is not None:
            rendering._backup(root, rel, step.backup)
        if step.write is not None:
            _write(root / rel, step.write)
        elif step.remove:
            path = root / rel
            path.unlink()
            if rel.startswith(SKILLS_DIR + "/"):
                # Only when nothing else is in it: a file the user added
                # beside a generated SKILL.md is theirs.
                with contextlib.suppress(OSError):
                    path.parent.rmdir()
    cs.render_file(settings, write=True)
    return report


def _rel(root: Path, path: Path) -> str:
    try:
        return path.resolve().relative_to(root.resolve()).as_posix()
    except ValueError:
        return str(path)


__all__ = [
    "CLAUDE_MD_WARN_BYTES", "DEFAULT_MAX_TURNS", "SKILL_DESCRIPTION_LIMIT",
    "SKILL_FIELDS", "TOOL_MAP", "Artifact", "NativeReport", "Profile",
    "agent_name", "load_profile", "load_template", "map_tools", "max_turns",
    "ownership", "render_agent", "render_artifacts", "render_native",
    "render_skill", "resolve_effort", "resolve_model", "skill_name",
]
