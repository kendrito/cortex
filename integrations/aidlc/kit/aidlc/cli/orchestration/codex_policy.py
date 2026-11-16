"""Codex tool calls -> AIDLC policy decisions (ADR-007 decision 2; Task 103).

The Codex hook (`aidlc/cli/commands/hook_codex.py`) does the I/O; this
module only judges, so every rule is a pure function a test can drive with
a dictionary. It maps each Codex tool onto the Claude tool whose rules
`harness_policy.decide` already enforces, and refuses anything else:

- `apply_patch` (needs `write`): a `Write` of each path in the patch
  header (`Add File`, `Update File`, `Delete File`, `Move to`). A patch
  that does not parse is denied.
- `Bash` (needs `run-tests` / `run-build`): Claude's `Bash` rule, a literal
  command matching the policy file's prefixes.
- `Bash` (needs `read` / `search` / `review`): one of five read commands
  (`rg`, `Get-Content`/`cat`, `Get-ChildItem`/`ls`), each path argument
  judged as `Read`, `Grep`, or `Glob`.
- `collaboration*`: never (`codex-subagent`).
- anything else: never (`codex-tool-not-granted`).

**The allowlist is closed.** A read command takes only the options listed
for it: `rg --pre` runs a program, `--hidden` and `--no-ignore` reach files
a plain search skips, and `-f` reads a pattern file. A tool input with a
key other than the one the profile recorded (`command`) is refused: Codex's
shell tool can also ask to run outside its sandbox.

**PowerShell is the shell on Windows.** On top of the POSIX
metacharacters `policy.split_command` refuses, a comma (an array: `cat
a.txt,.env` reads both) and `@` (splatting, here-strings) are refused.

**Reads are judged as text here and refused at the OS underneath** (the
read guard, ADR-007 decision 5). A directory search cannot be judged file
by file: it is allowed when the directory and its filter pass, as Claude's
Grep is, and the guard keeps denied files out of it.

Design: docs/architecture/ADR-007-codex-executor-enforcement.md (decision
2), docs/design/lld/DES-AIDLC-V2-HARNESS-LLD.md §2.10

Verifies: REQ-AIDLC-015, REQ-AIDLC-019, REQ-AIDLC-023
"""

from __future__ import annotations

import re
from typing import Any

from aidlc.cli.orchestration import harness_policy as hp
from aidlc.cli.orchestration import policy as pol

PATCH_TOOL = "apply_patch"          # hooks.patch_tool_name
SHELL_TOOL = "Bash"                 # hooks.shell_tool_name
INPUT_KEY = "command"               # hooks.patch_input_key; the shell's too
SUBAGENT_PREFIX = "collaboration"   # hooks.spawn_agent_tool_name's family

# Characters PowerShell gives meaning that the POSIX tokenizer does not.
POWERSHELL_METACHARACTERS = frozenset(",@")

_PATCH_FILE = re.compile(r"^\*\*\* (Add File|Update File|Delete File|Move to): (.+)$")
_PATCH_MARKERS = ("*** Begin Patch", "*** End Patch", "*** End of File")

READ_GRANTS = ("read", "search", "review")
RUN_GRANTS = ("run-tests", "run-build")


def _deny(tool: str, operation: str, resource: str, rule: str, reason: str) -> hp.Verdict:
    return hp.Verdict(False, tool, operation, resource, rule, reason)


def _allow(tool: str, operation: str, resource: str, rule: str) -> hp.Verdict:
    return hp.Verdict(True, tool, operation, resource, rule, "")


def _holds(ctx: hp.AgentContext, grants: tuple[str, ...]) -> bool:
    return bool(set(grants) & set(ctx.spec.permissions.tools))


def decide(tool: Any, tool_input: Any, ctx: hp.AgentContext) -> hp.Verdict:
    """May this Codex node make this call? Never raises."""
    if not isinstance(tool, str) or not tool:
        return _deny(str(tool), "unknown", "", "malformed", "no tool name")
    if not isinstance(tool_input, dict):
        return _deny(tool, "unknown", "", "malformed", "tool_input is not an object")
    try:
        return _decide(tool, tool_input, ctx)
    except hp.PathRefused as exc:
        return _deny(tool, "unknown", _text(tool_input), "path-refused", str(exc))
    except Exception as exc:
        return _deny(tool, "unknown", _text(tool_input), "internal-error",
                     f"{type(exc).__name__}: {exc}; denied rather than guessed")


