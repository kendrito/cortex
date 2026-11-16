"""Harness profiles — load, validate, and compare (Tasks 72, 99).

`aidlc/adapters/claude-code/harness-profile.toml` records every Claude Code
behaviour the `claude-code` engine depends on, the harness version it was
verified against, and which probe established each fact
(`tests/conformance/claude_code/probes/`). A fact the probes could not settle
is recorded as the string ``"unverified"`` with a note saying why — never
assumed.

`aidlc/adapters/codex/harness-profile.toml` does the same for the Codex CLI
(Task 99), which the Codex executor will run on. Each harness is a
`HarnessSpec`: its schema, its binary, and how loud a version mismatch is.
The module-level names (`SCHEMA`, `validate_profile`, `check_installed`,
...) are the Claude spec's, as they were before Codex had a profile.

The schema is closed: an unknown top-level key, an unknown key inside a
section, a fact without a provenance entry, or an unverified fact without a
note is a validation error. A profile that silently grew a key nobody probed
would be exactly the assumption this file exists to prevent.

`doctor` uses `check_installed()` to compare the locally installed harness
with `verified_with`. A mismatch names the re-verify command — the facts may
still hold, but nobody has checked. It is a warning when the project runs on
that harness (`[orchestration] engine = "claude-code"`; for Codex, `executor
= "codex-headless"`) and info otherwise (`mismatch_level`, Task 73). An
absent binary is not a finding at all, because a project that never selects
the harness does not need one.
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import tomllib
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from typing import Any, Literal

UNVERIFIED = "unverified"
PROFILE_REL = Path("aidlc") / "adapters" / "claude-code" / "harness-profile.toml"
BIN_ENV = "AIDLC_CLAUDE_BIN"


# section -> key -> expected type of a verified value. Every fact may instead
# be the string "unverified".
SCHEMA: dict[str, dict[str, type]] = {
    "subagent_frontmatter": {
        "fields": list,
        "effort_honoured": bool,
        "omit_claude_md_supported": bool,
        "unknown_fields_rejected": bool,
    },
    "workflow": {
        "available_headless": bool,
        "agent_options": list,
        "filesystem_access": bool,
        "saved_workflow_dir": str,
        # Task 76.0 (interactive probe), re-probed headless by Tasks 90 and
        # 93: when the runtime reads its agent registry (ENUMS), whether a
        # workflow saved mid-session is found by name, and whether a CRLF
        # script is refused.
        "agent_registry": str,
        "saved_workflows_mid_session": bool,
        "crlf_scripts_refused": bool,
        # Task 90 (headless probe): whose model a Workflow agent runs when
        # agent() names an agentType and no model — the compiler relies on
        # the rendered subagent file for tiering.
        "agent_type_model_precedence": str,
        # Task 86 (live claude-code run): where a Workflow-spawned agent's
        # transcript is, and how the harness frames the prompt in it — the
        # hook binds the agent from these (harness_policy pins them).
        "agent_transcript_layout": str,
        "request_banner": str,
        "task_banner": str,
        "task_indent": str,
        # Task 93 (headless probe): the worktree an `isolation: 'worktree'`
        # agent runs in — where it is, what it branches from, when it exists
        # relative to the agent's hook events, and what the harness does
        # with it afterwards. Integration on the claude-code engine rests
        # on these.
        "worktree_path": str,
        "worktree_branch": str,
        "worktree_base": str,
        "worktree_live_at_subagent_start": bool,
        "worktree_live_at_subagent_stop": bool,
        "worktree_commits_changes": bool,
        "worktree_unchanged_removed": bool,
        "worktree_changed_kept": bool,
        "worktree_reset_tolerated": bool,
        # Task 129 (probe_workflow_resume_session): whether a session other
        # than the launching one can resume a Workflow run with
        # resumeFromRunId, and where its journal lives — how `aidlc run
        # resume` chooses between the journal and a relaunch from the ledger.
        "resume_from_other_session": bool,
        "journal_scope": str,
    },
    "hooks": {
        "events": list,
        "fires_inside_subagents": bool,
        "fires_for_workflow_agents": bool,
        "subagent_prompt_in_payload": bool,
        "agent_tool_name": str,
        "parent_pre_tool_use_has_prompt": bool,
        "agent_tool_response_has_agent_id": bool,
        # Task 87: 2.1.286 launches Agent-tool subagents in the background by
        # default, so the parent's PostToolUse(Agent) marks the launch.
        "agent_tool_post_tool_use_at_launch": bool,
        "subagent_transcript_readable_at_start": bool,
        "subagent_transcript_readable_at_first_tool": bool,
        "subagent_stop_fires_on_max_turns": bool,
        # Task 89: the main session's Stop `background_tasks` — what the
        # hook's unobserved-end sweep reads for a background agent's end.
        "stop_lists_running_background_agents": bool,
        "stop_omits_ended_background_agents": bool,
        "subagent_start_fields": list,
        "subagent_stop_fields": list,
        "subagent_tool_event_fields": list,
        # Task 114 (probe_session_hooks): whether what a session hook prints
        # reaches the model's context — `aidlc resume --brief` is injected
        # at SessionStart and at compaction through exactly this.
        "session_start_stdout_in_context": bool,
        "pre_compact_stdout_in_context": bool,
        "compact_session_start_stdout_in_context": bool,
    },
    "headless": {
        "flags": list,
        "flags_not_in_help": list,
        "effort_levels": list,
        "json_envelope": list,
        "structured_output_key": str,
        "result_carries_structured_output": bool,
        "agent_alias_in_disallowed_tools": bool,
        "stream_task_started_links_prompt": bool,
        # Task 77: the headless executor's enforcement depends on these.
        "structured_output_fires_pre_tool_use": bool,
        "settings_hooks_fire_on_main_thread": bool,
        "hooks_inherit_session_env": bool,
        "strict_mcp_config_excludes_account_mcp": bool,
    },
}

# String facts with a closed set of verified values (Task 90). A value
# outside the set is a schema error, not a silent fallthrough.
ENUMS: dict[str, tuple[str, ...]] = {
    # When the Workflow runtime's agent registry sees an agent file saved
    # mid-session: not in that turn but from the next ("turn_start_snapshot"),
    # only in a new session ("session_start_snapshot"), or at once
    # ("read_on_use").
    "workflow.agent_registry": ("turn_start_snapshot", "session_start_snapshot",
                                "read_on_use"),
    # Whose model agent({agentType}) with no `model` runs.
    "workflow.agent_type_model_precedence": ("agent_file", "session_default"),
    # What a Workflow worktree branches from (Task 93).
    "workflow.worktree_base": ("session_head",),
    # Which sessions hold a Workflow run's journal (Task 129): only the one
    # that launched it ("session"), or every session of the project.
    "workflow.journal_scope": ("session", "project"),
}

HEADER_KEYS = ("schema_version", "harness", "verified_with", "verified_on")
TOP_LEVEL_KEYS = frozenset((*HEADER_KEYS, *SCHEMA, "provenance", "notes"))

# Facts that are probed but live at the top level.
TOP_LEVEL_FACTS = ("verified_with",)


# ---------------------------------------------------------------------------
# The Codex CLI (Task 99)
# ---------------------------------------------------------------------------

# Windows and Linux sandbox facts share these keys; probe_sandbox_<os> owns them.
_SANDBOX_FACTS: dict[str, type] = {
    "write_inside_allowed": bool,
    "write_outside_refused": bool,
    "read_outside_allowed": bool,
    "codex_home_readable": bool,
    "network_refused": bool,
    "git_commit_in_worktree": bool,
}

CODEX_SCHEMA: dict[str, dict[str, type]] = {
    "exec": {
        "flags": list,
        "sandbox_modes": list,
        "subcommands": list,
        "usage_error_exit_code": int,
        "missing_schema_exit_code": int,
        "event_types": list,
        "thread_id_event": str,
        "usage_fields": list,
        "reports_cost": bool,
        "structured_output_in_final_message": bool,
        "last_message_file_matches": bool,
        "resume_continues_thread": bool,
        "ephemeral_resumable": bool,
        "turn_failure_exit_code": int,
        "turn_failure_event_types": list,
    },
    "hooks": {
        "config_override_fires": bool,
        "events_fired": list,
        "shell_tool_name": str,
        "patch_tool_name": str,
        "patch_input_key": str,
        "pre_tool_use_fields": list,
        "post_tool_use_has_response": bool,
        "permission_mode": str,
        "json_deny_blocks": bool,
        "deny_visible_in_events": bool,
        "exit_2_blocks": bool,
        "exit_2_blocks_with_explicit_exit": bool,
        "crash_fails_open": bool,
        "malformed_output_fails_open": bool,
        "timeout_fails_open": bool,
        "fire_without_trust_bypass": bool,
        "fires_for_spawn_agent": bool,
        "spawn_agent_tool_name": str,
        "spawn_agent_task_readable": bool,
        "fires_inside_subagents": bool,
        # Task 103 (probe_enforcement).
        "one_item_per_executed_call": bool,
        "post_tool_use_id_matches": bool,
        "project_hooks_run_with_bypass": bool,
        "session_id_is_thread_id": bool,
    },
    "sandbox_windows": {
        **_SANDBOX_FACTS,
        "unseeded_home_writes": bool,
        "writable_root_acl_granted": bool,
        # Task 103 (probe_enforcement).
        "runs_dir_read_refused": bool,
        "deny_rules_read_refused": bool,
        "traverse_only_parent_usable": bool,
    },
    "sandbox_linux": dict(_SANDBOX_FACTS),
    "isolation": {
        "temp_home_refuses_helper_aliases": bool,
        "copied_login_works": bool,
        "writes_trust_entry": bool,
        "ignore_user_config_prevents_trust_entry": bool,
        "env_inherited_by_default": bool,
        "core_env_policy_drops_unlisted": bool,
        "agents_md_loaded": bool,
        "project_doc_off_suppresses_agents_md": bool,
        "account_apps_fetched_by_default": bool,
        "locked_features_skip_account_apps": bool,
        "web_tool_offered_by_default": bool,
        "locked_features_remove_web_tool": bool,
        "subagent_tools_removable": bool,
        "api_key_login": bool,
        "copied_login_leaves_operator_login": bool,
    },
    "cancel": {
        "tree_kill_stops_command": bool,
        "tree_kill_leaves_no_survivors": bool,
    },
}


@dataclass(frozen=True)
class HarnessSpec:
    """One harness's profile: where it lives, what it may say, how it is checked."""

    name: str
    profile_rel: Path
    bin_env: str
    binary: str
    schema: dict[str, dict[str, type]]
    enums: dict[str, tuple[str, ...]]
    version_re: re.Pattern[str]
    version_command: str
    reverify_hint: str

    @property
    def top_level_keys(self) -> frozenset[str]:
        return frozenset((*HEADER_KEYS, *self.schema, "provenance", "notes"))


