"""`aidlc init` — scaffold AIDLC into a project.

Two modes, distinguished by where the script is run from:

  Personalize mode (most common):
      The kit has already been copied into the target project. The user
      runs `python aidlc/cli init` from inside the target. We:
        1. Confirm aidlc/aidlc.config.toml exists with placeholder values.
        2. Prompt for project name, profile, type (or take from flags).
        3. Edit aidlc.config.toml in place (preserve formatting).
        4. Run resolve to expand auto values.
        5. Copy the selected agent adapter(s) (Claude Code / Codex / generic).
        6. Print next steps.

  Install mode (--target flag, or via the global --root flag):
      The kit lives somewhere else (e.g., a cloned aidlc-kit repo). The
      user runs `python /path/to/kit/aidlc/cli init --target /path`. We
      copy the drop-in pieces (aidlc/, agent adapter files) into the
      target, then enter personalize mode against the target.

      `--target` and the global `--root` describe the same destination
      for `init`. Pass either one. If both are passed and they disagree,
      `init` aborts with a usage error rather than guessing which path
      to honour.

Adapter selection is controlled by `--agent`, which may be passed
multiple times (e.g., `--agent claude-code --agent codex`). Default is
`claude-code`. Each selected adapter copies its files from
`aidlc/adapters/<name>/` to the target's expected location.

For greenfield projects, init is a one-shot. For brownfield, run
`aidlc retrofit` afterwards to seed RTM-waivers.md and component lists.
"""

from __future__ import annotations

import argparse
import re
import shutil
import sys
from pathlib import Path

from aidlc.cli import adoption
from aidlc.cli import config as cfg_mod
from aidlc.cli.commands import resolve as resolve_cmd
from aidlc.cli.fsutil import atomic_write_bytes, atomic_write_text
from aidlc.cli.log import _HISTORY_HEADER

# ---------------------------------------------------------------------------
# Locating the kit's own data
# ---------------------------------------------------------------------------


def _kit_root() -> Path | None:
    """Path to the kit root if this CLI is being run from a kit checkout.

    The CLI lives at <kit>/aidlc/cli/commands/init_cmd.py and the kit data
    lives at <kit>/aidlc/. Returns None if we can't find a recognizable
    kit layout.
    """
    here = Path(__file__).resolve()
    candidate = here.parents[3]  # commands/ -> cli/ -> aidlc/ -> kit
    if (candidate / "aidlc" / "aidlc.config.toml").exists() and \
       (candidate / "aidlc" / "templates").exists() and \
       (candidate / "aidlc" / "adapters").exists():
        return candidate
    return None


# ---------------------------------------------------------------------------
# Install mode: copy kit -> target
# ---------------------------------------------------------------------------


# The project's own work directories, scaffolded empty with a .gitkeep so
# the layout the verifiers expect survives a commit. Never claimed by the
# install manifest, so uninstall never removes the project's work.
_SCRUB_DIRS_KEEP_GITKEEP = [
    "aidlc/tasks",
    "aidlc/tasks/done",
    "aidlc/plans",
    "aidlc/plans/done",
    "aidlc/prompt/responses",
    "aidlc/prompt/sessions",
    "aidlc/agent-handoffs",
    "aidlc/reviews",
    # Orchestrated mode only: where a project keeps its own evaluation cases.
    "aidlc/evals/cases",
]

