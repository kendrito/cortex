"""`aidlc uninstall` — remove what this installer created, and nothing else.

Default is a dry-run. `--apply` performs the removal.

The uninstaller is a trust exercise, not a convenience. A tool that deletes a
file somebody edited — because it happened to put that file there first — is
one nobody runs a second time, and one nobody trusts to *install* either. So
the rule is mechanical: a file whose digest still matches the manifest was
never touched by a human and is removed; anything else is kept and reported.

A tree with no manifest is refused rather than guessed at.
"""

from __future__ import annotations

import argparse
import sys

from aidlc.cli import adoption
from aidlc.cli import config as cfg_mod


def run(args: argparse.Namespace) -> int:
    target = cfg_mod.project_root(getattr(args, "root", None))
    try:
        plan = adoption.plan_uninstall(target)
    except adoption.AdoptionError as exc:
        print(f"aidlc uninstall: {exc}", file=sys.stderr)
        return 1

    print(plan.render())

    if not getattr(args, "apply", False):
        print()
        print("Dry run — nothing was removed. Re-run with --apply to perform "
              "the removal.")
        return 0

    removed = adoption.uninstall(target, plan)
    kept = sum(1 for c in plan.changes if c.action == "skip")
    print()
    print(f"aidlc uninstall: removed {removed} file(s); kept {kept}.")
    if kept:
        print("The kept files are yours — either edited since install or "
              "project-owned. Delete aidlc/ by hand if you want them gone.")
    return 0
