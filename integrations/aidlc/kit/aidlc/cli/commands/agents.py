"""`aidlc agents` — inspect, validate, discover, and render the registry.

    aidlc agents list                 what specialists exist and what they may do
    aidlc agents show <id>            one specialist in full: packs, tier, model
    aidlc agents add <id> --from <d>  copy a shipped default into aidlc/agents/
    aidlc agents validate             policy check, before a run rather than during
    aidlc agents discover             what this project looks like (suggests only)
    aidlc agents apply                add suggested specialists
    aidlc agents render               regenerate adapter instruction files
    aidlc agents render --adapter claude-code --native
                                      also render native subagents, skills, hooks
    aidlc agents diff                 what a render would change

Every subcommand takes `--format json` for machine consumption.

Three commands write: `add`, `apply --yes`, and `render --apply`. Everything
else is read-only, and `discover` in particular *only ever suggests* — an
auto-enabled specialist is a worker with write permissions nobody chose.
`add` never overwrites: a project spec is the project's, and replacing it
with a fresh copy of the default would discard every override it carries.

Verifies: REQ-AIDLC-010, REQ-AIDLC-020
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import sys
from pathlib import Path

from aidlc.cli import config as cfg_mod
from aidlc.cli.agents import discovery as disc_mod
from aidlc.cli.agents import packs as packs_mod
from aidlc.cli.agents import registry as reg_mod
from aidlc.cli.agents import rendering as render_mod
from aidlc.cli.agents import validation as val_mod
from aidlc.cli.fsutil import atomic_write_text


def _load(root: Path):
    try:
        return reg_mod.load_registry(root)
    except reg_mod.RegistryError as exc:
        print(f"aidlc agents: {exc}", file=sys.stderr)
        raise SystemExit(1) from exc


def _load_packs(root: Path):
    try:
        return packs_mod.load_packs(root)
    except packs_mod.PackError as exc:
        print(f"aidlc agents: {exc}", file=sys.stderr)
        raise SystemExit(1) from exc


def _emit(data: object, fmt: str) -> None:
    if fmt == "json":
        print(json.dumps(data, indent=2, sort_keys=True))


# ---------------------------------------------------------------------------
# list / show
# ---------------------------------------------------------------------------


def _cmd_list(root: Path, args) -> int:
    registry = _load(root)
    if args.format == "json":
        _emit([_spec_dict(s) for s in registry.values()], args.format)
        return 0

    if not registry:
        print("No agent specs declared. `aidlc agents discover` suggests some.")
        return 0

    print(f"{len(registry)} specialist(s):\n")
    for spec in registry.values():
        scope = ", ".join(spec.permissions.write_scope) or "—"
        print(f"  {spec.id}")
        print(f"    role         {spec.role}")
        print(f"    capabilities {', '.join(spec.capabilities)}")
        print(f"    tools        {', '.join(spec.permissions.tools) or '—'}")
        print(f"    writes       {scope}")
        print(f"    from         {spec.source} ({spec.layer})")
        print()
    return 0


def _cmd_show(root: Path, args) -> int:
    registry = _load(root)
    spec = registry.get(args.agent_id)
    if spec is None:
        print(f"aidlc agents: no spec {args.agent_id!r}. Known: "
              f"{', '.join(sorted(registry)) or '(none)'}", file=sys.stderr)
        return 1

    available = _load_packs(root)
    resolution = packs_mod.resolve_for(spec, available)
    findings = val_mod.validate_spec(spec)
    team = resolve_team(root, spec)

    if args.format == "json":
        _emit({
            **_spec_dict(spec),
            "resolved": team,
            "resolved_packs": [f"{p.id}@{p.version}" for p in resolution.packs],
            "missing_packs": list(resolution.missing),
            "incompatible_packs": list(resolution.incompatible),
            "findings": [{"level": f.level, "message": f.message}
                         for f in findings],
        }, args.format)
        return 0

    print(f"{spec.name} ({spec.id}) v{spec.version}")
    print(f"  {spec.summary}\n")
    print(f"  role          {spec.role}")
    print(f"  capabilities  {', '.join(spec.capabilities)}")
    print(f"  source        {spec.source} ({spec.layer} layer)")
    print()
    print(f"  Resolved for engine {team['engine']} (harness {team['harness']}):")
    print(f"    tier        {team['tier']} ({team['tier_source']})")
    print(f"    model       {team['model'] or '(no mapping for this tier)'}")
    print(f"    effort      {team['effort'] or '(harness default)'} "
          f"({team['effort_source']})")
    print(f"    budget      {team['max_context_bytes']} bytes "
          f"({team['budget_source']})")
    print()
    print("  May use:")
    for tool in spec.permissions.tools or ("(no tools)",):
        sensitive = " [sensitive]" if tool in val_mod.SENSITIVE_TOOLS else ""
        print(f"    {tool}{sensitive}")
    print()
    print("  May write:")
    for pattern in spec.permissions.write_scope or ("(nothing)",):
        print(f"    {pattern}")
    if spec.permissions.deny:
        print("\n  Never, whatever the scope says:")
        for pattern in spec.permissions.deny:
            print(f"    {pattern}")
    print("\n  Context packs, in assembly order:")
    for pack in resolution.packs:
        print(f"    {pack.id}@{pack.version}  {pack.summary}")
    for missing in resolution.missing:
        print(f"    {missing}  [MISSING]")
    for problem in resolution.incompatible:
        print(f"    {problem}  [INCOMPATIBLE]")
    if findings:
        print()
        for finding in findings:
            print(f"  {finding}")
    return 0


def resolve_team(root: Path, spec) -> dict:
    """Tier, model, effort, and budget for `spec` under the project's config.

    Each value says where it came from, because "why is this agent on the
    expensive model" is only answerable if the answer names the file.
    """
    try:
        cfg = cfg_mod.load(root)
    except cfg_mod.ConfigError:
        cfg = {}
    harness = cfg_mod.engine_harness(cfg)
    tier = spec.tier
    if spec.effort:
        effort, effort_source = spec.effort, "spec"
    else:
        effort = cfg_mod.tier_efforts(cfg, harness).get(tier, "")
        effort_source = f"[orchestration.effort.{harness}]" if effort else "unset"
    if spec.budgets.get("max_context_bytes"):
        budget_source = "spec budgets"
    elif spec.model_tier:
        budget_source = f"{tier} tier default"
    else:
        budget_source = "legacy default; declare model_tier for the tier default"
    return {
        "engine": cfg_mod.orchestration_engine(cfg),
        "harness": harness,
        "tier": tier,
        "tier_source": "spec" if spec.model_tier else f"{spec.role} role default",
        "model": cfg_mod.resolve_tier_model(cfg, tier, harness) or "",
        "effort": effort,
        "effort_source": effort_source,
        "max_context_bytes": spec.context_budget_bytes,
        "budget_source": budget_source,
    }


def _spec_dict(spec) -> dict:
    return {
        "id": spec.id,
        "name": spec.name,
        "version": spec.version,
        "role": spec.role,
        "model_tier": spec.model_tier,
        "effort": spec.effort,
        "summary": spec.summary,
        "capabilities": list(spec.capabilities),
        "packs": list(spec.packs),
        "tools": list(spec.permissions.tools),
        "write_scope": list(spec.permissions.write_scope),
        "deny": list(spec.permissions.deny),
        "shares_scope_with": list(spec.permissions.shares_scope_with),
        "source": spec.source,
        "layer": spec.layer,
    }


# ---------------------------------------------------------------------------
# validate
# ---------------------------------------------------------------------------


def _cmd_validate(root: Path, args) -> int:
    registry = _load(root)
    available = _load_packs(root)

    findings = val_mod.validate_registry(registry)
    pack_problems = packs_mod.validate_packs(available)
    for spec in registry.values():
        resolution = packs_mod.resolve_for(spec, available)
        pack_problems += [f"{spec.id}: missing pack {m!r}"
                          for m in resolution.missing]
        pack_problems += list(resolution.incompatible)

    # The project policy file (Task 75): the hook enforces it on every tool
    # call, so a file it cannot load must fail here, before a run, rather
    # than deny everything during one.
    from aidlc.cli.orchestration import policy as pol_mod
    policy_path = pol_mod.find_policy_file(root)
    policy_problems: list[str] = []
    if policy_path is not None:
        try:
            pol_mod.load_policy_file(policy_path)
        except pol_mod.PolicyError as exc:
            policy_problems.append(f"policy: {exc}")
    pack_problems += policy_problems

    errors = [f for f in findings if f.level == "error"]
    warnings = [f for f in findings if f.level == "warning"]

    if args.format == "json":
        _emit({
            "specs": len(registry),
            "packs": len(available),
            "policy": (policy_path.relative_to(root).as_posix()
                       if policy_path is not None
                       and policy_path.is_relative_to(root)
                       else (str(policy_path) if policy_path else None)),
            "errors": [{"spec": f.spec_id, "message": f.message,
                        "location": f.location} for f in errors],
            "warnings": [{"spec": f.spec_id, "message": f.message,
                          "location": f.location} for f in warnings],
            "pack_problems": pack_problems,
            "result": "failed" if errors or pack_problems else "passed",
        }, args.format)
        return 1 if errors or pack_problems else 0

    print(f"{len(registry)} spec(s), {len(available)} pack(s)\n")
    for finding in findings:
        print(f"  {finding}")
    for problem in pack_problems:
        print(f"  ERROR {problem}")
    if not findings and not pack_problems:
        print("  No findings.")
    print()
    failed = bool(errors or pack_problems)
    print("aidlc agents validate: " + ("FAILED" if failed else "passed"))
    return 1 if failed else 0


# ---------------------------------------------------------------------------
# discover / apply
# ---------------------------------------------------------------------------


def _cmd_discover(root: Path, args) -> int:
    registry = _load(root)
    suggestions = disc_mod.discover(root, registry)
    recommended = disc_mod.recommended_agents(suggestions,
                                              threshold=args.threshold)

    if args.format == "json":
        _emit({
            "suggestions": [
                {"capability": s.capability, "confidence": s.confidence,
                 "strength": s.strength,
                 "evidence": [{"path": e.path, "reason": e.reason,
                               "weight": e.weight} for e in s.evidence],
                 "agents": list(s.agents)}
                for s in suggestions
            ],
            "recommended_agents": recommended,
        }, args.format)
        return 0

    print("What this project looks like:\n")
    for suggestion in suggestions:
        print(f"  {suggestion.explain()}")
        print()

    print("Suggested specialists "
          f"(capabilities at or above {args.threshold:.2f} confidence):")
    for agent_id in recommended:
        print(f"  {agent_id}")
    if not recommended:
        print("  (none)")
    print("\nNothing has been enabled. `aidlc agents apply` adds these to "
          "aidlc/agents/ after you have read them.")
    return 0


def _cmd_apply(root: Path, args) -> int:
    """Copy suggested specs from defaults into the project layer.

    The only path in this module that adds a specialist, and it requires
    `--yes`. A wrong suggestion costs a glance; a wrong activation costs a
    diff nobody asked for.
    """
    registry = _load(root)
    suggestions = disc_mod.discover(root, registry)
    wanted = args.agent or disc_mod.recommended_agents(
        suggestions, threshold=args.threshold)

    if not wanted:
        print("Nothing to apply.")
        return 0

    target_dir = reg_mod.agents_dir(root)
    defaults = reg_mod.defaults_dir(root)
    planned: list[tuple[str, Path, Path]] = []
    problems: list[str] = []

    for agent_id in wanted:
        source = defaults / f"{agent_id}.yml"
        if not source.is_file():
            problems.append(f"{agent_id}: no shipped default to copy")
            continue
        destination = target_dir / f"{agent_id}.yml"
        if destination.exists():
            problems.append(f"{agent_id}: already declared at "
                            f"{destination.relative_to(root).as_posix()}")
            continue
        planned.append((agent_id, source, destination))

    if args.format == "json":
        _emit({
            "planned": [a for a, _, _ in planned],
            "skipped": problems,
            "applied": bool(args.yes),
        }, args.format)
    else:
        for _agent_id, _source, destination in planned:
            print(f"  add {destination.relative_to(root).as_posix()}")
        for problem in problems:
            print(f"  skip {problem}")
        if not args.yes:
            print("\nDry run. Re-run with --yes to write these files.")

    if not args.yes:
        return 0

    target_dir.mkdir(parents=True, exist_ok=True)
    for _agent_id, source, destination in planned:
        shutil.copy2(source, destination)
    if args.format != "json":
        print(f"\nAdded {len(planned)} spec(s) to "
              f"{target_dir.relative_to(root).as_posix()}. They are yours now — "
              "edit their scopes and tools to match this project.")
    return 0


_ID_LINE_RE = re.compile(r'^id:[^\r\n]*', re.MULTILINE)


def _cmd_add(root: Path, args) -> int:
    """Copy a shipped default into the project layer for override.

    `aidlc agents add python-developer` overrides the default of the same
    id; `aidlc agents add api-developer --from python-developer` starts a new
    specialist from it. Either way the copy is a whole record (Registry LLD
    §3.3): the project edits its own file, never a merge with the default.
    """
    new_id = args.agent_id
    source_id = args.source or new_id
    if not reg_mod.is_valid_id(new_id):
        print(f"aidlc agents add: id {new_id!r} must match [a-z][a-z0-9-]*",
              file=sys.stderr)
        return 2

    source = reg_mod.defaults_dir(root) / f"{source_id}.yml"
    if not source.is_file():
        known = sorted(p.stem for p in reg_mod.defaults_dir(root).glob("*.yml"))
        print(f"aidlc agents add: no shipped default {source_id!r}. Defaults: "
              f"{', '.join(known) or '(none)'}", file=sys.stderr)
        return 1

    target_dir = reg_mod.agents_dir(root)
    existing = [p for p in (target_dir / f"{new_id}{ext}"
                            for ext in (".yml", ".yaml", ".json")) if p.exists()]
    if existing:
        print(f"aidlc agents add: {existing[0].relative_to(root).as_posix()} "
              "already exists; refusing to overwrite a project spec. Edit it, "
              "or remove it first.", file=sys.stderr)
        return 1
    registry = _load(root)
    if new_id != source_id and new_id in registry:
        print(f"aidlc agents add: {new_id!r} is already a {registry[new_id].layer} "
              f"spec; copying {source_id!r} under that id would replace it. "
              f"Use `aidlc agents add {new_id}` to override it instead.",
              file=sys.stderr)
        return 1

    text = source.read_text(encoding="utf-8")
    if new_id != source_id:
        text = _ID_LINE_RE.sub(f'id: "{new_id}"', text, count=1)
    destination = target_dir / f"{new_id}.yml"
    target_dir.mkdir(parents=True, exist_ok=True)
    atomic_write_text(destination, text, encoding="utf-8")
    try:
        spec = reg_mod.load_spec(destination, layer="project")
    except reg_mod.RegistryError as exc:
        destination.unlink()
        print(f"aidlc agents add: the copy does not load ({exc}); nothing written",
              file=sys.stderr)
        return 1

    rel = destination.relative_to(root).as_posix()
    if args.format == "json":
        _emit({"added": rel, "id": spec.id, "from": source_id,
               "overrides_default": new_id == source_id}, args.format)
        return 0
    verb = "overrides the default" if new_id == source_id else f"copied from {source_id}"
    print(f"Added {rel} ({verb}). It is yours now — set model_tier, effort, "
          "tools, and write_scope for this project, then run "
          "`aidlc agents validate`.")
    if new_id != source_id:
        print(f"  note: it shares {source_id}'s write_scope; narrow one of them, "
              "or validation reports the overlap.")
    return 0


# ---------------------------------------------------------------------------
# render / diff
# ---------------------------------------------------------------------------


def _cmd_render(root: Path, args) -> int:
    registry = _load(root)
    if getattr(args, "native", False):
        return _cmd_render_native(root, registry, args)
    adapters = args.adapter or None
    results = render_mod.render_all(root, registry, adapters=adapters,
                                    apply=args.apply and not args.check,
                                    takeover=args.takeover)

    conflicts = [r for r in results if r.action == "conflict"]
    drifted = [r for r in results if r.changed]

    if args.format == "json":
        _emit([{"path": r.path, "action": r.action, "detail": r.detail}
               for r in results], args.format)
    else:
        for result in results:
            print(f"  {result.action:10} {result.path}"
                  + (f"  — {result.detail}" if result.detail else ""))
        if not results:
            print("  No adapter instruction files found. Install one with "
                  "`aidlc init --agent <name>`.")
        elif args.check:
            print("\n" + ("Drift detected." if drifted else "Up to date."))
        elif not args.apply:
            print("\nDry run. Re-run with --apply to write.")

    if conflicts:
        return 1
    if args.check and drifted:
        return 1
    return 0


def _cmd_render_native(root: Path, registry, args) -> int:
    """`render --adapter claude-code --native`: subagents, skills, hooks.

    All or nothing — a single conflict writes no file — because a half-set-up
    engine (agents naming skills that were never written, or agents without
    the hooks that police them) is worse than none.
    """
    if (args.adapter or []) != ["claude-code"]:
        print("aidlc agents render: --native needs exactly `--adapter "
              "claude-code` (the only adapter with native definitions)",
              file=sys.stderr)
        return 2
    try:
        report = render_mod.render_native(root, registry,
                                          apply=args.apply and not args.check,
                                          takeover=args.takeover)
    except render_mod.RenderError as exc:
        print(f"aidlc agents render: {exc}", file=sys.stderr)
        return 1
    shown = [r for r in report.results
             if r.action != "unchanged" or args.format == "json"]
    if args.format == "json":
        _emit({"results": [{"path": r.path, "action": r.action, "detail": r.detail}
                           for r in report.results],
               "warnings": report.warnings}, args.format)
    else:
        for result in shown:
            print(f"  {result.action:10} {result.path}"
                  + (f"  — {result.detail}" if result.detail else ""))
        unchanged = len(report.results) - len(shown)
        if unchanged:
            print(f"  {unchanged} file(s) already current")
        if report.conflicts:
            print("\nConflicts: nothing was written.")
        elif args.check:
            print("\n" + ("Drift detected." if report.drifted else "Up to date."))
        elif not args.apply:
            print("\nDry run. Re-run with --apply to write.")
    for warning in report.warnings:
        print(f"aidlc agents render: warning: {warning}", file=sys.stderr)
    if report.conflicts:
        return 1
    if args.check and report.drifted:
        return 1
    return 0


def _cmd_diff(root: Path, args) -> int:
    registry = _load(root)
    results = render_mod.render_all(root, registry, adapters=args.adapter or None)
    output = "".join(render_mod.diff(r) for r in results)
    if args.format == "json":
        _emit({"diff": output, "changed": [r.path for r in results if r.changed]},
              args.format)
    else:
        print(output or "No changes.")
    return 0


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------


_HANDLERS = {
    "list": _cmd_list,
    "show": _cmd_show,
    "add": _cmd_add,
    "validate": _cmd_validate,
    "discover": _cmd_discover,
    "apply": _cmd_apply,
    "render": _cmd_render,
    "diff": _cmd_diff,
}


def run(args: argparse.Namespace) -> int:
    root = cfg_mod.project_root(getattr(args, "root", None))
    action = str(getattr(args, "agents_cmd", "") or "")
    handler = _HANDLERS.get(action)
    if handler is None:
        print("aidlc agents: pick a subcommand: "
              f"{', '.join(sorted(_HANDLERS))}", file=sys.stderr)
        return 2
    return handler(root, args)
