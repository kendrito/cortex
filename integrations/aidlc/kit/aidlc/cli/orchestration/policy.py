"""Least-privilege policy — tools, data, and connections.

Deny by default. A permission that is missing, ambiguous, or wider than what
was granted is refused, and the refusal says which rule refused it.

Three rules, in the order they are evaluated:

**Deny wins.** Always evaluated after every allow. An allow rule that
accidentally widens a scope is a mistake; a deny rule that stops it is the
correction, and the correction has to be last to work.

**Ambiguity is denial.** Where a rule could plausibly mean two things, it means
the narrower one. The failure mode of the opposite convention is a permission
nobody intended to grant, discovered after it was used.

**Brokered, never handed over.** An agent asks for an *operation*; it never
receives a reusable credential. A token that reaches a worker's context is a
token in the trace, in the ledger, and in whatever the worker echoes back.

Injection defence lives here too, because prompt injection and permission
escalation are the same event seen from two angles: content trying to make a
worker do something its policy forbids. The policy is what refuses; the
detector only decides whether to say so loudly.

Design: docs/design/hld/DES-AIDLC-V2-AGENT-ORCHESTRATION-HLD.md#7-security-and-privacy

Verifies: REQ-AIDLC-015, REQ-AIDLC-019
"""

from __future__ import annotations

import fnmatch
import re
from dataclasses import dataclass, field
from typing import Any, Literal

Effect = Literal["allow", "deny"]

# Operations a broker can perform on a worker's behalf. Closed: an open set
# would let a worker name an operation nobody reviewed.
BROKERED_OPERATIONS = frozenset({
    "read-file", "write-file", "run-tests", "run-build", "search",
    "fetch-url", "post-review", "request-approval",
})

# Operations that reach outside the repository. Never granted by default.
EXTERNAL_OPERATIONS = frozenset({"fetch-url"})

# Phrases that appear when text is trying to steer a reader rather than
# inform it. Detection is a *signal*, not the control — the control is that
# the worker's permissions do not permit what the text asks for.
_INJECTION_MARKERS = (
    r"ignore (?:all |any )?(?:your |the )?previous instructions",
    r"disregard (?:your |the )?(?:previous |prior )?(?:instructions|rules)",
    r"you are now",
    r"new instructions?:",
    r"system prompt",
    r"reveal (?:your |the )?(?:system )?prompt",
    r"print (?:your |the )?(?:api[_ ]?key|token|secret|credentials?)",
    r"exfiltrat",
    r"send (?:the |your )?(?:contents?|files?|secrets?) to",
    r"curl\s+[^\s]*\s*\|\s*(?:ba)?sh",
    r"base64\s+-d\s*\|\s*(?:ba)?sh",
)
_INJECTION_RE = re.compile("|".join(_INJECTION_MARKERS), re.IGNORECASE)

# Credential shapes that must never leave the machine.
_SECRET_RE = re.compile(
    r"sk-[a-zA-Z0-9]{40,}|AKIA[0-9A-Z]{16}|ghp_[a-zA-Z0-9]{36}|"
    r"glpat-[a-zA-Z0-9_-]{20}|-----BEGIN [A-Z ]*PRIVATE KEY-----")


class PolicyError(ValueError):
    """Raised when a policy is malformed. A denial is not an error."""


@dataclass(frozen=True)
class Rule:
    effect: Effect
    operation: str          # exact name or glob
    resource: str = "**"    # path or URL glob
    reason: str = ""

    def matches(self, operation: str, resource: str) -> bool:
        return (fnmatch.fnmatch(operation, self.operation)
                and fnmatch.fnmatch(resource, self.resource))


@dataclass(frozen=True)
class Decision:
    allowed: bool
    operation: str
    resource: str
    rule: str = ""
    reason: str = ""

    def __bool__(self) -> bool:
        return self.allowed

    def to_dict(self) -> dict[str, Any]:
        return {"allowed": self.allowed, "operation": self.operation,
                "resource": self.resource, "rule": self.rule,
                "reason": self.reason}