class ProfileError(Exception):
    """The profile file is missing or is not valid TOML."""


def fact_keys(spec: HarnessSpec | None = None) -> list[str]:
    """Every probed fact, as `section.key` (plus top-level probed facts)."""
    spec = spec or CLAUDE
    keys = list(TOP_LEVEL_FACTS)
    for section, entries in spec.schema.items():
        keys.extend(f"{section}.{k}" for k in entries)
    return keys


def profile_path(root: Path | None = None, spec: HarnessSpec | None = None) -> Path:
    """The project's copy when it has one, otherwise the kit's own."""
    rel = (spec or CLAUDE).profile_rel
    if root is not None:
        candidate = root / rel
        if candidate.exists():
            return candidate
    return Path(__file__).resolve().parents[1] / rel.relative_to("aidlc")


def load_profile(path: Path) -> dict[str, Any]:
    try:
        return tomllib.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError as exc:
        raise ProfileError(f"{path} not found") from exc
    except tomllib.TOMLDecodeError as exc:
        raise ProfileError(f"{path}: {exc}") from exc


def get_fact(profile: Mapping[str, Any], key: str) -> Any:
    if "." not in key:
        return profile.get(key)
    section, name = key.split(".", 1)
    return (profile.get(section) or {}).get(name)


def validate_profile(profile: Mapping[str, Any],
                     harness: HarnessSpec | None = None) -> list[str]:
    """Return every schema problem; an empty list means the profile is valid."""
    harness = harness or CLAUDE
    problems: list[str] = []
    for key in sorted(set(profile) - harness.top_level_keys):
        problems.append(f"unknown top-level key {key!r}")
    for key in (*HEADER_KEYS, *harness.schema, "provenance", "notes"):
        if key not in profile:
            problems.append(f"missing required key {key!r}")

    if profile.get("schema_version") != 1:
        problems.append(f"schema_version must be 1, got {profile.get('schema_version')!r}")
    if profile.get("harness") != harness.name:
        problems.append(f"harness must be {harness.name!r}, got {profile.get('harness')!r}")
    if not isinstance(profile.get("verified_with"), str) or \
            harness_version(str(profile.get("verified_with")), harness) is None:
        problems.append(f"verified_with must be a `{harness.version_command}` string "
                        "with an x.y.z version")
    try:
        date.fromisoformat(str(profile.get("verified_on")))
    except ValueError:
        problems.append(f"verified_on must be an ISO date, got {profile.get('verified_on')!r}")

    for section, spec in harness.schema.items():
        table = profile.get(section)
        if table is None:
            continue
        if not isinstance(table, dict):
            problems.append(f"[{section}] must be a table")
            continue
        for key in sorted(set(table) - set(spec)):
            problems.append(f"unknown key {key!r} in [{section}]")
        for key, expected in spec.items():
            if key not in table:
                problems.append(f"missing fact {section}.{key}")
                continue
            value = table[key]
            if value == UNVERIFIED:
                continue
            # A boolean is an int to Python; an int fact never accepts one.
            if not isinstance(value, expected) or \
                    (expected is int and isinstance(value, bool)):
                problems.append(f"{section}.{key} must be {_type_name(expected)} "
                                f"or {UNVERIFIED!r}, got {type(value).__name__}")
            elif isinstance(value, list) and not all(isinstance(v, str) for v in value):
                problems.append(f"{section}.{key} must be a list of strings")
            elif f"{section}.{key}" in harness.enums and \
                    value not in harness.enums[f"{section}.{key}"]:
                problems.append(f"{section}.{key} must be one of "
                                f"{list(harness.enums[f'{section}.{key}'])} or "
                                f"{UNVERIFIED!r}, got {value!r}")

    provenance = profile.get("provenance") or {}
    notes = profile.get("notes") or {}
    known = set(fact_keys(harness))
    for key in sorted(known - set(provenance)):
        problems.append(f"fact {key} has no [provenance] entry naming its probe")
    for key in sorted(set(provenance) - known):
        problems.append(f"[provenance] names unknown fact {key!r}")
    for key, probe in provenance.items():
        if not isinstance(probe, str) or not probe.startswith("probe_"):
            problems.append(f"[provenance] {key} must name a probe_* module, got {probe!r}")
    for key in sorted(set(notes) - known):
        problems.append(f"[notes] names unknown fact {key!r}")
    for key in sorted(known):
        if get_fact(profile, key) == UNVERIFIED and not notes.get(key):
            problems.append(f"fact {key} is unverified but has no [notes] entry saying why")
    return problems