def _text(tool_input: dict) -> str:
    value = tool_input.get(INPUT_KEY)
    return value[:512] if isinstance(value, str) else ""


def _decide(tool: str, tool_input: dict, ctx: hp.AgentContext) -> hp.Verdict:
    if tool.startswith(SUBAGENT_PREFIX):
        return _deny(tool, "spawn-agent", "", "codex-subagent",
                     "a Codex node may not run subagents or collaboration tools")
    if tool not in (PATCH_TOOL, SHELL_TOOL):
        return _deny(tool, "unmapped", "", "codex-tool-not-granted",
                     f"{tool!r} is not on the Codex tool allowlist (ADR-007 "
                     "decision 2); an unrecorded tool is denied until a probe adds it")
    if not ctx.bound:
        return _deny(tool, "unknown", _text(tool_input), "unattributed",
                     ctx.unbound_reason or "this session is not a running node attempt")
    extra = sorted(set(tool_input) - {INPUT_KEY})
    if extra:
        return _deny(tool, "unknown", _text(tool_input), "codex-unexpected-input",
                     f"the call carries {extra}, which the profile has not recorded "
                     f"for {tool}; only {INPUT_KEY!r} is accepted")
    text = tool_input.get(INPUT_KEY)
    if not isinstance(text, str) or not text.strip():
        return _deny(tool, "unknown", "", "malformed", f"no {INPUT_KEY}")
    if tool == PATCH_TOOL:
        return _decide_patch(text, ctx)
    return _decide_shell(text, ctx)


# ---------------------------------------------------------------------------
# apply_patch
# ---------------------------------------------------------------------------


def patch_paths(text: str) -> list[str] | None:
    """The paths a patch touches, from its headers; None when it is not a
    patch this module can read in full."""
    lines = text.replace("\r\n", "\n").split("\n")
    body = [line for line in lines if line.strip()]
    if not body or body[0].strip() != "*** Begin Patch" or body[-1].strip() != "*** End Patch":
        return None
    paths: list[str] = []
    for line in lines:
        if not line.startswith("***"):
            continue
        if line.strip() in _PATCH_MARKERS:
            continue
        match = _PATCH_FILE.match(line.rstrip("\r"))
        if match is None:
            return None
        paths.append(match.group(2).strip())
    return paths or None


def _decide_patch(text: str, ctx: hp.AgentContext) -> hp.Verdict:
    paths = patch_paths(text)
    if paths is None:
        return _deny(PATCH_TOOL, "write-file", text[:200], "patch-unparseable",
                     "the patch has no readable file headers; it is denied rather "
                     "than guessed")
    for path in paths:
        verdict = hp.decide("Write", {"file_path": path}, ctx)
        if not verdict.allowed:
            return hp.Verdict(False, PATCH_TOOL, verdict.operation, verdict.resource,
                              verdict.rule, verdict.reason)
    return _allow(PATCH_TOOL, "write-file", ", ".join(paths)[:512], "write-in-scope")


# ---------------------------------------------------------------------------
# The shell
# ---------------------------------------------------------------------------


def _decide_shell(command: str, ctx: hp.AgentContext) -> hp.Verdict:
    if any(ch in POWERSHELL_METACHARACTERS for ch in command):
        return _deny(SHELL_TOOL, "run-command", command, "not-a-literal-command",
                     "the command contains `,` or `@`, which PowerShell expands; "
                     "only a literal command line is allowed")
    argv = pol.split_command(command)
    if argv is None:
        return _deny(SHELL_TOOL, "run-command", command, "not-a-literal-command",
                     "the command contains shell metacharacters or does not tokenize")
    run_verdict = None
    if _holds(ctx, RUN_GRANTS):
        run_verdict = hp.decide("Bash", {"command": command}, ctx)
        if run_verdict.allowed:
            return run_verdict
    name = argv[0].lower()
    if name in READ_COMMANDS and _holds(ctx, READ_GRANTS):
        return READ_COMMANDS[name](argv, ctx)
    if run_verdict is not None:
        return run_verdict
    return _deny(SHELL_TOOL, "run-command", command, "tool-not-granted",
                 f"{ctx.spec.id} holds none of {list(RUN_GRANTS)}, and the command is "
                 f"not one of the read commands {sorted(READ_COMMANDS)}")