# The project's starting tracker and prompt index, written only when absent.
_SCRUB_FILES_RESET = {
    "aidlc/task-tracker.md": (
        "# Task Tracker\n\n"
        "> Single source of truth for what is in flight. Every active task "
        "and plan in `aidlc/tasks/` and `aidlc/plans/` SHALL be reflected "
        "here. When a task completes, flip its checkbox and move the file "
        "to `aidlc/tasks/done/`. When all tasks in a plan complete, move "
        "the plan to `aidlc/plans/done/` and collapse its section under "
        "`<details>`.\n\n"
        "## In Flight\n\n"
        "<!-- One section per active plan. Replace this block with real content. -->\n\n"
        "## Standalone Tasks\n\n"
        "<!-- Tasks that don't belong to a multi-task plan -->\n\n"
        "---\n\n"
        "## Completed\n\n"
        "> Completed tasks and plans archived in `tasks/done/` and `plans/done/`.\n\n"
        "<!-- Collapse completed plans under <details> blocks as they finish. -->\n"
    ),
    # One row per session, added only by `aidlc log rollup` (Task 117).
    "aidlc/prompt/history.md": _HISTORY_HEADER,
}


# Map of adapter name → list of (source_relative_to_kit, destination_relative_to_target).
ADAPTERS: dict[str, list[tuple[str, str]]] = {
    "claude-code": [
        ("aidlc/adapters/claude-code/CLAUDE.md", "CLAUDE.md"),
        ("aidlc/adapters/claude-code/settings.json.example",
         ".claude/settings.json.example"),
    ],
    "codex": [
        ("aidlc/adapters/codex/AGENTS.md", "AGENTS.md"),
        ("aidlc/adapters/codex/instructions.md",
         "aidlc/agent-instructions/codex.md"),
    ],
    "generic": [
        ("aidlc/adapters/generic/AI_AGENT.md", "AI_AGENT.md"),
    ],
}


def _install_kit_data(kit: Path, target: Path, force: bool,
                      mode: str = "governance") -> int:
    """Install exactly the files `adoption.plan()` lists for `mode` (Task 107).

    The preview (`--dry-run`), the install, and the manifest `uninstall`
    reads are one plan, so what the preview shows is what lands and what
    uninstall can remove. The project's own scaffold — config, tracker,
    prompt index, empty work directories — is written separately and never
    claimed, so uninstall never deletes a project's work.
    """
    target.mkdir(parents=True, exist_ok=True)
    if (target / "aidlc").exists() and not force:
        print(f"aidlc init: {target / 'aidlc'} already exists. To update an "
              "existing install without losing tasks/plans/config/history, use "
              "`aidlc upgrade` (non-destructive). `--force` replaces kit files "
              "that differ from this kit (backed up first).",
              file=sys.stderr)
        return 1
    try:
        plan = adoption.plan(kit, target, mode, overwrite_modified=force)
    except adoption.AdoptionError as exc:
        print(f"aidlc init: {exc}", file=sys.stderr)
        return 2
    adoption.apply(kit, target, plan)
    counts = plan.counts()
    print(f"  installed {counts.get('create', 0) + counts.get('overwrite', 0)} "
          f"kit file(s) for mode={mode}"
          + (f"; kept {counts['keep']} identical" if counts.get("keep") else "")
          + (f"; left {counts['skip']} locally modified" if counts.get("skip") else ""))
    _scaffold_project(target, mode, kit)
    return 0


