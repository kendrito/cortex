"""AIDLC config loader.

Reads aidlc/aidlc.config.toml and exposes:

  - load(root: Path) -> dict   Raw parsed TOML
  - resolved(root: Path) -> dict   With every "auto" expanded to its profile literal
  - validate(cfg: dict) -> list[str]   Schema problems (empty list = valid)

Stdlib only. Python 3.11+ for tomllib.
"""

from __future__ import annotations

import os
import re
import tomllib
from copy import deepcopy
from pathlib import Path

from aidlc.cli.profiles import (
    CONFIG_PATH_TO_PROFILE_KEY,
    PROFILES,
    ProfileName,
)

CONFIG_RELATIVE_PATH = "aidlc/aidlc.config.toml"

# `[prompt_log] index` (Task 117): where a logged prompt's index row goes.
# "session" (the default, first) keeps it in the local sessions/ index;
# "history" appends it to the versioned history.md, one row per prompt.
PROMPT_LOG_INDEX_MODES: tuple[str, ...] = ("session", "history")


# ---------------------------------------------------------------------------
# Path resolution
# ---------------------------------------------------------------------------


def project_root(override: str | None = None) -> Path:
    """Resolve the project root.

    Order: --root flag > $CLAUDE_PROJECT_DIR > cwd.
    """
    if override:
        return Path(override).resolve()
    env = os.environ.get("CLAUDE_PROJECT_DIR")
    if env:
        return Path(env).resolve()
    return Path.cwd().resolve()


def config_path(root: Path) -> Path:
    return root / CONFIG_RELATIVE_PATH


# ---------------------------------------------------------------------------
# Loading
# ---------------------------------------------------------------------------


class ConfigError(Exception):
    """Raised when the config file is missing or malformed."""


def load(root: Path | None = None) -> dict:
    """Parse aidlc/aidlc.config.toml and return the raw dict.

    Raises ConfigError if the file is missing or unparseable.
    """
    r = root or project_root()
    p = config_path(r)
    if not p.exists():
        raise ConfigError(
            f"config not found at {p}. Run `python aidlc/cli init` to scaffold."
        )
    try:
        with p.open("rb") as f:
            return tomllib.load(f)
    except tomllib.TOMLDecodeError as exc:
        raise ConfigError(f"failed to parse {p}: {exc}") from exc


def resolved(root: Path | None = None) -> dict:
    """Return the config with every "auto" expanded to its profile literal
    AND every entry in [[overrides]] applied on top.

    The returned dict is a deep copy of the raw config — mutating it does
    not affect the file or other callers.
    """
    raw = load(root)
    profile = _validate_profile(raw)
    out = deepcopy(raw)
    for path in CONFIG_PATH_TO_PROFILE_KEY:
        section, key = path.split(".", 1)
        section_dict = out.get(section)
        if not isinstance(section_dict, dict):
            continue
        current = section_dict.get(key)
        if current == "auto":
            section_dict[key] = PROFILES[profile][CONFIG_PATH_TO_PROFILE_KEY[path]]  # type: ignore[literal-required]
    apply_overrides(out)
    return out


# Sections where overrides are accepted. Other paths (e.g. paths.source) are
# rejected to keep overrides scoped to the well-known knobs that profile
# defaults cover. If the user wants to deviate elsewhere, they edit the value
# directly — no override required, no audit trail expected.
_OVERRIDE_ALLOWED_SECTIONS = frozenset({
    "gates", "artifacts", "components", "swarming", "hooks",
})


def apply_overrides(cfg: dict) -> None:
    """Apply every [[overrides]] entry to `cfg` in place.

    Each override is a table with at least `path` and `to`. Optional
    `from` acts as a safety check — when present, the override is only
    applied if the current value matches `from`; otherwise it's left
    alone (so a stale override doesn't silently re-flip a hand-edited
    value back). The `reason`, `approver`, and `date` fields are
    audit-trail only and not consumed here.

    Override paths are restricted to the sections in
    `_OVERRIDE_ALLOWED_SECTIONS` to prevent overrides from rewriting
    structural config (paths, identifiers, project metadata). Malformed
    or out-of-scope overrides are skipped silently here — `validate()`
    is responsible for surfacing problems with overrides as schema
    findings.
    """
    for ov in cfg.get("overrides", []) or []:
        if not isinstance(ov, dict):
            continue
        path = ov.get("path")
        to = ov.get("to")
        if not isinstance(path, str) or to is None:
            continue
        if "." not in path:
            continue
        section, key = path.split(".", 1)
        if section not in _OVERRIDE_ALLOWED_SECTIONS:
            continue
        section_dict = cfg.get(section)
        if not isinstance(section_dict, dict):
            continue
        # Optional `from` guard: only apply if current value matches.
        expected = ov.get("from")
        if expected is not None and section_dict.get(key) != expected:
            continue
        section_dict[key] = to