class _Refused(Exception):
    pass


def _parse(argv: tuple[str, ...], *, flags: set[str], values: set[str],
           short_flags: str = "") -> tuple[dict[str, list[str]], list[str]]:
    """(options, positionals). Options are case-insensitive; an option not
    listed, or a value option without its value, is refused."""
    options: dict[str, list[str]] = {}
    positionals: list[str] = []
    i = 1
    while i < len(argv):
        token = argv[i]
        if token == "--":
            positionals.extend(argv[i + 1:])
            break
        if token.startswith("-") and len(token) > 1:
            key = token.lower()
            if key in flags:
                options.setdefault(key, []).append("")
            elif key in values:
                if i + 1 >= len(argv):
                    raise _Refused(f"option {token!r} needs a value")
                options.setdefault(key, []).append(argv[i + 1])
                i += 1
            elif short_flags and re.fullmatch(rf"-[{re.escape(short_flags)}]+", token):
                for ch in token[1:]:
                    options.setdefault(f"-{ch}", []).append("")
            else:
                raise _Refused(f"option {token!r} is not allowed for {argv[0]}")
        else:
            positionals.append(token)
        i += 1
    return options, positionals


def _judge(tool: str, tool_input: dict, ctx: hp.AgentContext,
           command: str, name: str) -> hp.Verdict | None:
    verdict = hp.decide(tool, tool_input, ctx)
    if verdict.allowed:
        return None
    return hp.Verdict(False, SHELL_TOOL, verdict.operation, verdict.resource,
                      verdict.rule, f"{name}: {verdict.reason}")


def _number(value: str, what: str) -> None:
    if not re.fullmatch(r"[0-9]{1,9}", value):
        raise _Refused(f"{what} must be a number, got {value!r}")


_ENCODINGS = {"utf8", "utf8bom", "utf8nobom", "ascii", "unicode", "default", "oem",
              "utf7", "utf32", "bigendianunicode", "byte"}


def _get_content(argv: tuple[str, ...], ctx: hp.AgentContext) -> hp.Verdict:
    command = " ".join(argv)
    try:
        options, positionals = _parse(
            argv,
            flags={"-raw"},
            values={"-path", "-literalpath", "-totalcount", "-head", "-first",
                    "-tail", "-last", "-encoding"},
            short_flags="nbsAETv")
        for key in ("-totalcount", "-head", "-first", "-tail", "-last"):
            for value in options.get(key, []):
                _number(value, key)
        for value in options.get("-encoding", []):
            if value.lower() not in _ENCODINGS:
                raise _Refused(f"encoding {value!r} is not allowed")
    except _Refused as exc:
        return _deny(SHELL_TOOL, "read-file", command, "read-command-refused", str(exc))
    paths = positionals + options.get("-path", []) + options.get("-literalpath", [])
    if not paths:
        return _deny(SHELL_TOOL, "read-file", command, "read-command-refused",
                     f"{argv[0]} names no file")
    for path in paths:
        refused = _judge("Read", {"file_path": path}, ctx, command, argv[0])
        if refused:
            return refused
    return _allow(SHELL_TOOL, "read-file", command, "read-command")


def _get_child_item(argv: tuple[str, ...], ctx: hp.AgentContext) -> hp.Verdict:
    command = " ".join(argv)
    try:
        options, positionals = _parse(
            argv,
            flags={"-recurse", "-force", "-name", "-file", "-directory"},
            values={"-path", "-literalpath", "-depth", "-filter"},
            short_flags="laARhtrSd1F")
        for value in options.get("-depth", []):
            _number(value, "-depth")
    except _Refused as exc:
        return _deny(SHELL_TOOL, "search", command, "read-command-refused", str(exc))
    paths = positionals + options.get("-path", []) + options.get("-literalpath", [])
    filters: list[str | None] = [*options.get("-filter", [])] or [None]
    places: list[str | None] = [*paths] or [None]
    for path in places:
        for flt in filters:
            tool_input: dict[str, Any] = {}
            if path is not None:
                tool_input["path"] = path
            if flt is not None:
                tool_input["pattern"] = flt
            refused = _judge("Glob", tool_input, ctx, command, argv[0])
            if refused:
                return refused
    return _allow(SHELL_TOOL, "search", command, "read-command")


