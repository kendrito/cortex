"""Claude Code tool calls -> AIDLC policy decisions.

The hook entrypoint (`aidlc/cli/commands/hook.py`) does the I/O: it reads the
payload, finds the run, correlates the agent to a node. This module does the
judging, and does nothing else, so every rule here is a pure function a test
can drive with a dictionary.

Five rules shape it:

**Deny by default.** A tool with no mapping (Harness LLD §2.5) is refused. So
is a mapped tool whose input is missing, of the wrong type, or ambiguous. The
refusal names its rule, because an unexplained denial is one nobody can fix.

**Paths are judged twice.** Once as written (lexically normalized) and once
as the filesystem resolves it (symlinks and junctions followed, case
canonicalized where the platform does that). Both forms must pass. A symlink
inside the write scope that points at `.git/config` passes the first check
and fails the second; a `..` that climbs out passes neither.

**Refuse, never repair.** A path that is not plainly a path — a device name,
an alternate data stream, a trailing dot that Windows would strip, a `~` the
tool might expand, a drive-relative `C:foo` — is refused, not cleaned. Cleaning
turns an attempted escape into a silent write somewhere else.

**Deny matches wide; allow matches narrow.** Deny patterns are compared
case-insensitively on every platform and with `*` crossing `/`; allow
patterns are compared case-exactly. Each choice is the one that fails closed:
`.GIT/config` is still `.git/config` on Windows and macOS, and a write scope
of `src/**` does not admit `SRC/x.py` on Linux, where that is another file.

**Protected paths are code, not configuration.** The list below cannot be
narrowed by a spec, a workflow, or the policy file — all three of which it
protects, because a worker that can edit its own permissions has none.

Design: docs/design/lld/DES-AIDLC-V2-HARNESS-LLD.md §2.5, §2.6

Verifies: REQ-AIDLC-015, REQ-AIDLC-019, REQ-AIDLC-023
"""

from __future__ import annotations

import fnmatch
import os
import re
from dataclasses import dataclass
from itertools import pairwise
from pathlib import Path
from typing import Any

from aidlc.cli.orchestration import policy as pol


def always_deny() -> tuple[str, ...]:
    """The context assembler's ALWAYS_DENY — one list, not a copy that
    drifts. Imported on use so the hook's no-op path (no active run) does
    not pay for loading the registry and pack modules."""
    from aidlc.cli.agents.context import ALWAYS_DENY

    return tuple(ALWAYS_DENY)


# No write reaches these, whatever a spec, node, or policy file says.
PROTECTED_WRITE: tuple[str, ...] = (
    # The gates and the rules they enforce (ownership.PROTECTED).
    "aidlc/aidlc.config.toml", "aidlc/core/gates.yml",
    "aidlc/core/ownership.yml",
    # Git internals, including a worktree's `.git` pointer file.
    ".git", ".git/**", "**/.git", "**/.git/**",
    # Run state (the ledger this hook trusts) and sealed review records.
    "aidlc/.runs/**", "aidlc/reviews/**",
    # The inputs to this hook's own decisions.
    "aidlc/policy.yaml", "aidlc/templates/policies/**",
    "aidlc/agents/**", "aidlc/workflows/**",
    # The enforcement code itself, and the harness settings that wire it.
    "aidlc/cli/**", ".claude/**",
)

# Reads refused in addition to ALWAYS_DENY: harness settings (which may carry
# `env` secrets) and other agents' worktrees live under `.claude/`.
EXTRA_READ_DENY: tuple[str, ...] = (".claude/**",)

# Substrings that make a search filter suspect. A `Grep` whose `glob` names
# one of these is refused even when the directory itself is readable,
# because a filter is how a search is aimed at a file it may not read.
_SECRET_MARKERS = (".env", ".pem", ".key", "id_rsa", "secret", ".aws",
                   ".ssh", ".git", ".runs", ".claude", "credential")

READ_TOOLS: dict[str, tuple[str, ...]] = {
    # Claude tool -> AgentSpec tools, any one of which grants it (§2.5).
    "Read": ("read",),
    "Grep": ("read", "search"),
    "Glob": ("read", "search"),
}
WRITE_TOOLS: dict[str, str] = {
    # Claude tool -> the input field naming the file it writes.
    "Edit": "file_path",
    "Write": "file_path",
    "MultiEdit": "file_path",
    "NotebookEdit": "notebook_path",
}
# Tools with no effect outside the agent's own session. `StructuredOutput`
# is how a schema-bound agent returns its NODE_RESULT.
INERT_TOOLS = frozenset({"TodoWrite", "Skill", "ToolSearch",
                         "StructuredOutput"})
SPAWN_TOOLS = frozenset({"Agent", "Task"})
ORCHESTRATOR = "orchestrator"

AGENT_TYPE_PREFIX = "aidlc-"
AGENT_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")

# Windows names that open a device rather than a file, whatever the folder.
_RESERVED = frozenset({"CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$",
                       *(f"COM{i}" for i in range(10)),
                       *(f"LPT{i}" for i in range(10))})

_WINDOWS = os.name == "nt"


class PathRefused(ValueError):
    """A path that cannot be judged safely. Always a denial."""


# ---------------------------------------------------------------------------
# Verdicts
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Verdict:
    allowed: bool
    tool: str
    operation: str
    resource: str
    rule: str
    reason: str

    def to_payload(self) -> dict[str, Any]:
        return {"tool": self.tool, "operation": self.operation,
                "resource": self.resource[:512], "rule": self.rule,
                "reason": self.reason}


def _allow(tool: str, operation: str, resource: str, rule: str,
           reason: str = "") -> Verdict:
    return Verdict(True, tool, operation, resource, rule, reason)


def _deny(tool: str, operation: str, resource: str, rule: str,
          reason: str) -> Verdict:
    return Verdict(False, tool, operation, resource, rule, reason)


# ---------------------------------------------------------------------------
# Workspace and path normalization
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Workspace:
    """Where an agent's paths are judged from.

    `project` is the main working tree (where `aidlc/.runs/` lives).
    `worktree` is the agent's own registered git worktree, when it runs in
    one; its paths are relative to it, not to the project.
    """
    project: Path
    worktree: Path | None = None

    def bases(self, *, for_write: bool = False) -> tuple[Path, ...]:
        """Where a path may lie. An agent isolated in a worktree reads from
        it or the project, but writes only inside its own worktree — a
        write into the main tree would bypass the isolation it runs under."""
        if self.worktree is None:
            return (self.project,)
        return (self.worktree,) if for_write else (self.worktree, self.project)