# ---------------------------------------------------------------------------
# Validation
# ---------------------------------------------------------------------------


def _validate_profile(cfg: dict) -> ProfileName:
    p = cfg.get("profile")
    if p not in PROFILES:
        raise ConfigError(
            f"unknown profile {p!r}; expected one of {list(PROFILES.keys())}"
        )
    return p


def validate(cfg: dict) -> list[str]:
    """Return a list of schema problems. Empty list = valid.

    Checks:
      - profile is one of the registered profiles
      - schema_version is supported (currently 1)
      - required sections are present
      - regex-bearing values parse as regexes
      - paths don't contain absolute paths or .. traversal
      - components.list is non-empty when numbering resolves to csci

    Does NOT check whether referenced files exist on disk — that's a
    separate concern (the verifiers handle it).
    """
    problems: list[str] = []

    sv = cfg.get("schema_version")
    if sv != 1:
        problems.append(f"schema_version must be 1; got {sv!r}")

    kit_version = cfg.get("kit_version")
    if kit_version is None:
        # Don't hard-fail; older configs predate this field. Surface in
        # doctor output instead.
        pass
    elif not isinstance(kit_version, str) or not kit_version.strip():
        problems.append(f"kit_version must be a non-empty string; got {kit_version!r}")

    try:
        profile = _validate_profile(cfg)
    except ConfigError as exc:
        problems.append(str(exc))
        return problems

    # Required sections
    for section in ("project", "paths", "identifiers", "gates", "artifacts",
                    "components", "prompt_log", "swarming", "hooks"):
        if section not in cfg:
            problems.append(f"missing required section [{section}]")

    # Design-approval precondition (Task 111)
    dp = (cfg.get("review") or {}).get("design_precondition")
    if dp is not None and dp not in ("auto", "off", "status", "record"):
        problems.append(f"review.design_precondition must be auto, off, status, or record; "
                        f"got {dp!r}")
    dpf = (cfg.get("review") or {}).get("design_precondition_from_task")
    if dpf is not None and not (isinstance(dpf, int) and dpf >= 0):
        problems.append("review.design_precondition_from_task must be a non-negative "
                        f"integer; got {dpf!r}")

    # Attestation (Task 112)
    ra = (cfg.get("review") or {}).get("require_attested")
    if ra is not None and not (isinstance(ra, bool) or ra == "auto"):
        problems.append(f"review.require_attested must be true, false, or auto; got {ra!r}")

    # Coverage from test results (Task 118)
    rr = (cfg.get("validation") or {}).get("require_results")
    if rr is not None and not (isinstance(rr, bool) or rr == "auto"):
        problems.append(f"validation.require_results must be true, false, or auto; got {rr!r}")

    # Prompt-log index (Task 117)
    pli = (cfg.get("prompt_log") or {}).get("index")
    if pli is not None and pli not in PROMPT_LOG_INDEX_MODES:
        problems.append(f"prompt_log.index must be session or history; got {pli!r}")

    # Audit adoption date (Task 108)
    since = (cfg.get("audit") or {}).get("since")
    if since is not None and not (isinstance(since, str)
                                  and re.fullmatch(r"\d{4}-\d{2}-\d{2}", since)):
        problems.append(f"audit.since must be a YYYY-MM-DD date; got {since!r}")

    # Project metadata
    proj = cfg.get("project", {})
    if not proj.get("name"):
        problems.append("project.name is empty")
    if proj.get("type") not in ("greenfield", "brownfield"):
        problems.append(
            f"project.type must be 'greenfield' or 'brownfield'; "
            f"got {proj.get('type')!r}"
        )

    # Path safety
    for k, v in (cfg.get("paths") or {}).items():
        values = v if isinstance(v, list) else [v]
        for item in values:
            if not isinstance(item, str):
                problems.append(f"paths.{k}: expected string, got {type(item).__name__}")
                continue
            if item.startswith("/") or item.startswith("\\") or ":" in item[:3]:
                problems.append(f"paths.{k}: must be repo-relative, got {item!r}")
            if ".." in item.split("/"):
                problems.append(f"paths.{k}: '..' traversal not allowed: {item!r}")

    # Regex sanity (after auto-resolution)
    for cfg_path in ("identifiers.req_id_format", "identifiers.test_id_format",
                     "identifiers.task_id_format"):
        section, key = cfg_path.split(".", 1)
        val = (cfg.get(section) or {}).get(key)
        if val == "auto":
            val = PROFILES[profile][CONFIG_PATH_TO_PROFILE_KEY[cfg_path]]  # type: ignore[literal-required]
        if not isinstance(val, str):
            problems.append(f"{cfg_path}: must be a string regex")
            continue
        try:
            re.compile(val)
        except re.error as exc:
            problems.append(f"{cfg_path}: invalid regex {val!r} ({exc})")

    # Gate values
    for k, v in (cfg.get("gates") or {}).items():
        if v not in ("auto", "off", "soft", "hard"):
            problems.append(f"gates.{k}: must be auto/off/soft/hard, got {v!r}")

    # Artifact values
    for k, v in (cfg.get("artifacts") or {}).items():
        if v not in ("auto", "off", "optional", "required"):
            problems.append(f"artifacts.{k}: must be auto/off/optional/required, got {v!r}")

    # Components — when numbering resolves to csci, list should be populated
    components = cfg.get("components", {})
    numbering = components.get("numbering", "auto")
    if numbering == "auto":
        numbering = PROFILES[profile]["components_numbering"]
    if numbering == "csci":
        clist = components.get("list", [])
        if not clist:
            problems.append(
                "components.numbering resolves to 'csci' but components.list is "
                "empty. Run `python aidlc/cli retrofit` to scan the repo, "
                "or populate the list manually."
            )

    # Overrides — each entry must be well-formed AND target an allowed section
    for i, ov in enumerate(cfg.get("overrides", []) or []):
        if not isinstance(ov, dict):
            problems.append(f"overrides[{i}]: must be a table")
            continue
        for required in ("path", "to", "reason"):
            if not ov.get(required):
                problems.append(f"overrides[{i}]: missing '{required}'")
        path = ov.get("path")
        if isinstance(path, str) and path:
            if "." not in path:
                problems.append(
                    f"overrides[{i}]: path {path!r} must be 'section.key'"
                )
            else:
                section = path.split(".", 1)[0]
                if section not in _OVERRIDE_ALLOWED_SECTIONS:
                    problems.append(
                        f"overrides[{i}]: path {path!r} targets section "
                        f"{section!r}; overrides are restricted to "
                        f"{sorted(_OVERRIDE_ALLOWED_SECTIONS)}"
                    )

    problems.extend(validate_team(cfg))

    return problems


