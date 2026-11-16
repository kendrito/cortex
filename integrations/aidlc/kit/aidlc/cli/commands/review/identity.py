"""Who approves — an identity derived, never typed (Task 112, ADR-008).

Under GitHub Actions the approver is `GITHUB_ACTOR`; elsewhere the git
identity. A name typed on the command line is accepted only as
`attested: false`. A design is approved by a tech-lead named in the team
roster, and finalize writes the derived identity into the record's
Reviewer block whatever was typed there.

Design: docs/design/hld/DES-AIDLC-V2-AGENT-ORCHESTRATION-HLD.md §14.2

Verifies: REQ-AIDLC-005
"""

from __future__ import annotations

import json
import os
import re
from pathlib import Path

from aidlc.cli import config as cfg_mod
from aidlc.cli.commands.review.seal import _git


class IdentityError(Exception):
    """No approver the CLI can derive, or one it must not accept."""


def derive_identity(root: Path, claimed: str | None = None, *,
                    unattested: bool = False,
                    env: dict[str, str] | None = None) -> tuple[str, bool]:
    """(who, attested) for a human approval: derived, never typed (Task
    112, ADR-008 decision 4).

    Under GitHub Actions it is `GITHUB_ACTOR`, refused when a re-run's
    `GITHUB_TRIGGERING_ACTOR` is someone else; elsewhere the git identity
    (`user.email`). A name given on the command line is accepted only with
    `--unattested`, and the record then says `attested: false`.
    """
    env = dict(os.environ) if env is None else env
    if claimed:
        if not unattested:
            raise IdentityError(
                f"{claimed!r} is typed, not derived: the CLI takes the approver "
                "from git or CI. Omit it to use your own identity, or add "
                "--unattested to record it as attested: false")
        return claimed, False
    if env.get("GITHUB_ACTIONS") == "true":
        actor = (env.get("GITHUB_ACTOR") or "").strip()
        triggering = (env.get("GITHUB_TRIGGERING_ACTOR") or "").strip()
        if not actor:
            raise IdentityError("GITHUB_ACTIONS is set but GITHUB_ACTOR is empty")
        if triggering and triggering != actor:
            raise IdentityError(
                f"GITHUB_ACTOR {actor!r} is not the triggering actor "
                f"{triggering!r}: a re-run by someone else cannot approve as "
                "the original actor")
        return actor, True
    r = _git(root, "config", "user.email")
    email = r[1].strip() if r and r[0] == 0 else ""
    if not email:
        raise IdentityError(
            "no git identity: set one with `git config user.email "
            "you@example.com` (or pass a name with --unattested)")
    return email, True


def _roster(root: Path, cfg: dict) -> list[dict] | None:
    """The team roster's members, or None when there is no readable roster."""
    _handoff, team = cfg_mod.swarming_paths(cfg, root)
    if not team.exists():
        return None
    try:
        data = json.loads(team.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    members = data.get("members", data) if isinstance(data, dict) else data
    return [m for m in members if isinstance(m, dict)] if isinstance(members, list) else []


def tech_leads(root: Path, cfg: dict) -> list[str]:
    """Who may approve a design: every roster member whose role names a lead."""
    return [str(m.get("email") or m.get("github") or m.get("name") or "")
            for m in _roster(root, cfg) or []
            if "lead" in str(m.get("role", "")).lower()]


def _is_tech_lead(root: Path, cfg: dict, identity: str) -> bool | None:
    """True/False if resolvable from the team roster; None if no roster."""
    members = _roster(root, cfg)
    if members is None:
        return None
    for m in members:
        # `github` is the login CI derives (`GITHUB_ACTOR`); email the git
        # identity; name a label a human may also use.
        if identity in (m.get("email"), m.get("name"), m.get("github")):
            return "lead" in str(m.get("role", "")).lower()
    return False


def _lead_problem(root: Path, cfg: dict, identity: str) -> str | None:
    """Why `identity` may not approve a design, or None (Task 112)."""
    lead = _is_tech_lead(root, cfg, identity)
    if lead is None:
        return ("no roster: a design is approved by a tech-lead named in "
                "aidlc/team.json — run `aidlc init` or add the file")
    if lead is False:
        return (f"{identity} is not a tech-lead in the team roster; a design "
                "is approved by a tech-lead (REQ-AIDLC-008)")
    return None


_SESSION_LINE_RE = re.compile(r"(?m)^- session_id:.*$")
_ATTESTED_LINE_RE = re.compile(r"(?m)^- attested:.*\n?")


def _stamp_reviewer(body: str, identity: str, attested: bool) -> str:
    """Write the derived identity into the Reviewer block, whatever was
    typed there, with whether it was attested."""
    body = _ATTESTED_LINE_RE.sub("", body)
    stamp = f"- session_id: {identity}\n- attested: {'true' if attested else 'false'}"
    if _SESSION_LINE_RE.search(body):
        return _SESSION_LINE_RE.sub(lambda _m: stamp, body, count=1)
    return body.rstrip("\n") + "\n" + stamp + "\n\n"