def _read_gitdir(dot_git: Path) -> Path | None:
    """The `gitdir:` a worktree's `.git` file points at, or None."""
    try:
        if not dot_git.is_file() or dot_git.stat().st_size > 4096:
            return None
        text = dot_git.read_text(encoding="utf-8", errors="replace").strip()
    except OSError:
        return None
    if not text.startswith("gitdir:"):
        return None
    return Path(text[len("gitdir:"):].strip())


def find_checkout(start: Path) -> Path | None:
    """The nearest ancestor of `start` (inclusive) holding a `.git`."""
    for candidate in (start, *start.parents):
        if (candidate / ".git").exists():
            return candidate
    return None


def main_worktree(checkout: Path) -> Path:
    """The main working tree for `checkout`: itself, or — when `checkout` is a
    linked worktree whose `.git` file points into `<main>/.git/worktrees/` —
    that main tree. Run state lives only in the main tree."""
    gitdir = _read_gitdir(checkout / ".git")
    if gitdir is None:
        return checkout
    if not gitdir.is_absolute():
        gitdir = (checkout / gitdir)
    parts = gitdir.resolve().parts
    if len(parts) >= 3 and parts[-2] == "worktrees" and parts[-3] == ".git":
        return Path(*parts[:-3])
    return checkout


def workspace_for(project: Path, cwd: str | None) -> Workspace:
    """The agent's workspace: the project, plus the linked worktree `cwd`
    sits in when that worktree belongs to this project."""
    project = Path(os.path.realpath(project))
    if not cwd or not os.path.isabs(cwd):
        return Workspace(project)
    checkout = find_checkout(Path(os.path.realpath(cwd)))
    if checkout is None or _same(checkout, project):
        return Workspace(project)
    if _same(main_worktree(checkout), project):
        return Workspace(project, checkout)
    return Workspace(project)


def _same(a: Path, b: Path) -> bool:
    return os.path.normcase(str(a)) == os.path.normcase(str(b))


def _contained(candidate: str, base: Path) -> str | None:
    """`candidate` relative to `base` as a POSIX string, or None."""
    nb = os.path.normcase(str(base)).rstrip("\\/")
    nc = os.path.normcase(candidate)
    if nc == nb:
        return ""
    if not nc.startswith(nb + os.sep):
        return None
    rel = candidate[len(nb) + 1:]
    return rel.replace(os.sep, "/")


def _screen_raw(raw: Any) -> str:
    """Refuse anything that is not plainly a path. Returns it unchanged."""
    if not isinstance(raw, str) or not raw.strip():
        raise PathRefused("no path given")
    if len(raw) > 4096 or "\x00" in raw:
        raise PathRefused("path is too long or contains NUL")
    if any(ch in raw for ch in "$%`\n\r\t"):
        raise PathRefused("path contains a character a tool may expand")
    if _WINDOWS:
        if re.match(r"^[\\/]{2}[?.][\\/]", raw):
            raise PathRefused("device and verbatim paths are refused")
        if re.match(r"^[A-Za-z]:(?![\\/])", raw):
            raise PathRefused("drive-relative paths are refused")
        # A root-relative `\Users\x` is left alone: Task 72 recorded a real
        # agent using one, and joining it to the session directory gives it
        # that directory's drive — the one the harness process resolves
        # against. Containment is then checked like any other path.
        body = raw[2:] if re.match(r"^[A-Za-z]:", raw) else raw
        if ":" in body:
            raise PathRefused("alternate data streams are refused")
        parts = re.split(r"[\\/]+", body)
    else:
        if "\\" in raw:
            raise PathRefused("backslashes are refused in POSIX paths")
        parts = raw.split("/")
    for part in parts:
        if part in ("", ".", ".."):
            continue
        if part.startswith("~"):
            raise PathRefused("a `~` component may be expanded by the tool")
        if _WINDOWS:
            if part != part.rstrip(" ."):
                raise PathRefused(
                    f"component {part!r} ends in a dot or space, which "
                    "Windows strips — it names another file")
            if part.split(".")[0].rstrip().upper() in _RESERVED:
                raise PathRefused(f"{part!r} is a device name")
            if re.search(r"~\d", part):
                raise PathRefused(
                    f"{part!r} looks like an 8.3 short name, which can alias "
                    "a protected directory")
    return raw


def relative_forms(raw: Any, workspace: Workspace, cwd: str | None, *,
                   for_write: bool = False) -> tuple[str, ...]:
    """Both the lexical and the resolved workspace-relative forms of `raw`.

    Raises PathRefused when the path is malformed or either form lies
    outside the workspace.
    """
    text = _screen_raw(raw)
    path = Path(text)
    if not path.is_absolute():
        if not cwd or not os.path.isabs(cwd):
            raise PathRefused("relative path with no absolute working directory")
        path = Path(cwd) / path
    lexical = os.path.normpath(str(path))
    try:
        resolved = os.path.realpath(lexical)
    except (OSError, ValueError) as exc:
        raise PathRefused(f"cannot resolve: {exc}") from None

    forms: list[str] = []
    for label, candidate in (("as written", lexical), ("resolved", resolved)):
        rel = None
        for base in workspace.bases(for_write=for_write):
            rel = _contained(candidate, base)
            if rel is not None:
                break
        if rel is None:
            raise PathRefused(f"{label}, the path is outside the workspace")
        forms.append(rel)
    return tuple(dict.fromkeys(forms))


# ---------------------------------------------------------------------------
# Pattern matching
# ---------------------------------------------------------------------------


def deny_match(rel: str, patterns) -> str | None:
    """The deny pattern covering `rel`, matched wide: case-insensitive on
    every platform, `*` crossing `/`, a `dir/**` pattern also covering `dir`
    itself, and `**/x` also covering a top-level `x`."""
    path = rel.casefold()
    for raw in patterns:
        pattern = str(raw).replace("\\", "/").casefold()
        variants = {pattern}
        if pattern.startswith("**/"):
            variants.add(pattern[3:])
        for variant in list(variants):
            if variant.endswith("/**"):
                variants.add(variant[:-3])
        for variant in variants:
            if fnmatch.fnmatchcase(path, variant):
                return str(raw)
            if variant.endswith("/**") and path.startswith(variant[:-2]):
                return str(raw)
    return None