# ---------------------------------------------------------------------------
# Team configuration — execution engine, model tiers, effort (Task 73)
# ---------------------------------------------------------------------------
#
# Specs name a *capability tier*, never a model. Config maps each tier to a
# model alias per harness, so a project changes cost and quality in one place
# and no vendor model ID is written into an AgentSpec or into code. The
# defaults below are harness aliases, not pinned model IDs; a project may pin
# a full ID in its own config.
#
# Design: docs/design/lld/DES-AIDLC-V2-HARNESS-LLD.md §2.1-§2.2

ENGINES: tuple[str, ...] = ("aidlc", "claude-code")
DEFAULT_ENGINE = "aidlc"

# Engines the schema knows but that cannot run yet, and the task that lands
# each. Refused at validation rather than accepted and ignored: a config that
# names an engine while runs execute on another is a config that lies about
# where agents run. Empty since Task 76 made `claude-code` runnable (`aidlc
# run start --engine claude-code` + the saved Workflow scripts).
PENDING_ENGINES: dict[str, str] = {}

TIERS: tuple[str, ...] = ("fast", "balanced", "deep")

# The portable effort set. Claude Code 2.1.92 accepts exactly these (Task 72
# probe); `xhigh` is not a level anywhere, so it is not portable.
EFFORT_LEVELS: tuple[str, ...] = ("low", "medium", "high", "max")