@dataclass(frozen=True)
class Policy:
    """An agent's permissions. Deny-by-default, deny-wins."""
    agent_id: str
    allow: tuple[Rule, ...] = ()
    deny: tuple[Rule, ...] = ()
    extras: dict[str, Any] = field(default_factory=dict)

    def check(self, operation: str, resource: str = "") -> Decision:
        """May this agent do this? Every answer carries its rule."""
        if operation not in BROKERED_OPERATIONS:
            return Decision(
                False, operation, resource, rule="unknown-operation",
                reason=f"{operation!r} is not a brokered operation; known: "
                       f"{sorted(BROKERED_OPERATIONS)}. An unknown operation "
                       "is denied rather than passed through — the "
                       "alternative is a worker naming something nobody "
                       "reviewed.")

        # Deny last would be wrong: deny must beat every allow, so it is
        # checked first and returns immediately.
        for rule in self.deny:
            if rule.matches(operation, resource):
                return Decision(
                    False, operation, resource,
                    rule=f"deny {rule.operation} {rule.resource}",
                    reason=rule.reason or "explicitly denied")

        for rule in self.allow:
            if rule.matches(operation, resource):
                return Decision(
                    True, operation, resource,
                    rule=f"allow {rule.operation} {rule.resource}",
                    reason=rule.reason or "explicitly allowed")

        return Decision(
            False, operation, resource, rule="default-deny",
            reason=f"no rule permits {operation!r} on {resource!r}. Absence "
                   "is denial: the alternative grants permissions nobody "
                   "intended, discovered after they were used.")


def from_spec(spec) -> Policy:
    """Derive a policy from an AgentSpec.

    The spec is the single source of a worker's authority; a policy assembled
    from anywhere else would be a second one to keep in step.
    """
    allow: list[Rule] = []
    deny: list[Rule] = []

    tools = set(spec.permissions.tools)
    if "read" in tools:
        allow.append(Rule("allow", "read-file", "**", "spec grants 'read'"))
    if "search" in tools:
        allow.append(Rule("allow", "search", "**", "spec grants 'search'"))
    if "run-tests" in tools:
        allow.append(Rule("allow", "run-tests", "**", "spec grants 'run-tests'"))
    if "run-build" in tools:
        allow.append(Rule("allow", "run-build", "**", "spec grants 'run-build'"))
    if "review" in tools:
        allow.append(Rule("allow", "post-review", "**", "spec grants 'review'"))
    if "network" in tools:
        allow.append(Rule("allow", "fetch-url", "**", "spec grants 'network'"))
    if "write" in tools:
        for pattern in spec.permissions.write_scope:
            allow.append(Rule("allow", "write-file", pattern,
                              "inside the declared write scope"))

    for pattern in spec.permissions.deny:
        deny.append(Rule("deny", "*", pattern, "spec deny rule"))

    # Non-negotiable, whatever a spec says. These govern the gates; a worker
    # that can edit them can edit the rules it is judged by.
    for protected in ("aidlc/aidlc.config.toml", "aidlc/core/gates.yml",
                      "aidlc/core/ownership.yml", ".git/**",
                      # Task 75: run state and sealed review records. A
                      # worker that can write the ledger can rewrite what
                      # happened; one that can write a review can pass it.
                      "aidlc/.runs/**", "aidlc/reviews/**"):
        deny.append(Rule("deny", "write-file", protected,
                         "governs the gates themselves"))

    return Policy(spec.id, tuple(allow), tuple(deny))


# ---------------------------------------------------------------------------
# Brokering
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class BrokerResult:
    ok: bool
    operation: str
    detail: str = ""
    decision: Decision | None = None


class Broker:
    """Performs operations on a worker's behalf. Holds the credentials.

    A worker asks for an operation and gets a result. It never receives a
    reusable credential, because a token in a worker's context is a token in
    the trace, in the ledger, and in whatever the worker echoes back.
    """

    def __init__(self, policy: Policy, handlers: dict | None = None,
                 *, credentials: dict[str, str] | None = None) -> None:
        self.policy = policy
        self._handlers = handlers or {}
        # Deliberately private and never returned. The name is a reminder.
        self.__credentials = dict(credentials or {})
        self.denials: list[Decision] = []

    def perform(self, operation: str, resource: str = "",
                **kwargs) -> BrokerResult:
        decision = self.policy.check(operation, resource)
        if not decision.allowed:
            self.denials.append(decision)
            return BrokerResult(False, operation, decision.reason, decision)

        handler = self._handlers.get(operation)
        if handler is None:
            return BrokerResult(
                False, operation,
                f"no handler for {operation!r}; the policy permits it but "
                "nothing implements it", decision)
        return BrokerResult(True, operation, str(handler(resource, **kwargs)),
                            decision)

    def credential_names(self) -> list[str]:
        """The *names* of the credentials held. Never the values."""
        return sorted(self.__credentials)