def allow_match(rel: str, patterns) -> str | None:
    """The allow pattern admitting `rel`, matched narrow: case-exact.
    Otherwise the same shape rules as `ownership.covers`, so the hook and
    the runner's after-the-fact check agree on what a scope means."""
    for raw in patterns:
        pattern = str(raw).replace("\\", "/")
        if fnmatch.fnmatchcase(rel, pattern):
            return pattern
        if pattern.startswith("**/") and fnmatch.fnmatchcase(rel, pattern[3:]):
            return pattern
        if pattern.endswith("/**") and not any(c in pattern[:-3] for c in "*?[") \
                and rel.startswith(pattern[:-2]):
            return pattern
    return None


# ---------------------------------------------------------------------------
# The agent's context
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class AgentContext:
    """Everything a decision may depend on. Built by the hook."""
    agent_id: str
    workspace: Workspace
    cwd: str | None
    policy_file: pol.PolicyFile = pol.EMPTY_POLICY
    # Bound agents only.
    spec: Any = None                     # AgentSpec
    node: Any = None                     # schema.Node
    adjacent_nodes: frozenset[str] = frozenset()
    adjacent_agents: frozenset[str] = frozenset()
    test_paths_locked: bool = False      # a repair without `## Test Modification:`
    test_paths: tuple[str, ...] = ()
    unbound_reason: str = ""

    @property
    def bound(self) -> bool:
        return self.spec is not None and self.node is not None

    def read_deny(self) -> tuple[str, ...]:
        spec_deny = tuple(self.spec.permissions.deny) if self.spec else ()
        return (*always_deny(), *EXTRA_READ_DENY, *spec_deny,
                *self.policy_file.deny)

    def write_deny(self) -> tuple[str, ...]:
        return (*PROTECTED_WRITE, *self.read_deny())


# ---------------------------------------------------------------------------
# Deciding
# ---------------------------------------------------------------------------


def decide(tool: str, tool_input: Any, ctx: AgentContext) -> Verdict:
    """May this agent make this tool call? Never raises: a malformed input
    is a denial with its reason."""
    if not isinstance(tool, str) or not tool:
        return _deny(str(tool), "unknown", "", "malformed", "no tool name")
    if not isinstance(tool_input, dict):
        return _deny(tool, "unknown", "", "malformed",
                     "tool_input is not an object")
    try:
        return _decide(tool, tool_input, ctx)
    except PathRefused as exc:
        return _deny(tool, _operation(tool), _resource(tool, tool_input),
                     "path-refused", str(exc))
    except Exception as exc:
        return _deny(tool, _operation(tool), _resource(tool, tool_input),
                     "internal-error",
                     f"{type(exc).__name__}: {exc}; denied rather than "
                     "guessed")


def _operation(tool: str) -> str:
    if tool in READ_TOOLS:
        return "read-file" if tool == "Read" else "search"
    if tool in WRITE_TOOLS:
        return "write-file"
    if tool in ("Bash", "PowerShell"):
        return "run-command"
    if tool == "WebFetch":
        return "fetch-url"
    if tool == "SendMessage":
        return "send-message"
    if tool in SPAWN_TOOLS:
        return "spawn-agent"
    return "unmapped"


def _resource(tool: str, tool_input: dict) -> str:
    for key in ("file_path", "notebook_path", "path", "command", "url", "to",
                "recipient", "pattern", "subagent_type"):
        value = tool_input.get(key)
        if isinstance(value, str) and value:
            return value
    return ""


def _decide(tool: str, tool_input: dict, ctx: AgentContext) -> Verdict:
    if tool in INERT_TOOLS:
        return _allow(tool, "inert", "", "inert-tool",
                      "no effect outside the agent's own session")
    if tool in READ_TOOLS:
        return _decide_read(tool, tool_input, ctx)
    if not ctx.bound:
        return _deny(tool, _operation(tool), _resource(tool, tool_input),
                     "unattributed",
                     "this agent is not bound to a node of the active run "
                     f"({ctx.unbound_reason or 'no run header and no claim'}); "
                     "only reads and the claim command are allowed")
    if tool in WRITE_TOOLS:
        return _decide_write(tool, tool_input, ctx)
    if tool == "Bash":
        return _decide_bash(tool_input, ctx)
    if tool == "WebFetch":
        return _decide_fetch(tool_input, ctx)
    if tool == "SendMessage":
        return _decide_message(tool_input, ctx)
    if tool in SPAWN_TOOLS:
        if ctx.spec.role == "planner":
            return _allow(tool, "spawn-agent", _resource(tool, tool_input),
                          "planner-may-spawn")
        return _deny(tool, "spawn-agent", _resource(tool, tool_input),
                     "spawn-not-planner",
                     f"{ctx.spec.id} has role {ctx.spec.role!r}; only a "
                     "planner may start subagents")
    return _deny(tool, "unmapped", _resource(tool, tool_input),
                 "unmapped-tool",
                 f"{tool!r} has no AIDLC mapping (Harness LLD §2.5); an "
                 "unmapped tool is denied, not passed through")


def _holds(ctx: AgentContext, grants: tuple[str, ...]) -> bool:
    return ctx.spec is None or bool(set(grants) & set(ctx.spec.permissions.tools))


