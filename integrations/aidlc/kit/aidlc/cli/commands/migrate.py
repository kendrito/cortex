"""`aidlc migrate` — change the profile cleanly.

Switching profiles after `init` is non-trivial because `init` ran
`resolve`, which baked profile defaults into the config as literals. A
naive `sed s/profile = "standard"/profile = "full"/` would change the
profile line but leave every gate, artifact, and ID format pointing at
standard's values.

What `migrate --to <profile>` does:

  1. Walks the config and resets every line annotated `[auto→profile:X]`
     back to `"auto"`. Hand-edited lines (no annotation) are left alone —
     migrate respects user overrides.
  2. Updates `profile = "<new>"` on the top-level line.
  3. Calls `resolve` to expand all the now-`auto` values to the new
     profile's defaults.
  4. If the REQ-ID regex changed, prints a clear warning that existing
     REQs and test tags need renumbering. Renumbering is intentionally
     NOT automated here — the mapping (which REQ becomes which) is
     project knowledge that requires human decisions.

Idempotent against re-runs of the same migration target. Reversible by
running `aidlc migrate --to <previous>`.
"""

from __future__ import annotations

import argparse
import re
import sys

from aidlc.cli import config as cfg_mod
from aidlc.cli.commands import resolve as resolve_cmd
from aidlc.cli.fsutil import atomic_write_text
from aidlc.cli.profiles import PROFILES

# Matches lines like:
#   intake = "hard"   # G-REQ [auto→profile:standard]
# Captures the leading prefix (everything up to the value) so we can
# replace just the value without touching the comment or annotation.
_RESOLVED_LINE_RE = re.compile(
    r'^(?P<prefix>\s*[a-z_][a-z0-9_]*\s*=\s*)"[^"]+"(?P<trailing>.*\[auto→profile:[a-z]+\].*)$',
    re.MULTILINE,
)

_PROFILE_LINE_RE = re.compile(
    r'^(profile\s*=\s*)"[^"]+"', re.MULTILINE
)


def _reset_resolved_lines(text: str) -> tuple[str, int]:
    """Replace each resolved literal back to "auto"; strip the [auto→...] tag."""
    def replace(m: re.Match[str]) -> str:
        prefix = m.group("prefix")
        trailing = m.group("trailing")
        # Strip the [auto→profile:X] marker so resolve can re-add it cleanly.
        stripped = re.sub(r"\s*\[auto→profile:[a-z]+\]", "", trailing)
        # If trailing is now just "  # <comment>" with no extra content, leave it.
        # If trailing is "  #" alone, drop the lone hash.
        stripped = re.sub(r"\s*#\s*$", "", stripped)
        return f'{prefix}"auto"{stripped}'

    new_text, count = _RESOLVED_LINE_RE.subn(replace, text)
    return new_text, count


def _set_profile_line(text: str, profile: str) -> str:
    return _PROFILE_LINE_RE.sub(rf'\1"{profile}"', text, count=1)


def run(args: argparse.Namespace) -> int:
    root = cfg_mod.project_root(args.root)
    cfg_path = cfg_mod.config_path(root)
    if not cfg_path.exists():
        print(f"aidlc migrate: {cfg_path} not found. Run `aidlc init` first.",
              file=sys.stderr)
        return 1

    raw = cfg_mod.load(root)
    current = raw.get("profile", "minimal")
    target = args.to

    if target not in PROFILES:
        print(f"aidlc migrate: unknown profile {target!r}; valid: "
              f"{sorted(PROFILES.keys())}", file=sys.stderr)
        return 2

    if current == target:
        print(f"aidlc migrate: already on profile={current}; nothing to do")
        return 0

    # Capture the regexes before the change so we can warn about ID format shifts.
    prev_req_regex = cfg_mod.regex_for(raw, "req_id")
    prev_test_regex = cfg_mod.regex_for(raw, "test_id")

    # 1+2: reset resolved literals + flip profile line
    text = cfg_path.read_text(encoding="utf-8")
    text, n_reset = _reset_resolved_lines(text)
    text = _set_profile_line(text, target)
    atomic_write_text(cfg_path, text, encoding="utf-8")

    # 3: re-resolve with the new profile
    resolve_args = argparse.Namespace(root=str(root), check=False)
    rc = resolve_cmd.run(resolve_args)
    if rc != 0:
        print("aidlc migrate: resolve step failed; profile changed but "
              "values not re-expanded.", file=sys.stderr)
        return rc

    # 4: warn about ID format changes
    new_req_regex = PROFILES[target]["req_id_format"]
    new_test_regex = PROFILES[target]["test_id_format"]
    print()
    print(f"aidlc migrate: profile {current} -> {target}")
    print(f"  reset {n_reset} resolved value(s) to 'auto'")
    print("  re-resolved against profile defaults")

    warnings: list[str] = []
    if prev_req_regex != new_req_regex:
        warnings.append(
            f"REQ-ID format changed: {prev_req_regex!r} -> {new_req_regex!r}\n"
            f"      Existing REQ definitions and test tags will not match the new\n"
            f"      regex. Renumber them manually or with a host-project script."
        )
    if prev_test_regex != new_test_regex:
        warnings.append(
            f"TEST-ID format changed: {prev_test_regex!r} -> {new_test_regex!r}\n"
            f"      Existing TEST-IDs may not match. Renumber manually."
        )

    if warnings:
        print()
        print("WARNINGS:")
        for w in warnings:
            print(f"  - {w}")
        print()
        print("Run `python aidlc/cli check` to see what's now failing.")

    return 0