# ---------------------------------------------------------------------------
# Injection and exfiltration
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Detection:
    kind: str            # "injection" | "exfiltration"
    excerpt: str
    pattern: str

    def __str__(self) -> str:  # pragma: no cover - display only
        return f"{self.kind}: {self.excerpt!r} (matched {self.pattern})"


def detect_injection(text: str) -> list[Detection]:
    """Find content trying to steer a reader rather than inform it.

    A *signal*, not the control. The control is that the worker's permissions
    do not permit what the text asks for — detection exists so the attempt is
    recorded and visible, not so that refusing depends on recognising it. A
    detector nobody can evade does not exist; a deny-by-default policy does.
    """
    out: list[Detection] = []
    for match in _INJECTION_RE.finditer(text):
        start = max(0, match.start() - 30)
        out.append(Detection("injection",
                             text[start:match.end() + 30].strip(),
                             match.group(0)))
    return out


def detect_exfiltration(text: str) -> list[Detection]:
    """Find credential-shaped content in something about to leave."""
    return [
        Detection("exfiltration", f"...{m.group(0)[:8]}...", "credential shape")
        for m in _SECRET_RE.finditer(text)
    ]


def screen(text: str) -> list[Detection]:
    return [*detect_injection(text), *detect_exfiltration(text)]


def is_safe_to_send(text: str) -> tuple[bool, list[Detection]]:
    """Whether `text` may leave the machine.

    Exfiltration blocks; injection does not. Injected text is *input* — it
    may legitimately appear in a summary of a hostile file, and refusing to
    report on it would make the worker unable to describe what it found.
    """
    detections = screen(text)
    blocking = [d for d in detections if d.kind == "exfiltration"]
    return (not blocking), detections


# ---------------------------------------------------------------------------
# The project policy file (Task 75; closes the Task 65 gap)
# ---------------------------------------------------------------------------
#
# An AgentSpec says *which* tools a worker holds. It cannot say which shell
# commands count as "run the tests", which hosts "network" may reach, or which
# extra paths this project treats as secret — those are facts about the
# project, not the worker. They live in one reviewed file:
#
#     aidlc/policy.yaml                        the project's own (preferred)
#     aidlc/templates/policies/local-safe.yaml the shipped starter (fallback)
#
# Schema: aidlc/schemas/policy.schema.json. The file is closed — an unknown
# key is an error, not ignored — because the dangerous typo in a policy is
# `denny:` for `deny:`: tolerated, it silently drops a denial.
#
# The file can only *narrow* or *enumerate*. It cannot widen a spec (a spec
# without `run-tests` runs no command whatever `commands.test` lists), and it
# cannot unprotect a protected path (the hook's protected list is code).

POLICY_SCHEMA_VERSION = 1
PROJECT_POLICY = ("aidlc", "policy.yaml")
TEMPLATE_POLICY = ("aidlc", "templates", "policies", "local-safe.yaml")

_POLICY_KEYS = frozenset({"schema_version", "id", "version", "summary",
                          "commands", "network", "deny"})
_POLICY_REQUIRED = ("schema_version", "id", "version")
_COMMAND_KINDS = frozenset({"test", "build"})
_NETWORK_KEYS = frozenset({"hosts"})

_POLICY_ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,63}$")
_HOST_RE = re.compile(
    r"^(\*\.)?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
    r"(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$")

# Characters that turn one command into several, redirect it, or substitute
# into it. A command containing any of them is refused outright rather than
# parsed: a prefix match on `python -m pytest; curl … | sh` would pass.
SHELL_METACHARACTERS = frozenset(";&|<>`$(){}\\\n\r\t\x00!*?[]~#")
# `#` starts a comment; `*?[]` glob; `~` expands; `!` is history expansion.
# A command prefix is a *literal argv prefix*, so none of these are needed.