def _scaffold_project(target: Path, mode: str = "governance",
                      kit: Path | None = None) -> None:
    """Create the project-owned files and directories, never overwriting.

    The work directories get a `.gitkeep` so the layout the verifiers expect
    survives a commit; the config is the consumer template (never the kit's
    own `maintainer` profile); the tracker and prompt index start empty.
    """
    for rel in _SCRUB_DIRS_KEEP_GITKEEP:
        if rel.startswith("aidlc/evals/") and mode != "orchestrated":
            continue  # evaluation cases belong to orchestrated mode
        d = target / rel
        d.mkdir(parents=True, exist_ok=True)
        keep = d / ".gitkeep"
        if not keep.exists():
            atomic_write_text(keep, "")
    for rel, body in _SCRUB_FILES_RESET.items():
        f = target / rel
        if not f.exists():
            atomic_write_text(f, body, encoding="utf-8")
    config = target / "aidlc" / "aidlc.config.toml"
    if not config.exists() and install_consumer_config(target):
        # The install date is when the audit gate's completion rules start
        # judging this project's tasks (ADR-008 decision 3, `[audit].since`).
        from datetime import date
        text = config.read_text(encoding="utf-8")
        text = text.replace('# since = "YYYY-MM-DD"', f'since = "{date.today().isoformat()}"', 1)
        atomic_write_text(config, text, encoding="utf-8")
    # A design is approved by a tech-lead (Task 112); the installer is the
    # first, so the check is never vacuous. Project-owned: never claimed.
    roster = target / "aidlc" / "team.json"
    if not roster.exists():
        atomic_write_text(roster, initial_roster(target), encoding="utf-8")
    # The prompt log's README documents a directory the project owns, so it
    # is scaffolded with it and never claimed (uninstall keeps prompt/).
    readme = target / "aidlc" / "prompt" / "README.md"
    source = kit / "aidlc" / "prompt" / "README.md" if kit else None
    if source is not None and source.is_file() and not readme.exists():
        atomic_write_bytes(readme, source.read_bytes())


def initial_roster(target: Path) -> str:
    """`aidlc/team.json` naming the installing git identity as tech-lead
    (Task 112), or an empty roster when git has none — which `review
    finalize` then reports rather than passing."""
    import json
    import subprocess

    try:
        email = subprocess.run(["git", "-C", str(target), "config", "user.email"],
                               capture_output=True, text=True, timeout=15,
                               check=False).stdout.strip()
    except (OSError, subprocess.TimeoutExpired):
        email = ""
    members = [{"email": email, "role": "tech-lead"}] if email else []
    return json.dumps({"members": members}, indent=2) + "\n"


def install_consumer_config(target: Path) -> bool:
    """Overwrite the installed config with the pristine consumer template.

    The kit's own `aidlc/aidlc.config.toml` runs the `maintainer` profile
    and points at the kit's source layout. Copying it verbatim into a host
    project would hand that project kit-development policy it never chose,
    so the template at `aidlc/templates/aidlc.config.toml` — the real
    consumer default — replaces it. Returns True when a copy happened.
    """
    tpl = target / "aidlc" / "templates" / "aidlc.config.toml"
    cfg = target / "aidlc" / "aidlc.config.toml"
    if not tpl.exists():
        return False
    atomic_write_text(cfg, tpl.read_text(encoding="utf-8"), encoding="utf-8")
    return True


def _install_adapters(kit: Path, target: Path, agents: list[str], force: bool,
                      written: list[str] | None = None) -> int:
    """Copy each selected adapter's files into the target.

    Idempotent: refuses to overwrite an existing root-level instruction
    file (CLAUDE.md / AGENTS.md / AI_AGENT.md) without --force, but quietly
    leaves an existing .claude/settings.json alone (so existing users
    don't lose their hooks).
    """
    for agent in agents:
        if agent not in ADAPTERS:
            print(f"aidlc init: unknown adapter {agent!r}; valid: "
                  f"{sorted(ADAPTERS)}", file=sys.stderr)
            return 1
        for rel_src, rel_dst in ADAPTERS[agent]:
            src = kit / rel_src
            dst = target / rel_dst
            if not src.exists():
                print(f"aidlc init: adapter file missing in kit: {rel_src}",
                      file=sys.stderr)
                return 1
            if dst.exists() and not force:
                print(f"  skipped (already present): {rel_dst}")
                continue
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)
            if written is not None:
                written.append(rel_dst)
            print(f"  installed {rel_dst}  [adapter: {agent}]")
    return 0


# ---------------------------------------------------------------------------
# Personalize mode: edit config in place
# ---------------------------------------------------------------------------


