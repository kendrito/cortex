"""A review record — where it lives, its body, and the seal on it.

The CLI — never the reviewer, never the implementer — computes the seal:
the head commit, the hash of the task's diff under the scope the record
names, the body's hash, the session and model, and with `AIDLC_REVIEW_KEY`
an HMAC (REQ-AIDLC-005, ADR-001). That is what makes a record
tamper-evident and independent. Every reviewer-controlled value that
reaches a body passes `record_text` first.

Design: docs/design/hld/DES-AIDLC-V2-AGENT-ORCHESTRATION-HLD.md §14.2

Verifies: REQ-AIDLC-005
"""

from __future__ import annotations

import hashlib
import os
import re
import unicodedata
from datetime import UTC, datetime
from pathlib import Path

from aidlc.cli import config as cfg_mod
from aidlc.cli import gitutil
from aidlc.cli.review_scope import SCOPE_VERSION, scope_for_gate, scope_hash
from aidlc.cli.verifiers.review import seal_hmac


def _sha256(s: str) -> str:
    return hashlib.sha256(s.encode("utf-8", "replace")).hexdigest()


def _git(root: Path, *args: str) -> tuple[int, str, str] | None:
    return gitutil.run(root, *args, timeout=15)


def _diff_sha(root: Path, cfg: dict, task_id: int,
              gate: str = "implementation") -> str | None:
    """The hash a record for `gate` is sealed with — the function the
    review verifier uses (it recomputes the scope the seal names). A design
    record is sealed against the design scope (Task 111)."""
    return scope_hash(root, cfg, task_id, scope_for_gate(gate))


def _head_sha(root: Path) -> str:
    r = _git(root, "rev-parse", "HEAD")
    return r[1].strip() if r and r[0] == 0 else ""


def _find_task(root: Path, cfg: dict, task_id: int) -> Path | None:
    aidlc_root = Path(cfg["paths"]["aidlc_root"])
    if not aidlc_root.is_absolute():
        aidlc_root = root / aidlc_root
    for d in (aidlc_root / "tasks", aidlc_root / "tasks" / "done"):
        for f in d.glob(f"task-{task_id}-*.md"):
            return f
    return None


def _record_path(root: Path, cfg: dict, task_id: int, gate: str) -> Path:
    return cfg_mod.reviews_dir(cfg, root) / f"review-{task_id}-{gate}.md"


def _body(task_rel: str, gate: str, verdict: str, findings_md: str,
          mode: str, harness: str, model: str, session: str,
          scope: str, checks: str, reviewer_extra: str = "") -> str:
    return (
        f"## Verdict:\n{verdict}\n\n"
        f"## Task:\n{task_rel}\n\n"
        f"## Gate:\n{gate}\n\n"
        f"## Scope Reviewed\n{scope}\n\n"
        f"## Findings\n{findings_md}\n\n"
        f"## Checks Performed\n{checks}\n\n"
        f"## Reviewer\n- mode: {mode}\n- harness: {harness}\n"
        f"- model: {model}\n- session_id: {session}\n{reviewer_extra}\n"
    )


def _seal(body: str, root: Path, session: str, model: str,
          diff_sha: str | None, scope: int = SCOPE_VERSION) -> str:
    stamp = datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
    body_sha = _sha256(body)
    diff_val = diff_sha or ""
    lines = [
        "<!-- aidlc-seal",
        f"head_sha: {_head_sha(root)}",
        f"diff_sha256: {diff_val}",
        # The hash scope diff_sha256 was computed with (Task 94): the
        # verifier recomputes this scope, so older records keep theirs.
        f"diff_scope: {scope}",
        f"body_sha256: {body_sha}",
        f"sealed_at: {stamp}",
        f"session_id: {session}",
        f"model: {model}",
    ]
    key = os.environ.get("AIDLC_REVIEW_KEY")
    if key:
        lines.append(f"hmac: {seal_hmac(key, body_sha, diff_val)}")
    lines.append("-->\n")
    return body + "\n".join(lines)


# Every reviewer-controlled value that reaches the record body (Task 94
# review): one line, markup neutralized, no control or format characters,
# and a bound.
TEXT_LIMITS = {"message": 4000, "file": 1024, "note": 2000, "summary": 8000}
_SESSION_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:@+/=-]{0,199}")


def neutralize(text: str) -> str:
    """`text` with `<` and `>` escaped as `&lt;` / `&gt;`.

    With neither character left, the text can never open (`<!--`) or close
    (`-->`) an HTML comment, so it can neither forge a seal nor hide one.
    Idempotent: `&` is left alone, so text escaped once (a finding carried
    from an earlier record) is not escaped again.
    """
    return text.replace("<", "&lt;").replace(">", "&gt;")


def record_text(value: object, what: str, limit: int,
                required: bool = False) -> tuple[str, str | None]:
    """(one line of reviewer text safe for the record body, problem).

    Whitespace runs (newlines included) collapse to one space, so a value
    always continues a line the CLI started and can never begin a `##`
    heading or a list item of its own; `<` and `>` are escaped
    (`neutralize`), so it can never form an HTML comment. Reviewers of a
    seal-related change must be able to quote `<!--`, so markup is rendered
    harmless, never refused (Task 94 review, round 2). What cannot be
    rendered safely is refused: a non-string, control or invisible format
    characters, and text over its length bound.
    """
    if value is None:
        value = ""
    if not isinstance(value, str):
        return "", f"{what} is a {type(value).__name__}, not text"
    text = " ".join(value.split())
    if required and not text:
        return "", f"{what} is empty"
    if any(unicodedata.category(ch) in ("Cc", "Cf") for ch in text):
        return "", f"{what} carries a control or format character"
    if len(text) > limit:
        return "", f"{what} is {len(text)} characters, over the {limit} limit"
    return neutralize(text), None