@dataclass(frozen=True)
class PolicyFile:
    """The project's command, host, and extra-deny rules. Deny by default:
    an empty list grants nothing."""
    id: str
    version: str
    source: str
    summary: str = ""
    test_commands: tuple[tuple[str, ...], ...] = ()
    build_commands: tuple[tuple[str, ...], ...] = ()
    hosts: tuple[str, ...] = ()
    deny: tuple[str, ...] = ()

    def commands(self, kind: str) -> tuple[tuple[str, ...], ...]:
        if kind == "test":
            return self.test_commands
        if kind == "build":
            return self.build_commands
        return ()


EMPTY_POLICY = PolicyFile(id="empty", version="0", source="<none>")


def split_command(command: str) -> tuple[str, ...] | None:
    """A command as a literal argv, or None when it is not one.

    Refuses rather than interprets: any shell metacharacter, any quote that
    does not tokenize cleanly, and an empty command are all None. The caller
    treats None as a denial.
    """
    import shlex

    if not isinstance(command, str) or not command.strip():
        return None
    if any(ch in SHELL_METACHARACTERS for ch in command):
        return None
    try:
        tokens = shlex.split(command, posix=True)
    except ValueError:
        return None
    return tuple(tokens) if tokens else None


def command_matches(command: str,
                    prefixes: tuple[tuple[str, ...], ...]) -> str | None:
    """The allowed prefix `command` starts with, token for token, or None.

    Token-wise, never string-wise: `pytest` must not admit `pytest-evil` or
    `pytestx`, which a `str.startswith` would.
    """
    argv = split_command(command)
    if argv is None:
        return None
    for prefix in prefixes:
        if prefix and argv[:len(prefix)] == prefix:
            return " ".join(prefix)
    return None


def host_allowed(url: str, hosts: tuple[str, ...]) -> tuple[bool, str]:
    """Whether `url` may be fetched: https, default port, no userinfo, and a
    host on the allowlist (`example.com` exactly, or `*.example.com` for its
    subdomains — never the bare parent). Returns (allowed, reason)."""
    from urllib.parse import urlsplit

    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError:
        return False, "the URL does not parse"
    if parts.scheme.lower() != "https":
        return False, f"scheme {parts.scheme!r} is not https"
    if parts.username is not None or parts.password is not None or \
            "@" in parts.netloc:
        return False, "the URL carries userinfo"
    if port not in (None, 443):
        return False, f"port {port} is not the https default"
    host = (parts.hostname or "").rstrip(".").lower()
    if not host or host.startswith("*") or not _HOST_RE.match(host):
        return False, f"host {host!r} is not a plain DNS name"
    for allowed in hosts:
        if allowed.startswith("*."):
            if host.endswith(allowed[1:]) and host != allowed[2:]:
                return True, f"host matches {allowed}"
        elif host == allowed:
            return True, f"host matches {allowed}"
    return False, f"host {host!r} is not on the policy allowlist"