def _prompt(label: str, default: str | None, choices: list[str] | None,
            non_interactive: bool) -> str:
    """Prompt the user for a value; return the chosen value."""
    if non_interactive:
        if default is None:
            raise RuntimeError(f"{label}: no default in non-interactive mode")
        return default
    suffix_parts = []
    if choices:
        suffix_parts.append("/".join(choices))
    if default:
        suffix_parts.append(f"default: {default}")
    suffix = f" [{', '.join(suffix_parts)}]" if suffix_parts else ""
    while True:
        try:
            answer = input(f"{label}{suffix}: ").strip()
        except EOFError:
            answer = ""
        if not answer and default is not None:
            return default
        if choices and answer not in choices:
            print(f"  must be one of: {', '.join(choices)}")
            continue
        if answer:
            return answer


_LINE_PATTERNS = {
    "profile":     re.compile(r'^(profile\s*=\s*)"[^"]*"(.*)$', re.MULTILINE),
    "name":        re.compile(r'^(name\s*=\s*)"[^"]*"(.*)$', re.MULTILINE),
    "description": re.compile(r'^(description\s*=\s*)"[^"]*"(.*)$', re.MULTILINE),
    "type":        re.compile(r'^(type\s*=\s*)"[^"]*"(.*)$', re.MULTILINE),
}


def _replace_scalar(text: str, key: str, new_value: str) -> str:
    """Replace the value of a scalar key. Only edits the first match.

    For project.* keys (name/description/type), this matches inside the
    [project] section. We rely on the placeholder values being unique
    enough across the file that the first match is the right one.
    """
    pattern = _LINE_PATTERNS[key]
    return pattern.sub(rf'\1"{new_value}"\2', text, count=1)


def _personalize(target: Path, *, profile: str, name: str, description: str,
                 ptype: str) -> None:
    cfg = cfg_mod.config_path(target)
    text = cfg.read_text(encoding="utf-8")
    text = _replace_scalar(text, "profile", profile)
    text = _replace_scalar(text, "name", name)
    text = _replace_scalar(text, "description", description)
    text = _replace_scalar(text, "type", ptype)
    atomic_write_text(cfg, text, encoding="utf-8")


def _write_adoption_mode(target: Path, mode: str) -> None:
    """Record the adoption mode and the orchestration mode it implies.

    Both tables have a `mode` key, so the edit is scoped to its table; a
    first-match substitution would write the orchestration value into
    `[adoption]`.
    """
    spec = adoption.resolve_mode(mode)
    cfg = cfg_mod.config_path(target)
    text = cfg.read_text(encoding="utf-8")
    text = cfg_mod.set_table_value(text, "adoption", "mode", f'"{spec.name}"')
    text = cfg_mod.set_table_value(text, "orchestration", "mode",
                                   f'"{spec.orchestration}"')
    atomic_write_text(cfg, text, encoding="utf-8")


def _ensure_settings_json(target: Path) -> bool:
    """Copy .claude/settings.json.example to settings.json if not present.

    Only relevant when the claude-code adapter is installed. Returns True
    if a copy happened.
    """
    example = target / ".claude" / "settings.json.example"
    real = target / ".claude" / "settings.json"
    if real.exists() or not example.exists():
        return False
    real.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(example, real)
    return True


_PROMPT_LOG_GITIGNORE_LINE = "aidlc/prompt/responses/"
# The per-session prompt index is local whatever `versioned` is (Task 117):
# logging a prompt must never dirty the working tree (REQ-AIDLC-039).
_PROMPT_SESSIONS_GITIGNORE_LINE = "aidlc/prompt/sessions/"
_GITIGNORE_COMMENTS = {
    _PROMPT_LOG_GITIGNORE_LINE: "# AIDLC: keep prompt/response bodies local",
    _PROMPT_SESSIONS_GITIGNORE_LINE:
        "# AIDLC: the per-session prompt index stays local (`aidlc log rollup`)",
}


def gitignore_covers(text: str, line: str) -> bool:
    """True when `text` (a .gitignore) already has `line`, with or without
    its trailing or leading slash."""
    bare = line.strip("/")
    return any(s.strip() in (bare, bare + "/", "/" + bare, "/" + bare + "/")
               for s in text.splitlines())