# Defaults when a project's config predates the tier sections.
DEFAULT_TIER_MODELS: dict[str, dict[str, str]] = {
    "claude-code": {"fast": "haiku", "balanced": "sonnet", "deep": "opus"},
    # Task 101, from the Codex CLI's own model catalogue (codex-cli
    # 0.158.0-alpha.2.1): luna "fast and affordable", sol the "workhorse",
    # astra "frontier intelligence". Each takes low/medium/high/max effort.
    "codex": {"fast": "gpt-6-luna", "balanced": "gpt-6-sol",
              "deep": "gpt-6-astra"},
}
DEFAULT_TIER_EFFORT: dict[str, dict[str, str]] = {
    "claude-code": {"fast": "low", "balanced": "medium", "deep": "high"},
    "codex": {"fast": "low", "balanced": "medium", "deep": "high"},
}

# Which harness's tier map resolves models for each engine. The `aidlc`
# engine's model-backed executor is headless Claude (Harness LLD §2.7), so
# both engines resolve against the claude-code map today.
ENGINE_HARNESS: dict[str, str] = {"aidlc": "claude-code", "claude-code": "claude-code"}

# `[review] runner` -> the harness whose tier map resolves the reviewer.
RUNNER_HARNESS: dict[str, str] = {"claude": "claude-code"}

DEFAULT_REVIEW_TIER = "deep"


# The executor `aidlc run start` uses without `--dry-run` (Task 77).
# Spending model tokens is an explicit opt-in: only `claude-headless`
# selects headless Claude. `auto` (the default) selects nothing on its own —
# a run without `--dry-run` is refused, naming this setting — and never
# falls back to the fake, which would report success for work nobody did.
EXECUTORS: tuple[str, ...] = ("auto", "claude-headless", "codex-headless")
DEFAULT_EXECUTOR = "auto"

# The harness whose tier and effort maps resolve each model executor's
# models (Task 101). `codex-headless` runs on the `aidlc` engine but asks
# Codex for its models.
EXECUTOR_HARNESS: dict[str, str] = {"claude-headless": "claude-code",
                                    "codex-headless": "codex"}

# `[orchestration.codex] full_access` (ADR-007 decision 7): the AgentSpec
# ids whose Codex nodes run without the OS sandbox, or "*" for all.
FULL_ACCESS_ALL = "*"


def codex_full_access(cfg: dict) -> tuple[str, ...]:
    """The agents opted into Codex full access; () when none (the default).

    Read from whatever config `cfg` is: the runner takes it from the
    committed config at run start (ADR-007 decision 7), never from a
    working-tree edit made during the run.
    """
    section = (cfg.get("orchestration") or {}).get("codex") or {}
    value = section.get("full_access", []) if isinstance(section, dict) else []
    if not isinstance(value, list):
        return ()
    return tuple(str(v) for v in value if isinstance(v, str) and v.strip())


def full_access_granted(cfg: dict, agent_id: str) -> bool:
    """Whether `agent_id`'s Codex nodes run with full access."""
    granted = codex_full_access(cfg)
    return FULL_ACCESS_ALL in granted or agent_id in granted


def orchestration_executor(cfg: dict) -> str:
    """The configured executor (`[orchestration] executor`)."""
    return str((cfg.get("orchestration") or {}).get("executor")
               or DEFAULT_EXECUTOR)


def notify_command(cfg: dict) -> list[str]:
    """`[orchestration].notify_command`: the argv run when a run waits or
    ends (Task 113, ADR-008 decision 6); [] when unset. Never a shell string."""
    raw = (cfg.get("orchestration") or {}).get("notify_command")
    if isinstance(raw, list) and raw and all(isinstance(a, str) and a for a in raw):
        return list(raw)
    return []


def orchestration_engine(cfg: dict) -> str:
    """The configured execution engine (`[orchestration] engine`)."""
    return str((cfg.get("orchestration") or {}).get("engine") or DEFAULT_ENGINE)


def engine_problem(cfg: dict) -> str | None:
    """Why the configured engine cannot be used, or None when it can."""
    engine = orchestration_engine(cfg)
    if engine not in ENGINES:
        return (f"orchestration.engine must be one of {list(ENGINES)}; "
                f"got {engine!r}")
    if engine in PENDING_ENGINES:
        return (f"orchestration.engine = {engine!r} is refused until "
                f"{PENDING_ENGINES[engine]} lands (the {engine} engine cannot "
                f"execute runs yet). Use {DEFAULT_ENGINE!r} until then.")
    return None


