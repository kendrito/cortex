"""`aidlc resolve` — expand "auto" values in aidlc.config.toml to literals.

Reads the current profile from the file, then walks every config path that
supports `auto` and rewrites those lines in-place with the resolved value
plus an annotation `[auto→profile:<name>]`.

The function is line-oriented (not a TOML round-trip) so existing comments,
formatting, and section ordering are preserved. Stdlib's `tomllib` reads
but doesn't write — and a real TOML serializer would obliterate the
comments that document what each key means. The trade-off: only simple
scalar values can be rewritten this way. Lists and inline tables are
treated as opaque and skipped.

Idempotent: running twice yields no further changes.

Usage:
    aidlc resolve              # write the file in place
    aidlc resolve --check      # exit 1 if it would change; no write
"""

from __future__ import annotations

import argparse
import re
import sys

from aidlc.cli import config as cfg_mod
from aidlc.cli.fsutil import atomic_write_text
from aidlc.cli.profiles import CONFIG_PATH_TO_PROFILE_KEY, PROFILES

_SECTION_RE = re.compile(r"^\s*\[([^\]]+)\]\s*$")
_AUTO_LINE_RE = re.compile(
    r'^(?P<indent>\s*)(?P<key>[a-z_][a-z0-9_]*)(?P<eq>\s*=\s*)"auto"(?P<trailing>.*)$'
)


def _toml_value(value: object) -> str:
    """Serialize a Python value as a TOML scalar."""
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, str):
        # Use raw single-quoted strings if the value contains backslashes
        # (typical for regex patterns). Otherwise use double-quoted.
        if "\\" in value:
            return "'" + value + "'"
        return '"' + value + '"'
    if isinstance(value, (int, float)):
        return str(value)
    if isinstance(value, (list, tuple)):
        return "[" + ", ".join(_toml_value(v) for v in value) + "]"
    raise ValueError(f"unsupported TOML value type: {type(value).__name__}")


def _resolve_text(text: str, profile: str) -> str:
    section = ""
    out: list[str] = []
    for line in text.splitlines(keepends=True):
        m = _SECTION_RE.match(line)
        if m:
            section = m.group(1).strip()
            out.append(line)
            continue
        m = _AUTO_LINE_RE.match(line)
        if not m:
            out.append(line)
            continue

        key = m.group("key")
        cfg_path = f"{section}.{key}"
        profile_key = CONFIG_PATH_TO_PROFILE_KEY.get(cfg_path)
        if profile_key is None:
            # Unknown path — leave the literal "auto" alone.
            out.append(line)
            continue

        resolved = PROFILES[profile]  # type: ignore[index]
        resolved = resolved[profile_key]  # type: ignore[literal-required]
        resolved_str = _toml_value(resolved)
        trailing = m.group("trailing").rstrip("\r\n")

        # Preserve any existing inline comment; append our annotation.
        annotation = f" [auto→profile:{profile}]"
        if trailing.lstrip().startswith("#"):
            # Existing comment — append annotation if not already present.
            if "[auto→profile:" not in trailing:
                trailing = trailing + annotation
        else:
            # No comment — add one with our annotation.
            if trailing.strip() == "":
                trailing = trailing.rstrip() + "  #" + annotation

        # Reconstruct the line, preserving the original line ending.
        ending = ""
        if line.endswith("\r\n"):
            ending = "\r\n"
        elif line.endswith("\n"):
            ending = "\n"

        out.append(
            f"{m.group('indent')}{key}{m.group('eq')}{resolved_str}{trailing}{ending}"
        )
    return "".join(out)


def run(args: argparse.Namespace) -> int:
    root = cfg_mod.project_root(args.root)
    path = cfg_mod.config_path(root)

    if not path.exists():
        print(f"aidlc resolve: {path} not found. Run `aidlc init` first.",
              file=sys.stderr)
        return 1

    # Validate before mutating
    raw = cfg_mod.load(root)
    problems = cfg_mod.validate(raw)
    if problems:
        print("aidlc resolve: config has problems; refusing to rewrite:",
              file=sys.stderr)
        for p in problems:
            print(f"  - {p}", file=sys.stderr)
        return 2

    profile = raw["profile"]
    original = path.read_text(encoding="utf-8")
    rewritten = _resolve_text(original, profile)

    if rewritten == original:
        if args.check:
            return 0
        print(f"aidlc resolve: no changes (profile={profile})")
        return 0

    if args.check:
        print(f"aidlc resolve: would change {path} (profile={profile})",
              file=sys.stderr)
        return 1

    atomic_write_text(path, rewritten, encoding="utf-8")
    # Count what changed for a friendly summary
    n_replaced = original.count('"auto"') - rewritten.count('"auto"')
    print(f"aidlc resolve: expanded {n_replaced} 'auto' value(s) in {path} "
          f"(profile={profile})")
    return 0