def missing_prompt_log_gitignore(target: Path, versioned: bool) -> list[str]:
    """The prompt-log lines the project's .gitignore still lacks: sessions/
    always, responses/ when bodies are not versioned."""
    wanted = [_PROMPT_SESSIONS_GITIGNORE_LINE]
    if not versioned:
        wanted.append(_PROMPT_LOG_GITIGNORE_LINE)
    gi = target / ".gitignore"
    existing = gi.read_text(encoding="utf-8") if gi.exists() else ""
    return [line for line in wanted if not gitignore_covers(existing, line)]


def _ensure_prompt_log_gitignore(target: Path, versioned: bool) -> list[str]:
    """Add the prompt-log lines the project's .gitignore lacks — sessions/
    whatever `versioned` is, responses/ when it is false. Returns the lines
    added (empty when .gitignore already covered them). `init` and
    `upgrade` both call it.
    """
    missing = missing_prompt_log_gitignore(target, versioned)
    if not missing:
        return []
    block = "".join(f"{_GITIGNORE_COMMENTS[line]}\n{line}\n" for line in missing)
    gi = target / ".gitignore"
    if gi.exists():
        existing = gi.read_text(encoding="utf-8")
        suffix = "" if not existing or existing.endswith("\n") else "\n"
        with gi.open("a", encoding="utf-8") as f:
            f.write(f"{suffix}{block}")
        return missing
    atomic_write_text(gi, block, encoding="utf-8")
    return missing


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------


def _now() -> str:
    from datetime import UTC, datetime
    return datetime.now(UTC).isoformat(timespec="seconds")


def _preview(kit: Path, target: Path, mode: str) -> int:
    """Render the plan and write nothing.

    The preview and the install read the same `adoption.plan()`, so a preview
    that disagrees with what happens is not possible by construction.
    """
    capabilities = adoption.detect_capabilities(target) if target.exists() else ()
    try:
        plan = adoption.plan(kit, target, mode, capabilities=capabilities)
    except adoption.AdoptionError as exc:
        print(f"aidlc init: {exc}", file=sys.stderr)
        return 2
    print(plan.render())
    packs = adoption.packs_for_capabilities(kit, capabilities)
    if packs and mode in ("assisted", "orchestrated"):
        print(f"  packs matching those capabilities: {', '.join(packs)}")
    print()
    print("Dry run — nothing was written. Re-run without --dry-run to apply.")
    return 0


def _print_next_steps(target: Path, ptype: str, agents: list[str],
                      mode: str = "governance") -> None:
    print()
    print("AIDLC is installed. Recommended next steps:")
    print()
    print(f"  1. cd {target}")
    print("  2. Read aidlc/README.md and aidlc/process-flow.md.")
    print("  3. Open aidlc/task-tracker.md and start your first task.")
    next_step = 4
    if ptype == "brownfield":
        print(f"  {next_step}. Run `python aidlc/cli retrofit` to seed RTM-waivers")
        print("     and suggest a components list from your existing repo.")
        next_step += 1
    print(f"  {next_step}. Run `python aidlc/cli check` to confirm gates pass.")
    next_step += 1
    print(f"  {next_step}. Run `python aidlc/cli hooks install` to enforce the "
          "gates at commit/push time (optional but recommended).")
    print()
    spec = adoption.MODES[mode]  # type: ignore[index]
    print(f"Adoption mode: {mode} — {spec.summary}")
    print(f"  available: {', '.join(adoption.commands_for(mode))}")
    if spec.rank < len(adoption.MODE_ORDER) - 1:
        nxt = adoption.MODE_ORDER[spec.rank + 1]
        print(f"  when ready: `aidlc init --mode {nxt} --dry-run` previews "
              f"the next step.")
    print()
    print(f"Adapters installed: {', '.join(agents)}")
    if "claude-code" in agents:
        print("  - Claude Code: prompt logging is wired up via .claude/settings.json")
        print("    — every Claude prompt and response is saved under aidlc/prompt/.")
    if "codex" in agents:
        print("  - Codex: read AGENTS.md at session start; manifest format is in")
        print("    aidlc/agent-instructions/codex.md.")
    if "generic" in agents:
        print("  - Generic: read AI_AGENT.md at session start.")