def _decide_read(tool: str, tool_input: dict, ctx: AgentContext) -> Verdict:
    operation = _operation(tool)
    if ctx.bound and not _holds(ctx, READ_TOOLS[tool]):
        return _deny(tool, operation, _resource(tool, tool_input),
                     "tool-not-granted",
                     f"{ctx.spec.id} holds none of {list(READ_TOOLS[tool])}")
    deny = ctx.read_deny()
    if tool == "Read":
        target = tool_input.get("file_path")
        for rel in relative_forms(target, ctx.workspace, ctx.cwd):
            hit = deny_match(rel, deny)
            if hit:
                return _deny(tool, operation, rel, f"deny {hit}",
                             f"{rel!r} is covered by deny rule {hit!r}")
        return _allow(tool, operation, str(target), "read-allowed")

    # Grep / Glob: a directory (default: the working directory) and a filter.
    directory = tool_input.get("path") or ctx.cwd
    forms = relative_forms(directory, ctx.workspace, ctx.cwd)
    for rel in forms:
        hit = deny_match(rel, deny)
        if hit:
            return _deny(tool, operation, rel, f"deny {hit}",
                         f"{rel!r} is covered by deny rule {hit!r}")
    # Grep's `pattern` is a regex over content; its path filter is `glob`.
    # Glob's `pattern` is itself the path filter.
    flt_key = "pattern" if tool == "Glob" else "glob"
    for flt in (tool_input.get(flt_key),):
        if flt is None:
            continue
        if not isinstance(flt, str):
            return _deny(tool, operation, "", "malformed",
                         "search filter is not a string")
        norm = flt.replace("\\", "/")
        if norm.startswith(("/", "~")) or re.match(r"^[A-Za-z]:", norm) \
                or ".." in norm.split("/"):
            return _deny(tool, operation, flt, "filter-escapes",
                         "a search filter must be relative and stay inside "
                         "the directory searched")
        lowered = norm.casefold()
        marker = next((m for m in _SECRET_MARKERS if m in lowered), None)
        if marker:
            return _deny(tool, operation, flt, "filter-targets-secret",
                         f"the filter names {marker!r}, a shape this agent "
                         "may not read")
        for rel in forms:
            pseudo = f"{rel}/{norm}" if rel else norm
            hit = deny_match(pseudo, deny)
            if hit:
                return _deny(tool, operation, pseudo, f"deny {hit}",
                             f"the filter reaches deny rule {hit!r}")
    return _allow(tool, operation, forms[0] or ".", "search-allowed")


def _decide_write(tool: str, tool_input: dict, ctx: AgentContext) -> Verdict:
    target = tool_input.get(WRITE_TOOLS[tool])
    if "write" not in ctx.spec.permissions.tools:
        return _deny(tool, "write-file", str(target or ""), "tool-not-granted",
                     f"{ctx.spec.id} does not hold 'write'")
    if not ctx.node.write_scope:
        return _deny(tool, "write-file", str(target or ""), "node-read-only",
                     f"node {ctx.node.id!r} declares no write scope")
    forms = relative_forms(target, ctx.workspace, ctx.cwd, for_write=True)
    deny = ctx.write_deny()
    for rel in forms:
        if rel == "":
            return _deny(tool, "write-file", rel, "not-a-file",
                         "the workspace root is not a file")
        hit = deny_match(rel, deny)
        if hit:
            rule = ("protected" if deny_match(rel, PROTECTED_WRITE)
                    else f"deny {hit}")
            return _deny(tool, "write-file", rel, rule,
                         f"{rel!r} is covered by {hit!r}; this path governs "
                         "the run or holds secrets and no worker may write it")
        if ctx.test_paths_locked and allow_match(rel, ctx.test_paths):
            return _deny(tool, "write-file", rel, "repair-test-path",
                         "a repair attempt may not modify tests unless the "
                         "task carries a `## Test Modification:` block")
        node_hit = allow_match(rel, ctx.node.write_scope)
        if node_hit is None:
            return _deny(tool, "write-file", rel, "outside-node-scope",
                         f"{rel!r} is outside node {ctx.node.id!r}'s write "
                         f"scope {list(ctx.node.write_scope)}")
        spec_hit = allow_match(rel, ctx.spec.permissions.write_scope)
        if spec_hit is None:
            return _deny(tool, "write-file", rel, "outside-agent-scope",
                         f"{rel!r} is outside {ctx.spec.id}'s write scope "
                         f"{list(ctx.spec.permissions.write_scope)}")
    return _allow(tool, "write-file", forms[-1], "write-in-scope")


def _decide_bash(tool_input: dict, ctx: AgentContext) -> Verdict:
    command = tool_input.get("command")
    if not isinstance(command, str) or not command.strip():
        return _deny("Bash", "run-command", "", "malformed", "no command")
    kinds = [kind for kind, grant in (("test", "run-tests"),
                                      ("build", "run-build"))
             if grant in ctx.spec.permissions.tools]
    if not kinds:
        return _deny("Bash", "run-command", command, "tool-not-granted",
                     f"{ctx.spec.id} holds neither 'run-tests' nor "
                     "'run-build'")
    argv = pol.split_command(command)
    if argv is None:
        # Task 137: say what to do instead, or an agent may give up and
        # return nothing.
        return _deny("Bash", "run-command", command, "not-a-literal-command",
                     "the command contains shell metacharacters or does not "
                     "tokenize; only a literal command line is allowed. Run "
                     "it again as one literal command line, in the working "
                     "directory you start in, with no `cd`, `&&`, `;`, pipe "
                     "or redirection")
    for kind in kinds:
        prefix = pol.command_matches(command, ctx.policy_file.commands(kind))
        if prefix:
            refused = _argument_problem(argv[len(prefix.split()):], ctx)
            if refused:
                return _deny("Bash", f"run-{kind}", command,
                             "argument-refused", refused)
            return _allow("Bash", f"run-{kind}", command,
                          f"commands.{kind}: {prefix}")
    allowed = [" ".join(p) for kind in kinds
               for p in ctx.policy_file.commands(kind)]
    return _deny("Bash", "run-command", command, "command-not-allowed",
                 f"the command matches no allowed prefix in "
                 f"{ctx.policy_file.source} ({allowed or 'none configured'})")


def _path_like(token: str) -> bool:
    return ("/" in token or "\\" in token or token.startswith(".")
            or bool(re.match(r"^[A-Za-z]:", token)))