_RG_FLAGS = {"-i", "--ignore-case", "-s", "--case-sensitive", "--smart-case",
             "-n", "--line-number", "--no-line-number", "-l",
             "--files-with-matches", "-c", "--count", "-w", "--word-regexp",
             "-v", "--invert-match", "-F", "--fixed-strings", "-x", "--line-regexp",
             "-o", "--only-matching", "--no-heading", "--heading", "--files",
             "-H", "--with-filename", "--no-filename", "--json"}
_RG_VALUES = {"-e", "--regexp", "-g", "--glob", "-t", "--type", "--type-not",
              "-m", "--max-count", "-A", "-B", "-C", "--after-context",
              "--before-context", "--context", "--max-depth", "--color"}


def _rg(argv: tuple[str, ...], ctx: hp.AgentContext) -> hp.Verdict:
    command = " ".join(argv)
    # rg's options are case-sensitive (-s and -S differ): match exactly.
    try:
        options: dict[str, list[str]] = {}
        positionals: list[str] = []
        i = 1
        while i < len(argv):
            token = argv[i]
            if token == "--":
                positionals.extend(argv[i + 1:])
                break
            if token.startswith("-") and len(token) > 1:
                if token in _RG_FLAGS or token in ("-S", "-N", "-I"):
                    options.setdefault(token, []).append("")
                elif token in _RG_VALUES:
                    if i + 1 >= len(argv):
                        raise _Refused(f"option {token!r} needs a value")
                    options.setdefault(token, []).append(argv[i + 1])
                    i += 1
                else:
                    raise _Refused(f"option {token!r} is not allowed for rg")
            else:
                positionals.append(token)
            i += 1
        for key in ("-m", "--max-count", "-A", "-B", "-C", "--after-context",
                    "--before-context", "--context", "--max-depth"):
            for value in options.get(key, []):
                _number(value, key)
        for key in ("-t", "--type", "--type-not"):
            for value in options.get(key, []):
                if not re.fullmatch(r"[A-Za-z0-9_+-]{1,32}", value):
                    raise _Refused(f"type {value!r} is not a type name")
        for value in options.get("--color", []):
            if value not in ("never", "auto", "always"):
                raise _Refused(f"--color {value!r} is not allowed")
    except _Refused as exc:
        return _deny(SHELL_TOOL, "search", command, "read-command-refused", str(exc))
    has_pattern = bool(options.get("-e") or options.get("--regexp")
                       or "--files" in options)
    paths = positionals if has_pattern else positionals[1:]
    if not has_pattern and not positionals:
        return _deny(SHELL_TOOL, "search", command, "read-command-refused",
                     "rg names no pattern")
    globs: list[str | None] = [*options.get("-g", []), *options.get("--glob", [])] or [None]
    places: list[str | None] = [*paths] or [None]
    for path in places:
        for glob in globs:
            tool_input: dict[str, Any] = {}
            if path is not None:
                tool_input["path"] = path
            if glob is not None:
                tool_input["glob"] = glob.lstrip("!")
            refused = _judge("Grep", tool_input, ctx, command, "rg")
            if refused:
                return refused
    return _allow(SHELL_TOOL, "search", command, "read-command")


READ_COMMANDS = {
    "rg": _rg,
    "get-content": _get_content, "cat": _get_content,
    "get-childitem": _get_child_item, "ls": _get_child_item,
}


__all__ = [
    "INPUT_KEY", "PATCH_TOOL", "POWERSHELL_METACHARACTERS", "READ_COMMANDS",
    "SHELL_TOOL", "SUBAGENT_PREFIX", "decide", "patch_paths",
]