def _type_name(expected: type) -> str:
    return {list: "a list", bool: "a boolean", str: "a string",
            int: "an integer"}.get(expected, expected.__name__)


# ---------------------------------------------------------------------------
# Installed-harness comparison
# ---------------------------------------------------------------------------

_VERSION_RE = re.compile(r"\b(\d+\.\d+\.\d+)\b")
# Codex ships pre-releases (`codex-cli 0.158.0-alpha.2.1`); the suffix is
# part of the version — two alphas of one x.y.z may behave differently.
_CODEX_VERSION_RE = re.compile(r"\b(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)")


def harness_version(text: str, harness: HarnessSpec | None = None) -> str | None:
    """Extract the version from `claude --version` (or the harness's) output."""
    match = (harness.version_re if harness else _VERSION_RE).search(text or "")
    return match.group(1) if match else None


def find_binary(harness: HarnessSpec, env: Mapping[str, str] | None = None,
                which: Callable[[str], str | None] = shutil.which) -> str | None:
    """The binary the harness's engine or executor would run: its `*_BIN`
    override, else PATH.

    Deliberately no install-location guessing: doctor reports on what the
    engine will actually invoke. (The Codex desktop app's CLI sits in a
    hashed directory off PATH; `AIDLC_CODEX_BIN` names it.)
    """
    env = os.environ if env is None else env
    override = env.get(harness.bin_env)
    if override:
        return override if (Path(override).exists() or which(override)) else None
    return which(harness.binary)