def _argument_problem(args: tuple[str, ...], ctx: AgentContext) -> str:
    """Why an allowed command's arguments are refused, or "".

    An allowed prefix still takes arguments, and some arguments write:
    `pytest --basetemp=.git` empties the directory it names, and
    `--junitxml=aidlc/aidlc.config.toml` overwrites the file. Every
    path-shaped argument (and every `--opt=value` value) must therefore lie
    inside the workspace and outside the protected and denied paths. This
    closes argument injection against the protected list; it does not
    confine what the tests themselves do (see the task's residual risks).
    """
    for token in args:
        # `--opt=value` and `key=value` (pytest's `-o cache_dir=.git`)
        # both carry a value that may be a path.
        value = token.split("=", 1)[1] if "=" in token else None
        if token.startswith("-"):
            candidates = [value] if value is not None else []
        else:
            candidates = [token] + ([value] if value is not None else [])
        for candidate in candidates:
            candidate = candidate.split("::", 1)[0]     # pytest node ids
            if not candidate or not _path_like(candidate):
                continue
            try:
                forms = relative_forms(candidate, ctx.workspace, ctx.cwd)
            except PathRefused as exc:
                return f"argument {token!r}: {exc}"
            for rel in forms:
                hit = deny_match(rel, ctx.write_deny())
                if hit:
                    return (f"argument {token!r} reaches {rel!r}, covered by "
                            f"{hit!r}")
    return ""


def _decide_fetch(tool_input: dict, ctx: AgentContext) -> Verdict:
    url = tool_input.get("url")
    if "network" not in ctx.spec.permissions.tools:
        return _deny("WebFetch", "fetch-url", str(url or ""),
                     "tool-not-granted", f"{ctx.spec.id} does not hold 'network'")
    if not isinstance(url, str):
        return _deny("WebFetch", "fetch-url", "", "malformed", "no url")
    ok, reason = pol.host_allowed(url, ctx.policy_file.hosts)
    if not ok:
        return _deny("WebFetch", "fetch-url", url, "host-not-allowed", reason)
    return _allow("WebFetch", "fetch-url", url, "host-allowed", reason)


def message_recipient(tool_input: dict) -> str | None:
    for key in ("to", "recipient"):
        value = tool_input.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return None


def _decide_message(tool_input: dict, ctx: AgentContext) -> Verdict:
    recipient = message_recipient(tool_input)
    if recipient is None:
        return _deny("SendMessage", "send-message", "", "malformed",
                     "no recipient")
    if not (recipient == ORCHESTRATOR or recipient in ctx.adjacent_nodes
            or recipient in ctx.adjacent_agents):
        return _deny("SendMessage", "send-message", recipient,
                     "recipient-not-adjacent",
                     f"{recipient!r} is neither {ORCHESTRATOR!r} nor a node "
                     f"adjacent to {ctx.node.id!r} "
                     f"({sorted(ctx.adjacent_nodes) or 'none'})")
    body = " ".join(str(v) for v in tool_input.values() if isinstance(v, str))
    safe, _detections = pol.is_safe_to_send(body)
    if not safe:
        return _deny("SendMessage", "send-message", recipient,
                     "exfiltration",
                     "the message carries credential-shaped content")
    return _allow("SendMessage", "send-message", recipient, "adjacent")


# ---------------------------------------------------------------------------
# The claim command (Harness LLD §3.2 fallback)
# ---------------------------------------------------------------------------

_PYTHONS = frozenset({"python", "python3", "py"})
_SCRIPTS = frozenset({"aidlc/cli", "./aidlc/cli"})
SELF_AGENT = "self"


@dataclass(frozen=True)
class ClaimCommand:
    run_id: str
    node_id: str
    attempt: int
    agent: str                  # a harness agent id, or SELF_AGENT


def parse_claim(command: Any) -> ClaimCommand | None:
    """`python aidlc/cli run claim <run> <node> <attempt> --agent <id>`, or
    None. Exact shape only: one extra token and it is an ordinary Bash
    command again, judged by the command allowlist."""
    if not isinstance(command, str):
        return None
    argv = pol.split_command(command)
    if argv is None or len(argv) != 9:
        return None
    py, script, run, claim, run_id, node_id, attempt, flag, agent = argv
    if (py not in _PYTHONS or script not in _SCRIPTS or run != "run"
            or claim != "claim" or flag != "--agent"):
        return None
    if not re.fullmatch(r"[1-9][0-9]{0,3}", attempt):
        return None
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}", run_id):
        return None
    if not re.fullmatch(r"[a-z][a-z0-9-]{0,63}", node_id):
        return None
    if agent != SELF_AGENT and not AGENT_ID_RE.match(agent):
        return None
    return ClaimCommand(run_id, node_id, int(attempt), agent)


def claim_command(run_id: str, node_id: str, attempt: int,
                  agent: str = SELF_AGENT) -> str:
    """The exact command a compiled node prompt tells an agent to run."""
    return f"python aidlc/cli run claim {run_id} {node_id} {attempt} --agent {agent}"


# ---------------------------------------------------------------------------
# The main-session guard (Task 112, ADR-008 decision 4)
# ---------------------------------------------------------------------------
#
# A human approval is the human's to make. In every session, whether or not
# a run is active, the agent is denied the commands that create or seal one
# and any hand-written file under the review records; the human runs them
# with `!` or in their own terminal.
#
# The rule is deliberately blunt, because a guard that parses a shell
# command can be put out of step with the shell, and each round of review
# found a way. So nothing is parsed, and no program path or option is read.
# The `review` and `run` parsers take no options of their own and refuse an
# abbreviated action, so every invocation of a human-only command holds a
# command word and then one of its actions: `review approve`, `review
# attest`, `review init`, `review finalize`, `run approve`, or `run answer`.
# A shell command whose words hold a word that is, or as a glob could
# match, a command word and, anywhere in it — before or after, since a
# pipe into `xargs` reorders them — a word that is or could match one of
# its actions is denied, in any quotes. Whatever lies between may be
# something the shell drops (a redirection, an empty expansion), so it is
# not read. One glob word counts as both only where the command sets the
# order its matches come in (`GLOBSORT`, a zsh sort qualifier), so `ls *`
# denies nothing; where the command turns on zsh's EXTENDED_GLOB, its
# operators (`~`, `^`, `#`) make a word count as any word. `review init`
# drafts only a human record and `review finalize` seals only as a human,
# so neither is read further. `review attest` does not exist yet (Task
# 125); it is denied ahead of it.
#
# The words are read once the characters that only join a word are deleted
# — quote marks and the escapes of bash, PowerShell, and cmd — so
# `appro""ve` reads as `approve`; and again with the simple expansions
# deleted too ($NAME, ${...}, $(...), `...`, %NAME%), since an empty one
# vanishes from the command the shell runs. Each word's brace groups are
# expanded as bash expands them (`{appro,x}ve` makes `approve xve`); a word
# holding a glob character counts as every word it could match, a bracket
# expression as any characters (`appro?e`, `appro[[:alpha:]]e`); and each
# reading is read again as globs, a bracket expression touching a word and
# each extglob or zsh glob group read as `*` (`appro(v|x)e`), and again
# with every word split at its commas, as PowerShell passes each element of
# `review,approve` as its own argument. Reading more only denies more. The
# cost is that prose naming those commands cannot travel inside a shell
# command line, and neither can a glob beside an action word (`rm * && git
# init`): it goes through the editor tools, a file (`git commit -F`), or
# two commands. What is left is a command the shell assembles at run time
# — from a variable's value, a nested or quoted substitution, an escape
# code, an alias, a generated script, or names drawn from the file system
# (a glob or a listing into `xargs` over files the agent created, in any
# glob syntax, flag, or order; accepted by the maintainer on 2026-10-11,
# so the glob reading here is defence in depth, not a boundary) —
# the residual risk ADR-008 accepts (docs/operations/review-loop.md).