def engine_harness(cfg: dict) -> str:
    """The harness whose tier and effort maps apply to the configured engine."""
    engine = orchestration_engine(cfg)
    return ENGINE_HARNESS.get(engine, engine)


def _harness_table(cfg: dict, section: str, harness: str) -> dict:
    table = ((cfg.get("orchestration") or {}).get(section) or {}).get(harness)
    return table if isinstance(table, dict) else {}


def tier_models(cfg: dict, harness: str) -> dict[str, str]:
    """tier -> model for `harness`: shipped defaults, overlaid by config."""
    out = dict(DEFAULT_TIER_MODELS.get(harness, {}))
    out.update({str(k): str(v) for k, v in _harness_table(cfg, "tiers", harness).items()})
    return out


def tier_efforts(cfg: dict, harness: str) -> dict[str, str]:
    """tier -> default effort for `harness`: shipped defaults, overlaid by config."""
    out = dict(DEFAULT_TIER_EFFORT.get(harness, {}))
    out.update({str(k): str(v) for k, v in _harness_table(cfg, "effort", harness).items()})
    return out


def resolve_tier_model(cfg: dict, tier: str, harness: str) -> str | None:
    """The model a tier maps to on `harness`, or None when nothing maps it."""
    return tier_models(cfg, harness).get(tier)


def reviewer_model(cfg: dict) -> str:
    """The model `aidlc review run` asks for, resolved through the tier map.

    A legacy `[review] reviewer_model` still wins, so a project that pinned
    one keeps its reviewer; `reviewer_model_deprecation` says so. With no
    mapping for the runner's harness the tier name itself is returned — the
    record then says which tier reviewed rather than naming a model nobody
    asked for.
    """
    review = cfg.get("review") or {}
    legacy = str(review.get("reviewer_model") or "").strip()
    if legacy:
        return legacy
    tier = str(review.get("model_tier") or DEFAULT_REVIEW_TIER)
    runner = str(review.get("runner") or "claude")
    # Only a runner that passes the resolved model maps a tier: the codex
    # runner passes none, so naming the codex tier map's model would record
    # a model nobody asked for (Task 101 added that map for the executor).
    harness = RUNNER_HARNESS.get(runner)
    if harness is None:
        return tier
    return resolve_tier_model(cfg, tier, harness) or tier


def reviewer_model_deprecation(cfg: dict) -> str | None:
    """A note when the config still pins `[review] reviewer_model`."""
    legacy = str((cfg.get("review") or {}).get("reviewer_model") or "").strip()
    if not legacy:
        return None
    return (f"[review] reviewer_model = {legacy!r} is deprecated; it still wins, "
            "but set [review] model_tier (fast|balanced|deep) and map the tier "
            "in [orchestration.tiers.<harness>] instead")