def find_claude_binary(env: Mapping[str, str] | None = None,
                       which: Callable[[str], str | None] = shutil.which) -> str | None:
    """The binary the `claude-code` engine would run: `$AIDLC_CLAUDE_BIN`, else PATH."""
    return find_binary(CLAUDE, env, which)


def find_codex_binary(env: Mapping[str, str] | None = None,
                      which: Callable[[str], str | None] = shutil.which) -> str | None:
    """The binary a Codex executor would run: `$AIDLC_CODEX_BIN`, else PATH."""
    return find_binary(CODEX, env, which)


def read_installed_version(binary: str, timeout: int = 20) -> str | None:
    try:
        proc = subprocess.run([binary, "--version"], capture_output=True, text=True,
                              encoding="utf-8", errors="replace", timeout=timeout,
                              stdin=subprocess.DEVNULL)
    except (OSError, subprocess.TimeoutExpired):
        return None
    if proc.returncode != 0:
        return None
    return proc.stdout.strip() or None


def mismatch_level(engine: str) -> Literal["info", "warn"]:
    """Severity of a harness-version mismatch for the configured engine.

    A warning only when `[orchestration] engine = "claude-code"`: that project
    runs on the facts the profile records, so an unverified harness is a real
    risk. For every other engine the harness is not on the execution path,
    and an auto-updated `claude` must not fail `doctor --strict`.
    """
    return "warn" if engine == "claude-code" else "info"