SHELL_TOOLS = frozenset({"Bash", "PowerShell"})
EDIT_TOOLS = frozenset({"Write", "Edit", "MultiEdit", "NotebookEdit"})

# Each human-only command word, with its actions.
_HUMAN_COMMANDS = (("review", ("approve", "attest", "init", "finalize")),
                   ("run", ("approve", "answer")))
# Quote marks (with the `$` of `$'...'` and `$"..."`) and the escape
# characters of bash (`\`), PowerShell (`), and cmd (^).
_JOINERS_RE = re.compile(r"\$(?=[\"'])|[\"'`\\^]")
_EXPANSIONS_RE = re.compile(
    r"\$\{[^{}]*\}|\$\([^()]*\)|`[^`]*`|\$(?:[A-Za-z_]\w*|[0-9@*#?$!-])"
    r"|%[A-Za-z_]\w*%")
# A glob group: bash's extglob `@(..)`, `+(..)`, `!(..)`, `?(..)`, `*(..)`,
# and zsh's `appro(v|x)e`. Not `$(..)`, a substitution.
_GLOB_GROUP_RE = re.compile(r"(?:[@+!?*]|(?<=[\w\]-]))\([^()]*\)")
# Where a word ends: whitespace and the shell's operators.
_WORD_BREAK_RE = re.compile(r"[\s;&|()<>]+")
# The body of a sequence expression: `{a..e}`, `{1..9..2}`.
_SEQUENCE_RE = re.compile(r"([A-Za-z]|-?\d+)\.\.([A-Za-z]|-?\d+)(?:\.\.-?\d+)?")
# A zsh glob qualifier, which sorts a glob's matches when it holds `o` or
# `O` (`*(On)`, `*(e|w)(.om)`); bash's GLOBSORT does the same. The group is
# found whole and then searched, and a bracket body below is bounded, so
# each is linear in the text.
_QUALIFIER_RE = re.compile(r"(?<=[^\s;&|(<>$])\(([^()]*)\)")
# A bracket expression that touches a word, which may hold a quoted break
# (`appro[" "v]e`) or a class (`[[:alpha:]]`); the glob reading reads it as `*`.
_BRACKET_SPAN_RE = re.compile(
    r"(?<=[^\s;&|()<>])\[[^\]]{0,64}\]+|\[[^\]]{0,64}\]+(?=[^\s;&|()<>])")
# A command that turns on zsh's EXTENDED_GLOB (zsh ignores case and
# underscores in an option's name, so they are deleted before this is
# looked for), and, under it, a word holding `^` (negation), read before
# cmd's escapes are deleted.
_EXTENDED_GLOB_RE = re.compile(r"extendedglob")
_SHELL_WORD_RE = re.compile(r"[^\s;&|()<>]+")
# Past this many words added by brace expansion, or this many characters
# of braced words read, a command is denied unread; past this many rounds,
# nested groups are left as they are.
_MAX_WORDS = 65536
_MAX_READ = 2_000_000
_MAX_NESTING = 64


def _innermost_first(pattern: re.Pattern, replacement: str, text: str) -> str:
    """`text` with `pattern` replaced until nothing changes, so nested groups
    go from the innermost out."""
    for _ in range(_MAX_NESTING):
        replaced = pattern.sub(replacement, text)
        if replaced == text:
            break
        text = replaced
    return text


def _readings(command: str, *, extended: bool = False) -> list[str]:
    """The texts the guard reads. The command with line continuations joined
    and the joining characters deleted; the same with the simple expansions
    deleted first; and each of those read as globs, with each glob group
    read as `*`, and once more with each bracket expression touching a
    word read as `*` too (apart, as it may span what is not one word) —
    with `extended` (zsh's EXTENDED_GLOB) a word holding `^` as well.
    Nothing is parsed."""
    command = re.sub(r"\\\r?\n", "", command)
    readings = []
    for text in (command, _EXPANSIONS_RE.sub("", command)):
        joined = _JOINERS_RE.sub("", text)
        if extended:
            text = _SHELL_WORD_RE.sub(
                lambda found: "*" if "^" in found.group() else found.group(), text)
        globbed = _JOINERS_RE.sub("", text)
        readings += [joined, _innermost_first(_GLOB_GROUP_RE, "*", globbed),
                     _innermost_first(_GLOB_GROUP_RE, "*",
                                      _BRACKET_SPAN_RE.sub("*", globbed))]
    return readings


def _sequence(first: str, last: str) -> list[str]:
    """A sequence expression's words: each character from one end to the
    other, or, for numbers (which spell no letter), the two ends."""
    if len(first) == len(last) == 1 and first.isalpha() and last.isalpha():
        step = 1 if first <= last else -1
        return [chr(c) for c in range(ord(first), ord(last) + step, step)]
    return [first, last]