def validate_team(cfg: dict) -> list[str]:
    """Schema problems in the engine, tier, effort, and reviewer-tier settings."""
    problems: list[str] = []
    orch = cfg.get("orchestration") or {}
    if not isinstance(orch, dict):
        return ["[orchestration] must be a table"]

    if "engine" in orch:
        problem = engine_problem(cfg)
        if problem:
            problems.append(problem)
    if "executor" in orch and orch["executor"] not in EXECUTORS:
        problems.append(f"orchestration.executor must be one of "
                        f"{list(EXECUTORS)}; got {orch['executor']!r}")
    notify = orch.get("notify_command")
    if notify is not None and not (isinstance(notify, list) and notify and all(
            isinstance(a, str) and a for a in notify)):
        problems.append("orchestration.notify_command must be a non-empty list of "
                        "strings, an argv run without a shell (e.g. [\"notify-send\", "
                        f"\"aidlc\"]); got {notify!r}")
    codex = orch.get("codex")
    if codex is not None:
        if not isinstance(codex, dict):
            problems.append("[orchestration.codex] must be a table")
        else:
            for key in sorted(set(codex) - {"full_access"}):
                problems.append(f"orchestration.codex: unknown key {key!r}; "
                                "expected full_access")
            grant = codex.get("full_access", [])
            if not isinstance(grant, list) or not all(
                    isinstance(v, str) and v.strip() for v in grant):
                problems.append("orchestration.codex.full_access must be a list "
                                'of AgentSpec ids, or ["*"] for every agent')
            elif FULL_ACCESS_ALL in grant and len(grant) > 1:
                problems.append('orchestration.codex.full_access: "*" already '
                                "grants every agent; list it alone")

    for section, allowed_values in (("tiers", None), ("effort", EFFORT_LEVELS)):
        table = orch.get(section)
        if table is None:
            continue
        if not isinstance(table, dict):
            problems.append(f"orchestration.{section} must be a table of harnesses")
            continue
        for harness, mapping in table.items():
            where = f"orchestration.{section}.{harness}"
            if not isinstance(mapping, dict):
                problems.append(f"{where} must be a table of tier = value")
                continue
            for tier, value in mapping.items():
                if tier not in TIERS:
                    problems.append(f"{where}: unknown tier {tier!r}; "
                                    f"expected one of {list(TIERS)}")
                if not isinstance(value, str) or not value.strip():
                    problems.append(f"{where}.{tier} must be a non-empty string")
                elif allowed_values is not None and value not in allowed_values:
                    problems.append(f"{where}.{tier}: unknown effort {value!r}; "
                                    f"expected one of {list(allowed_values)}")

    review = cfg.get("review") or {}
    if isinstance(review, dict) and "model_tier" in review \
            and review["model_tier"] not in TIERS:
        problems.append(f"review.model_tier: unknown tier {review['model_tier']!r}; "
                        f"expected one of {list(TIERS)}")
    return problems


# ---------------------------------------------------------------------------
# Formatting-preserving config edits (init --mode, upgrade)
# ---------------------------------------------------------------------------
#
# The config is a commented, hand-edited file. Rewriting it through a TOML
# serializer would drop every comment a project wrote, so edits here are
# textual and scoped to one table, and every edit is re-parsed and checked
# to have changed only what it meant to.

_HEADER_RE = re.compile(r"^\s*\[\[?\s*([^\]]+?)\s*\]\]?\s*(?:#.*)?$")


def _table_span(lines: list[str], table: str) -> tuple[int, int] | None:
    """(header index, end index) of `[table]`, or None when absent."""
    start = None
    for i, line in enumerate(lines):
        m = _HEADER_RE.match(line)
        if not m:
            continue
        if start is not None:
            return start, i
        if m.group(1) == table and not line.lstrip().startswith("[["):
            start = i
    return (start, len(lines)) if start is not None else None


def set_table_value(text: str, table: str, key: str, literal: str) -> str:
    """Set `key = literal` inside `[table]`, keeping everything else as written.

    Replaces the key's value (keeping a trailing comment) when present,
    inserts it after the header when not, and appends the table when the
    file has none.
    """
    lines = text.splitlines(keepends=True)
    newline = "\r\n" if text.endswith("\r\n") else "\n"
    span = _table_span(lines, table)
    if span is None:
        sep = "" if not text or text.endswith(("\n", "\r\n")) else newline
        return f"{text}{sep}{newline}[{table}]{newline}{key} = {literal}{newline}"
    start, end = span
    key_re = re.compile(rf"^(\s*{re.escape(key)}\s*=\s*)([^#\r\n]*?)(\s*#[^\r\n]*)?(\r?\n)?$")
    for i in range(start + 1, end):
        m = key_re.match(lines[i])
        if m:
            lines[i] = (f"{m.group(1)}{literal}{m.group(3) or ''}"
                        f"{m.group(4) or ''}")
            return "".join(lines)
    lines.insert(start + 1, f"{key} = {literal}{newline}")
    return "".join(lines)


def _has(data: dict, dotted: str) -> bool:
    node: object = data
    for part in dotted.split("."):
        if not isinstance(node, dict) or part not in node:
            return False
        node = node[part]
    return True


# What `aidlc upgrade` adds to a config that predates Task 73. Values are the
# shipped defaults; nothing here ever replaces a value a project already has.
_TEAM_ADDITIONS: tuple[tuple[str, str, str, str], ...] = (
    # (dotted path that must exist, table, key, TOML literal)
    ("orchestration.engine", "orchestration", "engine", '"aidlc"'),
    ("review.model_tier", "review", "model_tier", '"deep"'),
)

