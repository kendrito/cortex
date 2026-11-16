"""Minimal stdlib-only YAML reader.

Sufficient for the constrained shapes used by:
  - aidlc/templates/agent-manifest.yml
  - aidlc/core/gates.yml

Supports:
  - `key: value` scalar pairs (string / int / float / bool / null)
  - `- value` list items (scalars or maps)
  - nested maps via two-space indentation
  - `|` block scalar
  - `#` comments (respecting quoted strings)
  - quoted strings (single or double)
  - empty flow-style collections (`[]`, `{}`)

NOT supported (intentionally — out of scope for the kit's needs):
  - anchors / aliases
  - flow style for non-empty collections
  - multi-document streams
  - tags
  - complex keys

If you need richer YAML, switch the file to JSON — the manifest and
gate registry verifiers both accept either format.

Public surface: `yaml_loads(text) -> dict`, `YamlLiteError`.
"""

from __future__ import annotations

import re


class YamlLiteError(ValueError):
    """Raised when input does not parse as the supported YAML subset."""


def _strip_comment(line: str) -> str:
    """Drop trailing `#` comments, respecting quoted strings."""
    in_single = False
    in_double = False
    for i, ch in enumerate(line):
        if ch == "'" and not in_double:
            in_single = not in_single
        elif ch == '"' and not in_single:
            in_double = not in_double
        elif ch == "#" and not in_single and not in_double:
            return line[:i].rstrip()
    return line.rstrip()


def _parse_scalar(s: str) -> object:
    s = s.strip()
    if not s:
        return ""
    # Empty flow-style collections
    if s == "[]":
        return []
    if s == "{}":
        return {}
    # Quoted strings
    if (s.startswith('"') and s.endswith('"')) or (s.startswith("'") and s.endswith("'")):
        return s[1:-1]
    # Booleans
    low = s.lower()
    if low in ("true", "yes"):
        return True
    if low in ("false", "no"):
        return False
    if low == "null" or low == "~":
        return None
    # Integers
    if re.fullmatch(r"-?\d+", s):
        try:
            return int(s)
        except ValueError:
            pass
    # Floats
    if re.fullmatch(r"-?\d+\.\d+", s):
        try:
            return float(s)
        except ValueError:
            pass
    return s


def yaml_loads(text: str) -> dict:
    """Parse the supported YAML subset.

    Returns a dict (mapping). Raises YamlLiteError on malformed input.
    """
    # Pre-process: strip comments, drop blank lines, reject tabs.
    lines: list[tuple[int, str, int]] = []  # (lineno, content, indent)
    for lineno, raw in enumerate(text.splitlines(), start=1):
        stripped = _strip_comment(raw)
        if not stripped.strip():
            continue
        if stripped.startswith("\t"):
            raise YamlLiteError(f"line {lineno}: tabs not allowed in indentation")
        indent = len(stripped) - len(stripped.lstrip(" "))
        lines.append((lineno, stripped, indent))

    pos = [0]

    def parse_block(min_indent: int) -> object:
        if pos[0] >= len(lines):
            return None
        _lineno, content, indent = lines[pos[0]]
        if indent < min_indent:
            return None
        if content.lstrip().startswith("- "):
            return parse_sequence(indent)
        return parse_mapping(indent)

    def parse_mapping(indent: int) -> dict:
        out: dict[str, object] = {}
        while pos[0] < len(lines):
            lineno, content, line_indent = lines[pos[0]]
            if line_indent < indent:
                break
            if line_indent > indent:
                raise YamlLiteError(
                    f"line {lineno}: unexpected indent in mapping "
                    f"(got {line_indent}, expected {indent})"
                )
            stripped = content.strip()
            if stripped.startswith("- "):
                break
            if ":" not in stripped:
                raise YamlLiteError(
                    f"line {lineno}: expected `key: value` pair, got {stripped!r}"
                )
            key, _, after = stripped.partition(":")
            key = key.strip()
            after = after.strip()
            pos[0] += 1
            if after == "":
                child = parse_block(indent + 1)
                out[key] = child if child is not None else {}
            elif after == "|":
                buf: list[str] = []
                base: int | None = None
                while pos[0] < len(lines):
                    _n_lineno, n_content, n_indent = lines[pos[0]]
                    if n_indent <= indent:
                        break
                    if base is None:
                        base = n_indent
                    text_line = " " * (n_indent - base) + n_content.lstrip(" ")
                    buf.append(text_line)
                    pos[0] += 1
                out[key] = "\n".join(buf)
            else:
                out[key] = _parse_scalar(after)
        return out

    def parse_sequence(indent: int) -> list:
        out: list[object] = []
        while pos[0] < len(lines):
            _lineno, content, line_indent = lines[pos[0]]
            if line_indent < indent:
                break
            if line_indent > indent or not content.lstrip().startswith("- "):
                break
            after_dash = content.lstrip()[2:]
            stripped_after = after_dash.strip()
            pos[0] += 1
            if not stripped_after:
                elem = parse_block(indent + 2)
                out.append(elem if elem is not None else {})
            elif ":" in stripped_after and not stripped_after.startswith(("'", '"')):
                key, _, after = stripped_after.partition(":")
                key = key.strip()
                after = after.strip()
                m: dict[str, object] = {}
                if after == "":
                    child = parse_block(indent + 2)
                    m[key] = child if child is not None else {}
                elif after == "|":
                    buf: list[str] = []
                    base: int | None = None
                    while pos[0] < len(lines):
                        n_lineno, n_content, n_indent = lines[pos[0]]
                        if n_indent <= indent + 2:
                            break
                        if base is None:
                            base = n_indent
                        buf.append(" " * (n_indent - base) + n_content.lstrip(" "))
                        pos[0] += 1
                    m[key] = "\n".join(buf)
                else:
                    m[key] = _parse_scalar(after)
                while pos[0] < len(lines):
                    n_lineno, n_content, n_indent = lines[pos[0]]
                    if n_indent != indent + 2:
                        break
                    if n_content.lstrip().startswith("- "):
                        break
                    if ":" not in n_content:
                        raise YamlLiteError(
                            f"line {n_lineno}: expected `key: value` in mapping inside list item"
                        )
                    k2, _, a2 = n_content.strip().partition(":")
                    k2 = k2.strip()
                    a2 = a2.strip()
                    pos[0] += 1
                    if a2 == "":
                        child = parse_block(indent + 4)
                        m[k2] = child if child is not None else {}
                    else:
                        m[k2] = _parse_scalar(a2)
                out.append(m)
            else:
                out.append(_parse_scalar(stripped_after))
        return out

    if not lines:
        return {}
    result = parse_mapping(lines[0][2])
    if pos[0] != len(lines):
        lineno, content, _ = lines[pos[0]]
        raise YamlLiteError(
            f"line {lineno}: unexpected content after document root: {content!r}"
        )
    if not isinstance(result, dict):
        raise YamlLiteError("manifest root must be a mapping")
    return result