def _brace_group(word: str) -> tuple[int, int, list[str]] | None:
    """The brace group bash expands first in `word`, as (start, end,
    alternatives): the leftmost-opening group that holds a top-level comma
    (its body split there) or a sequence. A brace with no partner, or a
    group that is neither, is passed over, as bash passes it over."""
    opened: list[tuple[int, list[int]]] = []
    best: tuple[int, int, list[int]] | None = None
    for i, char in enumerate(word):
        if char == "{":
            opened.append((i, []))
        elif char == "," and opened:
            opened[-1][1].append(i)
        elif char == "}" and opened:
            start, commas = opened.pop()
            if best is not None and best[0] < start:
                continue
            if commas or _SEQUENCE_RE.fullmatch(word, start + 1, i):
                best = (start, i, commas)
    if best is None:
        return None
    start, end, commas = best
    if not commas:
        sequence = _SEQUENCE_RE.fullmatch(word, start + 1, end)
        assert sequence is not None     # a sequence chose this group
        return start, end, _sequence(sequence.group(1), sequence.group(2))
    cuts = [start, *commas, end]
    return start, end, [word[a + 1:b] for a, b in pairwise(cuts)]


def _words(text: str, *, split_commas: bool = False) -> list[str] | None:
    """The words the shell may make of `text`, in order — split at
    whitespace and operators, each brace group expanded leftmost first, as
    bash does, and with `split_commas` each word split at its commas — or
    None when that grows past _MAX_WORDS or _MAX_READ."""
    words: list[str] = []
    grown = read = 0
    for word in _WORD_BREAK_RE.split(text):
        pending = [word] if word else []
        while pending:
            current = pending.pop()
            group = None
            if "{" in current:
                read += len(current)
                group = _brace_group(current)
            if group is None:
                # Bash drops an empty word a group makes.
                parts = current.split(",") if split_commas else [current]
                words.extend(part for part in parts if part)
            else:
                start, end, parts = group
                grown += len(parts) - 1
                pending.extend(current[:start] + part + current[end + 1:]
                               for part in reversed(parts))
            if grown > _MAX_WORDS or read > _MAX_READ:
                return None
    return words


def _may_be(name: str, word: str, extended: bool = False) -> bool:
    """Whether `word` is `name`, or a glob that could match it. Everything
    from a word's first `[` to its last `]` counts as any characters: a
    bracket expression may hold classes (`[[:alpha:]]`), and its `^` or `!`
    may have been read as an escape and deleted."""
    word = word.lower()
    if extended and any(c in word for c in "*?[#~"):
        return True     # zsh's EXTENDED_GLOB: flags, exclusion, repetition
    if not any(c in word for c in "*?["):
        return word == name
    first, last = word.find("["), word.rfind("]")
    if 0 <= first < last:
        word = word[:first] + "*" + word[last + 1:]
    # A `[` left has no partner: a literal one, as in the shell (and fnmatch
    # need not look ahead for a `]` from each of them).
    return fnmatch.fnmatchcase(name, word.replace("[", "[[]"))


def _human_pair(words: list[str], *, ordered: bool = False,
                extended: bool = False) -> str | None:
    """The first human-only command the words could spell: a word that is,
    or could match, a command word, and anywhere else a word that is, or
    could match, one of its actions. With `ordered` (the command sets the
    order a glob's matches come in) one glob word may be both."""
    names = {name for command, actions in _HUMAN_COMMANDS
             for name in (command, *actions)}
    seen: dict[str, list[int]] = {name: [] for name in names}
    for i, word in enumerate(words):
        for name in names:
            if len(seen[name]) < 2 and _may_be(name, word, extended):
                seen[name].append(i)
    for command, actions in _HUMAN_COMMANDS:
        for action in actions:
            if any(ordered or c != a for c in seen[command] for a in seen[action]):
                return f"{command} {action}"
    return None


def _denial_text(words: str) -> str:
    return (f"`{words}` names, or may expand to, a command that creates or "
            "seals a human approval, which an AI agent never runs. Ask the "
            "human to run the command themselves: "
            "`! <the command>` in Claude Code, or in their own terminal "
            "(ADR-008 decision 4). Text that only mentions such a command "
            "goes through the editor tools or a file, never a shell command "
            "line.")


_TOO_LARGE = ("this command's brace expansion is larger than the "
              "human-approval guard can judge, so it is denied (ADR-008 "
              "decision 4). Split it, or put it in a script file.")


def _command_denial(command: str) -> str | None:
    # Whether the command turns on EXTENDED_GLOB or orders a glob's matches
    # is read from every reading, its brace groups expanded too.
    texts = _readings(command)
    for text in list(texts):
        words = _words(text)
        if words is None:
            return _TOO_LARGE
        texts.append(" ".join(words))
    extended = any(_EXTENDED_GLOB_RE.search(text.replace("_", "").lower())
                   for text in texts)
    ordered = any("GLOBSORT" in text or any(
        "o" in found.group(1).lower() for found in _QUALIFIER_RE.finditer(text))
        for text in texts)
    for text in _readings(command, extended=extended):
        for split_commas in (False, True) if "," in text else (False,):
            words = _words(text, split_commas=split_commas)
            if words is None:
                return _TOO_LARGE
            pair = _human_pair(words, ordered=ordered, extended=extended)
            if pair:
                return _denial_text(pair)
    return None


def human_approval_denial(tool: Any, tool_input: Any, project: Path,
                          reviews: Path) -> str | None:
    """Why the agent may not make this call, or None (Task 112).

    `reviews` is the review-record directory. A shell command whose text
    holds `review approve`, `review attest`, `review init`, `review
    finalize`, `run approve`, or `run answer` — a command word and, in either
    order, one of its actions — and any edit-class write under `reviews`, is
    denied.
    """
    if not isinstance(tool_input, dict):
        return None
    if tool in SHELL_TOOLS:
        command = tool_input.get("command")
        return _command_denial(command) if isinstance(command, str) else None
    if tool in EDIT_TOOLS:
        raw = tool_input.get("file_path") or tool_input.get("notebook_path")
        if not isinstance(raw, str) or not raw:
            return None
        path = Path(raw)
        path = path if path.is_absolute() else project / path
        target = os.path.normcase(os.path.realpath(path))
        base = os.path.normcase(os.path.realpath(reviews))
        if target == base or target.startswith(base + os.sep):
            return (f"{raw} is a review record; an AI agent never writes one by "
                    "hand. `aidlc review run` writes an AI review, and a human "
                    "approval is the human's to make (ADR-008 decision 4)")
    return None