# (dotted path that must exist, whole table appended when it does not)
_TEAM_TABLES: tuple[tuple[str, str], ...] = (
    ("orchestration.tiers.claude-code",
     "# Capability tier -> model alias for the claude-code harness (Task 73).\n"
     "# Specs name a tier, never a model; a full model ID may be pinned here.\n"
     "[orchestration.tiers.claude-code]\n"
     'fast     = "haiku"\n'
     'balanced = "sonnet"\n'
     'deep     = "opus"\n'),
    ("orchestration.effort.claude-code",
     "# Default reasoning effort per tier (low | medium | high | max). A spec's\n"
     "# own `effort` wins.\n"
     "[orchestration.effort.claude-code]\n"
     'fast     = "low"\n'
     'balanced = "medium"\n'
     'deep     = "high"\n'),
    ("orchestration.tiers.codex",
     "# Capability tier -> model for the codex harness (Task 101), used by\n"
     "# executor = \"codex-headless\". A full model slug may be pinned here.\n"
     "[orchestration.tiers.codex]\n"
     'fast     = "gpt-6-luna"\n'
     'balanced = "gpt-6-sol"\n'
     'deep     = "gpt-6-astra"\n'),
    ("orchestration.effort.codex",
     "# Default reasoning effort per tier for codex (low | medium | high | max).\n"
     "[orchestration.effort.codex]\n"
     'fast     = "low"\n'
     'balanced = "medium"\n'
     'deep     = "high"\n'),
)


def add_missing_team_settings(text: str) -> tuple[str, list[str]]:
    """Add the Task 73 team settings a config lacks. Returns (text, added).

    Only absent keys and tables are added. The result is re-parsed and every
    value the input had must be unchanged, or ConfigError is raised and the
    caller writes nothing — an upgrade that rewrites a project's choice is
    worse than one that adds nothing.
    """
    try:
        before = tomllib.loads(text)
    except tomllib.TOMLDecodeError as exc:
        raise ConfigError(f"config does not parse: {exc}") from exc

    added: list[str] = []
    out = text
    for dotted, table, key, literal in _TEAM_ADDITIONS:
        if _has(before, dotted):
            continue
        out = set_table_value(out, table, key, literal)
        added.append(dotted)
    newline = "\r\n" if text.endswith("\r\n") else "\n"
    for dotted, block in _TEAM_TABLES:
        if _has(before, dotted):
            continue
        sep = "" if out.endswith(("\n", "\r\n")) else newline
        out = f"{out}{sep}{newline}{block.replace(chr(10), newline)}"
        added.append(f"[{dotted}]")

    try:
        after = tomllib.loads(out)
    except tomllib.TOMLDecodeError as exc:
        raise ConfigError(f"adding team settings would break the config: {exc}") from exc
    if not _preserves(before, after):
        raise ConfigError("adding team settings would change an existing value; "
                          "nothing was written")
    return out, added


def _preserves(before: object, after: object) -> bool:
    """Every value in `before` is present and equal in `after`."""
    if isinstance(before, dict):
        return isinstance(after, dict) and all(
            k in after and _preserves(v, after[k]) for k, v in before.items())
    return before == after


# ---------------------------------------------------------------------------
# Convenience accessors
# ---------------------------------------------------------------------------


def gate_state(cfg: dict, gate: str) -> str:
    """Return the resolved state of a gate (off/soft/hard).

    `cfg` may be raw or resolved — this function handles both.
    """
    raw = (cfg.get("gates") or {}).get(gate, "auto")
    if raw != "auto":
        return raw
    profile = _validate_profile(cfg)
    return PROFILES[profile][f"gate_{gate}"]  # type: ignore[literal-required]


def artifact_state(cfg: dict, artifact: str) -> str:
    raw = (cfg.get("artifacts") or {}).get(artifact, "auto")
    if raw != "auto":
        return raw
    profile = _validate_profile(cfg)
    return PROFILES[profile][f"artifact_{artifact}"]  # type: ignore[literal-required]