def run(args: argparse.Namespace) -> int:
    # Decide install vs personalize
    target_arg = getattr(args, "target", None) if hasattr(args, "target") else None
    root_arg = getattr(args, "root", None)
    if target_arg and root_arg:
        target_resolved = Path(target_arg).resolve()
        root_resolved = Path(root_arg).resolve()
        if target_resolved != root_resolved:
            print(
                f"aidlc init: --target ({target_resolved}) and --root ({root_resolved}) "
                "disagree. Pass only one, or pass both with the same path.",
                file=sys.stderr,
            )
            return 2
    target = Path(target_arg).resolve() if target_arg else cfg_mod.project_root(root_arg)

    # Resolve adapter selection. argparse's append-action gives us None when
    # the flag was never passed; treat that as the default ['claude-code'].
    agents: list[str] = list(getattr(args, "agent", None) or ["claude-code"])
    # Dedupe while preserving order (so multi-pass --agent doesn't double-install).
    seen: set[str] = set()
    deduped: list[str] = []
    for a in agents:
        if a not in seen:
            seen.add(a)
            deduped.append(a)
    agents = deduped

    kit = _kit_root()

    # Adoption mode. Default is governance: the lightweight drop-in, and the
    # only mode that promises nothing executes anything. A stronger default
    # would install an orchestrator into a repository that asked for a
    # lifecycle.
    mode = getattr(args, "mode", None) or "governance"
    dry_run = bool(getattr(args, "dry_run", False))

    if dry_run:
        if kit is None:
            print("aidlc init: --dry-run needs a kit checkout to compare "
                  "against; run the kit's own CLI with --target.",
                  file=sys.stderr)
            return 1
        return _preview(kit, target, mode)

    # If this CLI is running from a kit and the target is missing the kit data,
    # we need to install first.
    needs_install = not (target / "aidlc" / "aidlc.config.toml").exists()
    if needs_install:
        if kit is None or kit == target:
            print("aidlc init: aidlc/aidlc.config.toml not found in target, and "
                  "this CLI is not running from a kit checkout. Copy the kit's "
                  "aidlc/ folder into the target manually, then re-run.",
                  file=sys.stderr)
            return 1
        print(f"aidlc init: installing kit into {target}")
        rc = _install_kit_data(kit, target, force=args.force, mode=mode)
        if rc != 0:
            return rc

    # Install adapter(s). When kit is None (e.g., the CLI was invoked from
    # inside the target after a manual copy), we still want to install
    # adapter files from the target's own aidlc/adapters/ tree — the kit
    # data and the target overlap.
    adapter_kit = kit if kit is not None else target
    adapter_files: list[str] = []
    if (adapter_kit / "aidlc" / "adapters").exists():
        print(f"aidlc init: installing adapter(s): {', '.join(agents)}")
        rc = _install_adapters(adapter_kit, target, agents, force=args.force,
                               written=adapter_files)
        if rc != 0:
            return rc

    # Personalize
    cfg = cfg_mod.config_path(target)
    if not cfg.exists():
        print(f"aidlc init: {cfg} not found after install", file=sys.stderr)
        return 1

    raw = cfg_mod.load(target)
    current_profile = raw.get("profile", "minimal")
    current_name = raw.get("project", {}).get("name", "my-project")
    current_desc = raw.get("project", {}).get("description", "")
    current_type = raw.get("project", {}).get("type", "greenfield")

    profile = args.profile or _prompt(
        "Profile", current_profile, ["minimal", "standard", "full"],
        args.non_interactive,
    )
    name = args.name or _prompt(
        "Project name", current_name, None, args.non_interactive,
    )
    description = current_desc or _prompt(
        "One-line description", current_desc or "TBD", None, args.non_interactive,
    )
    ptype = args.type or _prompt(
        "Project type", current_type, ["greenfield", "brownfield"],
        args.non_interactive,
    )

    _personalize(target, profile=profile, name=name, description=description, ptype=ptype)
    print(f"aidlc init: wrote profile={profile}, name={name!r}, type={ptype} to {cfg}")

    # An explicit --mode is written into the config, not only the manifest:
    # the manifest says what was installed, the config is what `run start`
    # reads. Without --mode the config's own values stand, so re-running
    # init on an orchestrated project never quietly downgrades it.
    if getattr(args, "mode", None):
        _write_adoption_mode(target, mode)
        print(f"aidlc init: wrote adoption.mode={mode}, orchestration.mode="
              f"{adoption.resolve_mode(mode).orchestration} to {cfg}")

    # Run resolve to expand auto values
    resolve_args = argparse.Namespace(root=str(target), check=False)
    rc = resolve_cmd.run(resolve_args)
    if rc != 0:
        print("aidlc init: resolve step failed; config personalization "
              "is in place but auto values are still literal 'auto'.",
              file=sys.stderr)
        return rc

    if "claude-code" in agents and _ensure_settings_json(target):
        adapter_files.append(".claude/settings.json")
        print("aidlc init: copied .claude/settings.json.example -> "
              ".claude/settings.json")

    # Copy the CI gate workflow when the target already uses GitHub Actions.
    gh_wf = target / ".github" / "workflows"
    ci_src = target / "aidlc" / "templates" / "ci" / "github-actions-aidlc.yml"
    ci_dst = gh_wf / "aidlc.yml"
    if gh_wf.exists() and ci_src.exists() and not ci_dst.exists():
        try:
            atomic_write_text(ci_dst, ci_src.read_text(encoding="utf-8"), encoding="utf-8")
            print("aidlc init: copied CI gate workflow -> .github/workflows/aidlc.yml")
        except OSError:
            pass

    # Reload config to read the resolved [prompt_log].versioned value.
    try:
        resolved_cfg = cfg_mod.resolved(target)
        versioned = bool((resolved_cfg.get("prompt_log") or {}).get("versioned", False))
    except cfg_mod.ConfigError:
        versioned = False
    added = _ensure_prompt_log_gitignore(target, versioned)
    if added:
        print(f"aidlc init: added {', '.join(added)} to .gitignore "
              "(the prompt log's local files)")

    # Record what was installed so `aidlc uninstall` can tell its files from
    # the project's. Built from the same plan the preview renders.
    if kit is not None:
        try:
            installed = adoption.plan(kit, target, mode)
            previous = adoption.load_manifest(target)
            external = dict(previous.external) if previous else {}
            external.update({rel: adoption.digest(target / rel)
                             for rel in adapter_files if (target / rel).is_file()})
            adoption.save_manifest(target, adoption.Manifest(
                mode=mode,
                kit_version=adoption.kit_version(kit),
                installed_at=_now(),
                external=external,
                files={c.path[len("aidlc/"):]: adoption.digest(target / c.path)
                       for c in installed.changes
                       if c.action in ("create", "keep", "overwrite")
                       and (target / c.path).is_file()},
            ))
            print(f"aidlc init: recorded install manifest "
                  f"(mode={mode}, {len(installed.changes)} file(s))")
        except adoption.AdoptionError as exc:
            print(f"aidlc init: could not record the install manifest: {exc}",
                  file=sys.stderr)
            print("  `aidlc uninstall` will refuse to run until one exists.",
                  file=sys.stderr)

    _print_next_steps(target, ptype, agents, mode)
    return 0