# ---------------------------------------------------------------------------
# The run header (Harness LLD §3.2)
# ---------------------------------------------------------------------------

HEADER_RE = re.compile(
    r"^AIDLC-RUN (?P<run>[A-Za-z0-9][A-Za-z0-9._-]{0,127}) "
    r"NODE (?P<node>[a-z][a-z0-9-]{0,63}) "
    r"ATTEMPT (?P<attempt>[1-9][0-9]{0,3})\s*$")


@dataclass(frozen=True)
class Header:
    run_id: str
    node_id: str
    attempt: int


def parse_header(prompt: Any) -> Header | None:
    """The `AIDLC-RUN <run> NODE <node> ATTEMPT <n>` header, which must be
    the prompt's first non-blank line. Anywhere else it is text the agent
    may have been shown, not a header it was given."""
    if not isinstance(prompt, str):
        return None
    for line in prompt.splitlines():
        if not line.strip():
            continue
        m = HEADER_RE.match(line.strip())
        return Header(m["run"], m["node"], int(m["attempt"])) if m else None
    return None


# A Workflow-spawned agent's transcript (Task 86; harness profile
# `workflow.request_banner`, `workflow.task_banner`, `workflow.task_indent`,
# recorded 2026-09-30). Turn 1 relays the human's command under
# REQUEST_BANNER; turn 2 is the script's prompt under TASK_BANNER, every line
# indented by TASK_INDENT. The harness writes both banners; AIDLC compiled
# the prompt, whose first line is the header. A test pins these against the
# profile.
WORKFLOW_REQUEST_BANNER = "[Workflow harness — user request]"
WORKFLOW_TASK_BANNER = "[Workflow harness — computed task]"
WORKFLOW_TASK_INDENT = "  "


def parse_workflow_header(turns: Any) -> Header | None:
    """The run header of a Workflow agent, from its harness-framed turns.

    `turns` are the texts of the user turns the harness wrote before the
    agent's first message (hook.py collects them; tool results and `isMeta`
    turns are never among them). The FIRST turn whose first line begins with
    the exact computed-task banner decides — no later turn is a fallback.
    Its header is the first non-empty line after the banner line, with
    exactly the harness's two-space indent removed and nothing else
    stripped. The relayed-request turn opens with the other banner, so it is
    never read.
    """
    if not isinstance(turns, (list, tuple)):
        return None
    for text in turns:
        if not isinstance(text, str):
            continue
        lines = text.split("\n")
        if not lines[0].startswith(WORKFLOW_TASK_BANNER):
            continue
        for line in lines[1:]:
            if not line.strip():
                continue
            if not line.startswith(WORKFLOW_TASK_INDENT):
                return None
            rest = line[len(WORKFLOW_TASK_INDENT):]
            m = HEADER_RE.match(rest)
            if m is None:
                return None
            header = Header(m["run"], m["node"], int(m["attempt"]))
            # Exactly the compiled line: no trailing whitespace of any kind.
            canonical = (f"AIDLC-RUN {header.run_id} NODE {header.node_id} "
                         f"ATTEMPT {header.attempt}")
            return header if rest == canonical else None
        return None
    return None


# ---------------------------------------------------------------------------
# The headless subject (Task 77, Harness LLD §2.7.1)
# ---------------------------------------------------------------------------

# Set by the headless Claude executor in the environment of the `claude -p`
# process it starts, and so in the environment of every hook that process
# runs. The model cannot change its harness's environment — its tools run in
# child processes — so the value is the runner's statement of which node
# attempt this session is, not the agent's. It selects; the ledger decides
# (hook.py checks it against the running attempt before trusting it).
SUBJECT_ENV = "AIDLC_HOOK_SUBJECT"

SUBJECT_RE = re.compile(
    r"^(?P<run>[A-Za-z0-9][A-Za-z0-9._-]{0,127}):"
    r"(?P<node>[a-z][a-z0-9-]{0,63}):"
    r"(?P<attempt>[1-9][0-9]{0,3}):"
    r"(?P<agent>[a-z][a-z0-9-]{0,63})")


@dataclass(frozen=True)
class Subject:
    run_id: str
    node_id: str
    attempt: int
    agent: str                  # the AgentSpec id the runner routed

    def value(self) -> str:
        return f"{self.run_id}:{self.node_id}:{self.attempt}:{self.agent}"


def parse_subject(raw: Any) -> Subject | None:
    """`<run>:<node>:<attempt>:<agent>`, exactly, or None. Nothing is
    stripped or repaired: a value the runner did not write is refused."""
    if not isinstance(raw, str):
        return None
    # fullmatch: `$` alone would accept a trailing newline.
    m = SUBJECT_RE.fullmatch(raw)
    if m is None:
        return None
    return Subject(m["run"], m["node"], int(m["attempt"]), m["agent"])


def adjacent_nodes(workflow, node_id: str) -> frozenset[str]:
    upstream = set(workflow.dependencies(node_id))
    downstream = {n.id for n in workflow.nodes
                  if node_id in workflow.dependencies(n.id)}
    return frozenset(upstream | downstream)


__all__ = [
    "AGENT_ID_RE",
    "AGENT_TYPE_PREFIX",
    "EDIT_TOOLS",
    "EXTRA_READ_DENY",
    "INERT_TOOLS",
    "ORCHESTRATOR",
    "PROTECTED_WRITE",
    "READ_TOOLS",
    "SELF_AGENT",
    "SHELL_TOOLS",
    "SPAWN_TOOLS",
    "SUBJECT_ENV",
    "WORKFLOW_REQUEST_BANNER",
    "WORKFLOW_TASK_BANNER",
    "WORKFLOW_TASK_INDENT",
    "WRITE_TOOLS",
    "AgentContext",
    "ClaimCommand",
    "Header",
    "PathRefused",
    "Subject",
    "Verdict",
    "Workspace",
    "adjacent_nodes",
    "allow_match",
    "always_deny",
    "claim_command",
    "decide",
    "deny_match",
    "find_checkout",
    "human_approval_denial",
    "main_worktree",
    "message_recipient",
    "parse_claim",
    "parse_header",
    "parse_subject",
    "parse_workflow_header",
    "relative_forms",
    "workspace_for",
]
