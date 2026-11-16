"""`aidlc workflows render --target claude-code [--apply|--check|--takeover]`.

Compiles every workflow into `.claude/workflows/aidlc-<id>.js` and renders
the `aidlc-run` skill (`aidlc/cli/orchestration/compile_claude.py`).
Without a flag it is a dry run listing what would change; `--check` exits 1
when anything would (the drift gate for CI, and what `run start --engine
claude-code` relies on); `--apply` writes — all or nothing: a conflict
anywhere writes nothing.

While the harness profile does not verify the worktree facts the
claude-code engine's integration rests on (Task 93), every workflow is
skipped, with the reason, and a skip never counts as drift.

Saved workflows are discovered only when a Claude Code session starts, so
after `--apply` start a new session before `/aidlc-run`.

Verifies: REQ-AIDLC-022
"""

from __future__ import annotations

import argparse
import sys

from aidlc.cli import config as cfg_mod

TARGETS = ("claude-code",)


def run(args: argparse.Namespace) -> int:
    from aidlc.cli.orchestration import compile_claude as cc

    action = str(getattr(args, "workflows_action", "") or "")
    if action != "render":
        print("aidlc workflows: pick a subcommand: render", file=sys.stderr)
        return 2
    target = str(getattr(args, "target", "") or "")
    if target not in TARGETS:
        print(f"aidlc workflows render: --target must be one of {list(TARGETS)}",
              file=sys.stderr)
        return 2
    if args.apply and args.check:
        print("aidlc workflows render: --apply and --check are exclusive",
              file=sys.stderr)
        return 2
    root = cfg_mod.project_root(getattr(args, "root", None))
    try:
        steps = cc.plan_render(root, takeover=bool(args.takeover))
    except cc.CompileError as exc:
        print(f"aidlc workflows render: {exc}", file=sys.stderr)
        return 1

    conflicts = [s for s in steps if s.action == "conflict"]
    for step in steps:
        if step.action == "unchanged" and not args.verbose:
            continue
        detail = f" — {step.detail}" if step.detail else ""
        print(f"  {step.action:9} {step.path}{detail}")
    drift = [s for s in steps if s.changed]
    skipped = [s for s in steps if s.action == "skipped"]
    if skipped:
        print(f"{len(skipped)} workflow(s) skipped: the claude-code engine "
              "does not run a workflow whose nodes depend on a writer yet "
              "(Task 93). Run them on the aidlc engine with the "
              "claude-headless executor.")

    if args.check:
        if drift:
            print(f"aidlc workflows render --check: {len(drift)} file(s) "
                  "differ from the compiled workflows. Run `aidlc workflows "
                  "render --target claude-code --apply`, then start a new "
                  "Claude Code session.", file=sys.stderr)
            return 1
        print("aidlc workflows render --check: every compiled workflow is current.")
        return 0
    if conflicts:
        print(f"aidlc workflows render: {len(conflicts)} conflict(s); nothing "
              "was written.", file=sys.stderr)
        return 1
    if not args.apply:
        if drift:
            print("Dry run. Re-run with --apply to write.")
        else:
            print("Nothing to do: every compiled workflow is current.")
        return 0
    cc.apply_render(root, steps)
    if drift:
        print(f"Wrote {len(drift)} file(s). Start a NEW Claude Code session: "
              "saved workflows are discovered at session start.")
    else:
        print("Nothing to do: every compiled workflow is current.")
    return 0


__all__ = ["TARGETS", "run"]