def swarming_paths(cfg: dict, root: Path) -> tuple[Path, Path]:
    """Resolve (handoff_dir, team_file) as absolute paths under `root`.

    Reads `[swarming].handoff_dir` / `[swarming].team_file`, falling back
    to the documented defaults. This is the single consumer of those
    knobs — verifiers and the manifest command call here instead of
    hardcoding `aidlc/agent-handoffs`.
    """
    sw = cfg.get("swarming") or {}
    handoff = sw.get("handoff_dir") or "aidlc/agent-handoffs/"
    team = sw.get("team_file") or "aidlc/team.json"
    hp = Path(handoff)
    tp = Path(team)
    hp = hp if hp.is_absolute() else root / hp
    tp = tp if tp.is_absolute() else root / tp
    return hp, tp


def hooks_python(cfg: dict) -> str:
    """The interpreter command rendered hooks run (`[hooks].python`, Task 109).

    A command (`python`, `python3`, `py -3.12`), not an absolute path: the
    rendered settings are committed and shared. `aidlc doctor` runs it.
    """
    value = (cfg.get("hooks") or {}).get("python")
    return value.strip() if isinstance(value, str) and value.strip() else "python"


def reviews_dir(cfg: dict, root: Path) -> Path:
    """Absolute path to the review-record store (`[paths].reviews`)."""
    rd = (cfg.get("paths") or {}).get("reviews") or "aidlc/reviews/"
    p = Path(rd)
    return p if p.is_absolute() else root / p


def review_human_gates(cfg: dict) -> list[str]:
    """Resolved list of gates that require a human review record."""
    raw = (cfg.get("review") or {}).get("human_required_gates", "auto")
    if raw != "auto" and raw is not None:
        return list(raw)
    profile = _validate_profile(cfg)
    return list(PROFILES[profile]["review_human_required_gates"])


def design_precondition(cfg: dict) -> str:
    """`[review].design_precondition`: off | status | record (Task 111)."""
    raw = (cfg.get("review") or {}).get("design_precondition", "auto")
    if raw in ("off", "status", "record"):
        return str(raw)
    profile = _validate_profile(cfg)
    return str(PROFILES[profile]["review_design_precondition"])


def require_attested(cfg: dict) -> bool:
    """`[review].require_attested` (Task 112): an unattested record
    (`attested: false`, a typed identity) does not count toward a
    human-required gate. `auto`: off on minimal and standard, on otherwise."""
    raw = (cfg.get("review") or {}).get("require_attested", "auto")
    if isinstance(raw, bool):
        return raw
    profile = _validate_profile(cfg)
    return bool(PROFILES[profile]["review_require_attested"])


def require_results(cfg: dict) -> bool:
    """`[validation].require_results` (Task 118): without test results, G-VAL
    reports coverage as static — an error when this holds, a warning
    otherwise. `auto`: off on minimal and standard, on otherwise."""
    raw = (cfg.get("validation") or {}).get("require_results", "auto")
    if isinstance(raw, bool):
        return raw
    profile = _validate_profile(cfg)
    return bool(PROFILES[profile]["validation_require_results"])


def results_spec(cfg: dict) -> str | list[str] | None:
    """`[paths].test_results` (Task 118): the JUnit XML G-VAL reads when
    `aidlc check` is given no `--results` — a path or glob, or a list."""
    value = (cfg.get("paths") or {}).get("test_results")
    if isinstance(value, str):
        return value.strip() or None
    if isinstance(value, list):
        return [v for v in value if isinstance(v, str) and v.strip()] or None
    return None


def design_precondition_from_task(cfg: dict) -> int:
    """The first task id the design precondition applies to (0: every task).

    A project that adopts the precondition mid-history names its first task
    here, so tasks started before the rule existed are not judged by it.
    """
    raw = (cfg.get("review") or {}).get("design_precondition_from_task", 0)
    return raw if isinstance(raw, int) and raw >= 0 else 0


def regex_for(cfg: dict, identifier: str) -> str:
    """Return the regex pattern for an identifier (req_id, test_id, task_id)."""
    raw = (cfg.get("identifiers") or {}).get(f"{identifier}_format", "auto")
    if raw != "auto":
        return raw
    profile = _validate_profile(cfg)
    if identifier == "req_id":
        return PROFILES[profile]["req_id_format"]
    if identifier == "test_id":
        return PROFILES[profile]["test_id_format"]
    if identifier == "task_id":
        return r"task-\d+-[a-z0-9-]+"  # not profile-dependent
    raise ValueError(f"unknown identifier: {identifier}")
