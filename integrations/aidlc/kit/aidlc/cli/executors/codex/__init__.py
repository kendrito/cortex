"""The headless Codex executor — `codex exec` as an AIDLC worker (Task 101).

The `aidlc` engine's second model-backed executor (Harness LLD §2.10,
ADR-007). One node attempt is one `codex exec` process, prompt on stdin:

    codex exec --json --skip-git-repo-check -C <worktree>
          --ignore-user-config --ignore-rules
          --output-schema <NODE_RESULT file> -o <last-message file>
          -m <tier model> -c model_reasoning_effort=<effort>
          --sandbox workspace-write [-c windows.sandbox=elevated]
              | --sandbox danger-full-access      (an opted-in agent)
          -c shell_environment_policy.inherit=core -c project_doc_max_bytes=0
          -c web_search=disabled -c features.<locked>=false ...
          [resume <thread_id>]                     (a repair)
          -

Every flag and event field here is a fact the Codex harness profile
records as probed (`aidlc/adapters/codex/harness-profile.toml`); a test
pins the argv against it.

**Each attempt has its own `CODEX_HOME`** (ADR-007 decision 3). The home
is owner-only, outside the project and the system temp dir, and holds a
copy of the operator's login and, on Windows, the elevated sandbox's setup
records. It is never the operator's own `~/.codex`: Codex writes a
trusted-project entry into its home's config on every run. A home is
removed when its attempt ends, except a succeeded writer's, which is kept
until the run settles so that a repair can `exec resume` its producer's
thread. A home that cannot be removed raises `HomeCleanupError`, because it
holds copied credentials.

**The result is the final agent message**, validated against the node's
schema (`exec.structured_output_in_final_message`) and cross-checked with
the `-o` file (`exec.last_message_file_matches`).

**Usage is tokens only** (ADR-007 decision 6). `turn.completed` reports
token counts and no cost, so `cost_cents` is None, which is recorded as
null and never as 0. The executor declares `reports_usage` and not
`reports_cost`.

**Inside a run every attempt is enforced** (Task 103, ADR-007):

- *The hook.* `aidlc hook codex <Event> --subject <run>:<node>:<attempt>:<agent>`
  is wired through `-c hooks.*` for SessionStart, PreToolUse and
  PostToolUse, with `--dangerously-bypass-hook-trust`. It fails closed
  inside itself (`hook_codex.py`).
- *Attestation.* A result counts only if the hook armed, no call ran
  without an allow, the stream's executed calls number no more than the
  allows, and the stream holds no other tool item. Otherwise the attempt is
  `policy_denied` and nothing is integrated.
- *Where it runs.* Its worktree is outside the project, under an
  owner-only directory the sandbox can traverse but not list
  (`workspace_root`); a cwd anywhere else is refused.
- *Reads.* While a sandboxed attempt runs, the read guard
  (`codex_guard.py`) denies the sandbox group every project deny rule.
- *Processes.* Each `codex exec` starts suspended in a kill-on-close job
  object this process holds (`codex_os.Job`), and is recorded with the
  guard, so no Codex tree outlives its runner.
- *Full access* comes from the snapshot `aidlc run start` records from the
  committed config, never from the working tree, and a committed change
  since refuses the attempt (`codex-full-access-changed`).

An invocation without a project (certification, a smoke test) runs
unhooked, as `claude-headless` does without a root.

**The package (Task 121).** One module per concern:

    run.py          `CodexExecutor`: invoke, argv, prompt, the process
    sandbox.py      configuration, staffing, refusals before launch,
                    worktrees outside the project, the read guard
    events.py       the event stream, the result, usage, attestation
    full_access.py  the committed full-access grant and its snapshot
    home.py         the binary, the operator's home, per-attempt homes

Every name the module `codex.py` defined is importable from here, private
ones included, for one release (see CHANGELOG). `_ENV_ALLOWLIST`,
`_remove_tree`, and `default_full_access_base` are read from here when
they are used, so setting them on this package takes effect.

Design: docs/architecture/ADR-007-codex-executor-enforcement.md,
docs/design/lld/DES-AIDLC-V2-HARNESS-LLD.md §2.10,
docs/design/lld/DES-AIDLC-V2-RUNTIME-LLD.md §7

Verifies: REQ-AIDLC-024, REQ-AIDLC-020
"""

from __future__ import annotations

from aidlc.cli.executors.codex.events import (
    _RESUME_MISSING,
    _SANDBOX_REFUSAL,
    EXECUTED_ITEMS,
    INERT_ITEMS,
    NODE_RESULT_STRICT,
    _executed_items,
    _resume_missing,
    _Run,
    _turn_failure,
    event_usage,
    final_message,
    node_result,
    parse_events,
)
from aidlc.cli.executors.codex.full_access import (
    CONFIG_FILE,
    committed_full_access,
    full_access_change,
    last_confirmed_full_access,
    record_confirmed_full_access,
)
from aidlc.cli.executors.codex.home import (
    _NAME,
    _WINDOWS_RESERVED,
    BIN_ENV,
    SANDBOX_SETUP,
    CodexHomes,
    HomeCleanupError,
    _is_safe_name,
    _name,
    _private_mkdir,
    _remove_tree,
    default_full_access_base,
    default_home_root,
    default_workspace_base,
    operator_home,
    project_id,
    resolve_codex,
)
from aidlc.cli.executors.codex.run import (
    _ENV_ALLOWLIST,
    _PROXY_VARS,
    _URL_USERINFO,
    DEFAULT_TIER,
    HOOK_EVENTS,
    HOOK_TIMEOUT,
    LOCKED_FEATURES,
    NAME,
    TOOLS,
    CodexExecutor,
    _ps_quote,
)
from aidlc.cli.executors.codex.sandbox import (
    ENFORCEMENT_FACTS,
    ENFORCEMENT_READY,
    GUARD_FACTS,
    HARNESS,
    REQUIRED_FACTS,
    TERMINAL_RUN_STATES,
    Staffing,
    _same_path,
    _within,
)

__all__ = [
    "BIN_ENV", "CONFIG_FILE", "ENFORCEMENT_FACTS", "ENFORCEMENT_READY",
    "EXECUTED_ITEMS", "GUARD_FACTS", "HARNESS", "HOOK_EVENTS", "HOOK_TIMEOUT",
    "INERT_ITEMS", "LOCKED_FEATURES", "NAME", "REQUIRED_FACTS",
    "SANDBOX_SETUP", "TOOLS", "CodexExecutor", "CodexHomes",
    "HomeCleanupError", "Staffing", "committed_full_access",
    "default_full_access_base", "default_home_root", "default_workspace_base",
    "event_usage", "final_message", "full_access_change",
    "last_confirmed_full_access", "operator_home", "parse_events",
    "project_id", "record_confirmed_full_access", "resolve_codex",
]

# Every other name the module `codex.py` defined, kept importable from
# here for one release (Task 121). Not part of `__all__`.
_COMPAT = (
    _ENV_ALLOWLIST, _executed_items, _is_safe_name, _NAME, _name,
    _private_mkdir, _PROXY_VARS, _ps_quote, _remove_tree, _RESUME_MISSING,
    _resume_missing, _Run, _same_path, _SANDBOX_REFUSAL, _turn_failure,
    _URL_USERINFO, _WINDOWS_RESERVED, _within, DEFAULT_TIER, node_result,
    NODE_RESULT_STRICT, TERMINAL_RUN_STATES,
)