def codex_mismatch_level(executor: str) -> Literal["info", "warn"]:
    """The same rule for Codex: a warning only when the project runs its
    nodes on Codex (`[orchestration] executor = "codex-headless"`, Task 101)."""
    return "warn" if executor == "codex-headless" else "info"


REVERIFY_HINT = ("Re-verify before relying on the claude-code engine: "
                 "AIDLC_LIVE_HARNESS=1 python -m pytest tests/conformance/claude_code -v "
                 "(add AIDLC_HARNESS_RECORD=1 to refresh the recordings), then update "
                 "aidlc/adapters/claude-code/harness-profile.toml")

CODEX_REVERIFY_HINT = ("Re-verify before relying on the Codex executor: "
                       "AIDLC_LIVE_HARNESS=1 python -m pytest tests/conformance/codex -v "
                       "(add AIDLC_HARNESS_RECORD=1 to refresh the recordings), then update "
                       "aidlc/adapters/codex/harness-profile.toml")


@dataclass(frozen=True)
class HarnessCheck:
    level: Literal["pass", "info", "warn", "fail"]
    message: str


def check_installed(profile: Mapping[str, Any], binary: str | None,
                    version_reader: Callable[[str], str | None] | None = None,
                    *, engine: str = "aidlc", harness: HarnessSpec | None = None,
                    level: Literal["info", "warn"] | None = None) -> HarnessCheck:
    """Compare the installed harness with the profile's `verified_with`.

    `engine` is the configured `[orchestration] engine`; it sets how loud a
    Claude mismatch is (`mismatch_level`). Another harness passes its own
    `level` (`codex_mismatch_level`).
    """
    harness = harness or CLAUDE
    level = level or mismatch_level(engine)
    label = harness.binary
    pinned = str(profile.get("verified_with", ""))
    pinned_v = harness_version(pinned, harness)
    if binary is None:
        user = "claude-code engine" if harness is CLAUDE else f"{harness.name} executor"
        return HarnessCheck("pass", f"{label} not found on PATH — {user} "
                                    f"unused here (profile verified with {pinned_v})")
    raw = (version_reader or read_installed_version)(binary)
    installed_v = harness_version(raw or "", harness)
    if installed_v is None:
        return HarnessCheck(level,
                            f"could not read `{harness.version_command}` from {binary}; "
                            f"profile verified with {pinned_v}. {harness.reverify_hint}")
    if installed_v != pinned_v:
        return HarnessCheck(level,
                            f"installed {label} {installed_v} differs from the verified "
                            f"harness {pinned_v}. {harness.reverify_hint}")
    return HarnessCheck("pass", f"installed {label} {installed_v} matches the verified harness")


CLAUDE = HarnessSpec(
    name="claude-code", profile_rel=PROFILE_REL, bin_env=BIN_ENV, binary="claude",
    schema=SCHEMA, enums=ENUMS, version_re=_VERSION_RE,
    version_command="claude --version", reverify_hint=REVERIFY_HINT)

CODEX = HarnessSpec(
    name="codex", profile_rel=Path("aidlc") / "adapters" / "codex" / "harness-profile.toml",
    bin_env="AIDLC_CODEX_BIN", binary="codex", schema=CODEX_SCHEMA, enums={},
    version_re=_CODEX_VERSION_RE, version_command="codex --version",
    reverify_hint=CODEX_REVERIFY_HINT)