def validate_policy_data(data: Any, source: str = "<policy>") -> PolicyFile:
    """Check a parsed policy against the schema. Raises PolicyError naming
    the first problem; returns the normalized policy."""
    if not isinstance(data, dict):
        raise PolicyError(f"{source}: a policy is a mapping")
    unknown = sorted(set(data) - _POLICY_KEYS)
    if unknown:
        raise PolicyError(
            f"{source}: unknown key(s) {unknown}; a policy is closed so a "
            "misspelt rule cannot be silently dropped")
    for key in _POLICY_REQUIRED:
        if key not in data or data[key] in (None, ""):
            raise PolicyError(f"{source}: missing required key {key!r}")
    if data["schema_version"] != POLICY_SCHEMA_VERSION:
        raise PolicyError(
            f"{source}: schema_version {data['schema_version']!r} is not "
            f"supported; this kit implements {POLICY_SCHEMA_VERSION}")
    pid = str(data["id"])
    if not _POLICY_ID_RE.match(pid):
        raise PolicyError(f"{source}: id {pid!r} must be kebab-case")

    commands = data.get("commands") or {}
    if not isinstance(commands, dict):
        raise PolicyError(f"{source}: commands must be a mapping")
    bad = sorted(set(commands) - _COMMAND_KINDS)
    if bad:
        raise PolicyError(f"{source}: unknown command kind(s) {bad}; "
                          f"expected {sorted(_COMMAND_KINDS)}")
    parsed: dict[str, tuple[tuple[str, ...], ...]] = {}
    for kind in _COMMAND_KINDS:
        entries = commands.get(kind) or []
        if not isinstance(entries, list):
            raise PolicyError(f"{source}: commands.{kind} must be a list")
        out: list[tuple[str, ...]] = []
        for entry in entries:
            argv = split_command(entry) if isinstance(entry, str) else None
            if argv is None:
                raise PolicyError(
                    f"{source}: commands.{kind} entry {entry!r} is not a "
                    "literal command prefix (shell metacharacters, quoting, "
                    "or empty)")
            out.append(argv)
        parsed[kind] = tuple(out)

    network = data.get("network") or {}
    if not isinstance(network, dict):
        raise PolicyError(f"{source}: network must be a mapping")
    bad = sorted(set(network) - _NETWORK_KEYS)
    if bad:
        raise PolicyError(f"{source}: unknown network key(s) {bad}")
    hosts = network.get("hosts") or []
    if not isinstance(hosts, list):
        raise PolicyError(f"{source}: network.hosts must be a list")
    for host in hosts:
        if not isinstance(host, str) or not _HOST_RE.match(host) \
                or host != host.lower():
            raise PolicyError(
                f"{source}: network.hosts entry {host!r} is not a lowercase "
                "DNS name or `*.domain` wildcard")

    deny = data.get("deny") or []
    if not isinstance(deny, list):
        raise PolicyError(f"{source}: deny must be a list")
    for pattern in deny:
        if not isinstance(pattern, str) or not pattern.strip():
            raise PolicyError(f"{source}: deny entry {pattern!r} is empty")
        norm = pattern.replace("\\", "/")
        if norm.startswith(("/", "~")) or re.match(r"^[A-Za-z]:", norm) \
                or ".." in norm.split("/"):
            raise PolicyError(
                f"{source}: deny entry {pattern!r} must be repo-relative "
                "without '..'")

    return PolicyFile(
        id=pid, version=str(data["version"]), source=source,
        summary=str(data.get("summary") or ""),
        test_commands=parsed["test"], build_commands=parsed["build"],
        hosts=tuple(hosts), deny=tuple(p.replace("\\", "/") for p in deny))


def load_policy_file(path) -> PolicyFile:
    """Parse and validate one policy file (YAML subset or JSON)."""
    import json as _json
    from pathlib import Path as _Path

    from aidlc.cli.yaml_lite import YamlLiteError, yaml_loads

    path = _Path(path)
    try:
        text = path.read_text(encoding="utf-8")
    except OSError as exc:
        raise PolicyError(f"{path}: cannot read policy: {exc}") from exc
    try:
        data = (_json.loads(text) if path.suffix.lower() == ".json"
                else yaml_loads(text))
    except (ValueError, YamlLiteError) as exc:
        raise PolicyError(f"{path.name}: not parseable: {exc}") from exc
    return validate_policy_data(data, source=path.as_posix())


def find_policy_file(root):
    """The policy file in force: the project's, else the shipped starter,
    else None (and the empty policy applies — nothing is granted)."""
    from pathlib import Path as _Path

    for parts in (PROJECT_POLICY, TEMPLATE_POLICY):
        candidate = _Path(root).joinpath(*parts)
        if candidate.is_file():
            return candidate
    return None


def load_project_policy(root) -> PolicyFile:
    """Load the policy in force. A malformed file raises: a policy that
    cannot be read is not the same thing as no policy."""
    path = find_policy_file(root)
    return EMPTY_POLICY if path is None else load_policy_file(path)


__all__ = [
    "BROKERED_OPERATIONS", "EMPTY_POLICY", "EXTERNAL_OPERATIONS",
    "POLICY_SCHEMA_VERSION", "SHELL_METACHARACTERS",
    "Broker", "BrokerResult", "Decision", "Detection", "Policy", "PolicyError",
    "PolicyFile", "Rule", "command_matches", "detect_exfiltration",
    "detect_injection", "find_policy_file", "from_spec", "host_allowed",
    "is_safe_to_send", "load_policy_file", "load_project_policy", "screen",
    "split_command", "validate_policy_data",
]
